/*
 * The band-limited step and corner (BLEP and BLAMP; ADR-0011 rule 1): what an oscillator adds around a discontinuity it makes
 * at a fraction of a frame, so the jump of a saw's wrap, a pulse's two edges, a sync reset, or the corner of a triangle,
 * forwards or backwards, does not fold back into the band.
 *
 * **What it is.** A wave with a step of height h at time τ, smoothed by the cubic B-spline (a kernel four frames wide, two
 * each side of the edge) and sampled, is the naive wave plus h·R(n − τ), where R is the kernel's running integral less the
 * step: a polynomial of degree 4 in the edge's fraction for each of the four frames around it. A change of slope (a corner) is
 * the same with the integral taken twice, degree 5. Since the kernel is fixed, a corrected wave is the ideal wave filtered by
 * it: its harmonics fall by the kernel's response, sinc⁴(f/fs) (−2.5 dB at 10 kHz and −6.6 at 16 kHz at 48 kHz), and the
 * images it would fold back fall as 1/f⁴. The droop is put back by a fixed three-tap filter on the corrected wave, whose
 * gain is 1 + 2c(1 − cos ω) with c = `TOP_BOOST`: together within ±0.16 dB of flat to 10 kHz and −2.2 dB at 16 kHz, and
 * the strongest fold of a saw at C7 is −54.6 dB under the fundamental (the plan's decision 4; a two-point correction reads
 * −41.3 there; `blep.test.ts` measures both).
 *
 * **Two frames late.** The four frames around an edge between frames k and k + 1 are k − 1 to k + 2. The caller reports the
 * edge while it renders frame k (from the step its phase takes from k to k + 1), so frame k − 1 is the one already rendered
 * that must still change: the corrected wave is final one frame behind the naive wave. The three taps are symmetric,
 * (−c, 1 + 2c, −c), centred on the frame one behind the last final one, so the output is two frames late in every wave:
 * output frame j is the corrected naive frame j − 2, through the taps on the corrected frames j − 1, j − 2 and j − 3
 * (`TOP_TAPS`). A symmetric filter shifts no phase, so a wave keeps the shape of the ideal band-limited one and peaks where
 * it does (a saw at 110 Hz at 1.11 against 1.25 for the minimum-phase taps of the same gain, which cost a frame less but
 * smear each edge's ringing to one side; the owner's call, 2026-12-05). Two frames at 48 kHz are 42 µs, undeclared
 * (not a `latencySamples`: an oscillator has no input to align).
 *
 * What "late" means at the edges of a block: an edge between the block's last frame and the next block's first (`EDGE_FRAME`
 * equal to the frame count) is reported from the last frame's step, as any other; its corrections land on naive frames that
 * come out in the next block, and the state carries them there, so nothing is lost or cut at a block's end. A sync reset
 * (a step and a corner together, at the fraction of the frame where the node's sync input crosses) is an edge like the
 * others: it comes out two frames after the frame in which the node saw the crossing, as everything else the node renders
 * does, so its resets stay where they belong in its own wave (a master that is itself an oscillator of the kit is two frames
 * late already, so the slave's output sits two frames behind the master's). A wave with no edge of its own, the sine, skips `applyEdges` (its
 * taps would lift its top, which no residual drooped) and must delay itself by the same two frames, holding its last two
 * frames in its state, or a change of waveform jumps two frames and a mix of a sine with another wave of the node moves in
 * phase. A reset of such a wave adds its residuals to its own frames with no taps (`edgeResidualsAt`), so only the reset's
 * top droops.
 *
 * **The shape** (the kit's: nothing boxes). The caller renders its naive wave into its output block, notes each edge it
 * makes in an edge list (a `Float64Array` of records, written out in its loop, no call per edge), then calls `applyEdges`
 * once for the block; the four frames' sums, the three taps' history and the frame held back live in a state array the caller
 * made in `create`. No double crosses a call. The arithmetic is the same whatever the blocks are cut into, so the output is
 * bit for bit the same at blocks of 128, 100, 7 or 1 frames. Nothing feeds back: a NaN in the input leaves the output after
 * three frames and one in an edge after six, and nothing can stay subnormal.
 */

