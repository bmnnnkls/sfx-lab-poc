import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import type { Layout } from '../layout'
import { requireNodeDefinition } from '../registry'
import type { DspNode, Quality } from '../types'

/*
 * ADR-0005 rule 4's flush, across the nodes with feedback state (I5 step 10, BACKLOG X4; the math node `smooth` in step 12): each
 * node fed one impulse and then silence holds, after ten seconds, no value under 1e-20 but 0. Without the flush the decaying ones
 * keep values far under it (the EQ's peak at Q 10 and 200 Hz is near 1e-270 by then, a filter at Q 10 and 100 Hz near 1e-136, a
 * `smooth` of 50 ms near 1e-87) or stick in a float's smallest values (a delay line at feedback 0.95, where 0.95 times the smallest
 * float rounds back to it; a `smooth` of 1 ms in the doubles'), and the test fails: with its node's flush taken out every impulse
 * case fails but the EQ's defaults (all gains 0, an exact passthrough whose state stays 0) and `slew` (which lands on 0 exactly).
 * The cases of `smooth` on an input held under 1e-20 pass with it or without it: they hold what the flush does to such an input
 * (the output stays finite and between 0 and the input), not that it is there.
 */

const SAMPLE_RATE = 48000
const SECONDS = 10

/**
 * The test's one reader of private fields: the arrays that hold each node's feedback state, by the names they have in the node
 * (`filter.node.ts`'s `state`, every slot of it; `comb.node.ts`'s `line` and its lowpass, `state[0]`; `eq.node.ts`'s `state`; the
 * delay's `line`; the ping-pong's `left` and `right`). `smooth` keeps its state in its rule's closure, out of reach: its stand-in
 * is the math node's `lanes.out`, the doubles the rule wrote before they are rounded to the output's floats, which hold the state
 * frame by frame (`y`, written to `out[i]` each frame). A run that starts from a flushed state writes 0s; one that starts from a
 * state the flush missed writes that state's decay. (The output's floats would not tell: 1e-87 rounds to 0 in a float.)
 */
const feedbackStateOf = (type: string, dsp: DspNode): ReadonlyArray<ArrayLike<number>> => {
  const inside = dsp as unknown as Record<string, Float32Array | Float64Array>
  switch (type) {
    case 'filter':
    case 'eq':
      return [inside.state as Float64Array]
    case 'comb':
      return [inside.line as Float32Array, (inside.state as Float64Array).subarray(0, 1)]
    case 'delay':
      return [inside.line as Float32Array]
    case 'pingPong':
      return [inside.left as Float32Array, inside.right as Float32Array]
    case 'smooth':
      return [(dsp as unknown as { lanes: { out: Float64Array } }).lanes.out]
    default:
      throw new Error(`no feedback state known for ${type}`)
  }
}

/** How a run is cut up: the rate, the block's frames, and the parameters that arrive as a buffer (each the parameter's value in every frame). */
interface Shape {
  readonly rate: number
  readonly block: number
  readonly buffered: readonly string[]
}
const UNBUFFERED: Shape = { rate: SAMPLE_RATE, block: MAX_BLOCK_FRAMES, buffered: [] }

