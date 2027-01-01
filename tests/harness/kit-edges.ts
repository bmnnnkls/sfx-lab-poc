import { EDGE_FIELDS, applyEdges, createBlepState, createEdgeList } from '../../src/core/dsp/aa/blep'
import { sinTurnAt, tanPiAt } from '../../src/core/dsp/fast-math'
import type { KitCase } from './cpu-kit'

/*
 * The kit's band-limited edges, its sine and its tan as the cost runner (`cpu-kit.ts`) and the allocation probe (`alloc.ts`) run
 * them: rows `kit/blep-saw`, `kit/sin-turn` and `kit/tan-pi`. And `EdgeWave`, the waves `aa/blep.test.ts` builds from the
 * helper alone (a saw, a pulse, a triangle, forwards or backwards), written as a node would write them: naive frames and an
 * edge list in the frame loop, one `applyEdges` a block, nothing allocated.
 */

/** The kit's runs are at the harness's rate and block (`cpu.ts`), written out so this file loads without the engine. */
const RATE = 48_000
const BLOCK = 128

/** C7, the note of the plan's aliasing checks. */
const C7 = 440 * 2 ** ((96 - 69) / 12)

/** `EDGE_FIELDS` as a module-local (an imported constant read in a hot loop can box, `gotchas.md`). */
const FIELDS = EDGE_FIELDS

export const SAW = 0
export const PULSE = 1
export const TRIANGLE = 2
export type EdgeShape = typeof SAW | typeof PULSE | typeof TRIANGLE

/**
 * A saw (2φ − 1, rising), a pulse (+1 for φ under the width, −1 above) or a triangle (−1 at φ = 0, +1 at ½) at `inc` turns a
 * frame, `inc` below 0 running it backwards (|inc| under ½). Each edge is noted from the step the phase takes out of the frame
 * it renders, as `EDGE_FRAME` asks; `render` fills a block two frames late.
 */
export class EdgeWave {
  /** The phase, the increment and the width, as doubles in an array (a double field can box, `gotchas.md`). */
  private readonly values: Float64Array
  private readonly state = createBlepState()
  /** Three edges a frame at most (a pulse whose cycle is under a frame long is outside |inc| < ½). */
  private readonly edges = createEdgeList(3 * BLOCK)

  constructor(
    private readonly shape: EdgeShape,
    inc: number,
    width = 0.5,
    phase = 0,
  ) {
    this.values = Float64Array.of(phase, inc, width)
  }

  render(out: Float32Array, frames: number): void {
    const count = this.shape === SAW ? this.saw(out, frames) : this.shape === PULSE ? this.pulse(out, frames) : this.triangle(out, frames)
    applyEdges(out, frames, this.edges, count, this.state)
  }

  /** `frames` frames of the wave into a new array, in blocks of `block` (a test's convenience; it allocates). */
  renderAll(frames: number, block = BLOCK): Float32Array {
    const out = new Float32Array(frames)
    for (let at = 0; at < frames; at += block) this.render(out.subarray(at, Math.min(frames, at + block)), Math.min(block, frames - at))
    return out
  }

  private saw(out: Float32Array, frames: number): number {
    const edges = this.edges
    let p = this.values[0] as number
    const inc = this.values[1] as number
    let count = 0
    for (let j = 0; j < frames; j++) {
      out[j] = 2 * p - 1
      let q = p + inc
      if (q >= 1) {
        q -= 1
        const at = count * FIELDS
        edges[at] = j + 1
        edges[at + 1] = q / inc
        edges[at + 2] = -2
        edges[at + 3] = 0
        count++
      } else if (q < 0) {
        q += 1
        const at = count * FIELDS
        edges[at] = j + 1
        edges[at + 1] = (q - 1) / inc
        edges[at + 2] = 2
        edges[at + 3] = 0
        count++
      }
      p = q
    }
    this.values[0] = p
    return count
  }

  private pulse(out: Float32Array, frames: number): number {
    const edges = this.edges
    let p = this.values[0] as number
    const inc = this.values[1] as number
    const width = this.values[2] as number
    let count = 0
    for (let j = 0; j < frames; j++) {
      out[j] = p < width ? 1 : -1
      let q = p + inc
      if (inc >= 0) {
        // Through the width (down), through 1 (up, wrapping), and through the width again past the wrap.
        if (p < width && q >= width) count = note(edges, count, j + 1, (q - width) / inc, -2, 0)
        if (q >= 1) {
          q -= 1
          count = note(edges, count, j + 1, q / inc, 2, 0)
          if (q >= width) count = note(edges, count, j + 1, (q - width) / inc, -2, 0)
        }
      } else {
        // Down through the width (up), through 0 (down, wrapping to the top), and through the width again past the wrap.
        if (p >= width && q < width) count = note(edges, count, j + 1, (q - width) / inc, 2, 0)
        if (q < 0) {
          q += 1
          count = note(edges, count, j + 1, (q - 1) / inc, -2, 0)
          if (q < width) count = note(edges, count, j + 1, (q - width) / inc, 2, 0)
        }
      }
      p = q
    }
    this.values[0] = p
    return count
  }

