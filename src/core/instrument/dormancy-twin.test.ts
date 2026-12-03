import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, type NodeIO, type ProcessContext, defaultNodeSetup } from '../dsp'
import { SampleBank } from '../sample'
import {
  type Schedule,
  type TwinCell,
  type TwinModel,
  type Verdict,
  QUIET,
  RATE,
  STOP_CHECK,
  factsOf,
  compareAudio,
  compareSchedule,
  flatGraph,
  holds,
  judge,
  oracle,
  partsFromFirstBuild,
  reachOf,
  renderPlain,
  renderTwin,
  resetNode,
  scheduleMoves,
  shifted,
  stepSixRules,
  tailFramesOf,
  voiceStartCells,
} from './dormancy-twin-fixtures'
import { COUNTED_FIRST, HELD_BY_UNREAD, HOLDING, LETS_GO, checkedPlain, everyCell } from './dormancy-twin-silence'

/*
 * The twin (I4b step 6's check, extended for step 7; REPORT-i4b-dormancy section 6, option C; `dormancy-twin-fixtures.ts` states the
 * model, `dormancy-twin-silence.ts` holds the cells for the stop by silence): the walked render against a render with no dormancy in
 * which the test itself skips, resets and fades each node at its boundary on a schedule it makes itself (a walk of its own over the
 * patch for backward dormancy; the buffers' silent states, their causes, the entries' levels and each node's count against its tail
 * for the stop by silence); the walked run's `process` counters against that schedule, exactly; the audio within 1e-6 in every block.
 *
 * Its parts:
 *
 * 1. **The twin against the engine where the first build and option C agree** (no part that keeps its input in its state, no install):
 *    schedule and audio exact.
 * 2. **The twin against hand-built renders**: a gain switched by hand in the place of the wake fade and a node reset by hand, rendered with
 *    no dormancy at all; the stop by silence block-exact against a count worked out here (2f), with the one stated tolerance, the residue
 *    of a node silence stopped; a voice's start; the cells that must render as another.
 * 3. **The twin's own mutations**: of its render (no reset, no fade, the fade a block late, its first frame at 0, a stretch a block early
 *    or late at either end, a wake by silence a block late or with a fade) and of its rules for silence (the cause ignored, the count not
 *    kept current, a node never fed waiting, the scan's threshold, one walk; and the owner's rules of 2026-11-29 taken back: a modulator
 *    dormant behind a stopped node, the count running on through another absence, a global producer's wake read on time): each changes
 *    what it renders or schedules in the cells made for it.
 * 4. **The oracle** over every cell. `DIFF_REPORT=1` prints every failing cell, the coverage, and for each failing cell which of step 6's
 *    rules the twin must take back for it to hold (`stepSixRules`): on a tree that is still step 6's, every failure sorts into them.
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
  made ??= everyCell().map((cell) => judge(cell))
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
    expect(agreeing.reduce((sum, verdict) => sum + reachOf(verdict).silent, 0)).toBeGreaterThan(50)
    for (const family of ['stateless', 'use', 'bypass', 'chain', 'forward', 'analysis', 'instrument', 'backward']) expect(families, family).toContain(family)
  }, 180_000)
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

  // By silence: an oscillator into `x` straight to the output, the oscillator off at 8 and on at 150: `x` runs its tail out on silence and is
  // stopped and cleared (every input stopped: rule 8's cause); by hand, with no dormancy, it rings on, and is reset by hand before the block
  // the oscillator is back in. It has no fade of its own at that wake: what arrives is the oscillator's own fade in, from silence. The one
  // stated tolerance: what it still rings is under its tail's −80 dB of its input (the oscillator at −20 dBFS: 1e-5); outside the stopped
  // blocks the two are the same within 1e-6.
  for (const [label, type, params] of [['a filter', 'filter', { cutoff: 800, resonance: 4 }], ['a delay of 3 ms, feedback 0.5', 'delay', { time: 0.003, feedback: 0.5, mix: 1 }]] as const) {
    it(`by silence: ${label} after an oscillator off and on is the render with no dormancy, reset by hand at its wake, but for its residue while it is stopped`, () => {
      const nodes: Parameters<typeof flatGraph>[0] = [{ id: 'in', type: 'trackIn' }, { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } }, { id: 'pre', type: 'gain', params: { gain: 0.1 } }, { id: 'x', type, params: { ...params } }, { id: 'o', type: 'trackOut' }]
      const twin = fxCell(label, nodes, ['in.out>o.in', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>o.in'], 180, [[8, 'osc', 0], [150, 'osc', 1]])
      const hand = renderPlain(twin, 'off', (block, copies) => block === 151 && resetNode(copies, 'x'))
      const verdict = judge(twin)
      const away = verdict.schedule.silent.map((block) => block.get('fx')?.has('x') === true)
      const from = away.indexOf(true)
      expect(from).toBeGreaterThan(11)
      expect(away.lastIndexOf(true)).toBe(150)
      expect(verdict.schedule.silent[from]?.get('fx')?.get('x')).toBe('stopped')
      // The gain before it stops in the first block the oscillator does not run in (no tail); both wake in the block the oscillator is
      // back in, `x` reset and with no fade, the gain as it froze (it keeps nothing).
      expect(verdict.schedule.silent.findIndex((block) => block.get('fx')?.has('pre') === true)).toBe(11)
      expect(verdict.twin.wakes.map((wake) => [wake.block, wake.id, wake.reset, wake.fade, wake.silent])).toEqual([[151, 'pre', false, false, true], [151, 'x', true, false, true]])
      const out = verdict.twin.rendered.out
      const within = (rendered: readonly Float32Array[], a: number, b: number): number => compareAudio(rendered.map((c) => c.subarray(a * 128, b * 128)), hand.map((c) => c.subarray(a * 128, b * 128)), 128).value
      const residue = within(out, from, 151)
      report(`by silence ${label}: stopped from block ${from}, its residue ${residue.toExponential(2)}`)
      expect(within(out, 0, from)).toBeLessThanOrEqual(TOLERANCE)
      expect(residue).toBeGreaterThan(0)
      expect(residue).toBeLessThan(1e-5)
      expect(within(out, 151, 180)).toBeLessThanOrEqual(TOLERANCE)
      // Step 6's forward wake (a fade of its own on top of the oscillator's), a wake a block late and a wake with no reset each part from it.
      for (const model of [{ silentFade: true }, { shift: 'silentWakeLate' }] as const) expect(within(twinOf(twin, model), 151, 180), JSON.stringify(model)).toBeGreaterThan(1e-4)
      expect(within(twinOf(twin, { noReset: true }), 151, 180)).toBeGreaterThan(0)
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
        const io: NodeIO = { inputs: facts.def.inputs.map((port) => (port.id === 'in' ? [input] : null)), outputs: [[output]], read: Uint8Array.of(1) }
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
  it('the twin renders each as its partner from the block the claim starts at, and a filter never fed is stopped from each note\'s second block', () => {
    const all = verdicts()
    report(`pairs held to equality: ${pairs().length}`)
    // Per block length: 4 double starts, 2 installs over an idle voice, 8 dormant-then-gated starts, 7 installs at a voice's start; and
    // by silence, 8 installs while an insert effect counts, stops, sleeps or wakes (4 under each cause) and 1 while a shared one sleeps.
    expect(pairs().length).toBe(60)
    for (const [verdict, partner] of pairs()) {
      const difference = differenceFrom(verdict.twin.rendered.out, partner.twin.rendered.out, verdict.cell.frames, verdict.cell.sameFrom ?? 0)
      expect(difference, verdict.cell.name).toBeLessThanOrEqual(TOLERANCE)
    }
    // The filter after an oscillator stored off was never fed: it runs each note's first block and is stopped from the second, its tail
    // (about 110 blocks) not waited out, with a stopped cause, until the block after the oscillator's switch is read on, 80 blocks into the
    // second note; there it is reset and takes no fade of its own.
    const never = all.filter((each) => each.cell.kinds.includes('forward count at a voice start'))
    expect(never.length).toBe(6)
    for (const verdict of never) {
      const rendered = verdict.walked.snaps.map((block) => block.get('v0/0')?.rendered === true)
      const starts = rendered.flatMap((now, b) => (now && rendered[b - 1] !== true ? [b] : []))
      const stopped = verdict.schedule.silent.map((block) => block.get('v0/0')?.get('f'))
      const on = at(150, verdict.cell.frames) + 1
      expect(starts.length, verdict.cell.name).toBe(2)
      for (const start of starts) expect([stopped[start], stopped[start + 1]], `${verdict.cell.name}: the note from block ${start}`).toEqual([undefined, 'stopped'])
      expect([stopped[on - 1], stopped[on]], verdict.cell.name).toEqual(['stopped', undefined])
      expect(verdict.twin.wakes.filter((wake) => wake.id === 'f' && !wake.first).map((wake) => [wake.block, wake.reset, wake.fade, wake.silent]), verdict.cell.name).toEqual([[on, true, false, true]])
    }
  })
})

/** The first block at or after `from` in which `test` holds, or -1. */
const firstBlock = (blocks: number, from: number, test: (b: number) => boolean): number => {
  for (let b = from; b < blocks; b++) if (test(b)) return b
  return -1
}

