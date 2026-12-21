# Engine PI, I3a step 7: the engine after I3a

**Question.** What does the engine cost and allocate after I3a (channels and layouts: the lifted nodes at N channels, *Reverb*
with a structural spread in place of *Stereo reverb*, *Downmix*, the strip as the converter slot, layouts at the ends of a
graph), against I2's baseline ([engine-pi-i2](../../engine-pi-i2/final/README.md))? The plan's exit criterion: no scene and no
preset more than 10% slower without a note, the node rows at N = 1 and 2, and the allocation probe at 0 where it was.

**Method.** The five engine runners ([verification](../../../dev/verification.md#the-cpu-harness)) on the native runner: the
scene runner (`engine-cpu`), the node runner (`engine-nodes`), the per-preset runner (`engine-presets`), the
modulated-parameter runner (`engine-modulation`) and the allocation probe (`engine-alloc`), the four timing runners twice back
to back and the probe once. `compare-runs.ts` compares the two runs of each. Against I2 each row's mean of the two runs is
taken on both sides ([I2's runs](../../engine-pi-i2/final/README.md)).

**Runs.** 2026-11-16, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks. The files record
`commit: 414d33a` with step 7's uncommitted tree (the UI, the docs and the reference set's new folder; the step's commit holds
that tree), as I2's final run recorded its own. Every run is a baseline: the 1-minute load below 6 before and after (the
5-minute load in brackets; the figures each file records, `uptime` before and after each run read the same).

| File | Load before → after |
|---|---|
| `run-1/cpu-scenes.json` | 2.61 (4.04) → 2.49 (3.99) |
| `run-1/cpu-nodes.json` | 2.49 (3.99) → 2.45 (3.96) |
| `run-1/cpu-presets.json` | 2.45 (3.96) → 2.34 (3.86) |
| `run-1/cpu-modulation.json` | 2.34 (3.86) → 2.54 (3.72) |
| `run-2/cpu-scenes.json` | 2.54 (3.72) → 2.90 (3.76) |
| `run-2/cpu-nodes.json` | 2.90 (3.76) → 2.90 (3.76) |
| `run-2/cpu-presets.json` | 2.83 (3.73) → 2.69 (3.67) |
| `run-2/cpu-modulation.json` | 2.69 (3.67) → 2.77 (3.52) |
| `run-1/cpu-alloc.json` | 2.77 (3.52) → 2.62 (3.34) (allocation does not depend on load) |

Between the two runs `compare-runs.ts` flags no row of scenes (19), presets (309) or the modulated-parameter runner (314), and
five of 79 in nodes: `smooth` 65%, `controlDelay` 31%, `schmitt` 25% (the 0.5 to 1 µs rows that jump between two figures from
process to process, as I2's README and BACKLOG T8 and T11 record) and `masterIn` 10.5% and `selector` 10.0% (0.04 µs rows, a
few thousandths of a µs apart). `follower` and `compare`, flagged between I2's two runs, agree here.

```sh
for run in 1 2; do
  for runner in cpu nodes presets modulation; do
    uptime
    MEASURE_OUT_DIR=<dir>/run-$run npm run measure -- tests/measure/engine-$runner.measure.test.ts
    uptime
  done
done
MEASURE_OUT_DIR=<dir>/run-1 npm run measure -- tests/measure/engine-alloc.measure.test.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## Scenes (ms per block, mean of two runs, against I2's mean)

**No scene is more than 10% slower.** The geometric mean of the 19 ratios is 1.006; the sum of the scenes 2.378 ms (I2) to
2.388 ms. Low Light 1 to 8 read 0.98 to 1.05, Glass Rain 0.97 to 1.04, the Starters 1.02, the demo project's four 1.01 to 1.02. The
busiest, Low Light *Build*, 0.233 ms (I2 0.222; the worst ratio, 1.048), about 8% of one core.

## Presets (µs per block, mean of two runs, against I2's mean)

309 rows, the same rows as I2's. **No row is more than 10% slower.** The geometric mean of the ratios is 1.007; the worst row is
`factory/drums/hat/pattern` at 1.048. By part (geometric mean): held 1.002, chord 1.000, pattern 1.016, per voice 0.993, idle
1.024.

## Nodes (µs per block, mean of two runs, against I2's mean)

79 rows. Of the 76 in both sets the geometric mean of the ratios is 0.981 and **none is more than 10% slower** (the worst,
`masterIn`, `groupIn` and `returnIn`, 1.07 to 1.08, are 0.04 µs rows; `sampler` 1.05: every I3a run above every I2 run, 1.605 / 1.653 to 1.716 / 1.710, the node step 5 changed, whose `process` grew for two channels; under the bar). The rows that jump between two figures
read as in I2 (`smooth` 0.52 / 0.85, `controlDelay` 0.61 / 0.80, `schmitt` 0.93 / 0.74, run 1 / run 2); the mean of two is not
meaningful for these jumpers (`schmitt`'s mean is 14% faster than I2's, 0.976 to 0.836, from a reading of 0.74 that I2's two runs did not
take; not a change).

The node rows at N = 1 and 2 (µs per block, I2's two runs / these two):

| Row | I2 | I3a |
|---|---|---|
| `reverb` (N = 1) | 4.00 / 4.06 | 4.03 / 4.02 |
| `reverb/stereo` (N = 2; I2's `stereoReverb`, 7.57 / 7.67) | not a row | 8.04 / 8.07 |
| `delay` / `delay/stereo` | 1.35 / 1.36, 2.71 / 2.77 | 1.31 / 1.32, 2.65 / 2.69 |
| `compressor` / `compressor/stereo` | 3.75 / 3.83, 7.50 / 7.66 | 3.62 / 3.62, 4.15 / 4.16 |
| `filter` / `filter/stereo` | 0.99 / 0.92, 1.99 / 1.86 | 0.91 / 0.91, 1.83 / 1.83 |
| `gain/stereo` | 0.24 / 0.25 | 0.24 / 0.24 |
| `sampler` / `sampler/stereo` | 1.61 / 1.65, not a row | 1.72 / 1.71, 1.59 / 1.57 |
| `pan` | 0.127 / 0.127 | 0.130 / 0.134 |
| `downmix` (replaces `monoSum` 0.114 / 0.117) | not a row | 0.098 / 0.098 |
| `oscillator` | 2.01 (the mean of two) | 1.98 |

A stereo *Reverb* costs 2 tanks at 4.0 µs where *Stereo reverb* cost one wider node at 7.6, 6% more, for two tanks that each hear
their own channel (decision 6). The stereo compressor is 45% cheaper than I2's (4.15 against 7.58): step 5 linked its detector on
the loudest channel, one gain for all. `Reverb`'s Spread is a structural
parameter, so it has no row in the modulated-parameter runner.

## The modulated-parameter runner (µs per block, constant against a parameter under a curve)

For the 161 node rows with their inputs wired (I2's 164: *Stereo reverb*'s four parameters are gone and *Delay*'s `spread` is
new), **118 are above 1.2×** (I2 116), 62 above 2× (62), the geometric mean of the ratios 2.33 (2.29). Of the 313 rows in both
sets the geometric mean of the ratios against I2 is 0.999 and one is more than 10% slower: `pan/constant`, 0.126 to 0.144 µs
(1.14): a stable +0.018 µs per *Pan* per block (0.126 to 0.144, every trial, both runs) from the mono/stereo dispatch step 5
added to `process` (the mono body unchanged, behind one call). `pan/pan` under a curve is +4% (0.314 to 0.327, its ratio 2.5 to
2.3), the node row `pan` 0.127 to 0.130 / 0.134, and scenes and presets are flat. *Reverb*'s four parameters read 1.13 to 1.18 as before
(`stereoReverb` 1.07 to 1.09); `delay/spread` 1.95 / 2.01 and `delay/time` 2.57 / 2.60 (I2 2.51 / 2.53). The audio-rate
parameters under a route (`route/<type>/<param>`, constant / LFO route): gain 1.19 / 3.87, filter cutoff 1.86 / 4.68,
oscillator frequency 2.24 / 5.65, detune 2.21 / 6.31 (I2: 1.13 / 3.80, 1.85 / 4.64, 2.19 / 5.64, 2.16 / 6.26). The executor rows
(`automation/...`, constant / automated): gain 0.90 / 1.15, filter 1.53 / 1.70, oscillator 1.92 / 2.70, LFO 3.26 / 3.87 (I2:
0.85 / 1.10, 1.52 / 1.66, 1.87 / 2.65, 3.19 / 3.81), the empty graph 0.80 (0.74): every row 1.00 to 1.08 of I2's, the empty
graph 0.06 µs up, within what a pair of runs of a 1 µs row differs by.

## Allocation

`run-1/cpu-alloc.json` (161 rows), bytes per block after warm-up: *Drop* 1160.9, *steal* 79.6 (I2 79.3), *automation* 35.8,
*no-notes* **0**, *arrangement* 96.4, *session-audio* 32.0, *count-in* **0**, *arp* 144.7, *routed* **0**, *sets* **0**, *newest*
**0**, *telemetry* **0**, no collection in any window, and **all 146 node rows** (85 plain or at four channels, 61 under a curve)
and **all 3 graph rows** (`graph/downmix`, `graph/lifted-4`, `graph/stereo-voice`, the last the stereo-voice scene through a
two-channel `sum`, a lifted shared *Delay*, a `newest` downmix and an insert graph compiled for 2) **0**. They are I2's figures
(*Drop* 1160.7, *steal* 79.3, *automation* 35.8, *arrangement* 96.4, *session-audio* 32.0) but *arp*: 144.68 against 140.58,
which the plan's step 4 ledger found to be tier-dependent (the arp scene run alone gives 140.58, 161.77 or 177.32 by its order
in the process, the variants following `voice.ts` and `instrument.ts` through V8's tiering, on the note-on path no I3a step
changed). It is accepted by the owner and re-baselined with I3b's `VoiceState` fix.
