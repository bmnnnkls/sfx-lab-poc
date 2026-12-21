# Engine PI, I2 step 11: the engine after I2

**Question.** What does the engine cost and allocate after I2 (bindings and routes, block-rate ramps, audio-rate
parameters, smoothing, block mode, the newest voice, telemetry), against I1's baseline
([engine-pi-i1](../../engine-pi-i1/README.md)), and what does the flagship reference voice cost with routes in place of
its six *Map range* and *Add* chains, against ADR-0015's 40 µs?

**Method.** The five engine runners ([verification](../../../dev/verification.md#the-cpu-harness)) on the native runner:
the scene runner (`engine-cpu`), the node runner (`engine-nodes`), the per-preset runner (`engine-presets`), the
modulated-parameter runner (`engine-modulation`) and the allocation probe (`engine-alloc`), the four timing runners twice
back to back and the probe once. `compare-runs.ts` compares the two runs of each, and each run with I1's two (the mean of
I1's two on the other side). Block mode's saving per preset is not measured again: it is in
[block-mode](../block-mode/README.md).

**Runs.** 2026-11-15, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks. The files record
`commit: f8dd018` with the step's uncommitted tree (the deletion of the equivalence suites and `old-projects.test.ts`, the
flagship voice with routes, the reference set's new folder, and the oscillator's buffered loop moved out of `process`, below);
the step's commit holds that tree. Every run is a baseline: the 1-minute load below 6 before and after (the 5-minute load in
brackets; the figures each file records).

| File | Load before → after |
|---|---|
| `run-1/cpu-scenes.json` | 1.90 (3.31) → 1.91 (3.29) |
| `run-1/cpu-nodes.json` | 2.16 (3.32) → 2.16 (3.32) |
| `run-1/cpu-presets.json` | 2.16 (3.32) → 1.90 (3.20) |
| `run-1/cpu-modulation.json` | 1.90 (3.20) → 1.97 (3.04) |
| `run-2/cpu-scenes.json` | 1.97 (3.04) → 2.13 (3.06) |
| `run-2/cpu-nodes.json` | 2.13 (3.06) → 2.20 (3.06) |
| `run-2/cpu-presets.json` | 2.20 (3.06) → 4.94 (3.61) |
| `run-2/cpu-modulation.json` | 4.11 (3.75) → 3.85 (3.70) |
| `run-1/cpu-alloc.json` | 3.85 (3.70) → 2.65 (3.39) (allocation does not depend on load) |

