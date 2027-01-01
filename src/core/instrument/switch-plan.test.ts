import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, requireNodeDefinition } from '../dsp'
import { connect, noteGraphFrom, type Patch } from '../patch'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import { type PlanNode, compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { bufferKey } from './stages'

/*
 * The switch in the plan (ADR-0008 rule 1, I4b step 1): `active` out of the node's tables and automation buffers, a switch per node
 * that has one (its index, its stored value, its bindings' sources), the bindings counted as read (`heard`), and a bound switch
 * taking no set.
 */

const SETTINGS = { sampleRate: 48000 }
const nodeOf = (nodes: readonly PlanNode[], id: string): PlanNode => nodes.find((node) => node.id === id)!

/** An insert graph with a compare node whose only reader is the gain's switch, and a stereo source bound to the filter's. */
const graph = (): Patch => {
  const patch = noteGraphFrom(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'cmp', type: 'compare' },
      { id: 'lfo', type: 'lfo' },
      { id: 'g', type: 'gain', params: { active: 0 } },
      { id: 'f', type: 'filter' },
      { id: 'idle', type: 'compare' },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>g.in', 'g.out>f.in', 'f.out>out.in', 'cmp.out>g.param:active', 'in.out>f.param:active', 'lfo.out>f.param:cutoff'],
  )
  return connect(patch, { node: 'lfo', port: 'out' }, { node: 'g', port: 'param:active' }, { role: 'route', depth: 0.5 })
}

describe('the switch in the plan', () => {
  const plan = compileGraphPlan(graph(), SETTINGS, 2, 2)

  it('is the last parameter, with no table and no automation buffer, its value and bindings in the switch', () => {
    const gain = nodeOf(plan.stage.nodes, 'g')
    const param = requireNodeDefinition('gain').params.length - 1
    expect(requireNodeDefinition('gain').params[param]!.id).toBe(ACTIVE_PARAM)
    // The route into it is none (it takes bindings only); the compare node's binding is the switch's, read where it is written.
    // Its bypass pair (I4b step 3): its input's buffer and its output's, not bypassed, no latency.
    expect(gain.switch).toEqual({ param, value: 0, bindings: [plan.outputs.get(bufferKey('cmp', 'out'))], bypass: { on: false, pairs: [{ input: gain.inputs[0], output: gain.outputs[0] }], latency: 0 } })
    expect(gain.tables).toEqual([])
    expect(gain.automation[param]).toBe(-1)
    expect([gain.values[param], gain.smoothMs[param], gain.latched[param]]).toEqual([0, 0, 0])
    // A source of two channels is bound as it is: nothing is summed into a buffer of the node's for the switch.
    const filter = nodeOf(plan.stage.nodes, 'f')
    expect(filter.switch).toEqual({ param: requireNodeDefinition('filter').params.length - 1, value: 1, bindings: [plan.outputs.get(bufferKey('in', 'out'))], bypass: { on: false, pairs: [{ input: filter.inputs[0], output: filter.outputs[0] }], latency: 0 } })
    expect(plan.buffers[filter.switch!.bindings[0]!]!.channels).toBe(2)
    expect(filter.tables.map((table) => requireNodeDefinition('filter').params[table.param]!.id)).toEqual(['cutoff'])
    expect(filter.sums.every((sum) => !sum.sources.includes(filter.switch!.bindings[0]!) || sum.target === filter.inputs[0])).toBe(true)
    // A node without a switch has none.
    expect(nodeOf(plan.stage.nodes, 'cmp')).not.toHaveProperty('switch')
    // Its wiring, which an install compares, holds the switch's wires after the tables (I4b step 2), so a node that gains or loses one
    // is rewired; a switch with no wire adds nothing.
    expect(gain.wiring).toEqual(['["in:out"]', '[]', '["active",["cmp:out"]]'])
    expect(nodeOf(compileGraphPlan(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']), SETTINGS).stage.nodes, 'g').wiring).toEqual(['["in:out"]', '[]'])
  })

  it('counts its bindings as read: a node whose only reader is a switch is heard, one nothing reads is not', () => {
    expect(nodeOf(plan.stage.nodes, 'cmp').heard).toBe(true)
    expect(nodeOf(plan.stage.nodes, 'idle').heard).toBe(false)
    // The LFO's route into the switch is no wire the plan reads; its route into the cutoff is.
    expect(nodeOf(plan.stage.nodes, 'lfo').heard).toBe(true)
    const routeOnly = compileGraphPlan(connect(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']), { node: 'l', port: 'out' }, { node: 'g', port: 'param:active' }, { role: 'route', depth: 0.5 }), SETTINGS)
    expect(nodeOf(routeOnly.stage.nodes, 'l').heard).toBe(false)
  })

  it('is read across the voice→shared boundary as a binding is: the newest voice\'s copy', () => {
    const patch = noteGraphFrom(
      [{ id: 'n', type: 'note' }, { id: 'o', type: 'oscillator' }, { id: 'v', type: 'compare' }, { id: 'd', type: 'delay' }, { id: 'out', type: 'output' }],
      ['n.velocity>v.a', 'o.out>d.in', 'v.out>d.param:active', 'd.out>out.in'],
    )
    const instrument = compileInstrumentPlan(patch, SETTINGS)
    const delay = nodeOf(instrument.shared.nodes, 'd')
    const newest = instrument.boundaries.find((boundary) => boundary.kind === 'newest' && boundary.key === bufferKey('v', 'out'))!
    expect(delay.switch!.bindings).toEqual([newest.target])
    expect(nodeOf(instrument.voice.nodes, 'v').heard).toBe(true)
  })

  it('a bound switch takes no set; an unbound one keeps a set as its value, which the node does not read', () => {
    const fx = new FxGraph(plan, 48000, new SampleBank(), 120, createNonFiniteCount())
    const stage = fx.running().stage
    const gain = stage.byId.get('g')!, filter = stage.byId.get('f')!
    const gainSwitch = nodeOf(plan.stage.nodes, 'g').switch!.param
    fx.setParam('g', ACTIVE_PARAM, 1)
    expect(gain.values[gainSwitch]).toBe(0)
    const plain = compileGraphPlan(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']), SETTINGS)
    const free = new FxGraph(plain, 48000, new SampleBank(), 120, createNonFiniteCount())
    const node = free.running().stage.byId.get('g')!
    const param = nodeOf(plain.stage.nodes, 'g').switch!.param
    free.setParam('g', ACTIVE_PARAM, 0)
    expect(node.values[param]).toBe(0)
    expect(filter.values.length).toBe(requireNodeDefinition('filter').params.length)
  })
})
