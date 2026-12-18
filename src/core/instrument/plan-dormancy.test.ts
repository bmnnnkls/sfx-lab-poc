import { afterEach, describe, expect, it } from 'vitest'
import { type ModuleDefinition, type Patch, type PatchConnection, type PatchNode, flattenScopes } from '../patch'
import { type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import {
  NODE_FORWARD,
  NODE_SIDE,
  NODE_UNHEARD,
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
 * The plan's reader lists and flags (I4b steps 6 and 7, "Dormancy" and "Sleep"): compiled with the plan, per stage, in typed arrays; what
 * the walk reads, and which nodes may stop when nothing arrives. No feeder list: what arrives is the silent state of the buffers a node's
 * audio inputs read, which the running stage reads (`silence.ts`).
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

const flagsOf = (stage: PlanStage, id: string): number => (stage.dormancy as PlanDormancy).flags[indexOf(stage, id)] as number

describe('the flags', () => {
  it('a node not heard, a `sideEffects` node, and a node that may stop when nothing arrives (a switch, an audio input wired, no output read that carries a value, not a generator)', () => {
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

describe('the input port of each read (I4b step 8: a routing node reads an input only while its ports have it)', () => {
  it('a read at an input carries its port, through a sum too; one at a parameter or a switch none; a routing node never stops by silence', () => {
    const patch: Patch = {
      nodes: [node('in', 'trackIn'), node('a', 'gain'), node('b', 'gain'), node('l', 'lfo'), node('k', 'control'), node('sel', 'audioSelector'), node('x', 'crossfader'), node('out', 'trackOut')],
      connections: [
        wire('in.out', 'a.in'),
        wire('in.out', 'b.in'),
        wire('a.out', 'sel.in'),
        wire('b.out', 'sel.in3'),
        wire('a.out', 'sel.in3'),
        wire('l.out', 'sel.param:index'),
        wire('k.out', 'sel.param:active'),
        wire('sel.out', 'x.in2'),
        wire('x.out', 'out.in'),
      ],
    }
    const stage = compileGraphPlan(patch, { sampleRate: RATE }).stage
    const plan = stage.dormancy as PlanDormancy
    const portsOf = (id: string): Array<readonly [string, number]> => {
      const n = indexOf(stage, id)
      const found: Array<readonly [string, number]> = []
      for (let e = plan.readStart[n] as number; e < (plan.readStart[n + 1] as number); e++) found.push([(stage.nodes[plan.reader[e] as number] as PlanStage['nodes'][number]).id, plan.port[e] as number])
      return found.sort((p, q) => (p[0] === q[0] ? p[1] - q[1] : p[0] < q[0] ? -1 : 1))
    }
    // `a` into input 0 and, summed with `b`, into input 2: a read at each; `b` at input 2 alone.
    expect(portsOf('a')).toEqual([['sel', 0], ['sel', 2]])
    expect(portsOf('b')).toEqual([['sel', 2]])
    // At a parameter and at a switch: no port.
    expect(portsOf('l')).toEqual([['sel', -1]])
    expect(portsOf('k')).toEqual([['sel', -1]])
    expect(portsOf('sel')).toEqual([['x', 1]])
    // A routing node never stops when nothing arrives (it reads its choice only as it runs); a gain does.
    expect(flagsOf(stage, 'sel') & NODE_FORWARD).toBe(0)
    expect(flagsOf(stage, 'x') & NODE_FORWARD).toBe(0)
    expect(flagsOf(stage, 'a') & NODE_FORWARD).toBe(NODE_FORWARD)
  })
})

describe('what a stage reads of another (`outside`)', () => {
  it('a voice stage a shared node reads; any other: nothing in the other stages changes what its walk finds (a global node into an audio input is read as that buffer\'s silent state, with no walk)', () => {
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
    // The same Random into the gain's audio input: the gain reads that buffer's silent state itself, as its order reaches it.
    const fed = compileInstrumentPlan(voice([node('r', 'random')], [wire('g.out', 'out.in'), wire('r.out', 'g.in')]), { sampleRate: RATE })
    expect((fed.voice.dormancy as PlanDormancy).outside).toBe(0)
    // A shared delay reads the voice's gain.
    const shared = compileInstrumentPlan(voice([node('d', 'delay')], [wire('g.out', 'd.in'), wire('d.out', 'out.in')]), { sampleRate: RATE })
    expect((shared.voice.dormancy as PlanDormancy).outside).toBe(OUTSIDE_SHARED)
    expect((shared.shared.dormancy as PlanDormancy).outside).toBe(0)
  })
})

describe('no feeder list (I4b step 7: forward dormancy by the buffers\' silent state)', () => {
  it('a walking plan holds its flags, its reader lists, its uses\' parents and what it reads of another stage, and nothing else', () => {
    const patch: Patch = {
      nodes: [node('note', 'note'), node('k', 'control'), node('osc', 'oscillator'), node('p', 'pan', {}, { whenInactive: 'bypass' }), node('g', 'gain'), node('d', 'delay'), node('out', 'output'), node('outShared', 'output')],
      connections: [wire('note.pitch', 'osc.param:pitch'), wire('osc.out', 'p.in'), wire('p.out', 'g.in'), wire('k.out', 'g.in'), wire('k.out', 'g.cv'), wire('g.out', 'out.in'), wire('g.out', 'd.in'), wire('d.out', 'outShared.in')],
    }
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    for (const stage of [plan.voice, plan.shared]) {
      expect((stage.dormancy as PlanDormancy).walks).toBe(true)
      expect(Object.keys(stage.dormancy as PlanDormancy).sort()).toEqual(['flags', 'how', 'outside', 'port', 'readStart', 'reader', 'useParent', 'walks'])
    }
    // Who may stop when nothing arrives is a flag: the gain (a pan's paired output and a global control at its audio input), the
    // shared delay (a `sum` boundary at its input); a generator never.
    expect(flagsOf(plan.voice, 'g') & NODE_FORWARD).toBe(NODE_FORWARD)
    expect(flagsOf(plan.shared, 'd') & NODE_FORWARD).toBe(NODE_FORWARD)
    expect(flagsOf(plan.voice, 'osc') & NODE_FORWARD).toBe(0)
  })

  it('a node that may stop by silence carries no mark for what it reads besides its audio: stopped so, it still reads all of it (ADR-0008 rule 7), and a read at a parameter is a read like one at an audio input', () => {
    const patch: Patch = {
      nodes: [
        node('note', 'note'), node('k', 'control'), node('osc', 'oscillator'), node('l', 'lfo'), node('env', 'envelope'),
        node('routed', 'filter'), node('bound', 'gain'), node('cv', 'gain'), node('plain', 'gain'), node('knob', 'gain'),
        node('d', 'delay'), node('after', 'gain'), node('out', 'output'), node('outShared', 'output'),
      ],
      connections: [
        wire('note.pitch', 'osc.param:pitch'), wire('note.gate', 'env.gate'),
        wire('osc.out', 'routed.in'), wire('l.out', 'routed.param:cutoff', 0.2), wire('routed.out', 'bound.in'), wire('l.uni', 'bound.param:gain'),
        wire('bound.out', 'cv.in'), wire('l.uni', 'cv.cv'), wire('cv.out', 'plain.in'), wire('plain.out', 'knob.in'), wire('k.out', 'knob.param:gain'), wire('knob.out', 'out.in'),
        wire('knob.out', 'd.in'), wire('d.out', 'after.in'), wire('env.out', 'after.param:gain'), wire('after.out', 'outShared.in'),
      ],
    }
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    // Each may stop by silence, and the flag says that alone, whatever modulates it.
    for (const id of ['routed', 'bound', 'cv', 'plain', 'knob']) expect(flagsOf(plan.voice, id)).toBe(NODE_FORWARD)
    for (const id of ['d', 'after']) expect(flagsOf(plan.shared, id)).toBe(NODE_FORWARD)
    // The LFO's reads at the filter's cutoff, the gain's parameter and the gain's `cv` are plain reads; so is the envelope's across.
    expect(readersOf(plan.voice, 'l', plan.shared)).toEqual([['bound', READ_RUN, 0], ['cv', READ_RUN, 0], ['routed', READ_RUN, 0]])
    expect(readersOf(plan.voice, 'env', plan.shared)).toEqual([['after', READ_RUN, READ_ACROSS]])
  })
})
