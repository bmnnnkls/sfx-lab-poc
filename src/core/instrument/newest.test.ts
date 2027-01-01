import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { type Patch, type PatchConnection, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { bufferKey, planStages } from './stages'
import type { RunningNode } from './executor'
import type { Voice } from './voice'
import type { VoicePool } from './voice-pool'

/*
 * The newest voice (ADR-0004 "Voices and visibility"; engine PI I2 step 8): a voice signal wired to a shared node's parameter
 * socket reads the newest sounding voice, an audio wire across the boundary still sums, and while no voice sounds the socket
 * holds the last frame it read (decision 8).
 */

const SAMPLE_RATE = 48000
const BLOCK = 128

/** The shared constant 1 the probes multiply or add to: a delay with nothing wired (a shared node, so everything after it is shared, its output 0) plus 1. */
const ONE = [{ id: 'd', type: 'delay' }, { id: 'one', type: 'add', params: { b: 1 } }]
const ONE_WIRES = ['d.out>one.a']

/** A voice envelope bound to a shared Gain's `gain` (audio rate, its buffer handed over): the instrument's output is 1 × the parameter, frame by frame. */
const envelopeOnGain = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.05, sustain: 0.5, release: 0.05 } },
      ...ONE,
      { id: 'g', type: 'gain' },
      { id: 'out', type: 'output' },
    ],
    ['note.gate>env.gate', ...ONE_WIRES, 'one.out>g.in', 'env.out>g.param:gain', 'g.out>out.in'],
  )

/** The note's frequency bound to a shared Add's `b` (block rate, ramped to its target at each block's last frame): the output is 0 + the parameter. A voice whose frequency never falls silent is freed by the safety net only, 10 s after its release. */
const frequencyOnAdd = (stored = 0): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'd', type: 'delay' }, { id: 'f', type: 'add', params: { b: stored } }, { id: 'out', type: 'output' }],
    ['d.out>f.a', 'note.frequency>f.param:b', 'f.out>out.in'],
  )

const instrumentOf = (patch: Patch, voices: number) => instrumentFromPatch(patch, SAMPLE_RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
const poolOf = (instrument: Instrument) => (instrument as unknown as { pool: VoicePool<Voice> }).pool

type Action = { readonly frame: number; readonly on: boolean; readonly pitch: number }

/** One render call between note events: which note the test expects to be the newest sounding one (null for none), and what came out. */
interface Piece {
  readonly expected: number | null
  /** The expected voice's buffer of the newest boundary over the piece, read right after the render; null for none. */
  readonly source: Float32Array | null
  /** The instrument's output over the piece, or what `read` took after the render. */
  readonly output: Float32Array
}

/** What a piece records after its render, in place of the instrument's output. */
type Read = (instrument: Instrument, output: Float32Array, count: number) => Float32Array

/**
 * Plays `actions` as the engine does: blocks of 128 frames, each split at a note event's frame, the event applied between the two
 * renders. The newest note expected is worked out from the order of the note-ons alone: of the notes whose voice still sounds (a
 * stolen voice no longer sounds its old note), the one started last.
 */
const play = (instrument: Instrument, actions: readonly Action[], frames: number, read: Read = (_, output, count) => output.slice(0, count)): Piece[] => {
  const pool = poolOf(instrument)
  const started: number[] = []
  const pieces: Piece[] = []
  let next = 0
  const renderPiece = (count: number) => {
    const sounding = new Set(pool.voices.filter((voice) => voice.active).map((voice) => voice.pitch))
    const expected = [...started].reverse().find((pitch) => sounding.has(pitch)) ?? null
    const voice = expected === null ? undefined : pool.voices.find((candidate) => candidate.active && candidate.pitch === expected)
    const output = read(instrument, instrument.render(count)[0]!, count)
    const source = voice ? voice.newestSources[0]![0]!.slice(0, count) : null
    pieces.push({ expected, source, output })
  }
  for (let block = 0; block < frames; block += BLOCK) {
    let cursor = block
    while (next < actions.length && (actions[next] as Action).frame < block + BLOCK) {
      const action = actions[next++] as Action
      if (action.frame > cursor) renderPiece(action.frame - cursor)
      cursor = action.frame
      if (action.on) {
        instrument.noteOn(action.pitch)
        started.push(action.pitch)
      } else instrument.noteOff(action.pitch)
    }
    renderPiece(block + BLOCK - cursor)
  }
  return pieces
}

/** The index of the last piece that had a newest voice. */
const lastSounding = (pieces: readonly Piece[]): number => {
  for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i]!.expected !== null) return i
  return -1
}

