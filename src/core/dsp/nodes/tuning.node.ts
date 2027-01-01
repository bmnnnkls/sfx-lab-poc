import { SILENT_BLOCK } from '../block'
import { TUNING_KEYS, type TuningData, equalTemperamentTable } from '../../tuning'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams } from './held-params'

const MODES = ['keys', 'snap'] as const
/** Indices of `MODES`. */
const KEYS = 0
const SNAP = 1

const PARAMS: readonly ParamSpec[] = [{ id: 'mode', label: 'Mode', min: 0, max: MODES.length - 1, default: KEYS, step: 1, options: MODES, smoothMs: 0 }]
const MODE = 0

/** The highest pitch the oscillator and the sampler read (their parameter's range): the last step of 12-TET with no file. */
const HIGHEST_PITCH = 135

/** What a node with no file, or one the project no longer holds, maps through: 12-TET at 440 Hz, each key itself, a step at each whole pitch up to 135. */
const EQUAL: TuningData = (() => {
  const keys = equalTemperamentTable()
  return { table: keys, keys, steps: Float64Array.from({ length: HIGHEST_PITCH + 1 }, (_, pitch) => pitch) }
})()

const LAST_KEY = TUNING_KEYS - 1

/**
 * Maps a pitch through one of the project's tuning files (ADR-0003 "Pitch"), the table a track can't say: one oscillator in another
 * tuning, a sequenced or modulated pitch held on a scale. The file is a typed setting (`setTuning`, ADR-0005; the patcher's
 * picker stores `tuningId`); the node reads the project's file by id every block (`SampleLookup.tunings`), so an edit of the file is
 * heard at once, while another choice rebuilds the graph. With no file, or one that is gone, it is 12-TET at 440 Hz.
 *
 * *Keys* looks the input up as a key: the table's pitch for a whole key, the line between the two neighbours' for a fraction (a pitch
 * glided or bent between keys stays continuous), and beyond key 0 and key 127 the end's pitch plus the excess. A key the file leaves
 * out has no pitch, and a node cannot play nothing: a sweep through the keys follows the line between the nearest mapped keys' pitches
 * (`TuningData.keys`). *Snap* moves a pitch to the nearest step of the table
 * (the pitches it holds, `TuningData.steps`; of two equally near the lower), the end step beyond the ends. A frame that is not a finite
 * number gives the last output.
 */
class Tuning implements DspNode {
  private readonly held = new HeldParams(PARAMS, [])
  private tuningId: string | null = null
  /** The last output, held through a frame that is not a finite number. */
  private last = 0

  setTuning(tuningId: string | null): void {
    this.tuningId = tuningId
  }

  reset(): void {
    this.held.reset()
    this.last = 0
  }

  process({ frames, samples }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    this.held.begin(params)
    const snap = Math.round(this.held.current[MODE] as number) === SNAP
    const id = this.tuningId
    const data = (id === null ? undefined : samples.tunings?.get(id)) ?? EQUAL
    const keys = data.keys
    const steps = data.steps
    const count = steps.length
    let last = this.last
    for (let i = 0; i < frames; i++) {
      const x = input[i] as number
      if (!(x - x === 0)) {
        out[i] = last
        continue
      }
      if (snap && count === 0) {
        last = x
      } else if (snap) {
        // The first step at or above x, by bisection; the nearer of it and the step below.
        let low = 0
        let high = count
        while (low < high) {
          const middle = (low + high) >> 1
          if ((steps[middle] as number) < x) low = middle + 1
          else high = middle
        }
        if (low === 0) last = steps[0] as number
        else if (low === count) last = steps[count - 1] as number
        else {
          const below = steps[low - 1] as number
          const above = steps[low] as number
          last = x - below <= above - x ? below : above
        }
      } else {
        const key = x < 0 ? 0 : x > LAST_KEY ? LAST_KEY : x
        const lower = Math.floor(key)
        const upper = lower < LAST_KEY ? lower + 1 : LAST_KEY
        const from = keys[lower] as number
        const to = keys[upper] as number
        last = from + (to - from) * (key - lower) + (x - key)
      }
      out[i] = last
    }
    this.last = last
  }
}

export const tuningNode: NodeDefinition = {
  type: 'tuning',
  label: 'Tuning',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'pitch' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'pitch' }],
  params: PARAMS,
  // A pitch is one signal: what reaches it in more channels is downmixed by the engine, as a math node's input is.
  channels: 'mono',
  usesTuning: true,
  create: () => new Tuning(),
}
