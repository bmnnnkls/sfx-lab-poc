import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, type NodeIO, type ProcessContext, defaultNodeSetup } from '../dsp'
import { SampleBank } from '../sample'
import {
  type TwinCell,
  type TwinModel,
  type Verdict,
  RATE,
  allCells,
  factsOf,
  compareAudio,
  compareSchedule,
  flatGraph,
  holds,
  judge,
  partsFromFirstBuild,
  reachOf,
  renderPlain,
  renderTwin,
  resetNode,
  scheduleMoves,
  shifted,
  voiceStartCells,
} from './dormancy-twin-fixtures'

/*
 * The twin (I4b step 6's check; REPORT-i4b-dormancy section 6, option C; `dormancy-twin-fixtures.ts` states the model): the walked render
 * against a render with no dormancy in which the test itself skips, resets and fades each node at its boundary on a schedule its own walk
 * over the patch predicts; the walked run's `process` counters against that schedule, exactly; the audio within 1e-6 in every block.
 *
 * Four parts:
 *
 * 1. **The twin against the engine where the first build and option C agree** (no part that keeps its input in its state, no install):
 *    schedule and audio exact. This checks the twin's walk and wrapper on the engine that exists now.
 * 2. **The twin against hand-built renders**: a gain switched by hand in the place of the wake fade and a node reset by hand, rendered with
 *    no dormancy at all; and the one stated tolerance, a forward-dormant node's residue.
 * 3. **The twin's own mutations** (no reset, no fade, the fade a block late, its first frame at 0, a dormant stretch a block early or late at
 *    either end): each changes what it renders in the cells that should notice.
 * 4. **The oracle** over every cell. `DIFF_REPORT=1` prints every failing cell and the coverage.
 */

const TOLERANCE = 1e-6
/** Block `t` of 128 frames as a block of `frames` (the first at or after it), as the fixtures time their cells. */
const at = (t: number, frames: number): number => Math.ceil((t * 128) / frames)
const report = (line: string): void => {
  if (process.env.DIFF_REPORT === '1') process.stdout.write(`${line}\n`)
}

/** Every cell's verdict, made once for the file. */
let made: Verdict[] | null = null
const verdicts = (): Verdict[] => {
  made ??= allCells().map((cell) => judge(cell))
  return made
}

const failureOf = (verdict: Verdict): string =>
  `${verdict.cell.family}: ${verdict.cell.name}: audio ${verdict.audio.value.toExponential(2)} at block ${verdict.audio.block}${verdict.ranges.length > 0 ? `; parted from the schedule ${verdict.ranges.slice(0, 4).join('; ')}` : ''}${verdict.model.length > 0 ? `; the walk's reading: ${verdict.model[0]}` : ''}${verdict.switches.length > 0 ? `; switch states: ${verdict.switches[0]}` : ''}`

describe('1. the twin against the engine, where the first build and option C agree', () => {
  it('schedule and audio exact over every cell with no part that keeps its input and no install, voices, lanes, uses and bypass among them', () => {
    const agreeing = verdicts().filter((verdict) => !partsFromFirstBuild(verdict.cell))
    const failures = agreeing.filter((verdict) => !holds(verdict)).map(failureOf)
    const dormant = agreeing.reduce((sum, verdict) => sum + reachOf(verdict).dormant, 0)
    const families = new Set(agreeing.map((verdict) => verdict.cell.family))
    report(`agreeing cells ${agreeing.length}, dormant node-blocks ${dormant}, families ${[...families].join(', ')}`)
    expect(failures).toEqual([])
    // Not vacuous: many cells, nodes dormant in them (backward and forward), and the instruments' voices among them.
    expect(agreeing.length).toBeGreaterThan(100)
    expect(dormant).toBeGreaterThan(1000)
    expect(agreeing.reduce((sum, verdict) => sum + reachOf(verdict).forward, 0)).toBeGreaterThan(50)
    for (const family of ['stateless', 'use', 'bypass', 'chain', 'forward', 'analysis', 'instrument', 'backward']) expect(families, family).toContain(family)
  }, 60_000)
})

