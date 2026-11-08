import { describe, expect, it } from 'vitest'
import { SampleBank } from '../sample'
import { RIGHT, STEREO_FRAMES } from './stereo'
import { portedDefinitions, requireNodeDefinition } from './registry'
import type { NodeDefinition, NodeDefinitionV2, ParamFrame, ProcessContextV2 } from './types'
import { v2AsV1 } from './v2-as-v1'

const context = (frames: number, input?: Float32Array) => ({
  frames,
  sampleRate: 48000,
  note: { frequency: 440, velocity: 1, gate: false, trigger: 0 },
  samples: new SampleBank(),
  ...(input === undefined ? {} : { input }),
})

/** Records what the shim hands it: the channel views of its ports and the latch counts. */
const recorder = () => {
  const calls: Array<{ inputs: number[]; latched: number[]; values: number[] }> = []
  const definition: NodeDefinitionV2 = {
    type: 'probe',
    label: 'Probe',
    inputs: [
      { id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 },
      { id: 'cv', label: 'CV', kind: 'audio', carries: 'value', channels: 1 },
      { id: 'level', label: 'Level', kind: 'audio', carries: 'value', channels: 1 },
    ],
    outputs: [
      { id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 },
      { id: 'mono', label: 'Mono', kind: 'audio', carries: 'audio' },
    ],
    params: [
      { id: 'on', label: 'On', min: 0, max: 1, default: 0, latch: 'rise', smoothMs: 0 },
      { id: 'seed', label: 'Seed', min: 0, max: 9, default: 1, latch: 'set', bindingsOnly: true },
    ],
    channels: 'layout',
    create: () => ({
      reset: () => {},
      process: (_ctx, io, { values, latched }: ParamFrame) => {
        calls.push({ inputs: io.inputs.map((port) => port?.length ?? 0), latched: Array.from(latched), values: Array.from(values) })
        const [left, right] = io.outputs[0]!
        const [inLeft, inRight] = io.inputs[0] ?? []
        for (let i = 0; i < 4; i++) {
          left![i] = (inLeft?.[i] ?? 0) + 1
          right![i] = (inRight?.[i] ?? 0) + 2
        }
      },
    }),
  }
  return { calls, definition }
}

