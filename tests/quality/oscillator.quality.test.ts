import { describe, expect, it } from 'vitest'
import { applyEdges, createBlepState, createEdgeList } from '../../src/core/dsp/aa/blep'
import { FRAMES, SETTLE, aliasing, aliasingUnderSweep, centsBetween, frequencyOf, harmonicLevels, hzOf, noteOf, sawIdeal } from '../harness/quality'
import { type Drive, drive } from '../harness/quality-drive'

/*
 * The oscillator's quality test (ADR-0005 rule 6, ADR-0011 rule 4), I5 step 5: the band-limited waves against decision 3's floors.
 * The aliasing figure is the strongest component off the harmonic grid between 20 Hz and 16 kHz against the fundamental
 * (`tests/harness/quality.ts`); its whole-band twin, to the Nyquist frequency, is written down beside it with no floor. Each figure
 * below is what the node measured (deterministic: no timing, no randomness), written in the table with its twin; each test holds
 * it 3 dB under that and never under its floor: 50 dB at `normal` for the saw and the triangle at C7 and the pulse at 2000.5 Hz
 * at widths 0.2 to 0.8, swept or held; 70 dB at `high`. With no floor (recorded and held 3 dB under, the owner's calls of
 * 2026-12-05): the thin widths 0.1 and 0.9 (X33), 44.1 kHz, and hard sync at `normal` (X34), which misses 50 dB because a synced
 * wave's fundamental (the master's) is about 9 dB under its loudest harmonic; an exact synced saw built here agrees with the node
 * within 0.3 dB. Sync at `high` is held to 70 dB. The figures are in docs/measurements/engine-pi-i5/README.md (step 5).
 *
 * The behaviour the step's check names beside these (`fm`, `pm`, a sync's place, the restarts, the lanes, *Lo-fi* bit for bit) is
 * `src/core/dsp/nodes/oscillator.node.test.ts`'s.
 */

const LENGTH = SETTLE + FRAMES
const C7 = hzOf(96)
const PULSE_HZ = 2000.5
const SWEPT = SETTLE + 4 * FRAMES

type Quality = 'normal' | 'high'

/** A row of the table: what it renders, its fundamental, and the figures it measured (dB against the fundamental). */
interface Row {
  readonly name: string
  readonly quality: Quality
  readonly rate: number
  readonly fundamental: number
  readonly spec: Omit<Drive, 'type' | 'frames' | 'quality' | 'sampleRate'>
  /** Swept: the worst window of four (`aliasingUnderSweep`), the width moving through them. */
  readonly swept?: boolean
  readonly inBand: number
  readonly wholeBand: number
  /** The floor (dB, negative) the in-band figure is held to; none for a recorded one. */
  readonly floor?: number
}

const NORMAL_FLOOR = -50
const HIGH_FLOOR = -70

/** A sine at `hz`: a master for `sync`, rising through 0 once a cycle. */
const master = (hz: number, rate: number, frames: number): Float32Array => Float32Array.from({ length: frames }, (_, n) => Math.sin((2 * Math.PI * hz * n) / rate))

const saw = (hz: number) => ({ params: { waveform: 1, pitch: noteOf(hz) } })
const triangle = (hz: number) => ({ params: { waveform: 3, pitch: noteOf(hz) } })
const pulse = (width: number) => ({ params: { waveform: 2, pitch: noteOf(PULSE_HZ), width } })
const sweep = { params: { waveform: 2, pitch: noteOf(PULSE_HZ) }, perFrame: { width: (n: number) => 0.2 + (0.6 * n) / SWEPT } }
const synced = (slave: number, ratio: number, rate: number) => ({ params: { waveform: 1, pitch: noteOf(slave) }, inputs: { sync: master(slave / ratio, rate, LENGTH) } })

