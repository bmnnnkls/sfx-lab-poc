import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, ACTIVE_SPEC, type NodeDefinition } from '../dsp'
import { type ModuleDefinition, type Patch, type PatchNode, flattenScopes, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import type { RunningNode } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { type RunningScopes, fadeInnerInputs } from './scope'
import { ENTERING, LEAVING, OFF, RUNNING, type RunningSwitch, SWITCH_STATE, switchState } from './switch'

/*
 * Module uses as scopes (ADR-0008 rules 12 to 18, I4b step 4, decisions 3 and 4): a use's switch is read like a node's; off, everything
 * inside it stops (an indicator's `sideEffects` notwithstanding) and its boundary fades once at its outputs, the inner nodes running
 * unfaded to the fade's end; bypassed, its pairs pass from its inputs to its outputs, delayed by the latency along the inner path; an
 * outer bypass passes whatever the inner switches say; two uses of one module switch independently; a use's socket wires switch it,
 * their source sorted before the nodes inside it; a reader outside reads what the boundary makes of the output while the use is not
 * plainly active, through every view it has of it.
 */

/** A test node with 64 frames of latency (`tests/harness/latent-node.ts`'s), and a counting source and indicator. */
const LATENCY = 64
const TEST_TYPES = vi.hoisted(() => new Map<string, NodeDefinition>())
const counts = vi.hoisted(() => new Map<string, number>())
vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.findNodeDefinition(type),
    requireNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.requireNodeDefinition(type),
  }
})
TEST_TYPES.set('latent64', {
  type: 'latent64',
  label: 'Latent',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  latencySamples: () => LATENCY,
  tailSeconds: (setup) => LATENCY / setup.sampleRate,
  create: () => {
    const ring = new Float32Array(LATENCY)
    let at = 0
    return {
      reset: () => {
        ring.fill(0)
        at = 0
      },
      process: (ctx, io) => {
        const input = io.inputs[0]?.[0]
        const output = io.outputs[0]?.[0] as Float32Array
        for (let i = 0; i < ctx.frames; i++) {
          output[i] = ring[at] as number
          ring[at] = input === undefined ? 0 : (input[i] as number)
          at = (at + 1) % LATENCY
        }
      },
    }
  },
})
/** A node of 64 frames' latency whose processed output is silence: what its bypass passes is its line's alone. */
TEST_TYPES.set('mute64', {
  type: 'mute64',
  label: 'Mute',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  latencySamples: () => LATENCY,
  create: () => ({ reset: () => {}, process: (ctx, io) => void (io.outputs[0]?.[0] as Float32Array).fill(0, 0, ctx.frames) }),
})
/** A source of a constant 0.25 that counts its blocks (`counts`, by `seed`), and an indicator that counts the blocks it reads. */
TEST_TYPES.set('countSource', {
  type: 'countSource',
  label: 'Count source',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value' }],
  params: [{ id: 'seed', label: 'Seed', min: 0, max: 100, default: 0, step: 1, structural: true }, ACTIVE_SPEC],
  channels: 'mono',
  generator: true,
  create: (setup) => ({
    reset: () => {},
    process: (ctx, io) => {
      const key = `source${setup.structural[0]}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
      ;(io.outputs[0]?.[0] as Float32Array).fill(0.25, 0, ctx.frames)
    },
  }),
})
TEST_TYPES.set('countMeter', {
  type: 'countMeter',
  label: 'Count meter',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'value', channels: 1 }],
  outputs: [],
  params: [{ id: 'seed', label: 'Seed', min: 0, max: 100, default: 0, step: 1, structural: true }],
  channels: 'mono',
  sideEffects: true,
  indicator: true,
  create: (setup) => {
    let last = 0
    return {
      reset: () => {},
      readout: () => last,
      process: (ctx, io) => {
        const key = `meter${setup.structural[0]}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
        last = (io.inputs[0]?.[0] as Float32Array)[ctx.frames - 1] as number
      },
    }
  },
})

const RATE = 48000
const BLOCK = 128
const FADE = Math.round(0.005 * RATE)
const SAMPLES = new SampleBank()
const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS. */
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

/**
 * The bound a switch's render is held to: −60 dBFS, or 20 dB above the same graph's render without the switch where that is lower (as
 * step 2's resonant cases), so a fade with a corner (a linear one: about −67.6 dBFS on the sine) fails where the raised cosine passes.
 */
const bound = (dry: Float32Array): number => Math.min(-60, secondDifference(dry, 2 * 128) + 20)

/** The 110 Hz sine at −20 dBFS, coming up over its first 1024 frames on a raised cosine. */
const ONSET = 1024
const sine = (n: number): number => Math.fround(0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET)))

/** Seeded white noise at −20 dBFS, 0 before frame 0: a cross-correlation of it peaks sharply at the lag. */
const noise = (n: number): number => {
  if (n < 0) return 0
  let x = (n * 2654435761 + 12345) >>> 0
  x ^= x >>> 13
  x = Math.imul(x, 1274126177) >>> 0
  x ^= x >>> 16
  return Math.fround(((x / 4294967296) * 2 - 1) * 0.1)
}

/** A module of `nodes` and `wires`, its ports `[id, node, port]`. */
const moduleOf = (id: string, nodes: Parameters<typeof patchOf>[0], wires: string[], inputs: ReadonlyArray<readonly [string, string, string]>, outputs: ReadonlyArray<readonly [string, string, string]>, extra: Partial<ModuleDefinition> = {}): ModuleDefinition => ({
  id,
  name: id,
  patch: patchOf(nodes, wires),
  inputs: inputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
  outputs: outputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
  knobs: [],
  ...extra,
})

/** A use of module `moduleId`, with `params` (its `active`, its knobs) and `whenInactive`. */
function use(id: string, moduleId: string, params: Record<string, number> = {}, whenInactive?: 'bypass'): PatchNode {
  return { id, type: 'module', moduleId, x: 0, y: 0, params, ...(whenInactive ? { whenInactive } : {}) }
}

