import { afterAll, describe, expect, it } from 'vitest'
import { energyAboveDb } from '../../../../tests/harness/quality'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { type NodeProbe, probeOf } from '../probe'
import { requireNodeDefinition } from '../registry'
import { reverbTailSeconds } from './reverb-tank'

/*
 * The reverb's predelay glides (I5 step 13, the review's fault 4): a held predelay is read at whole frames, as before; a moved one
 * glides to its new length and reads between frames on the way, as the comb's period does, and lands on the whole frame. Before
 * this step the length went straight to each new whole frame, so a moving predelay jumped a frame at a time and crackled.
 */

const RATE = 48000
const definition = requireNodeDefinition('reverb')
const samples = new SampleBank()
const index = (id: string): number => definition.params.findIndex((spec) => spec.id === id)
const PREDELAY = index('predelay')

/** Printed with `REVERB_TABLE=1`: the figures the step's report quotes. */
const table: string[] = []
afterAll(() => {
  if (process.env.REVERB_TABLE) console.log(table.join('\n'))
})

type Predelay = (frame: number) => number

interface Render {
  readonly input: Float32Array
  readonly params?: Readonly<Record<string, number>>
  /** The predelay in ms at each frame; held at its default (0) when absent. */
  readonly predelay?: Predelay
  /**
   * How the predelay reaches the node: `buffer` hands it each block as a buffer of its frames (a route, a curve, a set's ramp), `held`
   * sets the value at each block's start (a value changed between blocks).
   */
  readonly by?: 'buffer' | 'held'
  /**
   * The predelay's stored value before the first block when it comes as a buffer: what the executor holds for a parameter a route or
   * a curve drives from the start, which need not be the buffer's first frame. The first frame's value when absent.
   */
  readonly stored?: number
  /** The blocks' lengths, cycled. */
  readonly lengths?: readonly number[]
  readonly rate?: number
  readonly probe?: NodeProbe
}

/** The reverb's output over the input's length. */
const render = ({ input, params = {}, predelay, by = 'buffer', stored, lengths = [MAX_BLOCK_FRAMES], rate = RATE, probe = probeOf(definition, rate) }: Render): Float32Array => {
  for (const [id, value] of Object.entries(params)) probe.set(id, value)
  if (predelay !== undefined) probe.set('predelay', by === 'buffer' && stored !== undefined ? stored : predelay(0))
  const out = new Float32Array(input.length)
  const buffers = probe.frame.buffers as Array<Float32Array | null>
  for (let at = 0, b = 0; at < input.length; b++) {
    const length = Math.min(lengths[b % lengths.length] as number, input.length - at)
    if (predelay !== undefined && by === 'held') probe.set('predelay', predelay(at))
    if (predelay !== undefined && by === 'buffer') buffers[PREDELAY] = Float32Array.from({ length }, (_, i) => predelay(at + i))
    probe.process({ frames: length, sampleRate: rate, samples }, [input.subarray(at, at + length)], [out.subarray(at, at + length)])
    if (predelay !== undefined && by === 'buffer') {
      // As the executor leaves a buffered parameter: at its last frame, no buffer.
      probe.set('predelay', (buffers[PREDELAY] as Float32Array)[length - 1] as number)
      buffers[PREDELAY] = null
    }
    at += length
  }
  return out
}

const sine = (frames: number, hz: number, amplitude: number, rate = RATE): Float32Array => Float32Array.from({ length: frames }, (_, n) => amplitude * Math.sin((2 * Math.PI * hz * n) / rate))
const impulseAt = (frames: number, at: number): Float32Array => {
  const signal = new Float32Array(frames)
  signal[at] = 1
  return signal
}
const firstOver = (signal: Float32Array, level: number, from = 0): number => {
  for (let i = from; i < signal.length; i++) if (Math.abs(signal[i] as number) > level) return i
  return -1
}
const largestDifference = (a: Float32Array, b: Float32Array): number => {
  let largest = 0
  for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs((a[i] as number) - (b[i] as number)))
  return largest
}
/** The first frame where two renders differ in any bit, and both values there; null when they are the same throughout. */
const firstDifference = (a: Float32Array, b: Float32Array): string | null => {
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return `frame ${i}: ${a[i]} against ${b[i]} (largest difference ${largestDifference(a, b)})`
  return null
}

