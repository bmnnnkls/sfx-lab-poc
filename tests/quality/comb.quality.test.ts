import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES, requireNodeDefinition } from '../../src/core/dsp'
import { SampleBank } from '../../src/core/sample'
import { SAMPLE_RATE } from '../harness/quality-drive'
import { COMB_STEPS, JUMP_FROM, combFigures, combHeardCents, combJump, combJumpWorst, combPartialCents, combPole, combPositionDb, combRingCents, combRingGrowth, combSignals, combStepWorst, combBurstWorst, COMB_GLIDE_SECONDS as GLIDE_SECONDS, jumpInput, renderComb } from './figures'

/*
 * The comb's quality test (ADR-0005 rule 6), I5 step 9: the Design's comb against the step's check. Its note is where its ring is
 * heard: the pole of its loop near the note, solved from the node's own impulse response (`figures.ts`'s `combPole`), and the
 * ring itself as the ear takes it (`frequencyOf` on it, `combHeardCents`); the two agree within 0.011 cent wherever the ring
 * lasts long enough to measure. A jump of its pitch is measured on its own: the comb's output less a twin's whose pitch was always
 * the new one, the largest second difference of that from the jump on and from what the jump wrote coming round once more
 * (`combJump`). Every figure is deterministic and printed by the last block below (QUALITY_FIGURES=1); each threshold holds what
 * was measured with a little room. The step's figures are floors at 48 kHz, and no 48 kHz threshold is looser than its figure; at
 * 44.1 kHz a figure is recorded and its threshold ratcheted to what was measured (I5's owner call), so it can sit past the step's
 * figure (the pole's 3.2 cents against ±3).
 */

const NOTES = [30, 110, 440, 1760, 4000]
const DAMPINGS = [0, 0.5, 0.9]
const FEEDBACKS = [0.995, -0.995, 0.9]

describe('the comb is in tune (decision 23): tuned to where its ring is heard, its pole', () => {
  // The pole, cents from the note it rings at (half the note under negative feedback), damping 0 / 0.5 / 0.9, and what the ring
  // loses a cycle there (measured):
  //   48 kHz, +0.995     30 to 440 Hz 0.001 or less    1760 Hz 0.000/0.000/−1.67 (9.0 dB)    4 kHz 0.000/−0.026/−50.6 (18.3 dB)
  //   48 kHz, −0.995     30 to 440 Hz 0.001 or less    1760 Hz 0.000/0.000/−1.75 (8.0 dB)    4 kHz 0.000/−0.001/−158 (28.9 dB)
  //   48 kHz, +0.9       30 to 440 Hz 0.003 or less    1760 Hz 0.000/−0.001/−2.13 (10.1 dB)  4 kHz 0.000/−0.049/−58.7 (19.4 dB)
  //   44.1 kHz, +0.995   30 to 440 Hz 0.002 or less    1760 Hz 0.000/0.000/−2.21 (9.9 dB)    4 kHz 0.012/−0.062/−63.2 (19.2 dB)
  //   44.1 kHz, −0.995   30 to 440 Hz 0.001 or less    1760 Hz 0.000/0.000/−2.96 (9.2 dB)    4 kHz 0.001/−0.003/−251 (30.4 dB)
  //   44.1 kHz, +0.9     30 to 440 Hz 0.004 or less    1760 Hz 0.000/−0.001/−2.77 (11.0 dB)  4 kHz 0.009/−0.100/−71.5 (20.4 dB)
  // Before this rework (tuned to where the loop turns by one cycle) 4 kHz at damping 0.5 rang 3.54 cents flat at 48 kHz, +0.995.
  // Where the ring loses 12 dB a cycle or more (4 kHz at damping 0.9) it falls 40 dB in three cycles and has no pitch to tune: the
  // tuning counts its loss at 12 dB a round at most (`comb.node.ts`'s LOSS_MAX), and the pole lies far from the note there.
  // The step asks ±3 cents; 44.1 kHz's −2.96 is held at 3.2.
  it.each([
    [SAMPLE_RATE, 0.1, 2.5],
    [44100, 0.15, 3.2],
  ])('at %s Hz the pole within %s cent of the note where the ring loses under 6 dB a cycle, within %s cents up to 12 dB (1760 Hz at damping 0.9), from 30 Hz to 4 kHz at feedback ±0.995 and 0.9', (sampleRate, near, far) => {
    for (const feedback of FEEDBACKS) for (const hz of NOTES) for (const damping of DAMPINGS) {
      const { cents, dbPerCycle } = combPole(hz, { damping, feedback }, sampleRate)
      const where = `${hz} Hz, damping ${damping}, feedback ${feedback}`
      if (dbPerCycle < 6) expect(Math.abs(cents), where).toBeLessThan(near)
      else if (dbPerCycle < 12) expect(Math.abs(cents), where).toBeLessThan(far)
      else expect(hz === 4000 && damping === 0.9, where).toBe(true)
    }
  })

  // Feedback ±0.5 loses 6 dB a round (12 a cycle under negative feedback), where the tuning's bound on the loss begins; measured:
  // 0.001 or less but 0.010 at 1760 Hz and 0.221 at 4 kHz at damping 0.5 (+0.5; −0.5: 0.005 and 0.139), and at damping 0.9 0.037 at
  // 440 Hz (−0.5: 0.032), where 1760 Hz loses 16 dB a cycle (23 at −0.5) and 4 kHz more.
  it('in tune at a feedback of ±0.5 too, from 30 Hz to 440 Hz at every damping and to 4 kHz at damping 0.5: within 0.25 cent', () => {
    for (const feedback of [0.5, -0.5]) for (const hz of NOTES) for (const damping of DAMPINGS) {
      if (hz > 440 && damping === 0.9) continue
      expect(Math.abs(combPole(hz, { damping, feedback }).cents), `${hz} Hz, damping ${damping}, feedback ${feedback}`).toBeLessThan(0.25)
    }
  })

  // The ring as heard, at feedback ±0.995 and 0.9 after a tone burst (`combHeardCents`), in cents, damping 0 / 0.5 / 0.9 (measured):
  //   48 kHz      0.048 at most (4 kHz at damping 0.5, feedback 0.9); 0.025 there at 0.995; 0.002 at −0.995; under 0.004 below 4 kHz
  //   44.1 kHz    0.111 at most (4 kHz at damping 0.5, feedback 0.9); 0.062 there at 0.995; 0.012 at 4 kHz, damping 0
  // 1760 Hz and 4 kHz at damping 0.9 lose 8 dB a cycle and more: they die within a few periods, before a pitch can be fitted (NaN).
  it.each([
    [SAMPLE_RATE, 0.1],
    [44100, 0.15],
  ])('at %s Hz the ring heard within %s cent of its note wherever it rings long enough to measure', (sampleRate, bound) => {
    for (const feedback of FEEDBACKS) for (const hz of NOTES) for (const damping of DAMPINGS) {
      const cents = combHeardCents(hz, { damping, feedback }, sampleRate)
      const where = `${hz} Hz, damping ${damping}, feedback ${feedback}`
      if (hz >= 1760 && damping === 0.9) expect(cents, where).toBeNaN()
      else expect(Math.abs(cents), where).toBeLessThan(bound)
    }
  }, 120_000)

  // The ring after a burst of noise at feedback 0.995 and damping 0, its fundamental by `frequencyOf`: measured within 0.003 cent.
  it('rings at its note, as the ear takes it from a noise burst', () => {
    for (const hz of NOTES) expect(Math.abs(combRingCents(hz, { damping: 0 })), `${hz} Hz`).toBeLessThan(0.01)
  })

  // The tenth partial, where the loop turns by ten cycles, cents above ten times the note (feedback 0.5, the default damping 0.2;
  // measured): 0.000, 0.008, 0.404 and 13.3 at 30 Hz, 110 Hz, 440 Hz and 1760 Hz. 1760 Hz's tenth (17.6 kHz) is sharp mostly from
  // the lowpass: its delay is taken off at the note only, and it delays the highs less, so they come round early (at damping 0 5.1,
  // the interpolation's own phase).
  it('its partials are harmonic: the tenth within 0.5 cent at 30 Hz, 110 Hz and 440 Hz; 1760 Hz’s 13 cents (the lowpass’s phase) recorded', () => {
    for (const hz of [30, 110, 440]) expect(Math.abs(combPartialCents(hz, 10)), `${hz} Hz`).toBeLessThan(0.5)
    expect(combPartialCents(1760, 10)).toBeLessThan(14)
  }, 60_000)
})

