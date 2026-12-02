import { type InstrumentTrack, type ModuleDefinition, type Patch, type PatchTarget, addNode, connect, createModuleUse, createNode, editPatchAt, parseProject, patchAt, serializeProject, takesRoutesAt } from '@core'
import { beforeEach, describe, expect, it } from 'vitest'
import { useGraphViewStore } from '../graph-view-store'
import { useProjectStore } from '../project-store'
import { useRenameStore } from '../rename-store'
import { describeActions, nodeClipboard, runAction, type Subject } from '.'
import { fakeContext, loadDemo } from './test-support'

const project = () => useProjectStore.getState().project
const track = (name: string) => project().tracks.find((candidate) => candidate.name === name) as InstrumentTrack
const titles = (subject: Subject) => describeActions(subject, fakeContext()).map((item) => item.title)
const enabled = (subject: Subject, id: string) => describeActions(subject, fakeContext()).find((item) => item.id === id)?.enabled
const idOf = (name: string, type: string, graph: 'patch' | 'noteGraph' | 'fx' = 'patch') => track(name)[graph].nodes.find((node) => node.type === type)!.id
const nodes = (name: string, types: readonly string[], graph?: 'patch' | 'fx' | 'notes'): Subject => ({
  kind: 'nodes',
  target: { trackId: track(name).id, ...(graph && { graph }) },
  path: [],
  nodeIds: types.map((type) => idOf(name, type, graph === 'notes' ? 'noteGraph' : graph === 'fx' ? 'fx' : 'patch')),
})
const canvas = (name: string, graph?: 'patch' | 'fx' | 'notes', path: readonly string[] = []): Subject => ({ kind: 'canvas', target: { trackId: track(name).id, ...(graph && { graph }) }, path, at: { x: 400, y: 300 } })

beforeEach(() => {
  loadDemo()
  nodeClipboard.set(null)
  useRenameStore.getState().stop()
  useGraphViewStore.setState({ paths: {}, addRequest: null, moduleInterface: true })
})