/** At 48 kHz unless said, each row's figures as measured (`inBand`, `wholeBand`). */
const rows = (): Row[] => {
  const at = (quality: Quality, rate: number) => ({ quality, rate })
  const n48 = at('normal', 48000)
  const n44 = at('normal', 44100)
  const h48 = at('high', 48000)
  const h44 = at('high', 44100)
  return [
    // `normal`, 48 kHz: the floors.
    { name: 'saw at C7', ...n48, fundamental: C7, spec: saw(C7), inBand: -54.57, wholeBand: -33.52, floor: NORMAL_FLOOR },
    { name: 'triangle at C7', ...n48, fundamental: C7, spec: triangle(C7), inBand: -86.42, wholeBand: -60.11, floor: NORMAL_FLOOR },
    { name: 'pulse at 2000.5 Hz, width 0.5', ...n48, fundamental: PULSE_HZ, spec: pulse(0.5), inBand: -56.67, wholeBand: -35.68, floor: NORMAL_FLOOR },
    { name: 'pulse at 2000.5 Hz, width 0.2', ...n48, fundamental: PULSE_HZ, spec: pulse(0.2), inBand: -50.41, wholeBand: -27.65, floor: NORMAL_FLOOR },
    { name: 'pulse at 2000.5 Hz, width 0.8', ...n48, fundamental: PULSE_HZ, spec: pulse(0.8), inBand: -50.41, wholeBand: -27.65, floor: NORMAL_FLOOR },
    { name: 'pulse at 2000.5 Hz, width swept 0.2 to 0.8', ...n48, fundamental: PULSE_HZ, spec: sweep, swept: true, inBand: -50.15, wholeBand: -30.95, floor: NORMAL_FLOOR },
    // `normal`, 48 kHz, recorded: the thin widths (X33) and hard sync (X34).
    { name: 'pulse at 2000.5 Hz, width 0.1', ...n48, fundamental: PULSE_HZ, spec: pulse(0.1), inBand: -40.65, wholeBand: -26.24 },
    { name: 'pulse at 2000.5 Hz, width 0.9', ...n48, fundamental: PULSE_HZ, spec: pulse(0.9), inBand: -40.65, wholeBand: -26.24 },
    { name: 'saw at C7 synced, ratio 1.5', ...n48, fundamental: C7 / 1.5, spec: synced(C7, 1.5, 48000), inBand: -53.04, wholeBand: -32.24 },
    { name: 'saw at C7 synced, ratio 2.7', ...n48, fundamental: C7 / 2.7, spec: synced(C7, 2.7, 48000), inBand: -43.33, wholeBand: -24.14 },
    { name: 'saw at 2000.5 Hz synced, ratio 1.5', ...n48, fundamental: PULSE_HZ / 1.5, spec: synced(PULSE_HZ, 1.5, 48000), inBand: -49.01, wholeBand: -30.56 },
    { name: 'saw at 2000.5 Hz synced, ratio 2.7', ...n48, fundamental: PULSE_HZ / 2.7, spec: synced(PULSE_HZ, 2.7, 48000), inBand: -45.71, wholeBand: -24.41 },
    // `normal`, 44.1 kHz, recorded.
    { name: 'saw at C7', ...n44, fundamental: C7, spec: saw(C7), inBand: -48.96, wholeBand: -32.68 },
    { name: 'triangle at C7', ...n44, fundamental: C7, spec: triangle(C7), inBand: -79.62, wholeBand: -53.5 },
    { name: 'pulse at 2000.5 Hz, width 0.5', ...n44, fundamental: PULSE_HZ, spec: pulse(0.5), inBand: -51.64, wholeBand: -39.97 },
    { name: 'pulse at 2000.5 Hz, width 0.2', ...n44, fundamental: PULSE_HZ, spec: pulse(0.2), inBand: -58.79, wholeBand: -31.02 },
    { name: 'pulse at 2000.5 Hz, width 0.1', ...n44, fundamental: PULSE_HZ, spec: pulse(0.1), inBand: -41.44, wholeBand: -29.61 },
    { name: 'pulse at 2000.5 Hz, width swept 0.2 to 0.8', ...n44, fundamental: PULSE_HZ, spec: sweep, swept: true, inBand: -51.66, wholeBand: -34.31 },
    { name: 'saw at C7 synced, ratio 1.5', ...n44, fundamental: C7 / 1.5, spec: synced(C7, 1.5, 44100), inBand: -47.52, wholeBand: -34.74 },
    { name: 'saw at C7 synced, ratio 2.7', ...n44, fundamental: C7 / 2.7, spec: synced(C7, 2.7, 44100), inBand: -38.73, wholeBand: -23.26 },
    // `high`: 70 dB, sync included.
    { name: 'saw at C7', ...h48, fundamental: C7, spec: saw(C7), inBand: -91.29, wholeBand: -50.28, floor: HIGH_FLOOR },
    { name: 'triangle at C7', ...h48, fundamental: C7, spec: triangle(C7), inBand: -91.3, wholeBand: -91.3, floor: HIGH_FLOOR },
    { name: 'pulse at 2000.5 Hz, width 0.5', ...h48, fundamental: PULSE_HZ, spec: pulse(0.5), inBand: -91.32, wholeBand: -73.79, floor: HIGH_FLOOR },
    { name: 'pulse at 2000.5 Hz, width 0.1', ...h48, fundamental: PULSE_HZ, spec: pulse(0.1), inBand: -91.32, wholeBand: -19.57, floor: HIGH_FLOOR },
    { name: 'pulse at 2000.5 Hz, width swept 0.2 to 0.8', ...h48, fundamental: PULSE_HZ, spec: sweep, swept: true, inBand: -88.4, wholeBand: -24.27, floor: HIGH_FLOOR },
    { name: 'saw at C7 synced, ratio 1.5', ...h48, fundamental: C7 / 1.5, spec: synced(C7, 1.5, 48000), inBand: -81.27, wholeBand: -49.09, floor: HIGH_FLOOR },
    { name: 'saw at C7 synced, ratio 2.7', ...h48, fundamental: C7 / 2.7, spec: synced(C7, 2.7, 48000), inBand: -80.8, wholeBand: -25.71, floor: HIGH_FLOOR },
    { name: 'saw at 2000.5 Hz synced, ratio 1.5', ...h48, fundamental: PULSE_HZ / 1.5, spec: synced(PULSE_HZ, 1.5, 48000), inBand: -82.39, wholeBand: -23.9, floor: HIGH_FLOOR },
    { name: 'saw at 2000.5 Hz synced, ratio 2.7', ...h48, fundamental: PULSE_HZ / 2.7, spec: synced(PULSE_HZ, 2.7, 48000), inBand: -76.13, wholeBand: -28.44, floor: HIGH_FLOOR },
    { name: 'saw at C7', ...h44, fundamental: C7, spec: saw(C7), inBand: -86, wholeBand: -47.96, floor: HIGH_FLOOR },
    { name: 'pulse at 2000.5 Hz, width swept 0.2 to 0.8', ...h44, fundamental: PULSE_HZ, spec: sweep, swept: true, inBand: -89.17, wholeBand: -73.64, floor: HIGH_FLOOR },
  ]
}

