import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, type DspNode } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import type { RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { type DormancyMode, setDormancyDefault } from './plan-dormancy'
import { createNonFiniteCount } from './sanitize'
import { REASON_ASLEEP, REASON_DORMANT, REASON_UNHEARD, hasReason } from './suspend'
import {
  type Cell,
  type WatchedStage,
  bypassCells,
  controlCells,
  exitCells,
  installCells,
  limitCells,
  readerCells,
  renderCell,
  renderWatched,
  secondDifference,
  stageCells,
  switchlessCells,
} from './use-differential-fixtures'

/*
 * The walks against the same renders without them (I4b step 6): the plan compiled with dynamic dormancy (`walk`) and with only the unheard
 * nodes skipped (`static`), the same switches set at the same block edges.
 *
 * (a) What is heard is the same, bit for bit, up to the block in which silence first stops a part (I4b step 7: what an entry under
 *     −100 dBFS still carried, and what a part's tail still held, is cut from there, the two renders within −80 dBFS of each other), and
 *     within that bound up to the block in which a part that keeps state wakes from dormancy (an oscillator's or an
 *     LFO's phase stood still while it slept, a delay or a filter wakes empty: ADR-0008 rule 4), or a node whose readers' bindings held
 *     while it slept wakes (rule 5: they go back to it over one fade, where the render without walks follows it at once; a binding's hold
 *     is state too), or a node with a parameter a wire moves wakes (its table starts from its sources' frame 0, as in a first block,
 *     where the render without walks is mid-ramp); and throughout where every part is stateless, through every install (an install
 *     wakes nothing). What the walked render must be from a stateful wake on is the twin's
 *     to say (`dormancy-twin.test.ts`), not this comparison's.
 * (b) A reader that runs never reads a dormant producer's stale frames: in a block where a reader runs and a node it reads at an input, a
 *     sum, a binding or a route is dormant, that node's outputs are silent (cleared: rule 5).
 * (c) A node dormant in a block does not run in it; one that silence keeps from its turn through a block (stopped by it before the block
 *     and after it) does not either. Silence stops and wakes a node as the stage's order reaches it, inside the block.
 *
 * Over the module-use cells of the step-4 differential (`use-differential-fixtures.ts`: readers of every kind, nesting, sinks and *Sends*,
 * bypass, installs during a fade, readers in a later stage of an instrument, the stated limits): those whose parts are all stateless held to
 * (a) over the whole render, every cell (instruments, and uses with a filter or a delay inside, included) to (a) up to a stateful wake and
 * to (b) and (c); and over generated graphs: an insert graph and an instrument (voices, unison
 * lanes, a shared stage), each with random wiring (inputs, bindings, routes, switch bindings from compare nodes and controls), nodes no
 * sink reads, switch schedules, control moves, blocks of 128, 37 and 1, and in the insert graph installs at block edges.
 */

const RATE = 48000
const SAMPLES = new SampleBank()

afterEach(() => setDormancyDefault('walk'))

/** A seeded generator (mulberry32). */
const rngOf = (seed: number): (() => number) => {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/** The click bound: the largest second difference on the 110 Hz sine at −20 dBFS (`module-scopes.test.ts`). */
const CLICK = -60

/** The frames of the oscillator's own onset: two of its delay, then its sine from 0 (I5 step 5). */
const ONSET = 4

/** The node types that keep nothing from block to block: their wake from dormancy changes nothing heard. */
const STATELESS: ReadonlySet<string> = new Set(['trackIn', 'trackOut', 'output', 'gain', 'pan', 'add', 'compare', 'control', 'display', 'send'])

describe('the module-use cells, walked and not', () => {
  const families = [controlCells, readerCells, exitCells, switchlessCells, bypassCells, installCells]
  const cells = families.flatMap((cells) => cells()).filter((cell) => cell.graph === 'fx' && cell.flat.nodes.every((node) => STATELESS.has(node.type)))

  it(`renders the same with the walks and sleep as without them, bit for bit wherever either is above −80 dBFS, over the ${cells.length} insert-graph cells with stateless parts`, () => {
    expect(cells.length).toBeGreaterThan(500)
    const failures: string[] = []
    let cutFrames = 0
    let frames = 0
    for (const cell of cells) {
      setDormancyDefault('static')
      const plain = renderCell(cell).u
      const walked = watchCell(cell, 'walk')
      // Bit for bit in every block in which silence keeps no part from its turn; in a block in which it does (an entry under −100 dBFS:
      // with blocks of one frame, the sine's first frames and its zero crossings), within −80 dBFS: what sleep cuts. Up to the wake of a
      // part a reader's binding held meanwhile (rule 5: it goes back over a fade, where the render without sleep follows at once),
      // or of a part with a parameter a wire moves (its table starts from its sources' frame 0), which only a cell with a binding, a
      // route or a bound switch has.
      const end = walked.wokeAt
      if (end < cell.total && !/^(binding|route|switch)/.test(cell.name)) failures.push(`${cell.name}: a wake at ${end}`)
      for (const [name, a, b] of [['out', plain.out, walked.out], ['bus', plain.bus, walked.bus]] as const) {
        const at = a.subarray(0, end).findIndex((value, i) => !(walked.cut[i] === 1 ? Math.abs(value - (b[i] as number)) < 1e-4 : Object.is(value, b[i])))
        if (at >= 0) failures.push(`${cell.name}: ${name} frame ${at}: ${a[at]} against ${b[at]}`)
      }
      for (let i = 0; i < end; i++) if (!Object.is(plain.out[i], walked.out[i])) cutFrames++
      frames += end
    }
    expect(failures).toEqual([])
    if (process.env.DIFF_REPORT === '1') process.stdout.write(`stateless cells: ${cutFrames} frames of ${frames} differ (what sleep cuts)\n`)
    // Not vacuous: nearly every frame is the same bit for bit, and nearly every frame is compared.
    expect(cutFrames).toBeLessThan(frames / 200)
    expect(frames).toBeGreaterThan((cells.length * 4096 * 9) / 10)
  }, 120_000)

  it('every cell, stateful parts and instruments included: the same up to a stateful wake, no stale read, no dormant node run', () => {
    const all = [controlCells, readerCells, exitCells, switchlessCells, stageCells, bypassCells, installCells, limitCells].flatMap((cells) => cells())
    const failures: string[] = []
    let stateful = 0
    let whole = 0
    let dormant = 0
    let compared = 0
    let total = 0
    for (const cell of all) {
      const plain = watchCell(cell, 'static')
      const walked = watchCell(cell, 'walk')
      if (cell.graph === 'instrument' || !cell.flat.nodes.every((node) => STATELESS.has(node.type))) stateful++
      if (walked.wokeAt === cell.total) whole++
      // From a stateful wake on the renders part (a phase, a line), but what woke comes in over a fade: no step (the click bound of
      // `module-scopes.test.ts` on the 110 Hz sine at −20 dBFS; measured, the worst cell −84.0 dBFS against −84.4 without the walks).
      // Never before frame 4: the voice's sine starts from 0 two frames late (I5 step 5), a corner of its own at frame 3 that a wake
      // there (with blocks of one frame, a part asleep while the sine's first frames are 0) does not make.
      const click = walked.wokeAt < cell.total ? secondDifference(walked.out, Math.max(ONSET, walked.wokeAt - 2)) : -Infinity
      if (click > CLICK) failures.push(`${cell.family}: ${cell.name}: a step after the wake, ${click.toFixed(1)} dBFS`)
      dormant += walked.dormant
      compared += walked.wokeAt
      total += cell.total
      for (const [name, a, b] of [['out', plain.out, walked.out], ['bus', plain.bus, walked.bus]] as const) {
        const exact = Math.min(walked.tailAt, walked.wokeAt)
        const at = a.subarray(0, exact).findIndex((value, i) => !Object.is(value, b[i]))
        if (at >= 0) failures.push(`${cell.family}: ${cell.name}: ${name} frame ${at}: ${a[at]} against ${b[at]}`)
        // A tail cut (a part with state forward dormant): under −80 dB.
        const cut = a.subarray(exact, walked.wokeAt).findIndex((value, i) => !(Math.abs(value - (b[exact + i] as number)) < 1e-4))
        if (cut >= 0) failures.push(`${cell.family}: ${cell.name}: ${name} frame ${exact + cut} after a tail cut`)
      }
      for (const problem of [...plain.problems, ...walked.problems].slice(0, 3)) failures.push(`${cell.family}: ${cell.name}: ${problem}`)
    }
    if (process.env.DIFF_REPORT === '1') process.stdout.write(`cells ${all.length}, with state ${stateful}, compared whole ${whole}, frames compared ${compared} of ${total}, dormant node-blocks ${dormant}\n`)
    expect(failures).toEqual([])
    // Not vacuous: cells with state among them, nodes dormant, and most frames compared.
    expect(stateful).toBeGreaterThan(100)
    expect(dormant).toBeGreaterThan(all.length)
    expect(compared).toBeGreaterThan(total / 2)
  }, 120_000)
})

/** A cell's U rendered with its stages watched: (b) and (c) checked in every block, and the first frame after a stateful wake. */
const watchCell = (cell: Cell, mode: DormancyMode): Walked & { readonly bus: Float32Array; readonly cut: Uint8Array } => {
  setDormancyDefault(mode)
  const watches = new Map<RunningStage, Watch>()
  let current: Watch[] = []
  const watchOf = ({ stage, plan, name }: WatchedStage): Watch => {
    const known = watches.get(stage)
    if (known !== undefined) return known
    const watch = new Watch(stage, plan, name)
    // An install replaced the stage: it wakes nothing, so what was dormant before it is still told from what wakes after it.
    const before = current.find((other) => other.name === name)
    if (before !== undefined) watch.carry(before)
    watches.set(stage, watch)
    return watch
  }
  const problems: string[] = []
  let wokeAt = cell.total
  let tailAt = cell.total
  let dormant = 0
  let block = 0
  let start = 0
  // Per frame, 1 in a block in which silence keeps a part from its turn (before the block or after it).
  const cut = new Uint8Array(cell.total)
  const rendered = renderWatched(cell, {
    before(stages) {
      current = stages.map(watchOf)
      for (const watch of current) watch.start()
    },
    after(_, __, end) {
      for (const watch of current) {
        const seen = watch.check(block, problems)
        dormant += seen.dormant
        if (seen.woke && wokeAt === cell.total) wokeAt = seen.inside ? start : end
        // Silence stops a part inside the block: what it cuts is cut from the block's first frame.
        if (seen.tailed && tailAt === cell.total) tailAt = start
        if (seen.silenced) cut.fill(1, start, end)
      }
      block++
      start = end
    },
  })
  return { out: rendered.out, bus: rendered.bus, wokeAt, tailAt, problems, dormant, cut }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Generated graphs

interface Gen {
  readonly patch: Patch
  /** Per block, what is set before it: a switch or a control's value. */
  readonly sets: ReadonlyArray<{ readonly block: number; readonly node: string; readonly param: string; readonly value: number }>
  /** Blocks before which the graph is installed again with a loose node added (insert graphs only). */
  readonly installs: readonly number[]
  /** A node bypassed when off whose `whenInactive` the second install takes away (it is off there instead), or null. */
  readonly flip: string | null
}

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
let wireCount = 0
const wire = (from: string, to: string, route?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const at = to.indexOf('.')
  return { id: `w${wireCount++}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, ...(route === undefined ? {} : { role: 'route' as const, depth: route }) }
}

/**
 * A random graph: `count` nodes after its sources, each wired from earlier ones, some read by nothing; in an instrument the voice's nodes
 * read the note and a shared delay (with a gain after it) reads some of them. Its schedule switches nodes and moves controls.
 */
const generate = (seed: number, instrument: boolean, blocks: number): Gen => {
  const random = rngOf(seed)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T
  const nodes: PatchNode[] = []
  const connections: PatchConnection[] = []
  const audio: string[] = []
  const values: string[] = []
  const gates: string[] = []
  const switchable: string[] = []
  const controls: string[] = []
  const stops: string[] = []
  const bypassed: string[] = []
  const toggles: string[] = []
  if (instrument) {
    nodes.push(node('note', 'note'))
    values.push('note.velocity', 'note.lane', 'note.random')
  } else {
    nodes.push(node('in', 'trackIn'))
    audio.push('in.out')
  }
  const count = 6 + Math.floor(random() * 8)
  for (let k = 0; k < count; k++) {
    const id = `n${k}`
    const kind = random()
    if (kind < 0.18) {
      nodes.push(node(id, 'oscillator', { waveform: 0, pitch: 45 + Math.floor(random() * 24) }))
      if (instrument && random() < 0.7) connections.push(wire('note.pitch', `${id}.param:pitch`))
      audio.push(`${id}.out`)
      switchable.push(id)
    } else if (kind < 0.3) {
      nodes.push(node(id, 'lfo', { rate: 1 + Math.floor(random() * 6) }))
      values.push(`${id}.out`, `${id}.uni`)
      switchable.push(id)
    } else if (kind < 0.4) {
      nodes.push(node(id, 'control', { value: random() < 0.5 ? 0 : 1 }))
      values.push(`${id}.out`)
      controls.push(id)
    } else if (kind < 0.5) {
      nodes.push(node(id, 'compare'))
      connections.push(wire(pick(values.length > 0 ? values : audio), `${id}.a`))
      gates.push(`${id}.out`)
    } else if (kind < 0.58) {
      nodes.push(node(id, 'add'))
      connections.push(wire(pick(values.length > 0 ? values : audio), `${id}.a`))
      values.push(`${id}.out`)
    } else if (kind < 0.64) {
      nodes.push(node(id, 'display'))
      connections.push(wire(pick(values.length > 0 ? values : audio), `${id}.in`))
    } else if (kind < 0.74 && audio.length > 0) {
      // A part that keeps its input in its state, after a source: what the input fades into and out of dormancy, the tails and their cap
      // (a delay at feedback 0.9 or more), and bypass (its pair passing while it is off).
      const which = random()
      const type = which < 0.3 ? 'filter' : which < 0.6 ? 'delay' : which < 0.8 ? 'reverb' : 'compressor'
      const params: Record<string, number> =
        type === 'filter' ? { cutoff: 200 + Math.floor(random() * 2000), resonance: random() < 0.5 ? 1 : 12 }
        : type === 'delay' ? { time: pick([0.003, 0.01, 0.05]), feedback: pick([0, 0.5, 0.9, 0.95]), mix: 0.5 }
        : type === 'compressor' ? { threshold: -40, ratio: 10 }
        : {}
      // Bypassed when off, now and then stored off too: it passes its input from its first frame (what follows it is fed through it).
      const bypass = random() < 0.3
      if (bypass && random() < 0.5) params[ACTIVE_PARAM] = 0
      nodes.push({ ...node(id, type, params), ...(bypass ? { whenInactive: 'bypass' as const } : {}) })
      if (bypass) bypassed.push(id)
      const oscillators = audio.filter((source) => nodes.find((each) => each.id === source.split('.')[0])?.type === 'oscillator')
      const fed = type === 'compressor' && oscillators.length > 0 ? pick(oscillators) : pick(audio)
      connections.push(wire(fed, `${id}.in`))
      if (type === 'compressor') {
        if (random() < 0.3) connections.push(wire(pick(audio), `${id}.sidechain`))
        // Its gain reduction, a value on a node with an audio output: half the time straight into a gain's gain on a source, by a binding
        // or a route (read, it keeps the compressor awake: ADR-0008 rule 8), that gain heard; else among the values, or unread.
        if (random() < 0.5) {
          // Its source stops at some block: what `gr` gives then is read on.
          if (fed !== 'in.out') stops.push(fed.split('.')[0] as string)
          nodes.push(node(`${id}r`, 'gain'))
          connections.push(wire(pick(audio), `${id}r.in`), wire(`${id}.gr`, `${id}r.param:gain`, random() < 0.5 ? 0.05 : undefined), wire(`${id}r.out`, 'out.in'))
        } else if (random() < 0.5) values.push(`${id}.gr`)
      }
      audio.push(`${id}.out`)
      // Stored off and bypassed: what follows takes it as its source more often; half the time a delay right after it, read by a gain
      // switched off and on again (the delay is fed only through the bypass: it fades its input out into dormancy and back in).
      if (bypass && params[ACTIVE_PARAM] === 0) {
        audio.push(`${id}.out`, `${id}.out`)
        if (random() < 0.5) {
          nodes.push(node(`${id}d`, 'delay', { time: pick([0.003, 0.01]), feedback: 0.5, mix: 1 }), node(`${id}g`, 'gain'))
          connections.push(wire(`${id}.out`, `${id}d.in`), wire(`${id}d.out`, `${id}g.in`), wire(`${id}g.out`, 'out.in'))
          toggles.push(`${id}g`)
        }
      }
      switchable.push(id)
    } else if (kind < 0.8 && audio.length > 0) {
      // An analysis node: its outputs carry values, read by a binding or a route (a level meter in dB, a pitch in Hz through Hz to MIDI
      // into an oscillator's pitch); it does not go forward dormant (ADR-0008 rule 8).
      const which = random()
      const type = which < 0.34 ? 'follower' : which < 0.67 ? 'level' : 'pitch'
      nodes.push(node(id, type, type === 'follower' ? { release: 20 } : type === 'level' ? { time: 10 } : {}))
      connections.push(wire(pick(audio), `${id}.in`))
      if (type === 'pitch') {
        nodes.push(node(`${id}m`, 'hzToMidi'), node(`${id}o`, 'oscillator', { waveform: 0 }))
        connections.push(wire(`${id}.out`, `${id}m.hz`), wire(`${id}m.out`, `${id}o.param:pitch`))
        audio.push(`${id}o.out`)
        values.push(`${id}.confidence`)
      } else values.push(`${id}.out`)
      switchable.push(id)
    } else {
      const type = kind < 0.9 ? 'gain' : 'pan'
      nodes.push(node(id, type, type === 'gain' ? { gain: 0.3 + 0.5 * random() } : { pan: random() - 0.5 }))
      const sources = 1 + (random() < 0.3 ? 1 : 0)
      for (let s = 0; s < sources && audio.length > 0; s++) connections.push(wire(pick(audio), `${id}.in`))
      // A binding or a route into its parameter, or its cv, from a value.
      if (values.length > 0 && random() < 0.4) connections.push(type === 'gain' && random() < 0.5 ? wire(pick(values), `${id}.cv`) : wire(pick(values), `${id}.param:${type === 'gain' ? 'gain' : 'pan'}`, random() < 0.5 ? 0.1 : undefined))
      if (type === 'gain' || random() < 0.5) audio.push(`${id}.out`)
      // Its output bound into another node's parameter too, now and then: a binding of a node with a switch, which holds while it does not run.
      if (random() < 0.25) values.push(`${id}.out`)
      switchable.push(id)
    }
    // A switch bound to a compare node or a control.
    const last = nodes[nodes.length - 1] as PatchNode
    const switches = [...gates, ...controls.map((control) => `${control}.out`)]
    if (switchable.includes(last.id) && switches.length > 0 && random() < 0.3) connections.push(wire(pick(switches), `${last.id}.param:active`))
  }
  // Something to hear, at least.
  if (audio.length === 0) {
    nodes.push(node('tone', 'oscillator', { waveform: 0 }))
    audio.push('tone.out')
    switchable.push('tone')
  }
  // The ends: some audio to the output (in an instrument, some through a shared delay and a gain after it).
  const sink = instrument ? 'output' : 'trackOut'
  nodes.push(node('out', sink))
  const heard = audio.filter(() => random() < 0.5)
  for (const source of heard.length > 0 ? heard : [pick(audio)]) connections.push(wire(source, 'out.in'))
  if (instrument) {
    // The shared path's own output: one sink read from both stages would be a cycle of the stages.
    nodes.push(node('d', 'delay', { time: 0.01, feedback: 0, mix: 0.5 }), node('after', 'gain', { gain: 0.5 }), node('outShared', 'output'))
    connections.push(wire(pick(audio), 'd.in'), wire('d.out', 'after.in'), wire('after.out', 'outShared.in'))
    switchable.push('after')
  }
  const sets: Array<{ block: number; node: string; param: string; value: number }> = []
  for (let block = 2; block < blocks; block++) {
    if (random() < 0.15) sets.push({ block, node: pick(switchable), param: ACTIVE_PARAM, value: random() < 0.5 ? 0 : 1 })
    if (controls.length > 0 && random() < 0.08) sets.push({ block, node: pick(controls), param: 'value', value: random() < 0.5 ? 0 : 1 })
  }
  for (const source of stops) sets.push({ block: 8 + Math.floor(random() * (blocks / 2 - 8)), node: source, param: ACTIVE_PARAM, value: 0 })
  for (const gain of toggles) {
    const off = 6 + Math.floor(random() * (blocks / 3))
    sets.push({ block: off, node: gain, param: ACTIVE_PARAM, value: 0 }, { block: off + 6 + Math.floor(random() * 6), node: gain, param: ACTIVE_PARAM, value: 1 })
  }
  sets.sort((a, b) => a.block - b.block)
  const installs = instrument ? [] : [Math.floor(blocks / 3), Math.floor((2 * blocks) / 3)]
  return { patch: { nodes, connections }, sets, installs, flip: bypassed.length > 0 ? pick(bypassed) : null }
}

/** Per node of a plan stage, the nodes of that stage it reads by a binding (a table's). */
const bindsOfStage = (stage: PlanStage): number[][] => {
  const producer = new Map<number, number>()
  stage.nodes.forEach((each, n) => {
    for (const buffer of each.outputs) producer.set(buffer, n)
  })
  // A binding of a wider source reads the node's own downmix of it (a sum's target): its sources.
  return stage.nodes.map((each) => {
    const found = new Set<number>()
    for (const table of each.tables) {
      for (const buffer of table.bindings) {
        const sum = each.sums.find((candidate) => candidate.target === buffer)
        for (const source of sum === undefined ? [buffer] : sum.sources) {
          const at = producer.get(source)
          if (at !== undefined) found.add(at)
        }
      }
    }
    return [...found]
  })
}

/** Per node of a plan stage, the nodes of that stage it reads at an input, a sum, a binding or a route. */
const readsOfStage = (stage: PlanStage): number[][] => {
  const producer = new Map<number, number>()
  stage.nodes.forEach((each, n) => {
    for (const buffer of each.outputs) producer.set(buffer, n)
  })
  return stage.nodes.map((each) => {
    const found = new Set<number>()
    const add = (buffer: number): void => {
      const at = producer.get(buffer)
      if (at !== undefined) found.add(at)
    }
    for (const buffer of each.inputs) if (buffer >= 0) add(buffer)
    for (const sum of each.sums) for (const source of sum.sources) add(source)
    for (const table of each.tables) {
      for (const buffer of table.bindings) add(buffer)
      for (const route of table.routes) add(route.source)
    }
    return [...found]
  })
}

/** What a render of a generated graph found: its output, the first block a part with state woke from dormancy, and (b) and (c)'s failures. */
interface Walked {
  readonly out: Float32Array
  readonly wokeAt: number
  /** The first block in which silence stopped a part: from there what it cuts (a tail, a quiet entry: under −80 dB) is cut. */
  readonly tailAt: number
  readonly problems: string[]
  readonly dormant: number
}

/** A stage copy watched over a render: each instance's `process` counted, and what was dormant before each block. */
class Watch {
  private readonly counts: Array<() => number>
  private before: number[] = []
  private dormantBefore: Uint8Array
  private silencedBefore: Uint8Array
  private wasDormant: Uint8Array
  private heldBy: Uint8Array
  readonly reads: number[][]
  readonly binds: number[][]

  constructor(
    readonly stage: RunningStage,
    readonly plan: PlanStage,
    readonly name: string,
  ) {
    this.counts = stage.nodes.map((each) => {
      const spies = (each.runs as DspNode[]).map((run) => vi.spyOn(run, 'process'))
      return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
    })
    this.reads = readsOfStage(plan)
    this.dormantBefore = new Uint8Array(stage.nodes.length)
    this.silencedBefore = new Uint8Array(stage.nodes.length)
    this.wasDormant = new Uint8Array(stage.nodes.length)
    this.heldBy = new Uint8Array(stage.nodes.length)
    this.binds = bindsOfStage(plan)
  }

  /** Dormant, or not heard by its plan: it has a dormancy reason not to take its turn (`suspend.ts`), and must not run. */
  private dormantNow(n: number): boolean {
    return this.stage.reasons.length > 0 && hasReason(this.stage, n, REASON_DORMANT | REASON_UNHEARD)
  }

  /** Silence keeps it from its turn (ADR-0008 rules 8 and 9): stopped, and woken, inside a block, as the stage's order reaches it. */
  private silencedNow(n: number): boolean {
    return this.stage.reasons.length > 0 && hasReason(this.stage, n, REASON_ASLEEP)
  }

  /**
   * Away from its plain run: dormant, or stopped by silence (what it holds no longer follows what reaches it). A node the plan does not
   * hear is skipped without the walks too, so it is never away from that render.
   */
  private awayNow(n: number): boolean {
    return this.stage.reasons.length > 0 && hasReason(this.stage, n, REASON_DORMANT | REASON_ASLEEP)
  }

  /**
   * Node `n` has a parameter a wire moves (a binding, a route): a table's value is state too. Woken, the table starts from its sources'
   * frame 0 of that block, as in a first block (`suspend.ts`'s `freshen`), where the render without walks is wherever its ramp, its
   * smoothing or a binding's hold (rule 5 keeps one only for a reader that runs) had brought it.
   */
  private wired(n: number): boolean {
    return (this.plan.nodes[n] as PlanStage['nodes'][number]).tables.length > 0
  }

  /** What a watch of the stage an install replaces hands the new stage's: which parts were dormant, and which nodes' readers held. */
  carry(from: Watch): void {
    this.stage.nodes.forEach((each, n) => {
      const at = from.stage.nodes.findIndex((other) => other.id === each.id)
      if (at < 0) return
      this.wasDormant[n] = from.wasDormant[at] as number
      this.heldBy[n] = from.heldBy[at] as number
    })
  }

  start(): void {
    this.before = this.counts.map((count) => count())
    for (let n = 0; n < this.stage.nodes.length; n++) {
      this.dormantBefore[n] = this.dormantNow(n) ? 1 : 0
      this.silencedBefore[n] = this.silencedNow(n) ? 1 : 0
    }
  }

  /** After a block: (c) no dormant node ran; (b) a reader that ran read no dormant node's frames but silence; and whether a part with state woke. */
  check(block: number, problems: string[]): { readonly woke: boolean; readonly inside: boolean; readonly dormant: number; readonly tailed: boolean; readonly silenced: boolean; readonly away: boolean } {
    const ran = this.counts.map((count, n) => count() > (this.before[n] as number))
    // A dormant node a reader that ran read by a binding in this block: that binding held.
    this.stage.nodes.forEach((_, r) => {
      if (!ran[r]) return
      for (const p of this.binds[r] as number[]) if (this.dormantBefore[p] === 1) this.heldBy[p] = 1
    })
    let woke = false
    // It woke at its turn in this very block (silence's wake: what such a node reads ran on meanwhile): the renders part from the
    // block's first frame, not from the next block's.
    let inside = false
    let tailed = false
    let silenced = false
    let away = false
    let dormant = 0
    this.stage.nodes.forEach((each, n) => {
      // Kept from its turn through the block: before it and after it. (One kept before it that ran was woken at its turn in it, by
      // sound; what it reads ran on meanwhile, ADR-0008 rule 7. One the plan does not hear never runs.)
      const kept = this.dormantBefore[n] === 1 || this.silencedBefore[n] === 1
      if (kept && (this.dormantNow(n) || this.silencedNow(n))) {
        dormant++
        if (ran[n]) problems.push(`${this.name} block ${block}: ${each.id} kept from its turn through the block and run`)
      }
      if (kept && !ran[n] && !(this.dormantNow(n) || this.silencedNow(n)) && this.silencedBefore[n] === 1 && this.dormantBefore[n] === 0 && each.switch !== null && each.switch.state[0] === 0) problems.push(`${this.name} block ${block}: ${each.id} woken by sound and not run`)
      // Silence stops a node before its turn: stopped in this block, it did not run in it.
      if (this.silencedBefore[n] === 0 && this.silencedNow(n) && ran[n]) problems.push(`${this.name} block ${block}: ${each.id} stopped by silence and run`)
      if (this.silencedBefore[n] === 1 || this.silencedNow(n)) silenced = true
      // A part with state back from dormancy, or turned round in its fade out: what it froze or faded is heard from here. And a node a
      // reader that ran read by a binding while it slept (rule 5: the binding held, and goes back to it over a fade where the walk-less
      // render follows it at once). Which nodes were away is read from the engine's bytes (`RunningStage.reasons`, the walk's own result);
      // what checks those bytes is (c), from the instances' `process` calls, and the bit-for-bit comparison up to the cut.
      const now = this.awayNow(n)
      const type = (this.plan.nodes[n] as PlanStage['nodes'][number]).type
      if (this.wasDormant[n] === 1 && !now && (!STATELESS.has(type) || this.heldBy[n] === 1 || this.wired(n))) {
        woke = true
        if (ran[n]) inside = true
      }
      if (this.wasDormant[n] === 0 && now && !STATELESS.has(type)) away = true
      // A part silence has stopped (what its tail still held, or what its quiet entry still carried, is cut from this block, under
      // −80 dB: ADR-0008 rules 8 and 9).
      if (this.silencedNow(n)) tailed = true
      if (!now) this.heldBy[n] = 0
      this.wasDormant[n] = now ? 1 : 0
    })
    this.stage.nodes.forEach((each, r) => {
      if (!ran[r]) return
      for (const p of this.reads[r] as number[]) {
        if (!((this.dormantBefore[p] === 1 || this.silencedBefore[p] === 1) && (this.dormantNow(p) || this.silencedNow(p)))) continue
        const producer = this.stage.nodes[p] as RunningStage['nodes'][number]
        const silent = producer.ios.every((io) => io.outputs.every((views) => views.every((view) => view.every((value) => value === 0))))
        if (!silent) problems.push(`${this.name} block ${block}: ${each.id} read dormant ${producer.id}'s frames`)
      }
    })
    return { woke, inside, dormant, tailed, silenced, away }
  }
}

