import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES } from '../block'
import { nodeDefinitions } from '../registry'
import type { NodeDefinition, NodeSetup, ProcessContext } from '../types'
import { MIN_TEMPO } from '../../project'
import { SLOWEST_TEMPO } from './delay-timing'
import { MAX_TAIL_SECONDS, TAIL_LEVEL, feedbackTailSeconds } from './tail'

/*
 * The tails and gaps the filters and effects declare (ADR-0005 `tailSeconds` and `gapSeconds`), at the settings tried:
 * rendered natively, a node's output has fallen 80 dB below the input (the filter and the EQ: below the loudest they rang)
 * by the declared tail after the input stopped. A node that declares none is silent as soon as its input is. And rule 4:
 * after a frame that is not a finite number, every node with state puts out finite numbers again within two blocks.
 */

const RATE = 48000

const definitionOf = (type: string): NodeDefinition => nodeDefinitions.find((definition) => definition.type === type) ?? expect.unreachable(type)

const valuesOf = (definition: NodeDefinition, params: Readonly<Record<string, number>>): Float64Array =>
  Float64Array.from(definition.params, (spec) => params[spec.id] ?? spec.default)

/** One instance's setup at `params`: its structural values, and `channel`, the instance's channel in a lifted node. */
const setupAt = (definition: NodeDefinition, params: Readonly<Record<string, number>>, channel = 0): NodeSetup => ({
  sampleRate: RATE,
  structural: Float64Array.from(definition.params, (spec) => (spec.structural === true ? (params[spec.id] ?? spec.default) : 0)),
  channels: 1,
  layout: 'mono',
  channel,
  quality: 'normal',
  voiceSalt: 0,
  lane: 0,
})

/** The tail `type` declares at `params` (the others at their defaults), at 48 kHz, for the instance of `channel`. */
const tailAt = (type: string, params: Readonly<Record<string, number>> = {}, channel = 0): number => {
  const definition = definitionOf(type)
  return definition.tailSeconds?.(setupAt(definition, params, channel), valuesOf(definition, params)) ?? 0
}

const gapAt = (type: string, params: Readonly<Record<string, number>> = {}, channel = 0): number => {
  const definition = definitionOf(type)
  return definition.gapSeconds?.(setupAt(definition, params, channel), valuesOf(definition, params)) ?? 0
}

