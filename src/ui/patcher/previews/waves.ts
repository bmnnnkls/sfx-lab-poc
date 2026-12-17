import { type Point, MARGIN, MID, PREVIEW_WIDTH, clamp, round } from './types'

/** One cycle of a wave at a phase of 0..1, from -1 to 1: the shapes of the oscillator and the LFO. */
export const WAVES = {
  sine: (phase: number) => Math.sin(2 * Math.PI * phase),
  saw: (phase: number) => 2 * phase - 1,
  square: (phase: number) => (phase < 0.5 ? 1 : -1),
  triangle: (phase: number) => 1 - 4 * Math.abs(phase - 0.5),
} as const

/** A repeatable stand-in for random: the same picture every time, steps that look unrelated. */
const noise = (index: number): number => {
  const x = Math.sin(index * 127.1 + 311.7) * 43758.5453
  return (x - Math.floor(x)) * 2 - 1
}

/** The smoothstep the LFO's *smooth* shape moves on between two draws (3p² − 2p³: no slope at either end). */
const smoothstep = (phase: number): number => phase * phase * (3 - 2 * phase)

export type WaveShape = 'sine' | 'saw' | 'square' | 'triangle' | 'random' | 'smooth'

export interface WaveOptions {
  /** Where the high part of a square ends, 0..1 of the cycle (the pulse's width); 0.5 by default. */
  readonly width?: number
  /** Where in the cycle the wave starts, 0..1: the drawing begins that far in. */
  readonly phase?: number
  /** The triangle starts at the top, as the LFO's does (`4|p − 0.5| − 1`); the oscillator's starts at the bottom. */
  readonly triangleFromTop?: boolean
}

/**
 * A wave drawn over `cycles` cycles across the picture, `amplitude` (0..1) of the available height. `random` holds a new
 * value per cycle; `smooth` moves to it over the cycle on a smoothstep, from the one before. Sharp edges (saw, square) are drawn
 * as the jump they are. `options.phase` starts the wave that far into its cycle, `options.width` is the pulse's.
 */
export const wavePoints = (shape: WaveShape, cycles: number, amplitude: number, options: WaveOptions = {}): Point[] => {
  const height = (MID - MARGIN) * clamp(amplitude, 0, 1)
  const width = clamp(options.width ?? 0.5, 0.01, 0.99)
  // A phase of 1 is a phase of 0: wrapped, so no sample rounds differently on a cycle's edge.
  const raw = clamp(options.phase ?? 0, 0, 1)
  const start = raw - Math.floor(raw)
  const points: Point[] = []
  const steps = shape === 'sine' || shape === 'triangle' || shape === 'smooth' ? 96 : 240
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * cycles + start
    // The cycle and the phase come from one floor, so a point a rounding error under a whole number is not the next cycle's draw at phase 1.
    const cycle = Math.floor(t + 1e-9)
    const phase = Math.max(0, t - cycle)
    let value: number
    // *Smooth* leaves from 0 after a start, for the first value drawn (as the LFO does).
    const from = cycle === 0 ? 0 : noise(cycle - 1)
    if (shape === 'random') value = noise(cycle)
    else if (shape === 'smooth') value = from + (noise(cycle) - from) * smoothstep(phase)
    else if (shape === 'square') value = phase < width ? 1 : -1
    else if (shape === 'triangle' && options.triangleFromTop) value = -WAVES.triangle(phase)
    else value = WAVES[shape](phase)
    points.push([round((i / steps) * PREVIEW_WIDTH), round(MID - value * height)])
  }
  return points
}
