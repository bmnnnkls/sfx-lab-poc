import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTrackExpression } from '../midi'
import { Instrument, createNonFiniteCount, instrumentFromPatch } from '../instrument'
import { createDefaultFxGraph, createDefaultNoteGraph, noteGraphFrom, type Patch } from '../patch'
import { type Note, createClip, createNote, defaultVoiceSettings } from '../project'
import { SampleBank } from '../sample'
import { ChannelStrip, SendKnobs } from './channel-strip'
import { Engine } from './engine'
import { InsertGraph } from './insert-graph'
import { TrackRuntime } from './track-runtime'

/*
 * Whole blocks (I4a decision 13, ADR-0005 "Blocks and events"): every track renders a block once; an instrument runs its own notes
 * at their frames as it renders, splitting its global and voice stages there and nothing else.
 */

const RATE = 48000
const BLOCK = 128
const BEAT = 24000 // 120 BPM

/** Each voice's velocity into the output: a voice sounds its velocity from its note's first frame, a constant, so an onset is a frame. */
const velocityPatch: Patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], ['note.velocity>out.in'])

/** A note starting on frame `frame` of the transport, a quarter frame late so the beat rounds to it unambiguously. */
const noteAt = (pitch: number, frame: number, velocity = 1, frames = 2 * BLOCK): Note => createNote(pitch, (frame + 0.25) / BEAT, frames / BEAT, velocity)

const engineWith = (tracks: Record<string, readonly Note[]>): Engine => {
  const engine = new Engine(RATE)
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  for (const [trackId, notes] of Object.entries(tracks)) {
    engine.apply({
      type: 'track/add', kind: 'instrument', trackId, patch: velocityPatch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(),
      clips: [{ ...createClip(trackId, 64, [...notes]), id: `${trackId}-clip` }], volume: 1, voices: defaultVoiceSettings(8),
    })
  }
  engine.apply({ type: 'scene/launch', scene: 0 })
  return engine
}