describe('nodes', () => {
  it('offers what applies to the nodes', () => {
    expect(titles(nodes('Bass', ['filter', 'envelope']))).toEqual(['Switch off', 'Group into module', 'Copy', 'Cut', 'Duplicate', 'Delete'])
    // A graph's ends can be deleted, as with ×, but not copied.
    expect(titles(nodes('Bass', ['trackIn'], 'fx'))).toEqual(['Group into module', 'Delete'])
  })

  it('copies nodes with their wires into another instrument, not into effects', () => {
    runAction('nodes.copy', nodes('Bass', ['filter', 'envelope', 'gain']), fakeContext())
    expect(enabled(canvas('Bass', 'fx'), 'canvas.paste')).toBe(false)
    expect(enabled(canvas('Lead', 'notes'), 'canvas.paste')).toBe(false)
    const before = track('Lead').patch
    runAction('canvas.paste', canvas('Lead'), fakeContext())
    const after = track('Lead').patch
    expect(after.nodes.length).toBe(before.nodes.length + 3)
    const pasted = after.nodes.slice(-3)
    expect(Math.min(...pasted.map((node) => node.x))).toBe(400)
    const wires = (patch: typeof before, ids: Set<string>) => patch.connections.filter((wire) => ids.has(wire.from.node) && ids.has(wire.to.node)).length
    const bass = track('Bass').patch
    expect(wires(after, new Set(pasted.map((node) => node.id)))).toBe(wires(bass, new Set(['filter', 'envelope', 'gain'].map((type) => idOf('Bass', type)))))
    expect(useProjectStore.getState().history.past).toHaveLength(1)
  })

  it('cuts, duplicates and deletes', () => {
    const count = () => track('Bass').patch.nodes.length
    const start = count()
    runAction('nodes.duplicate', nodes('Bass', ['delay']), fakeContext())
    expect(count()).toBe(start + 1)
    expect(nodeClipboard.get()).toBeNull()
    const copy = track('Bass').patch.nodes.at(-1)!
    const original = track('Bass').patch.nodes.find((node) => node.id === idOf('Bass', 'delay'))!
    expect([copy.x - original.x, copy.y - original.y]).toEqual([32, 32])
    runAction('nodes.cut', nodes('Bass', ['filter']), fakeContext())
    expect(count()).toBe(start)
    expect(nodeClipboard.get()?.copied.nodes[0]?.type).toBe('filter')
    runAction('nodes.delete', { kind: 'nodes', target: { trackId: track('Bass').id }, path: [], nodeIds: [copy.id] }, fakeContext())
    expect(count()).toBe(start - 1)
  })

  it('groups into a module, opens it, and unlinks a use', () => {
    const bass = track('Bass').id
    runAction('nodes.group', nodes('Bass', ['filter', 'envelope']), fakeContext())
    const use = track('Bass').patch.nodes.find((node) => node.type === 'module')!
    const subject: Subject = { kind: 'nodes', target: { trackId: bass }, path: [], nodeIds: [use.id] }
    expect(titles(subject)).toEqual(['Open module', 'Switch off', 'Group into module', 'Unlink', 'Copy', 'Cut', 'Duplicate', 'Delete'])
    runAction('nodes.open-module', subject, fakeContext())
    expect(useGraphViewStore.getState().paths[`${bass}:patch`]).toEqual([use.moduleId])
    // The use it was opened from is kept, for the banner and the parts' states.
    expect(useGraphViewStore.getState().uses[`${bass}:patch`]).toEqual([use.id])
    // A module can't be pasted into itself.
    runAction('nodes.copy', subject, fakeContext())
    expect(enabled(canvas('Bass', undefined, [use.moduleId!]), 'canvas.paste')).toBe(false)
    expect(enabled(canvas('Lead'), 'canvas.paste')).toBe(true)
    runAction('nodes.unlink', subject, fakeContext())
    expect(track('Bass').patch.nodes.some((node) => node.type === 'module')).toBe(false)
  })

  it('edits the module open in the graph', () => {
    runAction('nodes.group', nodes('Bass', ['filter', 'envelope']), fakeContext())
    const moduleId = project().modules[0]!.id
    const inner = project().modules[0]!.patch.nodes.find((node) => node.type === 'filter')!
    runAction('nodes.delete', { kind: 'nodes', target: { trackId: track('Bass').id }, path: [moduleId], nodeIds: [inner.id] }, fakeContext())
    expect(project().modules[0]!.patch.nodes.some((node) => node.type === 'filter')).toBe(false)
  })

  it('renames controls, and bypasses note effects', () => {
    const lead = track('Lead').id
    const target: PatchTarget = { trackId: lead }
    const knob = createNode('control', 0, 0)
    const transpose = createNode('transpose', 0, 0)
    useProjectStore.getState().resetProject(editPatchAt(editPatchAt(project(), target, (patch) => addNode(patch, knob)), { trackId: lead, graph: 'notes' }, (patch) => addNode(patch, transpose)))
    const control: Subject = { kind: 'nodes', target, path: [], nodeIds: [knob.id] }
    expect(titles(control)).toContain('Rename')
    expect(titles(nodes('Lead', ['filter']))).not.toContain('Rename')
    runAction('nodes.rename', control, fakeContext({ origin: 'instrument' }))
    expect(useRenameStore.getState().renaming?.subject).toEqual(control)
    const effect: Subject = { kind: 'nodes', target: { trackId: lead, graph: 'notes' }, path: [], nodeIds: [transpose.id] }
    runAction('nodes.bypass', effect, fakeContext())
    expect(titles(effect)).toContain('Unbypass')
    // A sound node with bypass pairs offers it too (I4b step 3), and a selection with a node that has none does not.
    expect(titles(nodes('Lead', ['filter']))).toContain('Bypass')
    expect(titles(nodes('Lead', ['envelope']))).not.toContain('Bypass')
    expect(titles(nodes('Lead', ['filter', 'envelope']))).not.toContain('Bypass')
    // Bypass is `whenInactive` with the switch off (ADR-0008 rule 2); unbypass switches it on and keeps the choice.
    const bypassed = () => (project().tracks.find((candidate) => candidate.id === lead) as InstrumentTrack).noteGraph.nodes.find((node) => node.id === transpose.id)!
    expect([bypassed().whenInactive, bypassed().params.active]).toEqual(['bypass', 0])
    runAction('nodes.bypass', effect, fakeContext())
    expect([bypassed().whenInactive, bypassed().params.active]).toEqual(['bypass', 1])
    expect(titles(effect)).toContain('Bypass')
  })
})