/** What a row's test holds a figure to: 3 dB under what it measured, never under its floor. */
const limitOf = (measured: number, floor?: number): number => (floor === undefined ? measured + 3 : Math.min(floor, measured + 3))

/** A row's figures, read again. */
const measure = (row: Row): { inBand: number; wholeBand: number } => {
  const signal = drive({ type: 'oscillator', quality: row.quality, sampleRate: row.rate, frames: row.swept === true ? SWEPT : LENGTH, ...row.spec })
  if (row.swept === true) {
    const worst = aliasingUnderSweep(signal, row.rate, row.fundamental, { from: SETTLE })
    return { inBand: worst.worstInBand, wholeBand: worst.worstWholeBand }
  }
  const figure = aliasing(signal, row.rate, row.fundamental)
  return { inBand: figure.inBand, wholeBand: figure.wholeBand }
}

describe('the oscillator’s aliasing (decision 3)', () => {
  it.each(rows().map((row) => [`${row.quality}, ${row.rate / 1000} kHz: ${row.name}`, row] as const))('%s', (_, row) => {
    const { inBand, wholeBand } = measure(row)
    // The figure as written in the table (to the hundredth it was written at), and held 3 dB under it, never under the floor.
    expect(inBand).toBeCloseTo(row.inBand, 1)
    expect(wholeBand).toBeCloseTo(row.wholeBand, 1)
    expect(inBand).toBeLessThan(limitOf(row.inBand, row.floor))
    expect(wholeBand).toBeLessThan(limitOf(row.wholeBand))
  })

  it('holds the floors where decision 3 sets them: no row with a floor measured over it', () => {
    for (const row of rows()) if (row.floor !== undefined) expect(row.inBand, `${row.quality} ${row.rate} ${row.name}`).toBeLessThan(row.floor)
  })
})