/** Doubles a record of the edge list takes. */
export const EDGE_FIELDS = 4
/**
 * The first frame on the new side of the edge, counted in the block from 0: the edge lies between frame `frame − 1` and
 * frame `frame`, from 1 to the block's frame count (the count itself is an edge between the block's last frame and the next
 * block's first, which a caller reports from its last frame's step). Records are in order of this field.
 */
export const EDGE_FRAME = 0
/**
 * How far before `frame` the edge lies, in frames, 0 to 1: 0 is exactly at `frame` (which the naive wave already has on the
 * new side), 1 exactly at `frame − 1` (which it still has on the old one). For a phase that stepped by `inc` past a point
 * to `q`, it is (q − point) / inc, whatever the sign of `inc`.
 */
export const EDGE_FRACTION = 1
/** The height of the jump, new side less old side (a rising saw's wrap from 1 to −1 is −2). 0 for a corner alone. */
export const EDGE_STEP = 2
/** The change of slope, in value per frame, new less old (a triangle of peak 1 at `inc` turns a frame: ±8·|inc|). 0 for a jump alone. */
export const EDGE_SLOPE = 3

/** Doubles of a state: the naive frame held back, the corrections of the frames −1, 0 and 1 of the next block, the two older corrected frames the taps read. */
export const BLEP_STATE_SIZE = 6

/** The state one wave needs, made in `create` and kept. */
export const createBlepState = (): Float64Array => new Float64Array(BLEP_STATE_SIZE)

/** An edge list for `capacity` edges a block, made in `create` (a pulse makes two a cycle; a cycle is at least two frames). */
export const createEdgeList = (capacity: number): Float64Array => new Float64Array(capacity * EDGE_FIELDS)

/** Back to the state just made: no frame held, nothing pending. Allocates nothing. */
export const resetBlep = (state: Float64Array): void => {
  for (let i = 0; i < 6; i++) state[i] = 0
}

/**
 * c of the top's correction, 1 + 2c(1 − cos ω): with the kernel's sinc⁴ it keeps the harmonics within ±0.16 dB of their level
 * to 10 kHz at 48 kHz and −2.17 dB at 15 950 Hz (0.2135 would make that ±0.13; 0.22 gives a little more at 16 kHz for 0.1 dB
 * more of the top folds). At 44.1 kHz: ±0.20 dB to 10 kHz, −3.10 at 15 950 Hz (`blep.test.ts`).
 */
export const TOP_BOOST = 0.22

/** The side taps, on the corrected frames j − 1 and j − 3 for output frame j, and the centre tap, on j − 2. */
const SIDE = -TOP_BOOST
const CENTRE = 1 + 2 * TOP_BOOST

/**
 * The three taps on the corrected frames j − 1, j − 2 and j − 3 for output frame j (for the tests and the docs): symmetric,
 * centred two frames back, 1 at 0 Hz and 1 + 4c at the Nyquist frequency.
 */
export const TOP_TAPS: readonly [number, number, number] = [SIDE, CENTRE, SIDE]

/** No edge left in the list: a frame no block reaches (a small integer, never `Infinity`, which boxes). */
const NONE = 1 << 30

const THIRD = 1 / 3
const TWO_THIRDS = 2 / 3
const EIGHTH = 1 / 8
const TWELFTH = 1 / 12
const TWENTY_FOURTH = 1 / 24
const FORTIETH = 1 / 40
const HUNDRED_TWENTIETH = 1 / 120
const SEVEN_THIRTIETHS = 7 / 30

/**
 * Band-limits the block in place and puts it two frames late: `signal[0..frames)` holds the caller's naive wave on entry and
 * the corrected wave on return, frame j being the naive frame j − 2 (the previous block's second-last and last for j = 0 and
 * 1) with the corrections of every edge near it, through the top's three taps. `edges` holds `count` records (`EDGE_FIELDS` each) in
 * order of `EDGE_FRAME`, each frame from 1 to `frames`. Allocates nothing.
 */