describe('the power action', () => {
  const stored = (name: string, type: string) => track(name).patch.nodes.find((node) => node.type === type)!
  const targets = (name: string, types: readonly string[]) => nodes(name, types)

  it('is offered where every selected node has an active switch, not on a control, a math node or an end of a graph', () => {
    expect(titles(targets('Lead', ['filter']))).toContain('Switch off')
    expect(titles(targets('Lead', ['filter', 'envelope']))).toContain('Switch off')
    expect(titles(targets('Lead', ['output']))).not.toContain('Switch off')
    const knob = createNode('control', 0, 0)
    const math = createNode('add', 0, 0)
    const lead = track('Lead').id
    useProjectStore.getState().resetProject(editPatchAt(project(), { trackId: lead }, (patch) => addNode(addNode(patch, knob), math)))
    for (const node of [knob, math]) {
      const subject: Subject = { kind: 'nodes', target: { trackId: lead }, path: [], nodeIds: [node.id] }
      expect(titles(subject)).not.toContain('Switch off')
      expect(titles(subject)).not.toContain('Switch on')
    }
  })

  it('switches the selection off, then on, and each step is one undo', () => {
    const subject = targets('Lead', ['filter'])
    runAction('nodes.power', subject, fakeContext())
    expect(stored('Lead', 'filter').params.active).toBe(0)
    expect(titles(subject)).toContain('Switch on')
    runAction('nodes.power', subject, fakeContext())
    expect(stored('Lead', 'filter').params.active).toBe(1)
    useProjectStore.getState().undo()
    expect(stored('Lead', 'filter').params.active).toBe(0)
    useProjectStore.getState().undo()
    expect(stored('Lead', 'filter').params.active).toBeUndefined()
  })

  it('switches a bypassed node on, and a mixed selection off', () => {
    const subject = targets('Lead', ['filter', 'envelope'])
    runAction('nodes.bypass', targets('Lead', ['filter']), fakeContext())
    expect(stored('Lead', 'filter').whenInactive).toBe('bypass')
    runAction('nodes.power', targets('Lead', ['filter']), fakeContext())
    expect(stored('Lead', 'filter').params.active).toBe(1)
    runAction('nodes.power', subject, fakeContext())
    expect([stored('Lead', 'filter').params.active, stored('Lead', 'envelope').params.active]).toEqual([0, 0])
  })
})

describe('a wire on a part\'s active socket', () => {
  const lfo = createNode('lfo', 0, 0)
  const wired = () => {
    const lead = track('Lead').id
    useProjectStore.getState().resetProject(editPatchAt(project(), { trackId: lead }, (patch) => connect(addNode(patch, lfo), { node: lfo.id, port: 'out' }, { node: idOf('Lead', 'filter'), port: 'param:active' })))
  }
  const filter = () => track('Lead').patch.nodes.find((node) => node.type === 'filter')!

  it('takes the power action away, so the stored switch is not edited under it', () => {
    wired()
    expect(titles(nodes('Lead', ['filter']))).not.toContain('Switch off')
    expect(titles(nodes('Lead', ['filter', 'envelope']))).not.toContain('Switch off')
    expect(enabled(nodes('Lead', ['filter']), 'nodes.power')).toBeUndefined()
  })

  it('makes bypass set and clear only whenInactive, and says so', () => {
    wired()
    const subject = nodes('Lead', ['filter'])
    expect(titles(subject)).toContain('Bypass when off')
    runAction('nodes.bypass', subject, fakeContext())
    expect([filter().whenInactive, filter().params.active]).toEqual(['bypass', undefined])
    expect(titles(subject)).toContain('Stop bypassing when off')
    runAction('nodes.bypass', subject, fakeContext())
    expect([filter().whenInactive, filter().params.active]).toEqual([undefined, undefined])
  })
})

