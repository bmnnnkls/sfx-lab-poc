import { afterEach, describe, expect, it } from 'vitest'
import { type ModuleDefinition, type Patch, type PatchConnection, type PatchNode, flattenScopes } from '../patch'
import { type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import {
  FEED_OUTSIDE,
  FEED_PAIRED,
  NODE_FORWARD,
  NODE_SIDE,
  NODE_UNHEARD,
  OUTSIDE_GLOBAL,
  OUTSIDE_SHARED,
  type PlanDormancy,
  READ_ACROSS,
  READ_KIND,
  READ_LATENT,
  READ_PAIR,
  READ_RUN,
  READ_SWITCH,
  READ_USE_PAIR,
  READ_USE_SWITCH,
  setDormancyDefault,
} from './plan-dormancy'

/*
 * The plan's reader and feeder lists (I4b step 6, "Dormancy"): compiled with the plan, per stage, in typed arrays; what the walk reads.
 */

const RATE = 48000

afterEach(() => setDormancyDefault('walk'))

const node = (id: string, type: string, params: Record<string, number> = {}, extra: Partial<PatchNode> = {}): PatchNode => ({ id, type, x: 0, y: 0, params, ...extra })
let wires = 0
const wire = (from: string, to: string, route?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const at = to.indexOf('.')
  return { id: `w${wires++}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, ...(route === undefined ? {} : { role: 'route' as const, depth: route }) }
}

const indexOf = (stage: PlanStage, id: string): number => stage.nodes.findIndex((each) => each.id === id)

/** Node `id`'s readers in `stage` as `[reader id, kind, flags]`: a node by its id, a use as `use:<id>`; across, the shared stage's (`shared`). */
const readersOf = (stage: PlanStage, id: string, shared?: PlanStage): Array<readonly [string, number, number]> => {
  const plan = stage.dormancy as PlanDormancy
  const n = indexOf(stage, id)
  const found: Array<readonly [string, number, number]> = []
  for (let e = plan.readStart[n] as number; e < (plan.readStart[n + 1] as number); e++) {
    const how = plan.how[e] as number
    const owner = (how & READ_ACROSS) !== 0 ? (shared as PlanStage) : stage
    const reader = plan.reader[e] as number
    const name = reader < owner.nodes.length ? (owner.nodes[reader] as PlanStage['nodes'][number]).id : `use:${(owner.scopes as NonNullable<PlanStage['scopes']>)[reader - owner.nodes.length]?.id}`
    found.push([name, how & READ_KIND, how & ~READ_KIND])
  }
  return found.sort((a, b) => (a[0] < b[0] ? -1 : 1))
}

/** Node `id`'s feeders: `[feeder id or 'outside' or 'global:<id>', its input port, flags, the uses crossed]`. */
const feedersOf = (stage: PlanStage, id: string, global?: PlanStage): Array<readonly [string, number, number, string]> => {
  const plan = stage.dormancy as PlanDormancy
  const n = indexOf(stage, id)
  const found: Array<readonly [string, number, number, string]> = []
  for (let e = plan.feedStart[n] as number; e < (plan.feedStart[n + 1] as number); e++) {
    const feeder = plan.feeder[e] as number
    const name = feeder === FEED_OUTSIDE ? 'outside' : feeder < 0 ? `global:${(global as PlanStage).nodes[-1 - feeder]?.id}` : (stage.nodes[feeder] as PlanStage['nodes'][number]).id
    const crossed: string[] = []
    for (let c = plan.crossStart[e] as number; c < (plan.crossStart[e + 1] as number); c++) crossed.push(`${(stage.scopes as NonNullable<PlanStage['scopes']>)[plan.cross[c] as number]?.id}${plan.crossPaired[c] === 1 ? '+' : ''}`)
    found.push([name, plan.feedPort[e] as number, plan.feedHow[e] as number, crossed.join(',')])
  }
  return found
}

const flagsOf = (stage: PlanStage, id: string): number => (stage.dormancy as PlanDormancy).flags[indexOf(stage, id)] as number

describe('the flags', () => {
  it('a node not heard, a `sideEffects` node, and a node that may go forward dormant (a switch, an audio input wired, no output read that carries a value, not a generator)', () => {
    const patch: Patch = {
      nodes: [node('in', 'trackIn'), node('osc', 'oscillator'), node('g', 'gain'), node('lv', 'level'), node('show', 'display'), node('loose', 'lfo'), node('m', 'add'), node('c1', 'compressor'), node('c2', 'compressor'), node('cg', 'gain'), node('out', 'trackOut')],
      connections: [
        wire('in.out', 'g.in'), wire('g.out', 'out.in'), wire('osc.out', 'lv.in'), wire('lv.out', 'show.in'), wire('loose.out', 'm.a'),
        wire('in.out', 'c1.in'), wire('c1.out', 'out.in'), wire('c1.gr', 'cg.param:gain'), wire('in.out', 'c2.in'), wire('c2.out', 'out.in'), wire('in.out', 'cg.in'), wire('cg.out', 'out.in'),
      ],
    }
    const stage = compileGraphPlan(patch, { sampleRate: RATE }).stage
    expect(flagsOf(stage, 'g')).toBe(NODE_FORWARD)
    // A level meter's output, read, carries a value, not audio: what it gives at rest is its floor, not 0 (ADR-0008 rule 8).
    expect(flagsOf(stage, 'lv')).toBe(0)
    // A compressor whose gain reduction is read stays awake; one whose `gr` nothing reads may go forward dormant.
    expect(flagsOf(stage, 'c1')).toBe(0)
    expect(flagsOf(stage, 'c2')).toBe(NODE_FORWARD)
    expect(flagsOf(stage, 'osc')).toBe(0)
    expect(flagsOf(stage, 'show')).toBe(NODE_SIDE)
    expect(flagsOf(stage, 'out')).toBe(NODE_SIDE)
    expect(flagsOf(stage, 'loose')).toBe(NODE_UNHEARD)
    expect(flagsOf(stage, 'm')).toBe(NODE_UNHEARD)
    // A math node fed by values only never goes forward dormant (decision 17).
    expect(flagsOf(stage, 'in')).toBe(0)
  })

  it('a voice node whose value output only the shared stage reads, across a boundary, does not go forward dormant', () => {
    // A level meter in the voice, its dB read by a binding of a shared gain (after a shared delay); one in the voice read by nothing.
    const patch: Patch = {
      nodes: [node('note', 'note'), node('c', 'compare'), node('osc', 'oscillator'), node('lv', 'level'), node('lone', 'level'), node('d', 'delay'), node('g', 'gain'), node('o', 'output'), node('os', 'output')],
      connections: [
        wire('note.velocity', 'c.a'), wire('c.out', 'osc.param:active'), wire('note.pitch', 'osc.param:pitch'), wire('osc.out', 'o.in'), wire('osc.out', 'lv.in'),
        wire('osc.out', 'lone.in'), wire('osc.out', 'd.in'), wire('d.out', 'g.in'), wire('lv.out', 'g.param:gain'), wire('g.out', 'os.in'),
      ],
    }
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    expect(indexOf(plan.voice, 'lv')).toBeGreaterThanOrEqual(0)
    expect(indexOf(plan.shared, 'g')).toBeGreaterThanOrEqual(0)
    expect(flagsOf(plan.voice, 'lv')).toBe(0)
    // Read by nothing it is not heard, so whether it could go forward dormant decides nothing.
    expect(flagsOf(plan.voice, 'lone') & NODE_UNHEARD).toBe(NODE_UNHEARD)
  })

  it('no dormancy where nothing is ever dormant: no unheard node, and no switch or use (or, `off`, nothing; `static`, only the unheard)', () => {
    const plain: Patch = { nodes: [node('in', 'trackIn'), node('k', 'control'), node('m', 'add'), node('out', 'trackOut')], connections: [wire('in.out', 'out.in'), wire('k.out', 'm.a'), wire('m.out', 'out.in')] }
    expect(compileGraphPlan(plain, { sampleRate: RATE }).stage.dormancy).toBeUndefined()
    const loose: Patch = { ...plain, nodes: [...plain.nodes, node('l', 'lfo')] }
    expect(compileGraphPlan(loose, { sampleRate: RATE, dormancy: 'off' }).stage.dormancy).toBeUndefined()
    const stat = compileGraphPlan(loose, { sampleRate: RATE, dormancy: 'static' }).stage.dormancy as PlanDormancy
    expect(stat.walks).toBe(false)
    expect(stat.reader.length).toBe(0)
    setDormancyDefault('static')
    expect((compileGraphPlan(loose, { sampleRate: RATE }).stage.dormancy as PlanDormancy).walks).toBe(false)
  })
})

describe('the readers', () => {
  it('at an input, through a sum, at a binding and a route; at a pair\'s input apart; the engine for a switch', () => {
    const patch: Patch = {
      nodes: [node('in', 'trackIn'), node('a', 'gain'), node('b', 'gain'), node('l', 'lfo'), node('k', 'control'), node('c', 'compare'), node('f', 'filter', {}, { whenInactive: 'bypass' }), node('mix', 'gain'), node('out', 'trackOut')],
      connections: [
        wire('in.out', 'a.in'),
        wire('in.out', 'b.in'),
        wire('a.out', 'f.in'),
        wire('a.out', 'mix.in'),
        wire('b.out', 'mix.in'),
        wire('l.out', 'mix.param:gain', 0.2),
        wire('k.out', 'mix.cv'),
        wire('k.out', 'c.a'),
        wire('c.out', 'f.param:active'),
        wire('f.out', 'out.in'),
        wire('mix.out', 'out.in'),
      ],
    }
    const stage = compileGraphPlan(patch, { sampleRate: RATE }).stage
    // A gain declares a pair (`in` to `out`): what it reads there it reads while it passes its pair too.
    expect(readersOf(stage, 'a')).toEqual([['f', READ_PAIR, 0], ['mix', READ_PAIR, 0]])
    expect(readersOf(stage, 'b')).toEqual([['mix', READ_PAIR, 0]])
    expect(readersOf(stage, 'l')).toEqual([['mix', READ_RUN, 0]])
    expect(readersOf(stage, 'k')).toEqual([['c', READ_RUN, 0], ['mix', READ_RUN, 0]])
    expect(readersOf(stage, 'c')).toEqual([['f', READ_SWITCH, 0]])
  })

  it('across the voice→shared boundaries: a voice node\'s readers in the shared stage, by a sum and by a socket', () => {
    const patch: Patch = {
      nodes: [node('note', 'note'), node('osc', 'oscillator'), node('env', 'envelope'), node('d', 'delay'), node('g', 'gain'), node('out', 'output')],
      connections: [wire('note.pitch', 'osc.param:pitch'), wire('note.gate', 'env.gate'), wire('osc.out', 'd.in'), wire('d.out', 'g.in'), wire('env.out', 'g.param:gain'), wire('g.out', 'out.in')],
    }
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    expect(readersOf(plan.voice, 'osc', plan.shared)).toEqual([['d', READ_PAIR, READ_ACROSS]])
    expect(readersOf(plan.voice, 'env', plan.shared)).toEqual([['g', READ_RUN, READ_ACROSS]])
    // The global stage only skips what no sink reads: no lists (decision 5).
    expect(plan.global.dormancy).toBeUndefined()
  })

  it('a use\'s socket wires and its pair\'s outer sources, its line\'s fed whatever it does', () => {
    const layer: ModuleDefinition = {
      id: 'pd-layer',
      name: 'Layer',
      patch: { nodes: [node('g', 'gain')], connections: [] },
      inputs: [{ id: 'in', label: 'In', inner: { node: 'g', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
      knobs: [],
    }
    const patch: Patch = {
      nodes: [node('in', 'trackIn'), node('k', 'control'), node('src', 'gain'), node('u', 'module', {}, { moduleId: layer.id, whenInactive: 'bypass' }), node('out', 'trackOut')],
      connections: [wire('in.out', 'src.in'), wire('src.out', 'u.in'), wire('u.out', 'out.in'), wire('k.out', 'u.param:active')],
    }
    const scoped = flattenScopes(patch, [layer])
    const stage = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }).stage
    expect(readersOf(stage, 'k')).toEqual([['use:u', READ_USE_SWITCH, 0]])
    expect(readersOf(stage, 'src')).toEqual([['u/g', READ_PAIR, 0], ['use:u', READ_USE_PAIR, 0]])
    expect(READ_LATENT).toBeGreaterThan(READ_KIND)
  })
})

describe('what a stage reads of another (`outside`)', () => {
  it('a voice stage a shared node reads; a voice node a global node feeds at an audio input; neither: nothing in the other stages can change what runs in it', () => {
    const voice = (extra: PatchNode[], more: PatchConnection[]): Patch => ({
      nodes: [node('note', 'note'), node('osc', 'oscillator'), node('g', 'gain'), node('out', 'output'), ...extra],
      connections: [wire('note.pitch', 'osc.param:pitch'), wire('osc.out', 'g.in'), ...more],
    })
    // Alone: the voice's own switches may move (it walks), and nothing outside it matters.
    const alone = compileInstrumentPlan(voice([], [wire('g.out', 'out.in')]), { sampleRate: RATE })
    expect((alone.voice.dormancy as PlanDormancy).walks).toBe(true)
    expect((alone.voice.dormancy as PlanDormancy).outside).toBe(0)
    // A global Random on a parameter: a value, not a feed.
    const routed = compileInstrumentPlan(voice([node('r', 'random')], [wire('g.out', 'out.in'), wire('r.out', 'g.param:gain', 0.1)]), { sampleRate: RATE })
    expect((routed.voice.dormancy as PlanDormancy).outside).toBe(0)
    // The same Random into the gain's audio input: a feeder in the global stage.
    const fed = compileInstrumentPlan(voice([node('r', 'random')], [wire('g.out', 'out.in'), wire('r.out', 'g.in')]), { sampleRate: RATE })
    expect((fed.voice.dormancy as PlanDormancy).outside).toBe(OUTSIDE_GLOBAL)
    // A shared delay reads the voice's gain.
    const shared = compileInstrumentPlan(voice([node('d', 'delay')], [wire('g.out', 'd.in'), wire('d.out', 'out.in')]), { sampleRate: RATE })
    expect((shared.voice.dormancy as PlanDormancy).outside).toBe(OUTSIDE_SHARED)
    expect((shared.shared.dormancy as PlanDormancy).outside).toBe(0)
  })
})

describe('the feeders', () => {
  it('only what an input that carries audio reads: a node, a paired output, a global node, a voice→shared boundary', () => {
    const patch: Patch = {
      nodes: [node('note', 'note'), node('k', 'control'), node('osc', 'oscillator'), node('p', 'pan', {}, { whenInactive: 'bypass' }), node('g', 'gain'), node('d', 'delay'), node('out', 'output'), node('outShared', 'output')],
      connections: [
        wire('note.pitch', 'osc.param:pitch'),
        wire('osc.out', 'p.in'),
        wire('p.out', 'g.in'),
        wire('k.out', 'g.in'),
        wire('k.out', 'g.cv'),
        wire('g.out', 'out.in'),
        wire('g.out', 'd.in'),
        wire('d.out', 'outShared.in'),
      ],
    }
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    // The gain: the pan at its audio input (a paired output), the global control there too; its cv carries a value and does not count.
    expect(feedersOf(plan.voice, 'g', plan.global)).toEqual([['p', 0, FEED_PAIRED, ''], ['global:k', 0, 0, '']])
    expect(feedersOf(plan.shared, 'd', plan.global)).toEqual([['outside', 0, 0, '']])
    // A generator has none: it never goes forward dormant.
    expect(feedersOf(plan.voice, 'osc', plan.global)).toEqual([])
  })

  it('a reader outside a use crosses its port point, outermost first, paired where the use passes its pair there', () => {
    const inner: ModuleDefinition = {
      id: 'pd-inner',
      name: 'Inner',
      patch: { nodes: [node('osc', 'oscillator')], connections: [] },
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'osc', port: 'out' } }],
      knobs: [],
    }
    const outer: ModuleDefinition = {
      id: 'pd-outer',
      name: 'Outer',
      patch: { nodes: [node('v', 'module', {}, { moduleId: inner.id })], connections: [] },
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'v', port: 'out' } }],
      knobs: [],
    }
    const patch: Patch = { nodes: [node('u', 'module', {}, { moduleId: outer.id }), node('f', 'filter'), node('out', 'trackOut')], connections: [wire('u.out', 'f.in'), wire('f.out', 'out.in')] }
    const scoped = flattenScopes(patch, [inner, outer])
    const stage = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }).stage
    expect(feedersOf(stage, 'f')).toEqual([['u/v/osc', 0, 0, 'u,u/v']])
  })
})
