import { afterEach, describe, expect, it } from 'vitest'
import { OVERSAMPLED_TYPE, created, registerOversampled } from '../../../tests/harness/oversampled-node'
import { compileGraphPlan } from '../instrument'
import { noteGraphFrom } from '../patch'
import { findNodeDefinition, nodeDefinitions, oversamplingFactor, type Quality } from '.'

/*
 * The quality setting as a node reads it (I5 step 4, ADR-0011 rule 3): the factor a declared one gives at each quality, and the
 * setups the compiler writes, the project's quality for a node that declares `oversampling` and `normal` for every other.
 */

const QUALITIES: readonly Quality[] = ['draft', 'normal', 'high']

describe('the factor a node runs at', () => {
  it('is 1, 1, 2 for a declared 1 and 1, 2, 4 for a declared 2, at draft, normal and high', () => {
    expect(QUALITIES.map((quality) => oversamplingFactor(1, quality))).toEqual([1, 1, 2])
    expect(QUALITIES.map((quality) => oversamplingFactor(2, quality))).toEqual([1, 2, 4])
  })

  it('is at most 4, and 1 at every quality for a node that declares none', () => {
    expect(oversamplingFactor(4, 'high')).toBe(4)
    expect(QUALITIES.map((quality) => oversamplingFactor(undefined, quality))).toEqual([1, 1, 1])
  })

  it('is declared by the oscillator and the filter, each as 1 (I5 steps 5 and 6, decision 5)', () => {
    expect(nodeDefinitions.filter((definition) => definition.oversampling !== undefined).map((definition) => [definition.type, definition.oversampling]).sort()).toEqual([['filter', 1], ['oscillator', 1]])
  })
})

describe('the setups of a compiled graph', () => {
  let unregister: (() => void) | undefined
  afterEach(() => {
    unregister?.()
    unregister = undefined
  })

  const graph = () =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'os', type: OVERSAMPLED_TYPE },
        { id: 'g', type: 'gain' },
        { id: 'room', type: 'delay' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>os.in', 'os.out>g.in', 'g.out>room.in', 'room.out>out.in'],
    )
  const qualitiesOf = (quality: Quality | undefined): Map<string, readonly Quality[]> => {
    const plan = compileGraphPlan(graph(), { sampleRate: 48000, ...(quality !== undefined && { quality }) }, 2, 2)
    return new Map(plan.stage.nodes.map((node) => [node.id, node.setups.map((setup) => setup.quality)]))
  }

  it('read the project\'s quality in the node that declares oversampling and normal in every other, at every quality', () => {
    unregister = registerOversampled(1)
    for (const quality of QUALITIES) {
      const seen = qualitiesOf(quality)
      expect(seen.get('os'), quality).toEqual(Array(seen.get('os')?.length).fill(quality))
      for (const id of ['in', 'g', 'room', 'out']) expect(new Set(seen.get(id)), `${id} at ${quality}`).toEqual(new Set(['normal']))
    }
    expect(new Set(qualitiesOf(undefined).get('os'))).toEqual(new Set(['normal']))
  })

  it('give the node the factor it declared, 1, 1, 2 for a declared 1 and 1, 2, 4 for a declared 2, when it is built from them', () => {
    for (const [declared, factors] of [[1, [1, 1, 2]], [2, [1, 2, 4]]] as const) {
      unregister = registerOversampled(declared)
      for (const quality of QUALITIES) {
        const plan = compileGraphPlan(graph(), { sampleRate: 48000, quality }, 2, 2)
        created.length = 0
        const node = plan.stage.nodes.find((candidate) => candidate.id === 'os')!
        findNodeDefinition(OVERSAMPLED_TYPE)!.create(node.setups[0]!)
        expect(created.map((entry) => entry.factor)).toEqual([factors[QUALITIES.indexOf(quality)]])
      }
      unregister()
      unregister = undefined
    }
  })
})