export const applyEdges = (signal: Float32Array, frames: number, edges: Float64Array, count: number, state: Float64Array): void => {
  let held = state[0] as number
  // The corrections of the frames j − 1, j, j + 1 and j + 2 at step j.
  let w0 = state[1] as number
  let w1 = state[2] as number
  let w2 = state[3] as number
  let w3 = 0
  // The corrected (final) frames j − 2 and j − 3.
  let x2 = state[4] as number
  let x3 = state[5] as number
  let e = 0
  // A whole number of frames, held as one (`| 0`): a local that takes `NONE` on one path and a double read from the list on
  // another can be kept boxed by a lower tier, a heap number per edge.
  let next = NONE
  if (count > 0) next = (edges[0] as number) | 0
  for (let j = 0; j < frames; j++) {
    const naive = signal[j] as number
    // The edges between frames j and j + 1: their four frames are j − 1 to j + 2.
    while (next <= j + 1) {
      const at = e * 4
      const d = edges[at + 1] as number
      const step = edges[at + 2] as number
      const slope = edges[at + 3] as number
      const v = 1 - d
      const d2 = d * d
      const d4 = d2 * d2
      const v2 = v * v
      const v4 = v2 * v2
      // The step's residual: frame j − 1 at d − 2, j at d − 1, j + 1 at d, j + 2 at d + 1 from the edge.
      w0 += step * (d4 * TWENTY_FOURTH) + slope * (d4 * d * HUNDRED_TWENTIETH)
      w1 += step * (0.5 - TWO_THIRDS * v + THIRD * v2 * v - EIGHTH * v4) + slope * (SEVEN_THIRTIETHS - 0.5 * v + THIRD * v2 - TWELFTH * v4 + FORTIETH * v4 * v)
      w2 += step * (-0.5 + TWO_THIRDS * d - THIRD * d2 * d + EIGHTH * d4) + slope * (SEVEN_THIRTIETHS - 0.5 * d + THIRD * d2 - TWELFTH * d4 + FORTIETH * d4 * d)
      w3 += slope * (v4 * v * HUNDRED_TWENTIETH) - step * (v4 * TWENTY_FOURTH)
      e++
      next = NONE
      if (e < count) next = (edges[e * 4] as number) | 0
    }
    const x1 = held + w0
    // The symmetric taps around frame j − 2, the newest final frame j − 1 on one side and j − 3 on the other.
    signal[j] = SIDE * x1 + CENTRE * x2 + SIDE * x3
    x3 = x2
    x2 = x1
    held = naive
    w0 = w1
    w1 = w2
    w2 = w3
    w3 = 0
  }
  state[0] = held
  state[1] = w0
  state[2] = w1
  state[3] = w2
  state[4] = x2
  state[5] = x3
}

/**
 * The four corrections of the edge whose record starts at `edges[at]`, as `applyEdges` sums them before its taps: for the frames
 * `EDGE_FRAME − 2` to `EDGE_FRAME + 1`, into `into[slot]` to `into[slot + 3]`. For a wave that adds them to its own frames with no
 * taps (the oscillator's sine at a reset: its own signal has no droop for the taps to put back, so only the reset's top droops).
 * Only indices cross the call, no double. Allocates nothing. Held equal to `applyEdges`' sums by `blep.test.ts`.
 */
export const edgeResidualsAt = (edges: Float64Array, at: number, into: Float64Array, slot: number): void => {
  const d = edges[at + 1] as number
  const step = edges[at + 2] as number
  const slope = edges[at + 3] as number
  const v = 1 - d
  const d2 = d * d
  const d4 = d2 * d2
  const v2 = v * v
  const v4 = v2 * v2
  into[slot] = step * (d4 * TWENTY_FOURTH) + slope * (d4 * d * HUNDRED_TWENTIETH)
  into[slot + 1] = step * (0.5 - TWO_THIRDS * v + THIRD * v2 * v - EIGHTH * v4) + slope * (SEVEN_THIRTIETHS - 0.5 * v + THIRD * v2 - TWELFTH * v4 + FORTIETH * v4 * v)
  into[slot + 2] = step * (-0.5 + TWO_THIRDS * d - THIRD * d2 * d + EIGHTH * d4) + slope * (SEVEN_THIRTIETHS - 0.5 * d + THIRD * d2 - TWELFTH * d4 + FORTIETH * d4 * d)
  into[slot + 3] = slope * (v4 * v * HUNDRED_TWENTIETH) - step * (v4 * TWENTY_FOURTH)
}