// The review's probe: a 220 Hz sine through the reverb (Mix 0.5, so the wet is heard beside the dry), the predelay going from 10 to 50
// ms over half a second from 0.5 s on, against the same render with the predelay held.
const SWEEP_AT = 0.5 * RATE
const SWEEP_FRAMES = 0.5 * RATE
const PROBE_FRAMES = 2 * RATE
/** The span the energy is read over: the sweep and the 0.4 s after it, where a glide comes to rest. */
const SPAN: readonly [number, number] = [SWEEP_AT, SWEEP_AT + SWEEP_FRAMES + 0.4 * RATE]
const PROBE_PARAMS = { mix: 0.5 }
const sweep: Predelay = (n) => (n < SWEEP_AT ? 10 : n < SWEEP_AT + SWEEP_FRAMES ? 10 + (40 * (n - SWEEP_AT)) / SWEEP_FRAMES : 50)
const highs = (signal: Float32Array): number => energyAboveDb(signal, RATE, 4000, SPAN[0], SPAN[1])

/** Uneven blocks, as the project's block-cut tests use them. */
const MIXED = [128, 100, 7, 1, 64, 33, 128, 2, 127]
/** Blocks of 1 to 128 frames, drawn from a seeded generator. */
const RANDOM = ((): number[] => {
  let state = 12345
  return Array.from({ length: 997 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return 1 + (state % MAX_BLOCK_FRAMES)
  })
})()

