import { describe, expect, it } from 'vitest'
import type { SetTarget } from '../instrument'
import { KeptSets } from './kept-sets'

/* The sets kept while a build is pending (I4a decision 6): the last of each target, played in the order of those last sets. */

const recorder = (): SetTarget & { readonly log: string[] } => {
  const log: string[] = []
  return {
    log,
    setParamAt: (nodeId, paramId, values) => log.push(`param ${nodeId}.${paramId} ${values[0]}`),
    setRouteDepthAt: (wireId, values) => log.push(`depth ${wireId} ${values[0]}`),
    setSample: (nodeId, sampleId) => log.push(`sample ${nodeId} ${sampleId}`),
  }
}

describe('kept sets', () => {
  it('keep the last set of each target, in the order of the last sets, whatever streamed before', () => {
    const kept = new KeptSets()
    const value = new Float64Array(1)
    for (let i = 0; i < 400; i++) {
      value[0] = i
      kept.param('amp', 'gain', value)
    }
    kept.sample('smp', 'a')
    value[0] = 0.5
    kept.depth('w1', value)
    kept.sample('smp', 'b')
    // A lane handing its value back keeps the value it hands back (`values[1]`).
    kept.param('filt', 'cutoff', Float64Array.of(100, 2000, 3), 1)
    expect(kept.count).toBe(4)
    const target = recorder()
    kept.playOnto(target)
    expect(target.log).toEqual(['param amp.gain 399', 'depth w1 0.5', 'sample smp b', 'param filt.cutoff 2000'])
    kept.clear()
    expect(kept.count).toBe(0)
  })

  it('play one at a time, earliest first, and a target set again after it was played is played again', () => {
    const kept = new KeptSets()
    kept.param('a', 'x', Float64Array.of(1))
    kept.param('b', 'y', Float64Array.of(2))
    const target = recorder()
    kept.playNext(target)
    kept.param('a', 'x', Float64Array.of(3))
    kept.playNext(target)
    kept.playNext(target)
    kept.playNext(target)
    expect(target.log).toEqual(['param a.x 1', 'param b.y 2', 'param a.x 3'])
    expect(kept.count).toBe(0)
  })
})
