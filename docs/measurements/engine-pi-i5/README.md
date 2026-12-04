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
  signal whose fundamental holds still while something else moves (a pulse's width, a sync ratio's resets); a pitch sweep smears its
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
