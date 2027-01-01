import { describe, expect, it } from 'vitest'
import { Duck } from './duck'

/* The dip over an install (ADR-0010 rule 3, I4a decision 8): 5 ms down, held at 0, 5 ms up from wherever it is; nothing at rest. */

const RATE = 48000
const BLOCK = 128

const ones = (): Float32Array[] => [new Float32Array(BLOCK).fill(1), new Float32Array(BLOCK).fill(1)]

/** The gains `duck` puts on `blocks` blocks, frame by frame, of both channels (which must agree). */
const gains = (duck: Duck, blocks: number, between?: (block: number) => void): number[] => {
  const out: number[] = []
  for (let b = 0; b < blocks; b++) {
    between?.(b)
    const channels = ones()
    duck.apply(channels, BLOCK)
    expect(Array.from(channels[1]!)).toEqual(Array.from(channels[0]!))
    out.push(...channels[0]!)
  }
  return out
}

describe('the duck', () => {
  it('leaves the output alone at rest, bit for bit', () => {
    const duck = new Duck(RATE)
    const channels = [Float32Array.from({ length: BLOCK }, (_, i) => Math.sin(i) * 0.3)]
    const before = Float32Array.from(channels[0]!)
    duck.apply(channels, BLOCK)
    expect(channels[0]).toEqual(before)
    expect(duck.idle).toBe(true)
  })

  it('fades linearly to 0 over 5 ms (240 frames at 48 kHz), holds there, and fades back up over 5 ms after `up`', () => {
    const duck = new Duck(RATE)
    expect(duck.total).toBe(240)
    duck.down()
    const down = gains(duck, 3)
    expect(down[0]).toBeCloseTo(239 / 240, 6)
    expect(down[238]).toBeCloseTo(1 / 240, 6)
    expect(down.slice(239)).toEqual(new Array(3 * BLOCK - 239).fill(0))
    expect(duck.silent).toBe(true)
    duck.up()
    const up = gains(duck, 3)
    expect(up[0]).toBeCloseTo(1 / 240, 6)
    expect(up[239]).toBe(1)
    expect(up.slice(239)).toEqual(new Array(3 * BLOCK - 239).fill(1))
    expect(duck.idle).toBe(true)
    // Each frame's step is one 240th: a line, never a jump.
    for (const run of [down.slice(0, 240), up.slice(0, 240)]) for (let i = 1; i < run.length; i++) expect(Math.abs((run[i] as number) - (run[i - 1] as number))).toBeCloseTo(1 / 240, 6)
  })

  it('turned down and back up before a frame has played (a build replaced, or one that needs no duck, at once): at rest, untouched', () => {
    const duck = new Duck(RATE)
    duck.down()
    duck.up()
    expect(duck.idle).toBe(true)
    expect(gains(duck, 2)).toEqual(new Array(2 * BLOCK).fill(1))
  })

  it('hands the sends the same gains as the output, frame by frame, from its own scratch', () => {
    const duck = new Duck(RATE)
    const added: number[][] = []
    const sink = { add: (_id: string, source: readonly Float32Array[], _amount: number, frames: number) => added.push(Array.from(source[0]!.subarray(0, frames))) }
    expect(duck.sendsThrough(sink)).toBe(sink)
    duck.down()
    expect(duck.prepare(BLOCK)).toBe(true)
    const source = [new Float32Array(BLOCK).fill(1), new Float32Array(BLOCK).fill(1)]
    duck.sendsThrough(sink)!.add('r', source, 1, BLOCK)
    const output = ones()
    duck.apply(output, BLOCK)
    expect(added[0]).toEqual(Array.from(output[0]!))
    // The sender's buffer is left as it was.
    expect(source[0]!.every((value) => value === 1)).toBe(true)
  })

  it('turned back up while it fades (a build replaced), comes up from where it is, with no step, and goes down again from there', () => {
    const duck = new Duck(RATE)
    duck.down()
    const path = gains(duck, 4, (block) => {
      if (block === 1) duck.up()
      if (block === 2) duck.down()
    })
    let largest = 0
    for (let i = 1; i < path.length; i++) largest = Math.max(largest, Math.abs((path[i] as number) - (path[i - 1] as number)))
    expect(largest).toBeCloseTo(1 / 240, 6)
    expect(path[BLOCK - 1]).toBeCloseTo(112 / 240, 6)
    expect(path[2 * BLOCK - 1]).toBeCloseTo(240 / 240, 6)
    expect(path[3 * BLOCK - 1]).toBeCloseTo(112 / 240, 6)
    expect(duck.silent).toBe(true)
  })
})