describe('a v2 node shown as v1', () => {
  it('gives back the v1 kinds: two channels are a stereo port, one a modulation input or a named control port', () => {
    const shown = v2AsV1(recorder().definition, { controlPorts: ['level'] })
    expect(shown.inputs).toStrictEqual([
      { id: 'in', label: 'In', kind: 'stereo' },
      { id: 'cv', label: 'CV', carries: 'value', control: true },
      { id: 'level', label: 'Level', kind: 'control', carries: 'value' },
    ])
    expect(shown.outputs).toStrictEqual([{ id: 'out', label: 'Out', kind: 'stereo' }, { id: 'mono', label: 'Mono' }])
    expect(shown.params.map((spec) => Object.keys(spec).filter((key) => ['latch', 'smoothMs', 'bindingsOnly'].includes(key)))).toEqual([[], []])
    // A `layout` node with a port that declares no channels runs in stereo like a lifted one (that port follows the node).
    expect(shown.stereoCapable).toBe(true)
    expect(v2AsV1({ ...recorder().definition, outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }] }).stereoCapable).toBeUndefined()
  })

  it('takes setChannel for such a node: a copy hands its buffer as that channel of the following port', () => {
    const views: number[][] = []
    const definition: NodeDefinitionV2 = {
      ...recorder().definition,
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
      create: () => ({
        reset: () => {},
        process: (_ctx, io) => {
          views.push([io.outputs[0]!.length])
          io.outputs[0]!.forEach((channel, c) => channel.fill(c + 1, 0, 4))
        },
      }),
    }
    const shown = v2AsV1(definition)
    const mono = shown.create(48000)
    const right = shown.create(48000)
    right.setChannel?.(1)
    const a = new Float32Array(128)
    const b = new Float32Array(128)
    mono.process(context(4), [], [a])
    right.process(context(4), [], [b])
    expect(views).toEqual([[1], [2]])
    expect([a[0], b[0]]).toEqual([1, 2])
  })

  it('hands a stereo port’s two halves to the node as its channels', () => {
    const { definition } = recorder()
    const node = v2AsV1(definition).create(48000)
    const input = new Float32Array(STEREO_FRAMES)
    input[0] = 10
    input[RIGHT] = 20
    const out = new Float32Array(STEREO_FRAMES)
    node.process(context(4), [input, null, null], [out, new Float32Array(128)])
    expect([out[0], out[RIGHT]]).toEqual([11, 22])
    input[0] = 30
    node.process(context(4), [input, null, null], [out, new Float32Array(128)])
    expect([out[0], out[RIGHT]]).toEqual([31, 22])
  })

  it('counts sets of a latched parameter as the executor does, the node first taking the values set before each one', () => {
    const { calls, definition } = recorder()
    const node = v2AsV1(definition).create(48000)
    const run = () => node.process(context(4), [null, null, null], [new Float32Array(STEREO_FRAMES), new Float32Array(128)])
    node.setParam('on', 1)
    node.setParam('on', 0)
    node.setParam('on', 1)
    node.setParam('seed', 3)
    run()
    run()
    node.setParam('on', 1) // already on: no press
    node.setParam('seed', 3) // the same seed: a set all the same
    run()
    // Every counted set reaches the node once: in the call of no frames before the next counted set, or in the next block.
    const total = (param: number) => calls.reduce((sum, call) => sum + (call.latched[param] as number), 0)
    expect([total(0), total(1)]).toEqual([2, 2])
    // Before each counted set the node has the values set so far: the second press finds `on` at 0, the reseed `on` at 1.
    expect(calls.map(({ values }) => values)).toEqual([
      [0, 1], // before the first press
      [0, 1], // before the second press, after the release
      [1, 1], // before the first seed
      [1, 3], // the first block
      [1, 3], // the second
      [1, 3], // before the second seed
      [1, 3], // the third block
    ])
    expect(calls.map(({ latched }) => latched)).toEqual([[0, 0], [1, 0], [1, 0], [0, 1], [0, 0], [0, 0], [0, 1]])
  })
})

describe('the shim on a real Switch: a press is timed by the pulse set before it, in v1’s order', () => {
  /** How many frames are high (the on value 1) over `blocks` blocks of `frames`. */
  const high = (node: ReturnType<NodeDefinition['create']>, blocks: number, frames = 128) => {
    let count = 0
    for (let b = 0; b < blocks; b++) {
      const out = new Float32Array(128).fill(-1)
      node.process(context(frames), [], [out])
      count += out.subarray(0, frames).filter((v) => v === 1).length
    }
    return count
  }
  const make = () => requireNodeDefinition('switch').create(48000)

  it('a pulse set before the press times it (48 frames for 0.001 s), as v1 did', () => {
    const node = make()
    node.setParam('mode', 2)
    node.setParam('pulse', 0.001)
    node.setParam('on', 1)
    expect(high(node, 30)).toBe(48)
  })

  it('a pulse set after the press does not: the default 0.05 s, 2400 frames', () => {
    const node = make()
    node.setParam('mode', 2)
    node.setParam('on', 1)
    node.setParam('pulse', 0.001)
    expect(high(node, 30)).toBe(2400)
  })

  it('press, release, pulse, press between two blocks: the second press takes the new pulse', () => {
    const node = make()
    node.setParam('mode', 2)
    node.setParam('pulse', 0.01)
    high(node, 1)
    node.setParam('on', 1)
    node.setParam('on', 0)
    node.setParam('pulse', 0.001)
    node.setParam('on', 1)
    expect(high(node, 30)).toBe(48)
  })

  it('the same with 7-frame blocks', () => {
    const node = make()
    node.setParam('mode', 2)
    node.setParam('pulse', 0.001)
    node.setParam('on', 1)
    expect(high(node, 30, 7)).toBe(48)
  })
})

