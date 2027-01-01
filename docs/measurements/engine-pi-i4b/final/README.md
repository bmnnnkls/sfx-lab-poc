# Engine PI, I4b step 11: the engine after I4b

**Question.** What does the engine cost and allocate after I4b (switches, sleep, power states, the routing nodes, a Note node that
writes only the outputs something reads), against I4a's engine ([engine-pi-i4a/final](../../engine-pi-i4a/final/README.md))? The plan's check:

* The harness against I4a's baseline: no scene and no preset more than 10% slower without a note in "Changes made while implementing";
  the 0 µs pairs; the note-on blocks; the walk's time; the routing nodes' rows; X23's rows sorted.
* The allocation probe: every scene at I4a's figures or below, the switch, sleep and routing scenes at 0.
* The worklet trace: the `steady` runs' first callback under the 2.127 ms limit, five on one scene (read by hand, BACKLOG P7).
* `render-references.ts --verify` against step 7's set.

**Method.** Both codes ran in one session, since the stored I4a figures no longer fit the machine (step 6's ledger). I4a's code is the
detached checkout `i4a-base` at `e86b154`, the tree is `4e735e5` (I4b's code; the working tree was clean, the harness files record no dirty
file), each run from its own folder, so the two trees never shared a process. The four timing runners (`engine-cpu`, `engine-nodes`,
`engine-presets`, `engine-modulation`, native runner, `npm run measure`) ran in the order **I4a, tree, tree, I4a**, one runner at a time,
each started below a 1-minute load of 6 (it was 2.3 to 5.3). Each tree's two runs went through `compare-runs.ts`; across the trees each
row's mean of the two runs is taken on both sides (`scripts/ratios.mjs`; `compare-runs.ts` compares single medians and flags the rows only
one file has, so its cross-tree output, in `compare/`, is for reading, not for the verdict). A row more than 10% over across the trees was
run again, once more on both trees in the same order (`rerun-1`, `rerun-2`, `i4a-rerun-1`, `i4a-rerun-2`; the nodes and presets runners
only, as those held the rows). Allocation and builds: tree once, I4a once (same day), and one more of each on the tree and, for the build,
on I4a, because the first figures moved (below). Dormancy and note-on: tree only; I4a has no such runner.

**Runs.** 2026-12-03, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks, Chromium 156 for the worklet. Every
timing run is a baseline (the field is true in each file). `loads.txt` has the `uptime` lines before and after every run, the worklet
runs included. Raw files:

| Folder | Holds |
|---|---|
| `run-1`, `run-2` | the tree: `cpu-scenes`, `cpu-nodes`, `cpu-presets`, `cpu-modulation`; in `run-1` also `cpu-alloc`, `cpu-builds`, `cpu-build-slices`, `cpu-build-garbage`, `cpu-dormancy`, `cpu-voice-pair`, `cpu-sleeping-return`, `cpu-walk`, `cpu-noteOns`, `cpu-noteOnUses`; `run-2` also `cpu-alloc` and the build files (the repeat) |
| `i4a-run-1`, `i4a-run-2` | I4a's code, the same four, and `cpu-alloc` and the build files (run 1 both; run 2 the build files) |
| `rerun-1`, `rerun-2`, `i4a-rerun-1`, `i4a-rerun-2` | the second look at the nodes and presets rows over 10% |
| `compare/` | `compare-runs.ts`'s output for each pair: the tree's two runs, I4a's two runs, and the tree against I4a, run by run |
| `ratios.json`, `ratios-rerun.json`, `scripts/` | the row-by-row means and ratios, and the three scripts that made them and the allocation table |
| `golden.txt`, `verify.txt` | `npm run golden` and `render-references.ts --verify` |
| [../worklet](../worklet/README.md) | the five worklet reports |

```sh
# in each tree's folder, in the order I4a, tree, tree, I4a; MEASURE_OUT_DIR is a folder outside the checkout
for runner in cpu nodes presets modulation; do   # uptime first: wait until the 1-minute load is below 6
  MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/engine-$runner.measure.test.ts
done
MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/engine-alloc.measure.test.ts   # and engine-build, engine-dormancy, engine-note-on
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
node docs/measurements/engine-pi-i4b/final/scripts/ratios.mjs <folder holding run-1, run-2, i4a-run-1, i4a-run-2>
```

## What holds and what does not