/** A comb made as the executor makes one, run block by block at `sampleRate` (its private state read where a test needs it). */
const makeComb = (params: Readonly<Record<string, number>>, sampleRate = SAMPLE_RATE) => {
  const definition = requireNodeDefinition('comb')
  const dsp = definition.create({ sampleRate, structural: new Float64Array(definition.params.length), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 })
  const values = Float64Array.from(definition.params, (spec) => params[spec.id] ?? spec.default)
  const buffers: Array<Float32Array | null> = definition.params.map(() => null)
  const frame = { values, buffers, latched: new Uint16Array(definition.params.length) }
  const input = new Float32Array(MAX_BLOCK_FRAMES)
  const output = new Float32Array(MAX_BLOCK_FRAMES)
  const io = { inputs: [[input]], outputs: [[output]], read: new Uint8Array([1]) }
  const run = (frames: number) => dsp.process({ frames, sampleRate, hop: 1, tempo: 120, samples: new SampleBank() }, io, frame)
  const inside = dsp as unknown as { line: Float32Array; inputLine: Float32Array; state: Float64Array; period: number }
  const at = (id: string) => definition.params.findIndex((spec) => spec.id === id)
  return { run, reset: () => dsp.reset(), values, buffers, input, output, inside, at }
}

// `comb.node.ts`'s state: the read's glide (its value at 1, its target at 2, its first and second stages at 3 and 4), the pick
// position's tap (its value at 5, its target at 6), whether the position is in (14), and each glide's step a frame (`ALPHA`, 25).
const READ_VALUE = 1
const READ_TARGET = 2
const READ_ONE = 3
const READ_TWO = 4
const TAP_VALUE = 5
const TAP_TARGET = 6
const POSITION_ON = 14
const ALPHA = 25

/** Whether the read's glide is at rest: its three stages on its target, as `comb.node.ts`'s `still` asks. */
const readStill = (state: Float64Array) => state[READ_VALUE] === state[READ_TARGET] && state[READ_ONE] === state[READ_TARGET] && state[READ_TWO] === state[READ_TARGET]

/** `exp2`'s largest relative error (`fast-math.ts`: 2.6e-9), which a period taken under a buffer may differ from `periodOf`'s by. */
const EXP2_ERROR = 3e-9

/** The period of a note in frames, as the comb holds it (20 Hz to 8 kHz), as it takes one set at a block's start. */
const periodOf = (note: number) => SAMPLE_RATE / Math.min(8000, Math.max(20, 440 * 2 ** ((note - 69) / 12)))

/** The largest second difference of `out` less `twin` from frame `from` on, in dBFS (`combJump`'s method). */
const clickDb = (out: Float32Array, twin: Float32Array, from: number) => {
  let most = 0
  for (let n = from; n < out.length; n++) {
    const d = (out[n] as number) - (twin[n] as number) - 2 * ((out[n - 1] as number) - (twin[n - 1] as number)) + ((out[n - 2] as number) - (twin[n - 2] as number))
    most = Math.max(most, Math.abs(d))
  }
  return 20 * Math.log10(most)
}

/**
 * Where the read is `frames` frames into a glide from `from` to `to` (set at a block's start, damping 0), run a frame at a time:
 * the glide's path does not depend on the blocks it runs in.
 */
const readInto = (from: number, to: number, frames: number) => {
  const comb = makeComb({ feedback: 0.9, damping: 0, pitch: from })
  comb.run(MAX_BLOCK_FRAMES)
  comb.values[comb.at('pitch')] = to
  for (let n = 0; n < frames; n++) comb.run(1)
  return comb.inside.state[READ_VALUE] as number
}

/**
 * The frame the glide is 99% of the way at, at 48 kHz: 7.6 ms is 364.8 frames, and the three stages, a frame at a time, pass 99%
 * within the frame before (the floor); and 23 ms, by which it is at rest (measured: 1090 frames at most, 22.7 ms).
 */
const GLIDE = Math.floor(GLIDE_SECONDS * SAMPLE_RATE)
const SETTLED = Math.round(0.023 * SAMPLE_RATE)

/** The frame three one-poles of step `alpha` in a row, from rest, first reach 99% of a step at. */
const ninetyNineAt = (alpha: number) => {
  let one = 0
  let two = 0
  let value = 0
  for (let n = 1; ; n++) {
    one += alpha * (1 - one)
    two += alpha * (one - two)
    value += alpha * (two - value)
    if (value >= 0.99) return n
  }
}