/** The distinct runs of expected newest notes, in order. */
const sequence = (pieces: readonly Piece[]) => pieces.map(({ expected }) => expected).filter((expected, i, all) => i === 0 || all[i - 1] !== expected)

/**
 * A chord on a pool of three, a fourth note stealing the oldest held one but the lowest and the highest (64's, which fades out in a
 * spare: ADR-0007 rule 4), the newest released first, then the two held; `offset` moves every event inside its block.
 */
const chordStealRelease = (offset: number): Action[] => [
  { frame: offset, on: true, pitch: 60 },
  { frame: 1000 + offset, on: true, pitch: 64 },
  { frame: 2000 + offset, on: true, pitch: 67 },
  { frame: 6000 + offset, on: true, pitch: 72 },
  { frame: 10000 + offset, on: false, pitch: 72 },
  { frame: 20000 + offset, on: false, pitch: 60 },
  { frame: 22000 + offset, on: false, pitch: 67 },
]

const bits = (values: Float32Array) => Array.from(new Uint32Array(values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength)))

describe('the newest voice into a shared socket', () => {
  it('plans a `newest` boundary for a wire into a socket and a `sum` one for a wire into an input, an output wired to both getting both, each its own target', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'env', type: 'envelope' }, ...ONE, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.gate>env.gate', ...ONE_WIRES, 'one.out>g.in', 'env.out>g.cv', 'env.out>g.param:gain', 'g.out>out.in'],
    )
    const key = bufferKey('env', 'out')
    expect([planStages(patch).boundaries, planStages(patch).newest]).toEqual([[key], [key]])
    const plan = compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE })
    const env = plan.voice.nodes.find((node) => node.id === 'env')!
    expect(plan.boundaries).toEqual([
      { key, kind: 'sum', source: env.outputs[0], target: expect.any(Number) },
      { key, kind: 'newest', source: env.outputs[0], target: expect.any(Number) },
    ])
    const [sum, newest] = plan.boundaries as [(typeof plan.boundaries)[0], (typeof plan.boundaries)[0]]
    expect(sum.target).not.toBe(newest.target)
    const gain = plan.shared.nodes.find((node) => node.id === 'g')!
    expect(gain.inputs[1]).toBe(sum.target) // the CV input reads the sum
    expect(gain.tables.map(({ bindings }) => bindings)).toEqual([[newest.target]]) // the socket reads the newest voice
    expect(plan.sanitize).toEqual([
      { kind: 'voice-sum', buffer: plan.voiceSum },
      { kind: 'shared-input', buffer: sum.target },
      { kind: 'shared-input', buffer: newest.target },
      { kind: 'mix', buffer: plan.mix },
    ])
  })

  it.each([0, 37])(
    'an envelope bound to a shared parameter follows the newest voice frame by frame over a chord, a steal and a release, and holds when the last voice ends (events %i frames into their blocks)',
    (offset) => {
      const pieces = play(instrumentOf(envelopeOnGain(), 3), chordStealRelease(offset), 40000)
      // Nothing before the first note (held at 0); 60, 64, 67 start; 72 steals 64's voice; 72 released, still the newest until the
      // pool frees it (these voices have no audio, so 50 ms after the release); 67 the newest of the rest; then none.
      expect(sequence(pieces)).toEqual([...(offset > 0 ? [null] : []), 60, 64, 67, 72, 67, null])
      let held = 0
      for (const [index, piece] of pieces.entries()) {
        if (piece.source) expect(bits(piece.output), `piece ${index}, newest ${piece.expected}`).toEqual(bits(piece.source))
        else expect([...piece.output], `piece ${index}, none sounding`).toEqual(new Array(piece.output.length).fill(held))
        held = piece.output[piece.output.length - 1] as number
      }
      // The steal: the note that steals is the newest from its first frame (the stolen voice, fading, never is).
      const steal = pieces.findIndex((piece) => piece.expected === 72)
      expect(pieces[steal - 1]!.expected).toBe(67)
    },
  )

  it('an envelope bound to a shared filter’s cutoff through a Map range: the cutoff the filter is given is the newest voice’s, frame by frame, and held after', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' },
        { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.05, sustain: 0.5, release: 0.05 } },
        { id: 'hz', type: 'mapRange', params: { inMin: 0, inMax: 1, outMin: 200, outMax: 4000 } },
        { id: 'amp', type: 'gain' }, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'filt', type: 'filter' }, { id: 'out', type: 'output' },
      ],
      [
        'note.pitch>osc.param:pitch', 'note.gate>env.gate', 'env.out>hz.in', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>d.in', 'd.out>filt.in',
        'hz.out>filt.param:cutoff', 'filt.out>out.in',
      ],
    )
    const instrument = instrumentOf(patch, 3)
    const filter = (instrument as unknown as { shared: { byId: ReadonlyMap<string, RunningNode> } }).shared.byId.get('filt')!
    const cutoff = filter.params.get('cutoff')!
    // The cutoff's frames as the filter got them: its buffer, or its value through the block when the source held still.
    const given: Read = (_, __, count) => {
      const buffer = filter.frame.buffers[cutoff]
      return buffer ? buffer.slice(0, count) : new Float32Array(count).fill(filter.frame.values[cutoff]!)
    }
    // Each voice's enveloped tone falls silent after its release and the pool frees it 50 ms later; its Map range, which rests at
    // 200 Hz, doesn't keep it. The cutoff then holds the last voice's 200 Hz.
    const pieces = play(instrument, chordStealRelease(37), 40000, given)
    expect(sequence(pieces)).toEqual([null, 60, 64, 67, 72, 67, null])
    let held = 0
    for (const [index, piece] of pieces.entries()) {
      if (piece.source) expect(bits(piece.output), `piece ${index}, newest ${piece.expected}`).toEqual(bits(piece.source))
      else expect([...piece.output], `piece ${index}, none sounding`).toEqual(new Array(piece.output.length).fill(held))
      held = piece.output[piece.output.length - 1] as number
    }
    expect(held).toBe(200)
  })

  it('a released voice is the newest only while its audio sounds: its Map range resting at 200 Hz doesn’t keep it, and the cutoff follows the next newest voice from the frame the pool frees it', () => {
    // The probe that found it (I2 step 8's review): the envelope through a Map range from 200 Hz kept a released voice active for the
    // 10 s safety net, pinning the shared cutoff at 200 Hz, then let it jump with no note event.
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.08, sustain: 0.3, release: 0.06 } },
        { id: 'hz', type: 'mapRange', params: { inMin: 0, inMax: 1, outMin: 200, outMax: 6000 } },
        { id: 'amp', type: 'gain' }, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'filt', type: 'filter' }, { id: 'out', type: 'output' },
      ],
      [
        'note.pitch>osc.param:pitch', 'note.gate>env.gate', 'env.out>hz.in', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>d.in', 'd.out>filt.in',
        'hz.out>filt.param:cutoff', 'filt.out>out.in',
      ],
    )
    const instrument = instrumentOf(patch, 4)
    const filter = (instrument as unknown as { shared: { byId: ReadonlyMap<string, RunningNode> } }).shared.byId.get('filt')!
    const cutoff = filter.params.get('cutoff')!
    const given: Read = (_, __, count) => {
      const buffer = filter.frame.buffers[cutoff]
      return buffer ? buffer.slice(0, count) : new Float32Array(count).fill(filter.frame.values[cutoff]!)
    }
    const release = 48000 + 37
    const actions: Action[] = [
      { frame: 37, on: true, pitch: 60 }, { frame: 1037, on: true, pitch: 64 }, { frame: 2037, on: true, pitch: 67 }, { frame: release, on: false, pitch: 67 },
    ]
    const pieces = play(instrument, actions, 4 * 48000, given)
    expect(sequence(pieces)).toEqual([null, 60, 64, 67, 64])
    for (const [index, piece] of pieces.entries()) {
      if (piece.source) expect(bits(piece.output), `piece ${index}, newest ${piece.expected}`).toEqual(bits(piece.source))
    }
    // 67's envelope falls from 0.3 in 18 ms, and its tone is then silent; the pool frees the voice 50 ms after that, at a render's end.
    const handover = pieces.findIndex((piece, index) => index > 0 && piece.expected === 64 && pieces[index - 1]!.expected === 67)
    const at = pieces.slice(0, handover).reduce((frames, piece) => frames + piece.output.length, 0)
    expect(at - release).toBeGreaterThan(0.06 * 48000)
    expect(at - release).toBeLessThan(0.08 * 48000 + BLOCK)
    // 64's cutoff at its sustain, 200 + 0.3 × 5800 Hz, from the handover on to the end.
    for (const piece of pieces.slice(handover)) expect(piece.output.every((value) => Math.abs(value - 1940) < 1e-3)).toBe(true)
  })

  /** A voice envelope (released over `release`, from a sustain of 1) through a Map range from 200 Hz into a shared filter's cutoff, and, with `audio`, a tone under a fast envelope into the filter's input. */
  const releasing = (release: number, audio: boolean) => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 1, release } },
        { id: 'fast', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 1, release: 0.01 } },
        { id: 'hz', type: 'mapRange', params: { inMin: 0, inMax: 1, outMin: 200, outMax: 6000 } },
        { id: 'amp', type: 'gain' }, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'filt', type: 'filter' }, { id: 'out', type: 'output' },
      ],
      [
        'note.gate>env.gate', 'env.out>hz.in', 'hz.out>filt.param:cutoff', 'd.out>filt.in', 'filt.out>out.in',
        ...(audio ? ['note.pitch>osc.param:pitch', 'note.gate>fast.gate', 'osc.out>amp.in', 'fast.out>amp.cv', 'amp.out>d.in'] : []),
      ],
    )
    const instrument = instrumentOf(patch, 2)
    const filter = (instrument as unknown as { shared: { byId: ReadonlyMap<string, RunningNode> } }).shared.byId.get('filt')!
    const cutoff = filter.params.get('cutoff')!
    const given: Read = (_, __, count) => {
      const buffer = filter.frame.buffers[cutoff]
      return buffer ? buffer.slice(0, count) : new Float32Array(count).fill(filter.frame.values[cutoff]!)
    }
    const pieces = play(instrument, [{ frame: 37, on: true, pitch: 60 }, { frame: 48037, on: false, pitch: 60 }], 2 * 48000, given)
    expect(sequence(pieces)).toEqual([null, 60, null])
    for (const [index, piece] of pieces.entries()) if (piece.source) expect(bits(piece.output), `piece ${index}`).toEqual(bits(piece.source))
    const last = lastSounding(pieces)
    const freed = pieces.slice(0, last + 1).reduce((frames, piece) => frames + piece.output.length, 0) - 48037
    return { freed, held: pieces[last]!.output[pieces[last]!.output.length - 1] as number }
  }

  it('a voice with no audio path lives while its output into a shared parameter moves: a 300 ms release runs to its end, and the voice is freed 50 ms after it settles', () => {
    // From a sustain of 1 the release falls for 300 ms (14400 frames), and the Map range then rests at 200 Hz, bit for bit.
    const { freed, held } = releasing(0.3, false)
    expect(freed).toBeGreaterThanOrEqual(14400 + 2400 - BLOCK)
    expect(freed).toBeLessThan(14400 + 2400 + 2 * BLOCK)
    expect(held).toBe(200) // the cutoff followed the release to its end
  })

  it('a voice with no audio path whose output moves only from one render to the next (the pitch wheel, read once a render) still moves', () => {
    // The frequency into the shared Add is constant within each render; the wheel changes it between renders after the release.
    const instrument = instrumentOf(frequencyOnAdd(), 2)
    const pool = poolOf(instrument)
    instrument.noteOn(60)
    instrument.render(BLOCK)
    instrument.noteOff(60)
    for (let block = 0; block < 60; block++) {
      instrument.expression.bend = (block % 2) * 0.5
      instrument.render(BLOCK)
      expect(pool.newest(), `block ${block}`).toBe(0) // 60 blocks is 160 ms, past the 50 ms a still output would have
    }
    // Once the wheel rests, the voice is freed after 50 ms (19 blocks of 128) of stillness.
    let blocks = 0
    while (pool.newest() >= 0 && blocks < 100) {
      instrument.render(BLOCK)
      blocks++
    }
    expect(blocks).toBe(Math.ceil(2400 / BLOCK))
  })

  it('a voice with an audio path is freed by its audio, though its output into a shared parameter still moves', () => {
    // The tone's own envelope falls in 10 ms; the slow one into the cutoff takes 300 ms, and is cut where the voice is freed.
    const { freed, held } = releasing(0.3, true)
    expect(freed).toBeGreaterThanOrEqual(480 + 2400 - BLOCK)
    expect(freed).toBeLessThan(480 + 2400 + 2 * BLOCK)
    expect(held).toBeGreaterThan(1000)
  })

  it('a route from a voice into a shared socket reads the newest voice too, not the sum', () => {
    const route: PatchConnection = { id: 'r', from: { node: 'env', port: 'out' }, to: { node: 'g', port: 'param:gain' }, role: 'route', depth: 0.5 }
    const base = envelopeOnGain()
    const routed: Patch = { ...base, connections: [...base.connections.filter((wire) => wire.to.port !== 'param:gain'), route] }
    const plan = compileInstrumentPlan(routed, { sampleRate: SAMPLE_RATE })
    const newest = plan.boundaries.find(({ kind }) => kind === 'newest')!
    expect(plan.shared.nodes.find((node) => node.id === 'g')!.tables[0]!.routes.map(({ source }) => source)).toEqual([newest.target])
    // Two voices in step: the sum would be twice one voice's envelope, the newest is one.
    const one = instrumentOf(routed, 4)
    one.noteOn(60)
    const two = instrumentOf(routed, 4)
    two.noteOn(60)
    two.noteOn(60)
    for (let block = 0; block < 40; block++) expect(bits(two.render(BLOCK)[0]!), `block ${block}`).toEqual(bits(one.render(BLOCK)[0]!))
  })

  it('at block rate the parameter reaches the newest voice’s last frame at the end of each piece, and holds that voice’s value through every frame after the last voice ends', () => {
    const pieces = play(instrumentOf(frequencyOnAdd(), 3), chordStealRelease(37), 40000)
    // The voices have no audio, only the frequency into the socket, so each is freed 50 ms after its release: 72's, then 64's and 67's.
    expect(sequence(pieces)).toEqual([null, 60, 64, 67, 72, 67, null])
    for (const [index, piece] of pieces.entries()) {
      if (!piece.source) continue
      expect(piece.output[piece.output.length - 1], `piece ${index}, newest ${piece.expected}`).toBe(piece.source[piece.source.length - 1])
    }
    const last = lastSounding(pieces) + 1
    const held = pieces[last - 1]!.source![pieces[last - 1]!.source!.length - 1] as number
    expect(held).toBeCloseTo(392, 0) // 67's frequency
    for (const piece of pieces.slice(last)) expect(piece.output.every((value) => value === held)).toBe(true)
  })

  it('holds the last frame through every frame of the block when the last voice ends on a moving signal, at audio rate', () => {
    // A tone plus 1 (inside the gain's 0 to 2) bound to the shared gain, the voice's only output: with no audio path the voice lives
    // while that output moves, which a tone always does, so the safety net frees it 10 s after its release, in the middle of a cycle.
    // The parameter then holds that render's last frame, not its moving frames.
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'lift', type: 'add', params: { b: 1 } },
        ...ONE, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>lift.a', ...ONE_WIRES, 'one.out>g.in', 'lift.out>g.param:gain', 'g.out>out.in'],
    )
    const pieces = play(instrumentOf(patch, 2), [{ frame: 0, on: true, pitch: 69 }, { frame: 1000, on: false, pitch: 69 }], 490000)
    expect(sequence(pieces)).toEqual([69, null])
    const last = lastSounding(pieces)
    // Freed at the end of the render in which 10 s since the release are complete.
    const freedAt = pieces.slice(0, last + 1).reduce((frames, piece) => frames + piece.output.length, 0)
    expect(freedAt - 1000).toBeGreaterThanOrEqual(480000)
    expect(freedAt - 1000).toBeLessThan(480000 + BLOCK)
    const lastSource = pieces[last]!.source!
    expect(new Set(lastSource).size).toBeGreaterThan(64) // it moved through the last render
    for (const piece of pieces.slice(0, last + 1)) expect(bits(piece.output)).toEqual(bits(piece.source!))
    const held = lastSource[lastSource.length - 1] as number
    for (const piece of pieces.slice(last + 1)) expect(piece.output.every((value) => value === held)).toBe(true)
  })

  it('reads 0 before any voice has sounded, not the stored value under the binding (as ADR-0008 has a source that never ran)', () => {
    const instrument = instrumentOf(frequencyOnAdd(5), 2)
    for (let block = 0; block < 4; block++) expect(instrument.render(BLOCK)[0]!.every((value) => value === 0)).toBe(true)
    const gain = instrumentOf(envelopeOnGain(), 2)
    expect(gain.render(BLOCK)[0]!.every((value) => value === 0)).toBe(true)
  })

  it('an audio wire across the boundary still sums, and an output feeding an input and a socket sends the sum to one and the newest voice to the other', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.03, sustain: 0.4, release: 0.05 } },
        ...ONE,
        { id: 'g', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.gate>env.gate', ...ONE_WIRES, 'one.out>g.in', 'env.out>g.cv', 'env.out>g.param:gain', 'g.out>out.in'],
    )
    const instrument = instrumentOf(patch, 4)
    const pool = poolOf(instrument)
    // Three notes at different points of their envelopes when they meet.
    const pitches = [60, 64, 67]
    let checked = 0
    for (let block = 0; block < 60; block++) {
      if (block < 3) instrument.noteOn(pitches[block] as number)
      if (block === 40) instrument.noteOff(67)
      const newest = pool.newest()
      const sounding = pool.voices.filter((voice: Voice) => voice.active)
      const output = instrument.render(BLOCK)[0]!
      // The CV is the envelopes of the voices that rendered added up in slot order, each sum rounded to float32 as the boundary's buffer holds it.
      for (let i = 0; i < BLOCK; i++) {
        let sum = 0
        for (const voice of sounding) sum = Math.fround(sum + (voice.boundarySources[0] as Float32Array)[i]!)
        const gain = pool.voices[newest]!.newestSources[0]![0]![i]!
        expect(output[i], `block ${block}, frame ${i}`).toBe(Math.fround(gain * sum))
        checked++
      }
    }
    expect(checked).toBe(60 * BLOCK)
  })
})

