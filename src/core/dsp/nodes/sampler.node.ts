import { type SampleData, type SampleLookup, channelAt, frameCount, monoAt } from '../../sample'
import { SILENT_BLOCK } from '../block'
import { exp2 } from '../fast-math'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const MODES = ['one-shot', 'hold', 'loop'] as const
/** Indices of `MODES`. */
const ONE_SHOT = 0
const HOLD = 1
const LOOP = 2
/** Fade applied when a held/looping sample is released, to avoid a click. */
const RELEASE_SECONDS = 0.01

/** The range of a pitch parameter (ADR-0003): MIDI note numbers, the oscillator's and the comb's too, so a route's depth means the same semitones on each. */
const LOWEST_PITCH = 0
const HIGHEST_PITCH = 135

const PARAMS: readonly ParamSpec[] = [
  { id: 'pitch', label: 'Pitch', min: LOWEST_PITCH, max: HIGHEST_PITCH, default: 60, format: 'midiNote', rate: 'audio', mainInput: true },
  { id: 'mode', label: 'Mode', min: 0, max: MODES.length - 1, default: 0, step: 1, options: MODES, smoothMs: 0 },
  { id: 'root', label: 'Root note', min: 0, max: 127, default: 60, step: 1, format: 'midiNote' },
  { id: 'start', label: 'Start', min: 0, max: 0.95, default: 0 },
  { id: 'tune', label: 'Tune', min: -1200, max: 1200, default: 0, step: 1, unit: 'ct' },
]

const PITCH = 0
const MODE = 1
const ROOT = 2
const START = 3
const TUNE = 4

/**
 * Plays a library sample, re-pitched by its Pitch (a note number, ADR-0003; `Note.pitch` is its usual binding) so that a pitch
 * equal to the `root` note plays it at its original speed: its speed is `2^((pitch − root) / 12)`, times Tune's ratio and the
 * sample's rate over the context's. A rising gate triggers it from `start`. one-shot plays to the end whatever the gate does;
 * hold stops when the gate falls; loop repeats until the gate falls: the sample's loop when it has one
 * (`SampleLookup.loopOf`), else from `start` to the end.
 *
 * Node API v2 (ADR-0005): a `layout` source (ADR-0006) whose output has the channels the plan worked out for its sample when
 * the graph was compiled (`NodeSetup.channels`): the sample's played count (two for a stereo file, else one), one for a node without a
 * sample or with one the project doesn't list, or the node's channel override. At one channel it plays the sample's mono
 * value (`monoAt`: the one channel, or the average of two, as it always did); at two or more it plays `channelAt` 0 and 1 into
 * the first two (a mono sample heard in both) and, past them, the first channel again for a mono sample and silence for a
 * stereo one (the downmix table's rules). A sample of another played count reaches it only through a rebuild (`diffProject`).
 *
 * The sample is a typed setting (`setSample`, ADR-0005), kept by `reset`. Its settings for a block (the mode, where the
 * loop runs, the speed) are worked out at the block's start, and per frame under a parameter buffer; the pitch's ratio over the
 * root and the tune's ratio only when Pitch, Root or Tune differs from the last value seen (ADR-0005 rule 3): with `2 **` once
 * per block while no buffer moves them, and through the shared fast `exp2` per frame under one (rule 7). At a pitch equal to
 * the root the ratio is 1 either way, so the sample plays at the speed it played at before I3b with nothing wired to its Hz
 * input, bit for bit. The sample's loop is looked up again only when the mode differs. Parameters are held inside their ranges,
 * and a value that is not a finite number keeps the last one.
 */