describe('2f. the stop by silence, block-exact against a count worked out here and a render reset by hand', () => {
  const named = (name: string): Verdict => verdicts().find((verdict) => verdict.cell.name === name) as Verdict
  const stopped = (verdict: Verdict, id: string, key = 'fx'): number[] => verdict.schedule.silent.flatMap((block, b) => (block.get(key)?.has(id) === true ? [b] : []))
  const span = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k)
  /** The twin against the render with no dormancy, `x` reset by hand before block `wake`: the same from `from` to `stop` and from `wake`, and within the residue between. */
  const againstHand = (verdict: Verdict, stop: number, wake: number, from = 0): void => {
    const { cell } = verdict
    const hand = renderPlain(cell, 'off', (block, copies) => block === wake && resetNode(copies, 'x'))
    const within = (a: number, b: number): number => compareAudio(verdict.twin.rendered.out.map((c) => c.subarray(a * cell.frames, b * cell.frames)), hand.map((c) => c.subarray(a * cell.frames, b * cell.frames)), cell.frames).value
    report(`${cell.name}: stopped over blocks ${stop} to ${wake - 1}, its residue ${within(stop, wake).toExponential(2)}`)
    expect(within(from, stop), `${cell.name}: before the stop`).toBeLessThanOrEqual(TOLERANCE)
    // The one stated tolerance: what the node still rang, −80 dB under its input at −20 dBFS.
    expect(within(stop, wake), `${cell.name}: while stopped`).toBeLessThan(1e-5)
    expect(within(wake, cell.blocks), `${cell.name}: from the wake`).toBeLessThanOrEqual(TOLERANCE)
  }
  const TAIL = tailFramesOf('delay', Float64Array.from(factsOf('delay').def.params.map((param) => ({ time: 0.003, feedback: 0.5, mix: 1 } as Record<string, number>)[param.id] ?? param.default)), 1)

  for (const frames of [128, 37, 1]) {
    it(`sleep: a delay of 3 ms, feedback 0.5 whose input falls quiet stops ${TAIL} frames after the first quiet block and wakes in the first block that is not, blocks of ${frames}`, () => {
      const verdict = named(`a delay of 3 ms, feedback 0.5 alone, its input quiet from block 20 for 24, blocks of ${frames}`)
      const { cell } = verdict
      const input = cell.input as (n: number) => number
      const quiet = (b: number): boolean => Array.from({ length: frames }, (_, i) => Math.abs(input(b * frames + i))).every((level) => level < QUIET)
      // The count starts at the first quiet block after the signal (s its first frame); the node runs while f − s < its tail; it wakes in
      // the first block after that is not quiet.
      // (A frame of the sine that is exactly 0 is a quiet block of one frame by itself: the stretch is the first run of four.)
      const first = firstBlock(cell.blocks, Math.ceil((10 * 128) / frames), (b) => quiet(b) && quiet(b + 1) && quiet(b + 2) && quiet(b + 3))
      const stop = Math.ceil((first * frames + TAIL) / frames)
      const wake = firstBlock(cell.blocks, stop, (b) => !quiet(b))
      expect(first * frames).toBeGreaterThanOrEqual(20 * 128 - 240)
      expect(wake).toBeGreaterThan(stop)
      // Blocks of one frame: the gated sine's first frames are under the threshold one by one too, so the delay, never fed, is stopped
      // from the second block of the render to the first frame over it (reading 13).
      const early = stopped(verdict, 'x').filter((b) => b < first)
      expect(early, 'before the signal').toEqual(frames === 1 ? span(1, firstBlock(cell.blocks, 1, (b) => !quiet(b))) : [])
      expect(stopped(verdict, 'x').filter((b) => b >= first)).toEqual(span(stop, wake))
      expect(new Set(span(stop, wake).map((b) => verdict.schedule.silent[b]?.get('fx')?.get('x')))).toEqual(new Set(['quiet']))
      // The entry node, read only by the sleeper, runs on (reading 10: a sleeper reads as a running node): it is in no block's schedule.
      expect(verdict.schedule.dormant.some((block) => block.get('fx')?.has('in') === true)).toBe(false)
      expect(verdict.twin.wakes.filter((each) => each.block >= first).map((each) => [each.block, each.id, each.reset, each.fade, each.silent])).toEqual([[wake, 'x', true, false, true]])
      // At blocks of one frame the delay was not fed the render's first frames (under the threshold, each a quiet block): they are missing
      // from its line, at most 1e-5 and halved each 3 ms; the comparison starts once they are under 1e-6.
      againstHand(verdict, stop, wake, frames === 1 ? 10 * 128 : 0)
    })
  }

  for (const frames of [128, 37]) {
    it(`forward by silence: the same delay after a gain switched off stops ${TAIL} frames after the first block the gain does not run in, and wakes in the block it is back in, blocks of ${frames}`, () => {
      const verdict = named(`a delay of 3 ms, feedback 0.5 after a gain switched off at block 20, on 24 later, blocks of ${frames}`)
      const { cell } = verdict
      const runs = (b: number): boolean => verdict.twin.would[b]?.get('fx')?.has('s') === true
      const first = firstBlock(cell.blocks, Math.ceil((20 * 128) / frames), (b) => !runs(b))
      const stop = Math.ceil((first * frames + TAIL) / frames)
      const wake = firstBlock(cell.blocks, first, runs)
      // The gain's switch is read at the end of the block it is set before, and it fades for 5 ms: it stops in the third block after.
      expect(first).toBeGreaterThan(Math.ceil((20 * 128) / frames) + 1)
      expect(stopped(verdict, 'x')).toEqual(span(stop, wake))
      expect(new Set(span(stop, wake).map((b) => verdict.schedule.silent[b]?.get('fx')?.get('x')))).toEqual(new Set(['stopped']))
      expect(verdict.twin.wakes.map((each) => [each.block, each.id, each.reset, each.fade, each.silent])).toEqual([[wake, 'x', true, false, true]])
      againstHand(verdict, stop, wake)
    })

    it(`a modulator behind a sleeper: an LFO into a gain's cv runs on while the gain is stopped (the owner's rule of 2026-11-29), blocks of ${frames}`, () => {
      for (const cause of ['its input quiet', 'its feeder off']) {
        const verdict = named(`a gain whose cv a running LFO moves, ${cause} from block 20 to 60, blocks of ${frames}`)
        const gain = stopped(verdict, 'x')
        const lfoOf = (schedule: Schedule): number[] => schedule.dormant.flatMap((block, b) => (block.get('fx')?.has('l') === true ? [b] : []))
        const from = gain[0] as number
        const until = (gain[gain.length - 1] as number) + 1
        expect(gain, cause).toEqual(span(from, until))
        expect(gain.length, cause).toBeGreaterThan(30)
        expect(lfoOf(verdict.schedule), cause).toEqual([])
        // Reading 10 as it stood: the LFO dormant from the block after the gain stops to the block after it wakes.
        expect(lfoOf(oracle(verdict.cell, verdict.walked, { sleeperReadsOnlyAudio: true }).schedule), cause).toEqual(span(from + 1, until + 1))
      }
    })

    it(`the count after another absence: a delay whose input stopped, off by its own switch or a use for less than its tail, resumes its line and rings it out in full from its first turn back, blocks of ${frames}`, () => {
      const TEN = tailFramesOf('delay', Float64Array.from(factsOf('delay').def.params.map((param) => ({ time: 0.01, feedback: 0.5, mix: 1 } as Record<string, number>)[param.id] ?? param.default)), 1)
      for (const cause of ['its input quiet from block 20 to 138', 'its feeder off from block 20 to 138']) {
        for (const by of ['own switch', 'use']) {
          const id = by === 'use' ? 'u/x' : 'x'
          const verdict = named(`a delay of 10 ms, feedback 0.5, ${cause}, off by its ${by} at 30 and on at 40 (less than its tail), blocks of ${frames}`)
          const { cell } = verdict
          const reached = (b: number): boolean => verdict.twin.would[b]?.get('fx')?.has(id) === true
          // Its first turn back: the first block after the switch-off at 30 (scaled) that the engine reaches it in again.
          const away = firstBlock(cell.blocks, at(30, frames), (b) => !reached(b))
          const back = firstBlock(cell.blocks, away, reached)
          const stop = back + Math.ceil(TEN / frames)
          const asleep = stopped(verdict, id)
          expect(asleep[0], `${cause}, ${by}`).toBe(stop)
          // The count running on through the absence stops it at its tail from the first silent block, before its first turn back plus its tail.
          const through = oracle(cell, verdict.walked, { countThroughAbsence: true }).schedule.silent.flatMap((block, b) => (block.get('fx')?.has(id) === true ? [b] : []))
          expect(through[0] as number, `${cause}, ${by}`).toBeLessThan(stop - (back - away))
          // Its line resumed and rang out in full: the twin equals the render with no dormancy at all up to its stop.
          const plain = renderPlain(cell, 'off')
          const upTo = compareAudio(verdict.twin.rendered.out.map((c) => c.subarray(0, stop * frames)), plain.map((c) => c.subarray(0, stop * frames)), frames).value
          report(`${cell.name}: away from block ${away}, back at ${back}, stopped from ${stop} (the count run on through: ${through[0]}); up to the stop against no dormancy ${upTo.toExponential(2)}`)
          expect(upTo, `${cause}, ${by}`).toBeLessThanOrEqual(TOLERANCE)
        }
      }
    })

    it(`rules 8 and 9 on one filter: its cutoff routed from a running LFO, it stops after a switched-off gain and stays awake on a quiet input, blocks of ${frames}`, () => {
      // The stretch's end follows the filter's declared tail: the cells are found by the rest of the name, exactly one each.
      const lone = (prefix: string): Verdict => {
        const found = verdicts().filter((verdict) => verdict.cell.name.startsWith(prefix) && /^\d+, blocks of \d+$/.test(verdict.cell.name.slice(prefix.length)) && verdict.cell.frames === frames)
        expect(found.map((verdict) => verdict.cell.name), prefix).toHaveLength(1)
        return found[0] as Verdict
      }
      const quiet = lone('a filter at 300 Hz, resonance 20, its cutoff routed from a running LFO, its input quiet from block 20 to ')
      const off = lone('a filter at 300 Hz, resonance 20, its cutoff routed from a running LFO, its feeder off from block 20 to ')
      expect(stopped(quiet, 'x')).toEqual([])
      expect(stopped(off, 'x').length).toBeGreaterThan(20)
      expect(new Set(stopped(off, 'x').map((b) => off.schedule.silent[b]?.get('fx')?.get('x')))).toEqual(new Set(['stopped']))
    })

    it(`never fed: the other velocity layer's filter in a voice from silence runs the first block and no other, blocks of ${frames}`, () => {
      const verdict = named(`velocity layers with filters of their own: one soft note in a new instrument, blocks of ${frames}`)
      const rendered = verdict.walked.snaps.flatMap((block, b) => (block.get('v0/0')?.rendered === true ? [b] : []))
      const start = rendered[0] as number
      expect(stopped(verdict, 'fA', 'v0/0')).toEqual(rendered.filter((b) => b > start))
      expect(stopped(verdict, 'fB', 'v0/0')).toEqual([])
    })

    it(`a shared effect asleep wakes in the first block of the next note, no block late, blocks of ${frames}`, () => {
      const verdict = named(`a delay of 10 ms, feedback 0.5 in the shared stage after a voice that ends, the next note while it sleeps, blocks of ${frames}`)
      const asleep = stopped(verdict, 'd', 'shared')
      const note = verdict.cell.events.find((event) => event.kind === 'noteOn' && event.pitch === 52)?.block as number
      expect(asleep.length).toBeGreaterThan(10)
      expect(asleep[asleep.length - 1]).toBe(note - 1)
      expect(new Set(asleep.map((b) => verdict.schedule.silent[b]?.get('shared')?.get('d')))).toEqual(new Set(['quiet']))
      // The voice send, read only through the boundary by the sleeper, is not taken away for it (reading 10: a sleeper reads as a running node).
      expect(verdict.twin.wakes.filter((each) => each.id === 'd' && each.block === note).map((each) => [each.reset, each.fade, each.silent])).toEqual([[true, false, true]])
    })
  }
})

