import { describe, expect, it } from 'vitest'
import { exampleProjects, loadFactoryModule } from '../examples'
import { parseProject, serializeProject } from '../persistence'
import { createEmptyProject } from '../project'
import { createDemoProject } from '../examples'
import { flattenScopes } from './flatten'
import { createModuleUse } from './group-module'
import type { ModuleBypassPair, ModuleDefinition, ModuleLibrary } from './module-types'
import { addBypassPair, bypassRows, removeBypassPair } from './bypass-edit'
import { bypassPairs, describeNode } from './node-shape'
import { noteGraphFrom } from './note-graph-builder'
import type { Patch } from './types'

/*
 * ADR-0008 rule 14's two rules as `bypassPairs` gives them (I4b step 4): a pair, declared or default, needs an inner path from the
 * input's inner end (a signal input, not a parameter socket) to the node writing the output, and output ports on one inner output pair
 * alike. Worked out on the flat form: through the uses inside the module, a port of an inner use resolved to the node inside it.
 */

/** A module of `nodes` and `wires` (`from.port>to.port`), its ports `[id, node, port]`, with `bypass` declared when given. */
const moduleOf = (
  id: string,
  nodes: Array<{ id: string; type: string; moduleId?: string }>,
  wires: string[],
  inputs: Array<[string, string, string]>,
  outputs: Array<[string, string, string]>,
  bypass?: ModuleBypassPair[],
): ModuleDefinition => {
  const plain = noteGraphFrom(
    nodes.filter((node) => node.type !== 'module'),
    [],
  )
  const uses = nodes.filter((node) => node.type === 'module').map((node) => ({ id: node.id, type: 'module', moduleId: node.moduleId, x: 0, y: 0, params: {} }))
  const connections = wires.map((wire, at) => {
    const [from, to] = wire.split('>') as [string, string]
    const split = (end: string) => ({ node: end.slice(0, end.indexOf('.')), port: end.slice(end.indexOf('.') + 1) })
    return { id: `w${at}`, from: split(from), to: split(to) }
  })
  const patch: Patch = { nodes: [...plain.nodes, ...uses], connections }
  return {
    id,
    name: id,
    patch,
    inputs: inputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    outputs: outputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    knobs: [],
    ...(bypass === undefined ? {} : { bypass }),
  }
}

const pair = (input: string, output: string): ModuleBypassPair => ({ input, output })

/** Whether a use of `definition` offers bypass in the patcher. */
const offers = (definition: ModuleDefinition, modules: ModuleLibrary): boolean => describeNode({ ...createModuleUse(definition, 0, 0), id: 'u' }, modules)?.bypassable === true

