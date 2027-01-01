import { createNonFiniteCount } from './sanitize'
import { fxGraphFromPatch } from './from-patch'
import { describe, expect, it } from 'vitest'
import { type Patch, describeNode, flattenPatch, noteGraphFrom, setNodeChannels } from '../patch'
import { groupNodesAsModule, patchAt } from '../project'
import { createDemoProject } from '../examples'
import { SampleBank } from '../sample'

/*
 * Channels in an insert graph (ADR-0006 rules 2, 3 and 6): a lifted node runs one copy per channel of what reaches it, a node
 * fixed at 1 downmixes by the table and one fixed at 2 widens a mono input, modulation inputs stay shared, a change of the
 * override keeps every wire, and the counts survive grouping into a module.
 */

const SAMPLE_RATE = 48000
const FRAMES = 128
const BLOCKS = 30

const sine = (frequency: number) =>
  Float32Array.from({ length: BLOCKS * FRAMES }, (_, i) => Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE))

const run = (patch: Patch, input: Float32Array) => {
  const graph = fxGraphFromPatch(patch, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
  const left = new Float32Array(input.length)
  const right = new Float32Array(input.length)
  for (let at = 0; at < input.length; at += FRAMES) {
    const out = graph.process([input.subarray(at, at + FRAMES)], FRAMES)
    left.set(out[0]!.subarray(0, FRAMES), at)
    right.set(out[1]!.subarray(0, FRAMES), at)
  }
  return { left, right }
}

type Spec = { id: string; type: string; params?: Record<string, number>; channels?: number }
const graph = (nodes: Spec[], wires: string[]): Patch => {
  const patch = noteGraphFrom(nodes, wires)
  return {
    ...patch,
    nodes: patch.nodes.map((node) => {
      const channels = nodes.find((n) => n.id === node.id)?.channels
      return channels === undefined ? node : { ...node, channels }
    }),
  }
}

const FILTER = { cutoff: 700 }

describe('channels in an insert graph', () => {
  const input = sine(1500)

  it('a mono signal reaching Track out is heard in both channels', () => {
    const { left, right } = run(graph([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), input)
    expect(left).toEqual(input)
    expect(right).toEqual(input)
  })

  it('a filter lifted to two channels equals two mono ones with the same settings', () => {
    const mono = run(graph([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: FILTER }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in']), input)
    const lifted = run(
      graph(
        [{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: { pan: 0.5 } }, { id: 'f', type: 'filter', params: FILTER, channels: 2 }, { id: 'out', type: 'trackOut' }],
        ['in.out>p.in', 'p.out>f.in', 'f.out>out.in'],
      ),
      input,
    )
    const angle = ((0.5 + 1) * Math.PI) / 4
    for (const i of [200, 1000, 2500]) {
      // The filter is linear, so filtering the panned channels is the panned filtered signal.
      expect(lifted.left[i]).toBeCloseTo(mono.left[i]! * Math.cos(angle), 4)
      expect(lifted.right[i]).toBeCloseTo(mono.left[i]! * Math.sin(angle), 4)
    }
  })

  it('a mono signal into a filter fixed at 2 is widened: both channels come out as the mono filter’s, bit for bit', () => {
    const mono = run(graph([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: FILTER }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in']), input)
    const { left, right } = run(graph([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: FILTER, channels: 2 }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in']), input)
    expect(left).toEqual(right)
    expect(left).toEqual(mono.left)
    expect(left.some((v) => v !== 0)).toBe(true)
  })

  it('a node fixed at 1 downmixes a stereo input by the table, (L + R) · 0.5, and runs mono', () => {
    const PAN = { pan: 0.5 }
    const panned = run(graph([{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: PAN }, { id: 'out', type: 'trackOut' }], ['in.out>p.in', 'p.out>out.in']), input)
    const fixed = graph([{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: PAN }, { id: 'g', type: 'gain', params: { gain: 1 }, channels: 1 }, { id: 'out', type: 'trackOut' }], ['in.out>p.in', 'p.out>g.in', 'g.out>out.in'])
    const { left, right } = run(fixed, input)
    const average = panned.left.map((l, i) => Math.fround((l + panned.right[i]!) * 0.5))
    expect(panned.left).not.toEqual(panned.right)
    expect(left).toEqual(average)
    expect(right).toEqual(average)
    // Auto, the gain hears the pan's two channels and keeps them apart.
    const auto = run(setNodeChannels(fixed, 'g', undefined), input)
    expect(auto.left).toEqual(panned.left)
    expect(auto.right).toEqual(panned.right)
  })

  it('a modulation input is shared: one LFO moves both channels together', () => {
    // The gain's one-channel `cv` (the filter's `cutoff` input, which this was, is gone since I3b step 5).
    const wires = ['in.out>p.in', 'p.out>g.in', 'l.out>g.cv', 'g.out>out.in']
    const patch = graph(
      [{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: { pan: 0 } }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain', channels: 2 }, { id: 'out', type: 'trackOut' }],
      wires,
    )
    const { left, right } = run(patch, input)
    expect(left.some((v) => v !== 0)).toBe(true)
    expect(left).toEqual(right) // centre pan gives equal channels, and the same modulation reaches both
    expect(describeNode(patch.nodes.find((n) => n.id === 'g')!)?.inputs.filter((p) => p.param === undefined).map((p) => p.channels ?? 1)).toEqual([2, 1])
  })

  it('a delay lifted to two channels keeps each channel apart', () => {
    const impulse = new Float32Array(BLOCKS * FRAMES)
    impulse[0] = 1
    const patch = graph(
      [{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: { pan: -1 } }, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 1 }, channels: 2 }, { id: 'out', type: 'trackOut' }],
      ['in.out>p.in', 'p.out>d.in', 'd.out>out.in'],
    )
    const { left, right } = run(patch, impulse)
    expect(left[480]).toBeCloseTo(1, 3)
    expect(right.every((v) => Math.abs(v) < 1e-6)).toBe(true)
  })

  it('a lifted node inside a module keeps its two-channel ports, through grouping and flattening', () => {
    const project = createDemoProject()
    const track = project.tracks[0]!
    const fx = graph(
      [{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan', params: { pan: 1 } }, { id: 'f', type: 'filter', params: FILTER, channels: 2 }, { id: 'out', type: 'trackOut' }],
      ['in.out>p.in', 'p.out>f.in', 'f.out>out.in'],
    )
    const grouped = groupNodesAsModule({ ...project, tracks: [{ ...track, fx }, ...project.tracks.slice(1)] }, { trackId: track.id, graph: 'fx' }, ['f'], 'Dull')
    const moduleFx = patchAt(grouped, { trackId: track.id, graph: 'fx' })!
    const use = moduleFx.nodes.find((n) => n.type === 'module')!
    expect(describeNode(use, grouped.modules)?.inputs[0]?.channels).toBe(2)
    expect(describeNode(use, grouped.modules)?.outputs[0]?.channels).toBe(2)

    const { left, right } = run(flattenPatch(moduleFx, grouped.modules), input)
    expect(left.every((v) => Math.abs(v) < 1e-6)).toBe(true) // panned hard right
    expect(right.some((v) => Math.abs(v) > 0.01)).toBe(true)
  })

  it('a channel change keeps every wire: widths always connect', () => {
    const patch = graph(
      [{ id: 'in', type: 'trackIn' }, { id: 'p', type: 'pan' }, { id: 'f', type: 'filter', channels: 2 }, { id: 'g', type: 'gain' }, { id: 'w', type: 'width' }, { id: 'out', type: 'trackOut' }],
      ['in.out>p.in', 'p.out>f.in', 'f.out>out.in'],
    )
    for (const channels of [undefined, 1, 4]) {
      const changed = setNodeChannels(patch, 'f', channels)
      expect(changed.nodes.find((n) => n.id === 'f')?.channels).toBe(channels)
      expect(changed.connections).toEqual(patch.connections) // pan (stereo) -> filter stays at any count
    }
    expect(setNodeChannels(patch, 'f', 2)).toBe(patch) // already 2: same object
    expect(setNodeChannels(patch, 'w', 2)).toBe(patch) // width declares its ports: it takes no override
    expect(setNodeChannels(patch, 'p', 2)).toBe(patch) // pan is a converter: it places a mono input and balances a stereo one, so it takes no override (the owner's call before I3a step 7)
    for (const wrong of [0, 17, 1.5, Number.NaN]) expect(setNodeChannels(patch, 'f', wrong), String(wrong)).toBe(patch)
  })
})
