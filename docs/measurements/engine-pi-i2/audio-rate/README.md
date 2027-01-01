# Engine PI, I2 step 5: audio-rate parameters

**Question.** What does an audio-rate parameter under a route cost (I2 plan, step 5: `rate: 'audio'` on the oscillator's
`frequency` and `detune`, the filter's `cutoff` and the gain's `gain`, the formula at every frame), against the same graph
with the route's source holding still, and against the block ramp the same rows took before the step? The plan's target is
1.2× (ADR-0005 rule 3); every row above it is listed here with its reason. And does a knob bound to one of the four, which
now holds still through every block, cost what it did?

**Method.** The modulated-parameter runner, `tests/harness/cpu-modulation.ts`
([verification](../../../dev/verification.md#the-cpu-harness)), with four pairs of rows added after every other row (the
existing rows keep their ids and order, so they stay comparable with [step 3's](../derives/README.md)):

* `route/<type>/<param>`: the executor rows' insert graph (`Track in` → the node → `Track out`, or the oscillator alone into
  `Track out`, its `freq` input unwired), run through the plan executor on the noise ring, with an LFO beside the node (sine,
  1 Hz, its bipolar output `out`) routed into the parameter at depth 0.1: the parameter swings ±0.1 of the knob's travel
  around its default, a fifth of it as the node rows' curves do, in octaves on the logarithmic `cutoff` and `frequency`.
  The table works the formula out at every frame and hands the node its buffer.
* `route/<type>/<param>/constant`: the same graph and LFO, the route drawn instead from a knob at 0 (a control from −1 to 1,
  bipolar, read with no shape as the LFO's output is). It holds still, so the table gives the formula once with the block
  functions and the node no buffer. Not the LFO at depth 0: its output is −0 on its negative half, and a block whose frames'
  bits differ takes the per-frame path.

So both rows of a pair run the LFO, the knob and the graph (the LFO and the knob about 2.6 µs, the empty graph,
`automation/empty-graph`, about 0.74 µs), and differ by the movement alone: the per-frame formula and the node's buffered
path. The row's `ratio` is therefore diluted by them; the table gives the node's own share as well: the routed row less that
side cost (the constant route row less the node's executor constant row, `automation/<type>/constant`) and the floor, over
that constant row less the floor.

The same runner was run on HEAD's tree (`e15707e`, the block ramp: the route's target at the block's last frame, a line
across the block), the runner's file copied in, for the before column.

**Runs.** 2026-11-14, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, the native runner, 48 kHz, 128-frame blocks, every
run a baseline (1-minute load below 6 before and after; the 5-minute load in brackets). The after files record
`commit: e15707e` with the step's uncommitted tree, and the step's commit holds exactly that tree; the HEAD files record
`commit: unknown` (a `git archive` of `e15707e` with the step's runner, outside the repository). Earlier runs were discarded:
before the per-frame formula was cut from six passes to three, one pair whose load reached 6.0 and 6.3, before the stillness
check compared bits, and before the constant rows' source became a knob.

| File | Engine | Load before → after |
|---|---|---|
| `run-1.json` | step 5 | 3.88 (4.54) → 2.82 (4.15) |
| `run-2.json` | step 5 | 2.82 (4.15) → 2.43 (3.84) |
| `head-1.json` | HEAD `e15707e` | 2.43 (3.84) → 2.59 (3.69) |
| `head-2.json` | HEAD `e15707e` | 2.79 (3.71) → 2.74 (3.56) |

`compare-runs.ts` flags no row between the step's runs and one between HEAD's (`selector/count`, 10.3%). Between HEAD and the
step, run for run, it flags `selector/count` once more (10.4%, its node unchanged) and `route/filter/cutoff` (10.9%, 11.1%):
every other row, node and executor alike, is within 10% of HEAD's, as it should be with no node changed.

Each run writes `cpu-modulation.json` into its `MEASURE_OUT_DIR`, renamed here `run-<n>.json` (`head-<n>.json` for HEAD's):

```sh
for run in 1 2; do
  uptime
  MEASURE_OUT_DIR=<dir>/run-$run npm run measure -- tests/measure/engine-modulation.measure.test.ts   # cpu-modulation.json
  uptime
done
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## Result

The mean of the two runs on each side, µs per 128-frame block.

| Row | Constant µs | Routed µs | Ratio | Extra µs | HEAD constant → routed µs | HEAD ratio | Node and table share |
|---|---|---|---|---|---|---|---|
| `route/gain/gain` | 3.463 | 3.869 | 1.12 | 0.406 | 3.421 → 3.622 | 1.06 | **4.97** (0.10 → 0.51 µs) |
| `route/filter/cutoff` | 4.172 | 4.686 | 1.12 | 0.514 | 4.103 → 4.222 | 1.03 | **1.65** (0.79 → 1.30 µs) |
| `route/oscillator/frequency` | 4.712 | 5.753 | **1.22** | 1.042 | 4.665 → 5.266 | 1.13 | **1.81** (1.29 → 2.33 µs) |
| `route/oscillator/detune` | 4.690 | 6.604 | **1.41** | 1.915 | 4.663 → 6.295 | 1.35 | **2.49** (1.29 → 3.20 µs) |

Audio rate costs 0.20 to 0.44 µs a block more than the block ramp did on the same route (the extra over HEAD's extra: gain
0.20, cutoff 0.39, frequency 0.44, detune 0.28). The node rows of the same runs (each node alone under a curve, its buffered
path without the table) read: `gain/gain` 1.94, `filter/cutoff` 0.95, `oscillator/frequency` 1.26, `oscillator/detune` 1.61
(HEAD's runs 1.92, 0.94, 1.25, 1.54; [step 3's](../derives/README.md) 1.91, 0.95, 1.25, 1.53).

## The rows above 1.2×, and why

* **`oscillator/detune` (1.41; its node and table share 2.49).** Mostly the oscillator's own conversion: a detune that moves
  is turned into a frequency ratio through `fast-math.ts`'s `exp2` every frame (ADR-0005 rule 7; the node row 1.61× here),
  which the block ramp already paid (HEAD 1.35). The detune is a linear knob, so the table adds 0.28 µs over HEAD: three
  passes over the block (the route's sum, the base plus the sum clamped, the knob's mapping into the float32 buffer).
* **`oscillator/frequency` (1.22; 1.81).** The formula on a logarithmic knob: an `exp2` per frame in `denormLane` (0.44 µs
  over HEAD's ramp), plus the oscillator's per-frame read of its frequency (node row 1.26×).
* **The node and table shares** (every row above 1.2× there). With the side cost and the graph taken off both rows, what is
  left is the node and its table. The gain is the extreme: a node of 0.10 µs whose buffered path is a lane read (node row
  1.94×), under a table whose three per-frame passes cost about 0.4 µs. The cutoff's 0.51 µs is the table (an `exp2` per
  frame) and nothing of the filter, which designs once per 16 frames whether its cutoff ramps or moves per frame (node row
  0.95×).

A knob, or any source whose block holds still, costs a scan of its frames (each frame's bits against the first's) and the
formula once: the constant route rows sit within 1.7% of HEAD's.

## A knob bound to one of the four

**Question.** A knob bound to a gain or a cutoff now holds still through every block, so the node gets no buffer and the
value the knob gives, bit for bit as before: `npm run golden` leaves the same twelve renders out of exact mode as at HEAD,
and review-dsp's byte-for-byte comparison of every render with HEAD's found 58 of 61 identical, only Glass Rain 4 and 5 and
*ticks* changed (their random-fed cutoffs). Does it cost what it did?

**Method.** The scene runner, `npm run measure -- tests/measure/engine-cpu.measure.test.ts` (each run writes
`cpu-scenes.json`, renamed here), on HEAD's tree and the step's, interleaved, four pairs (`head-scenes-<n>.json`,
`scenes-<n>.json`), in one window with the 1-minute load from 2.12 to 2.74; the table gives each scene's median over the four,
and the ratio in each pair.

| Scene | HEAD µs | Step 5 µs | Step / HEAD | Pairs |
|---|---|---|---|---|
| `low-light/1-intro` | 143.9 | 146.5 | 1.018 | 1.02 1.02 1.01 1.01 |
| `low-light/2-groove` | 142.6 | 144.5 | 1.013 | 1.02 1.02 1.00 1.01 |
| `low-light/3-stab` | 158.8 | 160.3 | 1.010 | 1.03 1.02 1.00 1.02 |
| `low-light/4-hook` | 179.6 | 182.8 | 1.018 | 1.02 1.03 1.02 1.01 |
| `low-light/5-break` | 151.1 | 153.6 | 1.016 | 1.01 0.96 1.01 1.04 |
| `low-light/6-build` | 215.4 | 224.9 | 1.044 | 1.04 1.03 1.05 1.04 |
| `low-light/7-drop` | 187.2 | 194.1 | 1.037 | 1.02 1.03 1.04 1.06 |
| `low-light/8-outro` | 147.6 | 149.9 | 1.016 | 1.01 1.01 1.01 1.04 |
| `glass-rain/1-fog` | 132.9 | 135.1 | 1.016 | 1.00 1.02 1.02 1.03 |
| `glass-rain/2-rain` | 154.0 | 158.6 | 1.030 | 1.03 1.05 1.02 1.03 |
| `glass-rain/3-glass` | 157.0 | 160.2 | 1.021 | 1.01 1.05 1.01 1.03 |
| `glass-rain/4-garden` | 178.6 | 181.3 | 1.015 | 1.02 1.01 1.01 1.02 |
| `glass-rain/5-storm` | 185.8 | 187.5 | 1.009 | 1.02 0.98 0.98 1.01 |
| `glass-rain/6-clearing` | 152.0 | 155.8 | 1.025 | 1.01 0.96 1.04 1.03 |
| `demo/1` | 27.0 | 26.4 | 0.976 | 1.03 0.93 0.94 0.99 |
| `demo/2` | 23.6 | 23.4 | 0.992 | 1.00 0.94 1.04 0.99 |
| `demo/3` | 15.1 | 15.1 | 0.996 | 1.01 0.93 1.00 1.02 |
| `demo/4` | 11.8 | 11.6 | 0.983 | 0.99 0.96 0.95 1.02 |
| `starters/1-start` | 30.1 | 28.8 | 0.957 | 0.97 0.94 0.96 1.01 |

**Result.** Almost: 1.0% more over every scene (geometric mean), Low Light 1.0 to 4.4% (median 1.7%; *Build* and *Drop* the
most, 4.4 and 3.7%), Glass Rain 0.9 to 3.0%, the demo and the Starters within their noise (the pairs scatter from 0.93 to
1.04 there). The cost is the exact stillness check: HEAD compared one frame per binding per block (block rate reads only the
last); audio rate must know that no frame moved, so it compares all 128, for every knob-bound gain and cutoff in every voice.
Two diagnostic runs in an earlier, busier window (three and four pairs, not kept) settle it: with the four declared but the
audio path off, the scenes read 0.996 of HEAD; with the single binding's check cut to its last frame (inexact: a source that
moves inside a block and returns would be missed), 1.001. Comparing the frames as int32 bits, with no branch in the loop, did
not change the figure measurably there (1.0195 with the float compare and with the bits, each over four pairs at a load of
4 to 5.8); it is kept, being no slower. The check's cost could go with a fact about the source rather than its frames (the
open question in the plan's ledger, step 5's entry).

## Zipper

O1's zipper test on a cutoff route is in `src/core/instrument/zipper.test.ts` (a constant 1 through a 12 dB lowpass at 1 kHz,
its cutoff swept by a 0.5 Hz LFO through a route; levels at every multiple of 375 Hz to 24 kHz, each the loudest within 1 Hz).
Every multiple that is not one of 3000 Hz reads −179 dBFS or lower at ±2 octaves and −186 at ±4 (HEAD's block ramp read −106
to −114 there). The multiples of 3000 Hz (k = 8, 16, …, 56) read −80.4, −90.3, −96.3, −100.2, −102.7, −104.3, −105.2 dBFS at
±2 octaves and −77.9, −84.6, −88.1, −90.0, −90.6, −91.2, −91.6 at ±4; in a survey at 2 kHz ±2 octaves the first is −79.2.
They are the filter's own design every 16 frames under a parameter buffer (ADR-0005 rule 3, I2 decision 5): the test asserts
that the same filter fed the sweep's formula per frame directly gives the same lines within 0.5 dB (a diagnostic run printed
the largest difference as 0.000 dB), and HEAD's block ramp gave them to 0.1 dB in a diagnostic run. The owner ruled
(2026-11-14) that the zipper limit exempts these cadence lines, measured and recorded. The cutoff held per block, as before
the ramps, reads −61.5 dBFS at the block multiples.

## Allocation

`MEASURE_OUT_DIR=<dir> npm run measure -- tests/measure/engine-alloc.measure.test.ts` (`cpu-alloc.json`, the step's tree,
load 2.74 (3.10) → 4.98 (4.03)). The *routed* scene gained the audio-rate paths it lacked (a gain bound to one LFO, whose
buffer is handed over; a filter bound to an LFO through a Map range with a Perlin routed on top, `log2` per frame; a gain
bound to the knob with an LFO routed on top) and reads 0 bytes a block, clean, as do all 78 plain node rows and all 62 under a
curve. The other scenes read as at HEAD: *Drop* 1 160.6, *steal* 79.4, *automation* 35.8, *no-notes* 0, *arrangement* 95.5,
*session-audio* 32.0, *count-in* 0, *arp* 140.6 bytes a block.