describe('a call of no frames is neutral for every ported node with a latched parameter (what the shim’s settle needs)', () => {
  const latched = portedDefinitions.filter((definition) => definition.params.some((spec) => spec.latch !== undefined))

  it('covers the latched types (the Switch today; step 5 adds the seeded sources)', () => {
    expect(latched.map((definition) => definition.type)).toContain('switch')
  })

  /** Renders 30 blocks with presses at blocks 5 and 25 (the first, of the default 0.05 s, runs from 5 to 23); a call of no frames before block 10 when `zeroAt` says so. Returns every output frame, readout and send. */
  const render = (definition: NodeDefinitionV2, zeroAt: number, contextOfCall: 'previous' | 'next'): number[] => {
    const setup = { sampleRate: 48000, structural: Float64Array.from(definition.params, (spec) => (spec.structural ? spec.default : 0)), channels: 1, layout: 'mono' as const, quality: 'normal' as const, voiceSalt: 0 }
    const node = definition.create(setup)
    node.setTrack?.('t')
    let seed = 7
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return (seed / 2 ** 32) * 2 - 1
    }
    const inputs = definition.inputs.map((port) => Array.from({ length: port.channels ?? 1 }, () => new Float32Array(128)))
    const outputs = definition.outputs.map((port) => Array.from({ length: port.channels ?? 1 }, () => new Float32Array(128)))
    const io = { inputs, outputs }
    const tap = new Float32Array(STEREO_FRAMES)
    const input = new Float32Array(128)
    const sent: number[] = []
    const voices = [{ frequency: 220, velocity: 0.5, gate: true, trigger: 1 }, { frequency: 330.3, velocity: 0.7, gate: true, trigger: 2 }]
    const contextOf = (block: number, frames: number): ProcessContextV2 => ({
      frames,
      hop: 1,
      sampleRate: 48000,
      tempo: 120,
      voice: voices[block >= 10 ? 1 : 0],
      samples: new SampleBank(),
      expression: { cc: Float32Array.from({ length: 120 }, (_, i) => i / 119), bend: 0.1, bendRange: 2, pressure: 0.2 },
      input,
      sends: { add: (_track, buffer, amount, count) => { for (let i = 0; i < count; i++) sent.push((buffer[i] as number) * amount, (buffer[RIGHT + i] as number) * amount) } },
      taps: { read: () => tap },
    })
    const frameOf = (block: number): ParamFrame => ({
      // An enum at its last option throughout (the Switch a trigger, so its pulses show); the rest change at block 10, each
      // to its own point of its range (so the Switch's on and off values differ).
      values: Float64Array.from(definition.params, (spec, p) => (spec.options ? spec.max : block >= 10 ? spec.min + (spec.max - spec.min) * ((0.37 + 0.13 * p) % 1) : spec.default)),
      buffers: definition.params.map(() => null),
      latched: Uint16Array.from(definition.params, (spec) => (spec.latch !== undefined && (block === 5 || block === 25) ? 1 : 0)),
    })
    const result: number[] = []
    for (let block = 0; block < 30; block++) {
      for (const port of inputs) for (const channel of port) for (let i = 0; i < 128; i++) channel[i] = Math.sin((block * 128 + i) * 0.05) * 0.5 + random() * 0.1
      for (let i = 0; i < STEREO_FRAMES; i++) tap[i] = random()
      for (let i = 0; i < 128; i++) input[i] = random()
      // The values it already holds and no latch count, with the context of the call before (as the shim hands it) or after.
      if (block === zeroAt) node.process(contextOf(contextOfCall === 'previous' ? block - 1 : block, 0), io, { ...frameOf(block - 1), latched: new Uint16Array(definition.params.length) })
      node.process(contextOf(block, 128), io, frameOf(block))
      for (const port of outputs) for (const channel of port) result.push(...channel)
      if (node.readout) result.push(node.readout())
    }
    return [...result, ...sent]
  }

  for (const definition of latched) {
    for (const contextOfCall of ['previous', 'next'] as const) {
      it(`${definition.type}: outputs, readouts and sends bit for bit unchanged (context of the ${contextOfCall} block)`, () => {
        const plain = render(definition, -1, contextOfCall)
        const settled = render(definition, 10, contextOfCall)
        expect(settled.length).toBe(plain.length)
        expect(settled.findIndex((value, i) => !Object.is(value, plain[i]))).toBe(-1)
      })
    }
  }
})