| Claim of the check | Result | The number |
|---|---|---|
| No scene more than 10% slower than I4a | holds | worst *low-light/7-drop* 1.045; geometric mean of the 20 rows 0.975 |
| No preset more than 10% slower than I4a | **does not hold for one row** | *low-light/drone/idle* 6.69 to 7.48 µs, 1.118; the second look 1.104; no other row above 1.075 |
| The 0 µs pairs | holds in 6 of 7 | the switched-off, off-reader, unwired and selector pairs, and both voice pairs, read within their floors; the sleeping return reads 0.120 µs over the empty one (floor 0.018): **does not hold** |
| The note-on blocks | does not hold against their floors | with three oscillators stored off 3.06 µs against 2.73 for one oscillator (floor 0.10, +0.33); by velocity 3.22 (+0.49); the module uses 3.24 (+0.48) and 3.75 (+0.99) |
| The walk's time | measured, no I4a figure | 406 µs a block toggled, 403 static |
| The routing nodes' rows | measured, new rows | 0.07 to 0.26 µs a node (table below) |
| X23's 43 rows | holds | 43 of 43 within 0.952 to 1.036 of I4a's, geometric mean 0.997 (the sort is in [../x23-rows.md](../x23-rows.md)) |
| Allocation: every scene at I4a's figures or below | **does not hold for two scenes** | *Drop* 5.14 against 0.57, *arrangement* 4.42 and 4.97 against 1.56 (reproduced in a second run); the others below |
| Allocation: the switch, sleep and routing scenes at 0 | **does not hold for five of the new scenes** | *switch* 0, *switch-use* 0, *sleep* 0, *routing* 0; *switch-bypass* 0.869, *dormancy* 2.901, *sleep-knob* 7.947, *power* 1.643 and *power-unread* 1.643 |
| Worklet: first callback under 2.127 ms | holds | five `steady` runs of *Drop*, 1.116 to 1.325 ms, no underrun |
| `render-references.ts --verify` against step 7's set | holds | 61 of 61 hashes, 0 mismatches; `npm run golden` 184 passed |

Not in the plan's check and not what the owner expected: the **build is slower than I4a's** (next sections).

## Scenes (ms per block, mean of two runs on each side)

Geometric mean of the 20 ratios **0.975**; the sum of the 20 rows 3.172 ms to 3.150. The busiest, Low Light *6-build*, 0.2345 to 0.2418 (1.031).
Above 1: the Low Light scenes but *5-break* (0.978) 1.006 to 1.045 (*7-drop* 0.1920 to 0.2007 the largest) and Glass Rain *1-fog* to *5-storm* 1.010 to 1.028 (*6-clearing* 0.990). The
small scenes read lower, as they did at I4a's own step 7 against I3b's (*demo/3* 0.852, *demo/4* 0.744, Starters *1-start* 0.817; 0.4 to 5 µs
rows). The arpeggio scene 0.7157 to 0.6684 (0.934). Between the runs of one tree `compare-runs.ts` flags *demo/2* in the tree (0.0227, 0.0273) and
the arpeggio scene in I4a (0.7762, 0.6551).

## Presets (µs per block, mean of two runs, tree against I4a)

319 rows, the same set as I4a's. Geometric mean **1.005** (held 1.010, chord 0.996, pattern 0.999, idle 1.033, per voice 0.990); 0 rows more than
10% faster. **One row is more than 10% slower: *low-light/drone/idle*, 6.687 to 7.476 (1.118)**; in the second look 6.756 to 7.458 (1.104); the
tree's four runs read 7.454, 7.498, 7.460, 7.456 and I4a's four 6.676, 6.697, 6.719, 6.792 (the mean of all four on each side: 1.111). It is an idle row (no voice sounds); X23's
list has two idle rows with no cause found (*drops* and *fm-bell*), this one is not among the 43. The next rows: *organ-stab/idle* 1.075,
*clap/pattern* 1.070, *hat/held* 1.068, so the idle rows are 3.3% over on average. Within one tree the two runs flag no preset row.

## Nodes and modulated parameters