class Sampler implements DspNode {
  /** Every setting enters the speed or the playback directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private sampleId: string | null = null
  private position = 0
  private playing = false
  private releasing = false
  private fade = 1
  private gateWasOn = false
  /** `2^((pitch − root) / 12)`, and the Pitch and Root it is for. */
  private pitchRatio = 1
  private seenPitch = NaN
  private seenRoot = NaN
  private tune = 1
  private seenTune = NaN
  /** `pitchRatio` or `tune` came from `exp2`, under a buffer: the next block without one works both out with `2 **` again. */
  private fast = false
  /** The mode the loop (`hasLoop`, `loopFrom`, `loopTo`) was looked up for, under a buffer. */
  private loopMode = -1
  // What `derive` works out, for the block (or the frame, under a buffer).
  private mode = ONE_SHOT
  private loopStart = 0
  /** How far the read moves per frame: the pitch's ratio times `speed`. */
  private increment = 0
  /** Tune's ratio times the sample's rate over the context's: the speed at the root. */
  private speed = 0
  private hasLoop = false
  private loopFrom = 0
  private loopTo = 0
  /** The output's channels (`NodeSetup.channels`): one plays the mono value, two or more the sample's two channels. */
  private readonly channels: number

  constructor(channels: number) {
    this.channels = channels
  }

  setSample(sampleId: string | null): void {
    this.sampleId = sampleId
  }

  reset(): void {
    this.held.reset()
    this.position = 0
    this.playing = false
    this.releasing = false
    this.fade = 1
    this.gateWasOn = false
    this.seenPitch = NaN
    this.seenRoot = NaN
    this.seenTune = NaN
    this.fast = false
  }

  /** The block's settings from the parameters held now, at the block's start. */
  private derive(sample: SampleData | undefined, length: number, samples: SampleLookup, sampleRate: number): void {
    const current = this.held.current
    const index = Math.round(current[MODE] as number)
    this.mode = index === HOLD ? HOLD : index === LOOP ? LOOP : ONE_SHOT
    const fast = this.fast
    this.fast = false
    const pitch = current[PITCH] as number
    const root = current[ROOT] as number
    // The ratios written out, not called: a call that isn't inlined boxes the double it returns, and whether it is inlined
    // depends on how large `process` is.
    if (pitch !== this.seenPitch || root !== this.seenRoot || fast) {
      this.seenPitch = pitch
      this.seenRoot = root
      this.pitchRatio = 2 ** ((pitch - root) / 12)
    }
    const tune = current[TUNE] as number
    if (tune !== this.seenTune || fast) {
      this.seenTune = tune
      this.tune = 2 ** (tune / 1200)
    }
    this.loopStart = Math.floor((current[START] as number) * length)
    this.speed = sample ? (this.tune * sample.sampleRate) / sampleRate : 0
    this.increment = this.pitchRatio * this.speed
    this.findLoop(length, samples)
  }

  /** The sample's loop, inside the audio, in *loop* mode only. Without one, everything below is as it always was. */
  private findLoop(length: number, samples: SampleLookup): void {
    const mode = this.mode
    this.loopMode = mode
    const saved = mode === LOOP && this.sampleId !== null && length > 0 ? samples.loopOf(this.sampleId) : undefined
    const loopTo = saved ? Math.min(saved.to, length) : 0
    const loopFrom = saved ? Math.min(saved.from, loopTo - 1) : 0
    this.loopTo = loopTo
    this.loopFrom = loopFrom
    this.hasLoop = saved !== undefined && loopFrom >= 0 && loopTo > loopFrom
  }

  /**
   * `derive` for a frame under a buffer: the pitch's ratio and Tune's through `exp2` (rule 7), each only when what makes it
   * moved, and the loop only when the mode did (the sample and its loop don't change inside a block).
   */
  private deriveFrame(sample: SampleData | undefined, length: number, samples: SampleLookup, sampleRate: number): void {
    const current = this.held.current
    const index = Math.round(current[MODE] as number)
    this.mode = index === HOLD ? HOLD : index === LOOP ? LOOP : ONE_SHOT
    const pitch = current[PITCH] as number
    const root = current[ROOT] as number
    if (pitch !== this.seenPitch || root !== this.seenRoot) {
      this.seenPitch = pitch
      this.seenRoot = root
      this.fast = true
      this.pitchRatio = exp2((pitch - root) / 12)
    }
    const tune = current[TUNE] as number
    if (tune !== this.seenTune) {
      this.seenTune = tune
      this.fast = true
      this.tune = exp2(tune / 1200)
    }
    this.loopStart = Math.floor((current[START] as number) * length)
    this.speed = sample ? (this.tune * sample.sampleRate) / sampleRate : 0
    this.increment = this.pitchRatio * this.speed
    if (this.mode !== this.loopMode) this.findLoop(length, samples)
  }