describe('the options of I1 step 5 (`monoPorts`, `stereoBuffers`, `monoBufferIsLeft`)', () => {
  /** A node that reports how many views each port got and copies its views: `in` to `out` channel by channel. */
  const copier = (inputs: NodeDefinitionV2['inputs'], outputs: NodeDefinitionV2['outputs'], channels: NodeDefinitionV2['channels']) => {
    const seen: number[][] = []
    const definition: NodeDefinitionV2 = {
      type: 'copier',
      label: 'Copier',
      inputs,
      outputs,
      params: [],
      channels,
      create: () => ({
        reset: () => {},
        process: ({ frames }, io) => {
          seen.push([...io.inputs.map((port) => port?.length ?? 0), ...io.outputs.map((port) => port.length)])
          const source = io.inputs[0]
          io.outputs[0]!.forEach((out, c) => {
            const from = source?.[c] ?? source?.[0]
            for (let i = 0; i < frames; i++) out[i] = (from?.[i] ?? 0) + 10 * c
          })
        },
      }),
    }
    return { seen, definition }
  }
  const audio = (id: string, channels?: 1 | 2) => ({ id, label: id, kind: 'audio' as const, carries: 'audio' as const, ...(channels === undefined ? {} : { channels }) })

  it('monoPorts: a port of one channel named there is a plain v1 port; off, it is a modulation input', () => {
    const { definition } = copier([audio('in', 1)], [audio('out', 2)], 'layout')
    expect(v2AsV1(definition, { monoPorts: ['in'] }).inputs).toStrictEqual([{ id: 'in', label: 'in' }])
    expect(v2AsV1(definition).inputs).toStrictEqual([{ id: 'in', label: 'in', control: true }])
    // Pan's input and Mono sum's output, as the rest of the app reads them: plain ports, no stereo toggle.
    expect(requireNodeDefinition('pan').inputs[0]?.control).toBeUndefined()
    expect(requireNodeDefinition('monoSum').outputs[0]?.control).toBeUndefined()
    expect(requireNodeDefinition('pan').stereoCapable).toBeUndefined()
  })

  it('stereoBuffers: a buffer of STEREO_FRAMES on a port that follows the node reaches it as two views; off, as one buffer', () => {
    const on = copier([audio('in')], [audio('out')], 'lift')
    const input = new Float32Array(STEREO_FRAMES)
    input[0] = 1
    input[RIGHT] = 2
    const out = new Float32Array(STEREO_FRAMES)
    v2AsV1(on.definition, { stereoBuffers: true }).create(48000).process(context(4), [input], [out])
    expect(on.seen).toEqual([[2, 2]])
    expect([out[0], out[RIGHT]]).toEqual([1, 12])
    // A mono buffer is still one view.
    v2AsV1(on.definition, { stereoBuffers: true }).create(48000).process(context(4), [new Float32Array(128)], [new Float32Array(128)])
    expect(on.seen[1]).toEqual([1, 1])
    const off = copier([audio('in')], [audio('out')], 'lift')
    const plain = new Float32Array(STEREO_FRAMES)
    v2AsV1(off.definition).create(48000).process(context(4), [input], [plain])
    expect(off.seen).toEqual([[1, 1]])
    expect([plain[0], plain[RIGHT]]).toEqual([1, 0])
  })

  it('monoBufferIsLeft: a mono buffer on a fixed stereo port is the left channel only (silence right, its writes dropped); off, heard in both', () => {
    const run = (options: Parameters<typeof v2AsV1>[1]) => {
      const { definition } = copier([audio('in', 2)], [audio('out', 2)], 'layout')
      const input = Float32Array.from({ length: 128 }, () => 0.5)
      const out = new Float32Array(128)
      v2AsV1(definition, options).create(48000).process(context(4), [input], [out])
      return out[0]
    }
    // The node writes the left channel's input to the left output and the right's + 10 to the right one.
    expect(run({ monoBufferIsLeft: true })).toBe(0.5)
    // Off: the mono buffer is both channels' view, in and out, so the right channel's write lands on it last.
    expect(run({})).toBe(10.5)
  })
})