/** One render of a generated insert graph, block by block of `frames`, with its sets and installs. */
const renderGraph = (gen: Gen, frames: number, blocks: number, mode: DormancyMode): Walked => {
  setDormancyDefault(mode)
  const compile = (patch: Patch) => compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
  let fx = new FxGraph(compile(gen.patch), RATE, SAMPLES, 120, createNonFiniteCount())
  let watch = new Watch(fx.running().stage, fx.plan.stage, 'fx')
  const out = new Float32Array(blocks * frames)
  const problems: string[] = []
  let wokeAt = blocks
  let tailAt = blocks
  let dormant = 0
  let installed = 0
  for (let block = 0; block < blocks; block++) {
    if (gen.installs.includes(block)) {
      // An install by identity at the block's edge, as the engine makes one: the running graph's changed inputs faded down over a block.
      // The second install takes a bypassed node's `whenInactive` away too: off, it passes nothing from there.
      const nodes = installed === 1 && gen.flip !== null ? gen.patch.nodes.map((each) => (each.id === gen.flip ? (({ whenInactive: _, ...rest }) => rest)(each) : each)) : gen.patch.nodes
      const loose = { ...gen.patch, nodes: [...nodes, node(`loose${installed++}`, 'lfo')] }
      const plan = compile(loose)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      fx = next
      // An install wakes nothing (I4b "Installs and switches"): what was dormant before it is still told from what wakes after it.
      const before = watch
      watch = new Watch(fx.running().stage, fx.plan.stage, 'fx')
      watch.carry(before)
    }
    for (const set of gen.sets) if (set.block === block) fx.setParam(set.node, set.param, set.value)
    const input = new Float32Array(frames)
    for (let i = 0; i < frames; i++) input[i] = 0.1 * Math.sin((2 * Math.PI * 110 * (block * frames + i)) / RATE)
    watch.start()
    out.set((fx.process([input], frames)[0] as Float32Array).subarray(0, frames), block * frames)
    const seen = watch.check(block, problems)
    dormant += seen.dormant
    if (seen.woke && wokeAt === blocks) wokeAt = seen.inside ? block : block + 1
    if (seen.tailed && tailAt === blocks) tailAt = block
  }
  return { out, wokeAt, tailAt, problems, dormant }
}

