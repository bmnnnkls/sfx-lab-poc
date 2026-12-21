import { describe, expect, it } from 'vitest'
import { createEmptyProject } from '../../src/core'
import type { InstrumentTrack, Project } from '../../src/core'
import { renderProject } from '../../src/core/engine'
import { type PhraseSelection, withPhrase } from './phrase'
import { flagshipPatch, unison7Patch } from './patches'

const render = (patch: ReturnType<typeof flagshipPatch>, selection: PhraseSelection, bars: number) => {
  const base = createEmptyProject()
  const track = withPhrase({ ...(base.tracks[0] as InstrumentTrack), patch }, selection)
  const project: Project = { ...base, tempo: 120, tracks: [track] }
  return renderProject(project, [], { scope: { kind: 'scene', scene: 0 }, bars, maxTail: 0 })
}

const peak = (left: Float32Array, right: Float32Array): number => {
  let value = 0
  for (let i = 0; i < left.length; i++) value = Math.max(value, Math.abs(left[i] as number), Math.abs(right[i] as number))
  return value
}

describe('the reference patches', () => {
  it.each([
    ['flagship reference voice', flagshipPatch],
    ['7-saw unison', unison7Patch],
  ])('%s plays each part of the phrase finite and audible, and under full scale', (_name, make) => {
    for (const part of ['held', 'chord', 'pattern'] as const) {
      const { left, right } = render(make(), part, 1)
      expect(left.every(Number.isFinite) && right.every(Number.isFinite), part).toBe(true)
      expect(peak(left, right), `${part} is audible`).toBeGreaterThan(0.01)
      expect(peak(left, right), `${part} is not blown up`).toBeLessThan(0.97)
    }
  })

  it('the flagship voice has the parts the plan names', () => {
    const types = flagshipPatch().nodes.map((node) => node.type)
    const count = (type: string) => types.filter((t) => t === type).length
    expect(count('oscillator')).toBe(3)
    // Two saws and a pulse (I5 decision 25).
    expect(flagshipPatch().nodes.filter((node) => node.type === 'oscillator').map((node) => node.params.waveform)).toEqual([1, 2, 1])
    expect(count('envelope')).toBe(2)
    expect(count('lfo')).toBe(2)
    expect(count('mapRange')).toBe(0)
    expect(count('add')).toBe(0)
    expect(flagshipPatch().nodes.find((node) => node.type === 'filter')?.params.slope).toBe(1)
  })

  it('the flagship voice has six chains of nine routes, and no binding but the oscillators’ pitch on the Note’s', () => {
    const connections = flagshipPatch().connections
    const routes = connections.filter((wire) => wire.role === 'route')
    const target = (wire: (typeof routes)[number]) => `${wire.to.node}.${wire.to.port}`
    expect(routes.map((wire) => `${wire.from.node}.${wire.from.port}>${target(wire)}@${wire.depth}`).sort()).toEqual(
      [
        'n_filtEnv.out>n_filt.param:cutoff@0.301',
        'n_lfo1.out>n_filt.param:cutoff@0.1204',
        'n_lfo1.out>n_osc1.param:detune@0.005',
        'n_lfo1.out>n_osc2.param:detune@0.005',
        'n_lfo1.uni>n_level.param:gain@0.0125',
        'n_lfo2.out>n_osc3.param:detune@0.0025',
        'n_lfo2.uni>n_filt.param:cutoff@0.1204',
        'n_lfo2.uni>n_osc2.param:width@0.3',
        'n_note.velocity>n_filt.param:cutoff@0.301',
      ].sort(),
    )
    const bindings = connections.filter((wire) => wire.to.port.startsWith('param:') && wire.role !== 'route')
    expect(bindings.map((wire) => `${wire.from.node}.${wire.from.port}>${wire.to.node}.${wire.to.port}`)).toEqual(['n_note.pitch>n_osc1.param:pitch', 'n_note.pitch>n_osc2.param:pitch', 'n_note.pitch>n_osc3.param:pitch'])
  })

  it('the unison stack has seven saws and two 24 dB filters', () => {
    const nodes = unison7Patch().nodes
    expect(nodes.filter((node) => node.type === 'oscillator')).toHaveLength(7)
    const filters = nodes.filter((node) => node.type === 'filter')
    expect(filters).toHaveLength(2)
    expect(filters.map((node) => node.params.slope)).toEqual([1, 1])
  })
})