describe('a route and a note graph', () => {
  /** A module of a control routed into a Transpose, as a file may hold it (the patcher draws a binding there: the module takes no route). */
  const routedModule = (): ModuleDefinition => {
    const patch = connect(
      [{ ...createNode('control', 0, 0), id: 'k' }, { ...createNode('transpose', 0, 0), id: 't' }].reduce(addNode, { nodes: [], connections: [] }),
      { node: 'k', port: 'out' },
      { node: 't', port: 'param:semitones' },
      { id: 'route', role: 'route', depth: 0.5 },
    )
    return { id: 'routed', name: 'Routed', patch, inputs: [], outputs: [], knobs: [] }
  }
  const lead = () => track('Lead')
  const noteTarget = (): PatchTarget => ({ trackId: lead().id, graph: 'notes' })
  const withUse = (): string => {
    const module = routedModule(), use = { ...createModuleUse(module, 0, 0), id: 'use' }
    useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [module] }, noteTarget(), (patch) => addNode(patch, use)))
    return use.id
  }
  const noParams = (patch: { connections: readonly { to: { port: string } }[] }) => patch.connections.filter((wire) => wire.to.port.startsWith('param:'))
  const reloads = () => {
    const result = parseProject(serializeProject(project()))
    // (The test project's Kick clip has a sample the file does not hold: that warning is not about wires.)
    expect(result.ok && result.warnings.filter((warning) => /connection/.test(warning))).toEqual([])
    expect(result.ok && result.project.modules[0]!.patch.connections.map((wire) => wire.role)).toContain('route')
  }

  it('is left out when a module use is unlinked in a note graph', () => {
    const use = withUse()
    runAction('nodes.unlink', { kind: 'nodes', target: noteTarget(), path: [], nodeIds: [use] }, fakeContext())
    expect(lead().noteGraph.nodes.some((node) => node.type === 'module')).toBe(false)
    expect(lead().noteGraph.nodes.some((node) => node.type === 'transpose')).toBe(true)
    // No route and no binding in its place: the note graph has no wire into a parameter.
    expect(noParams(lead().noteGraph)).toEqual([])
    expect(project().modules[0]!.patch.connections.map((wire) => wire.role)).toEqual(['route'])
    reloads()
  })

  it('is left out when nodes copied from inside the module are pasted into a note graph', () => {
    withUse()
    const inside: Subject = { kind: 'nodes', target: noteTarget(), path: ['routed'], nodeIds: ['k', 't'] }
    runAction('nodes.copy', inside, fakeContext())
    expect(nodeClipboard.get()?.copied.connections.map((wire) => wire.role)).toEqual(['route'])
    runAction('canvas.paste', { kind: 'canvas', target: noteTarget(), path: [], at: { x: 10, y: 10 } }, fakeContext())
    expect(lead().noteGraph.nodes.filter((node) => node.type === 'transpose' || node.type === 'control')).toHaveLength(2)
    expect(lead().noteGraph.connections.some((wire) => wire.role === 'route')).toBe(false)
    expect(noParams(lead().noteGraph)).toEqual([])
    reloads()
    // Pasted into the module, a note module (it holds a Transpose) that takes no route either (ADR-0004 rule 8), it leaves the
    // route behind too; the module keeps the one it had.
    runAction('canvas.paste', { kind: 'canvas', target: noteTarget(), path: ['routed'], at: { x: 10, y: 10 } }, fakeContext())
    expect(project().modules[0]!.patch.nodes).toHaveLength(4)
    expect(project().modules[0]!.patch.connections.map((wire) => wire.id)).toEqual(['route'])
  })

  const empty: Patch = { nodes: [], connections: [] }
  /** A multiply routed into a smooth's time, as the patcher draws it in a graph of sound: controls and math only. */
  const routedMath = (patch: Patch) =>
    connect(
      [{ ...createNode('multiply', 0, 0), id: 'mul' }, { ...createNode('smooth', 0, 0), id: 'sm' }].reduce(addNode, patch),
      { node: 'mul', port: 'out' },
      { node: 'sm', port: 'param:time' },
      { id: 'r', role: 'route', depth: 0.5 },
    )
  const constant = addNode(empty, { ...createNode('constant', 0, 0), id: 'c' })
  /** A note module: a Transpose makes it one, whatever else it holds. */
  const noteNodes = addNode(constant, { ...createNode('transpose', 0, 0), id: 't' })
  const module = (id: string, patch: Patch): ModuleDefinition => ({ id, name: id, patch, inputs: [], outputs: [], knobs: [] })
  const bass = (): PatchTarget => ({ trackId: track('Bass').id })
  const routesIn = (patch: Patch) => patch.connections.filter((wire) => wire.role === 'route').map((wire) => wire.id)
  const inside = (id: string) => patchAt(project(), { moduleId: id })!

  describe('inside a module of controls and math only, which takes routes like a module of sound', () => {
    it('a paste keeps the routes', () => {
      useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [module('math', constant)] }, bass(), routedMath))
      expect(takesRoutesAt(project(), { moduleId: 'math' }, inside('math'))).toBe(true)
      runAction('nodes.copy', { kind: 'nodes', target: bass(), path: [], nodeIds: ['mul', 'sm'] }, fakeContext())
      runAction('canvas.paste', { kind: 'canvas', target: bass(), path: ['math'], at: { x: 10, y: 10 } }, fakeContext())
      expect(inside('math').nodes.map((node) => node.type).sort()).toEqual(['constant', 'multiply', 'smooth'])
      expect(routesIn(inside('math'))).toHaveLength(1)
    })

    it('a duplicate inside it keeps the routes', () => {
      useProjectStore.getState().resetProject({ ...project(), modules: [module('math', routedMath(constant))] })
      runAction('nodes.duplicate', { kind: 'nodes', target: bass(), path: ['math'], nodeIds: ['mul', 'sm'] }, fakeContext())
      expect(inside('math').nodes.filter((node) => node.type === 'smooth')).toHaveLength(2)
      expect(routesIn(inside('math'))).toHaveLength(2)
    })

    it('unlinking a use inside it keeps the routes the copy brings, through a second level too', () => {
      const inner = module('inner', routedMath(empty))
      const innerUse = { ...createModuleUse(inner, 0, 0), id: 'innerUse' }
      // A chain of its own route and a use of another module that holds one: unlinking brings the first level in, and the
      // second stays a use, its route in its own definition.
      const chain = module('chain', addNode(routedMath(empty), innerUse))
      const outer = module('math', addNode(constant, { ...createModuleUse(chain, 0, 0), id: 'use' }))
      useProjectStore.getState().resetProject({ ...project(), modules: [inner, chain, outer] })
      runAction('nodes.unlink', { kind: 'nodes', target: bass(), path: ['math'], nodeIds: ['use'] }, fakeContext())
      expect(inside('math').nodes.map((node) => node.type).sort()).toEqual(['constant', 'module', 'multiply', 'smooth'])
      expect(routesIn(inside('math'))).toHaveLength(1)
      expect(routesIn(inside('chain'))).toEqual(['r'])
      // Unlinked again, the second level's route comes in as well.
      const nested = inside('math').nodes.find((node) => node.type === 'module')!.id
      runAction('nodes.unlink', { kind: 'nodes', target: bass(), path: ['math'], nodeIds: [nested] }, fakeContext())
      expect(routesIn(inside('math'))).toHaveLength(2)
      expect(routesIn(inside('inner'))).toEqual(['r'])
    })
  })

  describe('inside a note module, which takes no route', () => {
    it('a paste leaves the routes behind, and the nodes come in', () => {
      useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [module('notes', noteNodes)] }, bass(), routedMath))
      expect(takesRoutesAt(project(), { moduleId: 'notes' }, inside('notes'))).toBe(false)
      runAction('nodes.copy', { kind: 'nodes', target: bass(), path: [], nodeIds: ['mul', 'sm'] }, fakeContext())
      expect(nodeClipboard.get()?.copied.connections.map((wire) => wire.role)).toEqual(['route'])
      runAction('canvas.paste', { kind: 'canvas', target: bass(), path: ['notes'], at: { x: 10, y: 10 } }, fakeContext())
      expect(inside('notes').nodes.map((node) => node.type).sort()).toEqual(['constant', 'multiply', 'smooth', 'transpose'])
      expect(routesIn(inside('notes'))).toEqual([])
      // The same nodes pasted where routes are taken keep theirs.
      runAction('canvas.paste', { kind: 'canvas', target: bass(), path: [], at: { x: 10, y: 10 } }, fakeContext())
      expect(routesIn(track('Bass').patch)).toHaveLength(2)
    })

    it('a paste that brings a note node into a module of controls and math only leaves its routes behind: the module becomes a note module', () => {
      useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [module('math', constant)] }, bass(), (patch) => addNode(routedMath(patch), { ...createNode('transpose', 0, 0), id: 't' })))
      runAction('nodes.copy', { kind: 'nodes', target: bass(), path: [], nodeIds: ['mul', 'sm', 't'] }, fakeContext())
      runAction('canvas.paste', { kind: 'canvas', target: bass(), path: ['math'], at: { x: 10, y: 10 } }, fakeContext())
      expect(inside('math').nodes.map((node) => node.type).sort()).toEqual(['constant', 'multiply', 'smooth', 'transpose'])
      expect(routesIn(inside('math'))).toEqual([])
    })

    it('a duplicate inside it leaves the routes behind; a route already there stays', () => {
      useProjectStore.getState().resetProject({ ...project(), modules: [module('notes', routedMath(noteNodes))] })
      runAction('nodes.duplicate', { kind: 'nodes', target: bass(), path: ['notes'], nodeIds: ['mul', 'sm'] }, fakeContext())
      expect(inside('notes').nodes.filter((node) => node.type === 'smooth')).toHaveLength(2)
      expect(routesIn(inside('notes'))).toEqual(['r'])
    })

    it('unlinking a use inside it leaves out the routes the copy brings; where routes are taken it keeps them', () => {
      const chain = module('chain', routedMath(empty))
      const use = { ...createModuleUse(chain, 0, 0), id: 'use' }
      const outer = module('notes', addNode(noteNodes, use))
      useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [chain, outer] }, bass(), (patch) => addNode(patch, { ...use, id: 'bassUse' })))
      expect(takesRoutesAt(project(), { moduleId: 'notes' }, inside('notes'))).toBe(false)
      runAction('nodes.unlink', { kind: 'nodes', target: bass(), path: ['notes'], nodeIds: ['use'] }, fakeContext())
      expect(inside('notes').nodes.map((node) => node.type).sort()).toEqual(['constant', 'multiply', 'smooth', 'transpose'])
      expect(routesIn(inside('notes'))).toEqual([])
      expect(routesIn(inside('chain'))).toEqual(['r'])
      runAction('nodes.unlink', { kind: 'nodes', target: bass(), path: [], nodeIds: ['bassUse'] }, fakeContext())
      expect(routesIn(track('Bass').patch)).toHaveLength(1)
    })
  })

  it('unlinking a module of controls and math only in a note graph leaves its routes behind, a second level\'s with its own definition', () => {
    const inner = module('inner', routedMath(empty))
    const chain = module('chain', addNode(routedMath(empty), { ...createModuleUse(inner, 0, 0), id: 'innerUse' }))
    const use = { ...createModuleUse(chain, 0, 0), id: 'use' }
    useProjectStore.getState().resetProject(editPatchAt({ ...project(), modules: [inner, chain] }, noteTarget(), (patch) => addNode(patch, use)))
    runAction('nodes.unlink', { kind: 'nodes', target: noteTarget(), path: [], nodeIds: ['use'] }, fakeContext())
    expect(lead().noteGraph.nodes.filter((node) => ['multiply', 'smooth', 'module'].includes(node.type))).toHaveLength(3)
    expect(routesIn(lead().noteGraph)).toEqual([])
    expect(routesIn(inside('chain'))).toEqual(['r'])
    expect(routesIn(inside('inner'))).toEqual(['r'])
  })
})