describe('a pair needs an inner path', () => {
  it('a declared pair with no inner path is not given; wiring one gives it', () => {
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], [], [['in', 'g', 'in']], [['out', 'f', 'out']], [pair('in', 'out')])
    expect(bypassPairs(apart, [apart])).toEqual([])
    const joined = { ...apart, patch: noteGraphFrom([{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], ['g.out>f.in']) }
    expect(bypassPairs(joined, [joined])).toEqual([pair('in', 'out')])
  })

  it('a path the wrong way round is no path: wires run from the input to the output', () => {
    const backwards = moduleOf('back', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], ['f.out>g.in'], [['in', 'g', 'in']], [['out', 'f', 'out']], [pair('in', 'out')])
    expect(bypassPairs(backwards, [backwards])).toEqual([])
  })

  it('a default pair whose input is a parameter socket is not given, even on one node', () => {
    // A pitch input into an oscillator's `param:pitch`, its audio output: one input and one output, both signals, one node.
    const tone = moduleOf('tone', [{ id: 'osc', type: 'oscillator' }], [], [['pitch', 'osc', 'param:pitch']], [['out', 'osc', 'out']])
    expect(bypassPairs(tone, [tone])).toEqual([])
    expect(offers(tone, [tone])).toBe(false)
    // Declared (the sanitizer keeps it: a socket travels as audio), it is still no pair: the path starts at a signal input.
    const declared = { ...tone, bypass: [pair('pitch', 'out')] }
    expect(bypassPairs(declared, [declared])).toEqual([])
    // A gain's level socket with a wire on to a filter: the path starts at the socket, so none.
    const level = moduleOf('level', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], ['g.out>f.in'], [['level', 'g', 'param:gain']], [['out', 'f', 'out']], [pair('level', 'out')])
    expect(bypassPairs(level, [level])).toEqual([])
  })

  it('a path broken by a parameter socket is no path (the Organ\'s shape: a pitch through a math node into the oscillators\' pitch)', () => {
    const organ = moduleOf(
      'organ',
      [{ id: 'pitch', type: 'add' }, { id: 'osc', type: 'oscillator' }, { id: 'sum', type: 'gain' }],
      ['pitch.out>osc.param:pitch', 'osc.out>sum.in'],
      [['pitch', 'pitch', 'a']],
      [['out', 'sum', 'out']],
    )
    expect(bypassPairs(organ, [organ])).toEqual([])
    // The same graph with the pitch into the oscillator's signal input (a wire into a signal input, a math node's output on it) joins.
    const through = { ...organ, patch: noteGraphFrom([{ id: 'pitch', type: 'add' }, { id: 'g', type: 'gain' }, { id: 'sum', type: 'gain' }], ['pitch.out>g.in', 'g.out>sum.in']) }
    expect(bypassPairs(through, [through])).toEqual([pair('pitch', 'out')])
  })

  it('a route is no signal wire', () => {
    const routed: ModuleDefinition = {
      ...moduleOf('routed', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], [], [['in', 'g', 'in']], [['out', 'f', 'out']], [pair('in', 'out')]),
    }
    const withRoute = { ...routed, patch: { ...routed.patch, connections: [{ id: 'r', from: { node: 'g', port: 'out' }, to: { node: 'f', port: 'in' }, role: 'route' as const, depth: 0.5 }] } }
    expect(bypassPairs(withRoute, [withRoute])).toEqual([])
  })

  it('one node that is both ends counts', () => {
    const filter = moduleOf('filter', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'in']], [['out', 'f', 'out']])
    expect(bypassPairs(filter, [filter])).toEqual([pair('in', 'out')])
    expect(offers(filter, [filter])).toBe(true)
  })

  it('a path through a nested use counts, and depends on the inner module\'s definition', () => {
    const inner = moduleOf('inner', [{ id: 'f', type: 'filter' }, { id: 'd', type: 'delay' }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
    const outer = moduleOf('outer', [{ id: 'g', type: 'gain' }, { id: 'u', type: 'module', moduleId: 'inner' }, { id: 'h', type: 'gain' }], ['g.out>u.in', 'u.out>h.in'], [['in', 'g', 'in']], [['out', 'h', 'out']])
    expect(bypassPairs(outer, [inner, outer])).toEqual([pair('in', 'out')])
    // The inner module's own wire gone: the outer's file is the same, its pair no longer holds.
    const cut = { ...inner, patch: { ...inner.patch, connections: [] } }
    expect(bypassPairs(outer, [cut, outer])).toEqual([])
    expect(offers(outer, [inner, outer])).toBe(true)
    expect(offers(outer, [cut, outer])).toBe(false)
  })

  it('ports that are ports of an inner use resolve to the node inside it, two levels down', () => {
    const leaf = moduleOf('leaf', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'in']], [['out', 'f', 'out']])
    const mid = moduleOf('mid', [{ id: 'l', type: 'module', moduleId: 'leaf' }], [], [['in', 'l', 'in']], [['out', 'l', 'out']])
    const top = moduleOf('top', [{ id: 'm', type: 'module', moduleId: 'mid' }], [], [['in', 'm', 'in']], [['out', 'm', 'out']])
    const library = [leaf, mid, top]
    expect(bypassPairs(top, library)).toEqual([pair('in', 'out')])
    // An inner use's input that exposes a parameter socket is a socket at its inner end.
    const socket = moduleOf('socket', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'param:cutoff']], [['out', 'f', 'out']])
    const wrap = moduleOf('wrap', [{ id: 's', type: 'module', moduleId: 'socket' }], [], [['in', 's', 'in']], [['out', 's', 'out']])
    expect(bypassPairs(wrap, [socket, wrap])).toEqual([])
  })

  it('a wire into an inner use\'s parameter socket port breaks the path there', () => {
    const shaped = moduleOf('shaped', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'in'], ['cut', 'f', 'param:cutoff']], [['out', 'f', 'out']])
    const host = moduleOf('host', [{ id: 'g', type: 'gain' }, { id: 's', type: 'module', moduleId: 'shaped' }], ['g.out>s.cut'], [['in', 'g', 'in']], [['out', 's', 'out']], [pair('in', 'out')])
    expect(bypassPairs(host, [shaped, host])).toEqual([])
    const signal = { ...host, patch: { ...host.patch, connections: [{ id: 'w', from: { node: 'g', port: 'out' }, to: { node: 's', port: 'in' } }] } }
    expect(bypassPairs(signal, [shaped, signal])).toEqual([pair('in', 'out')])
  })
})