describe('the newest voice at the edges', () => {
  /** The instrument's output over `frames`, bit for bit equal to the newest voice's envelope over the same frames. */
  const followsNewest = (instrument: Instrument, frames: number) => {
    const pool = poolOf(instrument)
    const newest = pool.newest()
    const output = instrument.render(frames)[0]!.slice(0, frames)
    expect(bits(output)).toEqual(bits(pool.voices[newest]!.newestSources[0]![0]!.slice(0, frames)))
  }

  it('a note that steals a releasing voice is the newest, in renders of 7 frames', () => {
    const instrument = instrumentOf(envelopeOnGain(), 2)
    const pool = poolOf(instrument)
    instrument.noteOn(60)
    instrument.render(BLOCK)
    instrument.noteOn(64)
    instrument.render(BLOCK)
    instrument.noteOff(60)
    instrument.render(100)
    const released = pool.voices.findIndex((voice) => voice.pitch === 60)
    instrument.noteOn(67) // no voice free: steals the releasing one, 60's, before the older held one would be; 67 starts in a spare
    expect(pool.voices[released]!.fading).toBe(true)
    expect(pool.newest()).not.toBe(released)
    expect(pool.voices[pool.newest()]!.pitch).toBe(67)
    for (let piece = 0; piece < 5; piece++) followsNewest(instrument, 7)
  })

  it('with one voice the stealing note is the newest at once', () => {
    const instrument = instrumentOf(envelopeOnGain(), 1)
    instrument.noteOn(60)
    instrument.render(BLOCK)
    instrument.noteOn(64)
    expect(poolOf(instrument).voices[0]!.fading).toBe(true)
    expect(poolOf(instrument).voices[poolOf(instrument).newest()]!.pitch).toBe(64)
    followsNewest(instrument, BLOCK)
  })

  it('a note on and off before an empty render is the newest from the next one, then held once its voice is freed', () => {
    const instrument = instrumentOf(envelopeOnGain(), 2)
    const pool = poolOf(instrument)
    instrument.noteOn(60)
    instrument.noteOff(60)
    expect(instrument.render(0)).toBeDefined()
    expect(pool.newest()).toBe(0)
    followsNewest(instrument, BLOCK)
    let last = 0
    for (let block = 0; block < 40 && pool.newest() >= 0; block++) last = instrument.render(BLOCK)[0]![BLOCK - 1] as number
    expect(pool.newest()).toBe(-1)
    expect(instrument.render(BLOCK)[0]!.every((value) => value === last)).toBe(true)
  })
})