/** One impulse at frame 0, then `SECONDS` of silence, block by block as the executor runs a node; returns the node and its last block. */
const impulseThenSilence = (type: string, params: Readonly<Record<string, number>>, quality: Quality = 'normal', shape: Shape = UNBUFFERED) => {
  const { rate, block } = shape
  const definition = requireNodeDefinition(type)
  const stereo = definition.channels === 'layout'
  const channels = stereo ? 2 : 1
  const layout: Layout = stereo ? 'stereo' : 'mono'
  const dsp = definition.create({ sampleRate: rate, structural: new Float64Array(definition.params.length), channels, layout, channel: 0, quality, voiceSalt: 0, lane: 0 })
  const values = Float64Array.from(definition.params, (spec) => params[spec.id] ?? spec.default)
  const buffers = definition.params.map((spec, p) => (shape.buffered.includes(spec.id) ? new Float32Array(block).fill(values[p] as number) : null))
  const frame = { values, buffers, latched: new Uint16Array(definition.params.length) }
  const inputs = Array.from({ length: channels }, () => new Float32Array(block))
  const outputs = Array.from({ length: channels }, () => new Float32Array(block))
  const io = { inputs: [inputs], outputs: [outputs], read: new Uint8Array([1]) }
  const context = { frames: block, sampleRate: rate, hop: 1, tempo: 120, samples: new SampleBank() }
  for (const input of inputs) input[0] = 1
  // The first output's mean square in each second, for the tests that hold a ring to a level.
  const energy = new Float64Array(SECONDS)
  let ringPeak = 0
  const run = (b: number) => {
    dsp.process(context, io, frame)
    const out = outputs[0] as Float32Array
    const second = Math.min(SECONDS - 1, Math.floor((b * block) / rate))
    for (let i = 0; i < block; i++) {
      energy[second] = (energy[second] as number) + (out[i] as number) ** 2 / rate
      if (second > 0) ringPeak = Math.max(ringPeak, Math.abs(out[i] as number))
    }
  }
  run(0)
  for (const input of inputs) input[0] = 0
  for (let b = 1; b < Math.ceil((SECONDS * rate) / block); b++) run(b)
  return { state: feedbackStateOf(type, dsp), last: outputs, rms: Array.from(energy, Math.sqrt), ringPeak }
}

/** A value the flush should have taken to 0: not 0 and under 1e-20 in magnitude (a NaN is neither, and fails `finite` instead). */
const tiny = (value: number) => value !== 0 && Math.abs(value) < 1e-20

const expectFlushed = (state: ReadonlyArray<ArrayLike<number>>) => {
  for (const values of state) {
    const all = Array.from(values)
    expect(all.filter(tiny)).toEqual([])
    expect(all.every(Number.isFinite)).toBe(true)
  }
}