const mulberry32 = (seed: number) => {
  let state = seed >>> 0
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Excitation = (frame: number) => number

/** Full-scale noise, the same every time. */
const noise = (seed = 7): Excitation => {
  const random = mulberry32(seed)
  return () => random() * 2 - 1
}
/** A full-scale sine (to ring a resonance at its own frequency). */
const sine = (frequency: number): Excitation => (frame) => Math.sin((2 * Math.PI * frequency * frame) / RATE)

/** One node driven natively a block at a time: `input(frame)` into every audio input channel, `cv(frame)` into the value ones. */
const driver = (type: string, params: Readonly<Record<string, number>>, channel = 0) => {
  const definition = definitionOf(type)
  const node = definition.create(setupAt(definition, params, channel))
  const frame = { values: valuesOf(definition, params), buffers: definition.params.map(() => null), latched: new Uint16Array(definition.params.length) }
  const channelsOf = (port: NodeDefinition['inputs'][number]) => port.channels ?? 1
  const inputs = definition.inputs.map((port) => Array.from({ length: channelsOf(port) }, () => new Float32Array(MAX_BLOCK_FRAMES)))
  const outputs = definition.outputs.map((port) => Array.from({ length: channelsOf(port) }, () => new Float32Array(MAX_BLOCK_FRAMES)))
  const audioOut = definition.outputs.flatMap((port, p) => (port.carries === 'audio' ? (outputs[p] as Float32Array[]) : []))
  const ctx: ProcessContext = { frames: MAX_BLOCK_FRAMES, hop: 1, sampleRate: RATE, tempo: 120, samples: { get: () => undefined, loopOf: () => undefined } }
  let at = 0
  return {
    audioOut,
    node,
    /** Puts parameter `id` under `buffer` (a block of frames, as the executor hands an audio-rate parameter), or back to its value with null. */
    buffer(id: string, buffer: Float32Array | null): void {
      const p = definition.params.findIndex((spec) => spec.id === id)
      ;(frame.buffers as Array<Float32Array | null>)[p] = buffer
      if (buffer) frame.values[p] = buffer[0] as number
    },
    /** Sets parameter `id` to `value` from the next block on, as a set from outside reaches the node. */
    set(id: string, value: number): void {
      frame.values[definition.params.findIndex((spec) => spec.id === id)] = value
    },
    /** Renders the next block; returns the loudest output frame of it (NaN if one was not finite). */
    block(input: Excitation, cv: Excitation = () => 0): number {
      definition.inputs.forEach((port, p) => {
        for (const channel of inputs[p] as Float32Array[]) for (let i = 0; i < MAX_BLOCK_FRAMES; i++) channel[i] = port.carries === 'audio' ? input(at + i) : cv(at + i)
      })
      node.process(ctx, { inputs, outputs, read: new Uint8Array(outputs.length).fill(1) }, frame)
      at += MAX_BLOCK_FRAMES
      let loudest = 0
      for (const channel of audioOut) for (let i = 0; i < MAX_BLOCK_FRAMES; i++) {
        const value = channel[i] as number
        if (!Number.isFinite(value)) return Number.NaN
        loudest = Math.max(loudest, Math.abs(value))
      }
      return loudest
    },
  }
}

const silence: Excitation = () => 0

/**
 * Plays `excitation` for `playSeconds`, then silence, until the declared tail and a second more have passed, and returns how
 * long the output stayed above −80 dB of `reference` ('input': the input's peak, 1; 'loudest': the loudest the node played).
 */
const ringsFor = (type: string, params: Readonly<Record<string, number>>, excitation: Excitation, playSeconds: number, reference: 'input' | 'loudest', channel = 0): { ringsFor: number; peak: number } => {
  const run = driver(type, params, channel)
  const playBlocks = Math.ceil((playSeconds * RATE) / MAX_BLOCK_FRAMES)
  const totalBlocks = playBlocks + Math.ceil(((tailAt(type, params, channel) + 1) * RATE) / MAX_BLOCK_FRAMES)
  const levels: number[] = []
  for (let b = 0; b < totalBlocks; b++) levels.push(run.block(b < playBlocks ? excitation : silence))
  const peak = Math.max(...levels)
  const threshold = (reference === 'input' ? 1 : peak) * TAIL_LEVEL
  let last = playBlocks - 1
  for (let b = levels.length - 1; b >= playBlocks; b--) {
    if ((levels[b] as number) > threshold) {
      last = b
      break
    }
  }
  return { ringsFor: ((last + 1 - playBlocks) * MAX_BLOCK_FRAMES) / RATE, peak }
}

/**
 * Plays `excitation` (its peak 1) for `playSeconds`, then silence; the loudest output frame from the declared tail after the input
 * stopped on, frame by frame (no block's rounding), against the input's peak. Rendered for half a second past the tail. With `from`, it
 * starts at those settings and takes `params` `before` blocks before the input stops (the tail declared at `params`).
 */
const residueAt = (type: string, params: Readonly<Record<string, number>>, excitation: Excitation, playSeconds: number, from?: Readonly<Record<string, number>>, before = 0): number => {
  const run = driver(type, from ?? params)
  const playBlocks = Math.ceil((playSeconds * RATE) / MAX_BLOCK_FRAMES)
  const stop = playBlocks * MAX_BLOCK_FRAMES
  const end = stop + Math.ceil(tailAt(type, params) * RATE)
  const totalBlocks = Math.ceil((end + 0.5 * RATE) / MAX_BLOCK_FRAMES)
  let residue = 0
  for (let b = 0; b < totalBlocks; b++) {
    if (from !== undefined && b === playBlocks - before) for (const [id, value] of Object.entries(params)) run.set(id, value)
    run.block(b < playBlocks ? excitation : silence)
    for (let i = 0; i < MAX_BLOCK_FRAMES; i++) {
      if (b * MAX_BLOCK_FRAMES + i < end) continue
      for (const channel of run.audioOut) residue = Math.max(residue, Math.abs(channel[i] as number))
    }
  }
  return residue
}

/** A full-scale constant (a step, whose end rings a filter's slowest pole hardest). */
const constant: Excitation = () => 1

/** That the render rings for at most the declared tail (to the block), and is not silence (so the check measured something). */
const expectWithinTail = (type: string, params: Readonly<Record<string, number>>, excitation: Excitation, reference: 'input' | 'loudest', playSeconds = 0.25, channel = 0): number => {
  const tail = tailAt(type, params, channel)
  const { ringsFor: rang, peak } = ringsFor(type, params, excitation, playSeconds, reference, channel)
  expect(peak).toBeGreaterThan(0.01)
  expect(rang, `${type} ${JSON.stringify(params)} rings for ${rang} s, declares ${tail} s`).toBeLessThanOrEqual(tail + MAX_BLOCK_FRAMES / RATE)
  return rang
}

describe('the declared tails hold at the settings: the output is 80 dB down by then', () => {
  it('feedbackTailSeconds: the first return and as many rounds as it takes to fall 80 dB from what the loop builds up to, capped', () => {
    expect(feedbackTailSeconds(0.5, 0)).toBe(0.5)
    expect(feedbackTailSeconds(0.1, 0.5)).toBeCloseTo(0.1 * (1 + Math.log(1e-4 * 0.5) / Math.log(0.5)), 12)
    expect(feedbackTailSeconds(0.1, 0.5, 1)).toBeCloseTo(0.1 * (1 + Math.log(1e-4) / Math.log(0.5)), 12)
    expect(feedbackTailSeconds(1, -0.5)).toBe(feedbackTailSeconds(1, 0.5))
    expect(feedbackTailSeconds(8, 0.95)).toBe(MAX_TAIL_SECONDS)
    expect(feedbackTailSeconds(1, 1)).toBe(MAX_TAIL_SECONDS)
  })

  it('delay: echoes at its time, falling by its feedback; a gap of its time (synced: at the slowest tempo, 40 BPM)', () => {
    expect(SLOWEST_TEMPO).toBe(MIN_TEMPO)
    expect(gapAt('delay', { time: 0.3 })).toBeCloseTo(0.3, 12)
    expect(gapAt('delay', { time: 0.1 })).toBeCloseTo(0.1, 12)
    // A quarter note synced: 1.5 s at 40 BPM; 4 bars dotted: the line's 8 s.
    expect(gapAt('delay', { sync: 1, division: 10 })).toBeCloseTo(1.5, 12)
    expect(gapAt('delay', { sync: 1, division: 23 })).toBe(8)
    expect(tailAt('delay')).toBeLessThan(5)
    expectWithinTail('delay', {}, noise(), 'input')
    expect(expectWithinTail('delay', { time: 0.1, feedback: 0.95, mix: 1 }, noise(), 'input')).toBeGreaterThan(10)
    // At 120 BPM the quarter is 0.5 s: the tail declared for 40 BPM covers it.
    expectWithinTail('delay', { sync: 1, division: 10, feedback: 0.8, mix: 1 }, noise(), 'input')
  })

  it('delay with Spread: each channel declares its own time, time · (1 + k · spread · 0.1), capped at the line, and rings within it', () => {
    expect(gapAt('delay', { time: 0.3, spread: 1 }, 0)).toBeCloseTo(0.3, 12)
    expect(gapAt('delay', { time: 0.3, spread: 1 }, 1)).toBeCloseTo(0.33, 12)
    expect(gapAt('delay', { time: 0.3, spread: 0.5 }, 3)).toBeCloseTo(0.345, 12)
    expect(gapAt('delay', { time: 0.3, spread: 0 }, 3)).toBe(gapAt('delay', { time: 0.3 }))
    expect(gapAt('delay', { sync: 1, division: 23, spread: 1 }, 1)).toBe(8)
    expect(tailAt('delay', { time: 0.3, spread: 1 }, 1)).toBeGreaterThan(tailAt('delay', { time: 0.3, spread: 1 }, 0))
    expect(expectWithinTail('delay', { time: 0.1, feedback: 0.95, mix: 1, spread: 1 }, noise(), 'input', 0.25, 1)).toBeGreaterThan(10)
  })

  it('pingPong: as the delay, its echoes crossing from line to line', () => {
    expect(gapAt('pingPong', { time: 0.4 })).toBeCloseTo(0.4, 12)
    expectWithinTail('pingPong', {}, noise(), 'input')
    expect(expectWithinTail('pingPong', { time: 0.2, feedback: 0.92, mix: 1 }, noise(), 'input')).toBeGreaterThan(10)
  })

  it('comb: its loop at its feedback, the build-up of a resonance included; no gap (a resonator rings without leaving silence)', () => {
    // Pitch 0 (8.2 Hz) rings at the lowest the comb can, 20 Hz; 57 is 220 Hz. The period is Pitch plus Transpose's in the values
    // given: `nodeTailSeconds` passes the stored ones, so a comb bound to the note declares the stored pitch's tail until a runtime
    // caller passes the values it holds (I4).
    expect(gapAt('comb', { pitch: 0 })).toBe(0)
    expect(definitionOf('comb').gapSeconds).toBeUndefined()
    expect(tailAt('comb', { pitch: 0, feedback: 0.995 })).toBe(MAX_TAIL_SECONDS)
    expect(tailAt('comb', { pitch: 45, feedback: 0.9 })).toBeGreaterThan(tailAt('comb', { pitch: 81, feedback: 0.9 }))
    expect(tailAt('comb', { pitch: 57, transpose: -12, feedback: 0.9 })).toBe(tailAt('comb', { pitch: 45, feedback: 0.9 }))
    expectWithinTail('comb', {}, noise(), 'input', 0.05)
    expect(expectWithinTail('comb', { pitch: 57, feedback: -0.995, damping: 0 }, noise(), 'input', 0.05)).toBeGreaterThan(5)
    expectWithinTail('comb', { pitch: 57, feedback: 0.98, damping: 0 }, sine(220), 'input', 1)
    expectWithinTail('comb', { pitch: 0, feedback: 0.9, damping: 0.99 }, noise(), 'input', 0.05)
  })

  it('reverb: from its Size and predelay, 80 dB below the input although the tank builds up above it; no gap', () => {
    expect(gapAt('reverb', { size: 1 })).toBe(0)
    expect(tailAt('reverb', { size: 0 })).toBeLessThan(tailAt('reverb'))
    expect(tailAt('reverb')).toBeLessThan(tailAt('reverb', { size: 1 }))
    expectWithinTail('reverb', {}, noise(), 'input')
    expectWithinTail('reverb', { size: 0, mix: 1 }, noise(), 'input')
    expect(expectWithinTail('reverb', { size: 1, damping: 0, predelay: 100, mix: 1 }, noise(), 'input', 1)).toBeGreaterThan(10)
  })

  it('reverb with Spread: each channel declares its own tank, whose longer lines ring longer, and rings within it', () => {
    // Channel 0 is the plain tank whatever the Spread; a later channel's lines are longer by round(k · spread · 23) samples.
    expect(tailAt('reverb', { spread: 1 }, 0)).toBe(tailAt('reverb'))
    expect(tailAt('reverb', { spread: 0 }, 1)).toBe(tailAt('reverb'))
    expect(tailAt('reverb', { spread: 1 }, 1)).toBeGreaterThan(tailAt('reverb', { spread: 0.5 }, 1))
    expect(tailAt('reverb', { spread: 1 }, 3)).toBeGreaterThan(tailAt('reverb', { spread: 1 }, 1))
    for (const channel of [1, 3, 15]) {
      expect(gapAt('reverb', { size: 1, spread: 1 }, channel)).toBe(0)
      expectWithinTail('reverb', { spread: 1 }, noise(), 'input', 0.25, channel)
      expectWithinTail('reverb', { size: 0, mix: 1, spread: 1 }, noise(), 'input', 0.25, channel)
    }
    expect(expectWithinTail('reverb', { size: 1, damping: 0, predelay: 100, mix: 1, spread: 1 }, noise(), 'input', 1, 1)).toBeGreaterThan(10)
  })

  it('filter: its slowest pole at the lowest cutoff its settings reach (key tracking at the lowest note); no gap', () => {
    expect(gapAt('filter', { res: 0.975 })).toBe(0)
    // A lowpass at 2 kHz, Q 0.707: a few milliseconds.
    expect(tailAt('filter')).toBeLessThan(0.01)
    expect(tailAt('filter', { cutoff: 500 })).toBeGreaterThan(tailAt('filter'))
    // Key tracking at 1 at the lowest note (MIDI 0, 5 octaves below C4): the tail of the filter at a 32nd of its cutoff.
    expect(tailAt('filter', { keyTrack: 1 })).toBeCloseTo(tailAt('filter', { cutoff: 2000 / 32 }), 12)
    expect(tailAt('filter', { keyTrack: 1 })).toBeGreaterThan(tailAt('filter'))
    expectWithinTail('filter', {}, noise(), 'loudest')
    expectWithinTail('filter', { mode: 0, cutoff: 20, res: 0.975, slope: 1 }, sine(20), 'loudest', 2)
    expect(expectWithinTail('filter', { mode: 4, cutoff: 20, res: 0.975, gain: 24, slope: 1 }, sine(20), 'loudest', 4)).toBeGreaterThan(8)
    // Q 500, its ring as long as its poles say (`designRing` with Q from `res`), and the drive keeps no state of its own.
    expectWithinTail('filter', { mode: 0, cutoff: 200, res: 0.999 }, sine(200), 'loudest', 2)
    expectWithinTail('filter', { cutoff: 500, drive: 1 }, noise(), 'loudest')
  })

  it('filter: at `res` 1 it rings on by itself (I5 decision 15), so it declares the cap at every setting, and neither sleeps nor goes forward dormant', () => {
    for (const params of [{ res: 1 }, { res: 1, cutoff: 20000, slope: 1 }, { res: 1, mode: 2 }, { res: 1, keyTrack: 1 }] as ReadonlyArray<Readonly<Record<string, number>>>) expect(tailAt('filter', params), JSON.stringify(params)).toBe(MAX_TAIL_SECONDS)
    expect(tailAt('filter', { res: 0.999 })).toBeLessThan(MAX_TAIL_SECONDS)
  })

  it('filter: the notch, the peak, the all-pass and the shelves stop at Q 50 (`res` 0.99; the owner, 2026-12-05), so at `res` 1 their tail is that ring and ends; the bandpass over 0.95 counts the lowpass\'s', () => {
    for (const mode of [3, 4, 5, 6, 7]) {
      for (const params of [{ mode, res: 1 }, { mode, res: 1, cutoff: 20, gain: -24, slope: 1 }, { mode, res: 0.995, keyTrack: 1 }] as ReadonlyArray<Readonly<Record<string, number>>>) {
        expect(tailAt('filter', params), JSON.stringify(params)).toBe(tailAt('filter', { ...params, res: 0.99 }))
      }
      // A ring that ends (a shelf at 20 Hz, Q 50, counted from +24 dB, may still reach the cap by its own arithmetic).
      expect(tailAt('filter', { mode, res: 1 })).toBeLessThan(MAX_TAIL_SECONDS)
    }
    expectWithinTail('filter', { mode: 3, cutoff: 200, res: 1 }, sine(200), 'input', 2)
    expectWithinTail('filter', { mode: 4, cutoff: 200, res: 1, gain: 12 }, sine(200), 'loudest', 2)
    expectWithinTail('filter', { mode: 5, cutoff: 200, res: 1, gain: 24, slope: 1 }, sine(200), 'loudest', 2)
    expectWithinTail('filter', { mode: 7, cutoff: 200, res: 1 }, sine(200), 'input', 2)
    expect(tailAt('filter', { mode: 2, cutoff: 200, res: 0.97 })).toBe(tailAt('filter', { mode: 0, cutoff: 200, res: 0.97 }))
    expectWithinTail('filter', { mode: 2, cutoff: 200, res: 0.99 }, sine(200), 'loudest', 2)
  })

  it('filter: a bell whose poles are real (Q under 1/(2A)) counts its gain at its frequency; an all-pass counts twice its input; a bell or a shelf turned down, to 0 included, rings out what its gain\'s top could have stored', () => {
    // At +24 dB a bell's poles are real below Q 0.126: its top at 20 Hz never shows at DC, at Nyquist or at a pole's angle (it was −40.7 dB
    // with the bell's top left out). Since I5 the lowest Q is 0.5 (`res` 0), where a boost's poles are complex and a cut's are real
    // (Q·A under 0.5): both, a step into each fallen 80 dB below the input by the declared tail, frame by frame.
    expect(residueAt('filter', { mode: 4, cutoff: 20, res: 0, gain: 24, slope: 1 }, constant, 2)).toBeLessThanOrEqual(TAIL_LEVEL)
    expect(residueAt('filter', { mode: 4, cutoff: 20, res: 0, gain: -24, slope: 1 }, constant, 2)).toBeLessThanOrEqual(TAIL_LEVEL)
    // An all-pass is 1 − 2·(a band-pass of peak 1): it rings from twice its input.
    expect(residueAt('filter', { mode: 7, cutoff: 20, res: 0.2928, slope: 1 }, constant, 2)).toBeLessThanOrEqual(TAIL_LEVEL)
    expect(residueAt('filter', { mode: 7, cutoff: 20, res: 0.975 }, sine(20), 2)).toBeLessThanOrEqual(TAIL_LEVEL)
    // At a gain of 0 a bell or a shelf hands on what arrives, but its state can still hold what a louder gain stored a moment before,
    // ringing at the poles it has now: it counts from the gain's top, +24 dB (it declared 0 s before the owner's call of 2026-11-29). A
    // gain turned from +24 dB to 0, to +0.5 dB or to −24 dB a few blocks before the input stops has fallen 80 dB below the input by the
    // tail it declares then (cut at −1.2 dBFS from a −20 dBFS input, and −62.3 dBFS, before).
    for (const mode of [4, 5, 6]) {
      expect(tailAt('filter', { mode, cutoff: 20, res: 0.975, gain: 0 }), `mode ${mode}`).toBeGreaterThan(0)
      expect(tailAt('filter', { mode, cutoff: 1000, res: 0, gain: 0, slope: 1 }), `mode ${mode}`).toBeGreaterThan(0)
    }
    for (const gain of [0, 0.5, -24]) {
      for (const before of [3, 5, 8]) {
        expect(residueAt('filter', { mode: 4, cutoff: 200, res: 0.975, gain }, sine(200), 2, { mode: 4, cutoff: 200, res: 0.975, gain: 24 }, before), `gain ${gain}, ${before} blocks`).toBeLessThanOrEqual(TAIL_LEVEL)
      }
      expect(residueAt('filter', { mode: 5, cutoff: 20, res: 0.2928, gain }, constant, 2, { mode: 5, cutoff: 20, res: 0.2928, gain: 24 }, 4)).toBeLessThanOrEqual(TAIL_LEVEL)
    }
  })

  it('eq: its three bands added up, under a second; no gap', () => {
    expect(gapAt('eq')).toBe(0)
    expect(tailAt('eq', { midFreq: 200, midQ: 10, midGain: 18 })).toBeLessThan(1)
    expectWithinTail('eq', { midFreq: 200, midQ: 10, midGain: 18 }, sine(200), 'loudest')
    expectWithinTail('eq', { lowFreq: 20, lowGain: 18, midFreq: 200, midQ: 10, midGain: -18, highFreq: 20000, highGain: -18 }, noise(), 'loudest')
  })

  it('eq: a band turned down, to 0 included, rings out what its gain\'s top could have stored; the mid band\'s bell counts its top where its poles are real', () => {
    // Flat, each band still declares the ring its state could hold from +18 dB (0 s before the owner's call of 2026-11-29).
    expect(tailAt('eq', { lowGain: 0, midGain: 0, highGain: 0 })).toBeGreaterThan(0)
    expect(tailAt('eq', { lowGain: 0, midGain: 0, highGain: 0 })).toBeLessThan(0.1)
    // The mid band at 200 Hz, Q 10, from +18 dB to 0 a few blocks before the input stops (cut at −10.1 dBFS from −20 dBFS before).
    for (const before of [3, 6, 10]) {
      expect(residueAt('eq', { lowGain: 0, midFreq: 200, midQ: 10, midGain: 0, highGain: 0 }, sine(200), 1, { lowGain: 0, midFreq: 200, midQ: 10, midGain: 18, highGain: 0 }, before), `${before} blocks`).toBeLessThanOrEqual(TAIL_LEVEL)
    }
    // The mid band alone, at Q 0.1 and +18 dB (real poles): it declared 28.4 ms against a 29.2 ms ring with its top left out.
    const mid = { lowGain: 0, midFreq: 200, midQ: 0.1, midGain: 18, highGain: 0 }
    expect(residueAt('eq', mid, constant, 1)).toBeLessThanOrEqual(TAIL_LEVEL)
  })

  it('compressor, gain, pan, width and downmix declare no tail and no gap, and are silent as soon as their input is', () => {
    for (const type of ['compressor', 'gain', 'pan', 'width', 'downmix']) {
      expect(definitionOf(type).tailSeconds, type).toBeUndefined()
      expect(definitionOf(type).gapSeconds, type).toBeUndefined()
      const params: Record<string, number> = type === 'compressor' ? { threshold: -60, ratio: 20, release: 500, makeup: 24 } : {}
      expect(ringsFor(type, params, noise(), 0.25, 'input').ringsFor, type).toBe(0)
    }
  })
})

describe('rule 4: after a frame that is not a finite number, finite output again within two blocks', () => {
  const STATEFUL: ReadonlyArray<readonly [string, Record<string, number>]> = [
    ['filter', { res: 0.975, slope: 1 }],
    ['filter', { res: 1, slope: 1 }],
    ['filter', { cutoff: 900, drive: 1 }],
    ['comb', { pitch: 135, feedback: 0.995 }],
    ['comb', { pitch: 0, feedback: -0.995 }],
    ['delay', { time: 0.001, feedback: 0.95, mix: 1 }],
    ['delay', { time: 2, feedback: 0.95, mix: 0.5 }],
    ['pingPong', { time: 0.001, feedback: 0.95, mix: 1 }],
    ['pingPong', { time: 1, feedback: 0.9 }],
    ['reverb', { size: 1, predelay: 0, mix: 1 }],
    ['reverb', { size: 0.5, predelay: 100, mix: 0.5 }],
    ['reverb', { size: 1, predelay: 0, mix: 1, spread: 1 }],
    ['eq', { midGain: 18, midQ: 10 }],
    ['compressor', {}],
    ['gain', {}],
    ['pan', {}],
    ['width', {}],
    ['downmix', {}],
  ]

  it.each(STATEFUL)('%s %o', (type, params) => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const run = driver(type, params)
      const signal = noise(3)
      for (let b = 0; b < 20; b++) expect(run.block(signal)).not.toBeNaN()
      // One frame not finite in the middle of a block, then finite noise again: allowed to be off for this block and the next.
      run.block((frame) => (frame % MAX_BLOCK_FRAMES === 60 ? bad : signal(frame)))
      run.block(signal)
      // Long enough for every line to come round (the delay's 2 s, a ping-pong's 1 s twice).
      for (let b = 0; b < Math.ceil((3 * RATE) / MAX_BLOCK_FRAMES); b++) expect(run.block(signal), `${type} ${bad} block ${b}`).not.toBeNaN()
    }
  })

  it('a filter under a wild cutoff (a buffer of noise over the knob’s top 6 octaves, Q 20, 24 dB) stays finite and in range: the state of the structure is the signal’s own level (the direct-form biquad before I5 overflowed here)', () => {
    // The sweep a route on `cutoff` hands the node, every frame somewhere between 312 Hz and 20 kHz.
    const run = driver('filter', { cutoff: 20000, res: 0.975, slope: 1 })
    const wild = noise(11)
    const sweep = new Float32Array(MAX_BLOCK_FRAMES)
    let loudest = 0
    for (let b = 0; b < 2000; b++) {
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) sweep[i] = 20000 * 2 ** (6 * (wild(0) - 1) / 2)
      run.buffer('cutoff', sweep)
      const level = run.block(noise(5))
      expect(level, `block ${b}`).not.toBeNaN()
      loudest = Math.max(loudest, level)
    }
    // Q 20 twice is +52 dB at the peak held still; moved every frame it never builds that far.
    expect(loudest).toBeLessThan(400)
    run.buffer('cutoff', null)
    for (let b = 0; b < 200; b++) expect(run.block(noise(5))).not.toBeNaN()
  })
})