/**
 * A synced saw built here from the kit's edge helper alone, its resets where the master sine (phase 0.5 at frame 0 against the
 * node's input, which starts at 0) wraps, worked out analytically: the reference the node's sync figure is compared with.
 */
const syncedReference = (slave: number, masterHz: number): Float32Array => {
  const out = new Float32Array(LENGTH)
  const inc = slave / 48000
  const masterInc = masterHz / 48000
  const state = createBlepState()
  const edges = createEdgeList(1024)
  let p = 0
  let m = 0.5
  for (let start = 0; start < LENGTH; start += 128) {
    let count = 0
    const note = (frame: number, d: number, step: number) => {
      edges[count * 4] = frame
      edges[count * 4 + 1] = d
      edges[count * 4 + 2] = step
      edges[count * 4 + 3] = 0
      count++
    }
    for (let j = 0; j < 128; j++) {
      out[start + j] = 2 * p - 1
      let next = m + masterInc
      if (next >= 1) {
        next -= 1
        const t = 1 - next / masterInc
        let before = p + inc * t
        if (before >= 1) {
          before -= 1
          note(j + 1, (p + inc - 1) / inc, -2)
        }
        note(j + 1, 1 - t, -2 * before)
        p = inc * (1 - t)
      } else {
        let q = p + inc
        if (q >= 1) {
          q -= 1
          note(j + 1, q / inc, -2)
        }
        p = q
      }
      m = next
    }
    applyEdges(out.subarray(start, start + 128), 128, edges, count, state)
  }
  return out
}

describe('hard sync against an exact synced saw (X34: why it misses 50 dB)', () => {
  it('reads what a synced saw built here reads, within 0.5 dB, and its loudest harmonic is about 9 dB over the fundamental at ratio 2.7', () => {
    for (const [slave, ratio] of [[C7, 1.5], [C7, 2.7], [PULSE_HZ, 1.5], [PULSE_HZ, 2.7]] as const) {
      const masterHz = slave / ratio
      const node = drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 1, pitch: noteOf(slave) }, inputs: { sync: master(masterHz, 48000, LENGTH) } })
      const own = aliasing(node, 48000, masterHz).inBand
      const reference = aliasing(syncedReference(slave, masterHz), 48000, masterHz).inBand
      expect(Math.abs(own - reference), `${slave.toFixed(1)} Hz at ${ratio}`).toBeLessThan(0.5)
      if (ratio === 2.7) {
        const loudest = Math.max(...harmonicLevels(node, 48000, masterHz, () => 1, { maxHz: 8000 }).map((harmonic) => harmonic.relative))
        expect(loudest, `${slave.toFixed(1)} Hz at ${ratio}`).toBeGreaterThan(8)
      }
    }
  })
})

describe('the oscillator’s harmonics and pitch', () => {
  it('has the harmonics of a 110 Hz saw within ±1 dB of 1/k to 10 kHz (measured ±0.16), and no more than 3 dB down at 16 kHz (−2.17)', () => {
    const levels = harmonicLevels(drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 1, pitch: noteOf(110) } }), 48000, 110, sawIdeal, { maxHz: 16000 })
    const to10k = levels.filter((level) => level.hz <= 10000)
    expect(to10k.length).toBe(90)
    for (const level of to10k) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(1)
    expect(Math.max(...to10k.map((level) => Math.abs(level.against)))).toBeLessThan(0.159 + 0.05)
    expect(levels.at(-1)!.against).toBeGreaterThan(-3)
  })

  it('has its sine’s harmonics under −120 dBFS (measured −172)', () => {
    for (const hz of [110, 1000.5, C7]) {
      const levels = harmonicLevels(drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 0, pitch: noteOf(hz) } }), 48000, hz, () => 1)
      expect(Math.max(...levels.slice(1).map((level) => level.dbfs)), `${hz} Hz`).toBeLessThan(-120)
    }
  })

  it('plays its pitch within 0.01 cent from C0 to C8 (measured 8e-6 at worst)', () => {
    for (let note = 12; note <= 108; note += 12) {
      const sine = drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 0, pitch: note } })
      expect(Math.abs(centsBetween(frequencyOf(sine, 48000), hzOf(note))), `note ${note}`).toBeLessThan(0.01)
    }
  })
})
