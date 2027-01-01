# Baselines

Numbers worth comparing against, taken from the rounds' implementation notes. Each row says when, on which commit or
round, and how it was measured. The machine is an Apple Silicon Mac, often under load. Load moves these numbers, so to
compare two builds, measure both in the same session, interleaved
([gotchas](../dev/gotchas.md#measuring)). Raw campaign evidence is in [`measurements/`](../measurements/README.md).

## UI work per second while playing

`scripts/profile-status.cjs`: one run per setup, 10 s after 2 s of warm-up, headless Chromium at 1500 × 1000; the dev
server for component renders and `vite preview` for script time. Setups are described in the script's header.
Latest: round 11b (2026-10-29, load average 5 to 8).

| Per second | `editor` | `four` | `groups` | `pinned` | `wave` |
|---|---:|---:|---:|---:|---:|
| Component renders (dev) | 145 | 173 | 87 | 145 | 56 |
| Script ms (production) | 15.3 | 16.7 | 15.5 | 16.5 | 14.6 |

* Component renders are the stable signal: they have matched since round 2 (`editor` 144–145, `four` 173). A change
  of even one is worth explaining.
* Script time is noisy. 11a's build profiled again beside 11b's on the same machine gave `editor` 12.6 / 13.3 ms
  against 13.0 / 13.5 ms. Compare only within one session.
* In `wave`, the only status readers are `WavePlayhead` (29/s, the status rate) and `LevelMeter` (27/s). The editor's
  own components render 0 times.

Round 11c-1 (2026-10-31, load average 4 to 6), `wave` only: 56 component renders and 13.8 to 15.2 script ms a second; the new
toolbar, status bar and scale components (`ProcessMenu`, `ViewMenu`, `EditorSettings`, `WaveStatus`, `LaneScale`)
render 0 times.

Round 11c-2 (2026-10-31, `f8b3560`, load average 4 to 6), `wave` only, its setup adding two markers, a region and the
loop: 56 component renders and 12.6 script ms a second; `MarkLane` renders 0 times.

Round 11c-3 (2026-10-31, `3ac4f0d`, load average 3.5 to 4.5): `wave` 56 component renders and 12.8 script ms a second;
`wave-split` (the second pane open on the playing sample) 85 and 11.6, `WavePlayhead` 58 (one per pane, at the status
rate); `WavePane`, `PaneTitle` and `PaneSplitter` render 0 times.

Round 11d-1 (2026-10-31, `0dc9fd5` and `79c090d`, load average 4 to 6, four interleaved pairs): `wave` 56 component
renders and 13.9 script ms a second on average (12.9 to 15.4); `wave-spectrum` (the lanes on the spectrogram, filled
in) 56 and 14.5 (13.1 to 16.0); `wave-split` 85 and 14.8. `DetailView`, `WaveLane` and `LaneScale` render 0 times. A
single pair varies by ±2 ms.

Round 11d-2 (2026-10-31, `6d134da`, load average 4 to 5): `wave` 56 and 15.2; `wave-split` 85 and 15.1;
`wave-spectrum`, its setup now drawing a box in the spectrogram (so ▶ loops the box's time range), 57 and 11.2 to 14.7:
`WavePlayhead` renders 29 times a second, at the status rate. `DetailView`, `WaveLane`, `WaveStatus` and `LaneScale`
render 0 times.

Round 12a (2026-11-04, `9ac535f`, load average 9 to 10): `editor` 87 component renders and 14.2 script ms a second
(145 before: the arrangement drew one playhead per lane, three on the Starter, and now draws one); `groups` 58 and 10.0
(87 before: the arrangement's playheads ran while scene 1 played, and now show only in arrangement mode); `wave` 56 and
11.3, unchanged. `ArrangementView`, `ArrangementRegion` and the headers render 0 times; `ArrangementPlayhead` 29.

Round 12b (2026-11-04, `6353599`, load average 5 to 7): `editor` 87 and 13.5; `groups` 58 and 15.1; `loop`, new (the
`editor` setup with three markers and a one-bar brace turned on, so the arrangement loops while measured), 87 and
16.9. `ArrangementMarks` and `ArrangementMarkLines` render 0 times: they subscribe to the project, not the status.

Earlier tables: [round 2](../archive/ui-redesign/PLAN-round-2-shell.md#changes-made-while-implementing) (the
first, with base comparisons), [round 11a](../archive/ui-redesign/PLAN-round-11a-stereo-and-the-pyramid.md#changes-made-while-implementing),
[round 11b](../archive/ui-redesign/PLAN-round-11b-in-place-edits.md#changes-made-while-implementing).

## Wave editor

Chromium (Playwright's headless shell), median of 7 runs for the pyramid and 5 for the flow, load average 5 to 9,
round 11b step 8 (2026-10-29). The measuring script is not committed ([BACKLOG](../BACKLOG.md#verification-debt) V8).

| 120 s stereo, 48 kHz | Time |
|---|---:|
| `buildPeakPyramid` (full build) | 19.3 ms (11.7 ms in 11a, unloaded) |
| `updatePeakPyramid`, a fade over the last 0.5 s | 0.2 ms |
| `updatePeakPyramid`, a delete of the first second (a full rebuild) | 19.5 ms |

`selectionLevels` (the status bar's peak and RMS), round 11c-1 step 3 (2026-10-31), Chromium 156 (Playwright's) on
the dev server's modules, median of 7 runs after 2 warm-ups, load average 4 to 6, `scripts/measure-selection-levels.cjs`:

| 120 s stereo, 48 kHz | Time |
|---|---:|
| `selectionLevels`, the whole of it, stereo | 11.5 ms |
| `selectionLevels`, the whole of it, one channel | 7.0 ms |
| `selectionLevels`, a tenth of it, stereo | 1.2 ms |

*Revert to original* and the zero-crossing search, round 11c-2 step 7 (2026-10-31, `f8b3560`), Chromium 156
(Playwright's) on the dev server's modules, load average 4 to 6, `scripts/measure-revert-and-zero.cjs`:

| 120 s stereo, 48 kHz | Time |
|---|---:|
| `revertSample` after one in-place edit (read, decode, commit) | 44.9 ms |
| the same, the first time (the engine is sent the audio too) | 75.2 ms |
| `decodeAudio` of the original alone (16-bit WAV) | 43.7 ms |
| `nearestZeroCrossing` at the widest zoom (46,080 frames either way), on a sine | under 0.001 ms |
| the same on a constant (no crossing: the whole reach read) | 0.22 ms |

Opening the second pane, round 11c-3 step 5 (2026-10-31, `3ac4f0d`), Chromium 156 (Playwright's) on the dev server's
modules without the app, load average 3.5 to 4.5, `scripts/measure-second-pane.cjs`, from the call to the pane's
working copy:

| 120 s stereo, 48 kHz | Time |
|---|---:|
| on another sample than the first pane's (read, decode, pyramid), median of 3 | 66.7 ms |
| the same, the first run | 107.8 ms |
| on the first pane's sample (shared: nothing decoded) | 0 ms |

The spectrogram, round 11d-1 step 6 (2026-10-31, `79c090d`), Chromium 156 (Playwright's) on the dev server's modules
without the app, load average 2.6 to 3.3, `scripts/measure-spectrogram.cjs`, FFT 2048, the worker:

| 120 s stereo, 48 kHz | Time |
|---|---:|
| from *Spectrogram* to the view's columns (25 s at 600 frames a pixel), median of 3 | 239 ms |
| from *Spectrogram* to the whole pyramid (45.4 MB) | 930 to 950 ms |
| the longest main-thread task while it fills (the observer saw a 60 ms test task) | none over 50 ms |
| one redraw of two 1400 × 300 lanes from the pyramid (`spectrumColumnsFor`, `paintSpectrum` twice) | 11.3 to 11.9 ms |
| `updateSpectrumPyramid` after a 1 s Gain at 60 s (copying the untouched columns) | 5 to 15 ms |
| the edit's result refilled after the edit (98 base columns) | 9 to 10 ms |
| the edit's longest task, spectrogram on / waveform only (P5) | 104 to 130 / 98 to 123 ms |
| a view's columns on demand at 50 frames a pixel, 1400 px (2100 columns a channel) | 131 to 145 ms |
| one base column of one channel, main thread | 41 µs |

Band gain, round 11d-2 step 5 (2026-10-31, `6d134da`), the same script and setup, load average 3 to 5, two runs: band
gain (200 Hz to 2 kHz, −12 dB, both channels) through the app, applied in the spectrum worker. The longest task is the
edit's own encode and hash ([BACKLOG](../BACKLOG.md#performance) P5); the last column is the same edit applied on the
main thread, one task.

| 120 s stereo, 48 kHz, band gain over | to the result | longest main-thread task | spectrum refilled | on the main thread |
|---|---:|---:|---:|---:|
| 1 s | 123 to 125 ms | 107 to 109 ms | 11 to 12 ms | 14 to 16 ms |
| 10 s | 204 to 227 ms | 108 to 116 ms | 82 ms | 95 to 98 ms |
| the whole sample | 1.24 to 1.25 s | 95 to 113 ms | 936 to 937 ms | 1.0 s |

| In-place edit flow, stereo | apply | encode | hash | store | total |
|---|---:|---:|---:|---:|---:|
| 5 s | 0.2 ms | 1.7 ms | 0.9 ms | 1.4 ms | 4.2 ms |
| 120 s | 2.9 ms | 44 ms | 20 ms | 34 ms | 100.9 ms |

## Arrangement

`scripts/measure-long-timeline.cjs` (2026-11-04, `9ac535f`, production build, headless Chromium, load average 9 to 10):
a region at beat 4000 and one at 0 at the closest zoom (256 px a beat) make each lane 1,025,976 px wide. Five seconds
of sideways wheel scrolls and ⌘-wheel zooms out and back in gave no long task (none over 50 ms).

## Library tree

The near-limit case of `tests/browser/library/library-tree.smoke.spec.ts` (2026-11-05, library phase 1, production build,
Chromium 156 via Playwright, Apple M3 Pro, load averages 6 to 8, `ba349a2`): a catalog of 1024 folders (32 top-level, 31 inside
each) and 4096 items (a quarter presets). A search matching 238 rows took 28–36 ms to the next frame, clearing it (a full
re-render of the collapsed tree, 34 rows) 14–21 ms, and opening a top-level folder 14–19 ms. Raw numbers in
[measurements/library-tree-near-limit.json](../measurements/library-tree-near-limit.json). The threshold for
virtualizing the tree is 100 ms.

Redone in library phase 7 (2026-11-05, `f25c5a3`, same machine, load averages 7 to 11), with a second pass that opens
*This project* and the Factory as well (83 rows, four roots searched together): over three runs every search,
re-render and folder opening took **9–36 ms** (the collapsed tree alone: search 26–36, clear 13–20, expand 9–20; all
roots open: search 22–33, clear 14–28, expand 10–18). The JSON now holds this run, with phase 1's ranges in its note.

The Factory catalog (library phase 6, 2026-11-05, `95ad59a`, the main development machine): 49 items, 14 folders and 37
revisions, **524 900 bytes** of JSON. `createFactoryCatalog` took **80, 96 and 103 ms** in Chromium on the dev build
(three cold loads in the app's preview pane, read from the `sfxlab:factory-catalog` performance measure) and 85–150 ms
in Node under Vitest (the first build of a process the slower); `validateLibraryCatalog` on it about 75 ms. The plan's
threshold for building it in an idle callback is 150 ms.

## Audio engine

The newest engine figures are [Engine PI, I4b](#engine-pi-i4b), taken against I4a's code in one session; the worklet's first callback limit (2.127 ms) was set in [I4a's section](#engine-pi-i4a). The F1 capacity campaign (2026-10-19) set the
accepted worklet results (first callback 3.265 ms against a 2.667 ms budget, +27/+30% no-lane overhead), which are in
[STATUS](../STATUS.md#accepted-limits); the method and raw data are in [measurements/f1-fix](../measurements/f1-fix/README.md)
and [`scripts/review-benchmark/`](../../scripts/review-benchmark/README.md).

**Timeline automation** (round 12c, 2026-11-06, `9f37962`, the development Mac, load average 13 to 25 from other work,
Node through Vitest; `MEASURE=1 npx vitest run tests/measure/timeline-automation.measure.test.ts`). Engine time per
128-frame block at 48 kHz, 16 instrument tracks each holding a note, median of five 10 s runs:

| Case | ms per block |
|---|---|
| Arrangement, no lanes | 0.289 (best of three runs 0.261; the commit before the round, best of three 0.260) |
| Arrangement, a volume lane per track on the timeline | 0.687 |
| Session, the same lanes in playing clips | 0.708 (the commit before the round: 0.664) |
| Session, no lanes | 0.254 |

Runs varied by up to 70% at that load; the no-lane figures agree on their best runs, as they should, since a project
without lanes in the playing mode takes the same block path as before. An edit's automation signature
(`project-sync` compiles and stringifies on every edit) for 16 owners × 4 lanes × 512 points: 0.09 ms to compile,
2.65 ms to stringify 1.2 MB.

`timeline-automation.measure.test.ts` now runs natively, as `npm run measure -- tests/measure/timeline-automation.measure.test.ts`
([verification](../dev/verification.md#the-cpu-harness)), and reads 2 to 4× below the Vitest figures above. Vitest's module runner accounts for about 2× of that
([gotchas](../dev/gotchas.md#measuring)); the rest is likely the load the round-12c figures were taken at (13 to 25). Compare a
new run with these figures only after running the old commit natively too, on a quiet machine.

## Engine PI, I0

What a block costs and allocates today, the starting point of every later iteration of the engine PI
([BACKLOG](../BACKLOG.md#engine) X1). Taken on 2026-11-07 on an Apple M3 Pro (12 cores), Node v24.22.1, darwin arm64,
48 kHz, 128-frame blocks, through `npm run measure` (the native runner: the default Vitest config makes the engine about
2× slower and is never a baseline). A run is a baseline only when the 1-minute load average is below half the cores (6)
before and after; every run here is, except the first allocation run (load 7.56 to 3.72; allocation does not depend on
load). Each CPU figure is the median of five trials, taken as two runs back to back; `compare-runs.ts` flags no row (over 10%)
between them. Commits: scenes and nodes `3c6d304` (load 1.99 to 2.38), presets `aae7f2f` (3.54 to 4.49), allocation
`da02c12`. Full tables, the method and the commands are in [measurements/engine-pi-i0](../measurements/engine-pi-i0/README.md).

**Scenes** (ms per block, run 1 / run 2; 2 s warm-up, five 1 s trials; a block is 2.667 ms of audio):

| Scene | Run 1 / run 2 | Sounding voices |
|---|---|---|
| Low Light 6 Build | 0.337 / 0.331 | 14 |
| Low Light 7 Drop | 0.297 / 0.313 | 10 |
| Glass Rain 5 Storm | 0.305 / 0.305 | 13 |
| Glass Rain 4 Garden | 0.296 / 0.298 | 12 |
| Low Light 4 Hook | 0.278 / 0.278 | 10 |

The busiest scene uses about 13% of one core. The other 14 scenes (both examples, the demo project, the Starters) are in
the README, 0.014 to 0.250.

**Nodes** (µs per block, run 1 / run 2; each registered type alone on the harness's non-zero inputs, 71 mono rows and 7
stereo rows). A node alone is a lower bound for an engine, which adds about 0.3 µs per node. The ten most expensive mono
nodes, and the stereo rows apart (two copies on their channels, about 2× mono):

| Mono | µs per block | | Stereo | µs per block |
|---|---|---|---|---|
| `pitch` | 11.19 / 11.16 | | `compressor` | 11.73 / 11.72 |
| `stereoReverb` | 9.32 / 9.07 | | `delay` | 3.30 / 3.38 |
| `compressor` | 5.89 / 5.85 | | `comb` | 2.62 / 2.69 |
| `reverb` | 4.37 / 4.45 | | `eq` | 2.21 / 2.19 |
| `gainToDb` | 3.22 / 3.24 | | `filter` | 2.14 / 2.13 |
| `perlin` | 3.02 / 2.96 | | `gain` | 0.75 / 0.74 |
| `dbToGain` | 2.88 / 2.86 | | `trackIn` | 0.22 / 0.22 |
| `pingPong` | 2.74 / 2.73 | | | |
| `hzToMidi` | 2.70 / 2.66 | | | |
| `sampler` | 2.63 / 2.74 | | | |

The math nodes cost 1 to 3 µs, as much as a filter.

**The reference voice, O7's starting point** (µs per voice per block, run 1 / run 2). The reference phrase (held C3, a
C3–G3–C4–E4 chord, sixteenths over C3 to C4) plays on the patch; the cost per voice is the chord's cost less the same
track idle, divided by the voices sounding at the chord, so a track costs its idle part plus voices × this figure.

| Patch | Idle | Chord | **Per voice** |
|---|---|---|---|
| Flagship reference voice (3 saws, 24 dB filter, 2 envelopes, 2 LFOs, six modulation chains; 24 nodes) | 3.95 / 3.95 | 112.6 / 116.8 | **27.2 / 28.2** |
| 7-saw unison through two filters | 3.95 / 3.96 | 43.8 / 46.7 | **10.0 / 10.7** |

ADR-0015 budgets 40 µs per voice for the flagship; [I2](#engine-pi-i2) measures it with routes in place of the chains, set to
the chains' swings (its render differs from theirs in the cutoff, for the two reasons given there).
Its sixth chain modulates saw 2's detune where a pulse width would be, since the oscillator has none. Across the 54
instrument cases (the Factory's 26, the examples' 21, the Starters' 5 and the two reference patches), the most expensive per voice are the Factory bells at 43.3
(the Glass Rain bells 43.1 to 43.4) and the cheapest the Starters' basic-synth at 4.5 to 4.6; an idle track costs 3.9 to 14.1 µs per block.

**Allocation** (bytes per block after each case has warmed up until two windows agree, at least 15 000 blocks for a scene and 50 000 for a node, and a forced collection, run 1 / run 2): Low Light *Drop* allocates
774 723 / 774 610, about 290 MB a second and 4.4 collections a second; the voice-steal pool scene 316 973 and a lane on a
node parameter 429 912 / 429 907. Of 78 node cases, **13 are clean** under the harness's inputs and 65 allocate, from
under 1 to 12 288 bytes per block (most in multiples of 2 048, one boxed number per sample). I1's exit criterion is 0 bytes and
0 collections. The sampled sites (`ALLOC_SITES=1`) are in the README.

**Worklet** (Low Light *Drop* and Glass Rain *Storm*, 30 s steady, production build, Chromium; the accepted first
callback is 3.265 ms), at 42b2704, Chromium 156, load 2.4–4.7, two runs each: callback p50 0.47 / 0.48 ms and
p99 1.23 / 1.00 ms on *Drop*, p50 0.54 / 0.56 and p99 1.17 / 1.25 on *Storm*; the first callback 1.19 / 1.47 and 1.14
/ 1.16 ms; no callback over the quantum. The p50 repeats within 4%; the p99 and the first callback (a single event)
move by up to 23% between runs. Reports in the campaign folder (`worklet-*`).

## Engine PI, I1

What a block costs and allocates after the node contract and the plan executor (the engine PI's I1,
[BACKLOG](../BACKLOG.md#engine) X1), against [I0](#engine-pi-i0). Taken on 2026-11-08 on the same Apple M3 Pro (12 cores),
Node v24.22.1, darwin arm64, 48 kHz, 128-frame blocks, through `npm run measure` (the native runner), at HEAD `86f7909` with
the uncommitted tree of `fbb08da` (the step 9 commit of I1). All eleven runs are baselines: the 1-minute load was 1.84 to 3.48 before
and after (below 6). Each CPU figure is the median of five trials, two runs back to back; `compare-runs.ts` flags no row
between them in scenes (largest difference 3.4%), presets (8.1%), automation (3.5%) or allocation (0.0%), and **one row in
nodes**: `node/schmitt` (0.83 against 1.11 µs, 34%). The rerun of the nodes flagged `smooth`, `schmitt` and `quantize`
(0.5 to 1.1 µs math rows whose figure jumps between two values from run to run, as they share their call sites); they are
recorded in the README, not hidden. Full tables, the 78 node rows against I0 and the commands are in
[measurements/engine-pi-i1](../measurements/engine-pi-i1/README.md).

**Scenes** (ms per block, run 1 / run 2, against I0's mean; a block is 2.667 ms of audio). Every one of the 19 scenes is faster
than I0's, by 0.58 to 0.85 times (the sum 3.73 ms to 2.34 ms):

| Scene | Run 1 / run 2 | I0 | Sounding voices |
|---|---|---|---|
| Low Light 6 Build | 0.213 / 0.217 | 0.334 | 14 |
| Low Light 7 Drop | 0.188 / 0.194 | 0.305 | 10 |
| Glass Rain 5 Storm | 0.179 / 0.176 | 0.305 | 13 |
| Glass Rain 4 Garden | 0.171 / 0.172 | 0.297 | 12 |
| Low Light 4 Hook | 0.174 / 0.174 | 0.278 | 10 |

The busiest scene uses about 8% of one core (I0: 13%).

**Nodes** (µs per block, run 1 / run 2; 71 mono rows and 7 stereo rows). 62 of the 78 rows are more than 10% faster than I0's
(geometric mean of the ratios 0.51), 12 are within 10%, and **four are more than 10% slower**: `send` (0.017 to 0.051; the
fixture changed, I0's did next to nothing with its planar buffer), `xyPad` (0.089 to 0.135) and `control` (0.049 to 0.072) (the
`HeldParams` loop, +20 ns, step 4), and `lfo` (1.86 to 2.47, +32%; its random shape's state in typed arrays, step 5, for 0
allocation). The rows whose fixture changed (the stereo-port types, the control and indicator inputs, the `/stereo` rows) do not
compare with I0's; the README lists them. The ten most expensive mono rows: `pitch` 10.79 / 11.00, `stereoReverb` 7.58 / 7.55,
`reverb` 4.00 / 4.02, `compressor` 3.69 / 3.75, `lfo` 2.47 / 2.48, `pingPong` 2.19 / 2.24, `perlin` 2.01 / 2.04, `oscillator`
1.96 / 1.98, `dbToGain` 1.66 / 1.69, `sampler` 1.63 / 1.65. The stereo rows: `compressor` 7.33 / 7.52, `delay` 2.68 / 2.72, `comb`
2.11 / 2.11, `filter` 1.59 / 1.62, `eq` 0.98 / 1.04, `gain` 0.24 / 0.24, `trackIn` 0.13 / 0.13.

**Presets, and O7's starting point** (µs per voice per block, run 1 / run 2; 309 rows, none more than 10% slower than I0's,
geometric mean of the ratios 0.61):

| Patch | Idle | Chord | **Per voice** | I0 per voice |
|---|---|---|---|---|
| Flagship reference voice (24 nodes) | 3.41 / 3.44 | 58.9 / 58.1 | **13.9 / 13.7** | 27.2 / 28.2 |
| 7-saw unison through two filters | 3.42 / 3.44 | 27.6 / 27.1 | **6.0 / 5.9** | 10.0 / 10.7 |

Against ADR-0015's 40 µs budget the flagship has 26 µs spare. Across the 54 instrument cases the most expensive per voice are
the Factory bells at 18.4 (the Glass Rain bells 18.3) and the cheapest Low Light dust at 2.3; an idle track costs 3.4 to 8.8 µs per block.

**An automated parameter** (µs per block, constant / automated; the plan's 1.2× is not a gate, decision 10; run 1 / run 2): gain
0.85 / 1.62, ratio **1.91 / 1.92**; filter cutoff 1.41 / 5.43, **3.85 / 4.09**;
oscillator frequency 1.97 / 2.76, **1.40 / 1.42**; lfo rate 3.18 / 3.77, **1.19 / 1.17**
(step 2: 5.8, 10.3, 5.6, 5.3). The filter, which redesigns per frame under a buffer, is the one far above 1.2.

**Allocation** (bytes per block after warm-up, run 1 / run 2, identical): Low Light *Drop* **1 161** (I0: 774 723), the voice-steal
pool **79** (316 973), a lane on a node parameter **36** (429 912); no collection in any window. Of the five late scenes,
*no-notes* (*Drop* with no note event) and *count-in* read **0**; the clocked *arp* 141 (its steps are note events); the
*arrangement* 95 and *session-audio* 32 carry the Note node's known remainder (about 32 B per held voice per block in probe
order, while the wheel or pressure holds a fraction; it reads 0 alone; I3b decides on `VoiceState`). *Drop*, *steal*,
*automation* and *arp* allocate only where a note event is made (`clipEvents`, `qualify`, `childIdentity`, the events' arrays), as I1's
`NoteEvent` objects were; note events are rows since I4a and these scenes read under 2 bytes ([Engine PI, I4a](#engine-pi-i4a)).
**All 78 node cases read 0 and are clean** (I0: 13 clean, 65 allocating up to 12 288). I1's exit criterion is met.

## Engine PI, I2

What a block costs and allocates after the modulation work (the engine PI's I2: bindings and routes, block-rate ramps,
audio-rate parameters, smoothing, block mode, the newest voice, telemetry), against [I1](#engine-pi-i1). Taken on 2026-11-15
on the same Apple M3 Pro (12 cores), Node v24.22.1, darwin arm64, 48 kHz, 128-frame blocks, through `npm run measure` (the
native runner), at HEAD `f8dd018` with the uncommitted tree of I2's step 11 (the commit that follows holds that tree).
All nine runs are baselines: the 1-minute load was 1.90 to 4.94 before and after (below 6). Two runs back to back of the
scenes, nodes, presets and modulated-parameter runners and one of the allocation probe; `compare-runs.ts` flags no row between
them in scenes (19) or presets (309), five of 78 in nodes (`smooth`, `follower`, `controlDelay`, `compare` and `schmitt`, the
0.5 to 1 µs rows that jump between two figures from process to process) and two of 318 in the modulated-parameter runner
(`send/constant`, `mapRange/unwired`). Full tables and the commands are in
[measurements/engine-pi-i2/final](../measurements/engine-pi-i2/final/README.md).

**Scenes** (ms per block, mean of two runs, against I1's mean). No scene is more than 10% slower; the geometric mean of the 19
ratios is 1.020:

| Scene | I2 | I1 | Ratio |
|---|---|---|---|
| Low Light 6 Build | 0.222 | 0.215 | 1.03 |
| Low Light 7 Drop | 0.198 | 0.191 | 1.04 |
| Glass Rain 5 Storm | 0.178 | 0.178 | 1.01 |
| Glass Rain 4 Garden | 0.172 | 0.171 | 1.01 |
| Low Light 4 Hook | 0.182 | 0.174 | 1.05 |
| Demo 2 | 0.024 | 0.023 | 1.07 |

**Presets** (µs per voice per block, run 1 / run 2): 309 rows, geometric mean of the ratios 1.039, **19 more than 10% slower
than I1's** and one more than 20% (Low Light's dust per voice, 2.33 to 2.82), in the parts that have a voice sounding (held
1.038, chord 1.049, pattern 1.039, per voice 1.066; idle 1.003); the chord total of the 54 instrument cases is 4.7% over I1's.
The causes:

* A node whose `process` holds its buffered branch inside the frame loop is compiled with that branch live once any instance
  in the process runs under a parameter buffer, and its no-buffer path slows. I1's preset population never put a node under a
  buffer; the flagship's routes and the examples' buffered parameters do, in the same process as every preset. The oscillator
  runs its buffered loop in a method of its own (`processVarying`); with the loop inline, the same tree read 1.070, 108 rows
  more than 10% slower, the chord total 9.0% over I1's, and the 7-saw unison (no parameter table at all) 6.9 µs per voice.
  The other nodes of that shape are BACKLOG X13. So a preset's figure depends on which presets share the process: a property
  of the comparison, not of the preset alone.
* Each audio-rate parameter bound to a knob costs a voice about 0.1 µs a block (a fit over 45 presets: 0.103 µs per audio-rate
  bound table per voice, 0.013 per block-rate table, R² 0.92): `RunningTable.runAudio` scans the knob's global buffer for
  stillness (`holdsStill`, 128 frames, 42 ns) every block in every voice, plus its call chain. A hat or shaker voice (three
  audio-rate and three block-rate tables, all single knob bindings) pays about 0.3 µs: 5.96 to 6.29 and 5.94 to 6.28 µs per
  voice (BACKLOG X9). No shipped preset has a route or a newest boundary.
* The idle rows' 1.003 hides about 0.15 to 0.3 µs per idle track block of non-finite scans (`sanitizeFrames` over the master
  input and the return and group boards), per engine, not per voice; block mode's saving offsets it on the heavy idle tracks.

| Patch | Idle | Chord | **Per voice** | I1 per voice | I0 per voice |
|---|---|---|---|---|---|
| Flagship reference voice (3 saws, 24 dB filter, 2 envelopes, 2 LFOs, nine routes; 12 nodes) | 3.65 / 3.65 | 56.2 / 56.1 | **13.2 / 13.1** | 13.9 / 13.7 | 27.2 / 28.2 |
| 7-saw unison through two filters | 3.69 / 3.66 | 28.7 / 28.6 | **6.3 / 6.2** | 6.0 / 5.9 | 10.0 / 10.7 |

Against ADR-0015's 40 µs budget the flagship, with routes in place of its six chains, has 27 µs spare, and costs 5% less than
with the chains at I1. Its routes are set to the chains' swings, and its render differs from theirs in the cutoff only (peak
0.175 at 4.045 s, rms of the difference −46.5 dBFS; the level, pitch and pulse-width routes match the chains at −160 to −169
dBFS), for two designed reasons: a route clamps the cutoff at the parameter's 20 kHz top, where the chains' `cutoff` input
reached about 38 kHz at note onsets and the biquad held it at 0.45 × fs (the chains against the chains clamped at 20 kHz:
−48.4 dBFS, peak 0.176 at 4.045 s); and the filter reads its `cutoff` input at a 16-frame stretch's first frame but a parameter
buffer at its last, a 15-frame lead heard in the 5 ms attack (the clamped chains against the routes: −51.0 dBFS, peak 0.12)
([changed-renders](../measurements/engine-pi-i2/changed-renders.md)). The most expensive per voice are the bells at 19.3 and
the Low Light stab at 18.4; the cheapest the dust and the noise sweep at 2.8; an idle track costs 3.7 to 8.0 µs per block.

**Nodes** (µs per block, mean of two runs): 78 rows, geometric mean of the ratios against I1 1.035. Seven rows are more than
10% slower: `follower`, `smooth`, `compare` and `controlDelay` (1.17 to 1.38, the rows that jump between two figures, flagged
between the two runs themselves), `perlin` (2.03 to 2.24), and `filter` (0.795 to 0.957) and `filter/stereo` (1.604 to 1.922).
The filter row is not the audio-rate flag on its cutoff (the node runner hands it no parameter table); it switches between a
fast mode (about 0.80 to 0.83 µs) and slower ones (about 0.90 and 0.98) from process to process, I1's own tree reading 0.885 to
0.977 in six runs on the same day; the cause is not understood (I5's filter replaced the biquad). `oscillator` 2.00 / 2.01 (I1 1.97), `gain` 0.12.

**A modulated parameter** (the modulated-parameter runner, constant against a parameter under a curve, mean of two runs): of
164 node rows 117 are above 1.2× and 62 above 2×, the geometric mean of the ratios 2.29, the same as after step 3's derives
and block mode. A node with a costly derive is close to what it costs under a constant (the filter 0.92 to 1.00, the compressor's
times 1.04 to 1.05, `reverb` 1.13 to 1.18, `stereoReverb` 1.07 to 1.09, `lfo` 1.16 to 1.21); a parameter that enters the signal
is read per frame, so a gain reads 1.93, the EQ 2.2 to 2.5, `delay/time` 2.5, `pan` 2.5, and the nodes that cost 0.05 to 0.3 µs
alone (`constant`, `control`, `xyPad`, `switch`, the math operands) 7 to 68. The four audio-rate parameters under an LFO route,
µs per block against the same route from a knob at 0 (`constant`, which renders one frame since step 7): gain 3.80 / 1.13, filter
cutoff 4.63 / 1.83, oscillator frequency 5.63 / 2.18, detune 6.24 / 2.15. What block mode saves per preset is in
[measurements/engine-pi-i2/block-mode](../measurements/engine-pi-i2/block-mode/README.md): the idle rows 0.94, Glass Rain 0.92 to
0.93, held, chord, pattern and per voice within noise.

**Allocation** (bytes per block after warm-up): Low Light *Drop* **1 161**, *steal* **79** (with the flagship's routes, as with
its chains), *automation* **36**, *arrangement* **96**, *session-audio* **32**, *arp* **141**; *no-notes*, *count-in*, *routed*, *sets*,
*newest* and *telemetry* read **0**, no collection in any window, and **all 140 node rows** (78 plain, 62 under a curve) read 0. They
are I1's figures; the scenes that allocate do it where a note event is made, apart from *arrangement* and *session-audio* (the
Note node's known remainder).

## Engine PI, I3a

What a block costs and allocates after the channels work (the engine PI's I3a: every node at N channels, *Reverb* with a
structural spread in place of *Stereo reverb*, *Downmix* in place of *Mono sum*, the strip as the converter slot, layouts at the
ends of a graph), against [I2](#engine-pi-i2). Taken on 2026-11-16 on the same Apple M3 Pro (12 cores), Node v24.22.1, darwin
arm64, 48 kHz, 128-frame blocks, through `npm run measure` (the native runner), at HEAD `414d33a` with the uncommitted tree of
I3a's step 7 (the commit that follows holds that tree). All nine runs are baselines: the 1-minute load was 2.34 to 2.90 before
and after (below 6). Two runs back to back of the scenes, nodes, presets and modulated-parameter runners and one of the
allocation probe; `compare-runs.ts` flags no row between them in scenes (19), presets (309) or the modulated-parameter runner
(314), and five of 79 in nodes (`smooth`, `controlDelay`, `schmitt`, the rows that jump between two figures from process to
process, and `masterIn` and `selector`, 0.04 µs rows at 10%). Full tables and the commands are in
[measurements/engine-pi-i3a/final](../measurements/engine-pi-i3a/final/README.md).

**Scenes** (ms per block, mean of two runs, against I2's mean). No scene is more than 10% slower; the geometric mean of the 19
ratios is 1.006, the sum 2.378 ms (I2) to 2.388:

| Scene | I3a | I2 | Ratio |
|---|---|---|---|
| Low Light 6 Build | 0.233 | 0.222 | 1.05 |
| Low Light 7 Drop | 0.193 | 0.198 | 0.98 |
| Glass Rain 5 Storm | 0.173 | 0.178 | 0.97 |
| Glass Rain 4 Garden | 0.171 | 0.172 | 0.99 |
| Low Light 4 Hook | 0.180 | 0.182 | 0.98 |
| Demo 2 | 0.024 | 0.024 | 1.01 |

**Presets** (309 rows, mean of two runs against I2's mean): no row more than 10% slower (the worst, the Factory hat's pattern,
1.048), the geometric mean of the ratios 1.007; by part held 1.002, chord 1.000, pattern 1.016, per voice 0.993, idle 1.024.

**Nodes** (µs per block, mean of two runs): 79 rows, 76 of them also in I2's set, geometric mean of the ratios 0.981, none more
than 10% slower (`masterIn`, `groupIn` and `returnIn` 1.07 to 1.08 at 0.04 µs; `sampler` 1.05). At N = 1 and 2: `reverb` 4.02,
`reverb/stereo` 8.06 (the node *Stereo reverb* replaced, 7.62, was one tank over a summed input; two tanks that each hear their
own channel cost 6% more), `delay` 1.31 and `delay/stereo` 2.67, `compressor` 3.62 and `compressor/stereo` 4.16 (I2's 7.58: one
detector on the loudest channel, one gain), `filter` 0.91 and `filter/stereo` 1.83, `sampler` 1.71 and `sampler/stereo` 1.58,
`pan` 0.13, `downmix` 0.098 (*Mono sum* 0.115), `oscillator` 1.98 (2.01).

**A modulated parameter** (the modulated-parameter runner, mean of two runs): of 161 node rows (I2's 164, with *Stereo reverb*'s
four parameters gone and *Delay*'s `spread` new) 118 are above 1.2× and 62 above 2×, the geometric mean of the ratios 2.33
(2.29); against I2's rows the geometric mean is 0.999 and one row, `pan/constant` (0.126 to 0.144 µs), is more than 10% slower.
The four audio-rate parameters under an LFO route: gain 3.87, filter cutoff 4.68, oscillator frequency 5.65, detune 6.31 (I2:
3.80, 4.64, 5.64, 6.26).

**Allocation** (bytes per block after warm-up): Low Light *Drop* **1 161**, *steal* **80**, *automation* **36**, *arrangement*
**96**, *session-audio* **32**, *arp* **145**; *no-notes*, *count-in*, *routed*, *sets*, *newest* and *telemetry* read **0**, no
collection in any window, and **all 146 node rows** (plain, at four channels and under a curve) and the **three graph rows**
(`graph/stereo-voice` among them) read 0. They are I2's figures but *arp*, which reads 144.68 against 140.58: the row depends
on V8's tiering through the note-on path (the same scene run alone gave 140.58, 161.77 or 177.32 by its order in the process),
not on any path I3a added; the fix is `VoiceState`'s field types, with I3b.

The rows above that name `stereoReverb` (the node rows of I0 and I1, I2's modulated-parameter figures) stay as they were
measured: the node was replaced by *Reverb* at `spread` 1 in I3a, and a file that still holds one loses it on load (the reader
skips a node of an unknown type with a warning).

## Engine PI, I3b

What a block costs and allocates after the voices, pitch and tuning work (the engine PI's I3b: a pool with two spare
voices and fading steals, the voice's facts as one typed array, pitch as a note number on the oscillator, the sampler
and the comb, `fm`, unison lanes, tuning), against [I3a](#engine-pi-i3a). Taken on 2026-11-17 on the same Apple M3 Pro
(12 cores), Node v24.22.1, darwin arm64, 48 kHz, 128-frame blocks, through `npm run measure` (the native runner), at
HEAD `e5b51e4` with the uncommitted tree of I3b's step 8 (the commit that follows holds that tree). All ten runs started
below a 1-minute load of 6 (3.1 to 4.8 before and after; the 5-minute load was 7 to 10 at the start). Two runs back to
back of the scenes, nodes, presets and modulated-parameter runners, one of the allocation probe and one of the build
runner; `compare-runs.ts` flags one scene (`starters/1-start`, 0.03 ms), four of 81 node rows (the jumpers `follower`,
`controlDelay`, `schmitt` and `quantize`), one of 319 preset rows (`glass-rain/ticks/pattern`) and two of 317
modulated-parameter rows (`sampler/tune`, the 0.05 µs `msToHz/unwired`), so it is not a baseline by the strict test of
two runs with no flagged row; the means of two are used. Full tables, the per-step costs and the commands are in
[measurements/engine-pi-i3b/final](../measurements/engine-pi-i3b/final/README.md).

**Scenes** (ms per block, mean of two runs, against I3a's mean). No scene is more than 10% slower; the geometric mean of the 19
ratios is 1.033, the sum 2.388 ms (I3a) to 2.479:

| Scene | I3b | I3a | Ratio |
|---|---|---|---|
| Low Light 4 Hook | 0.194 | 0.180 | 1.08 |
| Glass Rain 5 Storm | 0.187 | 0.173 | 1.08 |
| Glass Rain 6 Clearing | 0.157 | 0.147 | 1.07 |
| Low Light 5 Break | 0.166 | 0.155 | 1.07 |
| Low Light 6 Build | 0.236 | 0.233 | 1.01 |
| Low Light 7 Drop | 0.200 | 0.193 | 1.03 |

**Presets** (319 rows, 309 of them I3a's, mean of two runs): the geometric mean of the 309 ratios is 1.066 (held 1.060,
chord 1.052, pattern 1.069, idle 1.033, per voice 1.122), and **93 rows are more than 10% slower** (15 are more than 10%
faster, the legato presets' chords). Run at I3a's step 7 and at each of I3b's steps in one session, the cost builds up
by 1.020 (step 2, the pool), 1.027 (step 3, the facts), 0.995, 1.012 (step 5, the rewire) and 1.015 (step 6, lanes);
step 7 (tuning) measured A B A B against step 6 reads 0.997 and 1.006 on the pattern rows, no cost. The 93 rows: 8 of
the *stab* and *organ-stab* at 16 voices (1.37 to 2.71, the owner's call); 42 whose largest single step is 1.10 or more,
with the cause the ledger records, 32 from step 5's rewire (routed cutoffs and the rewire's math nodes: *riser*, *wind*,
*basic-synth*, *noise-sweep*, *heart*, *pad*, *pluck*, *drone*, *arp*, 1.10 to 1.42) and 10 from step 3's Note node
(0.09 to 0.24 µs a block a voice, on short presets); and 43 with every step below 1.10 (30 of them at 1.08 or below), a
sum of small steps **to which the ledger gives no cause of their own**. The flagship voice per voice (µs a block): 11.6
at 1 lane, 45.5 at 4, 90.1 at 8 (ADR-0015's 40 µs fits three lanes).

**Nodes** (µs per block, mean of two runs): 81 rows, 79 of them I3a's, geometric mean of the ratios 0.989, three more than 10%
slower: `note` 0.243 (I3a 0.091, eleven outputs written every block), and the jumpers `follower` and `schmitt`. `oscillator` 1.18
(1.98), `oscillator/fm` 1.22, `filter` 0.48 (0.91) and `filter/stereo` 0.96 (1.83), `sampler` 1.63 (1.71), `comb` 1.09, `tuning` 0.57.

**A modulated parameter** (mean of two runs): of 160 node rows (I3a's 161) 122 are above 1.2× and 64 above 2×, the
geometric mean of the ratios 2.40 (2.33); against I3a's 308 common rows the geometric mean is 1.005 and three are more
than 10% slower (`automation/oscillator/automated` 2.70 to 3.25 µs, the curve moves the pitch every frame and a moving
pitch is converted per frame; `hzToMidi/unwired` and `msToHz/unwired`, 0.05 to 0.07 µs rows; the constant row beside it,
1.92 to 2.06, is +7% with no known cause). The oscillator's `pitch` is 1.21 µs constant and 2.29 under a curve; under an
LFO route 6.05 (I3a's `frequency` 5.65), the sampler's `pitch` 8.09 and the comb's 7.57.

**Build and memory at the cap** (the flagship voice, `new Instrument` as it was then; since I4a `instrumentFromPatch`, a build inside its call): 8 voices × 1 lane 0.89 ms and 1.0 MB, 32 × 1 2.36 ms and
3.1 MB, 32 × 4 (136 copies with the spares') 6.62 ms and 12.1 MB, 16 × 8 (144) 6.79 ms and 9.5 MB, 32 × 8 (272, above the cap) 11.74 ms
and 23.9 MB.

**Allocation** (bytes per block after warm-up): Low Light *Drop* **1 161**, *steal* **80**, *automation* **36**, *arrangement* **1.4**
(I3a 96), *session-audio* **0** (32), *arp* **141** (145, baselined again, BACKLOG X18, closed by I4a); *no-notes*, *count-in*, *routed*, *sets*, *newest*
and *telemetry* read **0**; *bent*, *bent-still* and *unison* 43.8 to 43.9, the clip launcher's note events and nothing beyond them
(*unison-sets* 50.8); no collection in any window, and **all 148 node rows** and **3 graph rows** read 0.

## Engine PI, I4a

What a block costs and allocates after the graph's life cycle work (the engine PI's I4a: plans in the commands, builds in slices of 48
units a block, installs by identity under a 5 ms duck, voices built in the background, whole blocks with events at their frames, note
events as rows of reused lists with numeric identities), against [I3b](#engine-pi-i3b). Taken on 2026-11-21 on the same Apple M3 Pro,
Node v24.22.1, 48 kHz, 128-frame blocks, through `npm run measure`, at HEAD `214d5d4` (no change under `src/` or `tests/`); every run started
and ended below a 1-minute load of 5 (1.5 to 2.5 for the timing runs), two runs of each timing runner, one of the allocation probe and
one of the build runners, and `compare-runs.ts` flags **no row** of the four timing runners, so this is a baseline in the strict sense. Full
tables and the commands: [measurements/engine-pi-i4a/final](../measurements/engine-pi-i4a/final/README.md).

* **Scenes** (ms per block, mean of two, against I3b's): the geometric mean of the 19 is 0.941, the sum 2.479 to 2.320 ms, none more than 1.6%
  slower (*demo/4*, a 0.2 µs row); Low Light *6-build*, the busiest, 0.220 (0.236). The arpeggio scene (32nd notes on one track beside eight
  held pads): 0.638 ms.
* **Presets** (319): geometric mean 0.950 (held 0.964, chord 0.948, pattern 0.935, idle 0.965, per voice 0.940), none slower than 0.991.
  **Nodes** (81): 0.964, none slower than 1.001; `note` 0.243 µs. **Modulated parameters** (317): 0.975, none slower than 1.03. The node rows,
  whose code did not change, read 0.964, which is about the machine's share of the scene and preset gains.
* **Build** (the flagship voice, `instrumentFromPatch`, inside its call): 8 × 1 0.86 ms, 32 × 1 2.26, 32 × 4 (136 copies) 5.26 and 11.5 MB,
  16 × 8 (144) 5.38 and 11.4 MB, 32 × 8 (272) 8.62. **`BUILD_UNITS_PER_BLOCK` is 48**: the flagship at 32 × 4 is 1841 units in 39 slices, median
  0.093 ms, p99 0.144, a unit 1.9 µs; the 80-node voice at 32 voices 2861 units in 60 slices (p99 0.280); the shipped content's 75 plans,
  built after `prepareEngine`'s warm-up, a slice p99 of **0.325 ms over the slices no collection fell in** (0.749 over all), held against
  0.3 ms. An edit of the 80-node voice at 32 voices allocates 7.0 to 8.2 MB of heap and 2.2 to 2.4 MB of buffers and leaves 3.5 to 4.3 and 1.9
  to 2.0 live.
* **Allocation** (bytes per block): *Drop* 0.57 (I3b 1160.7), *steal* 0.85 (80.1), *automation* 0 (35.8), *arrangement* 1.56 (1.43), *arp* 1.71
  (140.6), *bent*, *bent-still* and *unison* 0 (43.8), *unison-sets* 7.0 (50.8), *live-arp* 0.87 (new; its twin holding the notes, 0); every
  other scene 0; no collection in any window; all 148 node rows and 2 of 3 graph rows 0 (`graph/stereo-voice` 0.134). The residues are code
  that runs once a note, accepted by the owner (BACKLOG X24); BACKLOG X18 is closed.
* **The worklet** (60 s of `steady`, five runs on each of Low Light *Intro* and *Drop* and Glass Rain *Storm*, Chromium 156): no underrun in
  15, the first callback 0.965 to 1.418 ms (the accepted 3.265 ms before), p50 0.30 to 0.49 ms, p99 0.89 to 1.23 ms. **The first callback's
  limit is 2.127 ms**, one and a half times the worst (decision 18), read by hand against each report's `callback.first` (the script does not check it); the runs are in
  [measurements/engine-pi-i4a/worklet](../measurements/engine-pi-i4a/worklet/README.md#the-steady-runs-and-the-first-callbacks-limit-i4a-step-7).

## Engine PI, I4b

What a block costs and allocates after the switching-off work (the engine PI's I4b: switches, sleep, power states, the routing nodes, a Note node
that writes only the outputs something reads), against [I4a](#engine-pi-i4a). Both codes ran in one session on 2026-12-03, from two folders (I4a at `e86b154`, the tree at
`4e735e5`), since the stored I4a figures no longer fit the machine: the same Apple M3 Pro, Node v24.22.1, 48 kHz, 128-frame blocks, through
`npm run measure`, in the order I4a, tree, tree, I4a, each timing run below a 1-minute load of 6 (2.3 to 5.3). Full tables, the commands and the raw
files: [measurements/engine-pi-i4b/final](../measurements/engine-pi-i4b/final/README.md). The timing figures are a mean of two runs on each
side, tree against I4a.

* **Scenes** (20): geometric mean 0.975, none more than 4.5% slower (*7-drop* 0.192 to 0.201 ms); the busiest, *6-build*, 0.2345 to 0.2418; the
  arpeggio scene 0.716 to 0.668. **Presets** (319): geometric mean 1.005 (held 1.010, chord 0.996, pattern 0.999, idle 1.033, per voice 0.990).
  **One row is more than 10% slower than I4a: `low-light/drone/idle`, 6.69 to 7.48 µs (1.118; 1.104 in a second look), an idle row, no cause
  found**; the next is 1.075. The 43 rows of X23 sit at 0.997 of I4a's. **Nodes** (81 old rows): 0.992; **modulated parameters** (317): 0.996, none
  above 1.046. The sub-µs jumpers (`follower`, `quantize`, `schmitt`) read over 10% in one look or the other and under in the repeat.
* **The flagship reference voice, per voice** (µs a block, a voice with all its lanes; the four runs of the tree, [run-1](../measurements/engine-pi-i4b/final/run-1/cpu-presets.json), [run-2](../measurements/engine-pi-i4b/final/run-2/cpu-presets.json), [rerun-1](../measurements/engine-pi-i4b/final/rerun-1/cpu-presets.json) and [rerun-2](../measurements/engine-pi-i4b/final/rerun-2/cpu-presets.json), rows `preset/reference/flagship/per-voice`, `flagship-4-lanes/per-voice` and `flagship-8-lanes/per-voice`; I4a's four, [i4a-run-1](../measurements/engine-pi-i4b/final/i4a-run-1/cpu-presets.json), [i4a-run-2](../measurements/engine-pi-i4b/final/i4a-run-2/cpu-presets.json), [i4a-rerun-1](../measurements/engine-pi-i4b/final/i4a-rerun-1/cpu-presets.json) and [i4a-rerun-2](../measurements/engine-pi-i4b/final/i4a-rerun-2/cpu-presets.json), in brackets): one lane 11.64 to 11.87 (11.51 to 11.63), four lanes 45.78 to 46.56 (45.39 to 45.51), eight lanes 91.55 to 93.15 (88.98 to 90.74). ADR-0015 rule 6 budgets 40 µs per voice and says a voice of the flagship's weight fits three lanes: the four-lane and eight-lane voices read above it.
* **New rows**: `audioSelector` 0.108 µs (stereo 0.217), `audioRouter` 0.098 (0.200), `crossfader` 0.128 (0.260), `audioSwitch` 0.099 (0.199),
  the Note node with the three outputs a voice reads 0.071 (its plain row 0.25).
* **The 0 µs pairs** (the branch against none, µs a block): switched off +0.014, off-reader +0.001, unwired +0.015, selector +0.030, the voice
  pairs +5.8 and +9.4 on 371, all within their floors; **a return that sleeps reads +0.120 over the empty one, outside its floor of 0.018**.
  The walk (the flagship, 32 × 4): 406 µs toggled, 403 static (340 and 430 have been read by the folder a tree lies in). **Note-on blocks**
  (one oscillator 2.73 µs): four with three stored off 3.06, off by velocity 3.22; the layer-module uses 3.24 and 3.75 (one use 2.76): each above its floor of 0.1.
* **Build** (the flagship, `instrumentFromPatch`, two runs each, I4a in brackets): 8 × 1 1.3 ms (0.9), 32 × 4 8.4 (5.5 and 7.2), 16 × 8 12.1 to 12.5
  (5.6 to 5.8), 32 × 8 17.5 to 20.8 (9.3 to 13.8); the 32 × 4 heap 10.07 MB (8.53, +18%), the 16 × 8 heap 7.72 (8.93; six repeats in a process read about 10.5, see the entry after the fixes). **The slices read
  slower: p99 over the slices no collection fell in, the shipped content's 75 plans, 0.60 to 0.62 ms (I4a 0.34 to 0.36 in the same session)**, against
  the 0.3 ms the owner holds it to; the flagship at 32 × 4 median 0.14 ms (0.09 to 0.11); an edit of the 80-node voice allocates 14.0 to 14.8 MB of heap
  (6.9 to 8.2). The unit counts and `BUILD_UNITS_PER_BLOCK` (48) are unchanged; the cause is not proved. Built at each step's commit, the slice p99 jumps at step 2 and stays; the 16x8 build time doubles and an edit's garbage goes from 10.6 to 14.8 MB at step 7; at step 8 the 32x4 build goes from 8 to 12.6 ms; step 10 takes the 32x4 build back, not 16x8. A review of the diffs of steps 2 and 7 inferred per-node maps and sets and per-copy switch state (step 2) and per-copy reason bytes, clocks and silence state (step 7) ([the table](../measurements/engine-pi-i4b/final/README.md)).
* **Build, after three fixes** (two runs each, the figures before them and I4a's in the same session in brackets;
  [build-fixes](../measurements/engine-pi-i4b/build-fixes/README.md)): 8 × 1 1.2 ms (1.2 to 1.4; 0.9), 32 × 4 7.1 to 7.2 (8.4; 5.7 to 6.1),
  **16 × 8 6.4 to 6.6 (12.2 to 12.3; 5.6)**, 32 × 8 11.1 (17.8 to 18.0; 13.3 to 13.8). Slice p99: **the flagship at 32 × 4 0.18 to 0.19 ms
  (4.8 to 4.9; 0.17)**, the shipped content 0.59 (0.61 to 0.62; 0.32 to 0.34), accepted for now at about 0.6 (BACKLOG X31). An edit of the
  80-node voice allocates 11.5 to 12.5 MB of heap (13.9 to 14.8; 7.0 to 8.2). The heap a build holds is higher than I4a's and the cause is not
  known: 32 × 4 10.07 MB (8.55), and 16 × 8 about 10.55 (8.9; six repeats a process read 10.50 to 10.76 at base and 10.52 to 10.60 after, and the
  7.72 of the base row very likely misses one build of four, its buffers being exactly 3/4 of the new row's). The fixes do not raise it; the rise came with I4b before the fixes. *Arrangement*
  read without the startup code: 4.09 B a block (trials 2.9 to 5.0), over the limit 3.5; read alone with it, 2.70 (4.80 before; 1.56 at I4a).
  The probe now runs the startup code first (next entry).
* **Allocation, the probe running the startup code first** (the figures to compare with from now on; every earlier figure, I4a's too,
  was read without it; the entry below, also without it, is kept; seven runs, four with it, [probe-startup](../measurements/engine-pi-i4b/probe-startup/README.md)): *arrangement* **2.29 B a block** in all
  four (trials 3.00, 2.29, 1.98; 4.09 without it, 1.56 at I4a), under the plan's 3.5. *Drop* 5.14 in all seven, which the owner accepted on
  2026-12-03: it falls to 0.3 to 1.4 B over many windows as the code warms. *Steal* 0.85, *live-arp* 0.84, *unison-sets* 7.01, *dormancy* 2.90,
  *sleep-knob* 7.95, *power* and *power-unread* 1.64, the curved `audioSelector` and `audioRouter` 0.09, every other node row 0: as without it.
  *Arp* reads 1.71 in three of four runs and 0 in one; *switch-bypass* 0 in three and 1.08 in one. Two scenes that must read 0 read over it in
  some runs with the startup code: ***session-audio* 1.10 in 3 of 7 runs (none of 6 without it), *switch* 0.43 in 1 of 7 (none of 6)**, the 7 and
  the 6 counting runs kept in other folders and two not kept; single windows over 0 move between runs; the runs are too few to say whether the code causes it. *Switch-bypass*, *dormancy*, *sleep-knob*, *power* and *power-unread* are accepted as they are.
* **Allocation, read without the startup code** (bytes per block, I4a in brackets): *Drop* **5.14 (0.57)** and *arrangement* **4.42 and 4.97 (1.56)** are above I4a's in two runs; *steal*
  0.74 to 0.85 (0.85), *arp* 1.71 (1.71), *live-arp* 0.84 to 0.87 (0.87), *unison-sets* 7.0 (7.0), `graph/stereo-voice` 0 (0.134); every other
  old scene 0. The new scenes: *switch*, *switch-use*, *sleep* and *routing* 0; *switch-bypass* 0.869, *dormancy* 2.90, *sleep-knob* 7.95, *power* and
  *power-unread* 1.64. 164 node rows (148), all 0 but the curved `audioSelector` and `audioRouter` at 0.085. No collection in any window.
* **The worklet** (60 s of `steady`, five runs of Low Light *Drop*, Chromium 156): no underrun, **the first callback 1.116 to 1.325 ms**, under the
  2.127 ms limit, p50 0.41 to 0.44, p99 1.17 to 1.38 (I4a's five on the scene: 1.002 to 1.067, p99 1.16 to 1.23); read by hand, the script does not check
  the limit. After the build fixes (steps 11b and 11c, `7ca8472`) the same five runs read **1.204 to 1.259 ms**, no underrun.
  [measurements/engine-pi-i4b/worklet](../measurements/engine-pi-i4b/worklet/README.md).
* **Golden**: `render-references.ts --verify` reproduces the 61 hashes of step 7's manifest at `4e735e5`; `npm run golden` 184 passed.

## Engine PI, I5

What the engine costs and how clean it sounds after the DSP kit and the core upgrades (the engine PI's I5: the band-limited
oscillator, the state-variable filter with drive, the curved envelope, the LFO's extras, the comb in tune, the sound quality,
the denormal flush), against [I4b](#engine-pi-i4b). Both codes ran in one session on 2026-12-17 from two folders of the same path
length (I4b at `cc63c35`, the tree at `4b9e1df` with step 10's changes, committed as `23d4746`): the same Apple M3 Pro, Node v24.22.1,
48 kHz, 128-frame blocks, through `npm run measure`, in the order I4b, tree, tree, I4b, each timing runner at a one-minute load of 2.9 to
5.9. Full tables, the commands and the raw files: [measurements/engine-pi-i5/cost-pass](../measurements/engine-pi-i5/cost-pass/README.md);
the quality figures and their commands: [measurements/engine-pi-i5](../measurements/engine-pi-i5/README.md).

* **Aliasing** (deterministic; dB of the strongest component off the harmonic grid between 20 Hz and 16 kHz against the
  fundamental, at 48 kHz, *Normal*; ADR-0011 rule 4): the saw at C7 −54.6 (the naive one −24.1), the triangle at C7 −86.4 (−49.2),
  the pulse at 2000.5 Hz −56.7 at width 0.5, −50.4 at 0.2 and 0.8, −50.2 under a sweep (the square −24.6); recorded without a floor:
  widths 0.1 and 0.9 −40.7, hard sync at C7 −53.0 (ratio 1.5) and −43.3 (2.7), the saw at C7 at 44.1 kHz −49.0; *High* −76.1 to
  −91.3. The 110 Hz saw's harmonics within ±0.16 dB of 1/k to 10 kHz; the sine's harmonics under −169 dBFS; the pitch within 1e-5
  cent from C0 to C8.
* **The filter** (deterministic): every mode within 6.1e-4 dB of the biquad's design at rest (the shelves 1.3e-3); a cutoff swept ±4
  octaves at 0.5 Hz leaves the multiples of 375 Hz at −174.2 dBFS and of 3000 Hz at −193.9 (−77.9 to −80.4 before); the thump probe's
  output peak 1.03 to 1.04 times the input's (8 to 27 before); at `res` 1 a ring within 6.6e-5 cent of the cutoff from 100 Hz to
  8 kHz, at −6.0 to −8.5 dBFS; the drive at 1 on a −18 dBFS 5003 Hz sine −29.8 dB of aliasing at *Normal* and −56.1 at *High*.
* **The kit** (µs a block alone, `engine-kit`, step 3's run): `kit/blep-saw` 0.48, `kit/sin-turn` 0.17, `kit/tan-pi` 0.14,
  `kit/adaa-tanh` 2.4 (it wanders 4 to 6% between processes), `kit/adaa-tanh-at` 2.8, `kit/halfband-2x` 0.67, `kit/halfband-4x` 1.89;
  0 B a block each.
* **The five nodes' plain rows** (µs a block, the tree's two runs, I4b's in brackets): `node/oscillator` (a sine) 0.292, 0.294 (1.16,
  1.20); `node/oscillator/fm` 0.950, 0.933 (1.22, 1.25); `node/filter` 0.634, 0.628 (0.479, 0.503); `node/filter/stereo` 1.25, 1.27;
  `node/envelope` 0.344, 0.354 (0.216, 0.222); `node/lfo` 1.56, 1.58 (2.55, 2.56; not explained); `node/comb` 1.14, 1.18 (1.07, 1.08);
  `node/comb/stereo` 2.70, 2.62 (2.14, 2.22). The new cases: `node/oscillator/pm` 1.09, `/sync` 1.02, `/high` 2.1; `node/filter/drive`
  4.9, `/res` 2.46, `/high` 2.9; `node/comb/position` 1.31, `/glide` 4.1. The plain oscillator row times the sine, which has no edges.
  No node row outside the five moves by more than 10% (`node/delay` 1.33 to 1.33, `node/eq` 0.53 to 0.53).

* **Step 12's rows** (on `ff20af7` with step 12's changes in the tree, the same machine; µs a block at 220 Hz, where a 128-frame block
  holds about 0.6 cycles): `node/oscillator/saw` 0.42 and `node/oscillator/pulse` 0.53 (width 0.5) beside the sine's 0.29, so at that
  pitch a saw's edges add about 0.14 and a pulse's about 0.25 (nine processes in the review: 0.128 to 0.143 and 0.243 to 0.262).
  `node/smooth` with its flush, against the code before in one process, interleaved: 0.62 against 0.57 (medians of nine processes). The
  row sometimes runs in a slow mode of 0.80 to 0.87, as the code before did in step 10's campaign.

* **The flagship reference voice, per voice** (row `preset/reference/flagship/per-voice`; its saw 2 is now a pulse whose width
  LFO 2 drives, and its filter `res` 0.75): one lane at *Normal* **15.95 and 16.06 µs** (I4b 11.74 and 11.87), four lanes 62.93 and
  62.89 (46.15, 47.04), eight lanes 124.6 and 127.8 (91.31, 95.63); at *High* 25.01 and 24.36 at one lane
  (`scripts/flagship-quality.ts`). ADR-0015 rule 6's budget is 40 µs a voice. Of the rise at one lane, about 3.6 µs is the oscillator's
  band-limited edges, 0.5 the content's route onto the width and 0.45 the filter (by swapping one node's file for I4b's).
* **The walk** (the flagship, 32 × 4, `cpu-walk.json`; read at `91a9bfb` by step 13's performance review at a load of 4.8 to 5.1,
  against I4b's [final run](../measurements/engine-pi-i4b/final/README.md), another day and another folder): a chord's note-on
  **1101.6 µs, static 1061.1** (I4b 801 and 771, 37.5% more); a block with the switch toggled 540.4 µs, static 534.7 (406 and 403,
  33% more). The review reads the rise as I5's oscillator and filter, not step 13: it matches the flagship voice's own rise,
  16.05 / 11.74 = 1.37.
* **Presets** (`per-voice` rows): fifteen rise over 10%, every one by the oscillator: the ten metal drums of the Factory and Low Light
  (6.62 to 7.08 to 8.44 to 8.94 µs, six squares each), Glass Rain's *pad* 1.12, the flagship at 1, 4 and 8 lanes 1.35 to 1.36,
  *unison-7* 1.27. 77 preset rows fall by more than 10% (*knocks*, two sines, by the oscillator; the others not attributed).
  **Scenes**: none over 10% in every pair; the demo's scenes 1 and 2 read 1.10 and 1.11 on the means, by the oscillator.
* **Allocation** (bytes a block, the tree's two runs, I4b's in brackets): every row only the tree has (23: the oscillator's, the
  filter's, the envelope's, the LFO's and the comb's new cases, the seven `kit/` rows) at 0; *sets* 0; *Drop* 0.594 (0.769),
  *steal* 0.837 (0.837), *arrangement* 1.58 (2.29), *live-arp* 0.668 (0.868), *unison-sets* 7.01, *dormancy* 2.90, *sleep-knob* 7.90,
  *power* 1.64 and 1.79 (1.64). The review's further runs read *power*'s first window at 12.7 to 13.3, *steal* 1.10 and *Drop* 4.74 in the
  tree against I4b's 0.84 and 0.85, and 0.84 and 5.39, from steps 1 to 9; no site found (BACKLOG X24).
* **Renders**: the oscillator moved 51 of the 61 reference renders (every moved one two frames late, demo scene 3's square's folds
  gone), the filter 50 (each with a moving cutoff; the Factory's *heart* 2.9 dB in one band, the old filter's thump gone), the flush
  none. The working set was retaken at `23d4746` in `0fd7d5e`: 61 of 61 hashes verified, `npm run golden` 184 exact.

* **The worklet** (60 s of `steady`, five runs of Low Light *Drop*, step 12): no underrun, **the first callback 1.239 to 1.568 ms**,
  under the 2.127 ms limit, p50 0.43 to 0.46, p99 1.29 to 1.40 (I4b's after its build fixes: 1.204 to 1.259, p99 1.23 to 1.32, at a lower load);
  read by hand, the script does not check the limit. [measurements/engine-pi-i5/worklet](../measurements/engine-pi-i5/worklet/README.md).

* **Step 13's figures** (the five faults of [the review before the landing](../active/REPORT-pi-review-2026-12.md); on `e479fac` with
  step 13's changes in the tree, 2026-12-18, the same Apple M3 Pro; the times, the builds and the probe were read with the code
  before and after interleaved at a one-minute load of 5 to 9, so they are not baselines):
  * Chords on a full pool (8 plain sine voices, a 2 s release; the largest second difference at a chord change, deterministic):
    three notes −46.1 and four −36.9 dBFS with four spare voices, −6.7 and −2.9 with two. Five and six notes still cut, with four
    spares as with two: −0.8 and +3.2 with four, +3.7 and +7.1 with two; six or eight spares read as four only on chords of up to
    four. Over the 61 references 184 steals fade and 0 are cut (180 and 4 before), and 16 cut a victim that never sounded, which no
    spare count changes.
  * The builds with four spares (two runs each, before → after): 16 voices × 8 lanes 10.74 and 10.59 → 11.60 and 12.57 ms (+9 to
    18%; 160 copies of the voice stage, not 144; buffers 3.55 → 3.94 MB, heap 11.36 → 12.64 MB, +11%); 32 × 4 8.65 and 8.69 → 9.68
    and 9.21 ms (+6 to 12%; memory +6 to 7%); 8 × 1 1.58 and 1.43 → 1.72 and 1.67 ms (+6 to 17%; units 144 → 172, buffers +13%,
    heap +16%). Every shape pays for the spares' copies. An edit while playing: the blocks before the install unchanged (3 for the
    flagship at 32 × 4, 4 for the 80-node voice at 32 × 1), the blocks after it 39 → 42 and 60 → 64; over the 75 shipped plans
    206 → 230 slices, the slice p99 unchanged (0.65 to 0.80 → 0.61 to 0.77 ms).
  * Mute and solo (deterministic): a sine at 0.8 muted mid-block steps by at most 0.0053 between two frames (0.80 before; 0.0059 for
    a send knob under another track's solo) and is exactly silent 239 frames after. The strip's `startBlock` costs about 8 ns; 32
    strips at rest 25.3 and 25.9 → 26.2 and 25.9 µs; a strip costs about 1.9 times its rest cost for the two blocks of a fade. The
    scenes' sum 3.465 → 3.401 ms, none over 10%; the flagship voice 17.12 and 17.05 → 17.30 and 17.08 µs; the note-on rows within
    ±3.2%.
  * The reverb's predelay swept from 10 to 50 ms over 0.5 s on a 220 Hz sine (deterministic): +0.7 dB above 4 kHz over a held
    predelay (before +50.4 given as a buffer, +61.5 as values set per block). `modulation/reverb/predelay` 5.165 and 5.284 → 6.178
    and 6.436 µs (+20.7%); the other reverb rows within 3%, the held reverb 4.24 → 4.23; while a glide runs after a knob move, about
    +0.7 µs a block for about 0.3 s.
  * The allocation probe (two runs a tree): `strip/mute-fade` 0 B a block in each; *steal* 1.104 and 1.104 → 3.84 and 1.248, its
    lowest and highest trials the same (0.512, 7.893); *arrangement*'s middle trial 1.579 → 1.915 in both runs, at the same sites
    (BACKLOG X24).
  * The LFO's restart under a fade, a 5 ms crossfade (listening row 33's render, deterministic): the largest step from a restart
    through 10 ms after it 0.0063 to 0.0076 (0.07 to 0.25 before; at `fade` 0 0.0092 to 0.0095, unchanged); above 1 kHz in 1024
    frames around a restart, the loudest of seven, −78.4 dBFS (−29.3 before). Its cost, µs a block, interleaved at a load of 4 to 7:
    `node/lfo` 1.58 → 1.69 to 1.73, `/smooth` 0.78 → 0.85 to 0.90, `/one-shot` 1.59 to 1.61 → 1.72 to 1.82, `/fade` 1.56 → 1.71 to
    1.78, `/block` 0.158 → 0.164 to 0.172 (7 to 14% up in the node runner); the modulation and automation rows unchanged
    (`modulation/lfo/constant` 2.76 to 2.78 → 2.74 to 2.84). The allocation probe: every LFO row 0, `scene/power` 1.643.
  * Renders: *organ stab* alone moved, its stochastic check passing
    ([step-13-moved-renders.md](../measurements/engine-pi-i5/step-13-moved-renders.md)). The working set was retaken at `699f763`:
    `render-references.ts --verify` 61 of 61 hashes, `npm run golden` 184 exact; *organ stab*'s fingerprint the one that changed.
  * Read again at `91a9bfb`, the step's last commit, a clean tree with the `silenced()` hook, by the performance review on
    2026-12-18 (a one-minute load of 4 to 7.7, so these are not baselines either):
    * The allocation probe, two runs: the same 220 rows, 11 of them not 0, none moved against the figures above.
      `strip/mute-fade`, every LFO row, *live-arp-held* and *switch-bypass* read 0 in both. *Drop* reads 4.736 in both, the known
      flip (BACKLOG X24: 0.594 and 4.74 have both been read).
    * The scenes' sum 3.193 ms; the flagship voice 16.05, 63.3 and 126.0 µs at 1, 4 and 8 lanes.
    * A start from silence (`restartStage`, ns a note, one voice's lanes): at 16 voices × 8 lanes 1287 to 1332, of which the
      `silenced` loop is 1265 to 1278 (96 node runs a voice, 16 of them with the method) and the bare walk over the runs 430 to
      458; at 16 × 1 121 to 130, the loop 116. That is 6 to 7% of the one-oscillator note-on block (1.84 µs in the same
      session) and about 1% of a 16 × 8 voice's block (126 µs). BACKLOG X47 holds a way to make it cheaper.
    * The worklet, five `steady` runs of 60 s on Low Light *Drop*: the first callback 1.377, 1.272, 1.427, 1.289 and 1.312 ms,
      under the 2.127 ms limit (step 12 read 1.239 to 1.568); no underrun; p99 1.43 to 1.56 ms (step 12: 1.29 to 1.40 at a
      load of 3.2 to 4.9). One callback in run 1 ran over the 2.667 ms quantum (2.744 ms wall time), with no build, command or
      garbage collection in it ([the runs](../measurements/engine-pi-i5/worklet/README.md#under-load-at-91a9bfb)).

* **The listening checks**, the owner's: the pairs of the first (after the filter) in
  [listening-1.md](../measurements/engine-pi-i5/listening-1.md), of the second (after the last step) in
  [listening-2.md](../measurements/engine-pi-i5/listening-2.md).
* **The second listening check, measured** (at `515ee6e` over the page's 97 files, 2026-12-18, the measures of
  `tests/harness/hearing.ts` run by `scripts/engine-harness/measure-listening-2.ts`; deterministic, two runs gave the same table;
  [listening-2-measured.md](../measurements/engine-pi-i5/listening-2-measured.md)): of 51 rows and 97 checks, 67 as expected, 15
  open on taste, 10 open near a threshold, 2 not measured, 3 not as expected (row 42's notch at *High*, the band from 7.1 to 8.9 kHz
  18.7 dB down; rows 50 and 8, two takes of the same interference). No file has a sample that is not finite, a true peak over
  0 dBTP or a silent channel. Every "inaudible" there assumes a full-scale sine at 100 dB SPL.
* **The reverb's fresh predelay** (at `7efc660`, the fix that check found): a reverb just made with its predelay under a buffer bent
  listening row 49's tone by about 4.5 semitones over its first 0.45 s (−18.9 dBFS of difference on a signal of −16.7); after the
  fix row 49's after equals its before over the first 0.5 s exactly. No reference render moved (`render-references.ts --verify`
  61 of 61, `npm run golden` 184 exact), the reverb's probe rows read 0, `modulation/reverb/predelay` 5.94 to 6.08 µs (unchanged).

## Engine PI, I6

* **The golden renders on Linux** (2026-12-20, step 5's first act, the tree at `27431dc`; method `npm run golden:report`, the
  report mode, run by CI after `npm test`, run 50678524919 on pull request 11, and by hand on the Mac). CI's platform line:
  linux x64, Node v24.24.0, V8 13.6.233.17-node.66, Intel Xeon Platinum 8573C (GitHub's `ubuntu-latest`); the Mac's: darwin
  arm64, Node v24.22.1, V8 13.6.233.17-node.58, Apple M3 Pro. Both read 0 of 61 renders over a tolerance, 0 of 1017688
  fingerprint cells moved, and 61 of 61 renders giving the WAV bytes the manifest records, on two Node patches. The renders
  took 41.1 s there and 25.7 and 25.8 s on the Mac (two runs).
* **What the golden check catches** (2026-12-20, step 5, the Apple M3 Pro, `e5a925f` with step 5 in the tree; method: a
  scratch edit of `content.golden.test.ts` that scales every fresh render by one gain, or flips the lowest bit of one sample,
  run as `npm test` runs the file, with `GOLDEN_BYTES=0`, and as `npm run golden` with the WAVs, then reverted). With the bytes
  gating, 0.5 dB fails all 61 in `npm test`, as in `npm run golden`, and one bit of one sample of *demo* scene 1 fails that
  render in both (exact mode's 1e-6 alone lets it through). On the fingerprints alone (`GOLDEN_BYTES=0`) a settled render fails
  from 0.91 dB (2 renders; 0.90 passes) and a stochastic one from 6.00 dB (20 of 33; 5.99 passes).
* **The preset budget** (2026-12-20, step 5, the Apple M3 Pro, `e5a925f` with step 5 in the tree; method
  `npm run measure -- tests/measure/engine-presets.measure.test.ts`, which now asserts ADR-0015 rule 6's 40 µs over the
  Factory's per-voice rows and that every Factory instrument has one; three runs, a one-minute load of 3.8, 11.0 and 6.3
  before): 26 rows, none missing, the dearest *organ stab* 20.17, 21.04 and 20.79 µs, *bells* 17.64, 17.77 and 17.85,
  *drops* 13.05, 13.22 and 13.71. A run takes 21 s.

## Bit-for-bit references

The sound of the shipped content is held by the golden renders: 61 renders (both examples' scenes, the demo project's,
the Starters' tracks and the Factory's items), each with a fingerprint and its bytes' sha256 in git and a WAV outside it;
`npm test` holds every render to its fingerprint and its bytes ([verification](../dev/verification.md#golden-renders)). I6's set, the current one (taken at `975494b`, after the content rebuild), is in
[measurements/engine-pi-i6](../measurements/engine-pi-i6/README.md) (26 renders moved by the rebuilt content, all the same by the hearing measures); I5's (taken at `699f763`, step 13) is in
[measurements/engine-pi-i5](../measurements/engine-pi-i5/README.md) (51 renders moved by the band-limited oscillator, 50 by the
state-variable filter, none by the denormal flush, *organ stab* by four spare voices: [step 5](../measurements/engine-pi-i5/step-5-moved-renders.md),
[step 6](../measurements/engine-pi-i5/step-6-moved-renders.md), [step 10](../measurements/engine-pi-i5/step-10-moved-renders.md),
[step 13](../measurements/engine-pi-i5/step-13-moved-renders.md));
I4b's (taken at `3b943a0`) is in
[measurements/engine-pi-i4b](../measurements/engine-pi-i4b/changed-renders.md) (6 renders beyond 1e-6 against I4a's, all under -104 dBFS: the
effects that now sleep once their input is silent); I4a's is in
[measurements/engine-pi-i4a](../measurements/engine-pi-i4a/changed-renders.md) (15 renders changed from I3b's: where a
released voice is freed, the kick's ring filter, block-rate ramps outside an instrument's own stages); I3b's is in
[measurements/engine-pi-i3b](../measurements/engine-pi-i3b/changed-renders.md) (60 renders changed from I3a's: 26 steals
that now fade and reset, the cutoff's read point, the voice settings given to presets, the pitch in the last bits);
I3a's is in [measurements/engine-pi-i3a](../measurements/engine-pi-i3a/changed-renders.md) (ten renders changed from
I2's, the Hall returns on *Reverb*); I2's is in
[measurements/engine-pi-i2](../measurements/engine-pi-i2/changed-renders.md); I0's stays in
[measurements/engine-pi-i0](../measurements/engine-pi-i0/README.md#the-reference-set-step-6), for I6's listening pass.
The sampler's output is held by the hashes in `sampler.node.test.ts`.

## Bundle

After the vendor chunk split, the main chunk went from 705.5 kB to 400.1 kB, React 218.8 kB, menu dependencies
85.8 kB, and the audio worklet 117.8 kB (slice 1, 2026-10). These numbers predate the redesign; measure again before
using them ([BACKLOG](../BACKLOG.md#performance) P4). The spectrum worker is its own chunk, 106.5 kB (round 11d-1,
2026-10-31), 109.6 kB with the band edits (round 11d-2): it imports `@core`'s index.

With `src/core` in its own chunk (library phase 5, 2026-11-05, `df33d91`, `npm run build` on the main development
machine, gzipped sizes from Vite's report): `core` 123.0 kB, `state` 29.7 kB (146.9 before), main `index` 112.3 kB
(114.8 before); the eager total grew about 2.9 kB, under 1 kB of it the step's own code. The lazy `library` chunk
(the library service) stays 3.7 kB. At the end of phase 5 (`d2d50d4`): `core` 123.7 kB, `state` 30.0 kB,
`index` 112.9 kB, `LibraryPanel` 10.4 kB.

With the Factory (library phase 6, 2026-11-05, gzipped, against `cb124ef`): a lazy `factory` chunk of 16.9 kB (5.4 kB
gzipped), not preloaded; `index` 112.9 → 112.3 kB, `core` 123.7 → 124.9, `state` 30.0 → 30.7, `LibraryPanel` 10.4 → 11.0,
`library` 1.8 → 1.9. `vite build` takes about 0.4 s after `tsc`.

With the library clipboard, multi-drag and the hint (library phase 7, 2026-11-05, gzipped, against `7a00065`): `index`
112.28 → 112.33 kB, `state` 30.18 → 32.35, `LibraryPanel` 10.94 → 11.46; `core`, `factory` and `library` unchanged.

## Project files

Library links (library phase 5, 2026-11-05): Low Light with ten of its instruments saved and inserted again as linked
sounds (26 tracks, 282 pairs) is 510 331 bytes, against 501 329 with the links stripped: 9 002 bytes, 1.8 %, about
900 bytes a link. It loads without warnings and reads back identical; measured with a throwaway Vitest file running
`captureLibraryAsset` and `insertLibraryAsset` on the example.

## Test suites

The main development machine (12 logical cores), on `feat/library-improvements`:

* **`npm test`** (2026-11-04, `953d72d` with library work in progress): 246 files in 29 s wall, 107 s summed over
  files. The wall time is set by `core/examples/low-light.test.ts` (28 s) and `glass-rain.test.ts` (24 s), most of it
  their *cannot be broken by Randomize* tests (14 s and 17 s); `core/engine` is another 35 s summed, spread over 33 files.
* **`test:smoke`**: 229 tests summed to about 250 s on one worker (2026-11-04, the run's HTML report). On two workers
  (2026-11-05, `204821d` plus the worker change), 235 tests passed in 148 s wall, 278 s summed. The longest files then
  were `arrangement` (33 s), `views-at-min-size` (28 s), `wave-editor` (25 s), `wave-marks` (22 s) and `automation`
  (20 s). A probe on six workers (2026-11-04) took 101 s wall.
* `tsc --noEmit` and `vite build` take about 3 s together.
* **`npm test` with the engine harness's tests** (2026-11-07, `a62635c`, Node 24): 3548 tests took 26 to 28 s before the
  engine PI's I0 and 3640 take 19 to 22 s after it (21.4 s on Node 22); the machine's load moved the figure more than
  the harness's tests, which take about 3 s of test time in parallel. `npm run golden` takes about 80 s.
* **`npm test` after I2** (2026-11-15, `f8dd018` with step 11): 346 files and 4325 tests (7 skipped) in 17 s; the equivalence suites, the v1
  adapter and `old-projects.test.ts` (406 tests in 7 files) are gone. `npm run golden` takes 27 to 36 s (62 tests, exact mode with the WAVs).
* **`npm test` after I3a** (2026-11-16, `414d33a` with step 7): 369 files (8 skipped) and 4534 tests (7 skipped) in 18 s. `npm run golden` takes
  about 35 s (62 tests, exact mode with the WAVs).
* **`npm test` after I3b** (2026-11-17, `e5b51e4` with step 8): 389 files (9 skipped) and 4809 tests (8 skipped) in about 24 s.
* **`npm test` with the goldens** (2026-12-20, I6 step 5, the M3 Pro, `/usr/bin/time -p npm test`, three runs each, one after
  another, so each set's later runs start at the load the earlier ones leave: 3.3 and 2.7 before the first of each set, 26 to
  42 during): at `e5a925f` 8384 tests (21 skipped) in 62.3, 61.7 and 61.8 s wall, 598.6, 597.1 and 595.0 s of CPU (user and
  system); with step 5 8569 tests (the 184 golden tests and a unit test of the preset budget; 21 skipped; 8570 since, with a unit
  test of `missingPerVoice`) in 71.1, 69.7 and
  80.0 s wall (the third began at a load of 30.6), 745.6, 743.4 and 755.9 s of CPU: about 9 to 18 s and 150 s more. In a full
  run `plan-form.golden.test.ts` takes about 64 s, `content` 48 and `note-identity` 40, beside the longest file,
  `dormancy-twin` (67 s); without `note-identity` the run saves about 4.5 s and 37 s of CPU, the most that sharing its renders
  with `content` could save. `npm run golden` takes 38 to 39 s (184 tests, exact for 61 with the WAVs). The preset gate,
  `npm run test:gate` (50 tests, its own run): 26.6 s wall, 28.3 s of CPU.
