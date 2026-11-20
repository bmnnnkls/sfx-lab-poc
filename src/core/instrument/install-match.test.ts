import { describe, expect, it } from 'vitest'
import { type Patch, type PatchConnection, noteGraphFrom } from '../patch'
import { anyHeard, matchPlans, readsAt, sameSetups, steadyBuffers } from './install-match'
import { type GraphPlan, type InstrumentPlan, type PlanNode, type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { inputOnlyBuffers } from './stage-build'

/*
 * The match of a new plan with the running one (ADR-0010 rules 3 and 4; I4a decision 9): kept nodes (the same flat id, type, stage
 * and setups), rewired ones, tables carried on, and whether the install ducks. And the plan's `wiring` and `heard` it reads.
 */

const RATE = 48000

const instrument = (patch: Patch): InstrumentPlan => compileInstrumentPlan(patch, { sampleRate: RATE })
const graph = (patch: Patch): GraphPlan => compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
const stagesOf = (plan: InstrumentPlan) => [plan.global, plan.shared, plan.voice]
const route = (id: string, from: string, to: string, depth = 0): PatchConnection => {
  const [fromNode, fromPort] = from.split('.') as [string, string]
  const [toNode, toPort] = to.split('.') as [string, string]
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort }, role: 'route', depth }
}

/** A voice: a sine through a filter and an enveloped gain; a spare gain wired to nothing; a knob (global); a shared gain into the Output. */
const voice = (extra: { wires?: string[]; routes?: PatchConnection[]; cutoff?: number; spareType?: string } = {}): Patch => {
  const patch = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'filt', type: 'filter', params: { cutoff: extra.cutoff ?? 8000 } },
      { id: 'env', type: 'envelope' },
      { id: 'amp', type: 'gain' },
      { id: 'spare', type: extra.spareType ?? 'gain' },
      { id: 'k', type: 'control', params: { value: 0.5 } },
      { id: 'mix', type: 'delay', params: { mix: 0 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>mix.in', 'mix.out>out.in', ...(extra.wires ?? [])],
  )
  return { ...patch, connections: [...patch.connections, ...(extra.routes ?? [])] }
}

const withRoutes = (patch: Patch, routes: readonly PatchConnection[]): Patch => ({ ...patch, connections: [...patch.connections, ...routes] })

const keptIds = (running: Patch, next: Patch): string[] => [...(matchPlans(stagesOf(instrument(running)), stagesOf(instrument(next)))?.kept ?? [])].sort()