describe('the reverb’s predelay (I5 step 13)', () => {
  it('held, reads whole frames: with Mix at 1 the output is the output at predelay 0 later by the predelay’s frames, bit for bit', () => {
    const frames = 24000
    const noise = Float32Array.from({ length: frames }, (_, n) => Math.sin(n * 12.9898) * 0.5)
    const none = render({ input: noise, params: { mix: 1, size: 0.4 } })
    for (const ms of [1, 12.34, 30, 100]) {
      const delay = Math.round((ms / 1000) * RATE)
      const held = render({ input: noise, params: { mix: 1, size: 0.4, predelay: ms } })
      expect(Array.from(held.subarray(delay)), `${ms} ms`).toEqual(Array.from(none.subarray(0, frames - delay)))
      expect(held.subarray(0, delay).every((value) => value === 0), `${ms} ms`).toBe(true)
    }
  })

  it('the review’s probe: a sweep from 10 to 50 ms over half a second lifts the energy above 4 kHz by under 3 dB over the predelay held, as a buffer and as values set between blocks', () => {
    const input = sine(PROBE_FRAMES, 220, 0.5)
    const heldAt10 = highs(render({ input, params: { ...PROBE_PARAMS, predelay: 10 } }))
    const heldAt50 = highs(render({ input, params: { ...PROBE_PARAMS, predelay: 50 } }))
    const buffered = highs(render({ input, params: PROBE_PARAMS, predelay: sweep, by: 'buffer' }))
    const held = highs(render({ input, params: PROBE_PARAMS, predelay: sweep, by: 'held' }))
    table.push(`probe: above 4 kHz, held at 10 ms ${heldAt10.toFixed(1)} dBFS, at 50 ms ${heldAt50.toFixed(1)}; swept as a buffer ${buffered.toFixed(1)} (${(buffered - heldAt10).toFixed(1)} dB over), as values set each block ${held.toFixed(1)} (${(held - heldAt10).toFixed(1)} dB over)`)
    expect(buffered - heldAt10).toBeLessThan(3)
    expect(held - heldAt10).toBeLessThan(3)
  })

  it.each([
    ['1', [1]],
    ['16', [16]],
    ['128', [128]],
    ['uneven', MIXED],
  ])('the probe’s sweep in blocks of %s agrees with blocks of 128 within 1e-6 (ADR-0012 rule 3), as a buffer and set at the same frames', (_, lengths) => {
    const input = sine(SPAN[1], 220, 0.5)
    const reference = render({ input, params: PROBE_PARAMS, predelay: sweep })
    const cut = render({ input, params: PROBE_PARAMS, predelay: sweep, lengths })
    const difference = largestDifference(cut, reference)
    table.push(`blocks of ${lengths.join(',')}: largest difference from blocks of 128 ${difference}`)
    expect(difference).toBeLessThanOrEqual(1e-6)
    // A set between blocks glides as a buffer that steps at the same frame does: a jump at a frame where every cut has a block's start.
    const jump: Predelay = (n) => (n < 1536 * 7 ? 10 : 50)
    const set = render({ input, params: PROBE_PARAMS, predelay: jump, by: 'held', lengths: [...lengths].length === 1 ? lengths : [128] })
    const stepped = render({ input, params: PROBE_PARAMS, predelay: jump, by: 'buffer', lengths })
    expect(largestDifference(set, stepped)).toBeLessThanOrEqual(1e-6)
  })

  it('a moved predelay lands on the whole frame: an impulse after the glide comes out as at a predelay held there, at the same frame', () => {
    // Mix 1, so the output is the tank's alone. The predelay jumps from 10 to 37.5 ms (1800 frames) at 0.1 s; an impulse at 1 s, when
    // the glide is at rest, is what the same render without it differs by.
    const frames = 1.5 * RATE
    const jump: Predelay = (n) => (n < 0.1 * RATE ? 10 : 37.5)
    const params = { mix: 1, size: 0.3 }
    const quiet = new Float32Array(frames)
    const base = render({ input: quiet, params, predelay: jump })
    const kicked = render({ input: impulseAt(frames, RATE), params, predelay: jump })
    const added = kicked.map((value, i) => value - (base[i] as number))
    const alone = render({ input: impulseAt(frames, RATE), params: { ...params, predelay: 37.5 } })
    // Not a frame early (a read between frames would put some of it a frame early), and the same impulse response after that.
    expect(firstOver(added, 0)).toBe(firstOver(alone, 0))
    expect(largestDifference(added, alone)).toBeLessThanOrEqual(1e-6)
  })

  it('a reset clears the glide: after a reset mid-glide the node renders as one just made', () => {
    const input = sine(48000, 220, 0.5)
    const probe = probeOf(definition, RATE)
    render({ input: input.subarray(0, 6000), params: { mix: 0.7 }, predelay: (n) => (n < 3000 ? 5 : 80), probe })
    probe.reset()
    const again = render({ input, params: { mix: 0.7, predelay: 20 }, probe })
    const fresh = render({ input, params: { mix: 0.7, predelay: 20 } })
    expect(Array.from(again)).toEqual(Array.from(fresh))
  })

  describe('a node made or reset takes its predelay at once, under a buffer from the buffer’s first frame, whatever the stored value', () => {
    // Listening row 49's signal: a 220 Hz tone, Mix 0.5, the predelay at 10 ms from the first frame by a buffer while the value the
    // executor stores for it is 0 (a route or a curve from the start), over 0.6 s.
    const BLOCKS: ReadonlyArray<readonly [string, readonly number[]]> = [
      ['blocks of 128', [MAX_BLOCK_FRAMES]],
      ['blocks of 1 to 128', RANDOM],
    ]
    const at10: Predelay = () => 10

    it.each([[48000], [44100]])('just made, at %i Hz: renders as a node with 10 ms held, bit for bit', (rate) => {
      const input = sine(0.6 * rate, 220, 0.5, rate)
      const held = render({ input, rate, params: { ...PROBE_PARAMS, predelay: 10 } })
      for (const [name, lengths] of BLOCKS) expect(firstDifference(render({ input, rate, params: PROBE_PARAMS, predelay: at10, stored: 0, lengths }), held), name).toBeNull()
    })

    it.each([[48000], [44100]])('reset after use, at %i Hz: renders as a node just made with 10 ms held, bit for bit', (rate) => {
      const input = sine(0.6 * rate, 220, 0.5, rate)
      const held = render({ input, rate, params: { ...PROBE_PARAMS, predelay: 10 } })
      for (const [name, lengths] of BLOCKS) {
        const probe = probeOf(definition, rate)
        // Used: a tone through a predelay that jumps mid-render and is still gliding when the reset comes.
        render({ input: input.subarray(0, 6000), rate, params: PROBE_PARAMS, predelay: (n) => (n < 3000 ? 40 : 90), lengths, probe })
        probe.reset()
        expect(firstDifference(render({ input, rate, params: PROBE_PARAMS, predelay: at10, stored: 0, lengths, probe }), held), name).toBeNull()
      }
    })

    it('a buffer whose first frame differs from the rest glides from the first frame: as a node whose stored value was that frame’s', () => {
      const input = sine(0.6 * RATE, 220, 0.5)
      const moving: Predelay = (n) => (n === 0 ? 10 : 50)
      for (const [name, lengths] of BLOCKS) {
        const fromFirst = render({ input, params: PROBE_PARAMS, predelay: moving, stored: 10, lengths })
        expect(firstDifference(render({ input, params: PROBE_PARAMS, predelay: moving, stored: 0, lengths }), fromFirst), name).toBeNull()
        // And it glides: the first block is not yet what a predelay held at 50 ms gives, nor one held at 10 ms after it.
        const first = (signal: Float32Array) => signal.subarray(0, MAX_BLOCK_FRAMES)
        expect(firstDifference(first(fromFirst), first(render({ input, params: { ...PROBE_PARAMS, predelay: 10 } }))), name).toBeNull()
        expect(firstDifference(fromFirst, render({ input, params: { ...PROBE_PARAMS, predelay: 10 } })), name).not.toBeNull()
        expect(firstDifference(fromFirst, render({ input, params: { ...PROBE_PARAMS, predelay: 50 } })), name).not.toBeNull()
      }
    })

    it('a first call of no frames leaves the predelay to the first call that renders one, and that call takes its first frame', () => {
      const input = sine(0.6 * RATE, 220, 0.5)
      const held = render({ input, params: { ...PROBE_PARAMS, predelay: 10 } })
      const probe = probeOf(definition, RATE)
      probe.set('mix', PROBE_PARAMS.mix)
      probe.set('predelay', 0)
      const buffers = probe.frame.buffers as Array<Float32Array | null>
      buffers[PREDELAY] = new Float32Array(0)
      probe.process({ frames: 0, sampleRate: RATE, samples }, [new Float32Array(0)], [new Float32Array(0)])
      buffers[PREDELAY] = null
      expect(firstDifference(render({ input, params: PROBE_PARAMS, predelay: at10, stored: 0, probe }), held)).toBeNull()
    })
  })

  it('a frame that is not finite during a glide leaves the predelay and the tank finite (rule 4)', () => {
    const input = sine(24000, 220, 0.5)
    input[5000] = Number.NaN
    input[5001] = Number.POSITIVE_INFINITY
    const out = render({ input, params: { mix: 0.5 }, predelay: (n) => (n < 4900 ? 10 : 90) })
    // The frames that carry the poisoned input out of the line and through the tank are what they are; after a second all are finite.
    expect(out.subarray(20000).every(Number.isFinite)).toBe(true)
  })

  it('the declared tail stays true after a glide: a predelay lowered from 100 ms to 0 as the input stops lets what was in the line out within the glide’s 0.1 s, and the ring falls 80 dB below the input within the tail declared at 0', () => {
    const tailAt = (size: number, mix: number) => reverbTailSeconds(RATE, Float64Array.from(definition.params, (spec) => (spec.id === 'size' ? size : spec.id === 'mix' ? mix : spec.id === 'damping' ? 0.5 : spec.id === 'predelay' ? 0 : spec.default)))
    // A block's start, where the set lands.
    const stop = 188 * MAX_BLOCK_FRAMES
    const lowered: Predelay = (n) => (n < stop ? 100 : 0)
    // An impulse on the last frame before the input stops leaves the line where the glide's read reaches its age; the tank's output
    // starts its own shortest path later, as at a predelay held at 0 (before this step the read went straight to 0 and passed it).
    const frames = RATE
    const params = { mix: 1, size: 0, damping: 0.5 }
    const moved = render({ input: impulseAt(frames, stop - 1), params, predelay: lowered, by: 'held' })
    const at0 = render({ input: impulseAt(frames, stop - 1), params: { ...params, predelay: 0 } })
    const left = firstOver(moved, 0) - firstOver(at0, 0)
    table.push(`the impulse left the line ${left} frames (${((1000 * left) / RATE).toFixed(1)} ms) after the input stopped, the predelay gliding from 100 ms to 0`)
    expect(left).toBeGreaterThan(0)
    expect(left / RATE).toBeLessThan(0.1)
    // Noise at full scale for 0.5 s, then silence: the last frame over 1e-4 (80 dB below it) after the stop, against the tail.
    let state = 7
    const noise = Float32Array.from({ length: 4 * RATE }, (_, n) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return n < stop ? (state / 0x100000000) * 2 - 1 : 0
    })
    for (const [size, mix] of [[0, 0.01], [0, 1], [0.6, 0.01], [0.6, 1]] as const) {
      const out = render({ input: noise, params: { size, mix, damping: 0.5 }, predelay: lowered, by: 'held' })
      let last = stop
      for (let i = stop; i < out.length; i++) if (Math.abs(out[i] as number) > 1e-4) last = i
      const tail = tailAt(size, mix)
      table.push(`size ${size}, mix ${mix}, the predelay from 100 ms to 0 at the stop: rings ${((1000 * (last - stop)) / RATE).toFixed(1)} ms over −80 dB, declares ${(1000 * tail).toFixed(1)} ms`)
      expect((last - stop) / RATE, `size ${size}, mix ${mix}`).toBeLessThan(tail)
    }
  })
})
