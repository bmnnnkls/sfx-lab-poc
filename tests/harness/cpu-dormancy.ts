import { ACTIVE_PARAM, MAX_BLOCK_FRAMES } from '../../src/core/dsp'
import type { Channels } from '../../src/core/dsp/types'
import { FxGraph, Instrument, compileInstrumentPlan, createNonFiniteCount, fxGraphFromPatch } from '../../src/core/instrument'
import { walkDormancy } from '../../src/core/instrument/dormancy'
import type { RunningStage } from '../../src/core/instrument/executor'
import { setDormancyDefault } from '../../src/core/instrument/plan-dormancy'
import { WALK } from '../../src/core/instrument/switch'
import type { Patch, PatchConnection, PatchNode } from '../../src/core/patch'
import { SampleBank } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { graphOf } from './cpu-modulation'
import { RING_BLOCKS, TRIAL_BLOCKS, WARM_UP_BLOCKS, ringFor } from './cpu-nodes'
import { flagshipPatch } from './patches'
import { type MeasuredRow, measuredRow, median, timeInterleaved } from './timing'

/*
 * Dormancy's cost (I4b step 6; ADR-0008's "a disabled branch costs 0 µs", the exit criteria's "a disabled or dormant branch measures 0 µs
 * within the harness's floor against the same patch without the branch").
 *
 * **The pairs.** The modulated-parameter runner's insert graph (`cpu-modulation.ts`'s `graphOf`: *Track in*, a filter, *Track out*), and a
 * branch beside it: an oscillator into a filter whose cutoff an LFO moves, into a reverb, into a gain, to *Track out*: about three times the
 * graph's own cost when it runs. Each way of not running it is a pair, the patch with the branch (heavy) and the patch without it (light):
 * * `switched-off`: every node of the branch stored off (its own switch);
 * * `off-reader`: only the branch's last gain stored off: the rest dormant backward (ADR-0008 rule 7) from the second block;
 * * `unwired`: the branch's reverb wired to nothing (no gain): not heard, skipped from its creation (decision 18);
 * * `selector`: a selector stand-in made of `active` bindings: two branches, a control `k` at 1 bound to the first's gain and through a
 *   compare (its inverse) to the second's; the light patch has the selector, the first branch and the second's gain alone, without the
 *   second branch before it.
 * Each pair's patches are timed interleaved, trial by trial (`timeInterleaved`), on the noise ring the executor rows play, and measured
 * as paired differences: each trial's heavy time less the light time taken next to it, so what the machine does meanwhile lands on both.
 * The figure is the median of those differences; the floor is their spread (largest less smallest), in µs. A pair is within the floor
 * when the heavy patch costs no more than that above the light one (one that measures faster is within it).
 *
 * **The sleeping return** (I4b step 7, ADR-0008 rule 9): a return's graph, *Return in* into a reverb into *Track out*, at two channels,
 * given noise for a while and then silence until the reverb sleeps (its tail passed), against the empty return (*Return in* into *Track
 * out*), both timed on silence, as paired differences (`dormancy/sleeping-return/with-reverb` and `/empty`). What is left above the empty
 * return is the entry scan (every frame of both channels read once a block, while the reverb listens) and the sleeping reverb's check of it.
 *
 * **The voice-stage pair.** The flagship reference voice (`patches.ts`) at 8 voices × 4 lanes, a chord of eight held, with a branch
 * (an oscillator on the note's pitch, an LFO on a filter's cutoff, in the voice; a reverb and a gain, in the shared stage, to an output of
 * its own) made dormant by its gain stored off, against the flagship alone (`dormancy/voice-off-reader/with-branch` and `/without`); and,
 * to find where the cost goes, the same branch with its gain in the voice (no reverb: the branch crosses no voice→shared boundary,
 * `dormancy/voice-off-reader/local`), timed interleaved with the two.
 *
 * **The walk.** The flagship reference voice (`patches.ts`) at 32 voices × 4 lanes, with its third saw switched by the note's velocity (a
 * bound switch, so a note-on walks: `RESTLESS`), a chord of eight held: one voice's walk (its four lane copies' `walkDormancy`) timed as the
 * engine runs it at a block's end, with every part running (`walk/flagship-32x4/running`) and with the voice's `Level` gain off, the rest of
 * the voice dormant (`walk/flagship-32x4/level-off`); and in place, a block of the instrument with `Level` toggled every block (a fade
 * reversed mid-way walks only where it began) and every third block (each fade runs to its end: a walk at each start and end), walked and
 * with the walks off (`static`), interleaved (`walk/flagship-32x4/toggled`, `toggled-3` and their `-static`), and a chord's note-ons with
 * their first two blocks, walked and not (`walk/flagship-32x4/note-on`, `.../note-on-static`).
 */