describe('ports on one inner output pair alike', () => {
  /** A filter `f` fed by a gain `g`, with a second gain `h` of its own; `out` and `tap` on the filter's output. */
  const shared = (bypass: ModuleBypassPair[]): ModuleDefinition =>
    moduleOf(
      'shared',
      [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }, { id: 'h', type: 'gain' }],
      ['g.out>f.in'],
      [['in', 'f', 'in'], ['side', 'g', 'in'], ['own', 'h', 'in']],
      [['out', 'f', 'out'], ['tap', 'f', 'out'], ['hOut', 'h', 'out']],
      bypass,
    )

  it('one paired and one not: neither port\'s pair is given, the rest stand', () => {
    const definition = shared([pair('in', 'out'), pair('own', 'hOut')])
    expect(bypassPairs(definition, [definition])).toEqual([pair('own', 'hOut')])
    const only = shared([pair('in', 'out')])
    expect(bypassPairs(only, [only])).toEqual([])
    expect(offers(only, [only])).toBe(false)
  })

  it('both paired with the same input keep theirs', () => {
    const definition = shared([pair('in', 'out'), pair('in', 'tap')])
    expect(bypassPairs(definition, [definition])).toEqual([pair('in', 'out'), pair('in', 'tap')])
  })

  it('paired with different inputs give none, each pair having its path', () => {
    const definition = shared([pair('in', 'out'), pair('side', 'tap')])
    expect(bypassPairs(definition, [definition])).toEqual([])
  })

  it('a pair refused for want of a path pairs its port as unpaired', () => {
    // `own` has no path to the filter: the declared `own`→`tap` is not given, so `tap` reads as unpaired beside `out`.
    const definition = shared([pair('in', 'out'), pair('own', 'tap')])
    expect(bypassPairs(definition, [definition])).toEqual([])
    // Both pairs without a path: nothing is given and nothing differs.
    const none = shared([pair('own', 'out'), pair('own', 'tap')])
    expect(bypassPairs(none, [none])).toEqual([])
  })

  it('an inner end shared through an inner use is found', () => {
    // The inner module exposes the filter's output twice; the outer exposes both of its ports.
    const twice = moduleOf('twice', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'in']], [['a', 'f', 'out'], ['b', 'f', 'out']], [pair('in', 'a'), pair('in', 'b')])
    const one = moduleOf('one', [{ id: 'u', type: 'module', moduleId: 'twice' }], [], [['in', 'u', 'in']], [['x', 'u', 'a'], ['y', 'u', 'b']], [pair('in', 'x')])
    expect(bypassPairs(one, [twice, one])).toEqual([])
    const both = { ...one, bypass: [pair('in', 'x'), pair('in', 'y')] }
    expect(bypassPairs(both, [twice, both])).toEqual([pair('in', 'x'), pair('in', 'y')])
    // The inner module itself pairs both alike.
    expect(bypassPairs(twice, [twice])).toEqual([pair('in', 'a'), pair('in', 'b')])
  })

  it('flattenScopes carries the pairs bypassPairs gives', () => {
    const only = shared([pair('in', 'out'), pair('own', 'hOut')])
    const patch: Patch = { nodes: [{ ...createModuleUse(only, 0, 0), id: 'u' }], connections: [] }
    expect(flattenScopes(patch, [only]).scopes[0]!.bypass).toEqual([pair('own', 'hOut')])
  })
})

