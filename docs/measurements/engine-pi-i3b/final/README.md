# Engine PI, I3b step 8: the engine after I3b

**Question.** What does the engine cost and allocate after I3b (voice settings with a pool of spares and fading steals, the
voice's facts as one typed array, pitch as a note number on every pitched node, `fm`, unison lanes, tuning), against I3a's
baseline ([engine-pi-i3a](../../engine-pi-i3a/final/README.md))? The plan's exit criterion: no scene and no preset more
than 10% slower than I3a's without a note; and its Verification: the oscillator's rows on a still and a moving pitch, the
unison rows (the flagship voice at 1, 4 and 8 lanes), the build time and memory at the cap, and the allocation probe (every
node row 0, *no-notes* and *count-in* 0, the scenes at I3a's figures or below, *bent*, *bent-still* and *unison* at 0 beyond
their note events, the *arp* row baselined again).

**Method.** The five engine runners ([verification](../../../dev/verification.md#the-cpu-harness)) on the native runner: the
scene runner (`engine-cpu`), the node runner (`engine-nodes`), the per-preset runner (`engine-presets`), the modulated-parameter
runner (`engine-modulation`), the four timing runners twice back to back, the allocation probe (`engine-alloc`) once, and the
build runner (`engine-build`, `cpu-build.ts`, step 6's, which the cap was measured with) once. Each timing run started when the
1-minute load was below 6. `compare-runs.ts` compares the two runs of each. Against I3a each row's mean of the two runs is
taken on both sides ([I3a's runs](../../engine-pi-i3a/final/README.md)). To say where a cost came from, the preset runner
also ran once at I3a's step 7 (`0abc57c`, the code I3a measured) and at each of I3b's steps 2 to 7 (`9083e68`, `2b2d845`,
`4d5e6f3`, `7d87cc2`, `58d7ed3`, `6e2983b`) in the same session, each read through `git archive` into a folder of its own, and the
scene runner twice at five of them (`steps/by-step.json`). The code at `0abc57c` reproduces I3a's recorded presets: the
geometric mean of the ratios is 0.999 and no row is more than 10% off.

**Runs.** 2026-11-17, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks. The files record
`commit: e5b51e4` with step 8's uncommitted tree (the UI, the docs and the tests; the step's commit holds that tree). Every run
is a baseline: the 1-minute load below 6 before and after (the 5-minute load in brackets, which was 7 to 10 at the start, the
machine having been busy with the step's own gate until just before; the figures each file records).

| File | Load before → after |
|---|---|
| `run-1/cpu-scenes.json` | 4.77 (9.94) → 4.34 (9.67) |
| `run-1/cpu-nodes.json` | 4.34 (9.67) → 4.34 (9.67) |
| `run-1/cpu-presets.json` | 4.31 (9.58) → 3.97 (9.24) |
| `run-1/cpu-modulation.json` | 4.21 (9.20) → 3.17 (8.21) |
| `run-2/cpu-scenes.json` | 3.17 (8.21) → 3.08 (8.11) |
| `run-2/cpu-nodes.json` | 3.23 (8.06) → 3.23 (8.06) |
| `run-2/cpu-presets.json` | 3.23 (8.06) → 3.13 (7.72) |
| `run-2/cpu-modulation.json` | 3.13 (7.72) → 4.12 (7.43) |
| `run-1/cpu-alloc.json` | 4.27 (7.41) → 4.42 (6.53) (allocation does not depend on load) |
| `run-1/cpu-builds.json` | 3.07 (4.64) → 3.07 (4.64) |

No run went above 6. Between the two runs `compare-runs.ts` flags, in scenes (19 rows) `scene/starters/1-start` (0.029 and
0.033 ms, 14.4%); in nodes (81) `follower` 51%, `controlDelay` 33%, `schmitt` 19% and `quantize` 15% (the 0.5 to 1 µs rows that
jump between two figures from process to process, as I2's and I3a's READMEs and BACKLOG T8 and T11 record); in presets (319)
`preset/glass-rain/ticks/pattern` (12.7%); in the modulated-parameter runner (317) `modulation/sampler/tune` (13.9%) and
`modulation/msToHz/unwired` (11.3%, a 0.05 µs row). So this is not a baseline in the strict sense of `compare-runs.ts` (no
flagged row), as I3a's was: the flagged rows are the known jumpers and one scene, one preset pattern and two modulated rows
that read 10 to 14% apart in a pair of runs; the means of two are used throughout.

```sh
for run in 1 2; do
  for runner in cpu nodes presets modulation; do
    uptime   # wait until the 1-minute load is below 6
    MEASURE_OUT_DIR=docs/measurements/engine-pi-i3b/final/run-$run npm run measure -- tests/measure/engine-$runner.measure.test.ts
    uptime
  done
done
MEASURE_OUT_DIR=docs/measurements/engine-pi-i3b/final/run-1 npm run measure -- tests/measure/engine-alloc.measure.test.ts
MEASURE_OUT_DIR=docs/measurements/engine-pi-i3b/final/run-1 npm run measure -- tests/measure/engine-build.measure.test.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## Scenes (ms per block, mean of two runs, against I3a's mean)

**No scene is more than 10% slower.** The geometric mean of the 19 ratios is 1.033; the sum of the scenes 2.388 ms (I3a) to
2.479 ms. The worst: Low Light *4-hook* 0.194 (I3a 0.180, 1.080), Glass Rain *5-storm* 0.187 (0.173, 1.079), *6-clearing* 0.157
(1.071), Low Light *5-break* 0.166 (0.155, 1.068), *3-stab* 0.171 (1.057); the busiest, Low Light *6-build*, 0.236 (0.233,
1.013), about 8% of one core; the demo project's four 1.01 to 1.03, the Starters' 1.04. Step 2 asked for *4-hook* and *5-break*
to be measured again quietly (3.7% and 7.6% slower at a load of 6 to 9, on the spares' regions and the held voices' peak
scan): at a load of 3 to 4 they are 8.0% and 6.8% slower than I3a's, against the code at `0abc57c` in the same session 4% and 13%
at step 2, 5% and 15% at step 3, 6% and 14% at step 5 and 8% and 9% at the end (single readings of one scene differ by several percent;
`steps/by-step.json`). The geometric mean of all scenes at those commits, against `0abc57c`: 1.023, 1.029, 1.034, 1.028.
The cost is spread over steps 2, 3 and 5, none of it a step beyond what a scene's pair of runs differs by.

## Presets (µs per block, mean of two runs, against I3a's mean)

319 rows, 309 of them I3a's (the other ten are the flagship voice at 4 and 8 unison lanes). **93 rows are more than 10% slower**,
the geometric mean of the 309 ratios is 1.066 (by part: held 1.060, chord 1.052, pattern 1.069, idle 1.033, per voice 1.122); 15
rows are more than 10% faster (the legato presets' chords, below). Where the cost comes from, from the preset runner at each step's
commit in the same session, against `0abc57c` (one run each, so a row's step is good to about ±5%, a pattern row's to more):

| After | Geometric mean of the 309 | Rows over 10% | Change from the step before |
|---|---:|---:|---:|
| step 2, the pool (`9083e68`) | 1.020 | 1 | 1.020 |
| step 3, the facts (`2b2d845`) | 1.048 | 28 | 1.027 |
| step 4, pitch in the sampler and the comb (`4d5e6f3`) | 1.042 | 18 | 0.995 |
| step 5, the oscillator, the filter and the content (`7d87cc2`) | 1.054 | 83 | 1.012 |
| step 6, lanes (`58d7ed3`) | 1.070 | 105 | 1.015 |
| step 7, tuning (`6e2983b`; no change to the engine's path) | 1.080 | 112 | 1.009 |

The last line is one run, and 1.009 is not a cost of step 7: see "Step 7" below. The 1.080 against this campaign's 1.066 (mean of two)
is the same noise of a single run.

The 93 rows, by the largest single step at the commits above (each row's S[n] / S[n−1] over steps 2 to 7): step 5 for 66 rows, step 3
for 15, step 7 for 6, step 2 for 5 and step 6 for 1. Step 7 changes no engine path and its six are noise (below); a row whose largest
step is under 1.10 sits inside a single run's ±5%, so it has no step of its own. Sorted that way:

* **The 16-voice chords: 8 rows, 1.37 to 2.71.** *stab* (Low Light's) and *organ-stab* (the Factory's) held, chord, pattern and
  per voice: step 5 gave both 16 voices at their old level (the owner's call), so their chord renders 16 voices where it
  rendered 8 (organ-stab chord 402.7 µs against 148.6, stab 410.9 against 152.1; held 104 to 109 against 76 to 79). The ledger
  names it: "the stab's 16 voices cost ×2.7 in its chord".
* **42 rows whose largest step is 1.10 or more, the cause the ledger records.**
  * **Step 5's rewire, 32 rows (1.10 to 1.42 against I3a).** The routed cutoffs and the rewire's math nodes (the pitch and cutoff
    CVs as routes, ratios as *Add*s of semitones): *riser* per voice 8.4 against 5.9 µs and held 12.6 against 10.2, *wind*,
    *basic-synth* and *noise-sweep* (Starters and Factory), *heart*, *pad*, *pluck*, *drone*, *arp*. The ledger: "the routed
    cutoffs and the rewire's math nodes keep about 43 preset rows over 10% against the commit before, each from the rewire", and it
    names *riser* per voice (8.6 against 6.5) and *basic-synth* pattern (19.2 against 16.0). *riser* and *wind*, now legato, also
    read higher per voice because their chord renders one voice, not eight: the per-voice figure divides the chord's cost less
    the idle cost by the voices sounding (their chords read 0.65 to 0.79 of I3a's, the 15 rows that got faster).
  * **Step 3's Note node, 10 rows (1.10 to 1.27)**, the per-voice and chord rows of short presets (*noise-sweep*, *heart*,
    *basic-synth*, *sub*, *ticks*): the Note node writes its eleven outputs every block (0.09 to 0.24 µs a block, 0.41 with every
    ramp moving, against a voice of 3 to 7 µs). The ledger: "the Note node's cost accepted (0.09 to 0.24 µs a block per voice,
    0.41 with every ramp moving; skipping unwired outputs would change ADR-0005's contract)".
* **43 rows with every step below 1.10 (30 of them at 1.08 or below): a sum of small steps, with no cause of their own.** The pool's
  1 to 9%, the facts' 2 to 8% and the rewire's 3 to 10% add up to 10 to 15% on a 7 to 30 µs row (*tok*, *drops*, *knocks*, *kick*,
  *bass*, *sub*, *arp*, the held rows of *drone*, *pad*, *heart*, *basic-synth*, *noise-sweep*, the patterns of *riser*, *sine-sub*,
  *expressive-lead*). The ledger prices each of the three steps (the pool's "1 to 3%" for the spares' regions and the held voices'
  peak scan, the Note node, the rewire); **it does not give these rows a cause, and this campaign does not either**. The owner accepted them on 2026-11-17, with BACKLOG X23 to profile them in I4. The range is
  the threshold: 30 rows if a step must be 1.08 or below to count as small, 43 if 1.10.

**Step 7.** The one run per commit puts step 7 (`6e2983b`, tuning, which the ledger gives no engine path) at 1.050 against
`58d7ed3` on the pattern rows (held 0.996, chord 1.000, idle 0.995, per voice 1.004), where the tuning lookup at the note-on is the
suspect. Measured again: the preset runner twice at `58d7ed3` and twice at `6e2983b`, interleaved (A B A B, each from its own
`git archive` folder, the 1-minute load 3.2 to 4.3 before each, 3.2 to 3.8 after; `58d7ed3`: 4.25 → 3.84, then 3.61 → 3.19,
`6e2983b`: 3.84 → 3.61, then 3.19 → 3.22). The pattern rows' geometric mean of `6e2983b` over `58d7ed3` is **0.997** for the first
pair and **1.006** for the second, 1.002 for the means of two (held 1.000, chord 1.002, idle 1.001, per voice 1.003); two runs of the
same commit differ by 0.3% (A against A) and 0.6% (B against B), and no pattern row of 69 is more than 5% slower (the largest 1.016).
**The 5% does not hold**: step 7's cost on the pattern rows is within the noise, about +0.2%. What the note-on path gained is a call
to `isMapped(this.tune, pitch)` (a double passed to a call, which V8 boxes where it does not inline it, ADR-0005 rule 1) and one
`target[index] !== target[index]` check in `tuneInto`; neither is measurable at a note-on in these rows. The 1.050 of the first
table was one run's noise, and so are the six rows whose largest step is step 7.

Step 6 (lanes) adds 1.5% to the geometric mean at one lane and moves no row over 10% by itself (the ledger: "the flagship voice 12.1 µs
at 1 lane, HEAD 12.1 to 13.3"; presets "within ±2%" at the commit before, one run each).

The unison rows (µs a block): the flagship voice, held / chord / pattern / idle / **per voice**, at 1 lane 15.7 / 50.3 / 44.9 / 3.8 /
**11.6**, at 4 lanes 51.6 / 186.2 / 164.8 / 4.0 / **45.5**, at 8 lanes 96.4 / 364.4 / 317.1 / 4.0 / **90.1**; the `unison-7`
preset (7 lanes) per voice 6.3. ADR-0015's gate is 40 µs a voice with all the lanes, "a voice of the flagship's weight fits three lanes":
three lanes is about 34 µs on these figures (11.6 at one, 45.5 at four), four is over.

## Nodes (µs per block, mean of two runs, against I3a's mean)

81 rows: the 79 of I3a's and two new (`node/tuning` 0.57, `node/oscillator/fm` 1.22). Of the 79 the geometric mean of the ratios is
0.989 and **three are more than 10% slower**: `note` 0.091 to 0.243 (2.68×, step 3's: eleven outputs, nine constant blocks and the
ramps, every block, the accepted cost above), and `follower` (1.24) and `schmitt` (1.23), two of the rows that jump between two
figures (`follower` 0.80 / 0.53, `schmitt` 1.12 / 0.94, run 1 / run 2; I3a's `smooth`, `controlDelay`, `schmitt` the same).
`oscillator` is **1.18** (I3a 1.98, 0.60: step 5's buffered loop moved out of `process` and the frequency worked out once per
block), `oscillator/fm` 1.22 (the same node with `fm` wired), `filter` 0.48 and `filter/stereo` 0.96 (0.91 and 1.83: the cutoff
input and `cvAmount` are gone, so a filter with nothing on its cutoff no longer reads a buffer), `sampler` 1.63 (1.71), `sampler/stereo`
1.48 (1.58), `comb` 1.09 (1.07), `tuning` 0.57, `gain`, `lfo`, `envelope`, `pan` and `masterIn` as before.

## The modulated-parameter runner (µs per block, constant against a parameter under a curve)

For the 160 node rows with their inputs wired (I3a's 161: the oscillator's `frequency`, `pitchAmount`, the filter's `cvAmount` and
the comb's `frequency` and `follow` are gone, `pitch`, `transpose` and the sampler's `pitch` are new), **122 are above 1.2×** (I3a
118), 64 above 2× (62), the geometric mean of the ratios 2.40 (2.33). Of the 308 rows in both sets the geometric mean of the ratios
against I3a is 1.005 and **three are more than 10% slower**: `automation/oscillator/automated` (2.70 to 3.25 µs, 1.20: by design, the harness's curve moves the pitch every frame and the oscillator now converts a moving pitch per frame through `exp2At` (ADR-0005 rule 7), where the old `frequency` read the curve in Hz; a flat buffer converts nothing, `processVarying` checks `seenPitch`), and the 0.05 to 0.07 µs `hzToMidi` and `msToHz` rows with nothing wired (1.15 and 1.13; `msToHz` is one of the
rows `compare-runs.ts` flags between the two runs, 11%; no code of theirs changed). The pitched nodes: the oscillator's `pitch`
1.21 constant, 2.29 under a curve (1.88×) against `detune` 2.30 (1.89×); the sampler's `pitch` 4.20 (2.62×); the comb's `pitch` 3.95
(3.59×) and `transpose` 3.93. Under a route (constant / LFO): oscillator `pitch` 2.32 / 6.05 (I3a's `frequency` 2.24 / 5.65), `detune`
2.33 / 6.05 (2.22 / 6.31), the sampler's `pitch` 2.91 / 8.09 and the comb's 2.18 / 7.57 (new), filter `cutoff` 1.60 / 4.68 (1.88 /
4.68), gain 1.20 / 3.89 (1.19 / 3.86). The executor rows (constant / automated): gain 0.91 / 1.16, filter 1.28 / 1.71, oscillator
2.06 / 3.25 (the constant row 1.92 before, +7%, outside the spread of its two runs and under the bar, **cause unknown**), LFO 3.28 / 3.89, the empty graph 0.81 (0.80).

**The oscillator on a still and a moving pitch.** On a still pitch the oscillator row is 1.17 to 1.19 µs and the constant row of
`route/oscillator/pitch` 2.32 (a graph with an LFO beside it and a knob routed at 0); on a moving one the node under a curve is 2.29
and under a route 6.05, the per-frame conversion included (`exp2At`; ADR-0005 rule 7). `scripts/engine-harness/compare-pitch-oscillator.ts`
counts the conversions: none per frame on a still pitch, one per frame on a moving one.

## Build time and memory at the cap (`build/flagship/<count>x<lanes>`, one run)

`new Instrument` for the flagship voice, ms to build, and the memory the instrument holds (typed arrays' backing stores plus
heap, each the growth over four builds kept between forced collections):

| Build | Copies | Median ms | Arrays | Heap | Total |
|---|---:|---:|---:|---:|---:|
| 8 voices × 1 lane | 10 | 0.89 | 0.25 MB | 0.74 MB | 1.0 MB |
| 32 × 1 | 34 | 2.36 | 0.77 MB | 2.36 MB | 3.1 MB |
| 32 × 4 (the cap, 128 copies, and 8 for the spares) | 136 | **6.62** | 3.03 MB | 9.05 MB | **12.1 MB** |
| 16 × 8 (the cap) | 144 | **6.79** | 2.39 MB | 7.13 MB | 9.5 MB |
| 32 × 8 (above the cap, for scale) | 272 | 11.74 | 5.98 MB | 17.94 MB | 23.9 MB |

A build at the cap takes 6.6 to 6.8 ms (step 6: 6.3 to 7.2), about 2.5 blocks of 2.67 ms on the audio thread, until I4's sliced builds
(ADR-0010); the plan is the planner's 0.12 to 0.15 ms of it.

## Allocation

`run-1/cpu-alloc.json` (167 rows), bytes per block after warm-up: *Drop* 1160.7 (I3a 1160.9), *steal* 80.08 (79.6), *automation*
35.8 (35.8), *no-notes* **0**, *arrangement* 1.43 (96.4), *session-audio* **0** (32.0), *count-in* **0**, *arp* 140.58 (144.7),
*routed* **0**, *sets* **0**, *newest* **0**, *telemetry* **0**, *bent* 43.90, *bent-still* 43.75, *unison* 43.75, *unison-sets* 50.77;
no collection in any window, and **all 148 node rows** (plain, at four channels and under a curve, `node/note`, `node/tuning` and
`node/oscillator/fm` among them) and **all 3 graph rows** read **0**.

* The scenes are at I3a's figures or below but *steal*, 0.5 B above (80.08 against 79.6): the clip launcher's note events and a
  sort in the steal scene (step 6's ledger: HEAD 79.81, its sites those; alone 81.46 against 82.28). *arrangement* and
  *session-audio* are lower because the typed-array facts left no boxed read in the voice, the instrument or the Note node.
* *bent* 43.90, *bent-still* 43.75 and *unison* 43.75 are only the clip launcher's note events (*bent-still* is *bent* with the
  wheel still, and reads the same as *unison*). `ALLOC_SITES=1` (V8's heap profiler, one run; its totals differ a little from the
  plain run's, 44.8, 47.3 and 47.9) names the sites: of *bent* `clipEvents` (`session/clip-launcher.ts:170`) 39.3 B a block, then
  `onRenderClock` (`engine/track-runtime.ts:570`) 1.1, `push` 1.3, `next` 0.9, `values` 0.4, `collectEvents` (`engine/engine.ts:874`)
  0.4, `delete` 0.2 and `apply` (`engine/track-runtime.ts:531`) 0.2; of *bent-still* `clipEvents` 37.7, `onRenderClock` 2.2, `push`
  2.0, `delete` 1.1, `next` 0.9, `schedule` 0.9, `values` 0.7, `collectEvents` 0.7, `add` (`engine/scheduled-events.ts:49`) 0.2; of
  *unison* `clipEvents` 40.3, `onRenderClock` 1.9, `next` 1.7, `push` 1.3, `delete` 0.9, `schedule` 0.7, `collectEvents` 0.4,
  `eventFrame` (`engine/engine.ts:864`) 0.2. Every site is the engine's note scheduling (the clip launcher, the track runtime's
  render clock, the scheduler's list); none is in the voice, the instrument or a node. *unison-sets* adds `voice.ts:360` (`render`,
  2.3 B) and `configure` (`instrument/voice-pool.ts:103`, 2.3 B) to the same scheduling, 38.3 B from `clipEvents`. *unison-sets*, the unison scene with a
  live set every 16 blocks, reads 50.77, a set about 37 B (16 of them the pool's `configure`, as at HEAD), on a rare path.
* *arp* is baselined again at **140.58** in the probe's own order (BACKLOG X18: 120 to 189 B a block in other orders, by V8's
  tiering; what is left of it is the arpeggiator's note events, not the voice).
