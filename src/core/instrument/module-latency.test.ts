import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_SPEC, type NodeDefinition } from '../dsp'
import { type ModuleDefinition, type Patch, noteGraphFrom } from '../patch'
import { modulePairLatency } from './module-latency'

/*
 * A bypass pair's latency for the module editor (ADR-0008 rules 16 and 20): what the compiler delays the pair's bypass path by, the
 * longest sum of `latencySamples` along the inner paths from the paired input to the output, through nested uses, at a given rate.
 */

/** The test node of 64 frames' latency (`tests/harness/latent-node.ts`'s, as the step 3 and 4 tests declare it), and one whose latency is 1/750 s. */
const LATENCY = 64
const TEST_TYPES = vi.hoisted(() => new Map<string, NodeDefinition>())
vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.findNodeDefinition(type),
    requireNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.requireNodeDefinition(type),
  }
})
const delay = (type: string, latencySamples: NodeDefinition['latencySamples']): NodeDefinition => ({
  type,
  label: 'Latent',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  ...(latencySamples === undefined ? {} : { latencySamples }),
  create: () => ({ reset: () => {}, process: (ctx, io) => void (io.outputs[0]?.[0] as Float32Array).fill(0, 0, ctx.frames) }),
})
TEST_TYPES.set('latent64', delay('latent64', () => LATENCY))
TEST_TYPES.set('latentRate', delay('latentRate', (setup) => setup.sampleRate / 750))

/** A module of `patch` with one input at `input` and one output at `output` (so the default pair `in`→`out`). */
const module = (id: string, patch: Patch, input: string, output: string): ModuleDefinition => ({
  id,
  name: id,
  patch,
  inputs: [{ id: 'in', label: 'In', inner: { node: input, port: 'in' } }],
  outputs: [{ id: 'out', label: 'Out', inner: { node: output, port: 'out' } }],
  knobs: [],
})
const PAIR = { input: 'in', output: 'out' }

describe('modulePairLatency', () => {
  it('sums the latencies in series, the paired input\'s node and the output\'s counted', () => {
    const one = module('one', noteGraphFrom([{ id: 'a', type: 'latent64' }], []), 'a', 'a')
    const two = module('two', noteGraphFrom([{ id: 'a', type: 'latent64' }, { id: 'g', type: 'gain' }, { id: 'b', type: 'latent64' }], ['a.out>g.in', 'g.out>b.in']), 'a', 'b')
    expect(modulePairLatency(one, [one], PAIR, 48000)).toBe(LATENCY)
    expect(modulePairLatency(two, [two], PAIR, 48000)).toBe(2 * LATENCY)
  })

  it('takes the longest of parallel branches', () => {
    // in → split → (a: 64) and (b, c: 128) and a plain branch → sum.
    const patch = noteGraphFrom(
      [
        { id: 'split', type: 'gain' },
        { id: 'a', type: 'latent64' },
        { id: 'b', type: 'latent64' },
        { id: 'c', type: 'latent64' },
        { id: 'sum', type: 'gain' },
      ],
      ['split.out>a.in', 'split.out>b.in', 'b.out>c.in', 'split.out>sum.in', 'a.out>sum.in', 'c.out>sum.in'],
    )
    const branches = module('branches', patch, 'split', 'sum')
    expect(modulePairLatency(branches, [branches], PAIR, 48000)).toBe(2 * LATENCY)
    // Without the longer branch: the latent one, not the plain one.
    const short = module('short', noteGraphFrom(patch.nodes.filter((node) => node.id !== 'b' && node.id !== 'c'), ['split.out>a.in', 'split.out>sum.in', 'a.out>sum.in']), 'split', 'sum')
    expect(modulePairLatency(short, [short], PAIR, 48000)).toBe(LATENCY)
  })

  it('goes through a nested use, and through a use of it in parallel with a longer branch', () => {
    const inner = module('inner', noteGraphFrom([{ id: 'x', type: 'latent64' }, { id: 'y', type: 'latent64' }], ['x.out>y.in']), 'x', 'y')
    const outerPatch: Patch = {
      nodes: [
        { id: 'pre', type: 'latent64', x: 0, y: 0, params: {} },
        { id: 'deep', type: 'module', moduleId: inner.id, x: 0, y: 0, params: {} },
        { id: 'post', type: 'gain', x: 0, y: 0, params: {} },
      ],
      connections: [
        { id: 'w1', from: { node: 'pre', port: 'out' }, to: { node: 'deep', port: 'in' } },
        { id: 'w2', from: { node: 'deep', port: 'out' }, to: { node: 'post', port: 'in' } },
      ],
    }
    const outer = module('outer', outerPatch, 'pre', 'post')
    expect(modulePairLatency(outer, [inner, outer], PAIR, 48000)).toBe(3 * LATENCY)
    // The nested use in parallel with a plain wire from the input: still the longest.
    const parallel = module('parallel', { ...outerPatch, connections: [...outerPatch.connections, { id: 'w3', from: { node: 'pre', port: 'out' }, to: { node: 'post', port: 'in' } }] }, 'pre', 'post')
    expect(modulePairLatency(parallel, [inner, parallel], PAIR, 48000)).toBe(3 * LATENCY)
  })

  it('asks each node at the rate given (rounded as the compiler rounds), and reads the definition as given, edited or not in the library', () => {
    const rate = module('rate', noteGraphFrom([{ id: 'r', type: 'latentRate' }, { id: 'a', type: 'latent64' }], ['r.out>a.in']), 'r', 'a')
    expect(modulePairLatency(rate, [], PAIR, 48000)).toBe(64 + LATENCY)
    expect(modulePairLatency(rate, [], PAIR, 44100)).toBe(59 + LATENCY)
    // A library holding an older definition of the same id: the one given is read.
    const older = module('rate', noteGraphFrom([{ id: 'g', type: 'gain' }], []), 'g', 'g')
    expect(modulePairLatency(rate, [older], PAIR, 96000)).toBe(128 + LATENCY)
  })

  it('is 0 with no latency on the path, for a pair the module does not have, and for a latency off the path', () => {
    const plain = module('plain', noteGraphFrom([{ id: 'g', type: 'gain' }], []), 'g', 'g')
    expect(modulePairLatency(plain, [plain], PAIR, 48000)).toBe(0)
    expect(modulePairLatency(plain, [plain], { input: 'in', output: 'nope' }, 48000)).toBe(0)
    // A latent node beside the path, read by nothing on it.
    const beside = module('beside', noteGraphFrom([{ id: 'g', type: 'gain' }, { id: 'a', type: 'latent64' }], ['g.out>a.in']), 'g', 'g')
    expect(modulePairLatency(beside, [beside], PAIR, 48000)).toBe(0)
  })
})