describe('a pitch change glides (X26): the read goes to its new period, 99% of the way in 7.6 ms, and never jumps', () => {
  // The comb rings on I4a's scenario (a −40 dBFS 110 Hz sine at its note, A2; feedback 0.9, damping 0, mix 1); its pitch goes an
  // octave up (57) or down (33), set at a block's start or inside a buffer, at four phases of the sine. Measured: the worst first
  // echo −80.6 dBFS (from where the glide is 99% there and a new period on), from the jump on −78.8. The comb before I5 step 9 read −23.2 and −15.2 by the same method (a copy of it run
  // through `combJumpWorst`; its octave down does not click on a sine at its note, the line read two periods back); I4a's −39.9 was
  // behind an engine's install fade, −29.3 without it. The step asks −60; each bound here is held 3 dB above what it measures.
  it('an octave of pitch change leaves the first echo of the jump under −77.6 dBFS, and everything from the jump on under −75.8', () => {
    const worst = combJumpWorst(renderComb)
    expect(worst.firstEcho).toBeLessThan(-77.6)
    expect(worst.all).toBeLessThan(-75.8)
  }, 60_000)

  // Measured: a fifth up −84.1 dBFS, a semitone −93.2, a fourth down −94.8; an octave up and back 2 ms later −80.0.
  it('a fifth, a semitone and a jump back mid-glide do not click either', () => {
    const bounds = [-81.1, -90.2, -91.8]
    ;[JUMP_FROM + 7, JUMP_FROM + 1, JUMP_FROM - 5].forEach((to, i) => {
      const db = combJump(renderComb, to, SAMPLE_RATE + 128, false).all
      expect(db, `to ${to}`).toBeLessThan(bounds[i] as number)
    })
    // Up an octave and back down 2 ms later, inside the glide.
    const at = SAMPLE_RATE + 128
    const frames = at + SAMPLE_RATE / 4
    const input = jumpInput(frames)
    const out = renderComb((n) => (n >= at && n < at + 96 ? JUMP_FROM + 12 : JUMP_FROM), true, frames, input)
    const twin = renderComb(() => JUMP_FROM, false, frames, input)
    expect(clickDb(out, twin, at)).toBeLessThan(-77)
  })

  // A bright ring (`combBurstWorst`: a saw with its harmonics under 4 kHz at feedback 0.99, Damp 0.2) and a jump: while the read's
  // length moves, the read passes through the line at a speed other than a frame a frame, which shifts the ring's partials by it.
  // The largest energy above 8 kHz in 2 ms windows over the 25 ms from the jump, dBFS, worst over eight moments of the jump (five
  // block starts, frames 9600 to 12800, and three frames inside a buffer; their spread in brackets), and the new note held on the
  // same saw (the worst over the moments, which differ in what the window sees):
  //   45 → 33  −69.9 (−78.3 to −69.9; held −80.5)    69 → 45  −68.6 (−70.4 to −68.6; held −74.5)
  //   45 → 57  −26.5 (−47.5 to −26.5; held −78.7)    45 → 69  −20.0 (−28.7 to −20.0; held −79.9)
  // Down, the glide's speed is what lifts the ring: at 5 ms the first two read −37.9 and −34.8 at the first moment, −22.7 at the worst (the cubic it
  // replaced −63.9 and −60.0). Up, the new, shorter loop rings with what the old ring left in the line, and a loop that holds a
  // waveform it did not ring has partials to the top, by how much depending on where in the ring the jump falls (21 dB of spread
  // for a fifth); a glide of 6.6 to 8.4 ms changes it by under 2.4 dB. Up, the excess over the note held is 50 dB at the worst
  // moment and the bounds are 3 dB above it. Each held 3 dB above what it measures.
  it('a jump down does not burst a bright ring in the highs, at any moment of it: above 8 kHz under −66.9 dBFS for 45 → 33 and −65.6 for 69 → 45; up, what the shorter loop rings with holds', () => {
    expect(combBurstWorst(45, 33).burst).toBeLessThan(-66.9)
    expect(combBurstWorst(69, 45).burst).toBeLessThan(-65.6)
    expect(combBurstWorst(45, 57).burst).toBeLessThan(-23.5)
    expect(combBurstWorst(45, 69).burst).toBeLessThan(-17)
  })

  // The pitch goes an octave up, and 1.25 ms, 1.33 ms or 3.75 ms into the glide (60, 64 and 180 frames; 64 on a 16-frame stretch)
  // to the note whose period is 0.1, 1 or 5 frames ahead of the read, a target it reaches while it still moves fast. Measured, at
  // 60 / 64 / 180 frames, 0.1, 1 and 5 frames ahead: −83.3, −83.3, −83.2 / −82.6, −82.6, −82.6 / −79.9, −79.9, −79.9 dBFS.
  it('a glide re-aimed at a target just ahead of it does not stop dead: under −76.9 dBFS, and the read stays between where it was and the octave', () => {
    const at = SAMPLE_RATE + 128
    const frames = at + SAMPLE_RATE / 4
    const input = jumpInput(frames)
    const from = periodOf(JUMP_FROM)
    const to = periodOf(JUMP_FROM + 12)
    for (const t of [60, 64, 180]) {
      const read = readInto(JUMP_FROM, JUMP_FROM + 12, t)
      for (const ahead of [0.1, 1, 5]) {
        // Ahead: on the octave's side of the read (the period shortens).
        const note = 69 + 12 * Math.log2(SAMPLE_RATE / (read - ahead) / 440)
        const pitchAt = (n: number) => (n < at ? JUMP_FROM : n < at + t ? JUMP_FROM + 12 : note)
        const db = clickDb(renderComb(pitchAt, true, frames, input), renderComb(() => note, false, frames, input), at)
        expect(db, `${t} frames in, ${ahead} ahead`).toBeLessThan(-76.9)
        // The read in blocks of 1 and of 7 (the re-aim inside a stretch): never above the period it left, nor below the octave's;
        // at rest on its target 23 ms after the re-aim.
        for (const block of [1, 7]) {
          const comb = makeComb({ feedback: 0.9, damping: 0, pitch: JUMP_FROM })
          const state = comb.inside.state
          const buffer = new Float32Array(MAX_BLOCK_FRAMES)
          comb.buffers[comb.at('pitch')] = buffer
          let high = 0
          let low = Number.POSITIVE_INFINITY
          for (let n = 0; n < at + t + SETTLED; ) {
            for (let i = 0; i < block; i++, n++) buffer[i] = pitchAt(n)
            comb.run(block)
            high = Math.max(high, state[READ_VALUE] as number)
            low = Math.min(low, state[READ_VALUE] as number)
          }
          const where = `${t} frames in, ${ahead} ahead, blocks of ${block}`
          expect(high, where).toBeLessThanOrEqual(from * (1 + EXP2_ERROR))
          expect(low, where).toBeGreaterThanOrEqual(to * (1 - EXP2_ERROR))
          expect(readStill(state), where).toBe(true)
        }
      }
    }
  }, 60_000)

  // A target just behind a moving read (REPORT-i5-comb-glide's case): 45 → 57 (or 135), and 190 frames in the note whose period is
  // 0.3 frames behind the read, on the side it came from. The read turns back to it within the targets' range. Measured for 45 → 57:
  // −79.9 dBFS by `combJump`'s method.
  it('a target just behind the moving read: the read stays within the targets given, and is at rest on the last one 23 ms on', () => {
    for (const to of [57, 135]) {
      const read = readInto(JUMP_FROM, to, 190)
      const note = 69 + 12 * Math.log2(SAMPLE_RATE / (read + 0.3) / 440)
      const at = MAX_BLOCK_FRAMES
      const pitchAt = (n: number) => (n < at ? JUMP_FROM : n < at + 190 ? to : note)
      for (const block of [1, 7, MAX_BLOCK_FRAMES]) {
        const comb = makeComb({ feedback: 0.9, damping: 0, pitch: JUMP_FROM })
        const state = comb.inside.state
        const buffer = new Float32Array(MAX_BLOCK_FRAMES)
        comb.buffers[comb.at('pitch')] = buffer
        let high = 0
        let low = Number.POSITIVE_INFINITY
        for (let n = 0; n < at + 190 + SETTLED; ) {
          for (let i = 0; i < block; i++, n++) buffer[i] = pitchAt(n)
          comb.run(block)
          high = Math.max(high, state[READ_VALUE] as number)
          low = Math.min(low, state[READ_VALUE] as number)
        }
        const where = `45 → ${to}, then 0.3 behind, blocks of ${block}`
        expect(high, where).toBeLessThanOrEqual(periodOf(JUMP_FROM) * (1 + EXP2_ERROR))
        expect(low, where).toBeGreaterThanOrEqual(periodOf(to) * (1 - EXP2_ERROR))
        expect(readStill(state), where).toBe(true)
        // The note as the buffer holds it, a float.
        expect(Math.abs((state[READ_VALUE] as number) / periodOf(Math.fround(note)) - 1), where).toBeLessThan(EXP2_ERROR)
      }
    }
    const at = SAMPLE_RATE + 128
    const frames = at + SAMPLE_RATE / 4
    const input = jumpInput(frames)
    const note = 69 + 12 * Math.log2(SAMPLE_RATE / (readInto(JUMP_FROM, 57, 190) + 0.3) / 440)
    const db = clickDb(renderComb((n) => (n < at ? JUMP_FROM : n < at + 190 ? 57 : note), true, frames, input), renderComb(() => note, false, frames, input), at)
    expect(db).toBeLessThan(-76.9)
  }, 60_000)

  // At rest (measured): 944 frames after 57 → 69 and back, 1090 after 0 → 135 (20 Hz to 8 kHz, the longest way), 873 after a semitone.
  it('goes 99% of the way in 7.6 ms, is at rest by 23 ms exactly on the new period, and leaves at rest; a comb made or reset starts at its period', () => {
    // At damping 0, where the read's target is the period.
    const comb = makeComb({ damping: 0 })
    const state = comb.inside.state
    comb.run(1)
    expect(readStill(state)).toBe(true)
    expect(comb.inside.period).toBeCloseTo(SAMPLE_RATE / 220, 9)
    // The step a frame follows the sample rate: τ is 0.904 ms, 43.4 frames at 48 kHz, and the glide 99% of the way at 7.6 ms's
    // frames, their floor, at 44.1, 48 and 96 kHz: 335, 364 and 729. The floor, since three one-poles a frame at a time cross 99%
    // about 0.996 frames before the 0.0076 · rate the continuous chain takes.
    expect(1 / -Math.log(1 - (state[ALPHA] as number))).toBeCloseTo(43.4, 1)
    for (const rate of [44100, SAMPLE_RATE, 96000]) {
      const alpha = makeComb({}, rate).inside.state[ALPHA] as number
      expect(ninetyNineAt(alpha), `${rate} Hz`).toBe(Math.floor(GLIDE_SECONDS * rate))
    }
    for (const [from, to] of [
      [57, 69],
      [69, 57],
      [0, 135],
      [45, 46],
    ] as const) {
      comb.values[comb.at('pitch')] = from
      comb.reset()
      comb.run(1)
      const start = state[READ_VALUE] as number
      expect(readStill(state), `reset at ${from}`).toBe(true)
      expect(start, `reset at ${from}`).toBeCloseTo(periodOf(from), 9)
      comb.values[comb.at('pitch')] = to
      const seen: number[] = []
      let rest = 0
      for (let n = 1; n <= SETTLED; n++) {
        comb.run(1)
        seen.push(state[READ_VALUE] as number)
        if (rest === 0 && readStill(state)) rest = n
      }
      const target = state[READ_TARGET] as number
      const share = (n: number) => ((seen[n - 1] as number) - start) / (target - start)
      const where = `${from} → ${to}`
      expect(share(GLIDE - 1), where).toBeLessThan(0.99)
      expect(share(GLIDE), where).toBeGreaterThanOrEqual(0.99)
      expect(rest, where).toBeGreaterThan(0)
      expect(seen.at(-1), where).toBe(target)
      expect(periodOf(to), where).toBeCloseTo(target, 9)
      // Every step towards the target, none past it; the first a corner-free start (the third stage moves by α³ of the way).
      for (let n = 1; n <= SETTLED; n++) expect(share(n), `${where}, frame ${n}`).toBeLessThanOrEqual(1)
      for (let n = 2; n <= SETTLED; n++) expect(share(n), `${where}, frame ${n}`).toBeGreaterThanOrEqual(share(n - 1))
      expect(share(1), where).toBeLessThan(1e-4)
    }
  })

  // Feedback enters the tuning (the ring's pole moves with the loop's loss): at damping 0.9 and 440 Hz, 0.995 → 0.5 moves the read
  // by 0.47 frames, 0.9 → −0.9 by 0.54. The read glides there as for a pitch change.
  it('a change of feedback moves the read on the same glide', () => {
    for (const [before, after] of [
      [0.995, 0.5],
      [0.9, -0.9],
    ] as const) {
      const comb = makeComb({ pitch: 69, damping: 0.9, feedback: before })
      const state = comb.inside.state
      comb.run(1)
      const from = state[READ_VALUE] as number
      comb.values[comb.at('feedback')] = after
      comb.run(1)
      const target = state[READ_TARGET] as number
      expect(Math.abs(target - from), `${before} → ${after}`).toBeGreaterThan(0.4)
      expect(Math.abs((state[READ_VALUE] as number) - from), `${before} → ${after}`).toBeLessThan(0.001)
      for (let n = 1; n < GLIDE; n++) comb.run(1)
      expect(Math.abs((state[READ_VALUE] as number) - target), `${before} → ${after}`).toBeLessThan(0.01 * Math.abs(target - from))
      for (let n = GLIDE; n < SETTLED; n++) comb.run(1)
      expect(state[READ_VALUE]).toBe(target)
    }
  })

  // A pitch that jumps from 20 to 110 and then moves by a vibrato (±0.3 semitone at 6 Hz) re-aims the glide every frame; the read and
  // the pick position's tap stay within the targets they were given.
  it('a glide never overshoots: the read and the pick position’s tap stay within the targets they were given, under a vibrato after a jump and at a jump to a nearer target mid-glide', () => {
    for (const [from, to, depth] of [
      [20, 110, 0.3],
      [20, 132, 0.5],
      [30, 125, 0.3],
    ] as const) {
      for (const frames of [1, 3, MAX_BLOCK_FRAMES]) {
        const comb = makeComb({ feedback: 0.9, position: 0.5, pitch: from })
        const state = comb.inside.state
        const buffer = new Float32Array(MAX_BLOCK_FRAMES)
        comb.buffers[comb.at('pitch')] = buffer
        let lowestRead = Number.POSITIVE_INFINITY
        let lowestTap = Number.POSITIVE_INFINITY
        let n = 0
        while (n < 0.3 * SAMPLE_RATE) {
          for (let i = 0; i < frames; i++, n++) buffer[i] = (n < 0.1 * SAMPLE_RATE ? from : to) + depth * Math.sin((2 * Math.PI * 6 * n) / SAMPLE_RATE)
          comb.run(frames)
          lowestRead = Math.min(lowestRead, state[READ_TARGET] as number)
          lowestTap = Math.min(lowestTap, state[TAP_TARGET] as number)
          const where = `${from} → ${to} ±${depth}, blocks of ${frames}, frame ${n}`
          expect(state[READ_VALUE] as number, where).toBeGreaterThanOrEqual(lowestRead - 1e-9)
          expect(state[TAP_VALUE] as number, where).toBeGreaterThanOrEqual(lowestTap - 1e-9)
        }
      }
    }
    // A jump to 110 and, 2 ms into the glide, to 100: the read heads for 110's period fast, and stops on 100's without passing it.
    const comb = makeComb({ feedback: 0.9, position: 0.5, pitch: 20 })
    const state = comb.inside.state
    comb.run(MAX_BLOCK_FRAMES)
    comb.values[comb.at('pitch')] = 110
    for (let n = 0; n < 96; n++) comb.run(1)
    comb.values[comb.at('pitch')] = 100
    comb.run(1)
    const target = state[READ_TARGET] as number
    expect(readStill(state)).toBe(false)
    for (let n = 0; n < SETTLED; n++) {
      comb.run(1)
      expect(state[READ_VALUE] as number, `frame ${n}`).toBeGreaterThanOrEqual(target)
    }
    expect(state[READ_VALUE]).toBe(target)
  })

  // Random re-aims from a fixed seed, in blocks of 1, 7, 37 and 128: a new pitch anywhere in its range about every 5 ms, a vibrato
  // on it in half the runs (a re-aim every frame), the position going in and out and resets mid-glide now and then. After every
  // block the read lies within the periods given since the last reset and, while the position is in, the tap within its share of
  // them (to an ulp: the node takes a period through `exp2`, the test through `2 **`).
  it('random re-aims, position changes and resets never take the read or the tap outside the targets given since the last reset', () => {
    let seed = 20261217
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
    let checked = 0
    for (const block of [1, 7, 37, MAX_BLOCK_FRAMES]) {
      for (let run = 0; run < 12; run++) {
        let note = random() * 135
        let position = random() < 0.5 ? random() : 0
        const vibrato = random() < 0.5 ? random() : 0
        const comb = makeComb({ feedback: 0.9, damping: 0, pitch: note, position })
        const state = comb.inside.state
        const buffer = new Float32Array(MAX_BLOCK_FRAMES)
        comb.buffers[comb.at('pitch')] = buffer
        let read = [Number.POSITIVE_INFINITY, 0]
        let tap = [Number.POSITIVE_INFINITY, 0]
        for (let n = 0; n < 0.25 * SAMPLE_RATE; ) {
          if (random() < block / 3000) {
            comb.reset()
            read = [Number.POSITIVE_INFINITY, 0]
            tap = [Number.POSITIVE_INFINITY, 0]
          }
          if (random() < block / 1000) position = random() < 0.5 ? random() : 0
          comb.values[comb.at('position')] = position
          const beta = position < 0.5 ? position : 1 - position
          for (let i = 0; i < block; i++, n++) {
            if (random() < 1 / 240) note = random() * 135
            const pitch = Math.fround(note + vibrato * Math.sin((2 * Math.PI * 6 * n) / SAMPLE_RATE))
            buffer[i] = pitch
            const period = periodOf(pitch)
            read = [Math.min(read[0] as number, period), Math.max(read[1] as number, period)]
            if (beta > 0) tap = [Math.min(tap[0] as number, Math.max(1, beta * period)), Math.max(tap[1] as number, Math.max(1, beta * period))]
          }
          comb.run(block)
          const where = `blocks of ${block}, run ${run}, frame ${n}`
          expect(state[READ_VALUE] as number, where).toBeGreaterThanOrEqual((read[0] as number) * (1 - EXP2_ERROR))
          expect(state[READ_VALUE] as number, where).toBeLessThanOrEqual((read[1] as number) * (1 + EXP2_ERROR))
          if (state[POSITION_ON] === 1) {
            expect(state[TAP_VALUE] as number, where).toBeGreaterThanOrEqual((tap[0] as number) * (1 - EXP2_ERROR))
            expect(state[TAP_VALUE] as number, where).toBeLessThanOrEqual((tap[1] as number) * (1 + EXP2_ERROR))
            checked++
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
  }, 60_000)

  // A period that moves inside a stretch and is back by the next one (the review's case): pitch 45, then one buffer of 45 with 57 at
  // frames 1 to 15, then 45 set per block. The read and the tap end where a comb held at 45 throughout has them, exactly; before
  // the fix both stayed at 57's (the read on 218.18 frames for 45's 436.36), since `retune` found the period it had last seen and
  // kept the targets the stretch had set.
  it.each([
    [0, 0],
    [0.2, 0],
    [0, 0.3],
    [0.5, 0.3],
  ])('a period that moves and comes back inside a stretch leaves no target behind (damping %s, position %s)', (damping, position) => {
    const moved = makeComb({ damping, position, pitch: 45 })
    const held = makeComb({ damping, position, pitch: 45 })
    moved.run(MAX_BLOCK_FRAMES)
    held.run(MAX_BLOCK_FRAMES)
    const buffer = new Float32Array(MAX_BLOCK_FRAMES).fill(45)
    for (let i = 1; i < 16; i++) buffer[i] = 57
    moved.buffers[moved.at('pitch')] = buffer
    moved.run(MAX_BLOCK_FRAMES)
    held.run(MAX_BLOCK_FRAMES)
    moved.buffers[moved.at('pitch')] = null
    for (let b = 0; b < 100; b++) {
      moved.run(MAX_BLOCK_FRAMES)
      held.run(MAX_BLOCK_FRAMES)
    }
    const state = moved.inside.state
    if (position > 0) {
      expect(state[TAP_TARGET], 'the tap').toBe(held.inside.state[TAP_TARGET])
      expect(state[TAP_VALUE], 'the tap').toBe(held.inside.state[TAP_VALUE])
    }
    expect(state[READ_TARGET], 'the read').toBe(held.inside.state[READ_TARGET])
    expect(state[READ_VALUE], 'the read').toBe(held.inside.state[READ_VALUE])
    expect(readStill(state)).toBe(true)
  })

  // A re-aim at the target a glide has changes nothing: a buffered Position, or a buffered Feedback at damping 0 (where it does not
  // move the tuning), retunes every 16-frame stretch and re-aims the read at its period, and the read's path is the plain one's.
  it.each([
    ['position', 0.3, 0.1],
    ['feedback', 0.9, 0.05],
  ] as const)('a moving %s (around %s, ±%s) leaves a pitch glide’s path as it is, bit for bit, in blocks of 1, 7 and 128', (id, center, depth) => {
    for (const block of [1, 7, MAX_BLOCK_FRAMES]) {
      const plain = makeComb({ feedback: 0.9, damping: 0, pitch: 45 })
      const moved = makeComb({ feedback: 0.9, damping: 0, pitch: 45, [id]: center })
      const buffer = new Float32Array(MAX_BLOCK_FRAMES)
      moved.buffers[moved.at(id)] = buffer
      plain.run(MAX_BLOCK_FRAMES)
      buffer.fill(center)
      moved.run(MAX_BLOCK_FRAMES)
      plain.values[plain.at('pitch')] = 57
      moved.values[moved.at('pitch')] = 57
      for (let n = 0; n < SETTLED; ) {
        for (let i = 0; i < block; i++) buffer[i] = Math.fround(center + depth * Math.sin((2 * Math.PI * 40 * (n + i)) / SAMPLE_RATE))
        plain.run(block)
        moved.run(block)
        n += block
        expect(moved.inside.state[READ_VALUE], `blocks of ${block}, frame ${n}`).toBe(plain.inside.state[READ_VALUE])
      }
      expect(readStill(moved.inside.state)).toBe(true)
    }
  })

  // The same pitch moves on a buffer (jumps, a jump mid-glide, a vibrato at 5 Hz and one of ±0.3 semitone at 25 Hz) at damping 0,
  // where the tuning takes nothing off the period: the read's targets are the periods frame by frame whatever the blocks, so the
  // comb renders the same, bit for bit.
  it('the same pitch moves on a buffer render the same in blocks of 1, 7, 16, 37 and 128 at damping 0, bit for bit', () => {
    const frames = SAMPLE_RATE / 2
    const pitchAt = (n: number) => (n < 4000 ? 45 : n < 4100 ? 57 : n < 9000 ? 33 : n < 15000 ? 81 : n < 18000 ? 60 + 0.5 * Math.sin((2 * Math.PI * 5 * n) / SAMPLE_RATE) : 57 + 0.3 * Math.sin(n / 300))
    let seed = 11
    const input = Float32Array.from({ length: frames }, () => 0.5 * (((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1))
    const render = (block: number, position: number) => {
      const comb = makeComb({ feedback: 0.95, damping: 0, pitch: 45, position })
      const buffer = new Float32Array(MAX_BLOCK_FRAMES)
      comb.buffers[comb.at('pitch')] = buffer
      const out = new Float32Array(frames - (frames % block))
      for (let n = 0; n < out.length; n += block) {
        for (let i = 0; i < block; i++) {
          buffer[i] = pitchAt(n + i)
          comb.input[i] = input[n + i] as number
        }
        comb.run(block)
        out.set(comb.output.subarray(0, block), n)
      }
      return out
    }
    for (const position of [0, 0.3]) {
      const whole = render(MAX_BLOCK_FRAMES, position)
      for (const block of [1, 7, 16, 37]) {
        const other = render(block, position)
        const frames = Math.min(other.length, whole.length)
        expect(Array.from(other.subarray(0, frames)), `position ${position}, blocks of ${block}`).toEqual(Array.from(whole.subarray(0, frames)))
      }
    }
  }, 60_000)
})

describe('a change of position or feedback does not click: the position’s line always holds what came in, the read glides to the tuning feedback moves', () => {
  // `combStep` (`combJump`'s method: a twin at the new setting throughout, the largest second difference of the two's difference
  // from a stretch before the step for a quarter second), the worst over the four frames of `JUMP_FRAMES`, on a −40 dBFS sine at the
  // note (feedback 0.9). Position at damping 0, set per block and inside a buffer; Feedback at damping 0.9 (where its tuning moves
  // the read most: 0.47 frames at 440 Hz for 0.995 → 0.5, 0.54 for 0.9 → −0.9), by a 10 ms ramp in a buffer, as the engine smooths
  // a set, so the tuning is redone each 16-frame stretch of it. Measured, dBFS, at 30 Hz / 110 Hz / 440 Hz:
  //   position 0 → 0.5         −121.6 / −150.5 / −153.0   (before the first rework: −46.0 / −47.1 / −62.7)
  //   position 0 → 0.2         −110.4 / −94.6 / −71.4     (−46.0 / −54.3 / −67.3)
  //   feedback 0.995 → 0.5     −71.3 / −63.7 / −71.8
  //   feedback 0.5 → 0.995     −92.7 / −77.9 / −73.8
  //   feedback 0.9 → −0.9      −69.3 / −69.2 / −71.1
  //   feedback −0.9 → 0.9      −94.4 / −88.8 / −76.6
  // 440 Hz's −71.4 for position 0 → 0.2 is the method's floor, the two settings' steady difference: no step in it. The feedback
  // figures are the ramp's own: the same to 0.1 dB with the tuning blind to the feedback's size, and with the read taking each
  // stretch's target at once instead of gliding. A feedback stepped, not ramped, steps what the loop writes, and that comes round
  // each period through the lowpass: −11.5 to −42.4 dBFS by this method, the same to 0.1 dB in both of those variants (a gain's
  // step, as in the comb before I5; not held here). Each held 3 dB above what it measures, every one under the step's −60.
  const BOUNDS: Readonly<Record<string, readonly number[]>> = {
    'position 0 → 0.5': [-118, -147, -150],
    'position 0 → 0.2': [-107.4, -91.6, -68.4],
    'feedback 0.995 → 0.5': [-68, -60.7, -68],
    'feedback 0.5 → 0.995': [-89, -74, -70],
    'feedback 0.9 → -0.9': [-66, -66, -68],
    'feedback -0.9 → 0.9': [-91, -85, -73],
  }
  it.each(COMB_STEPS.map((step) => ({ step, name: `${step.id} ${step.before} → ${step.after}` })))('$name at 30, 110 and 440 Hz', ({ step, name }) => {
    step.notes.forEach((hz, i) => expect(combStepWorst(hz, step), `${hz} Hz`).toBeLessThan(BOUNDS[name]?.[i] as number))
  }, 120_000)
})

describe('position: where the string is struck, a feed-forward comb on what enters the loop', () => {
  // Partials 1 to 10 at position 0.5, dB against the same partial at 0 (measured): at 110 Hz the even −121.0 to −84.4, the odd 0.0;
  // at 440 Hz the even −90.1 to −48.7, the odd 0.0; at 1760 Hz (partials 1 to 6) the even −55.9, −36.6, −25.6, the odd 0.0 to −0.2.
  it('at 0.5 takes the even partials down by at least 40 dB at 110 and 440 Hz, 25 dB to the 6th at 1760 Hz, and leaves the odd within 0.5 dB', () => {
    for (const [hz, count, least] of [[110, 10, 40], [440, 10, 40], [1760, 6, 25]] as const) {
      for (let k = 1; k <= count; k++) {
        const db = combPositionDb(hz, k, 0.5)
        if (k % 2 === 0) expect(db, `${hz} Hz, partial ${k}`).toBeLessThan(-least)
        else expect(Math.abs(db), `${hz} Hz, partial ${k}`).toBeLessThan(0.5)
      }
    }
  }, 60_000)

  it('thins every partial with a node at the strike point: at 1/3 the 3rd and the 6th; 0.3 and 0.7 strike the same string', () => {
    for (const k of [3, 6]) expect(combPositionDb(110, k, 1 / 3), `partial ${k}`).toBeLessThan(-40)
    for (const k of [1, 2, 4, 5]) expect(combPositionDb(110, k, 1 / 3), `partial ${k}`).toBeGreaterThan(-6)
    for (let k = 1; k <= 6; k++) expect(combPositionDb(110, k, 0.7)).toBeCloseTo(combPositionDb(110, k, 0.3), 3)
  }, 60_000)

  // Partials 1 to 6 at 110 Hz, dB against position 0 (measured): 0.001 −0.17 each, 0.003 −0.52, 0.01 −1.74 to −1.67, 0.03 −5.3 to
  // −3.1, 0.05 −8.8 to −1.6, 0.1 −10.2 to 0 (the depth whole from there).
  it('fades its notches in near the ends, so the knob has no step at 0: every partial within 0.2 dB at 0.001 and 0.6 dB at 0.003', () => {
    for (let k = 1; k <= 6; k++) {
      expect(Math.abs(combPositionDb(110, k, 0.001)), `partial ${k}`).toBeLessThan(0.2)
      expect(Math.abs(combPositionDb(110, k, 0.003)), `partial ${k}`).toBeLessThan(0.6)
    }
  }, 60_000)
})

describe('rule 3: a buffer that holds still sounds as its value does', () => {
  // Mix, and Feedback at damping 0, run the held loop (`processHeld`); Feedback at damping 0.2 and Damp run `processMoving`, the
  // tuning redone each 16-frame stretch. Each against the plain loop with the value held, on noise, bit for bit.
  it.each([
    ['mix', 0.7, 0.2],
    ['feedback', 0.95, 0],
    ['feedback', 0.95, 0.2],
    ['damping', 0.6, 0.6],
  ] as const)('%s at %s (damping %s)', (id, value, damping) => {
    const held = makeComb({ [id]: value, damping, pitch: 50 })
    const buffered = makeComb({ [id]: value, damping, pitch: 50 })
    buffered.buffers[buffered.at(id)] = new Float32Array(MAX_BLOCK_FRAMES).fill(Math.fround(value))
    held.values[held.at(id)] = Math.fround(value)
    buffered.values[buffered.at(id)] = Math.fround(value)
    let seed = 5
    for (let b = 0; b < 40; b++) {
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) held.input[i] = buffered.input[i] = 0.5 * (((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
      held.run(MAX_BLOCK_FRAMES)
      buffered.run(MAX_BLOCK_FRAMES)
      expect(Array.from(buffered.output), `block ${b}`).toEqual(Array.from(held.output))
    }
  })

  // A buffer that moves, against the plain loop run a frame at a time with the buffer's value set each frame: Mix at damping 0.2 and
  // Feedback at damping 0 take `processHeld` (its `held.frame(i)` read each frame), Feedback with the position in `processMoving`.
  // Both start from the same 0.1 s of noise with the values held, the position's depth at rest; bit for bit.
  it.each([
    ['mix', 0.5, 0.5, 0.2, 0],
    ['feedback', 0.9, 0.09, 0, 0],
    ['feedback', 0.9, 0.09, 0, 0.5],
  ] as const)('%s moving by a sine around %s (±%s), damping %s, position %s, bit for bit with the plain loop a frame at a time', (id, center, depth, damping, position) => {
    const params = { [id]: center, damping, position, pitch: 50 }
    const plain = makeComb(params)
    const buffered = makeComb(params)
    let seed = 7
    const noise = () => 0.5 * (((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
    for (let b = 0; b < 40; b++) {
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) plain.input[i] = buffered.input[i] = noise()
      plain.run(MAX_BLOCK_FRAMES)
      buffered.run(MAX_BLOCK_FRAMES)
    }
    expect(Array.from(buffered.output)).toEqual(Array.from(plain.output))
    const buffer = new Float32Array(MAX_BLOCK_FRAMES)
    buffered.buffers[buffered.at(id)] = buffer
    const expected = new Float32Array(MAX_BLOCK_FRAMES)
    let n = 0
    for (let b = 0; b < 40; b++) {
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++, n++) {
        buffer[i] = Math.fround(center + depth * Math.sin((2 * Math.PI * 30 * n) / SAMPLE_RATE))
        buffered.input[i] = noise()
      }
      buffered.run(MAX_BLOCK_FRAMES)
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) {
        plain.values[plain.at(id)] = buffer[i] as number
        plain.input[0] = buffered.input[i] as number
        plain.run(1)
        expected[i] = plain.output[0] as number
      }
      expect(Array.from(buffered.output), `block ${b}`).toEqual(Array.from(expected))
    }
  })
})

describe('rule 4: the loop guarded', () => {
  const SETTINGS: ReadonlyArray<Readonly<Record<string, number>>> = [
    {},
    { feedback: 0.995, damping: 0, pitch: 100 },
    { feedback: -0.995, position: 0.3, pitch: 30 },
    { feedback: 0.9, damping: 0.9, position: 0.5 },
  ]

  it.each(SETTINGS)('a NaN frame leaves a finite loop: %o', (params) => {
    const comb = makeComb(params)
    let seed = 3
    const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1
    for (let b = 0; b < 20; b++) {
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) comb.input[i] = 0.5 * noise()
      if (b === 10) comb.input[17] = Number.NaN
      comb.run(MAX_BLOCK_FRAMES)
      if (b > 10) expect(comb.output.every(Number.isFinite), `block ${b}`).toBe(true)
    }
    expect(comb.inside.line.every(Number.isFinite)).toBe(true)
    expect(comb.inside.inputLine.every(Number.isFinite)).toBe(true)
    expect(comb.inside.state.every(Number.isFinite)).toBe(true)
  })

  // Step 10 checks this across the nodes; the comb holds it from its own step. At feedback 0.94 on 110 Hz the ring is about 1e-30
  // after ten seconds (0.94 to the 1100th), under 1e-20 and over a float's smallest: there only the flush leaves 0. Without it the
  // first four fail.
  const DECAYING: ReadonlyArray<Readonly<Record<string, number>>> = [
    {},
    { pitch: 45, feedback: 0.94, damping: 0 },
    { pitch: 45, feedback: -0.94, damping: 0 },
    { pitch: 45, feedback: 0.94, damping: 0, position: 0.5 },
    { pitch: 45, feedback: 0.94, damping: 0.5, position: 0.3 },
  ]
  it.each(DECAYING)('one impulse, then silence: after ten seconds no value under 1e-20 but 0 in the line or the lowpass: %o', (params) => {
    const comb = makeComb(params)
    comb.input[0] = 1
    comb.run(MAX_BLOCK_FRAMES)
    comb.input[0] = 0
    for (let b = 1; b < (10 * SAMPLE_RATE) / MAX_BLOCK_FRAMES; b++) comb.run(MAX_BLOCK_FRAMES)
    const tiny = (value: number) => value !== 0 && Math.abs(value) < 1e-20
    expect(comb.inside.line.some(tiny)).toBe(false)
    // The lowpass (`comb.node.ts`'s LOW).
    expect(tiny(comb.inside.state[0] as number)).toBe(false)
  })
})

describe('random modulation of every setting grows no ring (REPORT-i5-comb-dispersion)', () => {
  // 150 random signals from a fixed seed (`combSignals`): a third each at feedback 0.995 and −0.995 (damping 0) and at the defaults,
  // each setting moved with even odds by a square, sine, saw or random step at 2 Hz to 4 kHz, per frame or per block, after a tenth
  // of a second of noise; a ring grows when a later second of its loop is 3 dB louder than second 1, louder than second 0 (the
  // burst's), over +20 dBFS, or when a frame of its output was not finite (`combRingGrowth`). Six seconds each (the analysis took
  // eight: a ring that grows did so by +27 dB a second in its cases), about 4.5 s for the lot. Measured: 0 of 150, here and with the
  // pitch moved in every signal (the loudest second −3.3 dBFS; a later second 1.2 dB under second 0 at the closest). The comb
  // before the cut (its two allpasses in the loop, `dispersion`), on the same signals: 0 at dispersion 0, 11 at dispersion 1, 13
  // with the pitch moved in every signal too, 19 with dispersion moved as well (9, 11 and 16 by "3 dB over second 1" alone, which
  // missed a loop already blown up by second 1). If the plain comb ever grows here, stop and escalate; do not patch (the
  // analysis's tripwire).
  it('0 of 150 grow', () => {
    const definition = requireNodeDefinition('comb')
    const grown = combSignals(150, 20261209).filter((signal) => combRingGrowth(definition, signal, 6).grows)
    expect(grown).toEqual([])
  }, 60_000)
})

describe.runIf(process.env.QUALITY_FIGURES)('the figures', () => {
  // Run: QUALITY_FIGURES=1 npx vitest run tests/quality/comb.quality.test.ts -t 'the figures'
  it('prints the comb’s figures as JSON (I5 step 9)', () => {
    process.stdout.write(`${JSON.stringify(combFigures(), null, 1)}\n`)
  }, 600_000)
})