90 node rows (9 new: the routing nodes and `note/reads-pitch-gate-velocity`) and 328 modulated-parameter rows (11 new); the 81 and 317 old rows:
geometric mean **0.992** and **0.996**, none above 1.046 in the modulated rows. Nodes: `node/follower` read 0.496 to 0.679 (1.370) in the first
look; in the tree's repeat it reads 0.532 on both runs, and the tree's own first two runs read 0.82 and 0.54. I4a's two runs read 0.499 and 0.492, then
0.491 and 0.777 in the repeat. So both trees jump between two figures from process to process, as the jumpers have since I2. In the repeat `node/quantize` (0.619 to 0.684, 1.105) and `node/schmitt` (0.966 to 1.066,
1.103) are over 10%, and `node/schmitt` read 0.874 in the first look: all three are 0.5 to 1 µs rows. `node/note` 0.254, 0.245 (I4a 0.258, 0.245);
`oscillator` 1.169, 1.153 (1.230, 1.169); `filter` 0.479 (0.483); `sampler` 1.60 (1.65, 1.61); `comb` 1.09 (1.09, 1.06).

The routing nodes (µs a block, the tree's four runs agree to 0.01):

| Node | Mono | Stereo |
|---|---:|---:|
| `audioSelector` | 0.108 | 0.217 |
| `audioRouter` | 0.098 | 0.200 |
| `crossfader` | 0.128 | 0.260 |
| `audioSwitch` | 0.099 | 0.199 |
| `note` with the three outputs a voice reads (`note/reads-pitch-gate-velocity`) | 0.071 | |

Their modulated rows read 0.098 to 0.116 µs, the crossfader's `position` 0.926.

## The 0 µs pairs, the walk and the note-on blocks (`run-1`, the tree only)

Each pair is the same graph with the branch and without it (µs a block); `above` is the median with the branch minus the median without.

| Pair | with | without | above | floor | within |
|---|---:|---:|---:|---:|---|
| switched off | 1.337 | 1.323 | 0.014 | 0.061 | yes |
| off-reader | 1.323 | 1.320 | 0.001 | 0.011 | yes |
| unwired | 1.334 | 1.319 | 0.015 | 0.030 | yes |
| selector | 10.246 | 10.231 | 0.030 | 0.081 | yes |
| voice (off-reader, 8 voices of 4 lanes) | 375.9 | 370.6 | 5.8 | 206 | yes |
| voice, local | 383.4 | 370.6 | 9.4 | 62.7 | yes |
| sleeping return, with a reverb | 0.711 | 0.592 (empty) | 0.120 | 0.018 | **no** |

The voice pair reads +5.8 and +9.4 µs, inside floors of 206 and 63; the flagship's pair has read about +14 µs outside its floor in earlier runs.

**The walk** (the flagship at 32 voices of 4 lanes, `cpu-walk.json`): a voice's walk 1.97 µs running (trials 3.0 down to 1.7), 2.69 with its level
off; a block with the switch toggled **406 µs**, static 403; toggled in 3 voices 369, static 387; a chord's note-on 801 µs, static 771. The
same walk has read 340 and 430 µs by the folder its tree lies in, so 406 and 403 are the numbers of this folder and this day.

**The note-on blocks** (µs a note-on and the block it starts in, 300 note-ons a trial, velocity 0.4; floor 0.102 and 0.096):

| Voice | µs | above the one-oscillator voice | within the floor |
|---|---:|---:|---|
| one oscillator | 2.731 | | (the reference) |
| four oscillators on | 6.956 | 4.225 | no |
| four, three stored off | 3.063 | 0.332 | no |
| four, three off by the velocity | 3.219 | 0.488 | no |
| one use of a layer module | 2.756 | | (the reference) |
| four uses on | 7.356 | 4.600 | no |
| four uses, three stored off | 3.238 | 0.482 | no |
| four uses, three off by the velocity | 3.746 | 0.990 | no |

A stored-off oscillator costs a note-on about 0.11 µs, a velocity-off one about 0.16 µs, a stored-off use about 0.16 and a velocity-off use about 0.33 µs; each is above the floor of 0.1 µs, so none of the four
reads as free.

**Against step 4** (`88d7943`), same hour, two runs each, µs above each voice's own reference (the one-oscillator voice, the one-use voice;
values in [build-by-step](build-by-step/build-by-step.txt)):

| Voice | step 4 | head (`4e735e5`) |
|---|---|---|
| four oscillators, three stored off | +0.04, +0.12 | +0.29, +0.32 |
| four oscillators, three off by velocity | +0.28, +0.30 | +0.53, +0.56 |
| four uses, three stored off | +0.17, +0.18 | +0.35, +0.52 |
| four uses, three off by velocity | +0.60, +0.62 | +0.97, +1.02 |