describe('canvas', () => {
  it('asks the graph editor for the node picker at the point', () => {
    // The demo has a sample (Kick), so an instrument's canvas offers a sampler.
    expect(titles(canvas('Bass'))).toEqual(['Add node…', 'Add sampler', 'Paste'])
    runAction('canvas.add-node', canvas('Bass', 'fx'), fakeContext())
    expect(useGraphViewStore.getState().addRequest).toEqual({ graph: `${track('Bass').id}:fx`, at: { x: 400, y: 300 } })
  })
})

describe('module', () => {
  it('toggles the interface, and deletes only when unused', () => {
    runAction('nodes.group', nodes('Bass', ['filter', 'envelope']), fakeContext())
    const module: Subject = { kind: 'module', moduleId: project().modules[0]!.id }
    expect(titles(module)).toEqual(['Rename', 'Hide interface', 'Delete — remove or unlink every use first'])
    runAction('module.toggle-interface', module, fakeContext())
    expect(useGraphViewStore.getState().moduleInterface).toBe(false)
    runAction('module.delete', module, fakeContext())
    expect(project().modules).toHaveLength(1)
    const use = track('Bass').patch.nodes.find((node) => node.type === 'module')!
    runAction('nodes.unlink', { kind: 'nodes', target: { trackId: track('Bass').id }, path: [], nodeIds: [use.id] }, fakeContext())
    expect(enabled(module, 'module.delete')).toBe(true)
    runAction('module.delete', module, fakeContext())
    expect(project().modules).toHaveLength(0)
  })
})