export const DORMANCY_TRIALS = 9
const MIN_TRIAL_MS = 20

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const wire = (id: string, from: string, to: string, route?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const at = to.indexOf('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, ...(route === undefined ? {} : { role: 'route' as const, depth: route }) }
}

/** The branch `b` (ids prefixed `b`): an oscillator, a filter its LFO moves, a reverb, and (`gain`) a gain to *Track out*; `off` stored off. */
const branch = (b: string, off: readonly string[], gain = true): { readonly nodes: PatchNode[]; readonly connections: PatchConnection[] } => {
  const at = (id: string, params: Record<string, number>): Record<string, number> => (off.includes(id) ? { ...params, [ACTIVE_PARAM]: 0 } : params)
  return {
    nodes: [
      node(`${b}osc`, 'oscillator', at('osc', { waveform: 1, pitch: 45 })),
      node(`${b}lfo`, 'lfo', at('lfo', { rate: 3 })),
      node(`${b}flt`, 'filter', at('flt', { cutoff: 1200, resonance: 2 })),
      node(`${b}rev`, 'reverb', at('rev', {})),
      ...(gain ? [node(`${b}g`, 'gain', at('g', { gain: 0.3 }))] : []),
    ],
    connections: [
      wire(`${b}1`, `${b}osc.out`, `${b}flt.in`),
      wire(`${b}2`, `${b}lfo.out`, `${b}flt.param:cutoff`, 0.1),
      wire(`${b}3`, `${b}flt.out`, `${b}rev.in`),
      ...(gain ? [wire(`${b}4`, `${b}rev.out`, `${b}g.in`), wire(`${b}5`, `${b}g.out`, 'out.in')] : []),
    ],
  }
}

/** `base` with each of `parts` added. */
const withParts = (base: Patch, ...parts: ReadonlyArray<{ readonly nodes: readonly PatchNode[]; readonly connections: readonly PatchConnection[] }>): Patch => ({
  nodes: [...base.nodes, ...parts.flatMap((part) => part.nodes)],
  connections: [...base.connections, ...parts.flatMap((part) => part.connections)],
})

export interface DormancyPair {
  /** `dormancy/<way>`. */
  readonly id: string
  readonly heavy: Patch
  readonly light: Patch
  /** The heavy patch's nodes that must never run once it has run a block (the branch). */
  readonly asleep: readonly string[]
}

/** The four pairs (see the header). */
export const dormancyPairs = (): DormancyPair[] => {
  const base = graphOf('filter')
  const ids = (b: string, gain = true): string[] => ['osc', 'lfo', 'flt', 'rev', ...(gain ? ['g'] : [])].map((id) => `${b}${id}`)
  // The selector stand-in: a control at 1 on the first branch's gain, its inverse (0.5 > k) on the second's.
  const selector = {
    nodes: [node('k', 'control', { value: 1 }), node('inv', 'compare', { a: 0.5 })],
    connections: [wire('k1', 'k.out', 'ag.param:active'), wire('k2', 'k.out', 'inv.param:b')],
  }
  // The second branch's end, a gain switched by the inverse: the selector's in both patches; the heavy one has the branch before it.
  const second = { nodes: [node('bg', 'gain', { gain: 0.3 })], connections: [wire('k3', 'inv.out', 'bg.param:active'), wire('k4', 'bg.out', 'out.in')] }
  const before = branch('b', [], false)
  return [
    { id: 'dormancy/switched-off', heavy: withParts(base, branch('b', ['osc', 'lfo', 'flt', 'rev', 'g'])), light: base, asleep: ids('b') },
    { id: 'dormancy/off-reader', heavy: withParts(base, branch('b', ['g'])), light: base, asleep: ids('b') },
    { id: 'dormancy/unwired', heavy: withParts(base, branch('b', [], false)), light: base, asleep: ids('b', false) },
    {
      id: 'dormancy/selector',
      heavy: withParts(base, selector, branch('a', []), second, before, { nodes: [], connections: [wire('b4', 'brev.out', 'bg.in')] }),
      light: withParts(base, selector, branch('a', []), second),
      asleep: ids('b', false),
    },
  ]
}

/** An insert graph of `patch` on the noise ring; `run(blocks)` is the timed part. */
export class PairCase {
  private slot = 0
  readonly graph: FxGraph
  private readonly input = ringFor('noise', MAX_BLOCK_FRAMES).map((block): Channels => [block])
  last: Float32Array = new Float32Array(0)

  constructor(readonly id: string, patch: Patch) {
    this.graph = fxGraphFromPatch(patch, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
  }

  run(blocks: number): void {
    const { graph, input } = this
    for (let block = 0; block < blocks; block++) {
      this.last = graph.process(input[this.slot] as Channels, BLOCK_SIZE)[0] as Float32Array
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }
}

export interface DormancyRow extends MeasuredRow {
  /** The median of the paired differences, heavy less light, trial by trial, in µs (on a heavy row). */
  readonly aboveLight?: number
  /** The spread of those differences (largest less smallest), in µs: the floor (on a heavy row). */
  readonly floor?: number
  /** `aboveLight` no more than `floor`: a heavy patch that measures faster is within it. */
  readonly withinFloor?: boolean
}

/** A heavy row against its light one, from their trials taken side by side: the paired differences' median and spread (see the header). */
export const paired = (heavy: MeasuredRow, light: MeasuredRow): DormancyRow => {
  const differences = heavy.trials.map((trial, k) => trial - (light.trials[k] as number))
  const aboveLight = median(differences)
  const floor = Math.max(...differences) - Math.min(...differences)
  return { ...heavy, aboveLight, floor, withinFloor: aboveLight <= floor }
}

/** Blocks a trial runs for a case that took `ms` for `probe` blocks: at least `MIN_TRIAL_MS`, never fewer than `TRIAL_BLOCKS`, in hundreds. */
const trialBlocks = (ms: number, probe: number): number => Math.max(TRIAL_BLOCKS, Math.ceil((MIN_TRIAL_MS * probe) / ms / 100) * 100)

/** Every pair, both patches warmed up, then timed interleaved: a row per patch, the heavy one with its difference and the floor. */
export const measureDormancyPairs = (pairs: readonly DormancyPair[] = dormancyPairs()): DormancyRow[] => {
  const cases = pairs.flatMap((pair) => [new PairCase(`${pair.id}/with-branch`, pair.heavy), new PairCase(`${pair.id}/without`, pair.light)])
  for (const each of cases) each.run(WARM_UP_BLOCKS)
  const blocks = cases.map((each) => {
    const start = performance.now()
    each.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((each, index) => () => each.run(blocks[index] as number)), DORMANCY_TRIALS)
  const rows = cases.map((each, index) => measuredRow(each.id, 'us/block', times[index] as number[], blocks[index] as number, 1000))
  return rows.map((row, index): DormancyRow => (index % 2 === 1 ? row : paired(row, rows[index + 1] as MeasuredRow)))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The sleeping return

/** A return's graph: *Return in* to *Track out*, through a reverb (`reverb`) or straight. */
export const returnPatch = (reverb: boolean): Patch => ({
  nodes: [node('in', 'returnIn'), ...(reverb ? [node('rev', 'reverb', { mix: 1 })] : []), node('out', 'trackOut')],
  connections: reverb ? [wire('r1', 'in.out', 'rev.in'), wire('r2', 'rev.out', 'out.in')] : [wire('r1', 'in.out', 'out.in')],
})

/** The blocks of noise a sleeping-return case is given before its silence, and the blocks of silence before it is timed (past the reverb's tail, 3.2 s). */
export const RETURN_SOUND_BLOCKS = 200
export const RETURN_SILENT_BLOCKS = 1600

/** A return's graph of `patch` at two channels: `sound(blocks)` plays noise into it, `run(blocks)`, the timed part, silence. */
export class ReturnCase {
  private slot = 0
  readonly graph: FxGraph
  private readonly noise = ringFor('noise', MAX_BLOCK_FRAMES).map((block): Channels => [block, block])
  private readonly silence: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]

  constructor(readonly id: string, patch: Patch) {
    this.graph = fxGraphFromPatch(patch, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount(), 2, 2)
  }

  sound(blocks: number): void {
    for (let block = 0; block < blocks; block++) {
      this.graph.process(this.noise[this.slot] as Channels, BLOCK_SIZE)
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }

  run(blocks: number): void {
    const { graph, silence } = this
    for (let block = 0; block < blocks; block++) graph.process(silence, BLOCK_SIZE)
  }
}

/** The sleeping return against the empty one (see the header): both given noise, then silence until the reverb sleeps, then timed. */
export const measureSleepingReturn = (): DormancyRow[] => {
  const cases = [new ReturnCase('dormancy/sleeping-return/with-reverb', returnPatch(true)), new ReturnCase('dormancy/sleeping-return/empty', returnPatch(false))]
  for (const each of cases) {
    each.sound(RETURN_SOUND_BLOCKS)
    each.run(RETURN_SILENT_BLOCKS)
    each.run(WARM_UP_BLOCKS)
  }
  const blocks = cases.map((each) => {
    const start = performance.now()
    each.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((each, index) => () => each.run(blocks[index] as number)), DORMANCY_TRIALS)
  const rows = cases.map((each, index) => measuredRow(each.id, 'us/block', times[index] as number[], blocks[index] as number, 1000))
  return [paired(rows[0] as MeasuredRow, rows[1] as MeasuredRow), rows[1] as MeasuredRow]
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The voice-stage pair

export const VOICE_PAIR_VOICES = 8
export const VOICE_PAIR_LANES = 4

/** The flagship with the branch `v_`: dormant by its gain stored off; `crossing`, its reverb and gain in the shared stage (else its gain in the voice). */
export const voicePairPatch = (branchOn: boolean, crossing = true): Patch => {
  const patch = flagshipPatch()
  if (!branchOn) return patch
  const off = { gain: 0.3, [ACTIVE_PARAM]: 0 }
  return {
    nodes: [
      ...patch.nodes,
      node('v_osc', 'oscillator', { waveform: 1 }),
      node('v_lfo', 'lfo', { rate: 3 }),
      node('v_flt', 'filter', { cutoff: 1200, resonance: 2 }),
      ...(crossing ? [node('v_rev', 'reverb'), node('v_g', 'gain', off), node('v_out', 'output')] : [node('v_g', 'gain', off)]),
    ],
    connections: [
      ...patch.connections,
      wire('v1', 'n_note.pitch', 'v_osc.param:pitch'),
      wire('v2', 'v_osc.out', 'v_flt.in'),
      wire('v3', 'v_lfo.out', 'v_flt.param:cutoff', 0.1),
      ...(crossing
        ? [wire('v4', 'v_flt.out', 'v_rev.in'), wire('v5', 'v_rev.out', 'v_g.in'), wire('v6', 'v_g.out', 'v_out.in')]
        : [wire('v4', 'v_flt.out', 'v_g.in'), wire('v5', 'v_g.out', 'n_out.in')]),
    ],
  }
}

/** The voice-stage branch's nodes, which never run once the voices have run their first blocks. */
export const VOICE_BRANCH = ['v_osc', 'v_lfo', 'v_flt'] as const

/** An instrument of `patch` at 8 × 4 with the chord held; `run(blocks)` is the timed part. */
export class VoicePairCase {
  readonly instrument: Instrument
  last: Float32Array = new Float32Array(0)

  constructor(readonly id: string, patch: Patch) {
    const plan = compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE, voiceWidth: 2 })
    this.instrument = new Instrument(plan, SAMPLE_RATE, { count: VOICE_PAIR_VOICES, unison: { lanes: VOICE_PAIR_LANES, detune: 12, spread: 0.5, blend: 1 } }, new SampleBank(), undefined, undefined, createNonFiniteCount())
    for (const pitch of CHORD) this.instrument.noteOn(pitch, 0.8)
  }

  run(blocks: number): void {
    for (let block = 0; block < blocks; block++) this.last = this.instrument.render(BLOCK_SIZE)[0] as Float32Array
  }
}

/** The voice-stage pair (see the header), warmed up and timed interleaved: the heavy row with its difference and the floor, the light row, the local row with its difference. */
export const measureVoicePair = (): DormancyRow[] => {
  const cases = [new VoicePairCase('dormancy/voice-off-reader/with-branch', voicePairPatch(true)), new VoicePairCase('dormancy/voice-off-reader/without', voicePairPatch(false)), new VoicePairCase('dormancy/voice-off-reader/local', voicePairPatch(true, false))]
  for (const each of cases) each.run(WARM_UP_BLOCKS)
  const blocks = cases.map((each) => {
    const start = performance.now()
    each.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((each, index) => () => each.run(blocks[index] as number)), DORMANCY_TRIALS)
  const rows = cases.map((each, index) => measuredRow(each.id, 'us/block', times[index] as number[], blocks[index] as number, 1000))
  const light = rows[1] as MeasuredRow
  return rows.map((row, index): DormancyRow => (index === 1 ? row : paired(row, light)))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The walk

/** The flagship reference voice with its third saw switched by the note's velocity (above 0.25: on): a bound switch, so a note-on walks. */
export const walkPatch = (): Patch => {
  const patch = flagshipPatch()
  return {
    nodes: [...patch.nodes, node('n_layer', 'compare', { b: 0.25 })],
    connections: [...patch.connections, wire('n_layer1', 'n_note.velocity', 'n_layer.a'), wire('n_layer2', 'n_layer.out', 'n_osc3.param:active')],
  }
}

export const WALK_VOICES = 32
export const WALK_LANES = 4
/** The chord held while the walk is timed: eight notes. */
const CHORD = [48, 52, 55, 59, 62, 65, 69, 72]
const WALKS_PER_TRIAL = 400

/** The flagship at 32 × 4, compiled with `mode`'s dormancy, a chord held over `blocks` blocks. */
export const walkInstrument = (mode: 'walk' | 'static' = 'walk'): Instrument => {
  setDormancyDefault(mode)
  try {
    const plan = compileInstrumentPlan(walkPatch(), { sampleRate: SAMPLE_RATE, voiceWidth: 2 })
    return new Instrument(plan, SAMPLE_RATE, { count: WALK_VOICES, unison: { lanes: WALK_LANES, detune: 12, spread: 0.5, blend: 1 } }, new SampleBank(), undefined, undefined, createNonFiniteCount())
  } finally {
    setDormancyDefault('walk')
  }
}

/** The lane copies of every sounding voice of `instrument`, voice by voice. */
export const soundingCopies = (instrument: Instrument): RunningStage[][] => {
  const running = instrument.running()
  return instrument.voiceNotes().map((note) => [...(running.copies[note.slot] as readonly RunningStage[])])
}

/** One voice's walk (its lanes' `walkDormancy`, as `Instrument.walk` runs them), `count` times over the sounding voices, in ms. */
const timeVoiceWalks = (instrument: Instrument, count: number): number => {
  const running = instrument.running()
  const voices = soundingCopies(instrument)
  const start = performance.now()
  for (let k = 0; k < count; k++) {
    const lanes = voices[k % voices.length] as RunningStage[]
    for (let lane = 0; lane < lanes.length; lane++) {
      const copy = lanes[lane] as RunningStage
      copy.switchEvents[WALK] = 1
      walkDormancy(copy, running.shared)
    }
  }
  return performance.now() - start
}

/** `blocks` blocks of `instrument`, with `Level` toggled every `every` blocks (`phase` its count and value), in ms. */
const timeToggled = (instrument: Instrument, blocks: number, phase: { value: number; at: number }, every: number): number => {
  const start = performance.now()
  for (let block = 0; block < blocks; block++) {
    if (phase.at++ % every === 0) {
      instrument.setParam('n_level', ACTIVE_PARAM, phase.value)
      phase.value = 1 - phase.value
    }
    instrument.render(BLOCK_SIZE)
  }
  return performance.now() - start
}

/** The chord's note-ons and the two blocks after (the walk at the first block's end), then released and rendered until silent: ms timed. */
const timeChord = (instrument: Instrument): number => {
  const start = performance.now()
  for (const pitch of CHORD) instrument.noteOn(pitch, 0.8)
  instrument.render(BLOCK_SIZE)
  instrument.render(BLOCK_SIZE)
  const time = performance.now() - start
  for (const pitch of CHORD) instrument.noteOff(pitch)
  for (let block = 0; block < 400 && instrument.activeVoiceCount > 0; block++) instrument.render(BLOCK_SIZE)
  return time
}

/** The walk's rows (see the header): µs per voice walk, and the toggled and note-on blocks walked and not. */
export const measureWalk = (): MeasuredRow[] => {
  const held = walkInstrument()
  for (const pitch of CHORD) held.noteOn(pitch, 0.8)
  for (let block = 0; block < 20; block++) held.render(BLOCK_SIZE)
  // Every part running, then the voice's Level off and the rest of it dormant.
  timeVoiceWalks(held, WALKS_PER_TRIAL)
  const running = Array.from({ length: DORMANCY_TRIALS }, () => (timeVoiceWalks(held, WALKS_PER_TRIAL) * 1000) / WALKS_PER_TRIAL)
  held.setParam('n_level', ACTIVE_PARAM, 0)
  for (let block = 0; block < 40; block++) held.render(BLOCK_SIZE)
  timeVoiceWalks(held, WALKS_PER_TRIAL)
  const levelOff = Array.from({ length: DORMANCY_TRIALS }, () => (timeVoiceWalks(held, WALKS_PER_TRIAL) * 1000) / WALKS_PER_TRIAL)
  // In place: the toggled blocks and the note-ons, walked and with the walks off, interleaved.
  const [walked, still] = [walkInstrument('walk'), walkInstrument('static')]
  for (const each of [walked, still]) for (const pitch of CHORD) each.noteOn(pitch, 0.8)
  const phases = [{ value: 0, at: 0 }, { value: 0, at: 0 }]
  const toggledBlocks = 300
  for (const [k, each] of [walked, still].entries()) timeToggled(each, 600, phases[k] as { value: number; at: number }, 1)
  // Every block: a fade reversed every block walks only where it began; every third block, each fade runs to its end and walks there.
  const toggled = timeInterleaved([
    () => timeToggled(walked, toggledBlocks, phases[0] as { value: number; at: number }, 1),
    () => timeToggled(still, toggledBlocks, phases[1] as { value: number; at: number }, 1),
    () => timeToggled(walked, toggledBlocks, phases[0] as { value: number; at: number }, 3),
    () => timeToggled(still, toggledBlocks, phases[1] as { value: number; at: number }, 3),
  ], DORMANCY_TRIALS)
  for (const each of [walked, still]) {
    each.setParam('n_level', ACTIVE_PARAM, 1)
    for (const pitch of CHORD) each.noteOff(pitch)
    for (let block = 0; block < 400 && each.activeVoiceCount > 0; block++) each.render(BLOCK_SIZE)
  }
  const chordTimes: [number[], number[]] = [[], []]
  for (let warm = 0; warm < 20; warm++) for (const each of [walked, still]) timeChord(each)
  for (let trial = 0; trial < DORMANCY_TRIALS; trial++) {
    for (const k of trial % 2 === 0 ? [0, 1] : [1, 0]) {
      let total = 0
      for (let n = 0; n < 20; n++) total += timeChord(k === 0 ? walked : still)
      chordTimes[k]?.push((total * 1000) / 20)
    }
  }
  const row = (id: string, unit: string, trials: number[]): MeasuredRow => ({ ...measuredRow(id, unit, trials, 1), median: median(trials) })
  return [
    row('walk/flagship-32x4/running', 'us/voice-walk', running),
    row('walk/flagship-32x4/level-off', 'us/voice-walk', levelOff),
    measuredRow('walk/flagship-32x4/toggled', 'us/block', toggled[0] as number[], toggledBlocks, 1000),
    measuredRow('walk/flagship-32x4/toggled-static', 'us/block', toggled[1] as number[], toggledBlocks, 1000),
    measuredRow('walk/flagship-32x4/toggled-3', 'us/block', toggled[2] as number[], toggledBlocks, 1000),
    measuredRow('walk/flagship-32x4/toggled-3-static', 'us/block', toggled[3] as number[], toggledBlocks, 1000),
    row('walk/flagship-32x4/note-on', 'us/chord-note-on', chordTimes[0]),
    row('walk/flagship-32x4/note-on-static', 'us/chord-note-on', chordTimes[1]),
  ]
}