In absolute terms the uses are flat or lower at head: off by velocity 3.94 to 3.96 µs at step 4, 3.79 to 3.81 now; stored off 3.51 to 3.52, now 3.19
to 3.29. The one-use reference fell from 3.34 to 2.77 to 2.83, so most of the rise in the difference is the cheaper reference. The oscillator
rows rose by about 0.07 µs (stored off) and 0.1 µs (by velocity). The floors moved from 0.12 to 0.43 between runs of one code.

## Build time and the constant (`run-1`, `run-2`; `i4a-run-1`, `i4a-run-2`)

**The build is slower than I4a's, in the same session, from the first look.** `instrumentFromPatch` for the flagship voice (median ms to build; heap
MB, the growth over four builds between forced collections), two runs each:

| Build | I4a ms (run 1, run 2) | Tree ms (run 1, run 2) | I4a heap MB | Tree heap MB |
|---|---|---|---:|---:|
| 8 voices × 1 lane (10 copies) | 0.91, 0.96 | 1.33, 1.27 | 0.74 | 0.89 |
| 32 × 1 (34) | 2.23, 2.51 | 3.61, 3.70 | 2.26 | 2.68 |
| 32 × 4 (136) | 5.53, 7.15 | 8.38, 8.41 | 8.53 | 10.07 (+18%) |
| 16 × 8 (144) | 5.80, 5.58 | 12.08, 12.53 | 8.93 | 7.72 (-13%) |
| 32 × 8 (272) | 9.28, 13.81 | 17.50, 20.82 | 16.86 | 19.86 |

The builds in slices (`BUILD_UNITS_PER_BLOCK` 48; the figure held against 0.3 ms is `p99Uncollected`, the p99 of the slices no collection fell in):

| Row | I4a (run 1, run 2) | Tree (run 1, run 2) |
|---|---|---|
| the shipped content's 75 plans, warmed (`real@48`), p99Uncollected ms | 0.360, 0.340 | **0.601, 0.617** |
| the same, p99 of all slices | 0.626, 0.836 | 1.271, 1.358 |
| the same, cold (`real-cold@48`), p99Uncollected | 0.334, 0.366 | 0.695, 0.669 |
| the flagship at 32 × 4 at 48: slices, units, median, p99 | 39, 1841, 0.093, 0.152 (run 2: 0.106, 0.219) | 39, 1841, 0.140, 4.892 (run 2: 0.139, 5.063) |
| the flagship at 24 and at 96: median, p99 | 0.061, 0.127 and 0.179, 0.928 | 0.074, 0.148 and 0.252, 5.717 |
| the 80-node voice at 32 voices, 2861 units: median, p99 | 0.098, 0.307 | 0.127, 4.459 |

The unit counts are the same as I4a's, so the plan's cost model is unchanged; the time per unit is not (a slice's median 0.093 to 0.140 ms). The
tree's slice p99 is **0.60 to 0.62 ms, twice the 0.3 ms the owner holds it to** (I4a's own figure is 0.325, and 0.34 to 0.36 in this session); the
flagship's p99 of 4.9 ms is a slice a collection fell in. An edit of the 80-node voice at 32 voices allocates **14.0 to 14.8 MB of heap** (I4a
6.9 to 8.2) and leaves 4.7 to 6.2 live (I4a 3.5 to 4.3); its buffers 2.1 to 2.9 MB (2.2 to 2.4). 

Per commit (`build-by-step/`: the builds of each commit from step 1 to head, run twice where a column shows two figures, in one session, `a` then `b`; the
figures are in `build-by-step.txt`, extracted by `ex.mjs` from the JSON files, which are not kept for their size; the run loads in `loads.txt`):