describe('the newest sounding voice', () => {
  it('is the active voice whose note started last, a stolen one restarting included, whatever slot it sits in', () => {
    const instrument = instrumentOf(envelopeOnGain(), 3)
    const pool = poolOf(instrument)
    expect(pool.newest()).toBe(-1)
    for (const pitch of [60, 64, 67]) instrument.noteOn(pitch)
    expect(pool.voices[pool.newest()]!.pitch).toBe(67)
    instrument.noteOn(72) // steals slot 1, 64's (the lowest and the highest are kept), cut in place: its note never rendered
    expect(pool.newest()).toBe(1)
    expect(pool.voices[1]!.pitch).toBe(72)
    instrument.noteOff(72) // releasing: still sounding, still the newest
    instrument.render(BLOCK)
    expect(pool.newest()).toBe(1)
  })

  it('is the voice whose indicators the readouts show, not the last active slot', () => {
    const patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'show', type: 'display' }], ['note.frequency>show.in'])
    const instrument = instrumentOf(patch, 3)
    for (const pitch of [60, 64, 67, 72]) instrument.noteOn(pitch) // 72 steals slot 1, 64's; slot 2 still plays 67
    instrument.render(BLOCK)
    expect(instrument.readouts().show).toBeCloseTo(523.25, 1)
  })
})

