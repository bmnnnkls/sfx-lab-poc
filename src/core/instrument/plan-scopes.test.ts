import { describe, expect, it } from 'vitest'
import { exampleProjects } from '../examples'
import { type ModuleDefinition, type Patch, type PatchNode, bypassPairs, flattenScopes, noteGraphFrom } from '../patch'
import { insertWidths } from '../project'
import { type PlanPoint, type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { voiceWidthOf } from './voice-width'

/*
 * The module uses of the shipped content as scopes (I4b decision 4): with every use active, each plan has the flat patch's nodes in the
 * flat patch's order and its buffers where they were, the scopes' records beside them (what a use's pair adds comes after every other
 * buffer). The renders being bit for bit the same is the golden set's (`npm run golden`).
 */

const RATE = 48000

/** A stage's nodes as compared: everything the plan holds of them. */
const nodesOf = (stage: PlanStage) => stage.nodes

describe('the shipped content\'s plans with their uses as scopes', () => {
  it('keep the flat patch\'s nodes, order and buffers, with a scope for every use, and 20 points all in place with no reader inside', () => {
    let uses = 0
    const points: PlanPoint[] = []
    const added = (stages: readonly PlanStage[]): void => {
      for (const stage of stages) {
        expect(stage.sinkInputs).toBeUndefined()
        for (const scope of stage.scopes ?? []) {
          points.push(...scope.points)
          // No pair's sum: what a use adds comes after every other buffer, and none of the shipped content's adds any.
          expect(scope.bypass?.sums ?? []).toEqual([])
        }
      }
    }
    for (const example of exampleProjects) {
      const project = example.create()
      for (const track of project.tracks) {
        if (track.kind === 'instrument') {
          const scoped = flattenScopes(track.patch, project.modules)
          uses += scoped.scopes.length
          const settings = { sampleRate: RATE, voiceWidth: voiceWidthOf(track.voices) }
          const plain = compileInstrumentPlan(scoped.patch, settings)
          const withScopes = compileInstrumentPlan(scoped.patch, { ...settings, ...(scoped.scopes.length > 0 ? { scopes: scoped.scopes } : {}) })
          for (const stage of ['global', 'voice', 'shared'] as const) expect(nodesOf(withScopes[stage]), `${example.id} ${track.id} ${stage}`).toEqual(nodesOf(plain[stage]))
          expect(withScopes.buffers).toEqual(plain.buffers)
          added([withScopes.global, withScopes.voice, withScopes.shared])
          expect([withScopes.voiceSum, withScopes.mix, withScopes.boundaries]).toEqual([plain.voiceSum, plain.mix, plain.boundaries])
          // Every use with a node in a stage has its part there.
          const parts = new Set(['global', 'voice', 'shared'].flatMap((stage) => withScopes[stage as 'voice'].scopes?.map((scope) => scope.id) ?? []))
          for (const scope of scoped.scopes) expect(parts.has(scope.id), `${example.id} ${scope.id}`).toBe(true)
        }
        const fx = flattenScopes(track.fx, project.modules)
        uses += fx.scopes.length
        const { input, output } = insertWidths(track.kind === 'instrument' ? { kind: 'instrument', layout: 'stereo', width: 2 } : { kind: track.kind, layout: 'stereo' })
        const plain = compileGraphPlan(fx.patch, { sampleRate: RATE }, input, output)
        const withScopes = compileGraphPlan(fx.patch, { sampleRate: RATE, ...(fx.scopes.length > 0 ? { scopes: fx.scopes } : {}) }, input, output)
        expect(nodesOf(withScopes.stage), `${example.id} ${track.id} fx`).toEqual(nodesOf(plain.stage))
        expect(withScopes.buffers).toEqual(plain.buffers)
        added([withScopes.stage])
        expect(withScopes.out).toBe(plain.out)
      }
    }
    // The shipped content does use modules: the check means something. Its points (the analysis counted 20: 15 voice, 5 insert) are each
    // an output port's, read in place, none with a reader inside its use (I4b step 4's Check).
    expect(uses).toBeGreaterThan(5)
    expect(points).toHaveLength(20)
    expect(points.every((point) => point.kind === 'port' && point.readers.length === 0)).toBe(true)
  })
})

describe('pairs whose input and output are in different places of the plan (review round 2)', () => {
  /** A module of `nodes` and `wires` (`from.port>to.port`), its ports `[id, node, port]`. */
  const moduleOf = (id: string, nodes: Array<{ id: string; type: string }>, wires: string[], inputs: Array<[string, string, string]>, outputs: Array<[string, string, string]>): ModuleDefinition => ({
    id,
    name: id,
    patch: noteGraphFrom(nodes, wires),
    inputs: inputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    outputs: outputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    knobs: [],
  })
  const use = (id: string, moduleId: string, whenInactive?: 'bypass'): PatchNode => ({ id, type: 'module', moduleId, x: 0, y: 0, params: { active: 0 }, ...(whenInactive ? { whenInactive } : {}) })
  const patchOf = (nodes: Array<{ id: string; type: string }>, uses: PatchNode[], wires: string[]): Patch => {
    const plain = noteGraphFrom(nodes, wires)
    return { nodes: [...plain.nodes, ...uses], connections: plain.connections }
  }
  const own = moduleOf('own', [{ id: 'note', type: 'note' }, { id: 'g', type: 'gain' }, { id: 'osc2', type: 'oscillator' }], ['note.pitch>osc2.param:pitch'], [['in', 'g', 'in']], [['out', 'osc2', 'out']])
  const across = moduleOf('across', [{ id: 'f', type: 'filter' }, { id: 'd', type: 'delay' }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
  // A gain in the voice stage (its level a voice's oscillator) on the module's input.
  const voiced = moduleOf('voiced', [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }], ['note.pitch>osc.param:pitch', 'osc.out>g.param:gain'], [['in', 'g', 'in']], [['out', 'g', 'out']])
  /** Each case and, per stage, its use's points there as `kind` and `paired`. */
  const instruments: Array<[string, Patch, ModuleDefinition[], Record<'global' | 'voice' | 'shared', string[]>]> = []
  for (const whenInactive of [undefined, 'bypass'] as const) {
    instruments.push(
      // The input's source a shared node, the output a voice node with no inner path from the input: the definition gives it no pair
      // (`bypassPairs`, ADR-0008 rule 14), so the plan has none to pass or refuse.
      [`a voice output fed from a shared node (${whenInactive ?? 'off'})`, patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'd', type: 'delay' }, { id: 'out', type: 'output' }], [use('u', 'own', whenInactive)], ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>u.in', 'u.out>out.in']), [own], { global: [], voice: ['port unpaired'], shared: [] }],
      // An inner path from a voice node to a shared one, the input's source a voice node no shared node reads: passed per stage part, the
      // voice part into the filter's output (a crossing point), the shared part from the boundary's target to the output.
      [`an inner path across the voice→shared boundary (${whenInactive ?? 'off'})`, patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'out', type: 'output' }], [use('u', 'across', whenInactive)], ['note.pitch>osc.param:pitch', 'osc.out>u.in', 'u.out>out.in']), [across], { global: [], voice: ['crossing paired'], shared: ['port paired'] }],
      // A global source (an LFO) into a use in the voice stage: read where its output is written.
      [`a global source into a voice use (${whenInactive ?? 'off'})`, patchOf([{ id: 'lfo', type: 'lfo' }, { id: 'out', type: 'output' }], [use('u', 'voiced', whenInactive)], ['lfo.out>u.in', 'u.out>out.in']), [voiced], { global: [], voice: ['port paired'], shared: [] }],
    )
  }
  it('leave the flat patch\'s plan whole: every stage\'s nodes, every buffer, the boundaries, the voice sum and the mix; nothing refused', () => {
    // Rewritten from the refill's refusals of the first two (I4b "Module uses as scopes": a pair with no inner path is refused in the
    // definition, a pair across stages is passed per stage part).
    for (const [label, patch, modules, points] of instruments) {
      const scoped = flattenScopes(patch, modules)
      const plain = compileInstrumentPlan(scoped.patch, { sampleRate: RATE })
      const withScopes = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
      for (const stage of ['global', 'voice', 'shared'] as const) expect(nodesOf(withScopes[stage]), `${label} ${stage}`).toEqual(nodesOf(plain[stage]))
      expect(withScopes.buffers, label).toEqual(plain.buffers)
      expect([withScopes.voiceSum, withScopes.mix, withScopes.boundaries], label).toEqual([plain.voiceSum, plain.mix, plain.boundaries])
      for (const stage of ['global', 'voice', 'shared'] as const) {
        const scope = withScopes[stage].scopes?.[0]
        expect(scope?.refused, `${label} ${stage}`).toBeUndefined()
        expect(scope?.points.map((point) => `${point.kind} ${point.paired ? 'paired' : 'unpaired'}`) ?? [], `${label} ${stage}`).toEqual(points[stage])
      }
    }
  })

  it('a module whose pair has no inner path gives none (ADR-0008 rule 14, `bypassPairs`), so the plan has none to refuse', () => {
    expect(bypassPairs(own, [own])).toEqual([])
    expect(bypassPairs(across, [across])).toEqual([{ input: 'in', output: 'out' }])
    expect(bypassPairs(voiced, [voiced])).toEqual([{ input: 'in', output: 'out' }])
  })

  it('in an insert graph, a pair whose source runs after its output\'s node: the order the flat patch\'s (a pair adds no wire of the sort)', () => {
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'osc', type: 'oscillator' }], [], [['in', 'g', 'in']], [['out', 'osc', 'out']])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain' }, { id: 'out', type: 'trackOut' }], [use('u', 'apart', 'bypass')], ['u.out>a.in', 'a.out>u.in', 'a.out>out.in'])
    const scoped = flattenScopes(patch, [apart])
    const plain = compileGraphPlan(scoped.patch, { sampleRate: RATE }, 1, 2)
    const withScopes = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    expect(nodesOf(withScopes.stage)).toEqual(nodesOf(plain.stage))
    expect(withScopes.buffers).toEqual(plain.buffers)
    // No inner path joins `in` to `out`: the definition gives no pair (ADR-0008 rule 14), so the plan refuses none.
    expect(scoped.scopes[0]!.bypass).toEqual([])
    expect(withScopes.stage.scopes?.[0]?.refused).toBeUndefined()
  })
})
