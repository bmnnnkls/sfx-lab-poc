import { describe, expect, it } from 'vitest'
import { createNode, describeNode } from '.'
import { channelOverride, patchOutputChannels, wireWidths } from '.'
import type { ModuleDefinition } from './module-types'
import type { Patch, PatchConnection, PatchNode } from './types'

/*
 * What the patcher draws of a wire (ADR-0006 rule 3, I3a step 7): the channels it carries and whether the input it reaches
 * downmixes it, from the same counts the engine compiles (`channelCounts` over the flattened patch, with the owner's ends and the
 * project's samples).
 */

/** A node with its type's default settings; a module use or a type the registry doesn't know has none. */
const node = (id: string, type: string, extra: Partial<PatchNode> = {}): PatchNode =>
  type === 'module' || type === 'nonexistent' ? { id, type, x: 0, y: 0, params: {}, ...extra } : { ...createNode(type, 0, 0), id, ...extra }
let serial = 0
const wire = (from: string, to: string, extra: Partial<PatchConnection> = {}): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', toPort = ''] = to.split('.')
  return { id: `w${serial++}`, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort }, ...extra }
}
const patchOf = (nodes: PatchNode[], connections: PatchConnection[]): Patch => ({ nodes, connections })

describe('wireWidths', () => {
  it('draws a wire from an auto node carrying two channels as two, and a mono one as one', () => {
    // A Pan puts two channels out; the filter after it is auto, so it carries two on; the oscillator's wire stays one.
    const into = wire('o.out', 'p.in')
    const onward = wire('p.out', 'f.in')
    const after = wire('f.out', 'g.in')
    const patch = patchOf([node('o', 'oscillator'), node('p', 'pan'), node('f', 'filter'), node('g', 'gain')], [into, onward, after])
    const widths = wireWidths(patch, [])
    expect(widths.get(into.id)).toEqual({ channels: 1, into: 1, downmix: false })
    expect(widths.get(onward.id)).toEqual({ channels: 2, into: 2, downmix: false })
    expect(widths.get(after.id)).toEqual({ channels: 2, into: 2, downmix: false })
    // `describeNode` alone says one for the filter's output: the shape knows nothing of what reaches it.
    expect(describeNode(patch.nodes[2]!)?.outputs[0]?.channels).toBeUndefined()
  })

  it('draws a stereo Downmix’s output wide and its input wherever it comes from', () => {
    const patch = patchOf([node('o', 'oscillator'), node('d', 'downmix', { params: { layout: 1 } }), node('g', 'gain')], [wire('o.out', 'd.in'), wire('d.out', 'g.in')])
    const widths = wireWidths(patch, [])
    expect([...widths.values()].map((width) => width.channels)).toEqual([1, 2])
  })

  it('draws a Track in wire by what the owner hands it, on auto, and by its override', () => {
    const wires = [wire('i.out', 'o.in')]
    const patch = patchOf([node('i', 'trackIn'), node('o', 'trackOut')], wires)
    expect(wireWidths(patch, [], { input: 2, output: 2 }).get(wires[0]!.id)).toEqual({ channels: 2, into: 2, downmix: false })
    expect(wireWidths(patch, [], { input: 1, output: 2 }).get(wires[0]!.id)).toEqual({ channels: 1, into: 2, downmix: false })
    const fixed = patchOf([node('i', 'trackIn', { channels: 1 }), node('o', 'trackOut')], wires)
    expect(wireWidths(fixed, [], { input: 2, output: 2 }).get(wires[0]!.id)).toMatchObject({ channels: 1, downmix: false })
  })

  it('marks a downmix where a wider signal meets a mono node, a node fixed at 1, a parameter socket or a mono Track out', () => {
    const toMono = wire('p.out', 'm.in')
    const toFixed = wire('p.out', 'f.in')
    const toSocket = wire('p.out', 'g.param:gain')
    const toEnd = wire('p.out', 'e.in')
    const patch = patchOf(
      [node('o', 'oscillator'), node('p', 'pan'), node('m', 'downmix'), node('f', 'filter', { channels: 1 }), node('g', 'gain'), node('e', 'trackOut')],
      [wire('o.out', 'p.in'), toMono, toFixed, toSocket, toEnd],
    )
    const widths = wireWidths(patch, [], { input: 2, output: 1 })
    expect(widths.get(toFixed.id)).toEqual({ channels: 2, into: 1, downmix: true })
    expect(widths.get(toSocket.id)).toEqual({ channels: 2, into: 1, downmix: true })
    expect(widths.get(toEnd.id)).toEqual({ channels: 2, into: 1, downmix: true })
    // *Downmix*'s own input takes what reaches it, so nothing is lost there.
    expect(widths.get(toMono.id)?.downmix).toBe(false)
    // The same graph at a stereo end marks nothing at the end.
    expect(wireWidths(patch, [], { input: 2, output: 2 }).get(toEnd.id)?.downmix).toBe(false)
  })

  it('does not mark a narrower signal into a wider input', () => {
    const wires = [wire('o.out', 'p.in'), wire('p.out', 'e.in')]
    const widths = wireWidths(patchOf([node('o', 'oscillator'), node('p', 'pan'), node('e', 'trackOut')], wires), [], { input: 1, output: 4 })
    expect(widths.get(wires[1]!.id)).toEqual({ channels: 2, into: 4, downmix: false })
  })

  it('reads the project’s samples: a stereo sample’s wire is two channels, a mono one’s one', () => {
    const wires = [wire('s.out', 'g.in')]
    const patch = patchOf([node('s', 'sampler', { sampleId: 'two' }), node('g', 'gain')], wires)
    expect(wireWidths(patch, [], undefined, new Map([['two', { channels: 2 }]])).get(wires[0]!.id)?.channels).toBe(2)
    expect(wireWidths(patch, [], undefined, new Map([['two', { channels: 1 }]])).get(wires[0]!.id)?.channels).toBe(1)
    expect(wireWidths(patch, []).get(wires[0]!.id)?.channels).toBe(1)
  })

  it('finds a wire through module uses, at any depth, by the flattened counts', () => {
    const inner: ModuleDefinition = {
      id: 'inner',
      name: 'Inner',
      patch: patchOf([node('p', 'pan')], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'p', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'p', port: 'out' } }],
      knobs: [],
    }
    const outer: ModuleDefinition = {
      id: 'outer',
      name: 'Outer',
      patch: patchOf([node('u', 'module', { moduleId: 'inner' })], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'u', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'u', port: 'out' } }],
      knobs: [],
    }
    const into = wire('o.out', 'm.in')
    const out = wire('m.out', 'f.in')
    const patch = patchOf([node('o', 'oscillator'), node('m', 'module', { moduleId: 'outer' }), node('f', 'filter', { channels: 1 })], [into, out])
    const widths = wireWidths(patch, [inner, outer])
    expect(widths.get(into.id)).toMatchObject({ channels: 1, into: 1 })
    expect(widths.get(out.id)).toEqual({ channels: 2, into: 1, downmix: true })
  })

  it('leaves out a wire whose node or module is unknown', () => {
    const gone = wire('m.out', 'g.in')
    const unknown = wire('x.out', 'g.in')
    const widths = wireWidths(patchOf([node('m', 'module', { moduleId: 'nowhere' }), node('x', 'nonexistent'), node('g', 'gain')], [gone, unknown]), [])
    expect(widths.size).toBe(0)
  })
})

