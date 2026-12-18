import { type ModuleDefinition, type Patch, type PatchNode, flattenScopes } from '../../src/core'
import { patchOf } from '../../src/core/examples/builder'
import { Instrument, compileInstrumentPlan, createNonFiniteCount, instrumentFromPatch } from '../../src/core/instrument'
import { SampleBank } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { type MeasuredRow, median, spread } from './timing'

/*
 * The note-on block (I4b step 2, decision 2): the cost of the block a voice starts in, the one where every part of the voice reads its
 * switch as the stage's order reaches it and a part that reads off is not run from its first frame, so a note-on costs the parts that
 * sound. A reference voice of four oscillators into an enveloped gain, three of them switched off, stored or by a binding from the note's
 * velocity (played at `NOTE_ON_VELOCITY`, below 0.5: off), against the same voice with one oscillator and with all four on.
 *
 * Each case is an instrument made from its patch (`instrumentFromPatch`, no engine, so nothing else is in the block). A note-on cycle
 * times the note-on and the block it starts in: `Instrument.noteOn` (the pool's choice, the voice's start, and its stages' restart walk,
 * `freshSwitches` and `restartHolds`) and `Instrument.render` (the voice's first block: every node at full rate); then it releases it and
 * renders untimed until the voice has ended (its release, then the 50 ms of silence a voice ends after), so every timed block is a voice
 * starting from silence, as a new note in a free voice is. A trial is `NOTE_ONS_PER_TRIAL` cycles, and its figure the timed blocks' mean
 * in µs; the cases' trials are interleaved, the order reversed on every odd trial (`timeInterleaved`'s way), after a warm-up of
 * `NOTE_ON_WARM_UP` cycles each.
 *
 * **The floor** is the one-oscillator voice's own scatter: the range of its trials, in µs. A case is within it when its median is no
 * more than that above the one-oscillator voice's.
 */

/** The velocity every note is played at: a switch bound to the velocity reads off below 0.5. */
export const NOTE_ON_VELOCITY = 0.4
export const NOTE_ON_TRIALS = 9
export const NOTE_ONS_PER_TRIAL = 300
export const NOTE_ON_WARM_UP = 300
/** The most blocks a released voice is given to end: far past its release and its 50 ms of silence. */
const MAX_TAIL_BLOCKS = 400

export interface NoteOnCase {
  /** `note-on/<name>`. */
  readonly id: string
  readonly patch: Patch
  /** The modules its uses play (I4b step 4): compiled with their scopes, as the diff compiles them. Absent: a flat patch. */
  readonly modules?: readonly ModuleDefinition[]
}

/**
 * A voice of `oscillators` sines at the note's pitch into a gain an envelope opens (5 ms attack, 5 ms release), every oscillator but the
 * first switched off as `off` says: stored off, or by a wire from the note's velocity.
 */
export const noteOnVoice = (oscillators: number, off: 'none' | 'stored' | 'velocity'): Patch => {
  const ids = Array.from({ length: oscillators }, (_, k) => `osc${k}`)
  return patchOf(
    [
      { id: 'note', type: 'note' },
      ...ids.map((id, k) => ({ id, type: 'oscillator', params: { waveform: 0, ...(k > 0 && off === 'stored' ? { active: 0 } : {}) } })),
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.005 } },
      { id: 'amp', type: 'gain', params: { gain: 0.25 } },
      { id: 'out', type: 'output' },
    ],
    [
      ...ids.flatMap((id, k) => [`note.pitch>${id}.param:pitch`, `${id}.out>amp.in`, ...(k > 0 && off === 'velocity' ? [`note.velocity>${id}.param:active`] : [])]),
      'note.gate>env.gate',
      'env.out>amp.cv',
      'amp.out>out.in',
    ],
  )
}

/** A layer module (I4b step 4): the note's pitch into a sine, its output the module's. */
export const LAYER_MODULE: ModuleDefinition = {
  id: 'note-on-layer',
  name: 'Layer',
  patch: patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }], ['note.pitch>osc.param:pitch']),
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', inner: { node: 'osc', port: 'out' } }],
  knobs: [],
}

/**
 * A voice of `uses` uses of the layer module into the gain the envelope opens, every use but the first switched off as `off` says:
 * stored off, or by a wire from the note's velocity into the use's socket.
 */
export const noteOnUses = (uses: number, off: 'none' | 'stored' | 'velocity'): Patch => {
  const ids = Array.from({ length: uses }, (_, k) => `layer${k}`)
  const flat = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.005 } },
      { id: 'amp', type: 'gain', params: { gain: 0.25 } },
      { id: 'out', type: 'output' },
    ],
    ['note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
  )
  return {
    nodes: [...flat.nodes, ...ids.map((id, k): PatchNode => ({ id, type: 'module', moduleId: LAYER_MODULE.id, x: 0, y: 0, params: k > 0 && off === 'stored' ? { active: 0 } : {} }))],
    connections: [
      ...flat.connections,
      ...ids.flatMap((id, k) => [
        { id: `${id}-out`, from: { node: id, port: 'out' }, to: { node: 'amp', port: 'in' } },
        ...(k > 0 && off === 'velocity' ? [{ id: `${id}-on`, from: { node: 'note', port: 'velocity' }, to: { node: id, port: 'param:active' } }] : []),
      ]),
    ],
  }
}