describe('2g. verify before stopping (reading 23)', () => {
  const stoppedIn = (verdict: Verdict, schedule: Schedule = verdict.schedule): number[] => schedule.silent.flatMap((block, b) => (block.get('fx')?.has('x') === true ? [b] : []))
  const cells = (): Verdict[] => verdicts().filter((verdict) => verdict.cell.kinds.includes('a check before the stop'))

  it('past its deadline a node stops at the first block whose counted turn before wrote under 1e-4, read from the twin\'s own render', () => {
    expect(cells().length).toBe(18)
    for (const verdict of cells()) {
      const { cell } = verdict
      const checks = verdict.twin.checks.filter((check) => check.key === 'fx' && check.id === 'x')
      const stopped = new Set(stoppedIn(verdict))
      report(`${cell.name}: checks at blocks ${checks.map((check) => `${check.block}${check.stopped ? ' (stop)' : ''} ${check.peak.toExponential(2)}`).join(', ')}`)
      expect(checks.length, cell.name).toBeGreaterThan(0)
      for (const check of checks) {
        expect(check.stopped, `${cell.name}: block ${check.block}`).toBe(check.peak < STOP_CHECK)
        expect(stopped.has(check.block), `${cell.name}: block ${check.block}`).toBe(check.stopped)
        // Where the filter alone reaches the track (a quiet cause: no dry path), what the check read is the render's output in the
        // block before, every frame of every channel.
        if (cell.kinds.includes('quiet input')) {
          const from = (check.block - 1) * cell.frames
          const peak = verdict.twin.rendered.out.reduce((most, channel) => channel.subarray(from, from + cell.frames).reduce((m, x) => Math.max(m, Math.abs(x)), most), 0)
          expect(peak, `${cell.name}: block ${check.block - 1}`).toBe(check.peak)
        }
      }
      // A held check takes its turn and asks again at the next block, until one stops it.
      const run = checks.filter((check) => !check.stopped).map((check) => check.block)
      const stop = checks.find((check) => check.stopped)
      if (stop !== undefined) expect(run.filter((b) => b < stop.block), cell.name).toEqual(Array.from({ length: run.filter((b) => b < stop.block).length }, (_, k) => stop.block - run.filter((b) => b < stop.block).length + k))
    }
  })

  it('the check moves the stop where it holds, keeps the filter awake through a sine under the scan\'s threshold, and is never asked of a node with no tail', () => {
    for (const verdict of cells().filter((each) => each.cell.kinds.includes('held past its deadline by the check'))) {
      const without = stoppedIn(verdict, oracle(verdict.cell, verdict.walked, { noVerify: true }).schedule)
      const own = stoppedIn(verdict)
      report(`${verdict.cell.name}: stopped from block ${own[0]}, with no check from ${without[0]}`)
      expect(own[0] as number, verdict.cell.name).toBeGreaterThan(without[0] as number)
      if (!verdict.cell.kinds.includes('kept awake by the check')) continue
      // The sine under the threshold: from block 20 to its end (named in the cell), the filter is never stopped with the check, and
      // stopped inside it without.
      const end = Number(/to (\d+), its input back/.exec(verdict.cell.name)?.[1])
      const inSine = (b: number): boolean => b * verdict.cell.frames >= 20 * 128 && (b + 1) * verdict.cell.frames <= end * 128
      expect(own.filter(inSine), verdict.cell.name).toEqual([])
      expect(without.filter(inSine).length, verdict.cell.name).toBeGreaterThan(0)
      expect(own[0] as number, verdict.cell.name).toBeGreaterThanOrEqual(at(end, verdict.cell.frames))
    }
    // A node with no counted turn behind it stops as reading 12 says. A node with no tail has one only where another rule gave it a turn
    // inside its count (its own switch fading, reading 1; a first block, reading 11): asked there, it wrote the zeros of its silent inputs
    // and stops; nowhere does the check hold one, but for a compressor, by its gain reduction: after turns reading 25 gave it, or in the
    // cells where another rule gives it a turn while it still holds (`COUNTED_FIRST`: the ten made for it with `atRest` not answered,
    // eight of them as they ship, and the two with a release of 5 ms and its feeder off, switched off with it and on 3 blocks later).
    const asked = verdicts().flatMap((verdict) => verdict.twin.checks.map((check) => ({ verdict, check })))
    const typeOf = (verdict: Verdict, id: string): string | undefined => verdict.walked.structures.map((structure) => structure.type.get(id)).find((type) => type !== undefined)
    const tailless = asked.filter(({ verdict, check }) => factsOf(typeOf(verdict, check.id) ?? 'gain').def.tailSeconds === undefined)
    report(`a node with no tail asked the check: ${tailless.length} times in ${new Set(tailless.map(({ verdict }) => verdict)).size} cells, held ${tailless.filter(({ check }) => !check.stopped).length}`)
    const reduced = verdicts().filter((verdict) => verdict.cell.kinds.includes(HELD_BY_UNREAD))
    expect(reduced.length).toBe(10)
    for (const verdict of reduced) expect(verdict.twin.checks.filter((check) => !check.stopped && typeOf(verdict, check.id) === 'compressor').length, verdict.cell.name).toBeGreaterThan(1)
    const first = verdicts().filter((verdict) => verdict.cell.kinds.includes(COUNTED_FIRST))
    expect(first.length).toBe(20)
    const afterRest = ({ verdict, check }: (typeof asked)[number]): boolean => verdict.twin.unrested.some((turn) => turn.key === check.key && turn.id === check.id && turn.block < check.block)
    expect(tailless.filter((each) => !each.check.stopped && !(typeOf(each.verdict, each.check.id) === 'compressor' && (first.includes(each.verdict) || afterRest(each)))).map(({ verdict, check }) => `${verdict.cell.name}: ${check.id} at ${check.block}`)).toEqual([])
    // None of those cells is named for nothing.
    expect(first.filter((verdict) => !tailless.some((each) => each.verdict === verdict && !each.check.stopped && !afterRest(each))).map((verdict) => verdict.cell.name)).toEqual([])
    const neverFed = verdicts().filter((verdict) => verdict.cell.kinds.includes('never fed') && !verdict.cell.kinds.includes('chain of sleepers'))
    expect(neverFed.length).toBeGreaterThan(3)
    expect(neverFed.flatMap((verdict) => verdict.twin.checks.filter((check) => check.id === 'x' && check.block <= at(40, verdict.cell.frames)).map((check) => `${verdict.cell.name}: at ${check.block}`))).toEqual([])
    const held = verdicts().filter((verdict) => verdict.twin.checks.some((check) => !check.stopped))
    report(`the check holds a node past its deadline in ${held.length} of ${verdicts().length} cells: ${held.filter((verdict) => verdict.cell.family !== 'check').map((verdict) => verdict.cell.name).join('; ')}`)
  }, 120_000)
})