/** A patch of `nodes` (specs or uses) and wires `from.port>to.port`. */
function patchOf(nodes: ReadonlyArray<PatchNode | { id: string; type: string; params?: Record<string, number>; whenInactive?: 'bypass' }>, wires: string[]): Patch {
  const plain = noteGraphFrom(nodes.filter((node) => node.type !== 'module') as Parameters<typeof noteGraphFrom>[0], [])
  const uses = nodes.filter((node): node is PatchNode => node.type === 'module')
  return {
    nodes: [...plain.nodes, ...uses],
    connections: wires.map((wire, w) => {
      const [from, to] = wire.split('>') as [string, string]
      const [fromNode, fromPort] = from.split('.') as [string, string]
      const at = to.indexOf('.')
      return { id: `w${w}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) } }
    }),
  }
}

/** An insert graph of `patch` with its uses as scopes (`flattenScopes`), compiled as the diff compiles it. */
const fxOf = (patch: Patch, modules: readonly ModuleDefinition[]): FxGraph => {
  const scoped = flattenScopes(patch, modules)
  return new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
}

/** `blocks` blocks of the sine through the graph, `before(b)` called before block `b`: its left channel. */
const play = (fx: FxGraph, blocks: number, before?: (block: number) => void, frames = BLOCK, signal: (n: number) => number = sine): Float32Array => {
  const left = new Float32Array(blocks * frames)
  for (let b = 0; b < blocks; b++) {
    before?.(b)
    const out = fx.process([Float32Array.from({ length: frames }, (_, i) => signal(b * frames + i))], frames)
    left.set((out[0] as Float32Array).subarray(0, frames), b * frames)
  }
  return left
}

const nodeOf = (fx: FxGraph, id: string): RunningNode => fx.running().stage.byId.get(id) as RunningNode

/** Gain at a half, and a chain that keeps its input in its state: a lowpass at 2 kHz then a gain at 0.8. */
const HALF = moduleOf('half', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }], [], [['in', 'g', 'in']], [['out', 'g', 'out']])
const CHAIN = moduleOf('chain', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'g', type: 'gain', params: { gain: 0.8 } }], ['f.out>g.in'], [['in', 'f', 'in']], [['out', 'g', 'out']])

/** *Track in*, a use of `module` (`params`, `whenInactive`), *Track out*. */
const through = (module: string, params: Record<string, number> = {}, whenInactive?: 'bypass'): Patch =>
  patchOf([{ id: 'in', type: 'trackIn' }, use('u', module, params, whenInactive), { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>out.in'])

describe('a module use with every part active plays as its contents, bit for bit', () => {
  it('the plan with scopes has the flat patch\'s nodes and order, and renders the same frames', () => {
    for (const module of [HALF, CHAIN]) {
      const patch = through(module.id)
      const scoped = flattenScopes(patch, [module])
      const plain = compileGraphPlan(scoped.patch, { sampleRate: RATE }, 1, 2)
      const withScopes = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
      expect(withScopes.stage.nodes).toEqual(plain.stage.nodes)
      expect(withScopes.stage.scopes?.map((scope) => scope.id)).toEqual(['u'])
      expect(play(fxOf(patch, [module]), 40)).toEqual(play(new FxGraph(plain, RATE, SAMPLES, 120, createNonFiniteCount()), 40))
    }
  })
})

describe('a use switched off and on fades once, at its boundary', () => {
  it('off and on on the 110 Hz sine at −20 dBFS: no corner above −60 dBFS, silence while off, the same frames again once on', () => {
    for (const module of [HALF, CHAIN]) {
      const reference = play(fxOf(through(module.id), [module]), 120)
      const fx = fxOf(through(module.id), [module])
      const out = play(fx, 120, (block) => {
        if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
        if (block === 80) fx.setParam('u', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(out, 2 * BLOCK), module.id).toBeLessThan(bound(reference))
      // Read at block 40's end, faded from block 41: one fade (240 frames), or two for the chain, whose filter keeps its input in its
      // state (its input fades first, unheard as a fade of its own: ADR-0008 rules 3 and 4). Silent after, until it comes back.
      const fades = module === CHAIN ? 2 : 1
      expect(out.subarray(41 * BLOCK + fades * FADE, 81 * BLOCK).every((value) => value === 0)).toBe(true)
      expect(out.subarray(0, 41 * BLOCK)).toEqual(reference.subarray(0, 41 * BLOCK))
      expect(switchState(nodeOf(fx, 'u'))).toBe(RUNNING)
    }
  })

  it('reversed mid-fade, off/on/off a block apart and every block, at blocks of 128, 37 and 1: no corner above −60 dBFS', () => {
    for (const frames of [128, 37, 1]) {
      // The switches set at the first block starting at or after each 128-frame time.
      const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
      const fx = fxOf(through('chain'), [CHAIN])
      const blocks = Math.ceil((120 * BLOCK) / frames)
      const out = play(
        fx,
        blocks,
        (block) => {
          if (at(block, 40) || at(block, 42)) fx.setParam('u', ACTIVE_PARAM, 0)
          if (at(block, 41) || at(block, 100)) fx.setParam('u', ACTIVE_PARAM, 1)
          for (let b = 60; b < 100; b++) if (at(block, b)) fx.setParam('u', ACTIVE_PARAM, b % 2)
        },
        frames,
      )
      expect(secondDifference(out, 2 * BLOCK), `${frames}`).toBeLessThan(bound(play(fxOf(through('chain'), [CHAIN]), blocks, undefined, frames)))
    }
  })

  it('the nodes inside run unfaded to the fade\'s end, and none fades itself: only the boundary does', () => {
    // Two gains (neither keeps its input in its state) with an indicator inside reading the output: what a reader inside reads of the
    // output while the boundary fades it.
    const watched = moduleOf('watched', [{ id: 'f', type: 'gain', params: { gain: 0.9 } }, { id: 'g', type: 'gain', params: { gain: 0.8 } }, { id: 'm', type: 'countMeter', params: { seed: 1 } }], ['f.out>g.in', 'g.out>m.in'], [['in', 'f', 'in']], [['out', 'g', 'out']])
    const fx = fxOf(through('watched'), [watched])
    const reference = fxOf(through('watched'), [watched])
    const readout = (graph: FxGraph): number => (nodeOf(graph, 'u/m').runs[0]?.readout?.() ?? Number.NaN)
    let faded = 0
    for (let block = 0; block < 44; block++) {
      if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
      const input = [Float32Array.from({ length: BLOCK }, (_, i) => sine(block * BLOCK + i))]
      const out = fx.process(input, BLOCK)[0] as Float32Array
      const expected = reference.process(input, BLOCK)[0] as Float32Array
      if (block === 41) {
        // The fade's first block: inside, the gain's output as it is without the switch; outside, the boundary's, at the fade's gain.
        expect(readout(fx)).toBe(readout(reference))
        expect(Math.abs(out[BLOCK - 1] as number)).toBeLessThan(Math.abs(expected[BLOCK - 1] as number))
        faded = (out[BLOCK - 1] as number) / (expected[BLOCK - 1] as number)
        expect(switchState(nodeOf(fx, 'u/g'))).toBe(RUNNING)
        expect(switchState(nodeOf(fx, 'u/f'))).toBe(RUNNING)
        expect(switchState(nodeOf(fx, 'u'))).toBe(LEAVING)
      }
    }
    // One fade: the boundary's gain at frame 127 of the 240 the curve is long, not that gain twice.
    expect(faded).toBeGreaterThan(0.3)
    expect(faded).toBeLessThan(0.7)
    expect(switchState(nodeOf(fx, 'u'))).toBe(OFF)
    // The nodes inside keep their own switches on: off is the use's.
    expect(switchState(nodeOf(fx, 'u/g'))).toBe(RUNNING)
  })
})

describe('a bypassed use passes its pairs (ADR-0008 rules 14 and 16)', () => {
  it('into and out of bypass: the pair\'s input once the crossfade is done, bit for bit, no corner above −60 dBFS', () => {
    for (const module of [HALF, CHAIN]) {
      const fx = fxOf(through(module.id, {}, 'bypass'), [module])
      const out = play(fx, 120, (block) => {
        if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
        if (block === 80) fx.setParam('u', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(out, 2 * BLOCK), module.id).toBeLessThan(bound(play(fxOf(through(module.id), [module]), 120)))
      for (let n = 41 * BLOCK + FADE; n < 81 * BLOCK; n++) expect(out[n], `${module.id} at ${n}`).toBe(sine(n))
    }
  })

  it('stored bypassed, it passes from the first frame; a module without pairs (two inputs) is off', () => {
    const fx = fxOf(through('chain', { active: 0 }, 'bypass'), [CHAIN])
    const out = play(fx, 10)
    for (let n = 0; n < out.length; n++) expect(out[n]).toBe(sine(n))
    const two = moduleOf('two', [{ id: 'g', type: 'gain' }], [], [['in', 'g', 'in'], ['cv', 'g', 'cv']], [['out', 'g', 'out']])
    const off = fxOf(through('two', { active: 0 }, 'bypass'), [two])
    expect(play(off, 10).every((value) => value === 0)).toBe(true)
  })

  it('with the 64-frame node inside, the bypass is delayed along the inner path: in line with a parallel dry path, as when active', () => {
    const delayed = moduleOf('delayed', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['l.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
    const patch = through('delayed', {}, 'bypass')
    const scoped = flattenScopes(patch, [delayed])
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    expect(plan.stage.scopes?.[0]?.bypass?.pairs[0]?.latency).toBe(LATENCY)
    const fx = fxOf(patch, [delayed])
    const sineFx = fxOf(patch, [delayed])
    const sines = play(sineFx, 80, (block) => {
      if (block === 40) sineFx.setParam('u', ACTIVE_PARAM, 0)
    })
    const out = play(
      fx,
      80,
      (block) => {
        if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
      },
      BLOCK,
      noise,
    )
    // Into bypass: the processed signal and the pass are the same frames, so the crossfade is seamless.
    for (let n = 0; n < out.length; n++) expect(out[n], `at ${n}`).toBe(noise(n - LATENCY))
    expect(secondDifference(sines)).toBeLessThan(-60)
    // Active and bypassed alike, the input 64 frames late: the cross-correlation with the dry input peaks at 64.
    const peak = (from: number, to: number): number => {
      let best = -1
      let lag = -1
      for (let k = 0; k < 200; k++) {
        let sum = 0
        for (let n = from; n < to; n++) sum += (out[n] as number) * noise(n - k)
        if (sum > best) {
          best = sum
          lag = k
        }
      }
      return lag
    }
    expect(peak(20 * BLOCK, 40 * BLOCK)).toBe(LATENCY)
    expect(peak(45 * BLOCK, 80 * BLOCK)).toBe(LATENCY)
    // Bypassed from the first frame: the same frames, its line fed from the first block.
    const stored = play(fxOf(through('delayed', { active: 0 }, 'bypass'), [delayed]), 20, undefined, BLOCK, noise)
    for (let n = 0; n < stored.length; n++) expect(stored[n]).toBe(noise(n - LATENCY))
  })

  it('an outer bypass passes its pair whatever the switches inside say', () => {
    // An outer module around a use of the chain and a node of its own; inside, the use stored off, then the node off too.
    const outer = moduleOf('outer', [{ id: 'pre', type: 'gain', params: { gain: 0.5 } }, use('c', 'chain', { active: 0 })], ['pre.out>c.in'], [['in', 'pre', 'in']], [['out', 'c', 'out']])
    for (const inner of [{}, { 'pre-off': 1 }]) {
      const fx = fxOf(through('outer', { active: 0 }, 'bypass'), [CHAIN, outer])
      if ('pre-off' in inner) fx.setParam('u/pre', ACTIVE_PARAM, 0)
      const out = play(fx, 30, (block) => {
        if (block === 10) fx.setParam('u/c', ACTIVE_PARAM, 1)
        if (block === 20) fx.setParam('u/c', ACTIVE_PARAM, 0)
      })
      for (let n = 0; n < out.length; n++) expect(out[n], `${JSON.stringify(inner)} at ${n}`).toBe(sine(n))
    }
    // Active, the inner use's switch decides: off inside, silence at the outer boundary too.
    const active = fxOf(through('outer'), [CHAIN, outer])
    expect(play(active, 10).every((value) => value === 0)).toBe(true)
  })
})

describe('uses of one module, and uses inside uses', () => {
  it('two uses of one module switch independently', () => {
    const patch = patchOf(
      [{ id: 'in', type: 'trackIn' }, use('a', 'half'), use('b', 'half'), { id: 'mix', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>a.in', 'in.out>b.in', 'a.out>mix.in', 'b.out>mix.in', 'mix.out>out.in'],
    )
    const fx = fxOf(patch, [HALF])
    const out = play(fx, 80, (block) => {
      if (block === 20) fx.setParam('a', ACTIVE_PARAM, 0)
      if (block === 50) fx.setParam('b', ACTIVE_PARAM, 0)
    })
    expect(secondDifference(out)).toBeLessThan(-60)
    // Both: the sine; one: half of it; none: silence.
    for (let n = 10 * BLOCK; n < 20 * BLOCK; n++) expect(out[n]).toBe(Math.fround(Math.fround(sine(n) * 0.5) + Math.fround(sine(n) * 0.5)))
    for (let n = 25 * BLOCK; n < 50 * BLOCK; n++) expect(out[n]).toBe(Math.fround(sine(n) * 0.5))
    expect(out.subarray(55 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(switchState(nodeOf(fx, 'a'))).toBe(OFF)
    expect(switchState(nodeOf(fx, 'b'))).toBe(OFF)
  })

  it('an inner use\'s switch exposed as a knob of the outer module switches the inner use', () => {
    const outer = moduleOf('outer', [use('tone', 'half')], [], [['in', 'tone', 'in']], [['out', 'tone', 'out']], {
      knobs: [{ id: 'tone:active', label: 'Tone on', node: 'tone', param: ACTIVE_PARAM }],
    })
    const on = flattenScopes(through('outer', { 'tone:active': 1 }), [HALF, outer])
    const off = flattenScopes(through('outer', { 'tone:active': 0 }), [HALF, outer])
    expect(on.scopes.find((scope) => scope.id === 'u/tone')?.active).toBe(1)
    expect(off.scopes.find((scope) => scope.id === 'u/tone')?.active).toBe(0)
    expect(play(fxOf(through('outer', { 'tone:active': 0 }), [HALF, outer]), 10).every((value) => value === 0)).toBe(true)
    expect(play(fxOf(through('outer', { 'tone:active': 1 }), [HALF, outer]), 10).some((value) => value !== 0)).toBe(true)
  })

  it('an indicator inside an off use reads nothing and its source stops: off overrides `sideEffects`', () => {
    const lamp = moduleOf('lamp', [{ id: 's', type: 'countSource', params: { seed: 7 } }, { id: 'm', type: 'countMeter', params: { seed: 7 } }, { id: 'g', type: 'gain' }], ['s.out>m.in', 's.out>g.in'], [], [['out', 'g', 'out']])
    const patch = patchOf([use('u', 'lamp'), { id: 'out', type: 'trackOut' }], ['u.out>out.in'])
    counts.clear()
    const fx = fxOf(patch, [lamp])
    play(fx, 10)
    expect(counts.get('source7')).toBe(10)
    expect(counts.get('meter7')).toBe(10)
    fx.setParam('u', ACTIVE_PARAM, 0)
    // Read at block 10's end, its fade over block 11 and into 12: after that nothing inside runs.
    play(fx, 3)
    const source = counts.get('source7') as number
    const meter = counts.get('meter7') as number
    play(fx, 20)
    expect(counts.get('source7')).toBe(source)
    expect(counts.get('meter7')).toBe(meter)
    // Stored off: nothing inside runs from the first frame.
    counts.clear()
    play(fxOf(patchOf([use('u', 'lamp', { active: 0 }), { id: 'out', type: 'trackOut' }], ['u.out>out.in']), [lamp]), 10)
    expect(counts.get('source7')).toBeUndefined()
    expect(counts.get('meter7')).toBeUndefined()
  })
})

describe('a use\'s socket wires (I4b "Module uses as scopes")', () => {
  /** A control into a compare node outside the use, the compare node into the use's socket: on above 0.5. */
  const switched = (value: number): Patch =>
    patchOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control', params: { value } }, { id: 'cmp', type: 'compare', params: { b: 0.5 } }, use('u', 'chain'), { id: 'out', type: 'trackOut' }],
      ['in.out>u.in', 'u.out>out.in', 'ctl.out>cmp.param:a', 'cmp.out>u.param:active'],
    )

  it('switch the use by the compare node, which is heard and sorted before every node inside it', () => {
    const scoped = flattenScopes(switched(1), [CHAIN])
    expect(scoped.scopes[0]?.sockets.map((wire) => wire.from)).toEqual([{ node: 'cmp', port: 'out' }])
    // The flat patch has no wire into the use's socket: the scope keeps it.
    expect(scoped.patch.connections.some((wire) => wire.to.port === 'param:active')).toBe(false)
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    const order = plan.stage.nodes.map((node) => node.id)
    const compare = order.indexOf('cmp')
    for (const inner of ['u/f', 'u/g']) expect(order.indexOf(inner)).toBeGreaterThan(compare)
    expect(plan.stage.nodes.find((node) => node.id === 'cmp')?.heard).toBe(true)
    expect(plan.stage.scopes?.[0]?.bindings).toHaveLength(1)
    // Off from the first frame by the compare node, on when it reads above 0.5, off again: the boundary fades each way.
    const fx = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount())
    fx.setParam('ctl', 'value', 0)
    const out = play(fx, 100, (block) => {
      if (block === 30) fx.setParam('ctl', 'value', 1)
      if (block === 70) fx.setParam('ctl', 'value', 0)
    })
    expect(out.subarray(0, 30 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(out.subarray(35 * BLOCK, 70 * BLOCK).some((value) => value !== 0)).toBe(true)
    // The control's value ramps over its smoothing, so the compare node crosses in block 71; read at its end, two fades (the chain's
    // filter keeps its input in its state) put the use off by block 76.
    expect(out.subarray(77 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(secondDifference(out)).toBeLessThan(-60)
    // A plan of the same patch without the wire keeps the flat patch's order.
    const plain = flattenScopes(patchOf([{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control' }, { id: 'cmp', type: 'compare' }, use('u', 'chain'), { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>out.in', 'ctl.out>cmp.param:a']), [CHAIN])
    const without = compileGraphPlan(plain.patch, { sampleRate: RATE, scopes: plain.scopes }, 1, 2)
    expect(without.stage.nodes.map((node) => node.id)).toEqual(compileGraphPlan(plain.patch, { sampleRate: RATE }, 1, 2).stage.nodes.map((node) => node.id))
  })
})

describe('readers outside a use read what its boundary makes of an output, through every view', () => {
  /** A constant source in a module of its own, its output read as a binding of an outer gain's `gain` and summed with another use's. */
  const LEVEL = moduleOf('level', [{ id: 'k', type: 'control', params: { value: 0.75 } }, { id: 'g', type: 'gain' }], ['k.out>g.in'], [], [['out', 'g', 'out']])

  it('a reader that sums two boundary points follows each one\'s fade, and hears the other alone once one is off', () => {
    const patch = patchOf(
      [{ id: 'in', type: 'trackIn' }, use('a', 'half'), use('b', 'chain'), { id: 'sum', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>a.in', 'in.out>b.in', 'a.out>sum.in', 'b.out>sum.in', 'sum.out>out.in'],
    )
    const reference = play(fxOf(patchOf([{ id: 'in', type: 'trackIn' }, use('b', 'chain'), { id: 'sum', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>b.in', 'b.out>sum.in', 'sum.out>out.in']), [CHAIN]), 60)
    const fx = fxOf(patch, [HALF, CHAIN])
    const out = play(fx, 60, (block) => {
      if (block === 20) fx.setParam('a', ACTIVE_PARAM, 0)
    })
    expect(secondDifference(out)).toBeLessThan(-60)
    // Once `a` is off its boundary is silent: the sum is `b` alone, the frames of the patch without `a`.
    for (let n = 21 * BLOCK + FADE; n < 60 * BLOCK; n++) expect(out[n], `at ${n}`).toBe(reference[n])
  })

  it('a reader whose parameter is bound to a boundary point holds its last value while the use is off, and comes back to it', () => {
    const patch = patchOf(
      [{ id: 'in', type: 'trackIn' }, use('lv', 'level'), { id: 'amp', type: 'gain', params: { gain: 0.1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>amp.in', 'lv.out>amp.param:gain', 'amp.out>out.in'],
    )
    const fx = fxOf(patch, [LEVEL])
    const gainOf = (): number => nodeOf(fx, 'amp').values[nodeOf(fx, 'amp').params.get('gain') as number] as number
    const signal = (n: number): number => (n >= 0 ? 0.5 : 0)
    const seen: number[] = []
    play(fx, 60, (block) => {
      if (block === 10) fx.setParam('lv/k', 'value', 0.5)
      if (block === 20) fx.setParam('lv', ACTIVE_PARAM, 0)
      if (block === 30) fx.setParam('lv/k', 'value', 0.2)
      if (block === 40) fx.setParam('lv', ACTIVE_PARAM, 1)
      seen.push(gainOf())
    }, BLOCK, signal)
    // Following 0.5 when switched off: held there through the fade and while off (rule 15), the 0.2 set meanwhile not heard.
    expect(seen.slice(15, 41).every((value) => value === 0.5)).toBe(true)
    // On again: back to its source over one fade, then following it.
    expect(seen[59]).toBeCloseTo(0.2, 6)
  })
})

describe('an install that fades a reader\'s inputs while the use it reads is not plainly active', () => {
  /** The chain's use into a filter (which keeps its input in its state); the new plan adds the input straight into the filter too. */
  const before = (whenInactive?: 'bypass'): Patch =>
    patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'chain', {}, whenInactive), { id: 'f', type: 'filter', params: { cutoff: 3000 } }, { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>f.in', 'f.out>out.in'])
  const after = (whenInactive?: 'bypass'): Patch =>
    patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'chain', {}, whenInactive), { id: 'f', type: 'filter', params: { cutoff: 3000 } }, { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>f.in', 'in.out>f.in', 'f.out>out.in'])

  /** Played over the install as the engine plays it: the running graph's changed inputs faded down, then the new graph's up. */
  const across = (whenInactive: 'bypass' | undefined, switchAt: number, installAt: number): Float32Array => {
    const fx = fxOf(before(whenInactive), [CHAIN])
    const out = new Float32Array(120 * BLOCK)
    let graph = fx
    let build: ReturnType<typeof fxGraphBuild> | null = null
    for (let block = 0; block < 120; block++) {
      if (block === switchAt) graph.setParam('u', ACTIVE_PARAM, 0)
      if (block === installAt) {
        const scoped = flattenScopes(after(whenInactive), [CHAIN])
        const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
        build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
        build.stage.fadeDown()
      }
      if (block === installAt + 2 && build !== null) {
        const next = new FxGraph(build.plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
        next.adopt(fx, build)
        build.stage.startFades()
        graph = next
      }
      const frames = graph.process([Float32Array.from({ length: BLOCK }, (_, i) => sine(block * BLOCK + i))], BLOCK)[0] as Float32Array
      out.set(frames.subarray(0, BLOCK), block * BLOCK)
    }
    finalState = switchState(nodeOf(graph, 'u'))
    return out
  }
  let finalState = -1

  it('off, bypassed and in mid-fade: no corner above −60 dBFS', () => {
    const cases: ReadonlyArray<readonly [string, 'bypass' | undefined, number]> = [
      ['off', undefined, 30],
      ['bypassed', 'bypass', 30],
      // Read at block 41's end: the use fades over blocks 42 and 43, the new graph installed at 42, mid-fade (its fade carried on).
      ['off in mid-fade', undefined, 41],
      ['bypassed in mid-fade', 'bypass', 41],
    ]
    for (const [name, whenInactive, switchAt] of cases) {
      const out = across(whenInactive, switchAt, 40)
      expect(secondDifference(out, 2), name).toBeLessThan(-60)
      // Off (or bypassed) once the fade is done, in the new graph: its state carried through the install.
      expect(finalState, name).toBe(OFF)
    }
  })
})

describe('uses in an instrument\'s voices', () => {
  /** A layer: a counting source into a gain at `level`; its count is its seed's. */
  const layer = (seed: number, level: number): ModuleDefinition => moduleOf(`layer${seed}`, [{ id: 's', type: 'countSource', params: { seed } }, { id: 'g', type: 'gain', params: { gain: level } }], ['s.out>g.in'], [], [['out', 'g', 'out']])
  const instrumentOf = (patch: Patch, modules: readonly ModuleDefinition[], voices = 4): Instrument => {
    const scoped = flattenScopes(patch, modules)
    return new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount())
  }

  it('velocity layers: two voices on different layers each run only their own, from their first frame', () => {
    // Layer 1 above 0.5 of velocity, layer 2 below: each use switched by a compare node of the note's velocity.
    const patch = patchOf(
      [{ id: 'note', type: 'note' }, { id: 'hi', type: 'compare', params: { b: 0.5 } }, { id: 'lo', type: 'compare', params: { a: 0.5 } }, use('a', 'layer1'), use('b', 'layer2'), { id: 'out', type: 'output' }],
      ['note.velocity>hi.param:a', 'note.velocity>lo.param:b', 'hi.out>a.param:active', 'lo.out>b.param:active', 'a.out>out.in', 'b.out>out.in'],
    )
    counts.clear()
    const instrument = instrumentOf(patch, [layer(1, 0.5), layer(2, 0.25)])
    instrument.noteOn(60, 0.9)
    const loud = Array.from(instrument.render(BLOCK)[0] as Float32Array)
    expect(counts.get('source1')).toBe(1)
    expect(counts.get('source2')).toBeUndefined()
    // Layer 1 alone from the first frame: 0.25 × 0.5.
    expect(loud.every((value) => value === 0.125)).toBe(true)
    instrument.noteOn(64, 0.3)
    instrument.render(BLOCK)
    expect(counts.get('source1')).toBe(2)
    expect(counts.get('source2')).toBe(1)
    for (let b = 0; b < 10; b++) instrument.render(BLOCK)
    expect(counts.get('source1')).toBe(12)
    expect(counts.get('source2')).toBe(11)
    // Both voices sound, each its own layer: 0.125 + 0.0625.
    expect((instrument.render(BLOCK)[0] as Float32Array)[0]).toBe(Math.fround(0.125 + 0.0625))
  })

  it('a use with nodes in the global and the voice stages switches in both, off and on again with one fade', () => {
    // A knob inside (global: the same for every voice) sets the gain of a sine inside (a voice node).
    const knobbed = moduleOf('knobbed', [{ id: 'note', type: 'note' }, { id: 'k', type: 'control', params: { value: 0.5 } }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'k.out>g.param:gain'], [], [['out', 'g', 'out']])
    const patch = patchOf([use('u', 'knobbed'), { id: 'out', type: 'output' }], ['u.out>out.in'])
    const scoped = flattenScopes(patch, [knobbed])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    expect(plan.global.scopes?.map((scope) => scope.id)).toEqual(['u'])
    expect(plan.voice.scopes?.map((scope) => scope.id)).toEqual(['u'])
    const instrument = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    const reference = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(57, 1)
    reference.noteOn(57, 1)
    const out = new Float32Array(80 * BLOCK)
    const dry = new Float32Array(80 * BLOCK)
    for (let b = 0; b < 80; b++) {
      if (b === 30) instrument.setParam('u', ACTIVE_PARAM, 0)
      if (b === 50) instrument.setParam('u', ACTIVE_PARAM, 1)
      out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      dry.set((reference.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    // The 220 Hz tone at half scale has its own second difference (about −67.6 dBFS): the switch adds no more than 3 dB to it.
    expect(secondDifference(out, 2 * BLOCK)).toBeLessThan(Math.min(-60, secondDifference(dry, 2 * BLOCK) + 3))
    expect(out.subarray(31 * BLOCK + FADE, 51 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(switchState(instrument.running().global.byId.get('u') as RunningNode)).toBe(RUNNING)
    expect(out.subarray(60 * BLOCK).some((value) => value !== 0)).toBe(true)
  })
})

describe('a curve on a use\'s switch (automation)', () => {
  it('reaches every part of the use, by its flat id: read at the block\'s end as a node\'s, off then on again', () => {
    const knobbed = moduleOf('curved', [{ id: 'note', type: 'note' }, { id: 'k', type: 'control', params: { value: 0.5 } }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'k.out>g.param:gain'], [], [['out', 'g', 'out']])
    const scoped = flattenScopes(patchOf([use('u', 'curved'), { id: 'out', type: 'output' }], ['u.out>out.in']), [knobbed])
    const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(60, 1)
    const curve = (value: number): void => {
      instrument.clearAutomation()
      instrument.setAutomationCurve('u', ACTIVE_PARAM, new Float64Array(BLOCK).fill(value))
    }
    const states = (): number[] => {
      const voice = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!
      return [switchState(instrument.running().global.byId.get('u') as RunningNode), switchState(voice.byId.get('u') as RunningNode)]
    }
    for (let b = 0; b < 4; b++) {
      curve(1)
      instrument.render(BLOCK)
    }
    expect(states()).toEqual([RUNNING, RUNNING])
    curve(0)
    instrument.render(BLOCK)
    // Read at the block's end: fading out from the next block, in both parts.
    expect(states()).toEqual([LEAVING, LEAVING])
    for (let b = 0; b < 3; b++) instrument.render(BLOCK)
    expect(states()).toEqual([OFF, OFF])
    expect(Math.max(...Array.from(instrument.render(BLOCK)[0] as Float32Array, Math.abs))).toBe(0)
    curve(1)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    expect(states()).toEqual([RUNNING, RUNNING])
  })
})

describe('an install that changes only a use\'s `whenInactive`', () => {
  const install = (fx: FxGraph, patch: Patch, modules: readonly ModuleDefinition[]): { next: FxGraph; ducks: boolean; kept: boolean } => {
    const scoped = flattenScopes(patch, modules)
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    const kept = nodeOf(next, 'u/f').runs[0] === nodeOf(fx, 'u/f').runs[0]
    next.adopt(fx, build)
    build.stage.startFades()
    return { next, ducks: build.ducks, kept }
  }

  it('on an active use keeps every node, does not duck and changes nothing in the output', () => {
    const reference = play(fxOf(through('chain'), [CHAIN]), 60)
    const fx = fxOf(through('chain'), [CHAIN])
    const first = play(fx, 30)
    const { next, ducks, kept } = install(fx, through('chain', {}, 'bypass'), [CHAIN])
    expect([ducks, kept]).toEqual([false, true])
    const rest = new Float32Array(30 * BLOCK)
    for (let b = 0; b < 30; b++) rest.set((next.process([Float32Array.from({ length: BLOCK }, (_, i) => sine((30 + b) * BLOCK + i))], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    expect([...first, ...rest]).toEqual(Array.from(reference))
  })

  it('on an off use fades from silence to the bypass over one fade, and back, with no corner above −60 dBFS', () => {
    const fx = fxOf(through('chain', { active: 0 }), [CHAIN])
    const out = new Float32Array(90 * BLOCK)
    let graph = fx
    for (let b = 0; b < 90; b++) {
      if (b === 30 || b === 60) {
        const step = install(graph, through('chain', { active: 0 }, b === 30 ? 'bypass' : undefined), [CHAIN])
        expect([step.ducks, step.kept]).toEqual([false, true])
        graph = step.next
      }
      out.set((graph.process([Float32Array.from({ length: BLOCK }, (_, i) => sine(b * BLOCK + i))], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    expect(secondDifference(out)).toBeLessThan(-60)
    expect(out.subarray(0, 30 * BLOCK).every((value) => value === 0)).toBe(true)
    for (let n = 30 * BLOCK + FADE; n < 60 * BLOCK; n++) expect(out[n]).toBe(sine(n))
    expect(out.subarray(60 * BLOCK + FADE).every((value) => value === 0)).toBe(true)
  })
})

describe('an install that changes what is inside a use', () => {
  /** The chain with a gain more between its filter and its gain. */
  const LONGER = moduleOf('chain', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'x', type: 'gain', params: { gain: 0.9 } }, { id: 'g', type: 'gain', params: { gain: 0.8 } }], ['f.out>x.in', 'x.out>g.in'], [['in', 'f', 'in']], [['out', 'g', 'out']])
  const ducksOver = (params: Record<string, number>, setOff: boolean): boolean => {
    const fx = fxOf(through('chain', params), [CHAIN])
    if (setOff) fx.setParam('u', ACTIVE_PARAM, 0)
    play(fx, 10)
    const scoped = flattenScopes(through('chain', params), [LONGER])
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    return fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete().ducks
  }

  it('does not duck when the use is off in the running graph and stays off by the new plan\'s value; ducks when it is heard', () => {
    expect(ducksOver({}, false)).toBe(true)
    expect(ducksOver({ active: 0 }, false)).toBe(false)
    // Off by a set only: the new plan stores it on, so the change may be heard.
    expect(ducksOver({}, true)).toBe(true)
  })
})

describe('a use with nodes inside that keep their input in their state (ADR-0008 rules 3 and 4)', () => {
  const ECHO = moduleOf('echo', [{ id: 'd', type: 'delay', params: { time: 0.05, mix: 0.5, feedback: 0 } }], [], [['in', 'd', 'in']], [['out', 'd', 'out']])
  const LATE = moduleOf('late', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['l.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
  const ROOM = moduleOf('room', [{ id: 'r', type: 'reverb', params: { mix: 0.5 } }], [], [['in', 'r', 'in']], [['out', 'r', 'out']])
  /** A use of `module` switched off at block 40 and on again at `on` (128-frame times), bypassed or not: the largest second difference. */
  const switched = (module: ModuleDefinition, on: number, whenInactive: 'bypass' | undefined, frames: number): number => {
    const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
    const fx = fxOf(through(module.id, {}, whenInactive), [module])
    const blocks = Math.ceil(((on + 60) * BLOCK) / frames)
    const out = play(
      fx,
      blocks,
      (block) => {
        if (at(block, 40)) fx.setParam('u', ACTIVE_PARAM, 0)
        if (at(block, on)) fx.setParam('u', ACTIVE_PARAM, 1)
      },
      frames,
    )
    // Its margin under its bound (min(−60, the unswitched render + 20 dB)) taken from −60: under −60 when it passes.
    return secondDifference(out, 2 * BLOCK) - bound(play(fxOf(through(module.id), [module]), blocks, undefined, frames)) - 60
  }
  const cases: ReadonlyArray<readonly [string, ModuleDefinition, number, 'bypass' | undefined]> = [
    ['a 50 ms delay, on after 40 blocks off (reset on the wake)', ECHO, 80, undefined],
    ['a 50 ms delay, on after 2 blocks off (resumed where it froze)', ECHO, 42, undefined],
    ['a 50 ms delay, out of bypass after 40 blocks', ECHO, 80, 'bypass'],
    ['the 64-frame node, out of bypass after 40 blocks', LATE, 80, 'bypass'],
    ['a reverb, on after 40 blocks off', ROOM, 80, undefined],
    ['a reverb, on after 2 blocks off', ROOM, 42, undefined],
    ['a reverb, out of bypass after 40 blocks', ROOM, 80, 'bypass'],
  ]
  for (const [name, module, on, whenInactive] of cases) {
    it(`${name}: what it takes in after the wake, and what froze in it, start from silence; no corner above −60 dBFS at blocks of 128, 37 and 1`, () => {
      for (const frames of [128, 37, 1]) expect(switched(module, on, whenInactive, frames), `${frames}`).toBeLessThan(-60)
    })
  }

  it('off, the inner inputs fade first, unheard as a fade of their own, then the boundary: a delay\'s echo of the sine ends in silence', () => {
    const fx = fxOf(through('echo'), [ECHO])
    const plan = fx.running().stage.scopes as NonNullable<ReturnType<FxGraph['running']>['stage']['scopes']>
    expect((plan.switches[0] as { span: number }).span).toBe(2 * FADE)
    const out = play(fx, 60, (block) => {
      if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
    })
    // Two fades from block 41: silent after.
    expect(out.subarray(41 * BLOCK + 2 * FADE).every((value) => value === 0)).toBe(true)
    expect(secondDifference(out, 2 * BLOCK)).toBeLessThan(-60)
  })
})

describe('a bypass pair whose input no inner path joins to its output', () => {
  // Rewritten from the refill's compile-time refusal: a pair with no inner path is refused in the definition (`bypassPairs`, ADR-0008
  // rule 14), which the shape, the patcher and `flattenScopes` read, so no such pair reaches the plan; the plan takes none out of its own.
  it('changes nothing of the flat patch\'s plan, and the plan refuses nothing of its own (the definition does: `bypassPairs`)', () => {
    // The input feeds only an inner gain nobody reads; the output is an inner oscillator's. A gain before the use, after Track in.
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }], [], [['in', 'g', 'in']], [['out', 'osc', 'out']])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, { id: 'pre', type: 'gain', params: { gain: 0.5 } }, use('u', 'apart', { active: 0 }, 'bypass'), { id: 'out', type: 'trackOut' }], ['in.out>pre.in', 'pre.out>u.in', 'u.out>out.in'])
    const scoped = flattenScopes(patch, [apart])
    const plain = compileGraphPlan(scoped.patch, { sampleRate: RATE }, 1, 2)
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    expect(plan.stage.nodes).toEqual(plain.stage.nodes)
    expect(plan.buffers).toEqual(plain.buffers)
    expect(scoped.scopes[0]?.bypass).toEqual([])
    expect(plan.stage.scopes?.[0]?.refused).toBeUndefined()
    // Bypassed, it is off at that output, as a use without pairs is.
    expect(play(fxOf(patch, [apart]), 10).every((value) => value === 0)).toBe(true)
  })

  it('moves no node into another stage and adds no boundary: two notes keep their two voices (review round 2)', () => {
    // in → g, out ← an oscillator with its own note; fed from a delay, a shared node. A wire of the sort from the delay to the oscillator
    // would move the oscillator, and the Output after it, into the shared stage: one voice for both notes.
    const own = moduleOf('own', [{ id: 'note', type: 'note' }, { id: 'g', type: 'gain' }, { id: 'osc2', type: 'oscillator', params: { waveform: 0 } }], ['note.pitch>osc2.param:pitch'], [['in', 'g', 'in']], [['out', 'osc2', 'out']])
    const patch = patchOf(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'd', type: 'delay' }, use('u', 'own'), { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>u.in', 'u.out>out.in'],
    )
    const scoped = flattenScopes(patch, [own])
    const plain = compileInstrumentPlan(scoped.patch, { sampleRate: RATE })
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    for (const stage of ['global', 'voice', 'shared'] as const) expect(plan[stage].nodes).toEqual(plain[stage].nodes)
    expect([plan.boundaries, plan.voiceSum, plan.mix]).toEqual([plain.boundaries, plain.voiceSum, plain.mix])
    expect(plan.buffers.slice(0, plain.buffers.length)).toEqual(plain.buffers)
    const render = (withScopes: boolean): Float32Array => {
      const instrument = new Instrument(withScopes ? plan : plain, RATE, 4, SAMPLES, 120, undefined, createNonFiniteCount())
      instrument.noteOn(57, 1)
      instrument.noteOn(64, 1)
      const out = new Float32Array(20 * BLOCK)
      for (let b = 0; b < 20; b++) out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      return out
    }
    expect(render(true)).toEqual(render(false))
  })

  it('whose source is downstream of its output: the order the flat patch\'s (a pair adds no wire of the sort)', () => {
    // in → g, out ← an oscillator; wired u.out → a, a → u.in. Rewritten from the refill's compile-time refusal (`bypassPairs` refuses it).
    const apart = moduleOf('apart', [{ id: 'g', type: 'gain' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }], [], [['in', 'g', 'in']], [['out', 'osc', 'out']])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'apart', { active: 0 }, 'bypass'), { id: 'a', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['u.out>a.in', 'a.out>u.in', 'a.out>out.in'])
    const scoped = flattenScopes(patch, [apart])
    const plain = compileGraphPlan(scoped.patch, { sampleRate: RATE }, 1, 2)
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    expect(plan.stage.nodes).toEqual(plain.stage.nodes)
    expect(plan.buffers).toEqual(plain.buffers)
    expect(scoped.scopes[0]?.bypass).toEqual([])
    expect(plan.stage.scopes?.[0]?.refused).toBeUndefined()
    expect(play(fxOf(patch, [apart]), 10).every((value) => value === 0)).toBe(true)
  })
})

describe('review round 1: what an off or fading use leaves, at its edges', () => {
  /** The largest |x[n] − 2x[n−1] + x[n−2]| of `signal` from `from`, in dBFS, and the frame it is at. */
  const worst = (signal: Float32Array, from: number): number => secondDifference(signal, from)

  it('a sink inside a use falls silent with the use\'s fade and stays silent: an insert graph\'s Track out, an instrument\'s Output', () => {
    const tail = moduleOf('tail', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'o', type: 'trackOut' }], ['g.out>o.in'], [['in', 'g', 'in']], [])
    const fx = fxOf(patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'tail')], ['in.out>u.in']), [tail])
    const out = play(fx, 60, (block) => {
      if (block === 20) fx.setParam('u', ACTIVE_PARAM, 0)
    })
    expect(worst(out, 2 * BLOCK)).toBeLessThan(-60)
    expect(out.subarray(21 * BLOCK + FADE).every((value) => value === 0)).toBe(true)
    const synth = moduleOf('synth', [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>out.in'], [], [])
    const scoped = flattenScopes(patchOf([use('u', 'synth')], []), [synth])
    const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(45, 1)
    const voice = new Float32Array(60 * BLOCK)
    for (let b = 0; b < 60; b++) {
      if (b === 20) instrument.setParam('u', ACTIVE_PARAM, 0)
      voice.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    expect(worst(voice, 2 * BLOCK)).toBeLessThan(-60)
    expect(voice.subarray(21 * BLOCK + FADE).every((value) => value === 0)).toBe(true)
    // Silent, its voice ends once released, as a voice with nothing sounding does.
    instrument.noteOff(45)
    for (let b = 0; b < 40; b++) instrument.render(BLOCK)
    expect(instrument.activeVoiceCount).toBe(0)
  })

  it('a pair whose inner path crosses from the voice stage into the shared one is passed per stage part, the plan the flat patch\'s', () => {
    // Rewritten from the refill's refusal (I4b "Module uses as scopes": a pair is passed per stage part). A voice filter into a shared
    // delay: the voice part passes the input into the filter's output, the voices' sum carries it over, the shared part passes it on.
    const fxm = moduleOf('fxm', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'd', type: 'delay', params: { mix: 0.3 } }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
    const patch = patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, use('u', 'fxm', { active: 0 }, 'bypass'), { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'u.out>out.in'])
    const scoped = flattenScopes(patch, [fxm])
    const plain = compileInstrumentPlan(scoped.patch, { sampleRate: RATE })
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    expect(plan.shared.nodes.map((node) => node.id)).toContain('u/d')
    for (const stage of ['global', 'voice', 'shared'] as const) expect(plan[stage].nodes).toEqual(plain[stage].nodes)
    expect([plan.buffers, plan.boundaries, plan.voiceSum, plan.mix]).toEqual([plain.buffers, plain.boundaries, plain.voiceSum, plain.mix])
    expect(plan.voice.scopes?.[0]?.points.map((point) => [point.kind, point.paired])).toEqual([['crossing', true]])
    expect(plan.shared.scopes?.[0]?.points.map((point) => [point.kind, point.paired])).toEqual([['port', true]])
    expect(plan.shared.scopes?.[0]?.refused).toBeUndefined()
  })

  it('a pair whose input is a voice node that is a boundary already passes the voices\' sum in the shared stage, the plan the flat patch\'s', () => {
    // A shared node reads g too: g's voice sum is a boundary of the flat patch's plan, which the pass reads.
    const fxm = moduleOf('fxm', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'd', type: 'delay', params: { mix: 0.3 } }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
    const patch = patchOf(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, { id: 'e', type: 'delay', params: { mix: 0 } }, use('u', 'fxm', { active: 0 }, 'bypass'), { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'g.out>e.in', 'u.out>out.in'],
    )
    const scoped = flattenScopes(patch, [fxm])
    const plain = compileInstrumentPlan(scoped.patch, { sampleRate: RATE })
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    expect(plain.boundaries.map((boundary) => boundary.key)).toContain('g:out')
    expect([plan.boundaries, plan.voiceSum, plan.mix]).toEqual([plain.boundaries, plain.voiceSum, plain.mix])
    expect(plan.shared.scopes?.[0]?.bypass?.pairs).toHaveLength(1)
    const instrument = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(45, 1)
    let loudest = 0
    for (let b = 0; b < 20; b++) for (const value of instrument.render(BLOCK)[0] as Float32Array) loudest = Math.max(loudest, Math.abs(value))
    expect(loudest).toBeGreaterThan(0.09)
  })

  it('a pair input summed from another use\'s output and a plain source: that use\'s fade is in the pass, no corner above −60 dBFS', () => {
    const patch = patchOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'pre', type: 'gain', params: { gain: 0.3 } }, use('a', 'half'), use('b', 'chain', { active: 0 }, 'bypass'), { id: 'out', type: 'trackOut' }],
      ['in.out>a.in', 'in.out>pre.in', 'a.out>b.in', 'pre.out>b.in', 'b.out>out.in'],
    )
    const fx = fxOf(patch, [HALF, CHAIN])
    const out = play(fx, 60, (block) => {
      if (block === 40) fx.setParam('a', ACTIVE_PARAM, 0)
    })
    expect(worst(out, 2 * BLOCK)).toBeLessThan(-60)
  })

  it('a shared node bound across `newest` to a voice use\'s output holds its last value while the use is off, as a node\'s binding does', () => {
    const vm = moduleOf('vm', [{ id: 'note', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['note.velocity>g.in'], [], [['out', 'g', 'out']])
    const patch = patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'd', type: 'delay', params: { mix: 0.2 } }, use('u', 'vm'), { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'u.out>d.param:mix', 'd.out>out.in'])
    const scoped = flattenScopes(patch, [vm])
    const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(57, 0.8)
    const mix: number[] = []
    for (let b = 0; b < 40; b++) {
      if (b === 10) instrument.setParam('u', ACTIVE_PARAM, 0)
      instrument.render(BLOCK)
      const d = instrument.running().shared.byId.get('d') as RunningNode
      mix.push(d.values[d.params.get('mix') as number] as number)
    }
    expect(mix.slice(5).every((value) => value === Math.fround(0.8))).toBe(true)
  })

  it('a node inside a use in its own fade off while the use fades too: its last frames reach the boundary, no corner above −60 dBFS', () => {
    for (const [name, spec] of [['filter 150 Hz, resonance 15', { type: 'filter', params: { cutoff: 150, resonance: 15 } }], ['delay', { type: 'delay', params: { time: 0.05, mix: 0.5, feedback: 0.5 } }], ['reverb', { type: 'reverb', params: { mix: 0.5 } }]] as const) {
      const one = moduleOf('one', [{ id: 'x', ...spec }], [], [['in', 'x', 'in']], [['out', 'x', 'out']])
      for (const [x, u] of [[40, 41], [40, 40], [40, 42]] as const) {
        for (const whenInactive of [undefined, 'bypass'] as const) {
          const fx = fxOf(through('one', {}, whenInactive), [one])
          const out = play(fx, 80, (block) => {
            if (block === x) fx.setParam('u/x', ACTIVE_PARAM, 0)
            if (block === u) fx.setParam('u', ACTIVE_PARAM, 0)
          })
          expect(worst(out, 2 * BLOCK), `${name}, node off at ${x}, use at ${u}, ${whenInactive ?? 'off'}`).toBeLessThan(-60)
        }
      }
    }
  })

  it('an install over a use in its fade: the new graph takes its state as it is at the install, no corner above −60 dBFS', () => {
    const modules = [
      moduleOf('chain', [{ id: 'f', type: 'delay', params: { time: 0.05, mix: 0.5, feedback: 0.5 } }, { id: 'g', type: 'gain', params: { gain: 0.8 } }], ['f.out>g.in'], [['in', 'f', 'in']], [['out', 'g', 'out']]),
      moduleOf('chain', [{ id: 'f', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 0.8 } }], ['f.out>g.in'], [['in', 'f', 'in']], [['out', 'g', 'out']]),
      CHAIN,
    ]
    const shape = (wired: boolean, whenInactive?: 'bypass'): Patch =>
      patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'chain', {}, whenInactive), { id: 'f', type: 'filter', params: { cutoff: 3000 } }, { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>f.in', ...(wired ? ['in.out>f.in'] : []), 'f.out>out.in'])
    for (const [m, module] of modules.entries()) {
      for (const whenInactive of [undefined, 'bypass'] as const) {
        for (const direction of ['off', 'on'] as const) {
          for (let at = 37; at <= 44; at++) {
            const fx = fxOf(shape(false, whenInactive), [module])
            let graph = fx
            let build: ReturnType<typeof fxGraphBuild> | null = null
            const out = new Float32Array(90 * BLOCK)
            for (let b = 0; b < 90; b++) {
              if (direction === 'on' && b === 20) graph.setParam('u', ACTIVE_PARAM, 0)
              if (b === at) graph.setParam('u', ACTIVE_PARAM, direction === 'off' ? 0 : 1)
              if (b === 40) {
                const scoped = flattenScopes(shape(true, whenInactive), [module])
                build = fxGraphBuild(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, fx.running()).complete()
                build.stage.fadeDown()
              }
              if (b === 42 && build !== null) {
                const next = new FxGraph(build.plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
                next.adopt(fx, build)
                build.stage.startFades()
                graph = next
              }
              out.set((graph.process([Float32Array.from({ length: BLOCK }, (_, i) => sine(b * BLOCK + i))], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
            }
            expect(worst(out, 2 * BLOCK), `module ${m}, ${whenInactive ?? 'off'}, ${direction} at ${at}`).toBeLessThan(-60)
            expect(switchState(nodeOf(graph, 'u'))).toBe(direction === 'off' ? OFF : RUNNING)
          }
        }
      }
    }
  }, 60_000)

  it('a node with a latency line inside an off use: its line is fed silence while the use is off, and passes in line once it wakes', () => {
    // Rewritten from the refill's "keeps its line fed" (I4b "Module uses as scopes": a member's line takes the inner input fade on its whole
    // input while the use fades and is fed silence while the use is off): two fades on the wake (outputs, then the inner inputs), then the
    // line's 64 frames, before the bypass is the input in line again.
    const node = moduleOf('ma', [{ id: 'x', type: 'latent64', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['x.out>g.in'], [['in', 'x', 'in']], [['out', 'g', 'out']])
    const inner = moduleOf('il', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['l.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
    const shared = moduleOf('ob2', [use('i', 'il', { active: 0 }, 'bypass')], [], [['in', 'i', 'in']], [['out', 'i', 'out']])
    for (const [label, modules, id] of [['a node', [node], 'ma'], ['an inner use on the outer boundary', [inner, shared], 'ob2']] as const) {
      for (const frames of [128, 37, 1]) {
        const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
        const fx = fxOf(through(id), modules)
        const out = play(fx, Math.ceil((100 * BLOCK) / frames), (block) => {
          if (at(block, 40)) fx.setParam('u', ACTIVE_PARAM, 0)
          if (at(block, 80)) fx.setParam('u', ACTIVE_PARAM, 1)
        }, frames)
        expect(worst(out, 2 * BLOCK), `${label}, blocks of ${frames}`).toBeLessThan(bound(play(fxOf(through(id), modules), Math.ceil((100 * BLOCK) / frames), undefined, frames)))
        for (let n = 86 * BLOCK; n < 100 * BLOCK; n++) expect(out[n]).toBe(sine(n - LATENCY))
      }
    }
  })
})

describe('a use\'s output read from inside the use in a later stage (the Design\'s accepted limit)', () => {
  it('passes the use\'s fade twice, for the fade\'s length: a voice node inside reading the use\'s own global control', () => {
    // The control inside is a global node and one of the use's outputs (wired nowhere outside): its buffer holds what the boundary makes
    // of it, the one signal that crosses into the voice stage, so the gain inside reads the fade too (no swap in a later stage). Rewritten
    // from the refill's "keeps what its producer wrote" (I4b "Module uses as scopes": a member in a later stage passes the fade twice).
    const m = moduleOf('m', [{ id: 'note', type: 'note' }, { id: 'k', type: 'control', params: { value: 0.5 } }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'k.out>g.param:gain'], [], [['out', 'g', 'out'], ['k', 'k', 'out']])
    const scoped = flattenScopes(patchOf([use('u', 'm'), { id: 'out', type: 'output' }], ['u.out>out.in']), [m])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    // A port point in the global stage, with no reader inside it there (the gain is in the voice stage).
    expect(plan.global.scopes?.[0]?.points.map((point) => [point.kind, point.readers])).toEqual([['port', []]])
    const instrument = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    const reference = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(57, 1)
    reference.noteOn(57, 1)
    const gains: number[] = []
    const out = new Float32Array(40 * BLOCK)
    const dry = new Float32Array(40 * BLOCK)
    for (let b = 0; b < 40; b++) {
      if (b === 20) instrument.setParam('u', ACTIVE_PARAM, 0)
      out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      dry.set((reference.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      const g = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('u/g') as RunningNode
      gains.push(g.values[g.params.get('gain') as number] as number)
    }
    // Before the switch, the control's value; during the fade, the faded one (above 0, below 0.5).
    expect(gains.slice(0, 21).every((value) => value === Math.fround(0.5))).toBe(true)
    expect(gains.slice(21, 23).some((value) => value > 0 && value < 0.5)).toBe(true)
    // The double fade is a fade still: no corner above the bound, and silence once it is done.
    expect(secondDifference(out, 2 * BLOCK)).toBeLessThan(Math.min(-60, secondDifference(dry, 2 * BLOCK) + 3))
    expect(out.subarray(21 * BLOCK + FADE).every((value) => value === 0)).toBe(true)
  })
})

describe('review round 2: what reads a buffer written outside a use, and what feeds a line inside one', () => {
  /** What the graph's sends add to the return `ret` (its left channel), and its output's left channel, as `play` renders. */
  const playSends = (fx: FxGraph, blocks: number, before?: (block: number) => void, frames = BLOCK): { out: Float32Array; bus: Float32Array } => {
    const out = new Float32Array(blocks * frames)
    const bus = new Float32Array(blocks * frames)
    let b = 0
    const sends = {
      add: (track: string, source: ReadonlyArray<Float32Array>, amount: number, n: number, offset = 0): void => {
        if (track !== 'ret') return
        for (let i = 0; i < n; i++) bus[b * frames + offset + i] = (bus[b * frames + offset + i] as number) + Math.fround((source[0] as Float32Array)[i] as number * amount)
      },
    }
    for (b = 0; b < blocks; b++) {
      before?.(b)
      const left = fx.process([Float32Array.from({ length: frames }, (_, i) => sine(b * frames + i))], frames, { sends })[0] as Float32Array
      out.set(left.subarray(0, frames), b * frames)
    }
    return { out, bus }
  }
  const SEND = { id: 's', type: 'send', params: { amount: 1 }, trackId: 'ret' } as unknown as { id: string; type: string }
  const same = (a: Float32Array, b: Float32Array): boolean => a.every((value, n) => value - (b[n] as number) === 0)
  const worst = (signal: Float32Array, from: number): number => secondDifference(signal, from)

  it('an instrument\'s Output inside a use reading an outer node in place: the outer reader is untouched, the Output fades and stays silent', () => {
    // osc → g; g → u (an Output alone inside), g → b (0.5) → Output. Off, only b's path is heard, from the fade's end, as without the use.
    const tail = moduleOf('tail', [{ id: 'o', type: 'output' }], [], [['in', 'o', 'in']], [])
    const nodes: Parameters<typeof patchOf>[0] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, { id: 'b', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }]
    const wires = ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>b.in', 'b.out>out.in']
    const render = (patch: Patch, off: boolean): Float32Array => {
      const scoped = flattenScopes(patch, [tail])
      const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
      instrument.noteOn(57, 1)
      const out = new Float32Array(60 * BLOCK)
      for (let b = 0; b < 60; b++) {
        if (off && b === 20) instrument.setParam('u', ACTIVE_PARAM, 0)
        out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return out
    }
    const patch = patchOf([...nodes, use('u', 'tail')], [...wires, 'g.out>u.in'])
    const scoped = flattenScopes(patch, [tail])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    // Its input is the outer gain's output, which `b` reads too: the Output inside reads it through an input of its own, and no point is
    // on it (the readers outside read it untouched).
    expect(plan.voice.sinkInputs).toHaveLength(1)
    expect(plan.voice.scopes?.[0]?.points).toEqual([])
    const out = render(patch, true)
    const dry = render(patch, false)
    const alone = render(patchOf(nodes, wires), false)
    expect(same(out.subarray(0, 20 * BLOCK), dry.subarray(0, 20 * BLOCK))).toBe(true)
    expect(same(out.subarray(21 * BLOCK + FADE), alone.subarray(21 * BLOCK + FADE))).toBe(true)
    expect(worst(out, 2 * BLOCK)).toBeLessThan(bound(dry))
  })

  it('a Send inside a use reading an outer node directly, which an outer reader reads too: the outer path untouched, the send fades out', () => {
    const sender = moduleOf('sender', [SEND], [], [['in', 's', 'in']], [])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain', params: { gain: 1 } }, { id: 'b', type: 'gain', params: { gain: 0.5 } }, use('u', 'sender'), { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'a.out>u.in', 'a.out>b.in', 'b.out>out.in'])
    for (const frames of [128, 37, 1]) {
      const blocks = Math.ceil((60 * BLOCK) / frames)
      const fx = fxOf(patch, [sender])
      const switched = playSends(fx, blocks, (block) => {
        if (block === Math.ceil((20 * BLOCK) / frames)) fx.setParam('u', ACTIVE_PARAM, 0)
      }, frames)
      const dry = playSends(fxOf(patch, [sender]), blocks, undefined, frames)
      expect(same(switched.out, dry.out), `blocks of ${frames}`).toBe(true)
      expect(worst(switched.bus, 2 * BLOCK), `blocks of ${frames}`).toBeLessThan(bound(dry.bus))
      expect(switched.bus.subarray(22 * BLOCK + FADE).every((value) => value === 0)).toBe(true)
    }
  })

  it('a Send inside a use reads what leaves the use (the t-send cases): its bus fades out and in, silent while off, at blocks of 128, 37 and 1', () => {
    const A = moduleOf('sa', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'h', type: 'gain', params: { gain: 1 } }, SEND], ['g.out>h.in', 'g.out>s.in'], [['in', 'g', 'in']], [['out', 'h', 'out']])
    const B = moduleOf('sb', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, SEND], ['g.out>s.in'], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const C = moduleOf('sc', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, SEND], [], [['in', 'g', 'in'], ['in2', 's', 'in']], [['out', 'g', 'out']])
    const D = moduleOf('sd', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, SEND], ['g.out>s.in'], [['in', 'g', 'in'], ['in2', 's', 'in']], [['out', 'g', 'out']])
    /** *Track in* into both inputs of a use of `module`, *Track out* after it. */
    const both = (module: string): Patch => patchOf([{ id: 'in', type: 'trackIn' }, use('u', module), { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'in.out>u.in2', 'u.out>out.in'])
    const E = moduleOf('se', [{ id: 'd', type: 'delay', params: { time: 0.05, mix: 0.5, feedback: 0.5 } }, SEND], ['d.out>s.in'], [['in', 'd', 'in']], [['out', 'd', 'out']])
    const Fi = moduleOf('sfi', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, SEND], ['g.out>s.in'], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const Fo = moduleOf('sfo', [use('i', 'sfi'), { id: 'h', type: 'gain', params: { gain: 1 } }], ['i.out>h.in'], [['in', 'i', 'in']], [['out', 'h', 'out']])
    const cases: ReadonlyArray<readonly [string, Patch, readonly ModuleDefinition[]]> = [
      ['an inner buffer no output exposes', through('sa'), [A]],
      ['the use\'s output', through('sb'), [B]],
      ['the use\'s output, bypassed', through('sb', {}, 'bypass'), [B]],
      ['the use\'s input', both('sc'), [C]],
      ['a sum of its output and its input', both('sd'), [D]],
      ['a delay\'s output, the use\'s', through('se'), [E]],
      ['a delay\'s output, bypassed', through('se', {}, 'bypass'), [E]],
      ['an inner use\'s output, the outer use switched', through('sfo'), [Fi, Fo]],
    ]
    for (const [label, patch, modules] of cases) {
      for (const frames of [128, 37, 1]) {
        const blocks = Math.ceil((120 * BLOCK) / frames)
        const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
        const fx = fxOf(patch, modules)
        const { bus } = playSends(fx, blocks, (block) => {
          if (at(block, 40)) fx.setParam('u', ACTIVE_PARAM, 0)
          if (at(block, 80)) fx.setParam('u', ACTIVE_PARAM, 1)
        }, frames)
        const dry = playSends(fxOf(patch, modules), blocks, undefined, frames).bus
        expect(worst(bus, 2 * BLOCK), `${label}, blocks of ${frames}`).toBeLessThan(bound(dry))
        expect(bus.subarray(42 * BLOCK + 2 * FADE, 80 * BLOCK).every((value) => value === 0), `${label}, blocks of ${frames}`).toBe(true)
      }
    }
  })

  it('a sink inside a use reading the use\'s paired output in place: bypassed, the mix hears the pass once, through the reader outside', () => {
    // A voice's oscillator → the use: g (0.5) → an Output inside (reading g in place), and the use's output; outside, the output → b →
    // Output. Bypassed, the inner Output is off: the mix hears the oscillator once, through b, as without the inner Output.
    const mon = moduleOf('mon', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'o', type: 'output' }], ['g.out>o.in'], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const bare = moduleOf('bare', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }], [], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const render = (module: string, params: Record<string, number>, off: boolean): Float32Array => {
      const patch = patchOf(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'v', type: 'gain', params: { gain: 0.1 } }, use('u', module, params, 'bypass'), { id: 'b', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', 'osc.out>v.in', 'v.out>u.in', 'u.out>b.in', 'b.out>out.in'],
      )
      const scoped = flattenScopes(patch, [mon, bare])
      const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
      instrument.noteOn(57, 1)
      const out = new Float32Array(60 * BLOCK)
      for (let b = 0; b < 60; b++) {
        if (off && b === 20) instrument.setParam('u', ACTIVE_PARAM, 0)
        out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return out
    }
    expect(same(render('mon', { active: 0 }, false), render('bare', { active: 0 }, false))).toBe(true)
    const out = render('mon', {}, true)
    expect(worst(out, 2 * BLOCK)).toBeLessThan(bound(render('mon', {}, false)))
    expect(same(out.subarray(21 * BLOCK + FADE), render('bare', {}, true).subarray(21 * BLOCK + FADE))).toBe(true)
  })

  it('a latency line inside an off use fed by a node inside it takes silence, and the use\'s inner input fade as it wakes', () => {
    // g0 → x (the 64-frame node, off and bypassed) → g: while the use is off g0 is skipped, its last block never fed again.
    const pre = moduleOf('pre', [{ id: 'g0', type: 'gain', params: { gain: 1 } }, { id: 'x', type: 'latent64', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['g0.out>x.in', 'x.out>g.in'], [['in', 'g0', 'in']], [['out', 'g', 'out']])
    for (const frames of [128, 37, 1]) {
      const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
      const blocks = Math.ceil((100 * BLOCK) / frames)
      const fx = fxOf(through('pre'), [pre])
      const out = play(fx, blocks, (block) => {
        if (at(block, 40)) fx.setParam('u', ACTIVE_PARAM, 0)
        if (at(block, 80)) fx.setParam('u', ACTIVE_PARAM, 1)
      }, frames)
      expect(worst(out, 2 * BLOCK), `blocks of ${frames}`).toBeLessThan(bound(play(fxOf(through('pre'), [pre]), blocks, undefined, frames)))
      // (With blocks of one frame the sine's zero crossings are blocks under −100 dBFS, in which the gain before the line sleeps: the
      // line is fed silence for that frame, I4b step 7.)
      for (let n = 86 * BLOCK; n < 100 * BLOCK; n++) {
        // At a frame whose input was under −100 dBFS, the sine's frame or the silence the sleeping gain left; at any other, the sine.
        if (frames === 1 && Math.abs(sine(n - LATENCY)) < 1e-5) expect(out[n] === sine(n - LATENCY) || out[n] === 0, `frame ${n}`).toBe(true)
        else expect(out[n]).toBe(sine(n - LATENCY))
      }
    }
  })

  it('a latency line inside an off use fed by a sibling use\'s output takes what that use\'s boundary makes of it as it fades', () => {
    const sib = moduleOf('sib', [{ id: 'x', type: 'latent64', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['x.out>g.in'], [['in', 'x', 'in']], [['out', 'g', 'out']])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, use('a', 'half'), use('u', 'sib'), { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'a.out>u.in', 'u.out>out.in'])
    for (const frames of [128, 37, 1]) {
      const at = (block: number, time: number): boolean => Math.ceil((time * BLOCK) / frames) === block
      const blocks = Math.ceil((100 * BLOCK) / frames)
      const fx = fxOf(patch, [HALF, sib])
      const out = play(fx, blocks, (block) => {
        if (at(block, 40)) fx.setParam('u', ACTIVE_PARAM, 0)
        if (at(block, 60)) fx.setParam('a', ACTIVE_PARAM, 0)
        if (at(block, 78.5)) fx.setParam('a', ACTIVE_PARAM, 1)
        if (at(block, 80)) fx.setParam('u', ACTIVE_PARAM, 1)
      }, frames)
      expect(worst(out, 2 * BLOCK), `blocks of ${frames}`).toBeLessThan(bound(play(fxOf(patch, [HALF, sib]), blocks, undefined, frames)))
    }
  })

  it('a node whose flags say a use around it fades, none fading: it runs on its inputs as they are (`fadeInnerInputs`)', () => {
    const source = Float32Array.from({ length: BLOCK }, (_, i) => sine(i + ONSET))
    const target = new Float32Array(BLOCK).fill(7)
    const ios = [{ inputs: [[target]], outputs: [] }]
    const state = new Float64Array(32)
    for (const now of [RUNNING, OFF, ENTERING]) {
      state[SWITCH_STATE] = now
      const sw = { state, span: now === ENTERING ? 1 : 2, total: 1 } as unknown as RunningSwitch
      const scopes = { around: [Int32Array.of(0)], switches: [sw], inGains: [new Float64Array(BLOCK)], gains: [new Float64Array(BLOCK)], fadeKind: Uint8Array.of(1) } as unknown as RunningScopes
      target.fill(7)
      expect(fadeInnerInputs(scopes, 0, { ios, sources: [source], targets: [target] } as never, false, BLOCK)).toBe(ios)
      expect(same(target, source), `use ${now}`).toBe(true)
    }
  })
})

describe('the boundary in place (I4b step 4\'s rebuild): the Check\'s rows', () => {
  /** What the graph's sends add to the return `ret` (its left channel), and its output's left channel. */
  const playBus = (fx: FxGraph, blocks: number, before?: (block: number) => void): { out: Float32Array; bus: Float32Array } => {
    const out = new Float32Array(blocks * BLOCK)
    const bus = new Float32Array(blocks * BLOCK)
    let b = 0
    const sends = {
      add: (track: string, source: ReadonlyArray<Float32Array>, amount: number, n: number, offset = 0): void => {
        if (track !== 'ret') return
        for (let i = 0; i < n; i++) bus[b * BLOCK + offset + i] = (bus[b * BLOCK + offset + i] as number) + Math.fround(((source[0] as Float32Array)[i] as number) * amount)
      },
    }
    for (b = 0; b < blocks; b++) {
      before?.(b)
      const left = fx.process([Float32Array.from({ length: BLOCK }, (_, i) => sine(b * BLOCK + i))], BLOCK, { sends })[0] as Float32Array
      out.set(left.subarray(0, BLOCK), b * BLOCK)
    }
    return { out, bus }
  }
  const SEND = { id: 's', type: 'send', params: { amount: 1 }, trackId: 'ret' } as unknown as { id: string; type: string }
  const largest = (a: Float32Array, b: Float32Array): number => a.reduce((most, value, n) => Math.max(most, Math.abs(value - (b[n] as number))), 0)

  it('the shipped content\'s points: a port point per use output, read in place, none with a reader inside, no buffer added', () => {
    // Counted in `plan-scopes.test.ts` too, by the plans; here what each point is.
    const filter = moduleOf('only', [{ id: 'f', type: 'filter' }], [], [['in', 'f', 'in']], [['out', 'f', 'out']])
    const scoped = flattenScopes(through('only'), [filter])
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    expect(plan.stage.scopes?.[0]?.points.map((point) => [point.kind, point.readers.length, point.paired])).toEqual([['port', 0, true]])
    expect(plan.buffers).toEqual(compileGraphPlan(scoped.patch, { sampleRate: RATE }, 1, 2).buffers)
  })

  it('a *Send* switched by its own `active`: its bus fades out and in under the bound, and is silent while it is off (step 2\'s row)', () => {
    // Committed steps 2 and 3 cut its bus at the fade's end (−23.7 dBFS): it now fades its input with its switch.
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, SEND, { id: 'out', type: 'trackOut' }], ['in.out>s.in', 'in.out>out.in'])
    const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
    const { bus } = playBus(fx, 120, (block) => {
      if (block === 40) fx.setParam('s', ACTIVE_PARAM, 0)
      if (block === 80) fx.setParam('s', ACTIVE_PARAM, 1)
    })
    const dry = playBus(new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount()), 120).bus
    expect(secondDifference(bus, 2 * BLOCK)).toBeLessThan(bound(dry))
    expect(bus.subarray(41 * BLOCK + FADE, 81 * BLOCK).every((value) => value === 0)).toBe(true)
    // Before the switch and once it is back, what it sent without one.
    expect(largest(bus.subarray(0, 41 * BLOCK), dry.subarray(0, 41 * BLOCK))).toBe(0)
    expect(largest(bus.subarray(81 * BLOCK + FADE), dry.subarray(81 * BLOCK + FADE))).toBe(0)
  })

  it('a *Send* inside a use switched by its own `active`: its bus stays under the bound', () => {
    const sender = moduleOf('sender', [{ id: 'g', type: 'gain', params: { gain: 1 } }, SEND], ['g.out>s.in'], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const fx = fxOf(through('sender'), [sender])
    const { bus } = playBus(fx, 120, (block) => {
      if (block === 40) fx.setParam('u/s', ACTIVE_PARAM, 0)
      if (block === 80) fx.setParam('u/s', ACTIVE_PARAM, 1)
    })
    expect(secondDifference(bus, 2 * BLOCK)).toBeLessThan(bound(playBus(fxOf(through('sender'), [sender]), 120).bus))
    expect(bus.subarray(41 * BLOCK + FADE, 81 * BLOCK).every((value) => value === 0)).toBe(true)
  })

  it('a reader inside a use that reads its exposed output renders, through the use\'s fade, as the explicit gains do (within 1e-6)', () => {
    // g's output is the port `out`, and `h` reads it inside: while the use fades `h` reads it unfaded (swapped in around its turn), and
    // its own output, the port `side`, fades once. The oracle: the same nodes flat, a gain after each port automated on the fade's curve.
    const inner = moduleOf('inner', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'h', type: 'gain', params: { gain: 0.8 } }], ['g.out>h.in'], [['in', 'g', 'in']], [['out', 'g', 'out'], ['side', 'h', 'out']])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'inner'), { id: 'mix', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>mix.in', 'u.side>mix.in', 'mix.out>out.in'])
    const scoped = flattenScopes(patch, [inner])
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    const g = plan.stage.nodes.findIndex((node) => node.id === 'u/g')
    const h = plan.stage.nodes.findIndex((node) => node.id === 'u/h')
    expect(plan.stage.scopes?.[0]?.points.find((point) => point.producer === g)?.readers).toEqual([h])
    const oracle = patchOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'h', type: 'gain', params: { gain: 0.8 } }, { id: 'G1', type: 'gain' }, { id: 'G2', type: 'gain' }, { id: 'mix', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>g.in', 'g.out>h.in', 'g.out>G1.in', 'h.out>G2.in', 'G1.out>mix.in', 'G2.out>mix.in', 'mix.out>out.in'],
    )
    const explicit = new FxGraph(compileGraphPlan(oracle, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
    const curve = Array.from({ length: FADE + 1 }, (_, level) => 0.5 - 0.5 * Math.cos(Math.PI * (level / FADE)))
    // Off at block 40's end (its fade from block 41), on at block 80's end: the fade's level a frame per frame from rest.
    const gainAt = (n: number): number => {
      if (n < 41 * BLOCK) return 1
      if (n < 81 * BLOCK) return (curve[Math.max(0, FADE - 1 - (n - 41 * BLOCK))] as number)
      return (curve[Math.min(FADE, n - 81 * BLOCK + 1)] as number)
    }
    const fx = fxOf(patch, [inner])
    const out = play(fx, 120, (block) => {
      if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
      if (block === 80) fx.setParam('u', ACTIVE_PARAM, 1)
    })
    const expected = play(explicit, 120, (block) => {
      const values = Float64Array.from({ length: BLOCK }, (_, i) => gainAt(block * BLOCK + i))
      explicit.clearAutomation()
      explicit.setAutomationCurve('G1', 'gain', values)
      explicit.setAutomationCurve('G2', 'gain', values)
    })
    expect(largest(out, expected)).toBeLessThan(1e-6)
    // The fade is there: silent while off, and the inside reader read once faded (the double fade reads 0.8 × 0.5 × g² on `side`).
    expect(out.subarray(43 * BLOCK, 81 * BLOCK).every((value) => value === 0)).toBe(true)
  })

  it('two ports with a node of its own behind each: bypassed, the paired port passes and the unpaired one is silent', () => {
    const two = moduleOf('two', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 't', type: 'gain', params: { gain: 0.25 } }], [], [['in', 'g', 'in'], ['in', 't', 'in']], [['out', 'g', 'out'], ['tap', 't', 'out']], { bypass: [{ input: 'in', output: 'out' }] })
    const reading = (port: string): Patch => patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'two', { active: 0 }, 'bypass'), { id: 'out', type: 'trackOut' }], ['in.out>u.in', `u.${port}>out.in`])
    const paired = play(fxOf(reading('out'), [two]), 10)
    for (let n = 0; n < paired.length; n++) expect(paired[n]).toBe(sine(n))
    expect(play(fxOf(reading('tap'), [two]), 10).every((value) => value === 0)).toBe(true)
  })

  it('every buffer a member of an off use writes is zeros, a math node\'s (which has no switch) among them', () => {
    const maths = moduleOf('maths', [{ id: 'k', type: 'control', params: { value: 0.75 } }, { id: 'm', type: 'add', params: { b: 0.1 } }, { id: 'g', type: 'gain' }], ['k.out>m.param:a', 'm.out>g.param:gain'], [['in', 'g', 'in']], [['out', 'g', 'out']])
    const fx = fxOf(through('maths'), [maths])
    const outputs = (id: string): Float32Array[] => nodeOf(fx, id).ios.flatMap((io) => io.outputs.flat())
    play(fx, 10)
    expect(outputs('u/m').some((view) => view.some((value) => value !== 0))).toBe(true)
    play(fx, 30, (block) => {
      if (block === 0) fx.setParam('u', ACTIVE_PARAM, 0)
    })
    expect(switchState(nodeOf(fx, 'u'))).toBe(OFF)
    for (const id of ['u/k', 'u/m', 'u/g']) expect(outputs(id).every((view) => view.every((value) => value === 0)), id).toBe(true)
  })

  it('a latency line inside an off use plays silence when the use wakes: the first 64 frames after the wake are silent', () => {
    const ma = moduleOf('ma', [{ id: 'x', type: 'latent64', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'g', type: 'gain', params: { gain: 1 } }], ['x.out>g.in'], [['in', 'x', 'in']], [['out', 'g', 'out']])
    const fx = fxOf(through('ma'), [ma])
    const out = play(fx, 100, (block) => {
      if (block === 40) fx.setParam('u', ACTIVE_PARAM, 0)
      if (block === 80) fx.setParam('u', ACTIVE_PARAM, 1)
    })
    // On at block 80's end: its boundary comes up from block 81, then its inner inputs (a fade later), while the line, fed nothing while
    // the use was off, plays its silence: nothing of what it held before the use stopped is heard.
    expect(out.subarray(81 * BLOCK, 81 * BLOCK + FADE + LATENCY).every((value) => value === 0)).toBe(true)
    expect(out.subarray(81 * BLOCK + FADE + LATENCY, 84 * BLOCK).some((value) => value !== 0)).toBe(true)
  })

  it('a sink inside a nested use falls silent with the outer use\'s fade and stays silent (faded in place), under the bound', () => {
    const tail = moduleOf('tail', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'o', type: 'trackOut' }], ['g.out>o.in'], [['in', 'g', 'in']], [])
    const wrap = moduleOf('wrap', [{ id: 'pre', type: 'gain', params: { gain: 1 } }, use('t', 'tail')], ['pre.out>t.in'], [['in', 'pre', 'in']], [])
    const patch = patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'wrap')], ['in.out>u.in'])
    const scoped = flattenScopes(patch, [tail, wrap])
    const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    // Its input is its alone, written inside both uses: a sink point of each, no input of its own.
    expect(plan.stage.scopes?.map((scope) => scope.points.map((point) => point.kind))).toEqual([['sink'], ['sink']])
    expect(plan.stage.sinkInputs).toBeUndefined()
    for (const id of ['u', 'u/t']) {
      const fx = fxOf(patch, [tail, wrap])
      const out = play(fx, 60, (block) => {
        if (block === 20) fx.setParam(id, ACTIVE_PARAM, 0)
        if (block === 40) fx.setParam(id, ACTIVE_PARAM, 1)
      })
      expect(secondDifference(out, 2 * BLOCK), id).toBeLessThan(-60)
      expect(out.subarray(21 * BLOCK + FADE, 41 * BLOCK).every((value) => value === 0), id).toBe(true)
      expect(out.subarray(42 * BLOCK).some((value) => value !== 0), id).toBe(true)
    }
  })

  describe('a `whenInactive` install on a use during its fade is as clean as on a node', () => {
    const GAIN = moduleOf('gu', [{ id: 'x', type: 'gain', params: { gain: 0.7 } }], [], [['in', 'x', 'in']], [['out', 'x', 'out']])
    const FILTER = moduleOf('fu', [{ id: 'x', type: 'filter', params: { cutoff: 1500 } }], [], [['in', 'x', 'in']], [['out', 'x', 'out']])
    /** A use (or the node alone) switched at block 40 (leaving) or back on at 40 after 20 off (entering), the install at `at`. */
    const render = (module: ModuleDefinition | null, from: 'bypass' | undefined, direction: 'leaving' | 'entering', at: number): Float32Array => {
      const shape = (whenInactive: 'bypass' | undefined): Patch =>
        module === null
          ? patchOf([{ id: 'in', type: 'trackIn' }, { id: 'u', type: (module ?? GAIN).patch.nodes[0]?.type ?? 'gain', params: { gain: 0.7, cutoff: 1500 }, ...(whenInactive ? { whenInactive } : {}) }, { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>out.in'])
          : through(module.id, {}, whenInactive)
      const modules = module === null ? [] : [module]
      let graph = fxOf(shape(from), modules)
      const out = new Float32Array(90 * BLOCK)
      for (let b = 0; b < 90; b++) {
        if (direction === 'entering' && b === 20) graph.setParam('u', ACTIVE_PARAM, 0)
        if (b === 40) graph.setParam('u', ACTIVE_PARAM, direction === 'leaving' ? 0 : 1)
        if (b === at) {
          const scoped = flattenScopes(shape(from === 'bypass' ? undefined : 'bypass'), modules)
          const plan = compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
          const build = fxGraphBuild(plan, RATE, SAMPLES, graph.running()).complete()
          const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
          next.adopt(graph, build)
          build.stage.startFades()
          graph = next
        }
        out.set((graph.process([Float32Array.from({ length: BLOCK }, (_, i) => sine(b * BLOCK + i))], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return out
    }
    for (const [name, module] of [['a gain use', GAIN], ['a filter use', FILTER]] as const) {
      for (const from of [undefined, 'bypass'] as const) {
        for (const direction of ['leaving', 'entering'] as const) {
          it(`${name}, from ${from ?? 'off'} to ${from === 'bypass' ? 'off' : 'bypass'}, ${direction}: under −60 dBFS, as the node alone`, () => {
            for (const at of [41, 42, 43]) {
              const use = secondDifference(render(module, from, direction, at), 2 * BLOCK)
              const node = secondDifference(render(null, from, direction, at), 2 * BLOCK)
              expect(use, `install at ${at} (the node alone: ${node.toFixed(1)})`).toBeLessThan(-60)
            }
          })
        }
      }
    }
  })
})

describe('a pair whose inner path crosses from the voices into the shared stage (I4b "Module uses as scopes")', () => {
  const instrumentOf = (patch: Patch, modules: readonly ModuleDefinition[]): Instrument => {
    const scoped = flattenScopes(patch, modules)
    return new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 4, SAMPLES, 120, undefined, createNonFiniteCount())
  }
  /** Two notes through `use` (or straight into the Output, `use` null), `before(b)` called before block `b`: the left channel. */
  const render = (module: ModuleDefinition | null, params: Record<string, number>, whenInactive: 'bypass' | undefined, blocks: number, before?: (instrument: Instrument, block: number) => void, notes: readonly number[] = [45, 52]): Float32Array => {
    const nodes: Parameters<typeof patchOf>[0] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, { id: 'out', type: 'output' }]
    const patch = module === null ? patchOf(nodes, ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>out.in']) : patchOf([...nodes, use('u', module.id, params, whenInactive)], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'u.out>out.in'])
    const instrument = instrumentOf(patch, module === null ? [] : [module])
    for (const note of notes) instrument.noteOn(note, 1)
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) {
      before?.(instrument, b)
      out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return out
  }
  const FXM = moduleOf('fxm', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'd', type: 'delay', params: { time: 0.01, mix: 0.3, feedback: 0.2 } }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
  const LATE = moduleOf('lated', [{ id: 'f', type: 'latent64' }, { id: 'd', type: 'delay', params: { time: 0.01, mix: 0.3, feedback: 0.2 } }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out']])
  const largest = (a: Float32Array, b: Float32Array): number => a.reduce((most, value, n) => Math.max(most, Math.abs(value - (b[n] as number))), 0)

  it('bypassed, passes the voices\' summed dry signal: the same frames as the voices into the Output (within 1e-6)', () => {
    const scoped = flattenScopes(patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, use('u', 'fxm'), { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'u.out>out.in']), [FXM])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    expect(plan.voice.nodes.map((node) => node.id)).toContain('u/f')
    expect(plan.shared.nodes.map((node) => node.id)).toContain('u/d')
    expect(largest(render(FXM, { active: 0 }, 'bypass', 20), render(null, {}, undefined, 20))).toBeLessThan(1e-6)
  })

  it('with a member of 64 frames\' latency, in line with a parallel dry path: the voices\' sum 64 frames late', () => {
    const scoped = flattenScopes(patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, use('u', 'lated'), { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'u.out>out.in']), [LATE])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    // The voice part delays by the latency to the buffer it crosses on, the shared part by the rest (none).
    expect(plan.voice.scopes?.[0]?.bypass?.pairs.map((pair) => pair.latency)).toEqual([LATENCY])
    expect(plan.shared.scopes?.[0]?.bypass?.pairs.map((pair) => pair.latency)).toEqual([0])
    const out = render(LATE, { active: 0 }, 'bypass', 20)
    const dry = render(null, {}, undefined, 20)
    expect(largest(out.subarray(LATENCY), dry.subarray(0, dry.length - LATENCY))).toBeLessThan(1e-6)
    expect(out.subarray(0, LATENCY).every((value) => value === 0)).toBe(true)
  })

  it('into and out of bypass, both parts crossfading together: under the bound (the 110 Hz sine at −20 dBFS, one voice)', () => {
    for (const module of [FXM, LATE]) {
      const out = render(module, {}, 'bypass', 120, (instrument, block) => {
        if (block === 40) instrument.setParam('u', ACTIVE_PARAM, 0)
        if (block === 80) instrument.setParam('u', ACTIVE_PARAM, 1)
      }, [45])
      const dry = render(module, {}, 'bypass', 120, undefined, [45])
      expect(secondDifference(out, 2 * BLOCK), module.id).toBeLessThan(Math.min(-60, secondDifference(dry, 2 * BLOCK) + 3))
    }
  })

  it('with the crossing buffer exposed unpaired, the pair is not passed in that graph and the port is silent while bypassed', () => {
    const exposed = moduleOf('exposed', [{ id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'd', type: 'delay', params: { time: 0.01, mix: 0.3 } }], ['f.out>d.in'], [['in', 'f', 'in']], [['out', 'd', 'out'], ['pre', 'f', 'out']], { bypass: [{ input: 'in', output: 'out' }] })
    const scoped = flattenScopes(patchOf([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, use('u', 'exposed'), { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>u.in', 'u.out>out.in']), [exposed])
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
    expect(plan.shared.scopes?.[0]?.refused).toEqual(['out'])
    expect(plan.voice.scopes?.[0]?.refused).toEqual(['out'])
    expect(plan.shared.scopes?.[0]?.bypass).toBeUndefined()
    expect(render(exposed, { active: 0 }, 'bypass', 20).every((value) => value === 0)).toBe(true)
  })
})

describe('rework round 1: latency lines across an install and a voice\'s restart', () => {
  const largest = (a: Float32Array, b: Float32Array): number => a.reduce((most, value, n) => Math.max(most, Math.abs(value - (b[n] as number))), 0)

  it('a kept use keeps each pair\'s line by what the pair is, not by its place: an install leaves a bypassed output as it was', () => {
    // Declared in the other order than the outputs: the plan's pairs are [b's, a's], its points [a, b]. Before the fix pair `a` took
    // `b`'s ring at the install, and `a` played `in2` (at half level) for 64 frames (−0.0967 where −0.1933 was due).
    const two = moduleOf('twolat', [{ id: 'l1', type: 'latent64' }, { id: 'l2', type: 'latent64' }], [], [['in1', 'l1', 'in'], ['in2', 'l2', 'in']], [['a', 'l1', 'out'], ['b', 'l2', 'out']], { bypass: [{ input: 'in2', output: 'b' }, { input: 'in1', output: 'a' }] })
    const patchWith = (extra: boolean): Patch =>
      patchOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'h', type: 'gain', params: { gain: 0.5 } }, use('u', 'twolat', { active: 0 }, 'bypass'), { id: 'q', type: 'gain', params: { gain: 0 } }, { id: 'z', type: 'gain', params: { gain: 0 } }, { id: 'out', type: 'trackOut' }],
        ['in.out>u.in1', 'in.out>h.in', 'h.out>u.in2', 'u.a>out.in', 'u.b>q.in', 'q.out>out.in', 'z.out>out.in', ...(extra ? ['in.out>z.in'] : [])],
      )
    const planOf = (patch: Patch) => {
      const scoped = flattenScopes(patch, [two])
      return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    }
    const scope = planOf(patchWith(false)).stage.scopes?.[0]
    expect([scope?.bypass?.pairs.map((pair) => pair.point), scope?.points.map((point) => point.port)]).toEqual([[1, 0], ['a', 'b']])
    const reference = play(fxOf(patchWith(false), [two]), 40, undefined, BLOCK, noise)
    let fx = fxOf(patchWith(false), [two])
    const out = new Float32Array(40 * BLOCK)
    for (let b = 0; b < 40; b++) {
      if (b === 20) {
        const build = fxGraphBuild(planOf(patchWith(true)), RATE, SAMPLES, fx.running()).complete()
        const next = new FxGraph(build.plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
        next.adopt(fx, build)
        build.stage.startFades()
        fx = next
      }
      out.set((fx.process([Float32Array.from({ length: BLOCK }, (_, i) => noise(b * BLOCK + i))], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    expect(largest(out, reference)).toBe(0)
  })

  it('an install that changes what a bypassed off use passes ducks, as one on a bypassed node does; a change inside it alone does not', () => {
    // `side` is heard (into `g`, the output's node) and off the pair's path (nothing joins `in` to it): a change of it changes nothing the
    // bypass passes (rework round 2: an unwired `side` was never heard, so it never ducked whatever the rule said).
    const lat = moduleOf('lat', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 1 } }, { id: 'side', type: 'gain' }], ['l.out>g.in', 'side.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
    const latOther = moduleOf('lat', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 1 } }, { id: 'side', type: 'filter' }], ['l.out>g.in', 'side.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
    const shape = (from: string): Patch => patchOf([{ id: 'in', type: 'trackIn' }, { id: 'h', type: 'gain', params: { gain: 0.5 } }, use('u', 'lat', { active: 0 }, 'bypass'), { id: 'out', type: 'trackOut' }], ['in.out>h.in', `${from}>u.in`, 'u.out>out.in'])
    const ducks = (patch: Patch, module: ModuleDefinition): boolean => {
      const fx = fxOf(shape('in.out'), [lat])
      play(fx, 4)
      const scoped = flattenScopes(patch, [module])
      return fxGraphBuild(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, fx.running()).complete().ducks
    }
    // Its input from `h` now: what it passes changes.
    expect(ducks(shape('h.out'), lat)).toBe(true)
    // A node inside it changed, off and not on the pair's path: what it passes is the same.
    expect(ducks(shape('in.out'), latOther)).toBe(false)
  })

  it('an install that changes the width on a bypassed off use\'s pair path ducks (its line, at the new width, starts from silence)', () => {
    // Rework round 2: `g` from a gain (mono out) to a *Pan* (stereo out) widens the pair's output, so its line is a new one (silent for 64
    // frames); what it passes counts its widths, so the install ducks over that, where it played 64 frames of hard silence before.
    const lat = (g: string): ModuleDefinition => moduleOf('lat', [{ id: 'l', type: 'latent64' }, { id: 'g', type: g }], ['l.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
    const shape = patchOf([{ id: 'in', type: 'trackIn' }, use('u', 'lat', { active: 0 }, 'bypass'), { id: 'out', type: 'trackOut' }], ['in.out>u.in', 'u.out>out.in'])
    const planOf = (module: ModuleDefinition) => {
      const scoped = flattenScopes(shape, [module])
      return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    }
    const before = planOf(lat('gain'))
    const after = planOf(lat('pan'))
    expect(before.stage.scopes?.[0]?.bypass?.pairs[0]?.key).not.toBe(after.stage.scopes?.[0]?.bypass?.pairs[0]?.key)
    const fx = fxOf(shape, [lat('gain')])
    play(fx, 20, undefined, BLOCK, noise)
    expect(fxGraphBuild(after, RATE, SAMPLES, fx.running()).complete().ducks).toBe(true)
    // The same install with nothing on the pair's path changed keeps its line and does not duck.
    expect(fxGraphBuild(planOf(lat('gain')), RATE, SAMPLES, fx.running()).complete().ducks).toBe(false)
  })

  describe('a voice that starts from silence starts its latency lines from silence (the last note\'s frames never pass)', () => {
    const instrumentOf = (patch: Patch, modules: readonly ModuleDefinition[]): Instrument => {
      const scoped = flattenScopes(patch, modules)
      return new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    }
    /** Note 57 loud and on, released, its voice ended by itself; then note 64 soft, bypassed from its first frame: that block. */
    const reused = (patch: Patch, modules: readonly ModuleDefinition[]): { reused: Float32Array; fresh: Float32Array } => {
      const instrument = instrumentOf(patch, modules)
      instrument.noteOn(57, 0.9)
      for (let b = 0; b < 20; b++) instrument.render(BLOCK)
      instrument.noteOff(57)
      for (let b = 0; b < 200; b++) instrument.render(BLOCK)
      expect(instrument.activeVoiceCount).toBe(0)
      instrument.noteOn(64, 0.3)
      const out = (instrument.render(BLOCK)[0] as Float32Array).slice(0, BLOCK)
      const fresh = instrumentOf(patch, modules)
      fresh.noteOn(64, 0.3)
      return { reused: out, fresh: (fresh.render(BLOCK)[0] as Float32Array).slice(0, BLOCK) }
    }
    const nodes: Parameters<typeof patchOf>[0] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'pre', type: 'gain', params: { gain: 0.1 } }, { id: 'cmp', type: 'compare', params: { b: 0.5 } }, { id: 'out', type: 'output' }]

    it('a node: on by velocity it is silent and its line fed; off by velocity it passes, from silence', () => {
      const patch = patchOf([...nodes, { id: 'x', type: 'mute64', whenInactive: 'bypass' }], ['note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>out.in', 'note.velocity>cmp.param:a', 'cmp.out>x.param:active'])
      const { reused: out, fresh } = reused(patch, [])
      // Its first 64 frames are its line's: silence, as a fresh instrument's (after them, the oscillator's own phase, which a voice keeps).
      expect(largest(out.subarray(0, LATENCY), fresh.subarray(0, LATENCY))).toBe(0)
      expect(out.subarray(0, LATENCY).every((value) => value === 0)).toBe(true)
    })

    it('a use: on by velocity it is silent (a gain at 0 inside) and its line fed; off by velocity it passes, from silence', () => {
      const sil = moduleOf('sil', [{ id: 'l', type: 'latent64' }, { id: 'g', type: 'gain', params: { gain: 0 } }], ['l.out>g.in'], [['in', 'l', 'in']], [['out', 'g', 'out']])
      const patch = patchOf([...nodes, use('u', 'sil', {}, 'bypass')], ['note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>u.in', 'u.out>out.in', 'note.velocity>cmp.param:a', 'cmp.out>u.param:active'])
      const { reused: out, fresh } = reused(patch, [sil])
      // Its first 64 frames are its line's: silence, as a fresh instrument's (after them, the oscillator's own phase, which a voice keeps).
      expect(largest(out.subarray(0, LATENCY), fresh.subarray(0, LATENCY))).toBe(0)
      expect(out.subarray(0, LATENCY).every((value) => value === 0)).toBe(true)
    })

    it('a voice that starts again while it sounds (a mono note change) keeps its lines', () => {
      const patch = patchOf([...nodes, { id: 'x', type: 'mute64', whenInactive: 'bypass', params: { active: 0 } }], ['note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>out.in'])
      const scoped = flattenScopes(patch, [])
      const instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
      instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
      instrument.noteOn(57, 0.9)
      for (let b = 0; b < 4; b++) instrument.render(BLOCK)
      instrument.noteOn(64, 0.9)
      const out = (instrument.render(BLOCK)[0] as Float32Array).slice(0, BLOCK)
      // The line goes on: the first frames are the last note's, not silence.
      expect(out.subarray(0, LATENCY).some((value) => value !== 0)).toBe(true)
    })
  })
})