/** The module cases (I4b step 4), the one-use voice first (the floor's), then four uses with three stored off and three off by the velocity. */
export const noteOnUseCases = (): NoteOnCase[] => [
  { id: 'note-on/one-use', patch: noteOnUses(1, 'none'), modules: [LAYER_MODULE] },
  { id: 'note-on/four-uses', patch: noteOnUses(4, 'none'), modules: [LAYER_MODULE] },
  { id: 'note-on/four-uses-three-stored-off', patch: noteOnUses(4, 'stored'), modules: [LAYER_MODULE] },
  { id: 'note-on/four-uses-three-off-by-velocity', patch: noteOnUses(4, 'velocity'), modules: [LAYER_MODULE] },
]

/** The cases, the one-oscillator voice first (the floor's), then the four with all on, three stored off, three off by the velocity. */
export const noteOnCases = (): NoteOnCase[] => [
  { id: 'note-on/one-oscillator', patch: noteOnVoice(1, 'none') },
  { id: 'note-on/four-oscillators', patch: noteOnVoice(4, 'none') },
  { id: 'note-on/four-three-stored-off', patch: noteOnVoice(4, 'stored') },
  { id: 'note-on/four-three-off-by-velocity', patch: noteOnVoice(4, 'velocity') },
]

/** One case's instrument and its note-on cycle. */
export class NoteOnRun {
  readonly instrument: Instrument

  constructor(readonly noteOnCase: NoteOnCase) {
    const modules = noteOnCase.modules
    if (modules === undefined) this.instrument = instrumentFromPatch(noteOnCase.patch, SAMPLE_RATE, 8, new SampleBank(), undefined, undefined, createNonFiniteCount())
    else {
      const scoped = flattenScopes(noteOnCase.patch, modules)
      const plan = compileInstrumentPlan(scoped.patch, { sampleRate: SAMPLE_RATE, voiceWidth: 1, scopes: scoped.scopes })
      this.instrument = new Instrument(plan, SAMPLE_RATE, 8, new SampleBank(), undefined, undefined, createNonFiniteCount())
    }
  }

  /** A note started and the block it starts in, timed together (ms), the note released and rendered until its voice has ended. */
  cycle(pitch = 60): number {
    const instrument = this.instrument
    const start = performance.now()
    instrument.noteOn(pitch, NOTE_ON_VELOCITY)
    instrument.render(BLOCK_SIZE)
    const time = performance.now() - start
    instrument.noteOff(pitch)
    for (let block = 0; block < MAX_TAIL_BLOCKS && instrument.activeVoiceCount > 0; block++) instrument.render(BLOCK_SIZE)
    if (instrument.activeVoiceCount > 0) throw new Error(`${this.noteOnCase.id}: a released voice did not end`)
    return time
  }

  /** `count` cycles; the timed blocks' mean in µs. */
  trial(count: number): number {
    let total = 0
    for (let n = 0; n < count; n++) total += this.cycle()
    return (total * 1000) / count
  }
}

export interface NoteOnRow extends MeasuredRow {
  /** The median less the one-oscillator voice's, in µs. */
  readonly aboveOne: number
  /** Within the floor: `aboveOne` no more than the one-oscillator voice's range of trials. */
  readonly withinFloor: boolean
}

/** Every case's note-on block, the trials interleaved. The floor is in each row's `withinFloor`, and in the report's `floor`. */
export const measureNoteOns = (cases: readonly NoteOnCase[] = noteOnCases()): { rows: NoteOnRow[]; floor: number } => {
  const runs = cases.map((noteOnCase) => new NoteOnRun(noteOnCase))
  for (const run of runs) run.trial(NOTE_ON_WARM_UP)
  const trials = runs.map((): number[] => [])
  for (let trial = 0; trial < NOTE_ON_TRIALS; trial++) {
    for (let step = 0; step < runs.length; step++) {
      const index = trial % 2 === 0 ? step : runs.length - 1 - step
      ;(trials[index] as number[]).push((runs[index] as NoteOnRun).trial(NOTE_ONS_PER_TRIAL))
    }
  }
  const one = trials[0] as number[]
  const oneMedian = median(one)
  const floor = Math.max(...one) - Math.min(...one)
  const rows = runs.map((run, index): NoteOnRow => {
    const times = trials[index] as number[]
    const value = median(times)
    return { id: run.noteOnCase.id, unit: 'us/note-on-block', median: value, spread: spread(times), trials: times, aboveOne: value - oneMedian, withinFloor: value - oneMedian <= floor }
  })
  return { rows, floor }
}