describe('note modules: the two rules along note wires (I4b step 5)', () => {
  it('a default pair needs an inner path along note wires, the right way round; one node that is both ends counts', () => {
    const layer = moduleOf('layer', [{ id: 'ch', type: 'chord' }, { id: 'arp', type: 'arpeggiator' }], ['ch.out>arp.in'], [['in', 'ch', 'in']], [['out', 'arp', 'out']])
    expect(bypassPairs(layer, [layer])).toEqual([pair('in', 'out')])
    expect(offers(layer, [layer])).toBe(true)
    const apart = moduleOf('apart', [{ id: 'ch', type: 'chord' }, { id: 'arp', type: 'arpeggiator' }], [], [['in', 'ch', 'in']], [['out', 'arp', 'out']])
    expect(bypassPairs(apart, [apart])).toEqual([])
    expect(offers(apart, [apart])).toBe(false)
    const backwards = moduleOf('back', [{ id: 'ch', type: 'chord' }, { id: 'arp', type: 'arpeggiator' }], ['arp.out>ch.in'], [['in', 'ch', 'in']], [['out', 'arp', 'out']], [pair('in', 'out')])
    expect(bypassPairs(backwards, [backwards])).toEqual([])
    const one = moduleOf('one', [{ id: 'e', type: 'echo' }], [], [['in', 'e', 'in']], [['out', 'e', 'out']])
    expect(bypassPairs(one, [one])).toEqual([pair('in', 'out')])
  })

  it('an input at a note node\'s parameter socket is no notes input: no default pair, and a declared one has no path', () => {
    // A notes input and a socket input: two inputs, so no default pair; the declared pair from the socket is not given.
    const shifted = moduleOf('shifted', [{ id: 't', type: 'transpose' }], [], [['in', 't', 'in'], ['shift', 't', 'param:semitones']], [['out', 't', 'out']], [pair('shift', 'out')])
    expect(bypassPairs(shifted, [shifted])).toEqual([])
    expect(bypassPairs({ ...shifted, bypass: [pair('in', 'out')] }, [shifted])).toEqual([pair('in', 'out')])
  })

  it('a path through a nested note use counts, and the outputs of a split are two inner outputs, each paired alone', () => {
    const inner = moduleOf('inner', [{ id: 'arp', type: 'arpeggiator' }], [], [['in', 'arp', 'in']], [['out', 'arp', 'out']])
    const outer = moduleOf('outer', [{ id: 'ch', type: 'chord' }, { id: 'u', type: 'module', moduleId: 'inner' }], ['ch.out>u.in'], [['in', 'ch', 'in']], [['out', 'u', 'out']])
    expect(bypassPairs(outer, [inner, outer])).toEqual([pair('in', 'out')])
    const split = moduleOf('split', [{ id: 's', type: 'rangeSplit' }], [], [['in', 's', 'in']], [['low', 's', 'inside'], ['high', 's', 'outside']], [pair('in', 'low'), pair('in', 'high')])
    expect(bypassPairs(split, [split])).toEqual([pair('in', 'low'), pair('in', 'high')])
    // Paired on one only: the other output, another inner output, stays unpaired and the pair holds.
    const lowOnly = { ...split, bypass: [pair('in', 'low')] }
    expect(bypassPairs(lowOnly, [lowOnly])).toEqual([pair('in', 'low')])
  })

  it('ports on one inner output pair alike: two outputs on the arpeggiator\'s, one paired and one not, give neither', () => {
    const twice = (bypass: ModuleBypassPair[]) =>
      moduleOf('twice', [{ id: 'ch', type: 'chord' }, { id: 'arp', type: 'arpeggiator' }], ['ch.out>arp.in'], [['in', 'ch', 'in']], [['a', 'arp', 'out'], ['b', 'arp', 'out']], bypass)
    const one = twice([pair('in', 'a')])
    expect(bypassPairs(one, [one])).toEqual([])
    expect(offers(one, [one])).toBe(false)
    const both = twice([pair('in', 'a'), pair('in', 'b')])
    expect(bypassPairs(both, [both])).toEqual([pair('in', 'a'), pair('in', 'b')])
  })

  it('flattenScopes carries a note use\'s pairs as bypassPairs gives them', () => {
    const layer = moduleOf('layer', [{ id: 'ch', type: 'chord' }, { id: 'arp', type: 'arpeggiator' }], ['ch.out>arp.in'], [['in', 'ch', 'in']], [['out', 'arp', 'out']])
    const patch: Patch = { nodes: [{ ...createModuleUse(layer, 0, 0), id: 'u' }], connections: [] }
    const [scope] = flattenScopes(patch, [layer]).scopes
    expect(scope!.bypass).toEqual([pair('in', 'out')])
    expect([scope!.inputs[0]!.inner, scope!.outputs[0]!.inner]).toEqual([{ node: 'u/ch', port: 'in' }, { node: 'u/arp', port: 'out' }])
  })
})