  process({ frames, sampleRate, samples }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const out = outputs?.[0]
    if (!outputs || !out) return
    // An unconnected gate is silence, read through a block of it (a value past its end compares as 0 does).
    const gateIn = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const varying = held.begin(params)
    const sample = this.sampleId === null ? undefined : samples.get(this.sampleId)
    const length = sample ? frameCount(sample) : 0
    // The right channel, read in the loop only for a stereo sample at two channels or more (`channels` and the views agree in
    // the engine; a caller handing fewer gets the left). A mono sample is read once, and copied into the others after the loop.
    const outRight = this.channels > 1 && sample !== undefined && sample.channels.length > 1 ? outputs[1] : undefined
    const fadeStep = 1 / (RELEASE_SECONDS * sampleRate)
    this.derive(sample, length, samples, sampleRate)
    let { mode, loopStart, increment, hasLoop, loopFrom, loopTo } = this
    let { position, playing, releasing, fade, gateWasOn } = this

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        this.deriveFrame(sample, length, samples, sampleRate)
        ;({ mode, loopStart, increment, hasLoop, loopFrom, loopTo } = this)
      }
      const gateOn = (gateIn[i] as number) > 0.5
      if (gateOn && !gateWasOn) {
        position = loopStart
        playing = length > 0
        releasing = false
        fade = 1
      }
      if (!gateOn && gateWasOn && mode !== ONE_SHOT) releasing = true
      gateWasOn = gateOn

      if (!playing || !sample) {
        out[i] = 0
        if (outRight) outRight[i] = 0
        continue
      }

      const index = Math.floor(position)
      const fraction = position - index
      const looping = mode === LOOP && !releasing
      // With a loop, a held voice wraps at its end to its start; one that started past its end plays to the sample's
      // end first. Without, it wraps at the sample's end to `start`.
      const end = hasLoop && position < loopTo ? loopTo : length
      const wrapTo = hasLoop ? loopFrom : loopStart
      const nextIndex = index + 1 < end ? index + 1 : looping ? wrapTo : index + 1 < length ? index + 1 : -1
      if (outRight) {
        const a = channelAt(sample, 0, index)
        const b = nextIndex >= 0 ? channelAt(sample, 0, nextIndex) : 0
        out[i] = (a + (b - a) * fraction) * fade
        const c = channelAt(sample, 1, index)
        const d = nextIndex >= 0 ? channelAt(sample, 1, nextIndex) : 0
        outRight[i] = (c + (d - c) * fraction) * fade
      } else {
        const a = monoAt(sample, index)
        const b = nextIndex >= 0 ? monoAt(sample, nextIndex) : 0
        out[i] = (a + (b - a) * fraction) * fade
      }

      position += increment

      if (looping && position >= end) {
        position = hasLoop
          ? loopFrom + ((position - end) % (loopTo - loopFrom))
          : loopStart + ((position - length) % Math.max(1, length - loopStart))
      } else if (position >= length) {
        playing = false
      }
      if (releasing) {
        fade -= fadeStep
        if (fade <= 0) playing = false
      }
    }
    this.position = position
    this.playing = playing
    this.releasing = releasing
    this.fade = fade
    this.gateWasOn = gateWasOn
    // Every channel the loop didn't write: a mono sample (or none) heard in each, a stereo one's silence past its two (an
    // override above 2).
    for (let c = outRight ? 2 : 1; c < outputs.length; c++) {
      const channel = outputs[c] as Float32Array
      if (outRight) channel.fill(0, 0, frames)
      else for (let i = 0; i < frames; i++) channel[i] = out[i] as number
    }
  }
}

export const samplerNode: NodeDefinition = {
  type: 'sampler',
  label: 'Sampler',
  inputs: [{ id: 'gate', label: 'Gate', kind: 'audio', carries: 'gate', channels: 1 }],
  // The sample's played count, worked out when the plan is compiled (`channelCounts`), or the node's channel override.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  usesSample: true,
  channels: 'layout',
  generator: true,
  create: ({ channels }) => new Sampler(channels),
}