/** `frames` of the left channel, rendered in calls of `chunk` frames. */
const renderLeft = (engine: Engine, frames: number, chunk = BLOCK): Float32Array => {
  const out = new Float32Array(frames)
  for (let done = 0; done < frames; done += chunk) {
    const count = Math.min(chunk, frames - done)
    const left = new Float32Array(count)
    engine.render(left, new Float32Array(count))
    out.set(left, done)
  }
  return out
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('whole blocks', () => {
  it('a block where one track has five notes renders every other track, its insert graph and its strip once, and the master once', () => {
    const block = 10
    const start = block * BLOCK
    const engine = engineWith({
      a: [3, 20, 50, 90, 127].map((at, k) => noteAt(60 + k, start + at, 0.1)),
      b: [noteAt(48, 0, 0.1, 64 * BLOCK)],
      c: [noteAt(52, 0, 0.1, 64 * BLOCK)],
    })
    renderLeft(engine, start)
    const mixes = vi.spyOn(TrackRuntime.prototype, 'mixInto')
    const strips = vi.spyOn(ChannelStrip.prototype, 'mixInto')
    const graphs = vi.spyOn(InsertGraph.prototype, 'process')
    const renders = vi.spyOn(Instrument.prototype, 'render')
    const parts = vi.spyOn(Instrument.prototype, 'renderPart')
    renderLeft(engine, BLOCK)
    const tracks = (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks
    const master = (engine as unknown as { master: InsertGraph }).master
    const callsOn = (spy: { mock: { contexts: unknown[] } }, target: unknown) => spy.mock.contexts.filter((context) => context === target).length
    for (const id of ['a', 'b', 'c']) expect(callsOn(mixes, tracks.get(id)), `track ${id}`).toBe(1)
    expect(strips).toHaveBeenCalledTimes(3)
    // Each track's insert graph once, and the master once.
    expect(graphs).toHaveBeenCalledTimes(4)
    expect(callsOn(graphs, master)).toBe(1)
    // The two tracks without a note in the block: one render each; the one with five: its global and voice stages in six segments.
    expect(renders).toHaveBeenCalledTimes(2)
    expect(parts.mock.calls.map(([offset, frames]) => [offset, frames])).toEqual([[0, 3], [3, 17], [20, 30], [50, 40], [90, 37], [127, 1]])
  })

  it('a note starts on the exact frame of its beat, at a block’s first frame and at its last, beside another track’s notes', () => {
    const first = 300 * BLOCK
    const last = 301 * BLOCK + 127
    const engine = engineWith({
      a: [noteAt(60, first, 0.25, 8 * BLOCK), noteAt(64, last, 0.5, 8 * BLOCK)],
      b: [17, 64, 101].map((at) => noteAt(48, first + BLOCK + at, 0.125, 7)),
    })
    const out = renderLeft(engine, 303 * BLOCK)
    const notes = { a: [noteAt(60, first, 0.25, 8 * BLOCK), noteAt(64, last, 0.5, 8 * BLOCK)] }
    const alone = renderLeft(engineWith(notes), 303 * BLOCK)
    const others = renderLeft(engineWith({ b: [17, 64, 101].map((at) => noteAt(48, first + BLOCK + at, 0.125, 7)) }), 303 * BLOCK)
    expect(out[first - 1]).toBe(0)
    expect(out[first]).not.toBe(0)
    // The second note adds to the first from its own frame: `a` alone shows its frames, which `b`'s notes do not move.
    expect(alone[last - 1]).toBe(alone[first])
    expect(alone[last]).toBeGreaterThan(alone[last - 1] as number)
    expect(alone.subarray(first, first + BLOCK)).toEqual(out.subarray(first, first + BLOCK))
    // Beside `b`, the same: the mix less `b` alone (the soft clip taken off, `atanh`) is `a` alone, the frame-127 onset included.
    const less = (i: number) => Math.atanh(out[i] as number) - Math.atanh(others[i] as number)
    for (let i = last - 2; i <= last + 1; i++) expect(less(i), `frame ${i}`).toBeCloseTo(Math.atanh(alone[i] as number), 6)
    expect(less(last) - less(last - 1)).toBeGreaterThan(0.1)
    expect(Math.abs(less(last - 1) - less(last - 2))).toBeLessThan(1e-6)
  })

  it('note-ons on one frame inside a block, beside another track’s notes, are numbered in the clip’s order (ADR-0012 rule 1)', () => {
    const at = 300 * BLOCK + 57
    const engine = engineWith({
      a: [67, 60, 64, 62].map((pitch) => noteAt(pitch, at, 0.2, 4 * BLOCK)),
      b: [20, 57, 90].map((frame, k) => noteAt(48 + k, 300 * BLOCK + frame, 0.1, 64)),
    })
    renderLeft(engine, 301 * BLOCK)
    const track = (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get('a')!
    const numbers = Object.fromEntries(track.effectivePatch()!.voiceNotes().map(({ pitch, number }) => [pitch, number]))
    expect(numbers).toEqual({ 67: 0, 60: 1, 64: 2, 62: 3 })
  })

  it('renders the same however the output is chunked, notes on several tracks off the block grid', () => {
    const notes = {
      a: [5, 140, 141, 333, 600, 777].map((at, k) => noteAt(60 + k, at, 0.1, 97)),
      b: [0, 127, 128, 450, 901].map((at, k) => noteAt(48 + k, at, 0.2, 300)),
    }
    const whole = renderLeft(engineWith(notes), 4096, 4096)
    for (const chunk of [1, 97, 128]) expect(renderLeft(engineWith(notes), 4096, chunk), `chunks of ${chunk}`).toEqual(whole)
  })
})

describe('an instrument split at its own events', () => {
  /**
   * A global control bound to a voice gain and to a shared gain, a voice filter whose cutoff takes a curve and whose resonance a curve
   * as its base under an LFO's route, an envelope so released voices end, a shared stage that adds the control to the voices' sum frame
   * by frame, and the newest voice's velocity panned (two channels, downmixed into the boundary) on a shared gain: the global stage
   * renders a segment at a time, the voices read it, the newest voice is copied into its boundary at each segment's place (held while
   * none sounds, from the segment where the last one ended), and the shared stage reads its frames put back together. Every shared
   * parameter here reads its source frame by frame (audio rate, or a set's ramp), so the mix too is the by-hand one's; a block-rate one
   * ramps over the whole block now (I4a decision 14), not per segment.
   */
  const bound: Patch = noteGraphFrom(
    [
      { id: 'k', type: 'control', params: { value: 0.5, max: 1 } },
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator' },
      { id: 'lfo', type: 'lfo', params: { rate: 7 } },
      { id: 'f', type: 'filter', params: { cutoff: 2000 } },
      { id: 'vg', type: 'gain' },
      { id: 'env', type: 'envelope', params: { attack: 0.001, decay: 0.01, sustain: 0.5, release: 0.005 } },
      { id: 'eg', type: 'gain' },
      { id: 'out', type: 'output' },
      { id: 'd', type: 'delay' },
      { id: 'one', type: 'add', params: { b: 1 } },
      { id: 'sg', type: 'gain' },
      { id: 'pz', type: 'pan', params: { pan: 0.3 } },
      { id: 'two', type: 'gain' },
      { id: 'shared', type: 'output' },
    ],
    [
      'note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>vg.in', 'k.out>vg.param:gain', 'vg.out>eg.in', 'note.gate>env.gate', 'env.out>eg.param:gain', 'eg.out>out.in',
      'd.out>one.a', 'one.out>sg.in', 'k.out>sg.param:gain', 'sg.out>shared.in', 'note.velocity>pz.in', 'pz.out>two.param:gain', 'one.out>two.in', 'two.out>shared.in',
    ],
  )
  const patch: Patch = {
    ...bound,
    connections: [...bound.connections, { id: 'route', from: { node: 'lfo', port: 'out' }, to: { node: 'f', port: 'param:resonance' }, role: 'route', depth: 0.3 }],
  }
  const instrumentOf = (): Instrument => instrumentFromPatch(patch, RATE, 4, new SampleBank(), undefined, createTrackExpression(2), createNonFiniteCount())
  const voiceSum = (instrument: Instrument): Float32Array => (instrument as unknown as { voiceSum: Float32Array[] }).voiceSum[0] as Float32Array
  const curve = (base: number, depth: number, phase: number): Float64Array => Float64Array.from({ length: BLOCK }, (_, i) => base + depth * Math.sin(phase + i / 9))

  /** An event at a frame of its block: a note on, a note off, or neither (an off of a key that does not sound, which splits all the same). */
  interface Event {
    readonly at: number
    readonly on?: number
    readonly off?: number
  }
  const run = (instrument: Instrument, { on, off }: Event): void => {
    if (on !== undefined) instrument.noteOn(on, 0.8)
    if (off !== undefined) instrument.noteOff(off)
  }

  it('gives the voice sum, and the mix, of the same instrument rendered a segment at a time by hand, bit for bit', () => {
    const split = instrumentOf()
    const byHand = instrumentOf()
    // Each block: its events at their frames, whether a set ramps the control from its start, and whether one ramps a shared node's
    // parameter (`one`'s `b`, which the shared stage's ramp runs over the whole block). Then blocks of events that change nothing, while
    // the released voices fall silent and end, each at the end of a segment.
    const notes: ReadonlyArray<{ readonly events: readonly Event[]; readonly set?: number; readonly shared?: number }> = [
      { events: [{ at: 37, on: 60 }, { at: 87, off: 60 }, { at: 100, on: 64 }] },
      { events: [{ at: 0, on: 67 }, { at: 37, off: 64 }, { at: 87, on: 72 }] },
      { events: [], set: 0.9 },
      { events: [{ at: 1, off: 67 }, { at: 64, on: 76 }, { at: 127, off: 72 }], set: 0.2, shared: 3 },
      { events: [{ at: 50, off: 76 }], shared: 0.5 },
    ]
    const quiet = Array.from({ length: 40 }, () => ({ events: [16, 48, 80, 112].map((at) => ({ at, off: 1 })) }))
    const blocks = [...notes, ...quiet]
    let held = 0
    blocks.forEach(({ events, set, shared }: { events: readonly Event[]; set?: number; shared?: number }, b) => {
      const cutoff = curve(1500, 900, b)
      const resonance = curve(0.4, 0.2, 2 * b)
      for (const instrument of [split, byHand]) {
        if (set !== undefined) instrument.setParam('k', 'value', set)
        if (shared !== undefined) instrument.setParam('one', 'b', shared)
      }
      // Whole: the curves for the block, its events at their frames.
      split.clearAutomation()
      split.setAutomationCurve('f', 'cutoff', cutoff)
      split.setAutomationCurve('f', 'resonance', resonance)
      let k = 0
      while (k < events.length && events[k]!.at === 0) run(split, events[k++]!)
      let output: Float32Array
      if (k === events.length) output = split.render(BLOCK)[0]!.slice(0, BLOCK)
      else {
        split.beginBlock(BLOCK)
        let cursor = 0
        for (; k < events.length; k++) {
          split.renderPart(cursor, events[k]!.at - cursor)
          cursor = events[k]!.at
          run(split, events[k]!)
        }
        split.renderPart(cursor, BLOCK - cursor)
        output = split.endBlock()[0]!.slice(0, BLOCK)
      }
      const sum = voiceSum(split).slice(0, BLOCK)
      // By hand: a render per segment, each with its stretch of the curves, as the engine rendered every track before I4a.
      const handOutput = new Float32Array(BLOCK)
      const handSum = new Float32Array(BLOCK)
      let cursor = 0
      k = 0
      while (k < events.length && events[k]!.at === 0) run(byHand, events[k++]!)
      for (const edge of [...events.filter(({ at }) => at > 0).map(({ at }) => at), BLOCK]) {
        byHand.clearAutomation()
        byHand.setAutomationCurve('f', 'cutoff', cutoff.slice(cursor, edge))
        byHand.setAutomationCurve('f', 'resonance', resonance.slice(cursor, edge))
        handOutput.set(byHand.render(edge - cursor)[0]!.subarray(0, edge - cursor), cursor)
        handSum.set(voiceSum(byHand).subarray(0, edge - cursor), cursor)
        // A segment after the last voice ended inside the block: the boundary holds.
        if (cursor > 0 && byHand.activeVoiceCount === 0 && split.activeVoiceCount === 0) held++
        cursor = edge
        if (k < events.length && events[k]!.at === edge) run(byHand, events[k++]!)
      }
      expect(sum, `block ${b}: the voice sum`).toEqual(handSum)
      expect(output, `block ${b}: the mix`).toEqual(handOutput)
    })
    // The voices ended in the quiet blocks, and some segment after it was held.
    expect(split.activeVoiceCount).toBe(0)
    expect(held).toBeGreaterThan(0)
  })
})

describe('an instrument split at its own events, a steal and a wide newest voice', () => {
  /**
   * Two voices, so a third note steals one, which fades out over 3 ms (ADR-0007 rule 4) from a segment after frame 0; and the newest
   * voice panned and widened to four channels (L, R, 0, 0) into a shared gain's `gain` (audio rate), so its `newest` boundary takes it
   * through the quad table's taps at each segment's place.
   */
  const patch: Patch = (() => {
    const graph = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.05, sustain: 0.6, release: 0.02 } },
        { id: 'eg', type: 'gain' },
        { id: 'out', type: 'output' },
        { id: 'p', type: 'pan', params: { pan: -0.4 } },
        { id: 'q', type: 'gain' },
        { id: 'd', type: 'delay' },
        { id: 'one', type: 'add', params: { b: 1 } },
        { id: 'wide', type: 'gain' },
        { id: 'shared', type: 'output' },
      ],
      [
        'note.pitch>osc.param:pitch', 'osc.out>eg.in', 'note.gate>env.gate', 'env.out>eg.param:gain', 'eg.out>out.in',
        'note.velocity>p.in', 'p.out>q.in', 'q.out>wide.param:gain', 'd.out>one.a', 'one.out>wide.in', 'wide.out>shared.in',
      ],
    )
    return { ...graph, nodes: graph.nodes.map((node) => (node.id === 'q' ? { ...node, channels: 4 } : node)) }
  })()
  const instrumentOf = (): Instrument => instrumentFromPatch(patch, RATE, 2, new SampleBank(), undefined, createTrackExpression(2), createNonFiniteCount())
  const voiceSum = (instrument: Instrument): Float32Array => (instrument as unknown as { voiceSum: Float32Array[] }).voiceSum[0] as Float32Array

  it('gives the voice sum and the mix of the instrument rendered a segment at a time by hand, bit for bit', () => {
    const split = instrumentOf()
    const byHand = instrumentOf()
    // Block 1 holds three note-ons at frames 10, 40 and 90: the third steals; the fade runs into block 2.
    const blocks: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [[], [[10, 60, 0.9], [40, 64, 0.5], [90, 67, 0.7]], [], [[30, 72, 0.3]], []]
    blocks.forEach((events, b) => {
      let output: Float32Array
      if (events.length === 0) output = split.render(BLOCK)[0]!.slice(0, BLOCK)
      else {
        split.beginBlock(BLOCK)
        let cursor = 0
        for (const [at, pitch, velocity] of events) {
          split.renderPart(cursor, at - cursor)
          cursor = at
          split.noteOn(pitch, velocity)
        }
        split.renderPart(cursor, BLOCK - cursor)
        output = split.endBlock()[0]!.slice(0, BLOCK)
      }
      const sum = voiceSum(split).slice(0, BLOCK)
      const handOutput = new Float32Array(BLOCK)
      const handSum = new Float32Array(BLOCK)
      let cursor = 0
      for (const edge of [...events.map(([at]) => at), BLOCK]) {
        handOutput.set(byHand.render(edge - cursor)[0]!.subarray(0, edge - cursor), cursor)
        handSum.set(voiceSum(byHand).subarray(0, edge - cursor), cursor)
        const event = events.find(([at]) => at === edge)
        if (event !== undefined) byHand.noteOn(event[1], event[2])
        cursor = edge
      }
      expect(sum, `block ${b}: the voice sum`).toEqual(handSum)
      expect(output, `block ${b}: the mix`).toEqual(handOutput)
    })
    // The third note did steal: a voice faded out.
    expect(split.voiceNotes().map(({ pitch }) => pitch)).not.toContain(60)
  })
})

