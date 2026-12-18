import { describe, expect, it } from 'vitest'
import { SampleBank } from '../sample'
import { nodeDefinitions, requireNodeDefinition } from './registry'
import { probeOf } from './probe'
import type { Channels, NodeDefinition, ParamFrame, ProcessContext } from './types'
import { voiceFacts } from './voice-facts'

const context = (frames: number, input?: Channels) => ({
  frames,
  sampleRate: 48000,
  voice: voiceFacts({ frequency: 440, velocity: 1, gate: false, trigger: 0 }),
  samples: new SampleBank(),
  ...(input === undefined ? {} : { input }),
})

/** Records what the probe hands it: the channel views of its ports and the latch counts. */
const recorder = () => {
  const calls: Array<{ inputs: number[]; latched: number[]; values: number[] }> = []
  const definition: NodeDefinition = {
    type: 'recorder',
    label: 'Recorder',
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

describe('a node probe', () => {
  it('hands a fixed stereo port its channels: one array is heard in both inputs and is the left output, a pair is a pair', () => {
    const { calls, definition } = recorder()
    const probe = probeOf(definition, 48000)
    const input = Float32Array.from([10, 20, 30, 40])
    const left = new Float32Array(128)
    const right = new Float32Array(128)
    probe.process(context(4), [input, null, null], [left, new Float32Array(128)])
    expect([left[0], left[1]]).toEqual([11, 21])
    expect(calls[0]!.inputs).toEqual([2, 0, 0])
    probe.process(context(4), [[input, Float32Array.from([1, 2, 3, 4])], null, null], [[left, right], new Float32Array(128)])
    expect([left[0], right[0], right[3]]).toEqual([11, 3, 6])
  })

  it('counts sets of a latched parameter as the executor does, the node first taking the values set before each one', () => {
    const { calls, definition } = recorder()
    const probe = probeOf(definition, 48000)
    const run = () => probe.process(context(4), [null, null, null], [new Float32Array(128), new Float32Array(128)])
    probe.set('on', 1)
    probe.set('on', 0)
    probe.set('on', 1)
    probe.set('seed', 3)
    run()
    run()
    probe.set('on', 1) // already on: no press
    probe.set('seed', 3) // the same seed: a set all the same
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

  it('ignores an id the node does not have', () => {
    const probe = probeOf(requireNodeDefinition('gain'), 48000)
    probe.set('nothing', 3)
    expect(probe.get('nothing')).toBe(0)
    expect(probe.get('gain')).toBe(1)
  })
})

describe('a probe on a real Switch: a press is timed by the pulse set before it', () => {
  /** How many frames are high (the on value 1) over `blocks` blocks of `frames`. */
  const high = (probe: ReturnType<typeof probeOf>, blocks: number, frames = 128) => {
    let count = 0
    for (let b = 0; b < blocks; b++) {
      const out = new Float32Array(128).fill(-1)
      probe.process(context(frames), [], [out])
      count += out.subarray(0, frames).filter((v) => v === 1).length
    }
    return count
  }
  const make = () => probeOf(requireNodeDefinition('switch'), 48000)

  it('a pulse set before the press times it (48 frames for 0.001 s)', () => {
    const probe = make()
    probe.set('mode', 2)
    probe.set('pulse', 0.001)
    probe.set('on', 1)
    expect(high(probe, 30)).toBe(48)
  })

  it('a pulse set after the press does not: the default 0.05 s, 2400 frames', () => {
    const probe = make()
    probe.set('mode', 2)
    probe.set('on', 1)
    probe.set('pulse', 0.001)
    expect(high(probe, 30)).toBe(2400)
  })

  it('press, release, pulse, press between two blocks: the second press takes the new pulse', () => {
    const probe = make()
    probe.set('mode', 2)
    probe.set('pulse', 0.01)
    high(probe, 1)
    probe.set('on', 1)
    probe.set('on', 0)
    probe.set('pulse', 0.001)
    probe.set('on', 1)
    expect(high(probe, 30)).toBe(48)
  })

  it('the same with 7-frame blocks', () => {
    const probe = make()
    probe.set('mode', 2)
    probe.set('pulse', 0.001)
    probe.set('on', 1)
    expect(high(probe, 30, 7)).toBe(48)
  })
})

describe('a call of no frames is neutral for every node with a latched parameter (what the probe’s settle needs)', () => {
  const latched = nodeDefinitions.filter((definition) => definition.params.some((spec) => spec.latch !== undefined))

  it('covers the latched types', () => {
    expect(latched.map((definition) => definition.type)).toEqual(expect.arrayContaining(['switch', 'noise', 'geiger', 'random']))
  })

  /** Renders 30 blocks with presses at blocks 5 and 25 (the first, of the default 0.05 s, runs from 5 to 23); a call of no frames before block 10 when `zeroAt` says so. Returns every output frame, readout and send. */
  const render = (definition: NodeDefinition, zeroAt: number): number[] => {
    const setup = { sampleRate: 48000, structural: Float64Array.from(definition.params, (spec) => (spec.structural ? spec.default : 0)), channels: 1, layout: 'mono' as const, channel: 0, quality: 'normal' as const, voiceSalt: 0, lane: 0 }
    const node = definition.create(setup)
    node.setTrack?.('t')
    let seed = 7
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return (seed / 2 ** 32) * 2 - 1
    }
    const inputs = definition.inputs.map((port) => Array.from({ length: port.channels ?? 1 }, () => new Float32Array(128)))
    const outputs = definition.outputs.map((port) => Array.from({ length: port.channels ?? 1 }, () => new Float32Array(128)))
    const io = { inputs, outputs, read: new Uint8Array(outputs.length).fill(1) }
    const tap = [new Float32Array(128), new Float32Array(128)] as const
    const input = new Float32Array(128)
    const sent: number[] = []
    const voices = [voiceFacts({ frequency: 220, velocity: 0.5, gate: true, trigger: 1 }), voiceFacts({ frequency: 330.3, velocity: 0.7, gate: true, trigger: 2 })]
    const contextOf = (block: number, frames: number): ProcessContext => ({
      frames,
      hop: 1,
      sampleRate: 48000,
      tempo: 120,
      voice: voices[block >= 10 ? 1 : 0],
      samples: new SampleBank(),
      expression: { cc: Float32Array.from({ length: 120 }, (_, i) => i / 119), bend: 0.1, bendRange: 2, pressure: 0.2 },
      input: [input],
      sends: { add: (_track, buffer, amount, count) => { for (let i = 0; i < count; i++) sent.push((buffer[0]![i] as number) * amount, (buffer[buffer.length - 1]![i] as number) * amount) } },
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
      for (const channel of tap) for (let i = 0; i < 128; i++) channel[i] = random()
      for (let i = 0; i < 128; i++) input[i] = random()
      // What the probe's settle hands the node: the values it already holds and no latch count, no voice, expression, input,
      // sends or taps, unwired inputs and fresh outputs.
      if (block === zeroAt) {
        const settleIO = { inputs: definition.inputs.map(() => null), outputs: definition.outputs.map((port) => Array.from({ length: port.channels ?? 1 }, () => new Float32Array(128))), read: new Uint8Array(definition.outputs.length).fill(1) }
        node.process({ frames: 0, hop: 1, sampleRate: 48000, tempo: 120, samples: new SampleBank() }, settleIO, { ...frameOf(block - 1), latched: new Uint16Array(definition.params.length) })
      }
      node.process(contextOf(block, 128), io, frameOf(block))
      for (const port of outputs) for (const channel of port) result.push(...channel)
      if (node.readout) result.push(node.readout())
    }
    return [...result, ...sent]
  }

  for (const definition of latched) {
    it(`${definition.type}: outputs, readouts and sends bit for bit unchanged`, () => {
      const plain = render(definition, -1)
      const settled = render(definition, 10)
      expect(settled.length).toBe(plain.length)
      expect(settled.findIndex((value, i) => !Object.is(value, plain[i]))).toBe(-1)
    })
  }
})