describe('2h. an install\'s first block stops nothing by silence (reading 24)', () => {
  const stoppedIn = (schedule: Schedule): number[] => schedule.silent.flatMap((block, b) => (block.get('fx')?.has('x') === true ? [b] : []))
  for (const frames of [128, 37]) {
    it(`a bandpass the check holds: an install at each block it is held, at its stop and after, and while it counts, blocks of ${frames}`, () => {
      const plain = verdicts().find((verdict) => verdict.cell.name === checkedPlain(frames)) as Verdict
      const stops = stoppedIn(plain.schedule)
      const stop = stops[0] as number
      const held = plain.twin.checks.filter((check) => check.id === 'x' && !check.stopped).map((check) => check.block)
      const installs = verdicts().filter((verdict) => verdict.cell.frames === frames && verdict.cell.kinds.includes('an install while the check is asked'))
      const blockOf = (verdict: Verdict): number => verdict.cell.events.find((event) => event.kind === 'install')?.block as number
      const at = installs.map(blockOf)
      report(`${checkedPlain(frames)}: held at ${held.join(', ')}, stopped from ${stop}; installs at ${at.join(', ')}`)
      // The cells reach every block the check holds it in, its stop, a block it sleeps in, and a block it only counts in.
      expect(held.length).toBeGreaterThan(0)
      for (const b of [...held, stop, stop + 1]) expect(at, `an install at ${b}`).toContain(b)
      expect(at.some((b) => b < (held[0] as number))).toBe(true)
      let movedZeroed = 0
      let movedOwn = 0
      for (const verdict of installs) {
        const b = blockOf(verdict)
        const own = stoppedIn(verdict.schedule)
        const asked = verdict.twin.checks.filter((check) => check.id === 'x')
        // Nothing is asked in the install's first block.
        expect(asked.filter((check) => check.block === b), verdict.cell.name).toEqual([])
        const zeroed = stoppedIn(oracle(verdict.cell, verdict.walked, { stopAtInstall: 'zeroed' }).schedule)
        const ownRead = stoppedIn(oracle(verdict.cell, verdict.walked, { stopAtInstall: 'own' }).schedule)
        if (zeroed[0] !== own[0]) movedZeroed++
        if (ownRead[0] !== own[0]) movedOwn++
        const plainOut = plain.twin.rendered.out
        const outside = (from: number, to: number): number => compareAudio(verdict.twin.rendered.out.map((c) => c.subarray(from * frames, to * frames)), plainOut.map((c) => c.subarray(from * frames, to * frames)), frames).value
        if (b === stop) {
          // At the block the check would stop it: it takes that turn and is stopped from the next, asked again there.
          expect(own[0], verdict.cell.name).toBe(stop + 1)
          expect(asked.find((check) => check.stopped)?.block, verdict.cell.name).toBe(stop + 1)
          expect(outside(0, stop), verdict.cell.name).toBeLessThanOrEqual(TOLERANCE)
          expect(outside(stop + 1, verdict.cell.blocks), verdict.cell.name).toBeLessThanOrEqual(TOLERANCE)
          expect(outside(stop, stop + 1), verdict.cell.name).toBeLessThan(STOP_CHECK)
          // Without the rule it stops in the install's block, reading its own last turn or the zeroed buffers alike.
          expect([zeroed[0], ownRead[0]], verdict.cell.name).toEqual([stop, stop])
        } else {
          // While it counts (the count not restarted), while the check holds it, and once it sleeps: as with no install.
          expect(own, verdict.cell.name).toEqual(stops)
          expect(outside(0, verdict.cell.blocks), verdict.cell.name).toBeLessThanOrEqual(TOLERANCE)
          expect(ownRead, verdict.cell.name).toEqual(stops)
          // Reading the zeroed buffers, a node the check holds stops in the install's block; one that counts or sleeps does not move.
          expect(zeroed[0], verdict.cell.name).toBe(held.includes(b) ? b : stop)
        }
      }
      report(`blocks of ${frames}: without reading 24 the stop moves in ${movedZeroed} of ${installs.length} install cells reading the zeroed buffers, ${movedOwn} reading its own last turn`)
      expect(movedZeroed).toBe(held.length + 1)
      expect(movedOwn).toBe(1)
    }, 60_000)
  }
})