describe('a glide under split renders (I4a decision 15)', () => {
  const pitchPatch: Patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], ['note.pitch>out.in'])

  /**
   * The pitch of a mono glide of 0.05 s from `from` to `to` at `rate`, in renders of `piece` frames from the gliding note's start, the
   * wheel (range 2) set to `bend` before the render that starts at frame `bendAt` (never, when absent).
   */
  const glide = (rate: number, from: number, to: number, piece: number, bend?: { readonly at: number; readonly value: number }): Float32Array => {
    const expression = createTrackExpression(2)
    const instrument = instrumentFromPatch(pitchPatch, rate, 4, new SampleBank(), undefined, expression, createNonFiniteCount())
    instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'always', time: 0.05, unit: 'seconds' } })
    instrument.noteOn(from, 1)
    instrument.render(BLOCK)
    instrument.noteOn(to, 1)
    const frames = Math.round(0.07 * rate)
    const out = new Float32Array(frames)
    for (let done = 0; done < frames; done += piece) {
      if (bend !== undefined && done <= bend.at && bend.at < done + piece) expression.bend = bend.value
      const count = Math.min(piece, frames - done)
      out.set(instrument.render(count)[0]!.subarray(0, count), done)
    }
    return out
  }

  /** The glide's line: the position after each frame, then the key; and the frame (from 0) at which it arrives. */
  const line = (rate: number, from: number, to: number) => {
    const frames = 0.05 * rate
    const step = (to - from) / frames
    return { at: (i: number) => (i + 1 >= frames ? to : from + step * (i + 1)), arrives: Math.ceil(frames - 1e-9) - 1 }
  }

  for (const piece of [128, 100, 7]) {
    it(`a mono glide of 0.05 s from 48 to 60 follows its line within 0.01 semitone and arrives within a frame (renders of ${piece} frames)`, () => {
      const out = glide(RATE, 48, 60, piece)
      const { at, arrives: lineArrives } = line(RATE, 48, 60)
      let worst = 0
      for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs((out[i] as number) - at(i)))
      expect(worst).toBeLessThan(0.01)
      const arrives = out.findIndex((pitch) => pitch === 60)
      expect(Math.abs(arrives - lineArrives)).toBeLessThanOrEqual(1)
      expect(out.subarray(arrives).every((pitch) => pitch === 60)).toBe(true)
    })
  }

  it('arrives on the line’s own frame where the glide’s frames are a whole number that a division rounds up past (44.1 kHz, 48 to 60; 48 kHz, 60 to 41)', () => {
    for (const [rate, from, to, piece] of [[44100, 48, 60, 128], [44100, 48, 60, 100], [48000, 60, 41, 7], [48000, 60, 41, 128]] as const) {
      const out = glide(rate, from, to, piece)
      const { at, arrives } = line(rate, from, to)
      const label = `${rate} Hz, ${from} to ${to}, renders of ${piece}`
      expect(out.findIndex((pitch) => pitch === to), label).toBe(arrives)
      let worst = 0
      for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs((out[i] as number) - at(i)))
      expect(worst, label).toBeLessThan(1e-4)
    }
  })

  /**
   * Each unison lane's `Note.pitch` over a mono glide of 0.05 s from 60 to 72 at 48 kHz (3 lanes, unspread), in renders of `piece`
   * frames from the gliding note's start (none with `glide` false: the key steps to 72 there), `change` applied to the instrument and
   * its wheel before the render that starts at frame `at`. The wheel is at 0.5, range 2, throughout unless `change` moves it.
   */
  const lanes = (piece: number, glide: boolean, at: number, change: (instrument: Instrument, wheel: ReturnType<typeof createTrackExpression>) => void): Float32Array[] => {
    const wheel = createTrackExpression(2)
    wheel.bend = 0.5
    const unison = { lanes: 3, detune: 0, spread: 0, blend: 1 }
    const instrument = instrumentFromPatch(pitchPatch, RATE, { count: 4, unison }, new SampleBank(), undefined, wheel, createNonFiniteCount())
    instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: glide ? 'always' : 'off', time: 0.05, unit: 'seconds' }, unison })
    instrument.noteOn(60, 1)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    instrument.noteOn(72, 1)
    const frames = Math.round(0.07 * RATE)
    const out = [0, 1, 2].map(() => new Float32Array(frames))
    const voices = (instrument as unknown as { voices: { active: boolean; laneStages: { byId: Map<string, { ios: { outputs: Float32Array[][] }[] }> }[] }[] }).voices
    for (let done = 0; done < frames; done += piece) {
      if (done <= at && at < done + piece) change(instrument, wheel)
      const count = Math.min(piece, frames - done)
      instrument.render(count)
      const voice = voices.find((candidate) => candidate.active)!
      voice.laneStages.forEach((stage, lane) => out[lane]!.set(stage.byId.get('note')!.ios[0]!.outputs[0]![0]!.subarray(0, count), done))
    }
    return out
  }
  const largestStep = (out: Float32Array): number => {
    let largest = 0
    for (let i = 1; i < out.length; i++) largest = Math.max(largest, Math.abs((out[i] as number) - (out[i - 1] as number)))
    return largest
  }
  const glideRate = 12 / (0.05 * RATE)

  it('a change of the wheel’s range while bent ramps over 128 frames, held or gliding, and so does a range set to 0', () => {
    for (const piece of [128, 7]) {
      for (const glide of [false, true]) {
        // The reviewer's case: range 2 to 12 at a bend of 0.5, 5 semitones, at the gliding note's start; a key step without a glide.
        const wider = lanes(piece, glide, 0, (_, wheel) => (wheel.bendRange = 12))
        const bound = 5 / BLOCK + (glide ? glideRate : 0) + 1e-5
        expect(largestStep(wider[0]!.subarray(1)), `renders of ${piece}, glide ${glide}: range 2 to 12`).toBeLessThanOrEqual(bound)
        expect(wider[0]![wider[0]!.length - 1]).toBe(78)
      }
      // A range set to 0 while bent, mid-glide: the semitone of bend ramps away over 128 frames.
      const none = lanes(piece, true, 1001, (_, wheel) => (wheel.bendRange = 0))
      expect(largestStep(none[0]!.subarray(1)), `renders of ${piece}: range to 0`).toBeLessThanOrEqual(1 / BLOCK + glideRate + 1e-5)
      expect(none[0]![none[0]!.length - 1]).toBe(72)
    }
  })

  it('a detune set while a glide moves ramps over 128 frames, mid-glide and in the render it arrives in', () => {
    const detuned = (instrument: Instrument) =>
      instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'always', time: 0.05, unit: 'seconds' }, unison: { lanes: 3, detune: 100, spread: 0, blend: 1 } })
    for (const [piece, at] of [[128, 1001], [128, 18 * BLOCK], [7, 1001], [7, 2394]] as const) {
      const out = lanes(piece, true, at, detuned)
      // A detune of 100 cents puts the outer lanes a semitone either side: a semitone over 128 frames, on top of the glide's rate.
      for (let lane = 0; lane < 3; lane++) {
        expect(largestStep(out[lane]!.subarray(1)), `renders of ${piece}, at ${at}, lane ${lane}`).toBeLessThanOrEqual(glideRate + 1 / BLOCK + 1e-5)
      }
      // The key 72 bent by a semitone, the outer lanes a semitone either side of it.
      expect([0, 1, 2].map((lane) => out[lane]![out[lane]!.length - 1]!).sort((x, y) => x - y)).toEqual([72, 73, 74])
    }
  })

  it('a bend moved during a glide keeps its own 128-frame ramp: no frame steps more than the glide’s rate and the bend’s slope', () => {
    // 12 semitones over 0.05 s at 48 kHz, 0.005 a frame; the wheel from 0 to 0.5 at a range of 2, a semitone over 128 frames.
    const rate = 12 / (0.05 * RATE)
    const bendSlope = 1 / BLOCK
    // Renders of 7 frames with the wheel moved mid-glide, and of 128 with it moved in the block the glide arrives in (frame 2399).
    for (const [piece, at] of [[7, 1001], [128, 18 * BLOCK]] as const) {
      const out = glide(RATE, 48, 60, piece, { at, value: 0.5 })
      let largest = 0
      for (let i = 1; i < out.length; i++) largest = Math.max(largest, Math.abs((out[i] as number) - (out[i - 1] as number)))
      expect(largest, `renders of ${piece}`).toBeLessThanOrEqual(rate + bendSlope + 1e-5)
      // And it arrives at the key bent by a semitone.
      expect(out[out.length - 1], `renders of ${piece}`).toBe(61)
    }
  })
})

