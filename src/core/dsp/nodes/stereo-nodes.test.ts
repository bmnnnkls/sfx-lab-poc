import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { requireNodeDefinition } from '../registry'
import { probeOf } from '../probe'
import { hasChannelOverride } from '../channel-override'
import { downmixInto, downmixMatrix } from '../layout'
import type { Channels } from '../types'

const SAMPLE_RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

const context = (frames = FRAMES) => ({
  frames,
  sampleRate: SAMPLE_RATE,
  voice: { frequency: 440, velocity: 1, gate: false, trigger: 0 },
  samples: new SampleBank(),
})

const sine = (frequency: number, length: number) =>
  Float32Array.from({ length }, (_, i) => Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE))

/** A stereo signal for a port: one block per channel, holding `left` and `right` (each at most one block). */
const stereo = (left: ArrayLike<number>, right: ArrayLike<number>): Float32Array[] => {
  const pair = [new Float32Array(FRAMES), new Float32Array(FRAMES)]
  pair[0]!.set(left)
  pair[1]!.set(right)
  return pair
}

/** Two channels as the engine's mixing hands them across (`ProcessContext.input`). */
const boundary = (left: ArrayLike<number>, right: ArrayLike<number>): Channels => stereo(left, right)

const blank = (): Float32Array[] => [new Float32Array(FRAMES), new Float32Array(FRAMES)]

/** Runs a node over `blocks` blocks of stereo (a pair of channels) or mono input and returns the left and right channels it produced. */
const runStereo = (type: string, input: Float32Array | Float32Array[], blocks: number, params: Record<string, number> = {}) => {
  const definition = requireNodeDefinition(type)
  const node = probeOf(definition, SAMPLE_RATE)
  for (const [id, value] of Object.entries(params)) node.set(id, value)
  const left = new Float32Array(blocks * FRAMES)
  const right = new Float32Array(blocks * FRAMES)
  for (let block = 0; block < blocks; block++) {
    const slice = input instanceof Float32Array ? input.subarray(block * FRAMES, (block + 1) * FRAMES) : input
    const out = blank()
    node.process(context(), [slice], [out])
    left.set(out[0]!, block * FRAMES)
    right.set(out[1]!, block * FRAMES)
  }
  return { left, right }
}

const power = (buffer: Float32Array) => buffer.reduce((sum, v) => sum + v * v, 0)
const correlation = (a: Float32Array, b: Float32Array) => {
  let ab = 0
  for (let i = 0; i < a.length; i++) ab += a[i]! * b[i]!
  return ab / Math.sqrt(power(a) * power(b))
}

describe('pan', () => {
  const input = sine(440, FRAMES)
  const panned = (pan: number) => runStereo('pan', input, 1, { pan })

  it('keeps the total power the same wherever the sound is placed', () => {
    const centre = power(panned(0).left) + power(panned(0).right)
    for (const pan of [-1, -0.6, -0.2, 0.3, 0.8, 1]) {
      const { left, right } = panned(pan)
      expect(power(left) + power(right)).toBeCloseTo(centre, 3)
    }
  })

  it('puts a hard-left sound only in the left channel and a hard-right one only in the right', () => {
    expect(power(panned(-1).right)).toBeCloseTo(0, 10)
    expect(power(panned(-1).left)).toBeGreaterThan(1)
    expect(power(panned(1).left)).toBeCloseTo(0, 10)
  })

  it('is -3 dB in each channel at the centre, equal in both', () => {
    const { left, right } = panned(0)
    expect(left[10]! / input[10]!).toBeCloseTo(Math.SQRT1_2, 6)
    expect(left).toEqual(right)
  })
})

describe('width', () => {
  const wide = stereo(sine(300, FRAMES), sine(500, FRAMES))

  it('leaves the signal as it is at 1', () => {
    const { left, right } = runStereo('width', wide, 1, { width: 1 })
    for (let i = 0; i < FRAMES; i++) {
      expect(left[i]).toBeCloseTo(wide[0]![i]!, 6)
      expect(right[i]).toBeCloseTo(wide[1]![i]!, 6)
    }
  })

  it('makes the two channels identical at 0', () => {
    const { left, right } = runStereo('width', wide, 1, { width: 0 })
    expect(left).toEqual(right)
  })

  it('keeps the centre (what is the same in both channels) whatever the width', () => {
    const centred = stereo(sine(300, FRAMES), sine(300, FRAMES))
    for (const width of [0, 0.5, 2]) {
      const { left } = runStereo('width', centred, 1, { width })
      expect(left[40]).toBeCloseTo(centred[0]![40]!, 6)
    }
  })
})

describe('mono sum', () => {
  it('averages the two channels', () => {
    const definition = requireNodeDefinition('monoSum')
    const out = new Float32Array(FRAMES)
    probeOf(definition, SAMPLE_RATE).process(context(), [stereo([1, 0.5], [0, 0.5])], [out])
    expect(Array.from(out.slice(0, 2))).toEqual([0.5, 0.5])
  })
})