describe('the newest voice’s copy as a sanitizing point', () => {
  it('a non-finite voice signal into a shared socket is zeroed and counted at the shared input, and the socket holds 0 after the voice ends', () => {
    // The gate times 1e30 times 1e30 in the voice, Infinity while the note is held, bound to the shared gain.
    const patch = noteGraphFrom(
      [
        { id: 'c', type: 'constant', params: { value: 1e5 } }, { id: 'm1', type: 'multiply' }, { id: 'm2', type: 'multiply' }, { id: 'm3', type: 'multiply' },
        { id: 'note', type: 'note' }, { id: 'g1', type: 'gain' }, { id: 'big', type: 'gain' },
        ...ONE, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' },
      ],
      [
        'c.out>m1.a', 'c.out>m1.b', 'm1.out>m2.a', 'm1.out>m2.b', 'm2.out>m3.a', 'm1.out>m3.b',
        'note.gate>g1.in', 'm3.out>g1.cv', 'g1.out>big.in', 'm3.out>big.cv',
        ...ONE_WIRES, 'one.out>g.in', 'big.out>g.param:gain', 'g.out>out.in',
      ],
    )
    const nonFinite = createNonFiniteCount()
    const instrument = instrumentFromPatch(patch, SAMPLE_RATE, 2, new SampleBank(), undefined, undefined, nonFinite)
    instrument.noteOn(69)
    for (let block = 0; block < 60; block++) {
      if (block === 10) instrument.noteOff(69)
      expect(instrument.render(BLOCK)[0]!.every((value) => value === 0), `block ${block}`).toBe(true)
    }
    // The gate rises a frame into the note's first block, and falls at the release.
    expect(nonFinite.frames).toBe(10 * BLOCK - 1)
    expect(poolOf(instrument).newest()).toBe(-1)
  })
})