/** An insert graph cell from nodes and wires (`use-differential-fixtures`' form), its events as `[block, node, value]` switches. */
const fxCell = (name: string, nodes: Parameters<typeof flatGraph>[0], wires: readonly string[], blocks: number, switches: ReadonlyArray<readonly [number, string, number]>): TwinCell => ({
  family: 'hand-built',
  name,
  graph: 'fx',
  versions: [flatGraph(nodes, wires)],
  frames: 128,
  blocks,
  events: switches.map(([block, id, value]) => ({ block, kind: 'set', node: id, param: ACTIVE_PARAM, value })),
  kinds: ['hand-built'],
})

/** The twin of `cell` on its own schedule, with `model`. */
const twinOf = (cell: TwinCell, model: TwinModel = {}): Float32Array[] => {
  const verdict = judge(cell)
  return model === undefined ? verdict.twin.rendered.out : renderTwin(cell, verdict.schedule, model).rendered.out
}

describe('2. the twin against hand-built renders', () => {
  // The sine dry, and through a part `x` into a gain `g` switched off at block 8 and on at 30: `g` fades over 9 and 10, `x` is dormant from
  // 11 (nothing reads it), `g`'s on is read at block 30's end and `x` wakes at 31, reset, its input in over one fade from frame 0 of 31.
  // By hand: no dormancy at all, `x` fed through a gain `w` switched on before block 30 (its fade, the switch's, from frame 0 of 31) and off
  // while nothing hears `x`, and `x` reset by hand before block 31.
  for (const [label, type, params] of [['a delay of 50 ms, feedback 0.5', 'delay', { time: 0.05, feedback: 0.5, mix: 1 }], ['a comb', 'comb', { feedback: 0.9 }], ['a resonant filter', 'filter', { cutoff: 800, resonance: 12 }]] as const) {
    const twin = fxCell(label, [{ id: 'in', type: 'trackIn' }, { id: 'x', type, params: { ...params } }, { id: 'g', type: 'gain' }, { id: 'o', type: 'trackOut' }], ['in.out>o.in', 'in.out>x.in', 'x.out>g.in', 'g.out>o.in'], 60, [[8, 'g', 0], [30, 'g', 1]])
    const byHand = fxCell(`${label} by hand`, [{ id: 'in', type: 'trackIn' }, { id: 'w', type: 'gain' }, { id: 'x', type, params: { ...params } }, { id: 'g', type: 'gain' }, { id: 'o', type: 'trackOut' }], ['in.out>o.in', 'in.out>w.in', 'w.out>x.in', 'x.out>g.in', 'g.out>o.in'], 60, [[8, 'g', 0], [14, 'w', 0], [30, 'g', 1], [30, 'w', 1]])
    const hand = renderPlain(byHand, 'off', (block, copies) => block === 31 && resetNode(copies, 'x'))

    it(`${label} read by a gain switched off and on: the twin is the render with the fade and the reset made by hand`, () => {
      const verdict = judge(twin)
      // The schedule: dormant from block 11 to 30.
      const dormant = verdict.schedule.dormant.map((block) => block.get('fx')?.has('x') === true)
      expect(dormant.flatMap((away, b) => (away ? [b] : []))).toEqual(Array.from({ length: 20 }, (_, k) => 11 + k))
      expect(verdict.twin.wakes.map((wake) => [wake.block, wake.id, wake.reset, wake.fade])).toEqual([[31, 'x', true, true]])
      expect(compareAudio(verdict.twin.rendered.out, hand, 128).value).toBeLessThanOrEqual(TOLERANCE)
    })

    it(`${label}: each mutation of the wake parts the twin from the hand-built render`, () => {
      for (const model of [{ noReset: true }, { noFade: true }, { fadeLate: true }, { fadeBefore: true }, { shift: 'wakeLate' }, { shift: 'wakeEarly' }] as const) {
        const difference = compareAudio(twinOf(twin, model), hand, 128)
        report(`hand-built ${label}, ${JSON.stringify(model)}: ${difference.value.toExponential(2)} at block ${difference.block}`)
        expect(difference.value, JSON.stringify(model)).toBeGreaterThan(1e-4)
      }
    })
  }

  // Forward: an oscillator into `x` straight to the output, the oscillator off at 8 and on at 150: `x` runs its tail out on silence and is
  // stopped and cleared (forward dormant); by hand, with no dormancy, it rings on. The one stated tolerance: what it still rings is under its
  // tail's −80 dB of its input (the oscillator at −20 dBFS: 1e-5); outside the dormant blocks the two are the same within 1e-6.
  for (const [label, type, params] of [['a filter', 'filter', { cutoff: 800, resonance: 4 }], ['a delay of 3 ms, feedback 0.5', 'delay', { time: 0.003, feedback: 0.5, mix: 1 }]] as const) {
    it(`forward: ${label} after an oscillator off and on is the hand-built render, but for its residue while it is dormant`, () => {
      const nodes: Parameters<typeof flatGraph>[0] = [{ id: 'in', type: 'trackIn' }, { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } }, { id: 'pre', type: 'gain', params: { gain: 0.1 } }, { id: 'x', type, params: { ...params } }, { id: 'o', type: 'trackOut' }]
      const twin = fxCell(label, nodes, ['in.out>o.in', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>o.in'], 180, [[8, 'osc', 0], [150, 'osc', 1]])
      const byHand = fxCell(`${label} by hand`, [...nodes, { id: 'w', type: 'gain' }], ['in.out>o.in', 'osc.out>pre.in', 'pre.out>w.in', 'w.out>x.in', 'x.out>o.in'], 180, [[8, 'osc', 0], [20, 'w', 0], [150, 'osc', 1], [150, 'w', 1]])
      const hand = renderPlain(byHand, 'off', (block, copies) => block === 151 && resetNode(copies, 'x'))
      const verdict = judge(twin)
      const away = verdict.schedule.forward.map((block) => block.get('fx')?.has('x') === true)
      const from = away.indexOf(true)
      expect(from).toBeGreaterThan(11)
      expect(away.lastIndexOf(true)).toBe(150)
      // `x` wakes reset with its fade; the gain before it, forward dormant too, wakes as it froze (it keeps nothing).
      expect(verdict.twin.wakes.map((wake) => [wake.block, wake.id, wake.reset, wake.fade])).toEqual([[151, 'pre', false, false], [151, 'x', true, true]])
      const out = verdict.twin.rendered.out
      const within = (a: number, b: number): number => compareAudio(out.map((c) => c.subarray(a * 128, b * 128)), hand.map((c) => c.subarray(a * 128, b * 128)), 128).value
      const residue = within(from, 151)
      report(`forward ${label}: dormant from block ${from}, its residue ${residue.toExponential(2)}`)
      expect(within(0, from)).toBeLessThanOrEqual(TOLERANCE)
      expect(residue).toBeGreaterThan(0)
      expect(residue).toBeLessThan(1e-5)
      expect(within(151, 180)).toBeLessThanOrEqual(TOLERANCE)
    })
  }
})

describe('2b. a voice reused from silence, its part dormant at its last note\'s end, against the part fed by hand', () => {
  // The twin's reused voice: its saw runs on from its old phase (no tail, not reset), and the part, dormant when the last note ended, is
  // reset at the voice's first block with no fade (reading 4: a first block has no fade, ADR-0008 rule 1). By hand: a fresh instance of the
  // part (as a reset leaves it) with the twin's own values, fed the twin's saw as it is from frame 0 of that block; and the same fed it
  // through one fade (this file's own raised cosine, the reading reversed on 2026-11-28), which the twin must not match.
  const raisedCosine = (k: number, total: number): number => (k + 1 >= total ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * ((k + 1) / total)))
  for (const cell of voiceStartCells(128).filter((each) => each.name.includes('the voice reused from silence'))) {
    it(`${cell.name}: the part is a fresh one fed the saw unfaded, and not one fed it through a fade`, () => {
      const verdict = judge(cell)
      const wake = verdict.twin.wakes.find((each) => each.first && each.id === 'x')
      expect(wake, 'the part wakes at the voice\'s first block').toBeDefined()
      expect([wake?.reset, wake?.fade]).toEqual([true, false])
      const key = wake?.key as string
      const from = wake?.block as number
      const BLOCKS = 8
      const captured = (model: TwinModel): { saw: Float32Array; out: Float32Array; values: Float64Array } => {
        const saw = new Float32Array(BLOCKS * 128)
        const out = new Float32Array(BLOCKS * 128)
        let values = new Float64Array(0)
        renderTwin(cell, verdict.schedule, model, (block, copies) => {
          if (block < from || block >= from + BLOCKS) return
          const stage = copies.find((copy) => copy.key === key)?.stage
          const osc = stage?.byId.get('osc')?.ios[0]?.outputs[0]?.[0] as Float32Array
          const x = stage?.byId.get('x')
          saw.set(osc.subarray(0, 128), (block - from) * 128)
          out.set((x?.ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, 128), (block - from) * 128)
          if (block === from) values = Float64Array.from(x?.values ?? [])
        })
        return { saw, out, values }
      }
      const twin = captured({})
      const facts = factsOf(cell.versions[0]?.patch.nodes.find((each) => each.id === 'x')?.type as string)
      const byHand = (faded: boolean): Float32Array => {
        const part = facts.def.create({ ...defaultNodeSetup(facts.def, RATE) })
        const input = new Float32Array(128)
        const output = new Float32Array(128)
        const io: NodeIO = { inputs: facts.def.inputs.map((port) => (port.id === 'in' ? [input] : null)), outputs: [[output]] }
        const context = { frames: 128, hop: 1, sampleRate: RATE, tempo: 120, samples: new SampleBank() } as ProcessContext
        const frame = { values: twin.values, buffers: twin.values.length === 0 ? [] : Array.from(twin.values, () => null), latched: new Uint16Array(twin.values.length) }
        const out = new Float32Array(BLOCKS * 128)
        for (let b = 0; b < BLOCKS; b++) {
          for (let i = 0; i < 128; i++) input[i] = (twin.saw[b * 128 + i] as number) * (faded ? raisedCosine(b * 128 + i, facts.fadeFrames) : 1)
          part.process(context, io, frame)
          out.set(output, b * 128)
        }
        return out
      }
      const largest = (a: Float32Array, c: Float32Array): number => a.reduce((m, value, i) => Math.max(m, Math.abs(value - (c[i] as number))), 0)
      const plain = byHand(false)
      const faded = byHand(true)
      report(`${cell.name}: against the part fed unfaded ${largest(twin.out, plain).toExponential(2)}, against it fed through a fade ${largest(twin.out, faded).toExponential(2)}; the reversed reading against the faded one ${largest(captured({ firstFade: true }).out, faded).toExponential(2)}`)
      expect(largest(twin.out, plain)).toBeLessThanOrEqual(TOLERANCE)
      expect(largest(twin.out, faded)).toBeGreaterThan(1e-3)
      // The model's switch for the reversed reading is the one the hand-built fade checks: the two agree.
      expect(largest(captured({ firstFade: true }).out, faded)).toBeLessThanOrEqual(TOLERANCE)
    })
  }
})