describe('a lane that stops inside a target’s first block, after frames of its own', () => {
  // A block is planned before anything renders it (I4a decision 13), so a lane on a target that has not rendered yet can stop at frame
  // 17 of its first block: the frames before are the lane's, and the value handed back ramps from where it left it (ADR-0004 "Rates and
  // smoothing" rule 4), as it does after the first block. A stop at frame 0 of the first block has nothing before it: the value at once.
  const handed = (frame: number) => Float64Array.of(0.8, 0.2, frame)
  const peeked = (peek: (into: Float64Array) => boolean): Float64Array | null => {
    const into = new Float64Array(4)
    return peek(into) ? into : null
  }

  it('ramps the fader, the pan and a send level, and is the value at once from frame 0', () => {
    for (const frame of [17, 0]) {
      const strip = new ChannelStrip(1, RATE)
      strip.handBackVolumeAt(handed(frame), BLOCK)
      strip.handBackPanAt(handed(frame), BLOCK)
      const knobs = new SendKnobs(RATE)
      knobs.set({ r: 0.5 })
      knobs.handBackAt('r', handed(frame), BLOCK)
      const ramps = [
        peeked((into) => strip.peekVolume(into, 0, frame, 4)),
        peeked((into) => strip.peekPan(into, 0, frame, 4)),
        peeked((into) => knobs.peekAt('r', into, 0, frame, 4)),
      ]
      for (const ramp of ramps) {
        if (frame === 0) expect(ramp).toBeNull()
        else expect(Array.from(ramp!)).toEqual([1, 2, 3, 4].map((k) => 0.8 + ((0.2 - 0.8) * k) / 480))
      }
    }
  })

  it('ramps an instrument’s parameter', () => {
    const patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }], ['note.gate>g.in', 'g.out>out.in'])
    for (const frame of [17, 0]) {
      const instrument = instrumentFromPatch(patch, RATE, 2, new SampleBank(), undefined, createTrackExpression(2), createNonFiniteCount())
      instrument.handBackAt('g', 'gain', handed(frame), BLOCK)
      const ramp = peeked((into) => instrument.peekAt('g', 'gain', into, 0, frame, 4))
      if (frame === 0) expect(ramp).toBeNull()
      else for (let k = 0; k < 4; k++) expect(ramp![k]).toBeCloseTo(0.8 + ((0.2 - 0.8) * (k + 1)) / 480, 12)
    }
  })
})