describe('the instrument’s mix as a sanitizing point', () => {
  /**
   * A voice tone into the Output (the voice sum), and a shared sink that is Infinity while a note's gate is up and 0 otherwise: the
   * gate through a delay at mix 0 (a shared node, its input passed on), times 1e30 in one Gain and 1e30 again in another. With
   * `finite`, the second Gain has no CV and the sink is 1e30 instead.
   */
  const patch = (finite: boolean): Patch =>
    noteGraphFrom(
      [
        { id: 'c', type: 'constant', params: { value: 1e5 } }, { id: 'm1', type: 'multiply' }, { id: 'm2', type: 'multiply' }, { id: 'm3', type: 'multiply' },
        { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'vout', type: 'output' },
        { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'g1', type: 'gain' }, { id: 'g2', type: 'gain' }, { id: 'out', type: 'output' },
      ],
      [
        'c.out>m1.a', 'c.out>m1.b', 'm1.out>m2.a', 'm1.out>m2.b', 'm2.out>m3.a', 'm1.out>m3.b',
        'note.pitch>osc.param:pitch', 'osc.out>vout.in',
        'note.gate>d.in', 'm3.out>g1.in', 'd.out>g1.cv', 'g1.out>g2.in', ...(finite ? [] : ['m3.out>g2.cv']), 'g2.out>out.in',
      ],
    )

  it('a non-finite frame from a shared sink is zeroed and counted at the mix, and every finite frame keeps its bits', () => {
    const run = (finite: boolean) => {
      const nonFinite = createNonFiniteCount()
      const instrument = instrumentFromPatch(patch(finite), SAMPLE_RATE, 2, new SampleBank(), undefined, undefined, nonFinite)
      const out = new Float32Array(40 * BLOCK)
      for (let block = 0; block < 40; block++) {
        if (block === 3) instrument.noteOn(69)
        if (block === 20) instrument.noteOff(69)
        out.set(instrument.render(BLOCK)[0]!, block * BLOCK)
      }
      return { out, counted: nonFinite.frames }
    }
    const broken = run(false)
    const reference = run(true)
    // Where the gate is up the reference's sink adds 1e30; there the broken render's sink is Infinity, and its mix is 0.
    const gated = [...reference.out.keys()].filter((i) => Math.abs(reference.out[i]!) > 1e29)
    expect(gated.length).toBeGreaterThan(16 * BLOCK)
    expect(broken.counted).toBe(gated.length)
    expect(reference.counted).toBe(0)
    for (const i of gated) expect(broken.out[i]).toBe(0)
    const elsewhere = [...broken.out.keys()].filter((i) => !gated.includes(i))
    expect(elsewhere.some((i) => broken.out[i] !== 0)).toBe(true) // the voice's tone, before and after the gate
    expect(bits(Float32Array.from(elsewhere, (i) => broken.out[i]!))).toEqual(bits(Float32Array.from(elsewhere, (i) => reference.out[i]!)))
  })
})