describe('2c. a voice start that is no wake from dormancy takes no fade', () => {
  it('a part that ran to its voice\'s end, and the copies of a voice that never played, wake nothing at the next note', () => {
    for (const cell of voiceStartCells(128)) {
      const verdict = judge(cell)
      const woken = new Set(verdict.twin.wakes.filter((wake) => wake.first && wake.id === 'x').map((wake) => wake.key))
      if (cell.name.includes('awake at its voice')) expect(woken.size, cell.name).toBe(0)
      if (cell.name.includes('never played')) {
        // Two voices of two lanes reused at block 44 wake their parts; a third note two blocks later steals and starts in a spare that never
        // played: its copies start from silence and wake nothing.
        const at = cell.events.find((event) => event.kind === 'noteOn' && event.pitch === 57)?.block as number
        const startedAt = (block: number): string[] => [...(verdict.walked.snaps[block] ?? new Map())].filter(([key, snap]) => key.startsWith('v') && snap.rendered && verdict.walked.snaps[block - 1]?.get(key)?.rendered !== true).map(([key]) => key)
        const reused = startedAt(at - 2)
        const spare = startedAt(at)
        expect(reused.length, cell.name).toBe(4)
        expect(reused.every((key) => woken.has(key)), cell.name).toBe(true)
        expect(spare.length, cell.name).toBe(2)
        expect(spare.some((key) => woken.has(key)), cell.name).toBe(false)
      }
    }
  })
})

