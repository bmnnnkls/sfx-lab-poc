# Engine PI, I1: the node contract and the plan executor

What the engine costs and allocates after I1 (Node API v2 and the flat plan executor, step 9), measured the way I0 measured it
([engine-pi-i0](../engine-pi-i0/README.md)), so that the two can be put side by side. The plan is
[PLAN-engine-pi-i1-node-contract](../../archive/engine-pi/PLAN-engine-pi-i1-node-contract.md); the method is
[verification](../../dev/verification.md#the-cpu-harness). The code is `tests/harness/`, `tests/measure/` and
`scripts/engine-harness/`. Nothing here changes the app or the engine.

Machine for every figure: Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6.233.17-node.58, darwin arm64, 48 kHz, 128-frame
blocks, runner `vitest-native` (`vitest.measure.config.ts`). Taken on 2026-11-08 at HEAD `86f7909` plus the uncommitted step 9
(the files record `commit: 86f7909` and its dirty files); `fbb08da` (the step 9 commit of I1) holds exactly this tree. Each CPU figure is
the median of five trials, as two runs back to back (run 1, then run 2 of every section), nothing else running.

| File | Load (1 min, before to after) | Baseline |
|---|---|---|
| `run-1/cpu-scenes.json` | 3.48 to 3.17 | yes |
| `run-1/cpu-nodes.json` | 3.17 to 3.17 | yes |
| `run-1/cpu-presets.json` | 3.17 to 3.13 | yes |
| `run-1/cpu-automation.json` | 3.13 to 3.13 | yes |
| `run-1/cpu-alloc.json` (with `ALLOC_SITES=1`) | 3.13 to 1.84 | yes |
| `run-2/cpu-scenes.json` | 1.84 to 2.32 | yes |
| `run-2/cpu-nodes.json` | 2.32 to 2.32 | yes |
| `run-2/cpu-presets.json` | 2.32 to 2.30 | yes |
| `run-2/cpu-automation.json` | 2.30 to 2.30 | yes |
| `run-2/cpu-alloc.json` (with `ALLOC_SITES=1`) | 2.30 to 1.92 | yes |
| `run-3/cpu-nodes.json` (the rerun of the flagged section) | 2.18 to 2.18 | yes |

A run is a baseline only when the 1-minute load is below 6 (half the cores) before and after: all eleven are. `compare-runs.ts`
between run 1 and run 2 flags no row in scenes (19 rows, largest difference 3.4%, `scene/low-light/8-outro`), presets (309,
8.1%, `preset/factory/drums/kick/held`), automation (9, 3.5%) or allocation (86, 0.0%). **Nodes flag one row**:
`node/schmitt` (0.827 against 1.109 µs, 34.1%), of 78 rows, the next largest 8.7%. The rerun (run 3) flagged `node/smooth`
(0.514 against 0.804, 56%) and `node/schmitt` (0.827 against 1.048, 27%) against run 1, and `node/quantize` (0.603 against
0.547, 10.1%) against run 2. These are three math nodes at 0.5 to 1.1 µs: the 71 math, logic and conversion types share one
`process` call site per rule, so a row depends on which cases ran before it and on what V8 inlined (the allocation notes of
I0 say the same of its rows), and the figure jumps between two values from run to run. They are recorded, not hidden: use
the run-to-run range (smooth 0.51 to 0.80, schmitt 0.83 to 1.11, quantize 0.55 to 0.60), not one run. No other node row of
any of the three runs moved by more than 10%.

## CPU

### Scenes (ms per block, run 1 / run 2, and I0's mean)

A block is 2.667 ms of audio. Every scene is faster than I0, by 0.58 to 0.85 times (the sum of the 19 scenes 3.73 ms to
2.34 ms, 0.63).

| Scene | Run 1 | Run 2 | I0 (mean of its two runs) | Ratio | Node instances | Sounding voices |
|---|---|---|---|---|---|---|
| low-light/1-intro | 0.143 | 0.139 | 0.227 | 0.62 | 1063 | 7 |
| low-light/2-groove | 0.139 | 0.139 | 0.223 | 0.62 | 1063 | 7 |
| low-light/3-stab | 0.163 | 0.158 | 0.248 | 0.65 | 1063 | 7 |
| low-light/4-hook | 0.174 | 0.174 | 0.278 | 0.63 | 1063 | 10 |
| low-light/5-break | 0.149 | 0.145 | 0.227 | 0.65 | 1063 | 8 |
| low-light/6-build | 0.213 | 0.217 | 0.334 | 0.64 | 1063 | 14 |
| low-light/7-drop | 0.188 | 0.194 | 0.305 | 0.63 | 1063 | 10 |
| low-light/8-outro | 0.143 | 0.147 | 0.221 | 0.66 | 1063 | 8 |
| glass-rain/1-fog | 0.126 | 0.128 | 0.197 | 0.65 | 721 | 7 |
| glass-rain/2-rain | 0.150 | 0.154 | 0.248 | 0.61 | 721 | 9 |
| glass-rain/3-glass | 0.150 | 0.151 | 0.246 | 0.61 | 721 | 10 |
| glass-rain/4-garden | 0.171 | 0.172 | 0.297 | 0.58 | 721 | 12 |
| glass-rain/5-storm | 0.179 | 0.176 | 0.305 | 0.58 | 721 | 13 |
| glass-rain/6-clearing | 0.150 | 0.149 | 0.245 | 0.61 | 721 | 9 |
| demo/1 | 0.025 | 0.025 | 0.033 | 0.75 | 134 | 4 |
| demo/2 | 0.023 | 0.022 | 0.030 | 0.75 | 134 | 4 |
| demo/3 | 0.015 | 0.015 | 0.018 | 0.84 | 134 | 0 |
| demo/4 | 0.012 | 0.012 | 0.014 | 0.85 | 134 | 0 |
| starters/1-start | 0.029 | 0.029 | 0.034 | 0.85 | 757 | 0 |

The busiest scene (Low Light 6 Build, 0.215 ms) uses about 8% of one core, where I0 used 13%.

### Nodes (µs per block, run 1 / run 2 / run 3, against I0)

78 rows: 71 mono and 7 for the nodes that run under `PatchNode.stereo`. A node alone is a lower bound for an engine. The ratio is the median of the three runs over I0's mean. The row set is the same as I0's, but the **stereo rows changed meaning**: I0 ran two copies on the halves of planar buffers for every `stereoCapable` type; now a `lift` node runs two copies on channel views (as the plan does) and `trackIn/stereo` is one two-channel instance.

| Node | Run 1 | Run 2 | Run 3 | I0 | Ratio |
|---|---|---|---|---|---|
| `pitch` | 10.79 | 11.00 | 10.71 | 11.17 | 0.97 |
| `stereoReverb` | 7.582 | 7.554 | 7.591 | 9.192 | 0.82 |
| `compressor/stereo` | 7.325 | 7.515 | 7.154 | 11.72 | 0.62 |
| `reverb` | 3.997 | 4.015 | 4.012 | 4.409 | 0.91 |
| `compressor` | 3.691 | 3.752 | 3.560 | 5.874 | 0.63 |
| `delay/stereo` | 2.684 | 2.720 | 2.688 | 3.342 | 0.80 |
| `lfo` | 2.468 | 2.478 | 2.450 | 1.863 | 1.32 |
| `pingPong` | 2.194 | 2.239 | 2.278 | 2.734 | 0.82 |
| `comb/stereo` | 2.109 | 2.113 | 2.105 | 2.652 | 0.80 |
| `oscillator` | 1.957 | 1.980 | 1.979 | 2.266 | 0.87 |
| `perlin` | 2.012 | 2.042 | 1.896 | 2.988 | 0.67 |
| `dbToGain` | 1.664 | 1.694 | 1.631 | 2.870 | 0.58 |
| `sampler` | 1.635 | 1.654 | 1.621 | 2.682 | 0.61 |
| `filter/stereo` | 1.592 | 1.616 | 1.604 | 2.136 | 0.75 |
| `gainToDb` | 1.501 | 1.501 | 1.501 | 3.226 | 0.47 |
| `level` | 1.527 | 1.549 | 1.477 | 2.469 | 0.62 |
| `semitonesToRatio` | 1.402 | 1.398 | 1.385 | 2.291 | 0.61 |
| `delay` | 1.318 | 1.351 | 1.323 | 1.660 | 0.80 |
| `comb` | 1.054 | 1.055 | 1.053 | 1.314 | 0.80 |
| `schmitt` | 0.827 | 1.109 | 1.048 | 2.081 | 0.50 |
| `eq/stereo` | 0.977 | 1.037 | 0.968 | 2.198 | 0.44 |
| `hzToMidi` | 0.960 | 0.994 | 0.954 | 2.680 | 0.36 |
| `midiToHz` | 0.905 | 0.906 | 0.921 | 1.959 | 0.46 |
| `ratioToSemitones` | 0.913 | 0.920 | 0.914 | 1.977 | 0.46 |
| `filter` | 0.788 | 0.802 | 0.804 | 1.076 | 0.75 |
| `smooth` | 0.514 | 0.514 | 0.804 | 1.531 | 0.34 |
| `controlDelay` | 0.609 | 0.610 | 0.665 | 1.128 | 0.54 |
| `counter` | 0.611 | 0.612 | 0.624 | 0.968 | 0.63 |
| `geiger` | 0.612 | 0.622 | 0.612 | 1.911 | 0.32 |
| `msToHz` | 0.559 | 0.606 | 0.579 | 1.485 | 0.39 |
| `flipFlop` | 0.559 | 0.566 | 0.568 | 0.977 | 0.58 |
| `divider` | 0.556 | 0.557 | 0.558 | 0.991 | 0.56 |
| `compare` | 0.557 | 0.545 | 0.551 | 1.558 | 0.35 |
| `quantize` | 0.602 | 0.603 | 0.547 | 1.925 | 0.31 |
| `hzToMs` | 0.536 | 0.583 | 0.539 | 1.487 | 0.36 |
| `follower` | 0.493 | 0.492 | 0.490 | 0.902 | 0.55 |
| `sampleHold` | 0.484 | 0.491 | 0.484 | 1.008 | 0.48 |
| `eq` | 0.484 | 0.517 | 0.483 | 1.094 | 0.44 |
| `edge` | 0.431 | 0.433 | 0.438 | 0.883 | 0.49 |
| `mix` | 0.400 | 0.400 | 0.412 | 1.364 | 0.29 |
| `mapRange` | 0.397 | 0.396 | 0.410 | 2.614 | 0.15 |
| `clock` | 0.399 | 0.420 | 0.404 | 1.360 | 0.30 |
| `divide` | 0.369 | 0.369 | 0.381 | 1.147 | 0.32 |
| `max` | 0.335 | 0.335 | 0.347 | 1.104 | 0.30 |
| `multiply` | 0.337 | 0.336 | 0.346 | 1.117 | 0.30 |
| `min` | 0.337 | 0.335 | 0.345 | 1.107 | 0.30 |
| `add` | 0.336 | 0.335 | 0.344 | 1.105 | 0.30 |
| `subtract` | 0.336 | 0.336 | 0.343 | 1.110 | 0.30 |
| `random` | 0.298 | 0.311 | 0.298 | 0.862 | 0.35 |
| `clamp` | 0.282 | 0.282 | 0.290 | 1.918 | 0.15 |
| `noise` | 0.281 | 0.287 | 0.281 | 1.008 | 0.28 |
| `invert` | 0.271 | 0.271 | 0.280 | 0.915 | 0.30 |
| `abs` | 0.272 | 0.271 | 0.277 | 0.915 | 0.30 |
| `gain/stereo` | 0.242 | 0.245 | 0.241 | 0.743 | 0.33 |
| `envelope` | 0.207 | 0.217 | 0.201 | 0.458 | 0.45 |
| `width` | 0.159 | 0.159 | 0.159 | 0.557 | 0.28 |
| `xyPad` | 0.135 | 0.136 | 0.134 | 0.089 | 1.52 |
| `trackIn/stereo` | 0.127 | 0.127 | 0.125 | 0.216 | 0.59 |
| `pan` | 0.125 | 0.125 | 0.125 | 0.311 | 0.40 |
| `gain` | 0.120 | 0.120 | 0.117 | 0.370 | 0.32 |
| `monoSum` | 0.114 | 0.114 | 0.113 | 0.524 | 0.22 |
| `trackIn` | 0.111 | 0.111 | 0.111 | 0.123 | 0.91 |
| `note` | 0.092 | 0.093 | 0.092 | 0.096 | 0.95 |
| `control` | 0.073 | 0.072 | 0.072 | 0.049 | 1.47 |
| `switch` | 0.048 | 0.049 | 0.051 | 0.048 | 1.04 |
| `send` | 0.048 | 0.052 | 0.051 | 0.017 | 3.02 |
| `constant` | 0.046 | 0.046 | 0.046 | 0.047 | 0.99 |
| `selector` | 0.041 | 0.044 | 0.041 | 0.044 | 0.94 |
| `trackAudio` | 0.042 | 0.042 | 0.041 | 0.081 | 0.52 |
| `returnIn` | 0.038 | 0.039 | 0.040 | 0.258 | 0.15 |
| `masterIn` | 0.038 | 0.038 | 0.039 | 0.258 | 0.15 |
| `groupIn` | 0.039 | 0.038 | 0.038 | 0.259 | 0.15 |
| `midiCC` | 0.028 | 0.028 | 0.027 | 0.032 | 0.86 |
| `led` | 0.012 | 0.012 | 0.012 | 0.013 | 0.92 |
| `bar` | 0.012 | 0.012 | 0.012 | 0.013 | 0.92 |
| `display` | 0.012 | 0.012 | 0.012 | 0.013 | 0.92 |
| `trackOut` | 0.011 | 0.011 | 0.011 | 0.011 | 1.02 |
| `output` | 0.011 | 0.011 | 0.011 | 0.011 | 1.01 |

Geometric mean of the ratios 0.51; 62 of the 78 rows are more than 10% faster than I0, 12 are within 10% and 4 are more than 10% slower (below).

### Presets (µs per block, run 1 / run 2)

309 rows (54 instrument cases with held, chord, pattern, idle and per voice; 13 effect cases), the same set as I0's. **No row is more than 10% slower than I0**; the geometric mean of the ratios is 0.61.

| Reference patch | Idle | Held | Chord | Pattern | **Per voice** | I0 per voice |
|---|---|---|---|---|---|---|
| Flagship reference voice (24 nodes) | 3.41 / 3.44 | 18.09 / 17.96 | 58.90 / 58.14 | 53.04 / 52.39 | **13.87 / 13.68** | 27.2 / 28.2 |
| 7-saw unison | 3.42 / 3.44 | 10.04 / 9.66 | 27.58 / 27.10 | 25.33 / 25.28 | **6.04 / 5.92** | 10.0 / 10.7 |

The flagship's 13.8 µs per voice against ADR-0015's 40 µs budget (I0: 27.2 / 28.2). Across the 54 instrument cases the most expensive per voice are factory/generative/bells 18.4, glass-rain/bells 18.2, factory/keys-and-synths/organ-stab 17.2, low-light/stab 17.1; the cheapest low-light/dust 2.3. An idle track costs 3.4 to 8.8 µs per block (I0: 3.9 to 14.1). One-shot instruments are silent through held and chord, so their rows price decaying voices (`audibleInTrials: false`), as in I0.

### Automated parameter (µs per block, run 1 / run 2)

`automation/<node>/constant` against `/automated`: one node (or an empty graph, the floor) in a graph, the parameter stored or under a per-frame curve through the executor. The plan's 1.2× is not a gate (decision 10).

| Node, parameter | Constant | Automated | **Ratio** | Over the empty graph |
|---|---|---|---|---|
| (empty graph) | 0.745 / 0.740 | | | |
| gain, gain | 0.847 / 0.845 | 1.615 / 1.624 | **1.91 / 1.92** | 8.52 / 8.39 |
| filter, cutoff | 1.412 / 1.375 | 5.429 / 5.617 | **3.85 / 4.09** | 7.02 / 7.68 |
| oscillator, frequency | 1.969 / 1.964 | 2.763 / 2.779 | **1.40 / 1.42** | 1.65 / 1.67 |
| lfo, rate | 3.178 / 3.189 | 3.773 / 3.739 | **1.19 / 1.17** | 1.24 / 1.22 |

Step 2 recorded 5.8, 10.3, 5.6 and 5.3 for the same four (the adapter's frame at a time).
## Against I0: the rows more than 10% slower

The plan's Verification rule: no node more than 10% slower than I0 without a note. The ratio is the median of the three node
runs (two for scenes and presets) over I0's mean of its two runs. **No scene and no preset row is more than 10% slower**
(scenes 0.58 to 0.85, presets 0.61 geometric mean). Of the 78 node rows, four are:

| Row | I0 | I1 | Ratio | Likely cause |
|---|---|---|---|---|
| `send` | 0.017 | 0.051 | 3.0 | **Fixture changed.** I0's node was handed one planar buffer and the harness's board did nothing with it, so it cost almost nothing (the bare v1 node 0.007 at step 4); the v2 node copies its two channels for the board every block (0.033 at step 4, 0.051 now). In the engine that cost used to be the adapter's stereo copy, which is why no scene slowed. At the harness floor (tens of ns) |
| `xyPad` | 0.089 | 0.135 | 1.5 | The `HeldParams` loop over the node's parameters every block (clamp to range, keep the last finite value), +20 ns that step 4 measured for the control and the pad; 0.05 µs absolute, below the 0.3 µs an engine adds per node |
| `control` | 0.049 | 0.072 | 1.5 | The same loop; 0.02 µs absolute |
| `lfo` | 1.863 | 2.468 | 1.32 | Step 5's finding (+39% then): the sample-and-hold state of the random shape moved into typed arrays so the node does not box a double per frame (ADR-0005 rule 1); 0.6 µs a block, paid for 0 bytes allocated |

**Rows whose fixture changed, and so do not compare with I0's** (all but `send` are faster):

* The stereo-port types, whose input is now two planar channels of noise where I0 gave one array holding both halves, and
  whose output is two views: `pan` 0.31 to 0.13, `width` 0.56 to 0.16, `monoSum` 0.52 to 0.11, `pingPong` 2.73 to 2.24,
  `stereoReverb` 9.19 to 7.58, `returnIn`, `masterIn`, `groupIn` 0.26 to 0.04 (I0's copied a planar buffer into the shim's
  two views), `trackAudio` 0.08 to 0.04, `trackIn` 0.12 to 0.11, `trackOut` and `output` 0.011 (the same), `send` above.
* The rows whose modulation fill changed (a control or indicator input is a constant 0.5 as before, but the fill is chosen by
  `CONTROL_PORTS` and the declared channels instead of the v1 kinds): `led`, `display`, `bar` 0.013 to 0.012, `switch`
  0.048 to 0.049, `selector` 0.044 to 0.041, `constant` 0.047 to 0.046, `note` 0.096 to 0.092, `midiCC` 0.032 to 0.028, `smooth`
  1.53 to 0.51 (a run-to-run jitter of 0.5 to 0.8). None slower by more than the noise.
* The `/stereo` rows, now on the lifted or layout path, with channel views: `gain` 0.74 to 0.24, `filter` 2.14 to 1.60, `comb`
  2.65 to 2.11, `delay` 3.34 to 2.69, `compressor` 11.72 to 7.33, `eq` 2.20 to 0.98, `trackIn` 0.22 to 0.13 (one instance with
  two channels, where I0 ran two copies).

The scene rows are the arbiter, as in I0: they were 0.58 to 0.85 of I0's in every scene.

## Allocation

**Question.** Does a steady-state render allocate? I1's exit criterion is 0 bytes but for the note events themselves
(decision 9).

**Method.** As I0's: after a warm-up and a forced collection, windows of 3 750 blocks for a node and a whole number of the
loop (2 880 blocks for *Drop*, 1 500 for the others) for a scene; `ALLOC_SITES=1`. 86 rows in both runs, no flagged row, the
scenes within 0.00%.

### The scenes (bytes per block, run 1 / run 2)

| Scene | Run 1 | Run 2 | Collections | What it carries |
|---|---|---|---|---|

| Low Light 7 Drop | 1161.3 | 1161.3 | 0 | the note events (clip launcher, identities, mappers) |
| Voice-steal pool | 79.3 | 79.3 | 0 | the note events |
| Lane on a node parameter | 35.8 | 35.8 | 0 | the note events |
| Drop, no note events | 0.0 | 0.0 | 0 | **0** |
| Arrangement, no note events | 95.5 | 95.5 | 0 | the Note node's remainder |
| Session audio clips, no note events | 32.0 | 32.0 | 0 | the Note node's remainder |
| Count-in, no note events | 0.0 | 0.0 | 0 | **0** |
| Clocked arpeggiator holding a chord | 140.6 | 140.6 | 0 | the arpeggiator's steps (note events) |

Nothing collected in any window (0 collections a second). I0 read 774 723 (*Drop*), 316 973 (*steal*) and 429 912
(*automation*): 667, 4 000 and 12 000 times less. *Drop*, *steal*, *automation* and *arp* allocate only where a note event is
made: the top sites (sampled, by stack) are `clipEvents` (`session/clip-launcher.ts:170`, 438 of 1 026 bytes in *Drop*),
`qualify` (`notefx/graph.ts:79`, 94), `childIdentity` (`session/note-identity.ts:29`, 93), and the array `push` and `sort` of the
events; *steal* is `clipEvents` (50 of 80) and the pool's `sort`; *automation* is `clipEvents` (31 of 34). The *arrangement*
(95) and *session-audio* (32) carry the Note node's known remainder (`process`, `dsp/nodes/note.node.ts:19`, 93 and 32
bytes): about 32 B per held voice per block in probe order, while the pitch wheel or pressure holds a fraction; the
node alone reads 0 and I3b decides on `VoiceState`. *No-notes* and *count-in* read 0.

### Nodes

**All 78 node cases read 0 bytes and are clean** in both runs: no growth, no collection, none of I0's 65 that allocated up
to 12 288 bytes a block. (A node alone can still allocate in an engine; the scene rows are the arbiter.)


## Reproduce

```sh
# two runs back to back, each section in its own process; check `uptime` before and after each (the load below 6)
for run in 1 2; do
  for section in cpu nodes presets automation alloc; do
    MEASURE_OUT_DIR=docs/measurements/engine-pi-i1/run-$run npm run measure -- tests/measure/engine-$section.measure.test.ts
    # (the allocation section was run with ALLOC_SITES=1 in front)
  done
done
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts docs/measurements/engine-pi-i1/run-1/cpu-scenes.json docs/measurements/engine-pi-i1/run-2/cpu-scenes.json
```

The JSON of each section is `run-N/cpu-<section>.json` (`scenes`, `nodes`, `presets`, `automation`, `alloc`): the environment, the
load before and after, `baseline`, and the rows with their trials. The allocation JSON carries the sites under `sites`.