| commit | p99 uncollected ms (a, b) | 32x4 ms (a, b) | 16x8 ms (a, b) | allocated per edit, count / node, MB (a) | live, count, MB (a) |
|---|---|---|---|---|---|
| `e86b154` (I4a) | 0.359, 0.351 | 5.56, 5.71 | 5.95, 5.87 | 7.94 / 6.98 | 4.11 |
| `faab2e7` (step 1) | b: 0.378 | b: 5.46 | b: 5.70 | b: 8.03 / 6.99 | 4.13 |
| `cc26db4` (step 2) | 0.605, 0.506 | 6.68, 5.95 | 7.45, 6.00 | 10.10 / 9.41 | 5.25 |
| `88d7943` (step 4) | 0.629, 0.629 | 6.07, 6.11 | 5.86, 6.11 | 10.59 / 9.93 | 5.31 |
| `5f4adc7` (step 6) | 0.558, 0.647 | 6.90, 7.22 | 6.14, 5.94 | 10.57 / 9.88 | 5.34 |
| `3b943a0` (step 7) | 0.591, 0.611 | 7.99, 8.30 | 12.35, 11.93 | 14.81 / 14.69 | 6.55 |
| `03905a9` (step 8) | b: 0.595 | b: 12.57 | b: 12.91 | b: 17.49 / 17.74 | 7.40 |
| `2d96337` (step 9) | 0.615, 0.636 | 12.19, 12.53 | 11.97, 12.25 | 17.58 / 17.68 | 7.38 |
| `c80cbe8` (step 10) | 0.613, 0.608 | 8.83, 8.30 | 13.92, 12.11 | 14.28 / 13.95 | 5.91 |
| `4e735e5` (head) | 0.606, 0.647 | 8.28, 8.73 | 12.22, 12.51 | 14.25 / 14.05 | 5.91 |

**Measured:** the slice p99 jumps at step 2 and stays. At step 7 the 16x8 build time doubles and an edit's garbage goes from 10.6 to 14.8 MB. At
step 8 the 32x4 build goes from 8 to 12.6 ms and the garbage to 17.5 MB. Step 10 takes the 32x4 build and the garbage back, not 16x8. **Inferred, not
proved:** the cause inside those steps. The reviewer read the diffs of steps 2 and 7 only, and inferred per-node maps and sets and per-copy switch state
for step 2, and per-copy reason bytes, clocks and silence state for step 7. The machine's load average went to 5.3 to 7.2 (one minute) during the runs
(`loads.txt`).

## Allocation (`run-1`; bytes per block; I4a's figures from `i4a-run-1`, taken the same day)

Scenes that moved or did not hold (the tree's three trials in `run-1/cpu-alloc.json`; `run-2/cpu-alloc.json` is a second run of the tree):

| Scene | I4a | Tree run 1 | Tree run 2 |
|---|---:|---:|---:|
| *Drop* (`low-light/7-drop`) | 0.569 | **5.136** | **5.136** |
| *arrangement* | 1.557 | **4.416** | **4.971** |
| *steal* | 0.848 | 0.741 | 0.848 |
| *arp* | 1.707 | 1.707 | 1.707 |
| *live-arp* | 0.868 | 0.868 | 0.839 |
| *unison-sets* | 7.008 | 7.008 | 7.008 |
| `graph/stereo-voice` | 0.134 | 0 | 0 |

*automation*, *no-notes*, *session-audio*, *count-in*, *routed*, *sets*, *newest*, *telemetry*, *bent*, *bent-still*, *unison*, *live-arp-held* and the
other graph rows read 0 in both codes (*session-audio* and *newest* have one trial each at 0.48 and 2.30 in one run, the median 0).

The new scenes (no I4a row), run 1 and run 2: *switch* 0 and 0, *switch-use* 0 and 0, *sleep* 0 and 0, *routing* 0 and 0 (a trial each in 0.43 and 0.71), *switch-bypass* 0.869 and
0.869 (a trial each in 3.35 and 0), *dormancy* 2.901 and 2.901, *sleep-knob* 7.947 and 7.947, *power* 1.643 and 1.643, *power-unread* 1.643 and 1.643.
**Node rows:** 164 in the tree, 148 in I4a; the new routing rows are 0 except `audioSelector/curve` and `audioRouter/curve` at 0.085 (all other node rows 0). No
collection fell in any window of either file. The residues that are code that runs once a note are the owner's accepted ones (BACKLOG X24); *Drop*
and *arrangement* are higher than the accepted figures and are named here as measured.

## The worklet, the golden renders

The worklet runs are in [../worklet/README.md](../worklet/README.md): five `steady` runs of Low Light *Drop*, first callback 1.116 to 1.325 ms (I4a's
five on the scene 1.002 to 1.067), no underrun. `npm run golden`: 184 passed (`golden.txt`). `render-references.ts --verify` against the manifest of
`3b943a0` (step 7's set, in [../references.json](../references.json)): 61 of 61 hashes match, 0 mismatches, and the 61 WAVs of the same commit
also checked (`verify.txt`).