/** Each cell that must render as another (`sameAs`), with that one: the claims the rules make where no dormancy is left to see. */
let heldPairs: Array<readonly [Verdict, Verdict]> | null = null
const pairs = (): Array<readonly [Verdict, Verdict]> => {
  if (heldPairs === null) {
    const byName = new Map(verdicts().map((verdict) => [verdict.cell.name, verdict]))
    heldPairs = verdicts().filter((each) => each.cell.sameAs !== undefined).map((verdict) => [verdict, byName.get(verdict.cell.sameAs as string) as Verdict] as const)
  }
  return heldPairs
}

/** The largest difference of two renders from block `from` on. */
const differenceFrom = (a: readonly Float32Array[], b: readonly Float32Array[], frames: number, from: number): number =>
  compareAudio(a.map((channel) => channel.subarray(from * frames)), b.map((channel) => channel.subarray(from * frames)), frames).value

describe('2d. cells that must render as another (a voice started twice; an install over an idle voice, or between a note-on and its first render; a start from silence after dormancy and a gate)', () => {
  it('the twin renders each as its partner from the block the claim starts at, and its schedule starts the forward count again at a voice\'s start', () => {
    const all = verdicts()
    report(`pairs held to equality: ${pairs().length}`)
    // Per block length: 4 double starts, 2 installs over an idle voice, 8 dormant-then-gated starts, 7 installs at a voice's start.
    expect(pairs().length).toBe(42)
    for (const [verdict, partner] of pairs()) {
      const difference = differenceFrom(verdict.twin.rendered.out, partner.twin.rendered.out, verdict.cell.frames, verdict.cell.sameFrom ?? 0)
      expect(difference, verdict.cell.name).toBeLessThanOrEqual(TOLERANCE)
    }
    // The filter, never fed, counts from the next note's start: still running when the oscillator comes on 80 blocks in (its tail ~110).
    for (const verdict of all.filter((each) => each.cell.kinds.includes('forward count at a voice start'))) {
      const forward = verdict.schedule.forward.some((block, b) => b >= at(70, verdict.cell.frames) && [...block.values()].some((ids) => ids.has('f')))
      expect(forward, verdict.cell.name).toBe(false)
      expect(verdict.schedule.forward.some((block) => [...block.values()].some((ids) => ids.has('f'))), `${verdict.cell.name}: dormant in no block at all`).toBe(false)
    }
  })
})

