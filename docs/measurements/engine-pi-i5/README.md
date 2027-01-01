# Engine PI, I5: the DSP kit and the core upgrades

What the oscillator and the filter measure before and after I5's band-limited oscillator, state-variable filter and kit, what the
envelope, the LFO and the comb measure after theirs, what the five nodes cost against I4b's, and the listening checks
([plan](../../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md); the rules are [ADR-0011](../../decisions/adr/0011-anti-aliasing.md) and
[ADR-0005](../../decisions/adr/0005-node-contract.md)). Machine for every timing: Apple M3 Pro (12 cores), Node v24.22.1, 48 kHz,
128-frame blocks; the quality figures are deterministic.

| Path | What it holds |
|---|---|
| This page | Step 1's figures before, the kit (steps 2 and 3), the oscillator (step 5), the filter (step 6), the envelope, the LFO and the comb (steps 7 to 9), denormals (step 10) |
| [before.json](before.json) | Step 1's figures of the naive oscillator and the old filter |
| [step-5-moved-renders.md](step-5-moved-renders.md), [step-6-moved-renders.md](step-6-moved-renders.md), [step-10-moved-renders.md](step-10-moved-renders.md), [step-13-moved-renders.md](step-13-moved-renders.md) | The renders each step moved, against the set before, read by `review-dsp` |
| [listening-1.md](listening-1.md) | The owner's first listening check, after step 6: 33 rows, all fine (2026-12-06) |
| [listening-2.md](listening-2.md) | The owner's second listening check, after the last step: 51 rows, rows 33 and 46 to 51 step 13's, each against the code before it |
| [listening-2-measured.md](listening-2-measured.md) | The second check's 51 rows answered by measurement ("the same" by an audibility model at 100 dB SPL, band levels over time, pitch, stereo relation, loudness, clicks and dropouts; file health): 24 as expected in every check, 3 not as expected by measurement (8, 42, 50; 50 as expected by the owner's call), the rest taste, near a threshold or not measurable from the folder |
| [cost-pass/](cost-pass/README.md) | Step 10, the five nodes against I4b's code (A, B, B, A), the presets that rise and their cause, the allocation probe |
| [worklet/](worklet/README.md) | Step 12, five `steady` runs of the worklet in Chromium |
| `references.json`, `fingerprints/` | The working set of 61 reference renders, retaken at `699f763` (step 13) in the commit after it, which `npm run golden` compares against |