describe('stereo reverb', () => {
  const blocks = 200
  const mono = sine(440, FRAMES * blocks).map((v, i) => (i < 4 * FRAMES ? v : 0)) // a short burst, then the tail

  const tail = (() => {
    const definition = requireNodeDefinition('stereoReverb')
    const node = probeOf(definition, SAMPLE_RATE)
    node.set('mix', 1)
    const left = new Float32Array(blocks * FRAMES)
    const right = new Float32Array(blocks * FRAMES)
    for (let block = 0; block < blocks; block++) {
      const slice = mono.subarray(block * FRAMES, (block + 1) * FRAMES)
      const out = blank()
      node.process(context(), [stereo(slice, slice)], [out])
      left.set(out[0]!, block * FRAMES)
      right.set(out[1]!, block * FRAMES)
    }
    return { left, right }
  })()

  it('makes a tail from a mono source whose channels differ', () => {
    expect(power(tail.left)).toBeGreaterThan(0.01)
    expect(correlation(tail.left, tail.right)).toBeLessThan(0.9)
  })

  it('is still mono-compatible: the sum keeps most of the energy instead of cancelling', () => {
    const sum = tail.left.map((v, i) => v + tail.right[i]!)
    expect(power(sum)).toBeGreaterThan(0.5 * (power(tail.left) + power(tail.right)))
  })

  it('passes the input through untouched at mix 0', () => {
    const definition = requireNodeDefinition('stereoReverb')
    const node = probeOf(definition, SAMPLE_RATE)
    node.set('mix', 0)
    const input = stereo(sine(300, FRAMES), sine(500, FRAMES))
    const out = blank()
    node.process(context(), [input], [out])
    expect(out).toEqual(input)
  })
})

describe('ping-pong delay', () => {
  it('bounces the echoes between the channels', () => {
    const definition = requireNodeDefinition('pingPong')
    const node = probeOf(definition, SAMPLE_RATE)
    node.set('time', 0.01) // 480 samples
    node.set('feedback', 0.8)
    node.set('mix', 1)
    const impulse = blank()
    impulse[0]![0] = 1
    impulse[1]![0] = 1
    const left: number[] = []
    const right: number[] = []
    for (let block = 0; block < 40; block++) {
      const out = blank()
      node.process(context(), [block === 0 ? impulse : blank()], [out])
      left.push(...out[0]!)
      right.push(...out[1]!)
    }
    const at = (channel: number[], position: number) => channel[position]!
    expect(at(left, 480)).toBeCloseTo(1, 3) // first echo: left
    expect(at(right, 480)).toBeCloseTo(0, 3)
    expect(at(right, 960)).toBeCloseTo(0.8, 3) // second echo: right
    expect(at(left, 960)).toBeCloseTo(0, 3)
    expect(at(left, 1440)).toBeCloseTo(0.64, 3) // then left again, quieter
  })
})

describe('Track in', () => {
  /** What the node outputs, made for stereo when a channel is asked for: that channel of its two. */
  const read = (input: Channels | undefined, channel?: 0 | 1) => {
    const node = probeOf(requireNodeDefinition('trackIn'), SAMPLE_RATE, 0, channel === undefined ? 1 : 2)
    const out = blank()
    node.process({ ...context(4), input }, [], [channel === undefined ? out[0]! : out])
    return Array.from(out[channel ?? 0]!.subarray(0, 4))
  }

  it('can run in stereo: each copy reads its channel, and a mono input is heard in both', () => {
    expect(hasChannelOverride(requireNodeDefinition('trackIn'))).toBe(true)
    const input = boundary([0.5, 0.25, 0, 1], [-0.5, 0, 0.5, 1])
    expect(read(input, 0)).toEqual([0.5, 0.25, 0, 1])
    expect(read(input, 1)).toEqual([-0.5, 0, 0.5, 1])
    const mono = [Float32Array.from({ length: FRAMES }, (_, i) => i / 4)]
    expect(read(mono, 0)).toEqual([0, 0.25, 0.5, 0.75])
    expect(read(mono, 1)).toEqual([0, 0.25, 0.5, 0.75])
  })

  it('in mono reads a mono input as it is and a stereo one as the average of its channels', () => {
    expect(read([Float32Array.from({ length: FRAMES }, (_, i) => i / 4)])).toEqual([0, 0.25, 0.5, 0.75])
    expect(read(boundary([0.5, 0.25, 0, 1], [-0.5, 0, 0.5, 1]))).toEqual([0, 0.125, 0.25, 1])
    expect(read(undefined)).toEqual([0, 0, 0, 0])
  })

  it('at four channels hears a mono input in every channel and a stereo one by the table (L, R, 0, 0), every channel written', () => {
    const at4 = (input: Channels) => {
      const node = probeOf(requireNodeDefinition('trackIn'), SAMPLE_RATE, 0, 4)
      const out = Array.from({ length: 4 }, () => new Float32Array(FRAMES).fill(9)) // written over, or the test sees the 9
      node.process({ ...context(4), input }, [], [out])
      return out.map((channel) => Array.from(channel.subarray(0, 4)))
    }
    const mono = [Float32Array.from({ length: FRAMES }, (_, i) => i / 4)]
    expect(at4(mono)).toEqual([0, 1, 2, 3].map(() => [0, 0.25, 0.5, 0.75]))
    const stereo = boundary([0.5, 0.25, 0, 1], [-0.5, 0, 0.5, 1])
    const table = Array.from({ length: 4 }, () => new Float32Array(4))
    downmixInto(downmixMatrix('stereo', { discrete: 4 }), stereo, table, 4)
    expect(at4(stereo)).toEqual(table.map((channel) => Array.from(channel)))
    expect(at4(stereo)).toEqual([[0.5, 0.25, 0, 1], [-0.5, 0, 0.5, 1], [0, 0, 0, 0], [0, 0, 0, 0]])
  })
})