describe('2e. the start cells catch a fade at a voice\'s start', () => {
  it('a fade at the start parts every start where a reset part that keeps its input (an audio input wired) takes its turn in the start block', () => {
    // A part still gated at the start (its use or its switch off) reads nothing there: a fade it took would not be heard. Nor would a "was
    // dormant" mark carried past the start and taken at its later wake by the use or the switch: switching on brings the inputs up in the
    // second of the two fades, after one fade from the wake has run out, and that wake resets the part on both sides anyway (from a voice's
    // start an off part's absence counts as from long ago). Those cells hold only their equality with a new instrument's note (2d).
    const starts = verdicts().filter((verdict) => verdict.cell.frames !== 1 && verdict.twin.wakes.some((wake) => wake.first && wake.reset && factsOf(wake.type).keepsInput && factsOf(wake.type).audioIns.size > 0 && verdict.twin.would[wake.block]?.get(wake.key)?.has(wake.id) === true))
    let faded = 0
    for (const verdict of starts) if (compareAudio(renderTwin(verdict.cell, verdict.schedule, { firstFade: true }).rendered.out, verdict.twin.rendered.out, verdict.cell.frames).value > TOLERANCE) faded++
    report(`a fade at a voice's start: noticed in ${faded} of ${starts.length} start cells where the reset part takes its turn`)
    expect(starts.length).toBeGreaterThan(30)
    expect(faded).toBe(starts.length)
  }, 30_000)
})