describe('the file keeps what was declared', () => {
  it('a declared pair with no inner path survives the sanitizer; only bypassPairs leaves it out', () => {
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], [], [['g:in', 'g', 'in']], [['f:out', 'f', 'out']], [pair('g:in', 'f:out')])
    const loaded = parseProject(serializeProject({ ...createEmptyProject(), modules: [apart] }))
    if (!loaded.ok) throw new Error(loaded.error)
    const [read] = loaded.project.modules
    expect(read!.bypass).toEqual([pair('g:in', 'f:out')])
    expect(loaded.warnings.filter((warning) => warning.includes('bypass'))).toEqual([])
    expect(bypassPairs(read!, loaded.project.modules)).toEqual([])
  })
})

describe('the shipped modules', () => {
  /** Every module the content ships: the examples', the demo's, the Starters', and those the Factory catalog's assets carry. */
  const shipped = async (): Promise<Array<[ModuleDefinition, ModuleLibrary]>> => {
    const factory = await loadFactoryModule()
    const libraries: ModuleLibrary[] = [...exampleProjects.map((example) => example.create().modules), createDemoProject().modules, factory.createStarters().modules]
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value !== null && typeof value === 'object') {
        for (const [key, entry] of Object.entries(value)) {
          if (key === 'modules' && Array.isArray(entry)) libraries.push(entry as ModuleLibrary)
          else walk(entry)
        }
      }
    }
    walk(factory.createFactoryCatalog())
    return libraries.flatMap((library) => library.map((definition): [ModuleDefinition, ModuleLibrary] => [definition, library]))
  }

  it('lose only the Organ\'s default pair (a pitch input and an audio output); the soft clip and the kick duck keep theirs', async () => {
    const pairs = new Map<string, string>()
    for (const [definition, library] of await shipped()) {
      const given = JSON.stringify(bypassPairs(definition, library))
      expect(pairs.get(definition.id) ?? given, `${definition.id} is the same wherever it ships`).toBe(given)
      pairs.set(definition.id, given)
    }
    // Before the rules (70bc6d9) the soft clip, the kick duck and the Organ had their default pair (one signal input, one output); the
    // others have several inputs and no declared pairs.
    expect(Object.fromEntries(pairs)).toEqual({
      'low-light-soft-clip': JSON.stringify([pair('pre:in', 'makeup:out')]),
      'low-light-kick-duck': JSON.stringify([pair('vca:in', 'vca:out')]),
      'low-light-noise-hit': '[]',
      'low-light-organ': '[]',
      'glass-rain-mallet': '[]',
      'glass-rain-scale-note': '[]',
      'glass-rain-chance': '[]',
    })
  })

  it('no shipped use is stored with a whenInactive, so none changes what it plays', async () => {
    const factory = await loadFactoryModule()
    const found: string[] = []
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value)) value.forEach((entry, at) => walk(entry, `${path}/${at}`))
      else if (value !== null && typeof value === 'object') {
        const record = value as Record<string, unknown>
        if (record.type === 'module' && record.whenInactive !== undefined) found.push(path)
        for (const [key, entry] of Object.entries(record)) walk(entry, `${path}/${key}`)
      }
    }
    for (const example of exampleProjects) walk(example.create(), example.id)
    walk(createDemoProject(), 'demo')
    walk(factory.createStarters(), 'starters')
    walk(factory.createFactoryCatalog(), 'factory')
    expect(found).toEqual([])
  })
})