Between the two runs `compare-runs.ts` flags no row of scenes (19) or presets (309), five of 78 in nodes (`smooth` 62%,
`follower` 46%, `controlDelay` 30%, `compare` 22%, `schmitt` 14%: the 0.5 to 1 µs rows that jump between two figures from
process to process, as I1's README and BACKLOG T8 and T11 record) and two of 318 in the modulated-parameter runner
(`send/constant` and `mapRange/unwired`, 0.05 to 0.08 µs, 12%).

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

## Scenes (ms per block, mean of two runs, against I1's mean)

No scene is more than 10% slower. The geometric mean of the 19 ratios is 1.020; the sum of the scenes 2.344 ms (I1) to
2.378 ms. Low Light 1 to 8 read 1.01 to 1.05, Glass Rain 0.96 to 1.01, the Starters 1.01, the demo project's four 1.05 to 1.07
(0.012 to 0.026 ms, scenes of up to 4 voices at the floor of the harness). The busiest, Low Light *Build*, 0.222 ms (I1 0.215),
about 8% of one core. The same tree before the oscillator's split read 1.012 (Low Light 1.00 to 1.03), within what two
pairs of runs of a scene differ by.

## Presets (µs per block, mean of two runs, against I1's mean)

309 rows. The geometric mean of the ratios is 1.039; **19 rows are more than 10% slower than I1's**, one more than 20%
(`low-light/dust/per-voice` 1.209: 2.33 to 2.82 µs). By part (geometric mean of the 54 or 67 ratios): held 1.038, chord
1.049, pattern 1.039, per voice 1.066, **idle 1.003**. The slow rows are 9 Factory, 6 Low Light and 4 Glass Rain rows: the
dust and rain textures (Low Light's, Glass Rain's and the Factory's), Low Light's arp and bass, Glass Rain's pad and the
Factory pluck. The chord total of the 54 instrument cases is 4.7% over I1's (1558.5 to 1631.2 µs).

Before the oscillator's split, the same tree in runs of the same day read 1.070, 108 rows more than 10% slower and two more
than 20% (held 1.059, chord 1.096, pattern 1.073, per voice 1.116, idle 1.003; the chord total 9.0% over I1's).

Where the rest comes from (measured by the performance review; the files of these measurements are not kept):

* **A node's buffered branch, compiled into its constant path.** I1's preset population never ran a node under a parameter
  buffer; I2's flagship (nine routes) and the example patches that put a parameter under a buffer run in the same process as
  every other preset. V8 then compiles each node's `process` with its in-loop buffered branch live, and the no-buffer path of
  every preset in the process slows. The 7-saw unison, which has no parameter table at all, rose from 5.98 to 6.92 µs per
  voice. Moving the oscillator's buffered loop into a method of its own (`processVarying`, the filter's `processSampled`
  pattern, the no-buffer loop left inline in `process`) took the figures above from 1.070 to 1.039 and the unison to 6.24.
  Sixteen other nodes have the same shape (BACKLOG X13). Because of this, a preset's figure depends on which presets share
  the process: it is a property of the comparison, not of the preset alone.
* **Each audio-rate parameter bound to a knob** costs a voice about 0.1 µs a block (a fit over 45 presets: 0.103 µs per
  audio-rate bound table per voice, 0.013 per block-rate table, R² 0.92). `RunningTable.runAudio`
  (`src/core/instrument/param-table.ts`) calls `holdsStill` every block in every voice, a 128-frame scan of the knob's global
  buffer (42 ns), plus the call chain `table.run` → `runAudio` → `commit`. A hat or a shaker voice (3 audio-rate and 3
  block-rate tables, all single knob bindings; no shipped preset has a route or a newest boundary) pays about 0.3 µs: the hat
  5.96 to 6.29 µs per voice, the shaker 5.94 to 6.28 (BACKLOG X9).
* **The idle rows' 1.003** hides about 0.15 to 0.3 µs per idle track block from the non-finite scans step 8 added
  (`sanitizeFrames` over the master input and the return and group boards: `stereo-bus.ts`, `engine.ts`, `audio-board.ts`'s
  `readFinite`), per engine, not per voice; block mode's saving offsets it on the heavy idle tracks.

A bisect over the steps, the per-preset runner on I1's own tree (`fbb08da`, 1.004 of its committed baseline) and on each step's
commit, two runs each, interleaved in one window at load 1.9 to 4.1, gave a geometric mean of 1.004 at step 3, 1.040 at step 4,
1.057 at step 5, 1.048 at step 6, 1.044 at step 7, 1.073 at step 8 and 1.070 at step 9 (measured, files not kept).

**The flagship reference voice, ADR-0015's 40 µs** (µs per block, run 1 / run 2):

| Patch | Idle | Held | Chord | Pattern | **Per voice** |
|---|---|---|---|---|---|
| Flagship with routes (3 saws, 24 dB filter, 2 envelopes, 2 LFOs, nine routes; 12 nodes) | 3.65 / 3.65 | 17.11 / 17.38 | 56.24 / 56.11 | 47.79 / 48.56 | **13.15 / 13.11** |
| I1: the voice with six chains of *Map range* and *Add* (24 nodes) | 3.41 / 3.44 | 18.09 / 17.96 | 58.90 / 58.14 | 53.04 / 52.39 | 13.87 / 13.68 |
| I0 | 3.95 / 3.95 | 32.7 / 32.3 | 112.6 / 116.8 | 101.0 / 99.6 | 27.2 / 28.2 |
| 7-saw unison through two filters | 3.69 / 3.66 | 10.11 / 10.32 | 28.71 / 28.57 | 24.61 / 24.71 | 6.26 / 6.23 |

The flagship costs 13.1 µs per voice a block, 27 µs under the 40 µs budget and 5% under I1's figure with the chains. The chains
under the engine of steps 4, 5 and 6 cost 16.4 to 16.8 µs per voice, against 13.9 at step 3 (the bisect above). The routes are
set to the chains' swings; the render differs in the cutoff, for the two reasons in
[changed-renders.md](../changed-renders.md). The unison stack, a patch with no modulation, is 6.2 (I1 6.0 and 5.9; 6.8 to 7.1
before the oscillator's split).

## Nodes (µs per block, mean of two runs, against I1's mean)

78 rows, the geometric mean of the ratios 1.035 (1.012 before the oscillator's split). Seven are more than 10% slower:

* `follower` 1.37, `smooth` 1.34, `compare` 1.19 and `controlDelay` 1.17: 0.5 to 0.8 µs rows that jump between two figures
  from process to process (run 1 read 0.72 to 0.85 where run 2 read 0.52 to 0.62, and `compare-runs.ts` flags them between the
  two runs); before the split they were within 10%.
* `filter` (0.795 to 0.957, 1.20) and `filter/stereo` (1.604 to 1.922, 1.20). Not the audio-rate flag on `cutoff`: the node
  runner calls `process` directly, with no parameter table, and never reads `rate`, and step 5 changed only the flag in
  `filter.node.ts`. The row switches between a fast mode (about 0.80 to 0.83) and slow ones (about 0.90 and 0.98) from process
  to process: I1's own tree read 0.885 to 0.977 in six harness runs on 2026-11-15, the commits of steps 3 to 11 0.90 to 0.99,
  these runs 0.99 and 0.92. The cause is not understood; it is left to the filter work of BACKLOG X8.
* `perlin` (2.03 to 2.24, 1.11; 1.09 before the split).

The `oscillator` row is 2.00 / 2.01 (I1 1.97; 1.97 / 1.99 before the split). In an interleaved check in one window, three runs
of the node runner each with the oscillator before and after the split, it read 2.01, 1.98 and 2.01 before and 1.98, 2.02 and
1.96 after: the split does not slow the no-buffer path. `gain` is 0.12 / 0.12, as at I1.

## The modulated-parameter runner (µs per block, constant against a parameter under a curve)

The table is the same as step 3's after runs and block mode's runs: for the 164 node rows with their inputs wired,
**117 are above 1.2×** (117 after step 3), 62 above 2× (62), the geometric mean of the ratios 2.29 (2.30); no row is more than 10%
worse than after step 3 (the geometric mean of the 213 rows' ratios over step 3's 1.001, with `hzToMidi/tuning` taken from its
later run, 6.05, as the [derives](../derives/README.md) README does: its files hold the sampled version). The oscillator's rows
are cheaper since its split, the constant 2.31 to 1.99 µs and the curves 2.91 to 2.64 (frequency), 3.72 to 3.33 (detune) and 2.96
to 2.66 (pitch amount), so its ratios read 1.33, 1.67 and 1.33 (1.26, 1.61 and 1.28 before). The 45 rows with no input wired
(`.../unwired`) are all above 1.2×, as there. The reasons are step 3's: a parameter that enters the signal directly is read per
frame, bit for bit, and the constant it is compared with is a node that barely costs (`constant/value` 0.05 µs, `control/*` 0.07
µs, `xyPad/*` 0.13 µs, `switch/*` 0.05 µs, the math operands 0.3 µs). Where the cost of a derive could be sampled it is: the
filter's parameters read 0.92 to 1.00 (the cutoff 0.94), the compressor's attack and release 1.04 and 1.05, `reverb` 1.13 to
1.18, `stereoReverb` 1.07 to 1.09, `lfo` 1.16 to 1.21. Above 1.2 and not at the floor are the parameters the node reads per
frame because they enter the signal (the EQ's 2.2 to 2.5; `delay/time` 2.5; `pan` 2.5; the compressor's threshold, ratio,
knee, makeup and mix, 1.5 to 1.6; `gain/gain` 1.93; `envelope` 2.15 to 2.2; `perlin` 1.6 to 1.85).

**The audio-rate parameters under a route** (`route/<type>/<param>`, µs per block, constant knob route / LFO route; the
constant graph is cheaper than at step 5 because its source now renders one frame, step 7): gain 1.13 / 3.80, filter cutoff 1.83
/ 4.63, oscillator frequency 2.18 / 5.63, oscillator detune 2.15 / 6.24. The routed figures are step 5's (3.88, 4.69, 5.78,
6.52) to within 5%.

**The executor rows** (an insert graph with the empty graph as the floor, constant / automated): gain 0.85 / 1.09, filter 1.50
/ 1.65, oscillator 1.87 / 2.64, LFO 3.20 / 3.81 (I1: 1.91, 3.96, 1.41, 1.18 as ratios, the mean of its two runs; now 1.29, 1.10, 1.41, 1.19).

## Allocation

`run-1/cpu-alloc.json`, bytes per block after warm-up: *Drop* 1160.7, *steal* 79.3 (the flagship with routes; 79.3 with the
chains), *automation* 35.8, *no-notes* **0**, *arrangement* 96.4, *session-audio* 32.0, *count-in* **0**, *arp* 140.6, *routed*
**0**, *sets* **0**, *newest* **0**, *telemetry* **0**, no collection in any window, and all 140 node rows (78 plain, 62 under a
curve) **0**. They are I1's figures for the scenes I1 ran (*Drop* 1161, *steal* 79, *automation* 36, *arrangement* 95 to 96, *session-audio*
32, *arp* 141) and the step ledgers' for the rest; `compare-runs.ts` flags no row against the run taken before the oscillator's
split.