describe('3. the twin\'s own mutations', () => {
  it('each changes what the twin renders in the cells that should notice it', () => {
    const MUTATIONS: ReadonlyArray<readonly [string, TwinModel]> = [
      ['no reset', { noReset: true }],
      ['no fade', { noFade: true }],
      ['the fade a block late', { fadeLate: true }],
      ['the fade at 0 on its first frame', { fadeBefore: true }],
      ['dormant a block early', { shift: 'startEarly' }],
      ['dormant a block late', { shift: 'startLate' }],
      ['awake a block early', { shift: 'wakeEarly' }],
      ['awake a block late', { shift: 'wakeLate' }],
    ]
    // The cells where a part that keeps its input wakes (the wake's mutations), and every cell where something is dormant (the shifts): every
    // fourth cell of each, for time (each mutation renders the twin again).
    const all = verdicts().filter((verdict, k) => verdict.cell.frames !== 1 && k % 4 === 0)
    const waking = all.filter((verdict) => reachOf(verdict).keptWakes > 0)
    const dormant = all.filter((verdict) => reachOf(verdict).dormant > 0)
    for (const [label, model] of MUTATIONS) {
      const cells = model.shift === undefined ? waking : dormant
      let noticed = 0
      for (const verdict of cells) {
        const mutated = renderTwin(verdict.cell, verdict.schedule, model).rendered.out
        if (compareAudio(mutated, verdict.twin.rendered.out, verdict.cell.frames).value > TOLERANCE) noticed++
      }
      report(`mutation "${label}": noticed in ${noticed} of ${cells.length} cells`)
      // A dormant stretch that starts a block late runs a part one more block unheard; where it keeps its input the reset at its wake wipes
      // that block, so only parts that resume (an oscillator's phase, an LFO's) can carry it into what is heard: the counters catch it (below).
      expect(noticed, label).toBeGreaterThan(model.shift === 'startLate' ? 0 : cells.length / 4)
    }
  }, 60_000)

  it('the shifts of the schedule part from the walked run\'s counters in every cell with a dormant stretch, and from its audio in many', () => {
    const agreeing = verdicts().filter((verdict) => !partsFromFirstBuild(verdict.cell) && reachOf(verdict).dormant > 0)
    for (const shift of ['startEarly', 'startLate', 'wakeEarly', 'wakeLate'] as const) {
      let heard = 0
      let counted = 0
      let moved = 0
      for (const verdict of agreeing) {
        const twin = renderTwin(verdict.cell, verdict.schedule, { shift })
        const dormant = shifted(verdict.schedule, shift)
        // Only where the shift moves a turn the engine offers (a node stored off and dormant takes no turn either way).
        if (!scheduleMoves(verdict.twin, verdict.schedule.dormant, dormant)) continue
        moved++
        if (compareAudio(twin.rendered.out, verdict.walked.out, verdict.cell.frames).value > TOLERANCE) heard++
        if (compareSchedule(verdict.cell, verdict.walked, { ...verdict.schedule, dormant }, twin).engine.length > 0) counted++
      }
      report(`shift ${shift} against the walked render: it moves a turn in ${moved} of ${agreeing.length} agreeing cells; its audio parts in ${heard}, its counters in ${counted}`)
      expect(moved, shift).toBeGreaterThan(agreeing.length / 2)
      expect(counted, shift).toBe(moved)
      expect(heard, shift).toBeGreaterThan(0)
    }
  }, 60_000)
})