The WAVs the manifest's hashes belong to are in `renders/`, which git ignores. The summary worth comparing against later is in
[reference/baselines.md](../../reference/baselines.md#engine-pi-i5).

## Step 1: the figures before

**Question.** What do today's oscillator and filter measure, on the measures I5 will hold them to
([plan](../../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md), step 1; decision 3)? These are the numbers the later steps are compared with.

**Taken at** `d2c4ea7`, the commit of I5 step 1 (the measures, `tests/harness/quality.ts` and `quality-drive.ts`, and the figures,
`tests/quality/figures.ts`; the engine is `65464a1`'s), 48 kHz, each node rendered alone through its own `process` in blocks of 128
(`quality-drive.ts`). The figures are deterministic: no timing, no randomness but seeded; the machine only matters through the last
bits of `Math.sin` and `Math.cos` (taken on an Apple M3 Pro, Node v24.22.1, under vitest). Raw numbers: [before.json](before.json).

```sh
QUALITY_BEFORE=1 QUALITY_BEFORE_OUT=docs/measurements/engine-pi-i5/before.json npx vitest run tests/quality/before.test.ts
```

The same figures are asserted loosely by `tests/quality/oscillator.quality.test.ts` and `filter.quality.test.ts` (in `npm test`).

### What each figure is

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
* **The thump** (BACKLOG X8's probe, never committed before; X8 is closed by the filter of step 6): 20 s of two sines (55 and 220 Hz, peak 0.964) through the filter
  (lowpass, 12 dB, defaults), its cutoff taking a step at the start of every block it is due, every 1 to 40 blocks at random, log-uniform
  between two limits, no ramp. The figure is the output's peak over the input's. Seeds 1 to 3 with the limits at 80 Hz and 12 kHz
  (about 350 steps, the largest fall 6.5 to 6.9 octaves), and seed 1 between 200 Hz and 5 kHz.

### Today's oscillator (naive waves)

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

### Today's filter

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

### The measures against known signals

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

## The oscillator (step 5)

The band-limited oscillator of the plan's Design (`src/core/dsp/nodes/oscillator.node.ts`): every edge through the kit's
`applyEdges`, two frames late in every wave (the sine delays itself the same two frames), `high` a 2× core through the halfband,
*Lo-fi* the oscillator before I5 bit for bit. Rendered alone through its own `process` in blocks of 128 (`quality-drive.ts`),
deterministic, on the machine above. The figures are asserted by `tests/quality/oscillator.quality.test.ts` (in `npm test`), each
held 3 dB under what it measured and never under its floor (decision 3; ADR-0011 rule 4); the behaviour by
`src/core/dsp/nodes/oscillator.node.test.ts`.

```sh
npx vitest run tests/quality/oscillator.quality.test.ts src/core/dsp/nodes/oscillator.node.test.ts
QUALITY_BEFORE=1 npx vitest run tests/quality/before.test.ts   # step 1's figures again, from Lo-fi: before.json bit for bit
npm run measure -- tests/measure/engine-nodes.measure.test.ts
npm run measure -- tests/measure/engine-modulation.measure.test.ts
npm run measure -- tests/measure/engine-alloc.measure.test.ts
```

### Aliasing

dB against the fundamental, in the band (20 Hz to 16 kHz) and over the whole band; the floor where decision 3 sets one, else
"recorded" (held 3 dB under what it measures: the thin widths, X33; 44.1 kHz; hard sync at *Normal*, X34). A synced saw's
fundamental is the master's (the slave's frequency over the ratio), a sine at that frequency on `sync`. `hidden` (what the grid
hides) is none for every row at 48 kHz but the sync at C7 and 1.5 (−43.8 dB).

| Quality, rate | Wave | In band | Whole band | Floor |
|---|---|---|---|---|
| *Normal*, 48 kHz | saw at C7 | **−54.57** | −33.52 | 50 dB |
| | triangle at C7 | **−86.42** | −60.11 | 50 dB |
| | pulse at 2000.5 Hz, width 0.5 | **−56.67** | −35.68 | 50 dB |
| | pulse, width 0.2 and 0.8 | **−50.41** | −27.65 | 50 dB |
| | pulse, width swept 0.2 to 0.8 (worst window of four) | **−50.15** | −30.95 | 50 dB |
| | pulse, width 0.1 and 0.9 | −40.65 | −26.24 | recorded |
| | saw at C7 synced, ratio 1.5 / 2.7 | −53.04 / −43.33 | −32.24 / −24.14 | recorded |
| | saw at 2000.5 Hz synced, ratio 1.5 / 2.7 | −49.01 / −45.71 | −30.56 / −24.41 | recorded |
| *Normal*, 44.1 kHz | saw at C7 | −48.96 | −32.68 | recorded |
| | triangle at C7 | −79.62 | −53.50 | recorded |
| | pulse, width 0.5 / 0.2 / 0.1 | −51.64 / −58.79 / −41.44 | −39.97 / −31.02 / −29.61 | recorded |
| | pulse, width swept 0.2 to 0.8 | −51.66 | −34.31 | recorded |
| | saw at C7 synced, ratio 1.5 / 2.7 | −47.52 / −38.73 | −34.74 / −23.26 | recorded |
| *High*, 48 kHz | saw at C7 | **−91.29** | −50.28 | 70 dB |
| | triangle at C7 | **−91.30** | −91.30 | 70 dB |
| | pulse, width 0.5 / 0.1 | **−91.32** / **−91.32** | −73.79 / −19.57 | 70 dB |
| | pulse, width swept 0.2 to 0.8 | **−88.40** | −24.27 | 70 dB |
| | saw at C7 synced, ratio 1.5 / 2.7 | **−81.27** / **−80.80** | −49.09 / −25.71 | 70 dB |
| | saw at 2000.5 Hz synced, ratio 1.5 / 2.7 | **−82.39** / **−76.13** | −23.90 / −28.44 | 70 dB |
| *High*, 44.1 kHz | saw at C7 | **−86.00** | −47.96 | 70 dB, asserted (44.1 kHz is recorded) |
| | pulse, width swept 0.2 to 0.8 | **−89.17** | −73.64 | 70 dB, asserted (44.1 kHz is recorded) |

The two *High* rows at 44.1 kHz are held by the test to 70 dB as well as 3 dB under their figure, though the owner's call
(2026-12-05) records 44.1 kHz rather than flooring it: the test gives them `HIGH_FLOOR`, and both measure 16 dB and more under it.

At *High* the whole band of a thin or swept pulse reads −20 to −24 dB: harmonics between 24 and 28 kHz at the 2× rate fold into
20 to 24 kHz through the halfband's transition, above the band and not held (decision 3). **Hard sync misses 50 dB at *Normal***
(the owner's call of 2026-12-05, X34): the master's fundamental, the figure's reference, is about 9 dB under the synced wave's loudest
harmonic at ratio 2.7, and a synced saw built in the test from the kit alone, its resets at the master's exact wraps, reads the same
within 0.27 dB (−43.41 against −43.33 at C7 and 2.7; −45.81 against −45.71 at 2000.5 Hz).

### Harmonics, the sine, the pitch

* The harmonics of a 110 Hz saw against 2/(πk): within **±0.159 dB** to 10 kHz (90 harmonics), **−2.17 dB** at 15 950 Hz (the floors
  ±1 dB and −3 dB): the kit's figures, the node adds nothing.
* The sine's loudest harmonic: **−172 dBFS** at 110 Hz (floor −120; the test holds 1000.5 Hz and C7 under −120 too).
* The pitch from C0 to C8, `frequencyOf` on the sine: **8e-6 cent** at worst (floor 0.01).
* The peaks at *High* are higher than at *Normal* (recorded, the owner's call of 2026-12-05; BACKLOG X35): the halfband's phase
  moves the harmonics against each other, while their levels stay right (within +0.15 dB of 1/k). A saw at 110 Hz peaks at 1.108
  at *Normal* and 1.420 at *High*, a saw at C7 1.016 and 1.315, a pulse 1.114 and 1.43 to 1.45, and 1.585 on a change of wave
  (the review's figures).

### Behaviour (oscillator.node.test.ts)

Two frames late: a sine's frame n + 2 is sin(2πnf/rate) within 1e-7, a saw's 2·phase − 1 within 1e-6 wherever no edge lies within
two frames; bit for bit at blocks of 128, 100, 7 and 1, every wave; under a buffer that holds its values within 1e-6 of the same
wave without one. `fm` at 1 doubles the frequency on every note C0 to C8 within 0.05 cent (zero crossings), with and without a
buffer; through 0 (−1.45, a net −100 Hz) it runs backwards for 10 s and stays finite, the sine and *Lo-fi* within ±1 and the
corrected waves within their forward peak (the owner's wording, 2026-12-05; the forward peak a render from rest reaches is the
start's 1.22, the band-limited saw's own 1.11). Recorded, not held: synced while it runs backwards, a corrected wave goes past its
forward peak, the triangle to 1.215 at *Normal* and 1.277 at *High* (the review's figures; here, −1.45 on `fm` and a sine of 37 to
300 Hz on `sync`, 1.216 and 1.27 to 1.31 over the whole render, 1.05 to 1.08 and 1.17 to 1.31 after its first block), a pulse
synced at 300 Hz to 1.34 at *Normal*. `pm`: a ramp of one turn over 480 frames is one cycle (the wave after it is the wave without
it, within 1e-4), a constant quarter turn a cosine, and a phasor of 0.0125 turn a frame on a 480 Hz sine plays 1080 Hz at *Normal*
and at *High* (0.0785 at most from a 1080 Hz sine, the input's one frame; before rework round 1 *High* stepped the phasor's wraps up
through the half turn: 0.75, 238 frames over 0.2 in 64 blocks). A sync rise at a fraction 0.1, 0.37, 0.5 or 0.9 of a frame lands
there, within 1e-5 of a frame's phase, a frame after the frame it is seen in, two frames late; with `sync` wired and silent a sine is
the plain sine (within 6e-13; before rework round 1 it went through the top's taps, +2.44 dB at 10 kHz). *note* restarts at `phase`
at a new `TRIGGER`, at its block's first frame (a sine too, band-limited, its residuals added with no taps: its restart block peaks
as its neighbours do at 1, 5 and 10 kHz, 0.9986, and is the restarted sine within 3e-8 from its fourth frame, where it peaked at
1.324 at 10 kHz before); *free* and a node outside a voice run on. Two oscillators at 137.5 and 275 Hz start in the same relation in
each of eight lanes (within 1e-6 of a turn), the lanes at their own time offsets. A change of wave at a block's start is
band-limited: no frame-to-frame step over 0.6 of the jump (2.69 for a saw to a pulse without the correction). *Lo-fi*: the old
oscillator's tests against its arithmetic, bit for bit, `fm` now a share of the frequency; and `QUALITY_BEFORE=1` gives step 1's
`before.json` again, oscillator and filter, bit for bit.

### Cost

µs per 128-frame block, one run of each runner (native runner, Node v24.22.1, Apple M3 Pro; load 3.9 / 3.2 / 3.1 before the node
runner, 4.2 / 3.3 / 3.2 before the modulation runner, on 12 cores). The node runner's oscillator plays its default, a 220 Hz sine.

| Row | µs a block | Against |
|---|---|---|
| `node/oscillator` (plain: the sine at 220 Hz) | **0.27** | the plan's 2.5; I4b's naive oscillator 1.17 |
| `node/oscillator/fm` (a 220 Hz sine on `fm`, ±0.25 of the frequency) | 0.75 | I4b 1.31 (Hz then) |
| `node/oscillator/pm` (the same sine on `pm`, ±0.25 turn) | 0.81 | |
| `node/oscillator/sync` (the same sine on `sync`: a reset a cycle) | 1.40 | |
| `node/oscillator/high` (the plain sine at 2×) | 1.71 | |
| `modulation/oscillator/pitch` (under a curve; constant 0.27) | 1.45 (×5.33) | I4b 2.3 (×1.97 of 1.17) |
| `modulation/oscillator/detune` | 1.45 (×5.34) | |
| `modulation/oscillator/width` | 0.90 (×3.33) | |
| `modulation/oscillator/phase` | 0.85 (×3.12) | |
| `route/oscillator/pitch` (an LFO routed; its constant twin 1.27) | 5.15 (×4.06) | I4b 5.87 |
| `route/oscillator/detune` (constant 1.27) | 5.16 (×4.07) | |
| `route/oscillator/width` (a pulse at 880 Hz; constant 1.61) | 5.80 (×3.60) | |

The ratios are over a plain row that costs a fifth of I4b's, not more work than before under a curve: a pitch under a curve costs
1.45 µs where I4b's cost 2.3. A curve on `phase`, which is read only at a start, still takes the varying path (0.85 against 0.27).

**The plain row is a sine**, which has no edge: it fell from 0.98 to 0.27 µs. **The waves with edges rose** (the performance
review's figures, one A/B under a load of 2 to 4.5): a saw 0.17 → 0.43 µs, a pulse 0.21–0.25 → 0.54–0.69, a triangle 0.18 → 0.54, a
saw with a routed detune 1.12 → 2.17. The cause is the edge correction: `applyEdges` over every block, the varying path's per-frame
loop, and `crossings` per frame. The presets, per voice: the flagship 11.70 → 15.55 µs (+33%, well under the 40 µs budget; 4 lanes
46.3 → 62.1, 8 lanes 91.7 → 123.4), the drums 6.6 → 8.5 (their pulse "metal" oscillators, `tech-house/modules.ts` ≈ 102), unison-7
6.3 → 7.9, the pad 7.3 → 8.3.

### Allocation

The probe once (`engine-alloc`): **0 bytes a block** for `node/oscillator`, `node/oscillator/curve`, `node/oscillator/fm`, `/pm`,
`/sync` and `/high` (the last three new, before the kit's rows, which stay last and read 0). Scene rows against I4b's final runs
(run-1 / run-2): the same to the hundredth but *steal* 1.81 (0.74 / 0.85; the flagship's voice, whose second oscillator is a
pulse with its width routed since this step), *switch-bypass* 1.49 (0.87), *arrangement* 1.58 (4.42 / 4.97), *arp* 0.34 (1.71) and
*live-arp* 0.67 (0.87 / 0.84). Not traced to a site (one run, no `ALLOC_SITES`).

**Rework round 1** traced it (`ALLOC_SITES=1`, one run before the fix and one after). The start of a voice ran `begin`, a method
called only at a start, at the interpreter's tier, where its doubles box: 5.6 B/block of *steal*'s sampled 8, 6.3 of *live-arp*'s.
The start's arithmetic moved into `starts`, and a change of wave's into `waveChange`, both called every block and kept to typed-array
slots, and `applyEdges` holds its next edge's frame as a whole number. Rows, before → after: *steal* 1.81 → **0.85** (I4b 0.74 /
0.85), *arp* 2.05 → **0.00** (I4b 1.71), *live-arp* 0.67 → 0.67 (its sites now the live notes' `identify` and `removeHeld`),
*live-arp-held* 0 → 0, *routing* 0 → 0; every `node/oscillator` row 0. No site names the oscillator's start any more. *switch-bypass*
read 0.00 before and 1.49 after (its sites `resetRuns` in `switch.ts`; 1.49 in step 5's first run too). In *Drop* (row 5.14 in both
runs) the site report puts 16.8 B/block on `applyEdges` after and the same 16.8 B/block (48 344 bytes) on `formulaPerFrame` before:
the same samples under another stack, not the edge correction's own (it works on typed arrays only).

### Renders

The list of every render against I4b's set is [step-5-moved-renders.md](step-5-moved-renders.md): 10 identical (every render with
no oscillator), 42 moved within the golden check, 9 beyond it on purpose, among them the *FM bell* at 1.2 dB in one band at its
first frame, from the sine's two frames of delay, not from the rewire, and *Drops* at 1.3 dB, its `fm` now a share of the bent
frequency: both accepted by the owner (2026-12-05) with their causes recorded there. Rework round 1 moved no render.

## The filter (step 6)

The state-variable filter of the plan's Design (`src/core/dsp/nodes/filter.node.ts`): Simper's trapezoidal structure for all eight
modes, with the mixing coefficients that make each one the cookbook biquad's shape, two in a row at 24 dB on the same coefficients;
g = tan(π·cutoff / rate) through `tanPiAt` and one division, every frame under a buffer; `res` (Q = 0.5 / (1 − res)) self-oscillating
at 1 in the lowpass, the highpass and the bandpass inside a bounded loop that over 0.95 takes back only what the knob adds there (never
quieter than at 0.95), the other five modes stopping at Q 50 (`res` 0.99); the drive, `tanh(g·x) / g` with g = 2^(6·drive) − 1 through first-order ADAA, before the filter; `high`
the drive and the filter at 2× through the halfband. Rendered alone through its own `process` in blocks of 128 (`quality-drive.ts`),
deterministic, on the machine above. The figures are asserted by `tests/quality/filter.quality.test.ts` (in `npm test`), the
behaviour by `filter.modes.test.ts`, `derives.test.ts`, `sync.test.ts`, `effects-tails.test.ts`, `sleep.test.ts` and
`zipper.test.ts`.

```sh
npx vitest run tests/quality/filter.quality.test.ts
QUALITY_FIGURES=1 npx vitest run tests/quality/filter.quality.test.ts -t 'the figures'   # every figure below, as JSON
npm run measure -- tests/measure/engine-nodes.measure.test.ts
npm run measure -- tests/measure/engine-modulation.measure.test.ts
npm run measure -- tests/measure/engine-alloc.measure.test.ts
```

From this step `QUALITY_BEFORE=1`'s filter half measures this filter: the biquad of step 1's figures is gone, so `before.json`'s
filter figures are not reproduced any more (its oscillator figures still are, from *Lo-fi*).

### At rest: the biquad's response

Each mode's impulse response against `designBiquadInto` at the same cutoff, Q and gain, its level at 31 frequencies (20 Hz to
20 kHz, three to the octave): cutoffs 100 Hz, 1 kHz and 10 kHz; `res` 0, 0.3, 0.75 and 0.95 (Q 0.5, 0.71, 2, 10); gains −12 and
+12 dB for the peak and the shelves; 12 and 24 dB. The largest difference where the biquad is above −60 dB (below it, the filter is
too: at most −60.1 dB):

| Mode | Largest difference | Where |
|---|---|---|
| lowpass | 3.2e-4 dB | 1 kHz, `res` 0.95, 24 dB, at 3991 Hz |
| highpass | 6.1e-4 dB | 1 kHz, `res` 0.95, 24 dB, at 200 Hz |
| bandpass | 1.2e-4 dB | 10 kHz, `res` 0.75, 24 dB, at 796 Hz |
| notch | 2.5e-4 dB | 100 Hz, `res` 0.95, 24 dB, at 100 Hz |
| peak | 1.8e-5 dB | 100 Hz, `res` 0.95, +12 dB, 24 dB, at 80 Hz |
| low shelf | 1.3e-3 dB | 10 kHz, `res` 0.95, +12 dB, 24 dB, at 12.6 kHz |
| high shelf | 4.9e-4 dB | 10 kHz, `res` 0.95, −12 dB, 24 dB, at 12.6 kHz |
| all-pass | 3.7e-7 dB | 1 kHz, `res` 0.3, 12 dB, at 12.6 kHz |

The check holds 0.1 dB (the shelves 0.5, and 0.1 as measured): the two are the same analog shape through the same transform, so what
is left is rounding and the float32 output. A static filter of the content renders within 2.9e-7 of the biquad's
([the list](step-6-moved-renders.md)).

### A moving cutoff

* **The lines** (the zipper test's sweep through the 12 dB lowpass at 1 kHz, ±2 and ±4 octaves at 0.5 Hz, per frame, on a 1125 Hz
  sine, read beside the tone): every multiple of 375 Hz under **−174.2 dBFS**, those of 3000 Hz under **−193.9** (−77.9 to −80.4
  before, on a constant: the 16-frame stretches are gone). A constant comes out of this structure the same 1 at any cutoff (−194.6 dB
  per frame and with the cutoff held per block alike), so it cannot hear a zipper; the tone's sidebands can. The same sweep with the
  cutoff held per block reads **−64.3** and **−64.5** (the test holds it above −70: it hears the zipper), and held per 16 frames at
  each stretch's last frame, the cadence before this step, −89.1 and −85.5 beside the tone: on this structure that cadence would also
  pass −80, so the test holds the per-frame figures 3 dB under what they measure. `zipper.test.ts` sweeps the same tone through a route.
* **The thump** (the random-notes probe, the output's peak over the input's; check 1.1): **1.038, 1.032, 1.039** (seeds 1 to 3, 80 Hz
  to 12 kHz) and **1.026** (200 Hz to 5 kHz), where the biquad read 26.95, 16.27, 23.11 and 8.06; 1.057 at 24 dB; 1.607 at `res`
  0.75, under the lowpass's own peak gain at Q 2 held still (2.07).
* **An audio-rate cutoff** (a 5 kHz sine moving it ±4 octaves around 1 kHz, `res` 0.9; the check: finite and under +12 dBFS): at its
  defaults (12 dB, a gain of 0), a 1 kHz sine at 0 dBFS peaks at **+5.31 dBFS** at worst (the lowpass; the highpass +3.42, the
  all-pass +3.08, the notch +1.68, the bandpass −12.87, the peak and the shelves 0.00, their input), the thump's two sines at
  −0.16; at `high` +4.54 at worst. At 24 dB, and a peak or a shelf at +12 dB, the check names no bound; the test holds each to the
  peak the same filter reaches held still at the worst of 33 cutoffs over the range (a 1 kHz sine at 0 dBFS at the peak of Q 5 twice
  is +28 dBFS), and the moved one stays under it.
* **Full-scale noise** under the same moving cutoff stays finite, but +12 dBFS is no bound for it: the filter held still at Q 5 rings
  its peaks up to +11.3 dBFS (lowpass) and +11.6 (highpass). The test holds the moved filter within 3 dB of the still one at the same
  quality (the worst of 33 cutoffs):

  | Mode | Moved, *Normal* | Still, *Normal* | Moved, *High* | Still, *High* |
  |---|---|---|---|---|
  | lowpass | +12.07 | +11.31 | +12.95 | +12.77 |
  | highpass | **+13.85** | +11.60 | **+14.53** | +12.31 |
  | bandpass | −2.15 | −2.63 | −1.08 | −0.99 |
  | notch | +4.46 | +3.06 | +6.97 | +7.15 |
  | peak, shelves (0 dB) | 0.00 | 0.00 | +6.58 | +6.58 |
  | all-pass | +7.67 | +5.90 | +8.42 | +7.68 |

  The most a moving cutoff adds is the highpass's 2.25 dB at *Normal* (2.22 at *High*). At *High* the halfband's round trip itself
  puts full-scale white noise's peaks at +6.6 dBFS (the peak and the shelves at 0 dB pass their input).

### Self-oscillation at `res` 1

The owner's call (2026-12-05): at `res` 1 the lowpass, the highpass and the bandpass self-oscillate, the bandpass at the lowpass's
level; the notch, the peak, the all-pass and the shelves stop at Q 50 (`res` 0.99), so any `res` above 0.99 reads as 0.99 for them:
linear, the biquad's response at Q 50, with a ring that ends (`designRing`), so they sleep. Before the call the bandpass was silent at
`res` 1 (its mix is k·band, k = 0 there), the notch, the peak and the all-pass passed their input bit for bit, and a low shelf at
+24 dB rang at +17.4 dBFS, tuned to cutoff/√A.

One impulse of 1, the tone from 1 s on (`frequencyOf`, peak dBFS), 12 dB / 24 dB (rework round 2; round 1's 24 dB read −0.82 to
−3.86, both sections bounded):

| Cutoff | Cents (all three, both qualities) | Lowpass, *Normal* | Highpass, *Normal* | Bandpass, *Normal* | Lowpass, *High* | Bandpass, *High* |
|---|---|---|---|---|---|---|
| 100 Hz | 6.6e-5 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 |
| 440 Hz | 6.5e-5 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 | −6.02 / −6.02 |
| 1 kHz | 6.4e-5 | −6.04 / −6.05 | −6.04 / −6.04 | −6.04 / −6.04 | −6.03 / −6.03 | −6.03 / −6.03 |
| 4 kHz | 4.5e-5 | −6.32 / −6.32 | −6.32 / −6.33 | −6.32 / −6.34 | −6.24 / −6.30 | −6.24 / −6.37 |
| 8 kHz | 5.3e-5 | −8.51 / −7.28 | −8.51 / −7.27 | −7.27 / −7.27 | −6.36 / −7.55 | −7.14 / −7.46 |

(The highpass at *High*: −6.02 to −6.36 at 12 dB, −6.02 to −7.31 at 24 dB.) The check: within ±5 cents, between −12 and 0 dBFS
(the test also holds 0.01 cent, and −10 to −5 dBFS as measured: the analysis's hold, tighter than 3 dB around −8.51 to −6.02), in all
three modes, both slopes, both qualities. With no damping the loop turns its state by the cutoff's angle each frame and keeps
ic1eq² + ic2eq², so the ring is a sine at the cutoff to `tanPi`'s accuracy. A ring under its target (the louder of 0.5 and the input's
level, a peak follower falling by e a second; the node's input after the drive, at 24 dB too) grows by a gain on that state, which scales the rotation without turning it, so the
pitch is exact while it grows; over its ceiling the loop is damped back towards Q 10 (below). The highpass at 1 is x − low, so it rings
at the low's level; the bandpass's share of the band reaches 1 at `res` 1 (below). At 24 dB only the second section rings; the first
is a linear filter at Q 10 over 0.95 (the owner, 2026-12-06). An impulse of +24 dBFS rings finite: peak +23.9 dBFS at 12 dB, falling
with the remembered level (+15.4 in the second second, +6.7 in the third), and at 24 dB +25.1, then +15.4 and +6.7 as at 12 dB (the
first section's passband in the ceiling's room for the input now: +1.2 dB over the impulse). Before the step's review the 24 dB ring
took its target from its own input, the first section's output at Q 10, and read +11.3 here; but after a −6 dBFS sine at the cutoff
(440 Hz, 0.5 s) it rang at +9.8, +5.4, +1.0, −3.3 dBFS per 0.5 s where 12 dB reads −6.0 (+11.8 dBFS 1 s after a −1 dBFS note). The
target now follows the node's input at both slopes: from 0.5 s after the sine stops, −5.40 then −6.02 dBFS at 24 dB (−5.96 then −6.02
at 12 dB), and −6.02 1 s after the note, in all three modes (the test holds 3 dB either side). 12 dB renders bit for bit as before. From digital silence it is silent, at both slopes and qualities, with the drive in or out. At `res` 1 the three
declare the 30 s cap as their tail, so they neither sleep nor go forward dormant; the other five declare their ring at Q 50 and sleep
(`effects-tails.test.ts`, `sleep.test.ts`). At `res` 1 those five render what 0.99 does, bit for bit, and are the biquad's response at
Q 50 within 0.1 dB at the 31 frequencies (cutoffs 100 Hz, 1 kHz and 10 kHz, both slopes; read on 4 s of impulse response, since at Q 50
the slowest ring still holds 0.14 dB of its response after 2 s).

The followers (the input's level remembered and now, and the ring's held peak) run only in the bounded loop; entering it from another
path they start from 0 (S1 of the review: a +12 dBFS sine at `res` 1 for 0.5 s, `res` 0.9 for 3.5 s, then `res` 1 and an impulse of
0.01 rang at +7.7 dBFS on the frozen level before the step's first rework; now −6.02, as a filter made then). They are flushed under
1e-20 (ADR-0005 rule 4).

### The top of `res`: never quieter than at 0.95

**Rework round 2** (the step's last), built from an analysis of round 1's bound
(its report and models: the coordinator's scratch, `bound-analysis/`; its recommendation, variant N3, is what the node now does).
Round 1 held the ring over 0.95 under a ceiling of `headroom · target` that fell to the input's level at `res` 1 (the headroom
`1 + 72000 · (1 − res)³`) and grew it at 1 by negative damping. That made more resonance quieter on anything with a partial at the
cutoff (the linear filter at 0.95 is already 20 dB, at 24 dB 40 dB, louder there than the input), engaged the bound at ordinary levels
frame by frame (intermodulation at −18 dBc on two tones at −18 dBFS), and scooped the ring's pitch as it started (−56 cents).

Now, in the lowpass, the highpass and the bandpass, on every frame whose `res` is over **0.95** (Q 10): while the ring in the loop
(ic1eq² + ic2eq², from the frame before) is under a ceiling, the filter is the linear one at the knob's setting; the ceiling is the
node's input level remembered (after the drive) or −6 dBFS, whichever is louder, plus the bounded section's input level now
(`NOW_SECONDS` 0.1). Over it the loop's damping slides back towards **Q 10**, whole at twice the ceiling (+6 dB, `KNEE` 3), **and never further**: over 0.95 the filter is never less
resonant, nor quieter, than at 0.95, and the slide's reach is 0 at 0.95 itself, so there is no step there. At `res` exactly 1 a ring
under its target grows by a gain on the state (`GROWTH` 0.25 per radian, 13.6 dB a cycle when far under), only while the held peak
of the ring's energy is under the ceiling. At 24 dB only the second section is bounded; the first stays linear at Q 10 over 0.95. The
highpass mixes with the damping the loop has (round 1's `−k` leaked the band into the stopband while it damped). At 0.95 and under, the
filter is the biquad (the 31 frequencies), bit for bit the linear loop's arithmetic even inside the bounded one (the test: a block whose
last frame crosses 0.95 renders its frames before the crossing as the linear filter, at both qualities). The three new constants are the
analysis's; `TARGET_MIN` 0.5 and `RELEASE_SECONDS` 1 are round 1's.

**The owner's three calls** (2026-12-06, on the analysis): above 0.95 the filter is **never quieter than at 0.95**, in place of "pulled
down to the input's level" (a loud input with a partial at the cutoff sounds as at 0.95 until it decays; the ring left after it stops is
level with it or about −6 dBFS, as decision 15 says); at 24 dB **only the second section is bounded** (two bounded sections ring at
+14 dBFS); and about **−30 dBc of intermodulation** on a loud chord at 0.98 is kept as character (none under about −30 dBFS a tone).

The figures, the analysis's model (float64, `Math.tan`) beside the node (rendered, float32 out, `tanPi`), and round 1's node; the node's
are what `filter.quality.test.ts` holds, each by decision 3's ratchet (3 dB from what was measured) or the analysis's own hold where that
is the stricter, the test's comment saying which:

| Figure | Round 1 | Model | **Node** | Held |
|---|---|---|---|---|
| Two tones, 440 + 523 Hz at −18 dBFS each, lowpass at 470: products at 357 / 606 Hz against the louder tone, `res` 0.97 / 0.98 / 0.99 / 1 (dBc) | −171 / −18.0 / −14.7 / −12.5 | −34.2 / −30.4 / −27.7 / −25.6 | **−34.1 / −30.3 / −27.6 / −25.6** | measured + 3 |
| The same at −30 dBFS each, 0.96 to 0.99 | | −171 | **−171.0 to −172.6** (at 1: −40.9, the whistle) | < −100 |
| −12 dBFS saw, cutoff swept 150 Hz to 4.5 kHz, 12 dB: peak at 0.95 → 0.97 → 0.99 → 1 (dBFS) | +0.3 → +3.5 → −2.8 → −3.0 | +0.3 → +2.2 → +3.2 → +3.4 | **+0.3 → +2.2 → +3.2 → +3.4** | no fall over 0.3 dB |
| the same, 24 dB: RMS at 0.96 → 0.99; peak at 0.97 against 0.95 | +4.3 → −4.1; | +2.9 → +3.7; 0.0 dB | **+2.9 → +3.4; 0.0 dB** (+3.7 before the review's change) | ≥ 0; within 0.5 dB |
| RMS from one step of `res` to the next, 0.95 to 1 (the four series below, lowpass, highpass and bandpass, both slopes), largest fall | 4.8 dB (the analysis's 192 series) | 0.00 dB | **0.00 dB** (and none along the route) | ≥ −0.3 dB |
| the same series, peak against 0.95's | | at most +6.2 dB | **at most +5.5 dB** (the highpass's saw); the bandpass its share's rise (4 dB per 0.01, 20 dB at 1) and at most +6.75 dB more (its 24 dB saw at 1) | ≤ 0.95's + 8 dB, or 0 dBFS; the bandpass ≤ 0.95's + the rise + 9.75 dB, or 0 dBFS |
| Sustained full-scale 110 Hz saw at its 10th harmonic, `res` 1 against 0.95 (peak, dBFS) | +4.5 against +8.6 | +12.8 | **+12.79 against +8.58** (+4.2 dB) | ≤ 0.95's + 6 dB |
| Onset: `res` 1, impulse of 0.01, cents against the cutoff in the first six 4-cycle windows, 110 / 440 Hz | −56, −19 … | 0.0 | **within 0.013** | ±1 cent |
| the same, cycles to within 1 dB of the level | 5 | 5 | **5 / 5** | ≤ 8 |
| The whistle under a full-scale 110 Hz sine, cutoff 1100 Hz, `res` 1: pitch / level / the input's 3rd harmonic | +13.6 c / −5.4 dBFS / −30.1 dBc | 0.00 c / +0.4 / −91 (cutoff 1045) | **+0.002 c / +0.39 dBFS / −98.7 dBc** | ±2 c; −2.6 to +3 dBFS; measured + 3 |
| The ring after a loud hit (a full-scale 1 kHz sine for 100 ms, cutoff 1 kHz, `res` 0.99), peak 30 to 100 ms after | −15.3 dBFS | −6.1 | **−6.09** (linear at 0.99: +17.6; at 0.95: −83) | measured − 3 |
| Bandpass, a −60 dBFS sine at the cutoff: gain at 0.9501 / 0.96, then per 0.01 to 0.99 (dB) | +0.2 / +10.4, +6.9, +6.5, +8.3 | +0.1 / +5.9, +6.5, +7.6, +10.0 | **+0.06 / +5.94, +6.50, +7.52, +10.02** | < 0.3 / 4 to 7; 5 to 11 |
| the same two octaves above the cutoff, per 0.01 | +8.4, +4.4, +3.0, +2.3 | +4.0 | **+4.00** throughout | 4.0 ± 0.2 |
| Small signals over the bound (an impulse of 0.01 at 0.97 and 0.99) against the biquad, 31 frequencies | within 0.1 dB | exact | **within 3.6e-4 dB** (24 dB: the biquad at Q 10 times the biquad at Q) | 0.1 dB |
| A route of `res` 0.9 → 1 → 0.9 in 6, 2 and 0.2 s on two sines: largest second difference in 5 ms against its neighbours | | 1.00 to 1.07; bandpass 2.96 | **1.00 to 1.01; bandpass 2.94 to 2.97 (12 dB), 1.05 to 1.07 (24 dB)** | < 1.5; bandpass < 4 |
| Stress: `res` and the cutoff at audio rate, 20 Hz, 20 kHz, 20 kHz key-tracked by C7 to the hold at 21.6 kHz (g 6.3) at `normal` and `high`, 44.1 kHz, +60 dBFS, 1e-12, three modes × two slopes | | 72 rows finite | **84 rows finite** | finite |

The bandpass's share of the band over 0.95 is `K_BOUND · 2^(log2(1 / K_BOUND) · u)`, u = (res − 0.95) / 0.05 (`0.1 · 10^u`, exactly 1
at `res` 1 through `exp2At`): **4.0 dB per 0.01 on the skirt** (two octaves above the cutoff) from 0.95 to 1, and at the cutoff, where
the gain is the share over the damping and the damping goes to 0 at 1, **+5.9 dB in the first 0.01**, steeper towards 1 (the owner's
"rises smoothly, about 4 dB per 0.01, no step at 0.95"; round 1's share in a straight line gave +10.4 in the first 0.01).

**Never quieter**, held at each step for 2 s (peak / RMS over the second second, dBFS) and routed from 0.95 into 1 over 1 s:

| Mode, slope, input | 0.95 | 0.96 | 0.97 | 0.98 | 0.99 | 0.995 | 0.999 | 1 |
|---|---|---|---|---|---|---|---|---|
| lowpass 12, full-scale saw at 1100 Hz | 8.6 / −1.7 | 9.0 / −1.0 | 9.6 / 0.1 | 10.6 / 1.8 | 11.9 / 4.0 | 12.4 / 4.7 | 12.7 / 5.2 | 12.8 / 5.3 |
| lowpass 12, −6 dBFS sine at 440 Hz | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 | 14.0 / 11.0 |
| lowpass 12, −26 dBFS sine at 440 Hz | −6.0 / −9.0 | −4.3 / −7.3 | −2.9 / −5.9 | −1.9 / −4.9 | −1.3 / −4.3 | −1.1 / −4.1 | −1.0 / −4.0 | −0.9 / −3.9 |
| lowpass 12, full-scale noise at 1 kHz | 6.1 / −6.7 | 6.8 / −5.7 | 7.5 / −4.4 | 8.5 / −2.7 | 9.5 / −0.3 | 10.0 / 1.0 | 10.3 / 2.2 | 10.4 / 2.4 |
| highpass 12, saw | 6.3 / −4.6 | 6.7 / −3.3 | 7.4 / −1.6 | 8.6 / 0.8 | 10.5 / 3.3 | 11.3 / 4.2 | 11.7 / 4.7 | 11.8 / 4.8 |
| highpass 12, noise | 9.4 / −2.7 | 9.9 / −2.2 | 10.4 / −1.6 | 10.9 / −0.7 | 11.8 / 1.0 | 12.2 / 2.0 | 12.5 / 2.9 | 12.6 / 3.2 |
| lowpass 24, saw | 19.4 / 13.6 | 19.7 / 13.9 | 19.9 / 14.2 | 20.1 / 14.4 | 20.2 / 14.6 | 20.3 / 14.7 | 20.3 / 14.7 | 20.4 / 14.7 |
| lowpass 24, −6 / −26 dBFS sine | 34.0 / 14.0 | (held: 34.0 / 14.0 throughout) | | | | | | |
| lowpass 24, noise | 21.7 / 10.4 | 21.7 / 10.5 | 21.7 / 10.6 | 21.7 / 10.7 | 21.7 / 10.8 | 21.7 / 10.8 | 21.7 / 10.9 | 21.7 / 10.9 |
| highpass 24, saw | 18.9 / 13.5 | 19.1 / 13.7 | 19.2 / 13.8 | 19.4 / 14.0 | 19.5 / 14.1 | 19.5 / 14.2 | 19.5 / 14.2 | 19.6 / 14.2 |
| highpass 24, noise | 21.6 / 10.6 | 21.6 / 10.9 | 21.7 / 11.1 | 21.7 / 11.3 | 21.7 / 11.5 | 21.7 / 11.6 | 21.8 / 11.7 | 21.8 / 11.7 |
| bandpass 12, saw | −14.4 / −24.6 | −9.9 / −19.4 | −5.1 / −13.6 | 0.2 / −7.2 | 6.1 / −0.7 | 8.8 / 2.2 | 10.9 / 4.3 | 11.4 / 4.8 |
| bandpass 12 and 24, −6 dBFS sine | −6.0 / −9.0 | −2.0 / −5.0 | 2.0 / −1.0 | 6.0 / 3.0 | 10.0 / 7.0 | 12.0 / 9.0 | 13.6 / 10.6 | 14.0 / 11.0 |
| bandpass 12 and 24, −26 dBFS sine | −26.0 / −29.0 | −20.3 / −23.3 | −14.9 / −17.9 | −9.9 / −12.9 | −5.3 / −8.3 | −3.1 / −6.1 | −1.4 / −4.4 | −0.9 / −3.9 |
| bandpass 12, noise | −14.7 / −26.7 | −9.8 / −21.7 | −4.9 / −16.4 | 0.3 / −10.7 | 5.4 / −4.4 | 7.8 / −1.0 | 9.7 / 1.7 | 10.2 / 2.4 |
| bandpass 24, saw | −21.1 / −26.6 | −15.6 / −20.7 | −9.8 / −14.5 | −4.0 / −8.4 | 1.0 / −3.2 | 3.4 / −0.8 | 5.2 / 1.1 | 5.7 / 1.6 |
| bandpass 24, noise | −18.8 / −29.6 | −13.6 / −24.2 | −8.4 / −18.6 | −3.4 / −12.7 | 1.4 / −6.8 | 3.6 / −3.9 | 5.4 / −1.7 | 5.8 / −1.2 |

The highpass's sines read as the lowpass's. The −6 dBFS sine at the cutoff reads +14.0 dBFS (+34 at 24 dB) from 0.95 to 1: the linear
filter's level at Q 10, which the 31-frequency check requires at 0.95, and which round 1 pulled down to −2.1 at 1. Routed from 0.95
into 1, no periodic input's RMS falls from one 100 ms window to the next, and the noise's never falls under the same window held at
0.95 (by more than 0.3 dB; its RMS over 100 ms moves by itself). Round 1's peaks at each step, the same series (lowpass 12, saw):
8.6 → 9.7 (0.97) → 4.5 at 1; sine 14.0 → −2.1; lowpass 24, saw 19.4 → 9.0; sine 34.0 → 1.8.

**What it still does not do** (the analysis's list, condensed):

1. Loud material with a partial at the cutoff sounds over 0.95 as it does at 0.95 until it decays; then the ring lengthens and, at 1,
   stays. To hear more resonance on a hot signal, lower the signal. At `res` 1 a sustained input at the cutoff reads what 0.95 gives it
   (+20 dB over the input at 12 dB, +40 at 24 dB); the ring left afterwards is level with the input's peak, falling by e a second to
   −6 dBFS.
2. Intermodulation while the ring crosses the ceiling: about −30 dBc at 0.98 and −27.6 at 0.99 for a minor third around the cutoff, from
   about −20 dBFS a tone upwards; two tones a few Hz apart have their beat flattened (the analysis: −19.5 dBc at 0.98 for 20 Hz apart,
   round 1 −12.0).
3. At 24 dB over 0.95 small signals peak at 10·Q, not Q² (at 0.99, 54 dB instead of 68), and under a loud input the whistle is covered
   by the forced resonance. The declared tail there counts both sections at Q: longer than the truth, never shorter.
4. A loud input that never dips (a square at or over −6 dBFS) leaves no room for the ring to grow by itself; what rings is what its edges
   excite (round 1 the same).
5. Above 8 kHz the tone is quieter, as before (−8.5 dBFS at 8 kHz at 48 kHz; the analysis: −11.5 at 16 kHz), in tune there too.
6. Growth needs `res` exactly 1: at 0.9999 a ring decays (by e in 3.6 s at 440 Hz). From digital silence it stays silent.
7. A −6 dBFS floor is a level, not a loudness: quiet inputs gain up to 20 dB between 0.95 and 1 (the −26 dBFS sine above: −6.0 to
   −0.9 dBFS peak), which is the point of the knob there.

The listening page's tripwire (the analysis's): the saw sweep at 0.95 against 1 at 12 and 24 dB (the second never quieter), a minor
third around the cutoff at 0.98 (no roughness at −30 dBFS a tone, a little at −18), and a ping at `res` 1 (no pitch blip, no drop-out
after a loud note).

### The drive

A 5003 Hz sine through drive 1 (g = 63, +36 dB into the curve), the filter a peak at 0 dB (its input exactly), the aliasing figure in
band (whole band in brackets):

| Sine | *Normal* | *High* | *High* better by |
|---|---|---|---|
| 0 dBFS | −26.95 (−18.30) | −43.20 (−35.62) | 16.25 dB |
| −6 dBFS | −27.10 (−18.37) | −43.99 (−36.23) | 16.89 dB |
| −12 dBFS | −27.67 (−18.65) | −46.92 (−38.51) | 19.25 dB |
| −18 dBFS (+18 dB into the curve, step 3's tone) | **−29.83** (−19.74) | **−56.14** (−41.59) | **26.31 dB** |
| −24 dBFS | −36.79 (−23.58) | −79.16 (−45.21) | 42.37 dB |

The check (written down at *Normal*, at least 20 dB better at *High*) names no level. Louder, the sine is nearly a square, and at
2× its 17th harmonic (85 051 Hz) folds to 10 949 Hz, where first-order ADAA's one-frame box at 96 kHz takes off only 18 dB: 16 to
19 dB better from −12 dBFS up. **The owner's call** (2026-12-05): the 20 dB holds at step 3's level, the −18 dBFS sine (+18 dB into
the curve; step 3 measured −29.8 and −56.1 there), as the test has it; the louder figures (19.3 dB at −12 dBFS, 16.3 at 0 dBFS) are
written down and held 3 dB under what they measure (decision 3's ratchet). The drive stays as decision 16 has it, `tanh(g·x) / g`,
small signals at their level (at drive 1 a full-scale sine comes out 33 dB down; the listening page carries a drive pair as the
tripwire).

The drive moved from 0 to 0.2 and back on a 110 Hz sine at −20 dBFS (the check: the largest second difference under −60 dBFS): set
at a block's start **−91.93 dBFS** at *Normal*, −92.41 at *High*; ramped over 10 ms −93.20 and −93.46; the sine alone −93.66. It
joins and leaves by a crossfade over 16 frames, and at each frame whose gain moved the curve's state is primed at the new gain (a
quotient across two gains read −56.9 dBFS on the ramp before that). At 0 the stage is left out: the output is a trapezoidal lowpass
written out in the test, bit for bit, held still, under a moving cutoff and under a drive buffer holding 0. A sine at −60 dBFS keeps
its level through drive 1 within 0.1 dB.

### Cost

µs per 128-frame block (native runner, Node v24.22.1, Apple M3 Pro). Rework round 1: the node runner once (load 7.0 / 7.2 / 4.8
before it), the modulation runner after the last change to the code (load 1.9 / 3.1 / 3.7); the first figures of the step in brackets.
Rework round 2 ran both once more (load 4.1 / 6.1 / 4.5 and 3.6 / 5.9 / 4.4 before them): `node/filter/res` fell from 3.33 to
**2.62**; every other filter row within its spread of round 1's (`node/filter` 0.61, `/stereo` 1.22, `/drive` 4.99, `/high` 3.24;
`modulation/filter/cutoff` 0.917 ×1.51, `/res` 1.930 ×3.18, `/keyTrack` 1.309 ×2.15, `/gain` 0.627 ×1.03, `/drive` 6.07 ×9.99;
`automation/filter/automated` 1.920 ×1.32; `route/filter/cutoff` 4.885 ×2.93). What is left in `/res` is around the loop: the lanes,
and `tanPiAt` per frame in `fillCoefficients` though the cutoff holds still (the analysis's benchmark: the bounded loop alone 0.74 µs
at 12 dB).

| Row | µs a block | Against |
|---|---|---|
| `node/filter` (lowpass at 2 kHz, `res` 0.3, on noise) | **0.61** (0.61) | the plan's 1.0; I4b's biquad 0.48 |
| `node/filter/stereo` | 1.22 (1.23) | I4b 0.96 |
| `node/filter/drive` (drive 0.5) | 4.97 (5.02) | ADAA's `log1p` and `expm1` a frame (`kit/adaa-tanh` 2.4) |
| `node/filter/res` (`res` 1, the bounded loop) | **2.62** (round 1: 3.33; first: 2.97) | rework round 2's bound: one section bounded, its fall-back's and growth's divisions only on frames where they act |
| `node/filter/high` (the plain filter at 2×) | 3.21 (3.22) | |
| `modulation/filter/cutoff` (under a curve; constant 0.581) | 0.929 (**×1.60**; 0.925, ×1.53) | I4b ×1.51; recorded against 1.2× (decision 17) |
| `modulation/filter/gain` | **0.600 (×1.03)** (1.98, ×3.28) | the gain moves nothing in the lowpass: its buffer is no buffer there |
| `modulation/filter/keyTrack` | **1.32 (×2.27)** (1.77, ×2.93) | `processCutoff` now; the ratio through `exp2At` per frame (rule 7) |
| `modulation/filter/res` | 1.93 (×3.32) (1.97, ×3.26) | |
| `modulation/filter/drive` (0 to 0.2 and back) | 6.11 (×10.52) (6.20, ×10.24) | the stage joining, and its curve primed each frame |
| `automation/filter/automated` (constant 1.463) | 1.931 (×1.32) | |
| `route/filter/cutoff` (constant 1.666) | 4.891 (×2.94) | I4b 4.72 (×3.01) |

A cutoff that moves alone at 1× has a loop of its own (`processCutoff`): g per frame, one division, the mix worked out once. Its ratio
under a curve is 1.60, under the 2× at which decision 17 asks for a trial of every fourth frame, so none was made. The route's row
is over 2×, but the filter's own share of it is the 0.35 µs of the curve row; the rest is the executor's per-frame route formula, as
in I4b's 3.01 with the 16-frame filter.

**The cost of a curve on `gain` or `keyTrack`** (2.3 to 2.7 times HEAD in the step's first figures): each sent the block down the
general path, lanes of five parameters copied, the mix and the coefficient per frame and a second pass of the filter over them. The
gain changes nothing outside the peak and the shelves, and key tracking nothing without a note, so a buffer on either there is now no
buffer at all (the row's lowpass: ×1.03); key tracking with a note joins the cutoff's loop, its ratio multiplied into the cutoff's
lane first, bit for bit the general path's arithmetic (×2.27: what is left is `exp2At` and `tanPiAt` per frame, the cutoff moving
every frame because the key tracking does). A gain under a buffer in the peak or the shelves still takes the general path: its
`10 ** (gain / 40)` (and a shelf's square root) per frame is the mix itself, and moving it to `exp2At` would part it from the
constant path's arithmetic; not done.

### Allocation

The probe once, with its site report (`ALLOC_SITES=1`): **0 bytes a block** for `node/filter`, `/stereo`, `/curve`, `/4`, `/drive`,
`/res` and `/high`. The scene rows as in the step's first run but *steal* 0.77 (0.85 in this round's run before the change) and the
rest equal to the hundredth (*Drop* 4.74, *switch-bypass* 1.06). The site report before the change named the filter's `rest` (its
reset, run on a stolen voice and on a wake) in *steal* (1.9 B a block, sampled) and *Drop* (0.9): it stored NaN in its last-seen
settings; it stores −1 now, which no cutoff, drive or key tracking is, and the report names it nowhere. One sampled site is left in
the filter, `fillCoefficients` in *sets* at 2.5 B a block sampled (one sample of the profiler's interval over the scene; the *sets*
row itself reads 0), not chased further. Rework round 2, the probe once without the site report: **0 bytes a block** for every filter
row (`node/filter`, `/stereo`, `/curve`, `/4`, `/drive`, `/res`, `/high`); the scene rows as before but *steal* 0.84 and *Drop* 0.66
(*switch-bypass* 1.06, the rest equal to the step's first run to the hundredth), rows that move with V8's tiering (`gotchas.md`).

### Renders

The list of every render against step 5's set is [step-6-moved-renders.md](step-6-moved-renders.md): 11 identical, 49 moved within the
golden check, 1 beyond it (the Factory's *heart*, 2.9 dB in its 40 to 100 Hz band near its end, a lowpass at Q 5 whose cutoff an
envelope drops); the Factory's kick −1.26 dB and Low Light's scenes with it −0.69 to −1.14 dB, within the check. Both from the
structure, not the cadence: the biquad added energy as its cutoff fell (X8's thump). Every static filter is within 2.9e-7. Rework
round 1 (the bound over 0.95, the five modes at Q 50) moved no render: the set compared again reads the same, render by render
(no filter of the content is over `res` 0.93 in the set). Nor did rework round 2 (the bound rebuilt from the analysis): all 61
renders are bit for bit the step's first renders (no frame of the content's filters is over 0.95: the statics stop at 0.93, and the
knobs that reach 0.969 sit at their stored values).

## The envelope, the LFO and the comb (steps 7 to 9)

The figures are asserted by the nodes' tests and, for the comb, a quality file; they are in the plan's ledger entries for steps 7, 8
and 9, and the comb's measures are in `tests/quality/figures.ts`. Deterministic, 48 kHz.

```sh
npx vitest run src/core/dsp/nodes/envelope.node.test.ts src/core/dsp/nodes/lfo.node.test.ts tests/quality/comb.quality.test.ts
```

* **The envelope** (step 7): each segment ends on its target within one frame at curves −1, 0 and 1; a retrigger in every stage
  steps at most −66.4 dBFS on a 1 kHz carrier; block mode bit for bit at blocks of 128, 100, 7 and mixed; curve 0 the old straight
  line bit for bit over a million frames; velocity 1 at a note of 0.5 exactly half. `node/envelope` 0.344 µs a block.
* **The LFO** (step 8): the defaults bit for bit with the LFO before I5 (a hash over 1 542 296 frames); the fade at 0.25, 0.5 and 1.0
  of its depth at a quarter, a half and the whole of its time; *smooth*'s largest frame step 0.470 of a sine's at 1, 5 and 30 Hz, its
  RMS 0.50. `node/lfo` 2.54 to 2.58 µs a block alone (1.55 to 1.59 with the new cases in the process).
* **The comb** (step 9): the heard pitch within 0.11 cent from 30 Hz to 4 kHz wherever a ring has one; the pole within 2.5 cents at
  48 kHz where the ring loses under 12 dB a cycle (4 kHz at Damp 0.9 loses 18 to 29 dB a cycle, outside the check); an octave's
  first echo −80.6 dBFS (−39.9 before the glide); a jump down 45 → 33 −69.9 dBFS above 8 kHz, a jump up 45 → 69 −20.0 (against about
  −79 held); position 0.5 takes the even partials down by at least 40 dB at 110 and 440 Hz; random modulation of every parameter at
  feedback ±0.995 grows 0 of 150 rings. `node/comb` 1.11 µs a block, `/glide` 4.14.

## Denormals and the cost pass (step 10)

The flush of ADR-0005 rule 4 in the EQ's state and in what the delay and the ping-pong write into their lines moved no render: 61 of
61 identical ([step-10-moved-renders.md](step-10-moved-renders.md)). The cost of the five nodes I5 rebuilt against I4b's, the scenes and
presets that rise with the node that causes each (the oscillator's band-limited edges, for every one), the modulated-parameter rows, the
allocation probe, what was taken back and what was left: [cost-pass/README.md](cost-pass/README.md). The flagship at one lane reads
15.95 and 16.06 µs a voice at `normal` (I4b 11.74 and 11.87), 25.01 and 24.36 at `high`.

## The last listen and the worklet (step 12)

The pairs of the owner's second listening check: [listening-2.md](listening-2.md); step 13 added its rows 46 to 51 and made row 33
a pair of the code before it and after it. The worklet's five `steady` runs: the first callback 1.239 to 1.568 ms, under the 2.127 ms limit, no underrun
([worklet](worklet/README.md)).