describe("a plan's wiring and heard", () => {
  it("names each input port's sources and each table by the sources' node and port, never by buffer", () => {
    const plan = instrument(voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff', 0.25)] }))
    const filt = plan.voice.nodes.find((node) => node.id === 'filt')!
    // The filter's inputs (`in`, then its cutoff socket port), then its one table: the cutoff, at audio rate, routed from the velocity.
    expect(filt.wiring.slice(0, filt.inputs.length)).toContain(JSON.stringify(['osc:out']))
    expect(filt.wiring.at(-1)).toBe(JSON.stringify([filt.tables[0]!.param, 'audio', [], [['note:velocity', 'r1', 'as-is']]]))
    // The same patch compiled again: the same wiring, though the buffers differ.
    const again = instrument({ ...voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff', 0.25)] }), nodes: [{ id: 'first', type: 'lfo', x: 0, y: 0, params: {} }, ...voice().nodes] })
    expect(again.voice.nodes.find((node) => node.id === 'filt')!.wiring).toEqual(filt.wiring)
  })

  it('marks heard every node with a path to a sink or a `sideEffects` node, across the voice→shared boundary, and no other', () => {
    const plan = instrument(voice({ wires: ['osc.out>spare.in'] }))
    const heard = Object.fromEntries(stagesOf(plan).flatMap((stage) => stage.nodes.map((node) => [node.id, node.heard])))
    expect(heard).toEqual({ note: true, osc: true, filt: true, env: true, amp: true, spare: false, k: false, mix: true, out: true })
    // A knob bound to a heard gain is heard; an indicator (a `sideEffects` node) makes what feeds it heard.
    const bound = instrument(voice({ wires: ['k.out>amp.param:gain'] }))
    expect(bound.global.nodes.find((node) => node.id === 'k')!.heard).toBe(true)
    const shown = graph(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'meter', type: 'display' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'l.out>meter.in']))
    expect(shown.stage.nodes.find((node) => node.id === 'l')!.heard).toBe(true)
  })
})

describe('the match', () => {
  it('keeps every node of the same plan, rewires none, carries every table, and does not duck', () => {
    const patch = voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff')] })
    const match = matchPlans(stagesOf(instrument(patch)), stagesOf(instrument(patch)))!
    expect([...match.kept].sort()).toEqual(['amp', 'env', 'filt', 'k', 'mix', 'note', 'osc', 'out', 'spare'])
    expect(match.stages.every((stage) => stage.rewired.every((flag) => flag === 0))).toBe(true)
    expect(match.stages.flatMap((stage) => stage.tables.flatMap((tables) => [...(tables ?? [])]))).not.toContain(-1)
    expect(match.ducks).toBe(false)
  })

  it('rewires a node whose wiring changed, carries its other tables, and ducks only when it is heard in either plan', () => {
    const running = instrument(voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff')] }))
    // A route added into the filter's resonance: the filter is rewired; its cutoff table carries on, the resonance's starts afresh.
    const next = instrument(voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff'), route('r2', 'note.velocity', 'filt.param:resonance')] }))
    const match = matchPlans(stagesOf(running), stagesOf(next))!
    const at = next.voice.nodes.findIndex((node) => node.id === 'filt')
    expect(match.stages[2]!.rewired[at]).toBe(1)
    const filt = next.voice.nodes[at]!
    const tables = [...match.stages[2]!.tables[at]!]
    expect(tables[filt.tables.findIndex((table) => table.param === running.voice.nodes.find((node) => node.id === 'filt')!.tables[0]!.param)]).toBe(0)
    expect(tables).toContain(-1)
    expect(match.ducks).toBe(true)
    // A wire into the spare gain, which nothing hears: rewired, no duck.
    const loose = matchPlans(stagesOf(instrument(voice())), stagesOf(instrument(voice({ wires: ['osc.out>spare.in'] }))))!
    expect(loose.kept.has('spare')).toBe(true)
    expect(loose.ducks).toBe(false)
  })

  it('rebuilds a node retyped or whose setups changed, and ducks when it is heard; a value it stores differently keeps it', () => {
    expect(keptIds(voice(), voice({ spareType: 'filter' }))).not.toContain('spare')
    expect(matchPlans(stagesOf(instrument(voice())), stagesOf(instrument(voice({ spareType: 'filter' }))))!.ducks).toBe(false)
    // A stored value is a value: the node is kept, its value set at the install.
    expect(keptIds(voice(), voice({ cutoff: 400 }))).toContain('filt')
    // A channel override changes the setups: rebuilt, heard.
    const wide = voice()
    const stereo = { ...wide, nodes: wide.nodes.map((node) => (node.id === 'amp' ? { ...node, channels: 2 } : node)) }
    const match = matchPlans(stagesOf(instrument(wide)), stagesOf(instrument(stereo)))!
    expect(match.kept.has('amp')).toBe(false)
    expect(match.ducks).toBe(true)
  })

  it('ducks for a heard node removed, and not for an unheard one', () => {
    const withLfo = (heard: boolean): Patch => {
      const patch = voice()
      return { ...noteGraphFrom([...patch.nodes, { id: 'l', type: 'lfo', x: 0, y: 0, params: {} }], heard ? ['l.out>amp.param:gain'] : []), connections: [...patch.connections, ...(heard ? noteGraphFrom([], ['l.out>amp.param:gain']).connections : [])] }
    }
    expect(matchPlans(stagesOf(instrument(withLfo(false))), stagesOf(instrument(voice())))!.ducks).toBe(false)
    expect(matchPlans(stagesOf(instrument(withLfo(true))), stagesOf(instrument(voice())))!.ducks).toBe(true)
  })

  it('matches nothing when a plan holds an id twice: the fallback', () => {
    const plan = instrument(voice())
    const twice = { ...plan, voice: { nodes: [...plan.voice.nodes, plan.voice.nodes[0]!] } }
    expect(matchPlans(stagesOf(plan), stagesOf(twice))).toBeNull()
    expect(matchPlans(stagesOf(twice), stagesOf(plan))).toBeNull()
    expect(anyHeard(stagesOf(plan))).toBe(true)
  })

  it('compares setups value by value', () => {
    const [a] = instrument(voice()).voice.nodes
    expect(sameSetups(a!.setups, a!.setups.map((setup) => ({ ...setup, structural: Float64Array.from(setup.structural) })))).toBe(true)
    expect(sameSetups(a!.setups, a!.setups.map((setup) => ({ ...setup, sampleRate: 44100 })))).toBe(false)
    expect(sameSetups(a!.setups, [...a!.setups, a!.setups[0]!])).toBe(false)
  })
})

describe('what goes on through an install', () => {
  /** The buffers that go on from `running` to `next` (`steadyBuffers`), the stages in the order an instrument runs them. */
  const steadyOf = (running: Patch, next: Patch): { readonly plan: InstrumentPlan; readonly steady: ReadonlySet<number> } => {
    const plan = instrument(next)
    const match = matchPlans(stagesOf(instrument(running)), stagesOf(plan))!
    const steady = steadyBuffers([{ plan: plan.global, match: match.stages[0]! }, { plan: plan.voice, match: match.stages[2]! }, { plan: plan.shared, match: match.stages[1]! }], plan.boundaries)
    return { plan, steady }
  }
  const outputs = (plan: InstrumentPlan, id: string): readonly number[] => stagesOf(plan).flatMap((stage) => stage.nodes).find((node) => node.id === id)!.outputs
  const goesOn = (result: { readonly plan: InstrumentPlan; readonly steady: ReadonlySet<number> }, id: string): boolean => outputs(result.plan, id).every((buffer) => result.steady.has(buffer))
  /** Everything the node reads goes on: its inputs (through a boundary, for a shared node) do not change. */
  const readsOn = (result: { readonly plan: InstrumentPlan; readonly steady: ReadonlySet<number> }, id: string): boolean => {
    const node = stagesOf(result.plan).flatMap((stage) => stage.nodes).find((candidate) => candidate.id === id)!
    return node.inputs.filter((buffer) => buffer >= 0).every((buffer) => readsAt(node, buffer).every((source) => result.steady.has(source)))
  }
  /** A sine through a gain into a delay (in the shared stage), and what `edit` adds. */
  const chain = (extra: { nodes?: Patch['nodes']; wires?: string[] } = {}, into = 'osc.out>g.in'): Patch =>
    noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, { id: 'dly', type: 'delay' }, { id: 'out', type: 'output' }, ...(extra.nodes ?? [])],
      ['note.pitch>osc.param:pitch', into, 'g.out>dly.in', 'dly.out>out.in', ...(extra.wires ?? [])],
    )
  const osc2 = { id: 'osc2', type: 'oscillator', x: 0, y: 0, params: {} }
  /** What the match makes of node `id` from `running` to `next`: kept as it was, kept and rewired, or made anew. */
  const verdict = (running: Patch, next: Patch, id: string): 'kept' | 'rewired' | 'new' => {
    const plan = instrument(next)
    const match = matchPlans(stagesOf(instrument(running)), stagesOf(plan))!
    const s = stagesOf(plan).findIndex((stage) => stage.nodes.some((node) => node.id === id))
    const index = stagesOf(plan)[s]!.nodes.findIndex((node) => node.id === id)
    return match.stages[s]!.from[index]! < 0 ? 'new' : match.stages[s]!.rewired[index] === 1 ? 'rewired' : 'kept'
  }

  it('the same plan: every buffer a node reads goes on', () => {
    for (const patch of [voice({ routes: [route('r1', 'note.velocity', 'filt.param:cutoff')], wires: ['k.out>amp.param:gain'] }), chain()]) {
      const { plan, steady } = steadyOf(patch, patch)
      for (const node of stagesOf(plan).flatMap((stage) => stage.nodes)) {
        const reads = [...node.inputs.filter((buffer) => buffer >= 0), ...node.tables.flatMap((table) => [...table.bindings, ...table.routes.map((r) => r.source)])]
        for (const buffer of reads.flatMap((buffer) => readsAt(node, buffer))) expect(steady.has(buffer), node.id).toBe(true)
      }
    }
  })

  it('a change reaches every node downstream of it, through kept nodes that keep nothing and across the voice→shared boundary', () => {
    // The gain keeps its id and is rewired to a new oscillator: the delay is kept and wired as before, but what it reads changes.
    const rewired = steadyOf(chain(), chain({ nodes: [osc2], wires: ['note.pitch>osc2.param:pitch'] }, 'osc2.out>g.in'))
    expect(goesOn(rewired, 'osc')).toBe(true)
    expect([goesOn(rewired, 'g'), readsOn(rewired, 'dly')]).toEqual([false, false])
    // A new oscillator into the gain's cv (a control input), and a new LFO routed into its gain: the same.
    expect(readsOn(steadyOf(chain(), chain({ nodes: [osc2], wires: ['osc2.out>g.cv'] })), 'dly')).toBe(false)
    const lfo = { id: 'l', type: 'lfo', x: 0, y: 0, params: {} }
    expect(readsOn(steadyOf(chain(), withRoutes(chain({ nodes: [lfo] }), [route('r', 'l.out', 'g.param:gain', 0.5)])), 'dly')).toBe(false)
    // A node added off the path changes nothing on it.
    expect(readsOn(steadyOf(chain(), chain({ nodes: [osc2] })), 'dly')).toBe(true)
  })

  it('a kept node that fades its changed audio input passes no change on; one whose control input changes does', () => {
    const filtered = (gain: boolean, routed = false): Patch => {
      const patch = noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, ...(gain ? [{ id: 'h', type: 'gain' }] : []), { id: 'f', type: 'filter' }, { id: 'dly', type: 'delay' }, { id: 'out', type: 'output' }, ...(routed ? [{ id: 'l', type: 'lfo' }] : [])],
        ['note.pitch>osc.param:pitch', ...(gain ? ['osc.out>h.in', 'h.out>f.in'] : ['osc.out>f.in']), 'f.out>dly.in', 'dly.out>out.in'],
      )
      return routed ? withRoutes(patch, [route('r', 'l.out', 'f.param:cutoff', 0.5)]) : patch
    }
    // A new gain before the kept filter: the filter fades that input down with the duck and up after, so its output goes on.
    expect(goesOn(steadyOf(filtered(false), filtered(true)), 'f')).toBe(true)
    // A new LFO routed into its cutoff: its output changes without a fade.
    expect(goesOn(steadyOf(filtered(false), filtered(false, true)), 'f')).toBe(false)
  })

  it('a kept node that keeps its input in its state and loses its input wire fades it, and passes no change on; a kept gain that loses one does', () => {
    const aside = (delayWired: boolean, gainWired: boolean): Patch =>
      noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, { id: 'dly', type: 'delay' }, { id: 'h', type: 'gain' }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', ...(gainWired ? ['osc.out>g.in'] : []), ...(delayWired ? ['g.out>dly.in'] : []), 'dly.out>h.in', 'h.out>out.in', 'osc.out>out.in'],
      )
    // The delay's input wire taken away: it fades it down with the duck, so its output goes on, and the gain behind reads no change.
    const cut = steadyOf(aside(true, true), aside(false, true))
    expect([goesOn(cut, 'dly'), readsOn(cut, 'h')]).toEqual([true, true])
    // The gain's input wire taken away: its output changes, and the delay behind it reads the change.
    const silenced = steadyOf(aside(true, true), aside(true, false))
    expect([goesOn(silenced, 'g'), readsOn(silenced, 'dly')]).toEqual([false, false])
  })

  it('a kept node whose tables read a change, or whose tables are wired otherwise, passes the change on', () => {
    /** A sine through a gain into a delay; a second gain `k` fed by `source`, into the gain's `gain` by a binding or a route. */
    const tabled = (source: string, role: 'binding' | 'route' | 'none', extra: string[] = []): Patch => {
      const patch = noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'osc2', type: 'oscillator' }, { id: 'l1', type: 'lfo' }, { id: 'l2', type: 'lfo' }, { id: 'k', type: 'gain' }, { id: 'g', type: 'gain' }, { id: 'dly', type: 'delay' }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>dly.in', 'dly.out>out.in', `${source}.out>k.in`, ...(role === 'binding' ? ['k.out>g.param:gain'] : []), ...extra],
      )
      return role === 'route' ? withRoutes(patch, [route('r', 'k.out', 'g.param:gain', 0.5)]) : patch
    }
    // `k` rewired: the gain is kept and wired as before, but the table it reads, a binding or a route, reads a change.
    expect(verdict(tabled('osc', 'binding'), tabled('osc2', 'binding'), 'g')).toBe('kept')
    expect(readsOn(steadyOf(tabled('osc', 'binding'), tabled('osc2', 'binding')), 'dly')).toBe(false)
    expect(readsOn(steadyOf(tabled('osc', 'route'), tabled('osc2', 'route')), 'dly')).toBe(false)
    // The route taken away: a table less, its parameter back to its stored value.
    expect(readsOn(steadyOf(tabled('osc', 'route'), tabled('osc', 'none')), 'dly')).toBe(false)
    // The route moved from one kept LFO to another: everything it reads goes on, but the table is wired otherwise.
    const routed = (from: string): Patch => withRoutes(tabled('osc', 'none'), [route('r', `${from}.out`, 'g.param:gain', 0.5)])
    expect(readsOn(steadyOf(routed('l1'), routed('l2')), 'dly')).toBe(false)
    // Nothing changed: the delay reads no change.
    expect(readsOn(steadyOf(routed('l1'), routed('l1')), 'dly')).toBe(true)
  })

  it('a kept node that keeps its state but takes no audio at its changed input (an envelope’s gate) passes the change on', () => {
    const gated = (from: string): Patch =>
      noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope' }, { id: 'amp', type: 'gain' }, { id: 'dly', type: 'delay' }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', `${from}>env.gate`, 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>dly.in', 'dly.out>out.in'],
      )
    // The envelope (kept, in the voice stage) declares a tail, but its gate carries a gate: it does not fade it, so its output changes,
    // and so does the gain's.
    expect(verdict(gated('note.gate'), gated('osc.out'), 'env')).toBe('rewired')
    const result = steadyOf(gated('note.gate'), gated('osc.out'))
    expect([goesOn(result, 'env'), readsOn(result, 'dly')]).toEqual([false, false])
  })

  it('a kept node set to play another sample, track or tuning: kept, its output a change, and the install ducks when it is heard', () => {
    // An insert graph: a sampler (or a Track audio node, or a tuning node) into a delay, heard or not.
    const playing = (type: 'sampler' | 'trackAudio' | 'tuning', setting: Partial<Patch['nodes'][number]>, heard: boolean): GraphPlan => {
      const patch = noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'one', type: 'constant' }, { id: 's', type }, { id: 'dly', type: 'delay' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', ...(type === 'sampler' ? ['one.out>s.gate'] : type === 'tuning' ? ['one.out>s.in'] : []), 's.out>dly.in', ...(heard ? ['dly.out>out.in'] : [])],
      )
      return graph({ ...patch, nodes: patch.nodes.map((node) => (node.id === 's' ? { ...node, ...setting } : node)) })
    }
    const across = (running: GraphPlan, next: GraphPlan) => {
      const match = matchPlans([running.stage], [next.stage])!
      const steady = steadyBuffers([{ plan: next.stage, match: match.stages[0]! }])
      const s = next.stage.nodes.find((node) => node.id === 's')!
      return { kept: match.kept.has('s'), ducks: match.ducks, goesOn: s.outputs.every((buffer) => steady.has(buffer)) }
    }
    for (const [type, before, after] of [['sampler', { sampleId: 'a' }, { sampleId: 'b' }], ['trackAudio', { trackId: 'a' }, { trackId: 'b' }], ['tuning', { tuningId: 'a' }, { tuningId: 'b' }]] as const) {
      expect(across(playing(type, before, true), playing(type, after, true)), type).toEqual({ kept: true, ducks: true, goesOn: false })
      // Unheard, a sampler's or a tuning node's change ducks nothing; a Track audio node is always heard (it reads another track).
      expect(across(playing(type, before, false), playing(type, after, false)), type).toEqual({ kept: true, ducks: type === 'trackAudio', goesOn: false })
      expect(across(playing(type, before, true), playing(type, before, true)), type).toEqual({ kept: true, ducks: false, goesOn: true })
    }
  })

  it('a feedback path, read before it is written, goes on unless a change reaches it round the loop', () => {
    // An insert graph `in → a → b → out` with `b`'s output summed back into `a`'s input: a loop no compiler makes, built by hand.
    const plan = graph(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain' }, { id: 'b', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'a.out>b.in', 'b.out>out.in']))
    const [start, a, b, end] = plan.stage.nodes as [PlanNode, PlanNode, PlanNode, PlanNode]
    const sum = 1000
    const looped = (first: PlanNode): PlanStage => ({ nodes: [first, { ...a, inputs: [sum, ...a.inputs.slice(1)], sums: [{ target: sum, sources: [start.outputs[0]!, b.outputs[0]!] }] }, b, end] })
    const running = looped(start)
    const kept = matchPlans([running], [running])!
    expect(steadyBuffers([{ plan: running, match: kept.stages[0]! }]).has(b.outputs[0]!)).toBe(true)
    // The graph's start rebuilt (retyped): the change goes into the loop and round it.
    const next = looped({ ...start, type: 'gain' })
    const changed = steadyBuffers([{ plan: next, match: matchPlans([running], [next])!.stages[0]! }])
    expect([changed.has(a.outputs[0]!), changed.has(b.outputs[0]!)]).toEqual([false, false])
  })

  it('the trace of an insert graph’s input stops at a kept node that keeps its input in its state, and goes through a new one', () => {
    const plan = graph(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'dly', type: 'delay' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>dly.in', 'dly.out>g.in', 'g.out>out.in']))
    const g = plan.stage.nodes.find((node) => node.id === 'g')!
    // Made new, the delay holds nothing yet: silence in, silence out.
    expect(inputOnlyBuffers(plan.stage).has(g.outputs[0]!)).toBe(true)
    // Kept, it holds its echo.
    const kept = matchPlans([plan.stage], [plan.stage])!.stages[0]!
    expect(inputOnlyBuffers(plan.stage, kept.from).has(g.outputs[0]!)).toBe(false)
  })
})