/** One render of a generated instrument: two notes on two voices of two unison lanes, a release, its sets at their blocks. */
const renderInstrument = (gen: Gen, frames: number, blocks: number, mode: DormancyMode): Walked => {
  setDormancyDefault(mode)
  const plan = compileInstrumentPlan(gen.patch, { sampleRate: RATE, voiceWidth: 2 })
  const instrument = new Instrument(plan, RATE, { count: 3, unison: { lanes: 2, detune: 12, spread: 0.5, blend: 1 } }, SAMPLES, 120, undefined, createNonFiniteCount())
  const running = instrument.running()
  const watches = [new Watch(running.shared, plan.shared, 'shared'), ...running.copies.flatMap((stages, slot) => stages.map((stage, lane) => new Watch(stage, plan.voice, `voice ${slot}/${lane}`)))]
  const out = new Float32Array(blocks * frames)
  const problems: string[] = []
  let wokeAt = blocks
  let tailAt = blocks
  let dormant = 0
  for (let block = 0; block < blocks; block++) {
    if (block === 1) instrument.noteOn(45, 0.8)
    if (block === Math.floor(blocks / 4)) instrument.noteOn(52, 0.3)
    if (block === Math.floor(blocks / 2)) instrument.noteOff(45)
    for (const set of gen.sets) if (set.block === block) instrument.setParam(set.node, set.param, set.value)
    for (const watch of watches) watch.start()
    out.set((instrument.render(frames)[0] as Float32Array).subarray(0, frames), block * frames)
    for (const watch of watches) {
      const seen = watch.check(block, problems)
      dormant += seen.dormant
      if (seen.woke && wokeAt === blocks) wokeAt = seen.inside ? block : block + 1
      if (seen.tailed && tailAt === blocks) tailAt = block
      }
  }
  return { out, wokeAt, tailAt, problems, dormant }
}