describe('editing a module\'s bypass pairs', () => {
  const two = () => moduleOf('two', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], ['g.out>f.in'], [['in', 'g', 'in'], ['side', 'f', 'in']], [['out', 'f', 'out'], ['tap', 'g', 'out']])

  it('lists the default pair of a module with one input and one output, as the default', () => {
    const one = moduleOf('one', [{ id: 'g', type: 'gain' }], [], [['in', 'g', 'in']], [['out', 'g', 'out']])
    expect(bypassRows(one, [one])).toEqual([{ pair: pair('in', 'out'), isDefault: true, passing: true }])
  })

  it('lists a declared pair with no inner path as not passing', () => {
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'f', type: 'filter' }], [], [['in', 'g', 'in']], [['out', 'f', 'out']], [pair('in', 'out')])
    expect(bypassRows(apart, [apart])).toEqual([{ pair: pair('in', 'out'), isDefault: false, passing: false }])
  })

  it('adds a pair of the same transport once, and writes it to the definition', () => {
    const base = two()
    expect(bypassRows(base, [base])).toEqual([])
    const added = addBypassPair(base, pair('in', 'out'), [base])
    expect(added.bypass).toEqual([pair('in', 'out')])
    expect(addBypassPair(added, pair('in', 'out'), [added])).toBe(added)
    expect(addBypassPair(base, pair('in', 'nope'), [base])).toBe(base)
    expect(offers(added, [added])).toBe(true)
  })

  it('removes a pair, and removing the default declares none, so no default comes back', () => {
    const one = moduleOf('one', [{ id: 'g', type: 'gain' }], [], [['in', 'g', 'in']], [['out', 'g', 'out']])
    expect(offers(one, [one])).toBe(true)
    const removed = removeBypassPair(one, pair('in', 'out'), [one])
    expect(removed.bypass).toEqual([])
    expect(offers(removed, [removed])).toBe(false)
    expect(removeBypassPair(removed, pair('in', 'out'), [removed])).toBe(removed)
    const added = addBypassPair(removed, pair('in', 'out'), [removed])
    expect(offers(added, [added])).toBe(true)
  })

  it('survives the file: a declared empty list is kept, so the default stays away', () => {
    const one = moduleOf('one', [{ id: 'g', type: 'gain' }], [], [['g:in', 'g', 'in']], [['g:out', 'g', 'out']])
    const removed = removeBypassPair(one, pair('g:in', 'g:out'), [one])
    const loaded = parseProject(serializeProject({ ...createEmptyProject(), modules: [removed] }))
    if (!loaded.ok) throw new Error(loaded.error)
    expect(loaded.project.modules[0]!.bypass).toEqual([])
  })
})