describe('patchOutputChannels', () => {
  it('is one for a mono patch and two for one with a Pan before its Output', () => {
    const mono = patchOf([node('o', 'oscillator'), node('out', 'output')], [wire('o.out', 'out.in')])
    const panned = patchOf([node('o', 'oscillator'), node('p', 'pan'), node('out', 'output')], [wire('o.out', 'p.in'), wire('p.out', 'out.in')])
    expect(patchOutputChannels(mono, [])).toBe(1)
    expect(patchOutputChannels(panned, [])).toBe(2)
    expect(patchOutputChannels(patchOf([], []), [])).toBe(1)
  })

  it('counts a sampler by its sample’s played channels', () => {
    const patch = patchOf([node('s', 'sampler', { sampleId: 'two' }), node('out', 'output')], [wire('s.out', 'out.in')])
    expect(patchOutputChannels(patch, [], new Map([['two', { channels: 2 }]]))).toBe(2)
    expect(patchOutputChannels(patch, [])).toBe(1)
  })
})

describe('the override on Pan', () => {
  it('is none: a saved count on a Pan is ignored by the counts, as the sanitizer drops it', () => {
    expect(channelOverride({ channels: 2 })).toBe(2)
    const wires = [wire('o.out', 'p.in'), wire('p.out', 'g.in')]
    const widths = wireWidths(patchOf([node('o', 'oscillator'), node('p', 'pan', { channels: 1 }), node('g', 'gain')], wires), [])
    expect(widths.get(wires[1]!.id)?.channels).toBe(2)
  })
})
