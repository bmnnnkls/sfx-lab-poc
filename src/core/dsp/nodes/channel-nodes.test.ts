import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { createRng } from '../random'
import { requireNodeDefinition } from '../registry'
import { probeOf } from '../probe'
import { hasChannelOverride } from '../channel-override'
import { balanceGains, downmixInto, downmixMatrix, layoutOf } from '../layout'
import type { Channels } from '../types'
import { voiceFacts } from '../voice-facts'

/*
 * The nodes that work on more than one channel, from *Pan*, *Width* and *Downmix* (the converters and the layout nodes) to
 * *Reverb* and the delay lifted over two channels with their `spread`, *Ping-pong* and *Track in* at 1, 2 and 4 channels (ADR-0006
 * rules 2 to 4, I3a steps 2 to 5). Every case that pins a number taken before the nodes were lifted says where it was taken.
 */

const SAMPLE_RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

const context = (frames = FRAMES) => ({
  frames,
  sampleRate: SAMPLE_RATE,
  voice: voiceFacts({ frequency: 440, velocity: 1, gate: false, trigger: 0 }),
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

  it('places a mono input bit for bit as before its input took stereo (taken at ef1394b), under a buffer too', () => {
    const hash = createHash('sha256')
    const node = probeOf(requireNodeDefinition('pan'), SAMPLE_RATE)
    const rng = createRng(9)
    const ramp = Float32Array.from({ length: FRAMES }, (_, i) => -1 + (2 * i) / FRAMES)
    for (let block = 0; block < 60; block++) {
      node.set('pan', Math.sin(block) * 0.9)
      ;(node.frame.buffers as Array<Float32Array | null>).splice(0, 1, block % 5 === 2 ? ramp : null)
      const mono = Float32Array.from({ length: FRAMES }, () => rng.next() * 2 - 1)
      const out = blank()
      node.process(context(), [mono], [out])
      hash.update(new Uint8Array(out[0]!.buffer))
      hash.update(new Uint8Array(out[1]!.buffer))
    }
    expect(hash.digest('hex')).toBe('065b788a69d9b4219216ef7f9480b369605c809a8ac54471ad0fb4ab800b1917')
  })

  it('balances a stereo input on the strip\'s curve, unity at the centre (the strip itself: `engine/pan-balance.test.ts`)', () => {
    const wide = stereo(sine(300, FRAMES), sine(500, FRAMES).map((v) => v * 0.7))
    const gains = new Float64Array(2)
    for (const pan of [-1, -0.2, 0.4, 1]) {
      const node = probeOf(requireNodeDefinition('pan'), SAMPLE_RATE, 0, 2)
      node.set('pan', pan)
      const out = blank()
      node.process(context(), [wide], [out])
      balanceGains(pan, gains)
      for (const i of [3, 17, 90]) {
        expect(out[0]![i]).toBe(Math.fround(wide[0]![i]! * gains[0]!))
        expect(out[1]![i]).toBe(Math.fround(wide[1]![i]! * gains[1]!))
      }
    }
    const centre = blank()
    probeOf(requireNodeDefinition('pan'), SAMPLE_RATE, 0, 2).process(context(), [wide], [centre])
    expect(centre).toEqual(wide)
  })

  it('downmixes a wider input to stereo by the table (four bare channels are discrete: the first two), then balances it', () => {
    const quad = [sine(300, FRAMES), sine(500, FRAMES), sine(700, FRAMES), sine(900, FRAMES)]
    const node = probeOf(requireNodeDefinition('pan'), SAMPLE_RATE, 0, 4)
    node.set('pan', 0.3)
    const out = blank()
    node.process(context(), [quad], [out])
    const folded = blank()
    downmixInto(downmixMatrix(layoutOf(4), 'stereo'), quad, folded, FRAMES)
    const expected = blank()
    const stereoPan = probeOf(requireNodeDefinition('pan'), SAMPLE_RATE, 0, 2)
    stereoPan.set('pan', 0.3)
    stereoPan.process(context(), [folded], [expected])
    expect(out).toEqual(expected)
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

describe('downmix', () => {
  const downmix = (input: Float32Array[], layout = 0, channels = input.length) => {
    const node = probeOf(requireNodeDefinition('downmix'), SAMPLE_RATE, 0, channels, 0, { layout })
    const out = layout === 0 ? [new Float32Array(FRAMES)] : blank()
    node.process(context(), [input], [out])
    return out
  }

  it('averages the two channels into mono, by default', () => {
    expect(Array.from(downmix(stereo([1, 0.5], [0, 0.5]))[0]!.slice(0, 2))).toEqual([0.5, 0.5])
  })

  it('is what Mono sum, the node it replaced, gave, bit for bit (taken at ef1394b): a stereo input, and a mono one as it is', () => {
    const hash = createHash('sha256')
    const rng = createRng(7)
    for (let block = 0; block < 50; block++) {
      const left = Float32Array.from({ length: FRAMES }, () => rng.next() * 2 - 1)
      const right = Float32Array.from({ length: FRAMES }, () => (rng.next() * 2 - 1) * 1e-3)
      const out = downmix(block % 5 === 4 ? [left] : [left, right])[0]!
      hash.update(new Uint8Array(out.buffer))
    }
    expect(hash.digest('hex')).toBe('319ec4b5b9c63341c38c1fe61312a64577df656751a8157c67fff38b1ce8a9e0')
    const table = [new Float32Array(FRAMES)]
    const input = stereo(sine(300, FRAMES), sine(500, FRAMES))
    downmixInto(downmixMatrix('stereo', 'mono'), input, table, FRAMES)
    expect(downmix(input)).toEqual(table)
  })

  it('at stereo: a stereo input passes as it is, a mono one is heard in both, four bare channels by the table', () => {
    const input = stereo(sine(300, FRAMES), sine(500, FRAMES))
    expect(downmix(input, 1)).toEqual(input)
    const mono = sine(300, FRAMES)
    expect(downmix([mono], 1)).toEqual([mono, mono])
    const quad = [sine(300, FRAMES), sine(500, FRAMES), sine(700, FRAMES), sine(900, FRAMES)]
    const folded = blank()
    downmixInto(downmixMatrix(layoutOf(4), 'stereo'), quad, folded, FRAMES)
    expect(downmix(quad, 1)).toEqual(folded)
    const mono6 = [new Float32Array(FRAMES)]
    const six = Array.from({ length: 6 }, (_, k) => sine(200 + 100 * k, FRAMES))
    downmixInto(downmixMatrix(layoutOf(6), 'mono'), six, mono6, FRAMES)
    expect(downmix(six)).toEqual(mono6)
  })

  it('is silence with nothing wired', () => {
    const out = [new Float32Array(FRAMES).fill(9)]
    probeOf(requireNodeDefinition('downmix'), SAMPLE_RATE).process(context(), [null], [out])
    expect(out[0]!.every((v) => v === 0)).toBe(true)
  })
})

describe('reverb on two channels', () => {
  const blocks = 200
  const mono = sine(440, FRAMES * blocks).map((v, i) => (i < 4 * FRAMES ? v : 0)) // a short burst, then the tail

  /** The lifted reverb as the plan runs it on two channels: one instance per channel, each made with its `channel`. */
  const lifted = (spread: number, params: Record<string, number> = {}, sampleRate = SAMPLE_RATE) =>
    [0, 1].map((channel) => {
      const node = probeOf(requireNodeDefinition('reverb'), sampleRate, 0, 1, channel, { spread })
      for (const [id, value] of Object.entries(params)) node.set(id, value)
      return node
    })

  const tail = (spread: number, left: Float32Array, right: Float32Array) => {
    const copies = lifted(spread, { mix: 1 })
    const out = { left: new Float32Array(blocks * FRAMES), right: new Float32Array(blocks * FRAMES) }
    for (let block = 0; block < blocks; block++) {
      const at = block * FRAMES
      copies.forEach((node, channel) => {
        const result = new Float32Array(FRAMES)
        node.process(context(), [(channel === 0 ? left : right).subarray(at, at + FRAMES)], [result])
        ;(channel === 0 ? out.left : out.right).set(result, at)
      })
    }
    return out
  }

  it('at Spread 0 gives identical channels from the same signal', () => {
    const { left, right } = tail(0, mono, mono)
    expect(power(left)).toBeGreaterThan(0.01)
    expect(left).toEqual(right)
  })

  it('at Spread 1 makes a tail from a mono source whose channels differ, and is still mono-compatible', () => {
    const { left, right } = tail(1, mono, mono)
    expect(power(left)).toBeGreaterThan(0.01)
    expect(correlation(left, right)).toBeLessThan(0.9)
    const sum = left.map((v, i) => v + right[i]!)
    expect(power(sum)).toBeGreaterThan(0.5 * (power(left) + power(right)))
  })

  it('each tank hears its own channel: a sound on the left alone leaves the right dry', () => {
    const { left, right } = tail(1, mono, new Float32Array(mono.length))
    expect(power(left)).toBeGreaterThan(0.01)
    expect(right.every((v) => v === 0)).toBe(true)
  })

  it('at Spread 1, with the same signal in both channels, is what Stereo reverb gave, bit for bit (taken at ef1394b)', () => {
    // Stereo reverb fed both tanks the mono sum (L + R) · 0.5, which is the signal itself when the two are the same. Every setting
    // at 44.1 and 48 kHz (the room and hall returns' among them), a frame that is not a finite number, and Size under a buffer.
    const settings: Record<string, number>[] = [{}, { size: 0.42, damping: 0.55, predelay: 12, mix: 1 }, { size: 0.88, damping: 0.5, predelay: 30, mix: 1 }, { size: 1, damping: 0, predelay: 100, mix: 0.4 }]
    const hash = createHash('sha256')
    for (const rate of [44100, 48000]) {
      for (let s = 0; s <= settings.length; s++) {
        const copies = lifted(1, settings[s] ?? { size: 0.6, predelay: 5 }, rate)
        const rng = createRng(s + 1)
        const input = Float32Array.from({ length: 300 * FRAMES }, (_, i) => (i < 20 * FRAMES ? (rng.next() * 2 - 1) * 0.5 : 0))
        if (s === 3) input[25 * FRAMES + 3] = Number.NaN
        const ramp = Float32Array.from({ length: FRAMES }, (_, i) => 0.3 + (0.6 * i) / FRAMES)
        for (let block = 0; block < 300; block++) {
          const slice = input.subarray(block * FRAMES, (block + 1) * FRAMES)
          for (const node of copies) {
            ;(node.frame.buffers as Array<Float32Array | null>).splice(0, 1, s === settings.length && block % 3 === 0 ? ramp : null)
            const out = new Float32Array(FRAMES)
            node.process({ ...context(), sampleRate: rate }, [slice], [out])
            hash.update(new Uint8Array(out.buffer))
          }
        }
      }
    }
    expect(hash.digest('hex')).toBe('24327c4782f82786cb8b8fc7a172b980c4278335d4a98faa30e53b325096e521')
  })

  it('passes the input through untouched at mix 0', () => {
    const input = stereo(sine(300, FRAMES), sine(500, FRAMES))
    const out = lifted(1, { mix: 0 }).map((node, channel) => {
      const result = new Float32Array(FRAMES)
      node.process(context(), [input[channel]!], [result])
      return result
    })
    expect(out).toEqual(input)
  })
})

describe('delay on two channels', () => {
  /** The first echo of an impulse in each channel of a lifted delay at `spread`: the frame it lands on. */
  const firstEchoes = (spread: number, time: number, sync = 0) =>
    [0, 1, 2].map((channel) => {
      const node = probeOf(requireNodeDefinition('delay'), SAMPLE_RATE, 0, 1, channel)
      for (const [id, value] of Object.entries({ time, feedback: 0, mix: 1, spread, sync, division: sync === 1 ? 10 : 0 })) node.set(id, value)
      const output: number[] = []
      for (let block = 0; block < 250; block++) {
        const input = new Float32Array(FRAMES)
        if (block === 0) input[0] = 1
        const out = new Float32Array(FRAMES)
        node.process({ ...context(), tempo: 120 }, [input], [out])
        output.push(...out)
      }
      return output.findIndex((v) => Math.abs(v) > 0.5)
    })

  it('at Spread 1, each echo is a tenth of the time later than the channel before: time · (1 + k · spread · 0.1)', () => {
    expect(firstEchoes(1, 0.1)).toEqual([4800, 5280, 5760])
    expect(firstEchoes(0.5, 0.2)).toEqual([9600, 10080, 10560])
    // A synced quarter at 120 BPM is 0.5 s: the later channels leave the beat.
    expect(firstEchoes(1, 0, 1)).toEqual([24000, 26400, 28800])
  })

  it('at Spread 0 every channel echoes at the time, bit for bit as before Spread existed (taken at ef1394b)', () => {
    expect(firstEchoes(0, 0.1)).toEqual([4800, 4800, 4800])
    const settings: Record<string, number>[] = [{}, { time: 0.0123, feedback: 0.9, mix: 0.5 }, { sync: 1, division: 3, feedback: 0.6 }, { time: 1.7, mix: 1 }]
    const hash = createHash('sha256')
    for (let s = 0; s < settings.length; s++) {
      const copies = [0, 1].map((channel) => probeOf(requireNodeDefinition('delay'), 48000, 0, 1, channel))
      for (const node of copies) for (const [id, value] of Object.entries(settings[s]!)) node.set(id, value)
      const inputs = [200, 300].map((seed) => {
        const rng = createRng(seed + s)
        return Float32Array.from({ length: 400 * FRAMES }, (_, i) => (i < 30 * FRAMES ? (rng.next() * 2 - 1) * 0.5 : 0))
      })
      const timeRamp = Float32Array.from({ length: FRAMES }, (_, i) => 0.2 + (0.1 * i) / FRAMES)
      for (let block = 0; block < 400; block++) {
        copies.forEach((node, c) => {
          ;(node.frame.buffers as Array<Float32Array | null>).splice(0, 1, block % 7 === 3 ? timeRamp : null)
          const out = new Float32Array(FRAMES)
          node.process({ ...context(), sampleRate: 48000, tempo: 128 }, [inputs[c]!.subarray(block * FRAMES, (block + 1) * FRAMES)], [out])
          hash.update(new Uint8Array(out.buffer))
        })
      }
    }
    expect(hash.digest('hex')).toBe('3344fa9a82004fd7e1177c75fb85281aa7f64ca58a750135a6602dc0732c7bb7')
  })

  it('moves a channel to a new Spread through the crossfade of its read heads, as a new time', () => {
    /** The largest step from one frame to the next, with Spread set to 1 at block 30 by a set or, `jump`, as a node built with it. */
    const largestStep = (crossfade: boolean) => {
      const node = probeOf(requireNodeDefinition('delay'), SAMPLE_RATE, 0, 1, 1)
      for (const [id, value] of Object.entries({ time: 0.01, feedback: 0.5, mix: 1 })) node.set(id, value)
      const input = sine(200, 60 * FRAMES)
      const jumped = probeOf(requireNodeDefinition('delay'), SAMPLE_RATE, 0, 1, 1)
      for (const [id, value] of Object.entries({ time: 0.01, feedback: 0.5, mix: 1, spread: 1 })) jumped.set(id, value)
      let last = 0
      let largest = 0
      for (let block = 0; block < 60; block++) {
        if (block === 30) node.set('spread', 1)
        const slice = input.subarray(block * FRAMES, (block + 1) * FRAMES)
        const out = new Float32Array(FRAMES), other = new Float32Array(FRAMES)
        node.process(context(), [slice], [out])
        jumped.process(context(), [slice], [other])
        // Without the crossfade: block 30 on, the output of a delay that had Spread 1 all along (its line is the same input).
        const heard = crossfade || block < 30 ? out : other
        for (const v of heard) {
          largest = Math.max(largest, Math.abs(v - last))
          last = v
        }
      }
      return largest
    }
    // A sine of 200 Hz moves at most 2π · 200 / 48000 ≈ 0.026 a frame and its echoes add up to twice it; the crossfade keeps
    // the change of time under that, where reading the new time at once steps by several times as much.
    expect(largestStep(true)).toBeLessThan(0.06)
    expect(largestStep(false)).toBeGreaterThan(0.1)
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

  it('at two channels: each copy reads its channel, and a mono input is heard in both', () => {
    expect(hasChannelOverride(requireNodeDefinition('trackIn'))).toBe(true)
    const input = boundary([0.5, 0.25, 0, 1], [-0.5, 0, 0.5, 1])
    expect(read(input, 0)).toEqual([0.5, 0.25, 0, 1])
    expect(read(input, 1)).toEqual([-0.5, 0, 0.5, 1])
    const mono = [Float32Array.from({ length: FRAMES }, (_, i) => i / 4)]
    expect(read(mono, 0)).toEqual([0, 0.25, 0.5, 0.75])
    expect(read(mono, 1)).toEqual([0, 0.25, 0.5, 0.75])
  })

  it('at one channel reads a mono input as it is and a stereo one as the average of its channels', () => {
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
