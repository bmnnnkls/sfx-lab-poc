# Engine PI, I5 step 1: the figures before

**Question.** What do today's oscillator and filter measure, on the measures I5 will hold them to
([plan](../../active/PLAN-engine-pi-i5-dsp-kit.md), step 1; decision 3)? These are the numbers the later steps are compared with.

**Taken at** `d2c4ea7`, the commit of I5 step 1 (the measures, `tests/harness/quality.ts` and `quality-drive.ts`, and the figures,
`tests/quality/figures.ts`; the engine is `65464a1`'s), 48 kHz, each node rendered alone through its own `process` in blocks of 128
(`quality-drive.ts`). The figures are deterministic: no timing, no randomness but seeded; the machine only matters through the last
bits of `Math.sin` and `Math.cos` (taken on an Apple M3 Pro, Node v24.22.1, under vitest). Raw numbers: [before.json](before.json).

```sh
QUALITY_BEFORE=1 QUALITY_BEFORE_OUT=docs/measurements/engine-pi-i5/before.json npx vitest run tests/quality/before.test.ts
```

The same figures are asserted loosely by `tests/quality/oscillator.quality.test.ts` and `filter.quality.test.ts` (in `npm test`).

## What each figure is

* **Aliasing, in band**: a window of 65536 frames after a settle of 8192, a Blackman-Harris window; the strongest component off the
  harmonic grid between 20 Hz and 16 kHz, against the fundamental, in dB. "Off the grid" is more than five bins (3.7 Hz) from a
  multiple of the fundamental. A component's level is the energy of its main lobe, so it does not depend on where it falls between
  bins. The floor of the figure is the window's own sidelobes at the guard's edge, about −91 dB (a pure sine, or a saw of its
  harmonics, reads −91 to −95).
* **Aliasing, whole band**: the same to the Nyquist frequency (24 kHz). Written down, no floor.
* **Coverage and hidden** (beside each aliasing figure): `coverage` is the share of the 20 Hz to 16 kHz band the figure looked at
  (the rest is within the guard of a harmonic); `hidden` is the level, against the fundamental, of the loudest fold of an ideal 1/k
  series (a naive saw's, k up to 2000) that lands on the grid and so cannot be seen, −∞ (null in the JSON) when none does.
* **What the figure cannot see**: an alias within about five bins of a harmonic (3.7 Hz at 65536 frames) is hidden or under-read: at
  −60 dB an alias 3 bins off reads −81.9, 5 bins −62.1, 6 bins −60.2, from 7 bins on −60.0 (pinned in `quality.test.ts`). And a wave
  whose folds all land on the grid (2000 Hz at 48 kHz) reads clean; `hidden` says it. `aliasingUnderSweep` is the worst window of a
  signal whose fundamental holds still while something else moves (a pulse's width, a sync ratio's resets), in windows of 65536
  frames by default (hop half a window), each window's `hidden` and the worst of them reported beside it; a pitch sweep smears its
  aliases over k times what the fundamental moves in a window and is not measured by it.
* **Harmonics against the ideal**: the level of each harmonic of 110 Hz up to 16 kHz against 2/(πk) (saw), 4/(πk) for odd k (square),
  8/(π²k²) for odd k (triangle), in dB; where the ideal has none (even k) the level against the fundamental. The fitted fundamental is taken
  out of the signal before the others are read, so a harmonic 125 dB under full scale reads within 0.1 dB from C0 to C8 and a pure float32
  sine's harmonics read under −183 dBFS (without it the far sidelobes of the window put a floor of −111 dB at C0).
* **Frequency**: `frequencyOf`, a weighted least-squares fit of a sinusoid whose frequency is searched, from the spectrum's peak.
* **The filter's lines**: the zipper test's sweep (a constant 1 through the 12 dB lowpass at 1 kHz, Q 0.707, the cutoff swept ±2 and ±4
  octaves at 0.5 Hz, per frame, 4 s); the loudest of the 63 multiples of 375 Hz in dBFS, those of 3000 Hz (every eighth, the
  filter's own design rate) apart from the rest.
* **The thump** (BACKLOG X8's probe, never committed before): 20 s of two sines (55 and 220 Hz, peak 0.964) through the filter
  (lowpass, 12 dB, defaults), its cutoff taking a step at the start of every block it is due, every 1 to 40 blocks at random, log-uniform
  between two limits, no ramp. The figure is the output's peak over the input's. Seeds 1 to 3 with the limits at 80 Hz and 12 kHz
  (about 350 steps, the largest fall 6.5 to 6.9 octaves), and seed 1 between 200 Hz and 5 kHz.

## Today's oscillator (naive waves)

| Wave | Frequency | In band | At | Whole band | At | Coverage | Hidden |
|---|---|---|---|---|---|---|---|
| saw | C7, 2093.0 Hz | −24.1 dB | 14 511 Hz | −21.6 dB | 22 883 Hz | 0.997 | none |
| square (width 0.5) | 2000 Hz | −91.5 dB | (the floor) | −91.5 dB | (the floor) | 0.996 | −22.3 dB |
| square | 2000.5 Hz | −24.6 dB | 13 992 Hz | −22.3 dB | 21 993 Hz | 0.997 | none |
| square | C7 | −24.6 dB | 12 420 Hz | −22.3 dB | 20 791 Hz | 0.997 | none |
| triangle | C7 | −49.2 dB | 12 419 Hz | −44.6 dB | 20 791 Hz | 0.997 | none |
| triangle | 2000.5 Hz | −49.2 dB | 13 992 Hz | −44.6 dB | 21 994 Hz | 0.997 | none |

**The 2000 Hz square reads clean and is not.** 48 kHz is 24 frames of a cycle at 2000 Hz, so every fold lands on a harmonic and the
off-grid figure cannot see it. A check of "the pulse at 2 kHz" must not use exactly 2000 Hz at 48 kHz, or its floor is met by any
wave; the rows above use 2000.5 Hz for that. (Under a width sweep or hard sync the wave is not 24-periodic and the figure sees it.)
Today's oscillator has no width and no sync; its square is fixed at 0.5.

Harmonics of 110 Hz up to 16 kHz (145 of them) against the ideal's: the saw and the square within 0.01 dB of it, the triangle within
0.03 dB. The fold is all that is wrong with the naive waves; their harmonics are exact. The even harmonics of the square and of the triangle
(72 of each) are under −132 and −140 dB against the fundamental.

The frequency estimate on the oscillator's sine, C0 (16.35 Hz) to C8 (4186 Hz): the error is 3e-6 cent at worst.

## Today's filter

The lines of the zipper test's sweep, per frame (dBFS):

| Sweep | Multiples of 375 Hz (not of 3000) | Multiples of 3000 Hz (3000 to 21 000 Hz) |
|---|---|---|
| ±2 octaves | −184.2 (at 750 Hz); all under −184 | −80.4 (3000 Hz), −90.3, −96.3, −100.2, −102.7, −104.4, −105.3 |
| ±4 octaves | −184.6 (at 1125 Hz); all under −184 | −77.9 (3000 Hz), −84.6, −88.1, −90.0, −90.6, −91.2, −91.6 |

The 3000 Hz lines are the filter taking a new design every 16 frames (ADR-0005 rule 3), not the evaluation; the zipper test leaves them
out of its −80 dBFS check and so does this table's headline. At ±4 octaves the first one is 2 dB over it.

**The thump** (output peak over input peak; 1 is a filter that adds nothing when its cutoff moves):

| Cutoff steps between | Seed | Steps | Largest fall | Input peak | Output peak | Ratio |
|---|---|---|---|---|---|---|
| 80 Hz and 12 kHz | 1 | 348 | 6.49 octaves | 0.964 | 25.99 | **26.95** |
| 80 Hz and 12 kHz | 2 | 362 | 6.48 | 0.964 | 15.68 | **16.27** |
| 80 Hz and 12 kHz | 3 | 371 | 6.86 | 0.964 | 22.28 | **23.11** |
| 200 Hz and 5 kHz | 1 | 348 | 4.17 | 0.964 | 7.77 | **8.06** |

The ratio is far over BACKLOG X8's 2.9 to 4.2 against 2.0 to 2.5 (about 1.4), which was a random-notes probe of other signals and
limits that was never kept: steps this large and frequent are the harshest case, and the figure is for comparing the filter with its
replacement on the same probe, not with that note. A single step from 8 kHz to 80 Hz after a second on the same input peaks at 0.964 (no
thump): it takes a run of steps to build one, as a run of notes does. Constant cutoffs read 0.54 (80 Hz) and 1.00 (8 kHz).

## The measures against known signals

`tests/harness/quality.test.ts`: against a sine, a naive saw computed in the test (its folded components found from the series, at C7
and two lower notes) and a saw of its harmonics, the measures agree to within 0.5 dB and the frequency to 0.1 cent; the
frequency of a clean sine to 0.001 cent from C0 to C8.

## The kit (steps 2 and 3)

The helpers alone, before any node uses them: the band-limited edges (`src/core/dsp/aa/blep.ts`), the fast sine and tan
(`fast-math.ts`), first-order ADAA on `tanh` (`aa/adaa.ts`) and the halfband oversampler (`aa/halfband.ts`). The waves are built in
the tests from the helper alone (`tests/harness/kit-edges.ts`'s `EdgeWave`: naive frames, an edge list, one `applyEdges` a
block), at the phase 0.123, rendered in blocks of 128, measured as above. Each test holds its figure 3 dB under what it
measured and never under the floor (decision 3); where there is no floor (44.1 kHz, pulses thinner than 0.2 or wider than 0.8)
the figure is recorded and held 3 dB under (the owner's calls of 2026-12-05). Deterministic, taken on the same machine as above.

```sh
npx vitest run src/core/dsp/aa/ src/core/dsp/fast-math.test.ts tests/harness/quality.test.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/fit-fast-math.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/design-halfband.ts
npm run measure -- tests/measure/engine-kit.measure.test.ts
```

### The band-limited edges

A four-point correction (the cubic B-spline's residual, degree 4 for a step and 5 for a corner) with a fixed three-tap filter
for its droop at the top, gain 1 + 2c(1 − cos ω), c = 0.22. The taps are symmetric, (−c, 1 + 2c, −c): every wave comes out two
frames late. The minimum-phase taps of the same gain (one frame late) read the same aliasing and harmonics to 0.01 dB, since
the gain is the same; only the peaks differ (below). Forwards and backwards read the same to 0.01 dB.

At C7 (2093.0 Hz), in the band and over the whole band (dB against the fundamental):

| Wave | 48 kHz in band | At | Whole band | 44.1 kHz in band | At | Whole band |
|---|---|---|---|---|---|---|
| saw, four points | **−54.6** | 14 511 Hz | −33.5 | **−49.0** | 14 798 Hz | −32.7 |
| saw, two points (the textbook polyBLEP, no delay) | −41.3 | 14 511 Hz | −30.2 | −38.1 | 14 798 Hz | −29.4 |
| pulse, width 0.5 | −61.8 | 12 419 Hz | −37.8 | −56.1 | 12 705 Hz | −32.7 |
| pulse, width 0.3 | −57.4 | 14 511 Hz | −32.1 | −51.7 | 14 798 Hz | −32.7 |
| triangle | −86.4 | 12 420 Hz | −60.1 | −79.6 | 12 705 Hz | −53.5 |

At 44.1 kHz the loudest fold of the naive 1/k series that lands within a harmonic's guard is −61.5 dB (`hidden`), a harmonic
past 1000, which the correction takes far under what the figure reads; at 48 kHz none does. The floor of 50 dB holds at 48 kHz;
at 44.1 kHz the saw at C7 misses it by 1 dB and is recorded (no floor there).

**The pulse at 2000.5 Hz across its width** (48 kHz; the plan's pulse tone, off the grid of 48 kHz; forwards and backwards the
same):

| Width | 0.1 | 0.15 | 0.2 | 0.3 | 0.5 | 0.8 | 0.9 |
|---|---|---|---|---|---|---|---|
| In band | −40.7 | −44.0 | −50.4 | −53.2 | −56.7 | −50.4 | −40.7 |
| Whole band | −26.2 | −29.6 | −27.7 | −30.4 | −35.7 | −27.7 | −26.2 |

The loudest fold is at 15 992 Hz but at 0.5 (13 992 Hz): 12 Hz from harmonic 8, which the 65536-frame window reads (16 bins off).
The floor holds from 0.2 to 0.8, with a margin of only 0.41 dB at 0.2 and 0.8 (−50.41 against −50): a change to the edge
correction can trip them. The thin widths are held 3 dB under what they read (BACKLOG X33).

**The harmonics of a 110 Hz saw** against 2/(πk): within ±0.16 dB to 10 kHz and −2.17 dB at 15 950 Hz at 48 kHz (the floors:
±1 dB and −3 dB; c = 0.22 checked again with the symmetric taps, whose gain is the minimum-phase taps'); at 44.1 kHz ±0.20 dB and
−3.10 dB. The figures follow sinc⁴(f/fs)·(1 + 2c(1 − cos ω)) to 0.001 dB; c = 0.24 would put 16 kHz at −1.86 (48 kHz) and −2.77
(44.1 kHz) for 0.27 dB of flatness to 10 kHz.

**Peaks** at 110 Hz over the window (the ideal band-limited saw's sampled peak is about 1.11):

| Wave | Symmetric taps (two frames) | Minimum-phase taps (one frame) |
|---|---|---|
| saw | 1.1085 (44.1 kHz: 1.1080) | 1.2545 |
| pulse, widths 0.1, 0.3, 0.5 | 1.1138 (44.1 kHz: 1.1137) | 1.2605 |
| triangle | 0.9979 | 0.9978 |

### The sine and the tan

* `sinTurn`, sin(2πx) by z·s(z²) on the quarter wave, the minimax fit of the absolute error (a Remez exchange in u = z²,
  `tests/harness/fast-math-fit.ts`): 3.34e-9 at most (−169.5 dBFS), the same at every phase to 2^20 turns. A sine wave made
  with it has its loudest harmonic at −173.8 dBFS (the 7th, at 110, 1000.5 and 2093 Hz alike; the plan asks −120). The first
  coefficients, the interpolant at five Chebyshev points where the exchange in z stopped, read 1.23e-8 (−158.2 dBFS).
* `tanPi`, tan(πx) by x·t(x²)/((½ − x)(½ + x)): a relative error of 3.77e-8 at most, so a cutoff from 20 Hz to 20 kHz lands within
  6.5e-5 cent at 44.1, 48 and 96 kHz (the plan asks a hundredth).

### ADAA and the oversampler

A 5003 Hz sine at +18 dB (a peak of 7.9) at 48 kHz through `tanh`, in the band (dB against the fundamental; `hidden` none):

| | 1× | 2× (the halfband oversampler) | 4× |
|---|---|---|---|
| plain `tanh` | −19.5 (whole −15.3) | −37.2 (whole −33.7) | −71.3 (whole −40.6) |
| first-order ADAA | −29.8 (whole −19.7) | −56.1 (whole −41.6) | −89.5 (whole −40.8) |
| ADAA's gain over plain `tanh` at the same rate | 10.3 dB | 18.95 dB | 18.2 dB |

ADAA through 2× against plain `tanh` at 1×: 36.6 dB (the plan's check: at least 20). At 1× the loudest fold of both is the 7th
harmonic's (35 021 Hz to 12 979 Hz): first-order ADAA's one-frame average is only −9.7 dB there. For reference, not built:
second-order ADAA at 1× read −44.1 dB in float64 (the step's review; BACKLOG X32). At 4× the whole band reads the 5th harmonic
(25 015 Hz, in the halfband's transition at 48 kHz) folded to 22 986 Hz, above the band.

**The halfband** (first stage 13th order, six coefficients; second stage 7th order, three): up, at least 78.2 dB of rejection from
28 kHz and from the mirror of 20 kHz at 44.1 and 48 kHz; down, what lies from 28 kHz folds back at least 78.2 dB down (48 kHz) and
78.3 (44.1 kHz); 4× by the two in series, 78.2 up and 78.3 to 78.6 down. The tests hold each 3 dB under, at −75. Passband flat to 1e-7 dB to 20 kHz. Up and straight down
is an allpass: a 1 kHz sine keeps its level within 0.01 dB, every frequency to 20 kHz within 0.001 dB. Its group delay at the base
rate, declared as latency 0 (ADR-0011 rule 3):

| | 100 Hz to 1 kHz | 10 kHz | 20 kHz |
|---|---|---|---|
| 48 kHz | 2.32 frames | 2.98 | 8.44 |
| 44.1 kHz | 2.32 frames | 3.13 | 13.08 |

So a node that mixes a dry path with an oversampled one runs the dry path through an up and a down of its own (a 50/50 mix of an
impulse and its round trip notches below −60 dB near 9.58 kHz; through the same chains it is flat).

### The kit's cost

µs per 128-frame block, each helper alone (`tests/harness/cpu-kit.ts`), from one run of
`npm run measure -- tests/measure/engine-kit.measure.test.ts` on one machine (Apple M3 Pro, Node v24.22.1, load 2.5 on 12 cores),
the median of five trials. Between processes `kit/adaa-tanh` wanders 4 to 6% (the step's review); the others hold closer. The
allocation probe runs the same cases (`alloc/kit/<name>`): every row reads 0 bytes a block.

| Row | What it runs | µs a block |
|---|---|---|
| `kit/blep-saw` | a saw at C7, an edge every 23 frames, `applyEdges` once a block | 0.48 |
| `kit/sin-turn` | 128 `sinTurnAt` a block | 0.17 |
| `kit/tan-pi` | 128 `tanPiAt` a block, a cutoff swept 20 Hz to 20 kHz | 0.14 |
| `kit/adaa-tanh` | `tanhAdaa` over 128 frames of noise at +18 dB | 2.37 |
| `kit/adaa-tanh-at` | `tanhAdaaAt` frame by frame in a node-like loop, a gain either side | 2.84 |
| `kit/halfband-2x` | the halfband up and down at 2×, no core | 0.67 |
| `kit/halfband-4x` | the same at 4× | 1.89 |