describe('rule 4: one impulse, then ten seconds of silence, leaves no value under 1e-20 but 0 in a feedback state', () => {
  // The filter at its ringiest linear settings (Q 10 at `res` 0.95, Q 50 for the notch, the peak and the all-pass at 0.99), at 12 and
  // 24 dB, low cutoffs (the slowest decay), and under `high` (its halfband's own state has its flush and its own test, `halfband.test.ts`).
  const FILTERS: ReadonlyArray<Readonly<Record<string, number>>> = [
    {},
    { mode: 0, cutoff: 100, res: 0.95 },
    { mode: 0, cutoff: 100, res: 0.95, slope: 1 },
    { mode: 2, cutoff: 60, res: 0.95 },
    { mode: 4, cutoff: 100, res: 0.99, gain: -12 },
    { mode: 7, cutoff: 100, res: 0.99 },
    { mode: 0, cutoff: 100, res: 0.9, drive: 0.5 },
  ]
  it.each(FILTERS)('the filter: %o', (params) => {
    expectFlushed(impulseThenSilence('filter', params).state)
    expectFlushed(impulseThenSilence('filter', params, 'high').state)
  })

  // At `res` 1 the lowpass is lossless: an impulse leaves a ring at the cutoff that never decays (I5 decision 15), so its state is
  // not flushed but a finite ring (from silence it is 0 and stays 0: `filter.quality.test.ts`), its two integrators' energy at the level the bound holds it to (about −6 dBFS from an impulse of
  // 1). Its followers fall: the level now (e per 0.1 s) is under 1e-20 within five seconds and flushed to 0; the remembered level
  // (e per second) is about 4.5e-5 at ten.
  it('the filter at `res` 1: a finite ring, never under 1e-20, and still ringing at ten seconds', () => {
    for (const slope of [0, 1]) {
      const { state, last, rms, ringPeak } = impulseThenSilence('filter', { mode: 0, cutoff: 440, res: 1, slope })
      expectFlushed(state)
      // The ringing section's integrators: the first's (slots 0 and 1) at 12 dB, the second's (2 and 3) at 24 dB, where the first
      // stays linear at Q 10 and decays (to 0, by the flush).
      const values = state[0] as Float64Array
      const at = slope === 1 ? 2 : 0
      const energy = (values[at] as number) ** 2 + (values[at + 1] as number) ** 2
      expect(energy, `slope ${slope}`).toBeGreaterThan(1e-3)
      const peak = Math.max(...Array.from(last[0] as Float32Array, Math.abs))
      expect(peak, `slope ${slope}`).toBeGreaterThan(0.1)
      // A ring that grows and stays finite must fail too: its level (RMS) in the last second is no more than 0.5 dB over the first
      // second's, which holds the impulse (measured: 3.1 dB under at slope 0, 2.8 under at slope 1, flat from the second on).
      // The ring itself, after the impulse's transient (the first second): at most 0 dBFS (decision 15: about -6 dBFS).
      expect(ringPeak, `slope ${slope}`).toBeLessThanOrEqual(1)
      const growth = 20 * Math.log10((rms[SECONDS - 1] as number) / (rms[0] as number))
      expect(growth, `slope ${slope}`).toBeLessThan(0.5)
    }
  })

  // The comb holds this from its own step (`comb.quality.test.ts`); here beside the others. At feedback 0.94 on 45 the ring is about
  // 1e-30 after ten seconds.
  const COMBS: ReadonlyArray<Readonly<Record<string, number>>> = [
    {},
    { pitch: 45, feedback: 0.94, damping: 0 },
    { pitch: 45, feedback: -0.94, damping: 0.5, position: 0.3 },
  ]
  it.each(COMBS)('the comb: %o', (params) => {
    expectFlushed(impulseThenSilence('comb', params).state)
  })

  // Every band boosted at its narrowest and lowest: the mid band's peak at Q 10 and 200 Hz rings longest (near 1e-270 at ten
  // seconds without the flush; the shelves at 20 Hz fall through the doubles' smallest values to 0 before then).
  const EQS: ReadonlyArray<Readonly<Record<string, number>>> = [
    {},
    { lowFreq: 20, lowGain: 18, midFreq: 200, midGain: 18, midQ: 10, highFreq: 1000, highGain: 18 },
    { midFreq: 200, midGain: -18, midQ: 10 },
    { lowFreq: 500, lowGain: -18, midFreq: 8000, midGain: 18, midQ: 10, highFreq: 20000, highGain: -18 },
  ]
  it.each(EQS)('the EQ: %o', (params) => {
    expectFlushed(impulseThenSilence('eq', params).state)
  })

  // A line at feedback 0.95 and 10 ms falls to about 5e-23 in ten seconds (a float, so kept without the flush); at 1 ms it would stick
  // at the float's smallest values; at a fractional time the read's interpolation spreads the impulse over two samples a round.
  const DELAYS: ReadonlyArray<Readonly<Record<string, number>>> = [
    { time: 0.01, feedback: 0.95 },
    { time: 0.001, feedback: 0.95 },
    { time: 0.0123457, feedback: 0.95 },
  ]
  it.each(DELAYS)('the delay and the ping-pong: %o', (params) => {
    expectFlushed(impulseThenSilence('delay', params).state)
    expectFlushed(impulseThenSilence('pingPong', params).state)
  })

  // The loops under a parameter buffer are their own code (`processFrames`, the ping-pong's `varying` branch), with their own flush:
  // the feedback or the time as a buffer, at blocks of 1, 7, 100 and 128 frames (a block shorter than the line, and one that cuts
  // the line's wrap at another place each time), at the times where the line sticks at a float's smallest values (1 ms) or spreads
  // an impulse over two samples (12.35 ms), and at both rates.
  const BUFFERED_TIMES = [0.0001, 0.001, 0.0123457]
  const BUFFERED_CASES = (['delay', 'pingPong'] as const).flatMap((type) =>
    [44100, 48000].flatMap((rate) =>
      [1, 7, 100, 128].flatMap((block) =>
        BUFFERED_TIMES.flatMap((time) => (['feedback', 'time'] as const).map((buffered) => ({ type, rate, block, time, buffered }))),
      ),
    ),
  )
  it.each(BUFFERED_CASES)('$type under a buffer on $buffered: $rate Hz, blocks of $block, time $time', ({ type, rate, block, time, buffered }) => {
    expectFlushed(impulseThenSilence(type, { time, feedback: 0.95 }, 'normal', { rate, block, buffered: [buffered] }).state)
  })

  // The math node `smooth` (step 12): a one-pole in `run`'s local `y`, flushed at the end of each run of frames. Its default time
  // (50 ms, near 1e-87 at ten seconds without the flush), 1 ms (in the doubles' smallest values within a second, where it sticks:
  // `y · coefficient` rounds to 0), and 200 ms (about 2e-22 at ten seconds, just under the line). `slew` passes without the flush:
  // it moves by its rate and lands on 0 exactly, a second after the impulse at a rate of 1.
  const SMOOTHS: ReadonlyArray<Readonly<Record<string, number>>> = [{}, { time: 0.001 }, { time: 0.2 }, { mode: 1, rate: 1 }]
  it.each(SMOOTHS)('smooth: %o', (params) => {
    expectFlushed(impulseThenSilence('smooth', params).state)
  })

  // Its runs of frames as the math node cuts them: the block (no buffer), stretches of 16 frames (`time` under a buffer, a costly
  // setting), a frame at a time (`mode` under a buffer, a setting read per frame), at blocks of 1, 7, 100 and 128 and at both rates.
  const SMOOTH_CASES = [44100, 48000].flatMap((rate) =>
    [1, 7, 100, 128].flatMap((block) => [0.001, 0.05].flatMap((time) => ([[], ['time'], ['mode']] as const).map((buffered) => ({ rate, block, time, buffered })))),
  )
  it.each(SMOOTH_CASES)('smooth under a buffer on $buffered: $rate Hz, blocks of $block, time $time', ({ rate, block, time, buffered }) => {
    expectFlushed(impulseThenSilence('smooth', { time }, 'normal', { rate, block, buffered }).state)
  })

  // An input that is itself under 1e-20, held for a second: the flush must not take the output anywhere else. `smooth` follows it
  // from 0 after each run of frames (the flush) and from the input itself at the first frame (taken as it is), so every output lies
  // between 0 and the input, off it by less than the input's own size; under `MIN_TIME` (0, and 5 µs) the input passes as it is,
  // and so does `slew`, whose step is far over it. A float's subnormal (1e-40) as well.
  const TINY_INPUTS = [1e-25, -3e-21, 1e-40].flatMap((input) =>
    [{}, { time: 0 }, { time: 0.000005 }, { mode: 1, rate: 1 }].flatMap((params) => [7, 128].map((block) => ({ input, params, block }))),
  )
  it.each(TINY_INPUTS)('smooth on an input of $input held, $params, blocks of $block: finite, between 0 and the input', ({ input, params, block }) => {
    const definition = requireNodeDefinition('smooth')
    const dsp = definition.create({ sampleRate: SAMPLE_RATE, structural: new Float64Array(definition.params.length), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 })
    const values = Float64Array.from(definition.params, (spec) => (params as Readonly<Record<string, number>>)[spec.id] ?? spec.default)
    const frame = { values, buffers: definition.params.map(() => null), latched: new Uint16Array(definition.params.length) }
    const inputs = [new Float32Array(block).fill(input)]
    const outputs = [new Float32Array(block)]
    const io = { inputs: [inputs], outputs: [outputs], read: new Uint8Array([1]) }
    const context = { frames: block, sampleRate: SAMPLE_RATE, hop: 1, tempo: 120, samples: new SampleBank() }
    const held = inputs[0]![0]!
    const passes = 'mode' in params || (params as { time?: number }).time !== undefined
    const out: number[] = []
    for (let b = 0; b < Math.ceil(SAMPLE_RATE / block); b++) {
      dsp.process(context, io, frame)
      out.push(...outputs[0]!)
    }
    expect(out.every(Number.isFinite)).toBe(true)
    expect(out.filter((value) => (held > 0 ? value < 0 || value > held : value > 0 || value < held))).toEqual([])
    expect(out[0]).toBe(held)
    if (passes) expect(out.filter((value) => value !== held)).toEqual([])
  })
})