describe('2e. the start cells catch a fade at a voice\'s start', () => {
  it('a fade at the start parts every start where a reset part that keeps its input (an audio input wired) takes its turn in the start block', () => {
    // A part still gated at the start (its use or its switch off) reads nothing there: a fade it took would not be heard. Nor would a "was
    // dormant" mark carried past the start and taken at its later wake by the use or the switch: switching on brings the inputs up in the
    // second of the two fades, after one fade from the wake has run out, and that wake resets the part on both sides anyway (from a voice's
    // start an off part's absence counts as from long ago). Those cells hold only their equality with a new instrument's note (2d).
    // Nor a part silence had stopped when the voice last rendered: nothing was arriving at it then, and where nothing arrives at the
    // start either (the other velocity layer's filter) a fade fades silence.
    const starts = verdicts().filter((verdict) => verdict.cell.frames !== 1 && verdict.twin.wakes.some((wake) => wake.first && !wake.silent && wake.reset && factsOf(wake.type).keepsInput && factsOf(wake.type).audioIns.size > 0 && verdict.twin.would[wake.block]?.get(wake.key)?.has(wake.id) === true))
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
    // The fade's mutations where a wake has one: its input ran on (reading 2).
    const fading = all.filter((verdict) => reachOf(verdict).fadedWakes > 0)
    const dormant = all.filter((verdict) => reachOf(verdict).dormant > 0)
    for (const [label, model] of MUTATIONS) {
      const cells = model.shift !== undefined ? dormant : model.noReset === true ? waking : fading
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

/** Whether two schedules keep a different node copy from its turn in some block. */
const schedulesPart = (a: Schedule, b: Schedule): boolean =>
  a.dormant.some((block, k) => [...block].some(([key, set]) => set.size !== (b.dormant[k]?.get(key)?.size ?? 0) || [...set].some((id) => b.dormant[k]?.get(key)?.has(id) !== true)))

describe('3b. the twin\'s rules for the stop by silence, each one changed', () => {
  /** The cells of every kind in `kinds` and none in `but`, at blocks of 128 and 37. */
  const of = (kinds: readonly string[], but: readonly string[] = []): Verdict[] => verdicts().filter((verdict) => verdict.cell.frames !== 1 && kinds.every((kind) => verdict.cell.kinds.includes(kind)) && !but.some((kind) => verdict.cell.kinds.includes(kind)))

  it('a rule of the schedule changed moves the schedule in every cell made for it', () => {
    const RULES: ReadonlyArray<readonly [string, TwinModel, Verdict[]]> = [
      // Rule 9's node under a moving table then stops as rule 8's does; rule 8's then stays awake as rule 9's does.
      ['the cause ignored: every silent input read as stopped', { cause: 'stopped' }, of(['awake under a moving table'])],
      ['the cause ignored: every silent input read as quiet', { cause: 'quiet' }, of(['stopped silence', 'a running LFO on a route'])],
      // (A tail turned down never pulls the deadline in: worked out once, it gives the same schedule; the deadline's own mutation below.)
      ['the count against a tail worked out once', { tailOnce: true }, of(['the tail turned up'])],
      ['a shortened tail cutting the count (f − s < T, T current)', { shortenedCuts: true }, of(['the tail turned down'])],
      // Rule 8's nodes a running LFO moves: measured from each change, they never stop (not a gain or a compressor, whose tail is 0, nor the filter at
      // 20 kHz, whose tail is under a block).
      ['the deadline measured from the change (f + frames + T_new)', { deadlineFromChange: true }, of(['stopped silence']).filter((verdict) => (verdict.cell.kinds.includes('a running LFO on a route') || verdict.cell.kinds.includes('a running LFO on a binding')) && !verdict.cell.name.startsWith('a gain') && !verdict.cell.kinds.includes(LETS_GO) && !verdict.cell.name.includes('20 kHz'))],
      ['"fed" kept across a voice\'s start from silence', { fedThroughStart: true }, of(['fed cleared at a voice\'s start'])],
      ['a node never fed waits its tail out', { neverFedWaits: true }, of(['never fed'])],
      ['the scan at 1e-4', { threshold: 1e-4 }, of(['over the threshold'])],
      ['the scan at 1e-6', { threshold: 1e-6 }, of(['under the threshold'])],
      ['no scan', { threshold: 0 }, [...of(['quiet input', 'sleep'], ['back inside the count', 'back before the whole chain has stopped', 'awake under a moving table', HOLDING]), ...of(['a voice from silence while a shared effect sleeps'])]],
      // (A count that would start in a first block: since a voice's start clears "fed" (reading 4), a node silent there is never fed and
      // stops in the second block whenever its count started, so that rule moves no cell; it stays in \`STEP_SIX\` to sort step 6's.)
      ['what only its parameters read stops and returns with the node (one walk)', { oneWalk: true }, of(['a modulator behind a sleeper'], ['a modulator read elsewhere', 'awake under a moving table'])],
      // The owner's rules of 2026-11-29, each taken back.
      ['a modulator dormant behind a stopped node (reading 10 as it stood)', { sleeperReadsOnlyAudio: true }, of(['a modulator behind a sleeper'], ['a modulator read elsewhere', 'awake under a moving table'])],
      ['the count running on through another absence', { countThroughAbsence: true }, of(['a count restarted after another absence'])],
      ['a global producer\'s wake read on time', { globalWakeOnTime: true }, of(['a global producer\'s wake'])],
      // The owner's rule of 2026-11-29 on the stop, taken back.
      ['a stop at the deadline with no check of the last turn\'s output (reading 23 taken back)', { noVerify: true }, of(['held past its deadline by the check'])],
      // The owner's rule of 2026-12-03, taken back: a compressor stops with its gain reduction held.
      ['a stop whatever the node holds (reading 25 taken back)', { noRest: true }, [...of([LETS_GO]), ...of([HOLDING])]],
      // The owner's rule of 2026-11-29 on installs, taken back as the engine had it: at an install's first block the check reads the new
      // zeroed buffers and stops a node it holds (every install from the deadline to the stop, the node not yet stopped there).
      ['a kept node stopping in the block after an install\'s adopt, the check reading zeroed buffers (reading 24 taken back)', { stopAtInstall: 'zeroed' }, of(['an install past the deadline']).filter((verdict) => {
        const install = verdict.cell.events.find((event) => event.kind === 'install')?.block as number
        return verdict.schedule.silent[install - 1]?.get('fx')?.has('x') !== true
      })],
    ]
    for (const [label, model, cells] of RULES) {
      const moved = cells.filter((verdict) => schedulesPart(oracle(verdict.cell, verdict.walked, model).schedule, verdict.schedule))
      report(`rule "${label}": the schedule moves in ${moved.length} of ${cells.length} cells`)
      expect(cells.length, label).toBeGreaterThan(1)
      expect(cells.filter((verdict) => !moved.includes(verdict)).map((verdict) => verdict.cell.name), label).toEqual([])
    }
  }, 120_000)

  it('a wake by silence a block late, with a fade, with no reset, or with tables that ramp from what they held, each changes what the twin renders', () => {
    const all = verdicts().filter((verdict) => verdict.cell.frames !== 1)
    const woken = all.filter((verdict) => reachOf(verdict).silentWakes > 0)
    // A node that keeps its input, reset at a wake by silence into a signal; and one whose table a modulator moves, woken by silence.
    const reset = all.filter((verdict) => reachOf(verdict).silentResets > 0)
    const tabled = all.filter((verdict) => reachOf(verdict).silentWakes > 0 && verdict.cell.kinds.includes('a running LFO on a route'))
    const both = all.filter((verdict) => verdict.cell.kinds.includes('silence and backward dormancy on one node') && !verdict.cell.name.startsWith('a gain') && verdict.cell.name.includes('its input back at 90'))
    const MUTATIONS: ReadonlyArray<readonly [string, TwinModel, Verdict[], number]> = [
      ['a wake by silence a block late', { shift: 'silentWakeLate' }, woken, 0.75],
      ['a wake by silence with a fade of its own', { silentFade: true }, reset, 0.75],
      // After its tail a node holds at most its residue: a reset it is not given is heard only where that is over 1e-6.
      ['a wake by silence with no reset', { noReset: true }, reset, 0],
      ['a woken node\'s tables ramping from what they held', { staleTables: true }, tabled, 0.25],
      // Step 6's rule: a fade at every wake after backward dormancy at any block since the last turn, though only silence held just
      // before the wake. Every cell whose reader is back before its input is has such a wake (where the reader comes back last, the
      // wake is out of backward dormancy and fades under both).
      ['a fade at every wake after backward dormancy at any block since the last turn', { fadeAfterBackward: true }, both, 0.99],
    ]
    for (const [label, model, cells, share] of MUTATIONS) {
      let noticed = 0
      for (const verdict of cells) if (compareAudio(renderTwin(verdict.cell, verdict.schedule, model).rendered.out, verdict.twin.rendered.out, verdict.cell.frames).value > TOLERANCE) noticed++
      report(`mutation "${label}": noticed in ${noticed} of ${cells.length} cells`)
      expect(cells.length, label).toBeGreaterThan(5)
      expect(noticed, label).toBeGreaterThan(cells.length * share)
    }
  }, 120_000)
})

describe('3c. the fade by the buffers\' states (the rule this file followed for one round)', () => {
  it('parts the twin wherever a node wakes behind a feeder that was dormant with it, and lets a step into its empty state there', () => {
    // A node that keeps its input, woken out of backward dormancy: the twin fades its inputs in. By the buffers' states it would not where
    // its feeder was dormant too (a stopped buffer in the block before), though the feeder resumes mid-signal.
    const cells = verdicts().filter((verdict) => verdict.cell.frames !== 1 && reachOf(verdict).fadedWakes > 0)
    let moved = 0
    let steps = 0
    let largest = 0
    for (const verdict of cells) {
      const other = oracle(verdict.cell, verdict.walked, { fadeByBuffers: true }).run
      if (compareAudio(other.rendered.out, verdict.twin.rendered.out, verdict.cell.frames).value > TOLERANCE) moved++
      for (const wake of other.wakes) {
        if (wake.first || wake.silent || !((wake.step ?? 0) > 1e-3)) continue
        steps++
        largest = Math.max(largest, wake.step as number)
      }
    }
    report(`the fade by the buffers' states: the twin's render moves in ${moved} of ${cells.length} cells with a faded wake; ${steps} wakes with no fade and a first input frame over 1e-3, the largest ${largest.toExponential(2)}`)
    expect(moved).toBeGreaterThan(30)
    expect(steps).toBeGreaterThan(30)
    // The twin's own rule lets none in after backward dormancy: every such wake it resets with no fade had only silence before it.
    const own = verdicts().flatMap((verdict) => verdict.twin.wakes.filter((wake) => !wake.first && wake.step !== undefined).map((wake) => ({ name: verdict.cell.name, wake })))
    const line = ({ name, wake }: (typeof own)[number]): string => `${name}: ${wake.key} ${wake.id} at block ${wake.block}: ${(wake.step as number).toExponential(2)}`
    const backward = own.filter(({ wake }) => !wake.silent)
    // A wake by silence alone starts from what the block before left under the threshold. Under reading 10 as it stood, a voice's gain
    // whose `cv` is its envelope, stopped while its input was, woke on its envelope gone dormant behind it: zeros in its wake block and a
    // step in the next, the block the shared effect then woke in (1.67e-3 and 1.20e-3 in the two steal cells). The envelope runs on now.
    const bySilence = own.filter(({ wake }) => wake.silent && (wake.step as number) > 1e-3)
    report(`the twin's wakes reset with no fade: ${own.length}, ${backward.length} of them after backward dormancy, a first input frame over 1e-3 in ${backward.filter(({ wake }) => (wake.step as number) > 1e-3).length} of those (the largest ${backward.reduce((most, { wake }) => Math.max(most, wake.step as number), 0).toExponential(2)}); by silence alone over 1e-3: ${bySilence.length}, the largest by silence ${own.filter(({ wake }) => wake.silent).reduce((most, { wake }) => Math.max(most, wake.step as number), 0).toExponential(2)}`)
    for (const each of bySilence) report(`    ${line(each)}`)
    for (const name of ['a comb, three notes on two voices (a steal), g off and on, blocks of 128', 'a resonant filter, three notes on two voices (a steal), g off and on, blocks of 128']) {
      const steps = own.filter((each) => each.name === name && each.wake.silent)
      report(`    ${name}: its wakes by silence reset with no fade ${steps.map(line).join('; ') || 'none'}`)
      const before = verdicts().find((verdict) => verdict.cell.name === name) as Verdict
      const old = oracle(before.cell, before.walked, { sleeperReadsOnlyAudio: true }).run.wakes.filter((wake) => wake.silent && !wake.first && (wake.step ?? 0) > 1e-3)
      report(`    ${name}: under reading 10 as it stood, over 1e-3: ${old.map((wake) => `${wake.key} ${wake.id} at block ${wake.block}: ${(wake.step as number).toExponential(2)}`).join('; ') || 'none'}`)
    }
    expect(own.length).toBeGreaterThan(100)
    expect(backward.length).toBeGreaterThan(10)
    expect(backward.filter(({ wake }) => (wake.step as number) > 1e-3).map(line)).toEqual([])
    expect(bySilence.map(line)).toEqual([])
  }, 120_000)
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
    // The stop by silence: each kind of cell reaches a node silence stops, under the cause it is made for; the "never" cells never stop
    // their part, a level over the threshold and a table that moves under a quiet cause stop nothing.
    const silent = (kind: string): { cells: number; silent: number; quiet: number; wakes: number } => {
      const of = verdicts().filter((verdict) => verdict.cell.kinds.includes(kind))
      const reach = of.map((verdict) => reachOf(verdict))
      return { cells: of.length, silent: reach.filter((each) => each.silent > 0).length, quiet: reach.filter((each) => each.quiet > 0).length, wakes: reach.filter((each) => each.silentWakes > 0).length }
    }
    const SILENCE = ['quiet input', 'stopped silence', 'chain of sleepers', 'a sum of a quiet entry and a stopped source', 'a wake by the feeder coming back', 'a parameter while it counts', 'a bound knob held still', 'a set while it counts', 'a curve while it counts', 'the tail turned up', 'the tail turned down', 'never fed', 'fed by a first block', 'a modulator behind a sleeper', 'the LFO that kept it awake stops', 'under the threshold', 'a table pinned at its range\'s end', 'an install while it counts', 'an install at the block it stops in', 'an install while it sleeps', 'an install at the block it wakes in', 'silence and backward dormancy on one node', 'a shared effect after voices that end', 'a voice from silence while a shared effect sleeps', 'the other layer\'s filter in a voice from silence', 'a count from a voice\'s start', 'a count restarted after another absence', 'another absence past the tail', 'own switch while it counts', 'a use while it counts', 'a global producer\'s wake', 'a running LFO on a binding', 'a block-rate table pinned', 'an audio-rate table pinned', 'a tail shortened mid-count', 'fed cleared at a voice\'s start', 'a check before the stop', 'held past its deadline by the check', 'kept awake by the check', 'an install while the check is asked', LETS_GO, 'reverb', 'delay', 'filter', 'gain', 'compressor']
    for (const kind of SILENCE) {
      const reach = silent(kind)
      report(`silence, kind ${kind}: ${reach.cells} cells, ${reach.silent} with a node stopped by silence (${reach.quiet} with a quiet cause), ${reach.wakes} with a wake by silence`)
      expect(reach.silent, kind).toBeGreaterThan(0)
      // (The other layer's filter is stopped to its voice's end: it is reset at the next start, not woken.)
      if (kind !== 'the other layer\'s filter in a voice from silence' && kind !== 'a count from a voice\'s start' && kind !== 'fed cleared at a voice\'s start') expect(reach.wakes, kind).toBeGreaterThan(0)
    }
    for (const kind of ['quiet input', 'a sum of a quiet entry and a stopped source', 'under the threshold', 'a shared effect after voices that end']) expect(silent(kind).quiet, kind).toBeGreaterThan(0)
    // At every block length: a node that keeps its input stopped by silence under each cause, and reset at its wake.
    for (const frames of [128, 37, 1]) {
      const reach = verdicts().filter((verdict) => verdict.cell.frames === frames).map((verdict) => reachOf(verdict))
      report(`silence, blocks of ${frames}: ${reach.filter((each) => each.quiet > 0).length} cells with a quiet cause, ${reach.filter((each) => each.silent > each.quiet).length} with a stopped one, ${reach.filter((each) => each.silentResets > 0).length} with a reset at a wake by silence`)
      expect(reach.filter((each) => each.quiet > 0).length, `blocks of ${frames}`).toBeGreaterThan(0)
      expect(reach.filter((each) => each.silent > each.quiet).length, `blocks of ${frames}`).toBeGreaterThan(0)
      expect(reach.filter((each) => each.silentResets > 0).length, `blocks of ${frames}`).toBeGreaterThan(0)
    }
    const firstNote = (verdict: Verdict): number => verdict.cell.events.find((event) => event.kind === 'noteOn')?.block ?? 0
    const partStopped = (verdict: Verdict, ids: readonly string[], from = 0): boolean => verdict.schedule.silent.slice(from).some((block) => [...block.values()].some((causes) => ids.some((id) => causes.has(id))))
    for (const [kind, ids] of [['never', ['x']], ['over the threshold', ['x']], ['awake under a moving table', ['x', 'p']], ['back inside the count', ['x']], [HOLDING, ['x', 'd']]] as const) {
      const of = verdicts().filter((verdict) => verdict.cell.kinds.includes(kind))
      expect(of.length, kind).toBeGreaterThan(3)
      // (The *Send* is the part that never stops in its cells; the gain it reads does. A compressor in an instrument is read from the first
      // note: before it nothing has been fed, and one that holds nothing stops.)
      expect(of.filter((verdict) => partStopped(verdict, verdict.cell.kinds.includes('sideEffects') ? ['snd'] : ids, kind === HOLDING ? firstNote(verdict) : 0)).map((verdict) => verdict.cell.name), kind).toEqual([])
    }
    // Reading 25: in each cell made for it the compressor is given a turn by it and stops in the very next block, so in the same silence.
    const rested = verdicts().filter((verdict) => verdict.cell.kinds.includes(LETS_GO))
    expect(rested.length).toBeGreaterThan(40)
    expect(rested.filter((verdict) => !verdict.twin.unrested.some((turn) => turn.id === 'x' && verdict.schedule.silent[turn.block + 1]?.get(turn.key)?.has('x') === true)).map((verdict) => verdict.cell.name)).toEqual([])
    for (const kind of ['a read value output', 'a tail at the cap', 'a generator', 'sideEffects', 'a bypassed feeder passing']) expect(verdicts().filter((verdict) => verdict.cell.kinds.includes(kind)).length, kind).toBeGreaterThan(1)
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
    // For the report: which of step 6's rules the twin must take back for each failing cell to hold on this tree (the fewest), with one
    // cell of each set. A cell that holds under none of them is a fault of the twin, of the tree, or an open reading.
    if (process.env.DIFF_REPORT === '1') {
      const families = new Map<string, Verdict[]>()
      for (const verdict of verdicts().filter((each) => !holds(each))) {
        const rules = stepSixRules(verdict.cell)
        const family = rules === null ? 'holds under none of step 6\'s rules' : rules.join(' + ')
        families.set(family, [...(families.get(family) ?? []), verdict])
      }
      for (const [family, cells] of [...families].sort(([, a], [, b]) => b.length - a.length)) {
        report(`step 6's rules that explain a failure: ${cells.length} cells: ${family}`)
        for (const verdict of cells.slice(0, family.startsWith('holds under none') ? cells.length : 1)) report(`    ${failureOf(verdict)}`)
      }
    }
    expect(failures).toEqual([])
  }, 600_000)
})