describe('coverage', () => {
  it('the cells reach each kind the step names, and dormant parts that keep their input wake in many of them', () => {
    const kinds = new Map<string, { cells: number; dormant: number; keptWakes: number; firstWakes: number }>()
    for (const verdict of verdicts()) {
      const reach = reachOf(verdict)
      for (const kind of new Set([...verdict.cell.kinds, `blocks of ${verdict.cell.frames}`])) {
        const entry = kinds.get(kind) ?? { cells: 0, dormant: 0, keptWakes: 0, firstWakes: 0 }
        entry.cells++
        if (reach.dormant > 0) entry.dormant++
        if (reach.keptWakes > 0) entry.keptWakes++
        if (reach.firstWakes > 0) entry.firstWakes++
        kinds.set(kind, entry)
      }
    }
    for (const [kind, entry] of [...kinds].sort(([a], [b]) => a.localeCompare(b))) report(`kind ${kind}: ${entry.cells} cells, ${entry.dormant} with a node dormant, ${entry.keptWakes} with a part that keeps its input waking, ${entry.firstWakes} with one dormant at a voice's end`)
    for (const kind of ['stateless', 'stateful backward', 'chain', 'diamond', 'in a use', 'use switched', 'bypassed feeder', 'forward', 'analysis', 'install during a fade', 'install during a wake', 'install rewires a dormant input', 'unheard and heard again', 'own switch while dormant', 'dormant through installs', 'instrument', 'voices', 'lanes', 'shared', 'velocity layers', 'mono', 'steal', 'voice from silence', 'back at every block of a wake', 'blocks of 128', 'blocks of 37', 'blocks of 1']) {
      expect(kinds.get(kind)?.dormant ?? 0, kind).toBeGreaterThan(0)
    }
    for (const kind of ['stateful backward', 'in a use', 'bypassed feeder', 'install during a fade', 'install rewires a dormant input', 'unheard and heard again', 'own switch while dormant', 'dormant through installs', 'instrument', 'blocks of 1']) {
      expect(kinds.get(kind)?.keptWakes ?? 0, kind).toBeGreaterThan(0)
    }
    expect(kinds.get('voice from silence')?.firstWakes ?? 0).toBeGreaterThan(0)
    // A voice reused from silence with a part dormant at its last note's end, at every block length (the case reading 4 first got wrong).
    for (const frames of [128, 37, 1]) {
      const starts = verdicts().filter((verdict) => verdict.cell.frames === frames && verdict.twin.wakes.some((wake) => wake.first && wake.reset && factsOf(wake.type).keepsInput)).length
      report(`blocks of ${frames}: ${starts} cells with a voice start that resets a part that keeps its input`)
      expect(starts, `blocks of ${frames}`).toBeGreaterThan(0)
    }
  }, 60_000)
})

describe('4. the oracle: every cell, walked against the twin', () => {
  it('the walked run follows the schedule exactly, and renders the twin within 1e-6 in every block, through every wake and install', () => {
    const failures = verdicts().filter((verdict) => !holds(verdict)).map(failureOf)
    // The walked render of a cell that must render as another (a voice started twice; an install over an idle voice) equals that one's.
    for (const [verdict, partner] of pairs()) {
      const difference = differenceFrom(verdict.walked.out, partner.walked.out, verdict.cell.frames, verdict.cell.sameFrom ?? 0)
      if (difference > TOLERANCE) failures.push(`${verdict.cell.name}: walked, against ${partner.cell.name}: ${difference.toExponential(2)}`)
    }
    for (const failure of failures) report(failure)
    report(`failing ${failures.length} (cells and pairs) of ${verdicts().length} cells`)
    expect(failures).toEqual([])
  }, 60_000)
})
