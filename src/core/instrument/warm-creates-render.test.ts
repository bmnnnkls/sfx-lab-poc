import { describe, expect, it } from 'vitest'
import { nodeDefinitions, warmNodeCreates } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import { compileGraphPlan } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * Warming every node type (`warmNodeCreates`: its `create`, and its tail declaration many times) changes no render. The declarations work
 * through scratch numbers kept in their modules, so the warming runs between the blocks of a graph that counts its silence with them.
 */

const RATE = 48000
const BLOCK = 128
/** Blocks of sound, then blocks of silence: the effects stop by themselves in it and wake with the next sound. */
const LOUD = 20
const PERIOD = 400
const BLOCKS = 1200

/** An insert graph with one of every type that declares a tail and takes audio, one after another, each with its own mix of dry sound. */
const types = nodeDefinitions.filter((definition) => definition.tailSeconds !== undefined && definition.generator !== true && definition.inputs[0]?.carries === 'audio' && definition.outputs[0]?.carries === 'audio').map((definition) => definition.type)
const patch: Patch = noteGraphFrom(
  [{ id: 'in', type: 'trackIn' }, ...types.map((type, n) => ({ id: `n${n}`, type })), { id: 'out', type: 'trackOut' }],
  ['in.out>out.in', ...types.flatMap((_, n) => [`in.out>n${n}.in`, `n${n}.out>out.in`])],
)

/** The render and, block by block, which nodes did not run, `between` called after each block. */
const render = (between: (block: number, fx: FxGraph) => void): { readonly out: Float32Array; readonly stops: readonly string[] } => {
  const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, new SampleBank(), 120, createNonFiniteCount())
  const out = new Float32Array(2 * BLOCKS * BLOCK)
  const stops: string[] = []
  for (let block = 0; block < BLOCKS; block++) {
    const input = new Float32Array(BLOCK)
    if (block % PERIOD < LOUD) for (let i = 0; i < BLOCK; i++) input[i] = 0.3 * Math.sin((2 * Math.PI * 220 * (block * BLOCK + i)) / RATE)
    const channels = fx.process([input], BLOCK)
    channels.forEach((channel, c) => out.set((channel as Float32Array).subarray(0, BLOCK), (2 * block + c) * BLOCK))
    stops.push(fx.running().stage.reasons.join(' '))
    between(block, fx)
  }
  return { out, stops }
}

describe('warming the node types', () => {
  it('changes no sample and no stop of a graph whose effects stop and wake, however often it runs between blocks and knobs', () => {
    expect(types.length).toBeGreaterThan(3)
    expect(types).toContain('filter')
    // A knob of the filter turned while it rings out, so its tail is worked out again from new values.
    const filter = `n${types.indexOf('filter')}`
    const turn = (block: number, fx: FxGraph): void => {
      if (block % 50 === 25) fx.setParam(filter, 'cutoff', 200 + (block % 7) * 300)
    }
    const plain = render(turn)
    const warmed = render((block, fx) => {
      turn(block, fx)
      if (block % 100 === 24 || block % 100 === 27) warmNodeCreates(RATE)
    })
    // The effects stop at more than one time: their tails differ.
    expect(new Set(plain.stops).size).toBeGreaterThan(2)
    expect(plain.out.some((x) => x !== 0)).toBe(true)
    expect(warmed.stops).toEqual(plain.stops)
    expect(warmed.out.every((x, i) => Object.is(x, plain.out[i]))).toBe(true)
  }, 60_000)
})