  private triangle(out: Float32Array, frames: number): number {
    const edges = this.edges
    let p = this.values[0] as number
    const inc = this.values[1] as number
    // The slope changes by −8|inc| a frame at the peak (φ = ½) and by +8|inc| at the trough (φ = 0), in either direction.
    const bend = 8 * Math.abs(inc)
    let count = 0
    for (let j = 0; j < frames; j++) {
      out[j] = p < 0.5 ? 4 * p - 1 : 3 - 4 * p
      let q = p + inc
      if (inc >= 0) {
        if (p < 0.5 && q >= 0.5) count = note(edges, count, j + 1, (q - 0.5) / inc, 0, -bend)
        if (q >= 1) {
          q -= 1
          count = note(edges, count, j + 1, q / inc, 0, bend)
          if (q >= 0.5) count = note(edges, count, j + 1, (q - 0.5) / inc, 0, -bend)
        }
      } else {
        if (p >= 0.5 && q < 0.5) count = note(edges, count, j + 1, (q - 0.5) / inc, 0, -bend)
        if (q < 0) {
          q += 1
          count = note(edges, count, j + 1, (q - 1) / inc, 0, bend)
          if (q < 0.5) count = note(edges, count, j + 1, (q - 0.5) / inc, 0, -bend)
        }
      }
      p = q
    }
    this.values[0] = p
    return count
  }
}

/**
 * One record written into the list, the count after it. A test wave's convenience: its doubles cross a call, which a node's
 * loop writes out in place instead (as `saw` does); the kit's rows and the probe run the saw only.
 */
const note = (edges: Float64Array, count: number, frame: number, fraction: number, step: number, slope: number): number => {
  const at = count * FIELDS
  edges[at] = frame
  edges[at + 1] = fraction
  edges[at + 2] = step
  edges[at + 3] = slope
  return count + 1
}

/** A saw at C7, forwards, block by block: the band-limited edges' cost, an edge every 23 frames. */
const blepSawCase = (): KitCase => {
  const wave = new EdgeWave(SAW, C7 / RATE, 0.5, 0.123)
  const out = new Float32Array(BLOCK)
  return {
    id: 'kit/blep-saw',
    what: 'a saw at C7 (2093 Hz) at 48 kHz: naive frames, edges noted in the loop, applyEdges once a block',
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) wave.render(out, BLOCK)
    },
  }
}

/**
 * A sine's phase at `inc` turns a frame, a block at a time through `sinTurnAt` in place, as a node's `process` would: called
 * once a block, so V8 optimises it as it does a node (a loop of many blocks inside a function called a few times runs
 * unoptimised on entry, and its doubles box: 90 B a block, measured).
 */
class SineBlock {
  /** The phase and the increment. */
  private readonly values: Float64Array
  readonly phases = new Float64Array(BLOCK)

  constructor(inc: number) {
    this.values = Float64Array.of(0.0625, inc)
  }

  render(): void {
    const phases = this.phases
    let p = this.values[0] as number
    const inc = this.values[1] as number
    for (let j = 0; j < BLOCK; j++) {
      phases[j] = p
      sinTurnAt(phases, j)
      p += inc
      if (p >= 1) p -= 1
    }
    this.values[0] = p
  }
}

/**
 * A cutoff swept from 20 Hz to 20 kHz at 48 kHz over 8 blocks and back, on a log scale (the filter's per-frame coefficient), a
 * block at a time through `tanPiAt` in place, as `SineBlock` runs the sine.
 */
class TanBlock {
  /** The cutoff over the rate at every frame of the sweep. */
  private readonly ratios = Float64Array.from({ length: 8 * BLOCK }, (_, n) => (20 * 1000 ** (n / (8 * BLOCK - 1))) / RATE)
  readonly values = new Float64Array(BLOCK)
  private at = 0

  render(): void {
    const values = this.values
    const ratios = this.ratios
    const at = this.at
    for (let j = 0; j < BLOCK; j++) {
      values[j] = ratios[at + j] as number
      tanPiAt(values, j)
    }
    this.at = at + BLOCK === ratios.length ? 0 : at + BLOCK
  }
}

/** 128 sines a block of a 1000.5 Hz phase, in place. */
const sinTurnCase = (): KitCase => {
  const sine = new SineBlock(1000.5 / RATE)
  return {
    id: 'kit/sin-turn',
    what: '128 sines a block of a 1000.5 Hz phase in [0, 1), sinTurnAt in place',
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) sine.render()
    },
  }
}

/** 128 tans a block of a swept cutoff, in place. */
const tanPiCase = (): KitCase => {
  const tan = new TanBlock()
  return {
    id: 'kit/tan-pi',
    what: '128 tans a block of a cutoff swept 20 Hz to 20 kHz at 48 kHz, tanPiAt in place',
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) tan.render()
    },
  }
}

/** The kit's edges, its sine and its tan: `kitCases()` lists these first. */
export const edgeKitCases = (): KitCase[] => [blepSawCase(), sinTurnCase(), tanPiCase()]