/**
 * (a): the two renders the same, bit for bit, up to the first block a part with state woke in the walked one. From there they part (a
 * part that keeps its input in its state wakes empty, an oscillator's phase stood still), and what the walked render must be there is the
 * twin's to say (`dormancy-twin.test.ts`), not this comparison's.
 */
const compare = (plain: Walked, walked: Walked, frames: number): string | null => {
  const end = walked.wokeAt * frames
  const exact = Math.min(walked.tailAt, walked.wokeAt) * frames
  for (let i = 0; i < exact; i++) if (!Object.is(plain.out[i], walked.out[i])) return `frame ${i} (block ${Math.floor(i / frames)}): ${plain.out[i]} against ${walked.out[i]}`
  // A tail cut where a part with state went forward dormant: what it still held is under −80 dB (`TAIL_LEVEL`) of a full-scale input.
  for (let i = exact; i < end; i++) {
    if (!(Math.abs((plain.out[i] as number) - (walked.out[i] as number)) < 1e-4)) return `frame ${i} (block ${Math.floor(i / frames)}, after a tail cut): ${plain.out[i]} against ${walked.out[i]}`
  }
  return null
}

describe('generated graphs, walked and not', () => {
  const BLOCKS = 48
  for (const [label, instrument] of [['insert graphs', false], ['instruments (voices, two lanes, a shared stage)', true]] as const) {
    for (const frames of [128, 37, 1]) {
      // More graphs for a soak (`DIFF_SEEDS`): the same generator, further seeds.
      const seeds = Number(process.env.DIFF_SEEDS ?? (frames === 1 ? 16 : 150))
      it(`${label}, blocks of ${frames}: ${seeds} graphs the same up to a stateful wake, no stale read, no dormant node run`, () => {
        const failures: string[] = []
        let dormant = 0
        let compared = 0
        let exact = 0
        let total = 0
        for (let seed = 0; seed < seeds; seed++) {
          const blocks = frames === 1 ? 600 : BLOCKS
          const gen = generate(seed * 7919 + frames, instrument, blocks)
          const render = instrument ? renderInstrument : renderGraph
          const plain = render(gen, frames, blocks, 'static')
          const walked = render(gen, frames, blocks, 'walk')
          dormant += walked.dormant
          compared += walked.wokeAt
          exact += Math.min(walked.tailAt, walked.wokeAt)
          total += blocks
          const difference = compare(plain, walked, frames)
          if (difference !== null && process.env.DIFF_DUMP === '1') process.stdout.write(`seed ${seed}: ${JSON.stringify(gen)}\n`)
          if (difference !== null) failures.push(`seed ${seed}: ${difference}`)
          for (const problem of walked.problems.slice(0, 3)) failures.push(`seed ${seed}: ${problem}`)
        }
        if (process.env.DIFF_REPORT === '1') process.stdout.write(`${label}, blocks of ${frames}: blocks compared bit for bit ${exact} of ${total}, up to a wake ${compared}\n`)
        expect(failures).toEqual([])
        // Not vacuous: the walks made nodes dormant, and the renders were compared over many blocks.
        expect(dormant).toBeGreaterThan(seeds)
        expect(compared).toBeGreaterThan(seeds * 4)
      }, process.env.DIFF_SEEDS === undefined ? 60_000 : 3_600_000)
    }
  }
})
