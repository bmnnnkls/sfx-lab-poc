# Engine PI, I4a step 7: the engine after I4a

**Question.** What does the engine cost and allocate after I4a (plans in the commands, builds in slices, installs by identity with a
duck, voices in the background, whole blocks with events at their frames, note events as rows), against I3b's baseline
([engine-pi-i3b/final](../../engine-pi-i3b/final/README.md))? The plan's exit criterion and Verification: no scene and no preset more than
10% slower than I3b's without a note; the build rows and the constant; the arpeggio scene; the allocation probe (every node row 0, the
note scenes at the residues the owner accepted, BACKLOG X24); and the worklet's first callback in five steady runs a scene, with the limit
set from them (decision 18; BACKLOG P7).

**Method.** As I3b's final: the scene, node, per-preset and modulated-parameter runners twice back to back on the native runner, the
allocation probe once and the build runners (`engine-build`: `build`, `build-slices`, `build-garbage`) once; each timing run started
below a 1-minute load of 6. `compare-runs.ts` compares the two runs of each; against I3b each row's mean of the two runs is taken on both
sides. The worklet trace is `scripts/review-benchmark/worklet-capacity.ts` against the production bundle, `steady`, 60 s, five runs on each
of Low Light 1 (*Intro*), Low Light 7 (*Drop*) and Glass Rain 5 (*Storm*), in [../worklet](../worklet/README.md) (`CAPACITY_SET=final`).

**Runs.** 2026-11-21, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks, at HEAD `214d5d4`; the harness files record
that commit with no change under `src/` or `tests/` (docs only were edited meanwhile). Every run is a baseline (the field is true in each
file), the 1-minute load below 6 before and after (5-minute load in brackets):

| File | Load before → after |
|---|---|
| `run-1/cpu-scenes.json` | 1.52 (2.57) → 1.64 (2.57) |
| `run-1/cpu-nodes.json` | 1.75 (2.58) → 1.75 (2.58) |
| `run-1/cpu-presets.json` | 1.75 (2.58) → 2.07 (2.59) |
| `run-1/cpu-modulation.json` | 2.07 (2.59) → 2.13 (2.54) |
| `run-2/cpu-scenes.json` | 2.13 (2.54) → 2.41 (2.58) |
| `run-2/cpu-nodes.json` | 2.41 (2.58) → 2.46 (2.59) |
| `run-2/cpu-presets.json` | 2.46 (2.59) → 2.18 (2.52) |
| `run-2/cpu-modulation.json` | 2.18 (2.52) → 2.10 (2.46) |
| `run-1/cpu-alloc.json` | 2.10 (2.46) → 4.50 (3.01) (allocation does not depend on load) |
| `run-1/cpu-builds.json`, `cpu-build-slices.json`, `cpu-build-garbage.json` | 2.51 (2.66) → 2.51 (2.66) |

`loads.txt` has the `uptime` lines of the session. **`compare-runs.ts` flags no row** in any of the four (scenes 20 rows, nodes 81, presets
319, modulated parameters 317), so this is a baseline in the strict sense, which I3b's was not.

```sh
for run in 1 2; do
  for runner in cpu nodes presets modulation; do
    uptime   # wait until the 1-minute load is below 6
    MEASURE_OUT_DIR=docs/measurements/engine-pi-i4a/final/run-$run npm run measure -- tests/measure/engine-$runner.measure.test.ts
  done
done
MEASURE_OUT_DIR=docs/measurements/engine-pi-i4a/final/run-1 npm run measure -- tests/measure/engine-alloc.measure.test.ts
MEASURE_OUT_DIR=docs/measurements/engine-pi-i4a/final/run-1 npm run measure -- tests/measure/engine-build.measure.test.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## Scenes (ms per block, mean of two runs, against I3b's mean)

**No scene is slower by more than 1.6%.** The geometric mean of the 19 scenes of I3b is **0.941**, the sum 2.479 ms to 2.320. The slowest
are *demo/4* 0.0126 (I3b 0.0124, 1.016, a 0.2 µs row) and Glass Rain *1-fog* 0.1299 (0.1294, 1.004); the largest gains Low Light *7-drop*
0.179 (0.200, 0.898), *4-hook* 0.176 (0.194, 0.908) and Starters *1-start* 0.907. The busiest, Low Light *6-build*, 0.220 (0.236, 0.930).
Two things move the whole table: whole blocks (an event on one track no longer splits the others, scenes 0.972 of I3b already at step 5) and
the machine, which was quieter than I3b's session (the node rows, whose code did not change, read 0.964 of I3b's). **The arpeggio scene**
(32nd notes on one track beside eight held pads, new at step 5, no I3b row): 0.638 ms a block (0.633 and 0.643), where step 5 measured
0.656 and the commit before it 0.659.

## Presets (µs per block, mean of two runs, against I3b's mean)

319 rows, the same set as I3b's. **None is more than 10% slower; the slowest reads 0.991**; the geometric mean is **0.950** (held 0.964,
chord 0.948, pattern 0.935, idle 0.965, per voice 0.940), and 2 rows are more than 10% faster (the *low-light/open* and *crash* patterns,
0.898 and 0.893). I3b's 93 rows more than 10% slower than I3a's (X23, accepted) are carried at their I3b level or below.

## Nodes and modulated parameters

81 node rows, geometric mean 0.964 of I3b's, none slower than 1.001 (`note` 0.243 µs, as I3b's; `oscillator` 1.13 (1.18), `filter` 0.46
(0.48), `sampler` 1.55 (1.63), `comb` 1.05 (1.09)); three are more than 10% faster, the jumpers (`follower` 0.72, `controlDelay` and
`schmitt` 0.84). 317 modulated-parameter rows, geometric mean 0.975, none slower than 1.03 (`compare/unwired`, 0.05 µs).

## Build time and the constant (`run-1/cpu-builds.json`, `cpu-build-slices.json`; one run)

`instrumentFromPatch` for the flagship voice, finished inside the call (ms to build; memory as I3b's method):

| Build | Copies | Median ms (I3b) | Arrays | Heap |
|---|---:|---:|---:|---:|
| 8 voices × 1 lane | 10 | 0.86 (0.89) | 0.25 MB | 0.74 MB |
| 32 × 1 | 34 | 2.26 (2.36) | 0.76 MB | 2.26 MB |
| 32 × 4 (the cap) | 136 | 5.26 (6.62) | 2.96 MB | 8.53 MB |
| 16 × 8 (the cap) | 144 | 5.38 (6.79) | 2.51 MB | 8.93 MB |
| 32 × 8 (above the cap) | 272 | 8.62 (11.74) | 5.84 MB | 16.86 MB |

The 32 × 4 build is 11.5 MB (I3b 12.1), the 16 × 8 11.4 MB (9.5): its heap reads 1.8 MB above I3b's in this one run, with no cause found
(the memory is a growth over four builds between forced collections and moves with when the collector ran; the 32 × 4's fell).

**The constant, `BUILD_UNITS_PER_BLOCK` = 48, is unchanged.** At it the flagship at 32 × 4 is 1841 units in 39 slices (1833 in 39 at step 2):
median 0.093 ms, p90 0.109, p99 0.144, longest 1.33 (a collection), largest single step 4 units, the install 0.02 ms, a unit 1.9 µs; at 24
77 slices (p99 0.117), at 96 20 slices (p99 0.965). The 80-node voice at 32 voices: 2861 units in 60 slices, median 0.090 ms, p99 0.280, install
0.022. The shipped content's 75 plans, warmed as `prepareEngine` warms them (`build/slice/real@48`): median 0.099 ms, p99 0.749 over all slices
(4 fell in a collection), **p99 of the slices no collection fell in 0.325 ms**, longest of those 0.364; cold (`real-cold@48`) 0.357 and 0.567.
Step 2's figure was 0.31 to 0.34 against the 0.3 ms the owner holds it to: **0.325 is 8% over 0.3**, within that range, from three runs
now (0.338, 0.306 at step 2, 0.325 here). The heaviest `create`s: *Ping-pong* 36.8 µs (19 units, declared 18), *Delay* 13.1 (7, declared 9),
*Reverb* 10.1 (6, declared 5). Pools at the cap 2.28 and 2.39 MB, allocated in 0.002 to 0.003 ms.

What an edit leaves the collector (`run-1/cpu-build-garbage.json`, the 80-node voice at 32 voices, MB, allocated / live; heap): count 32 to 24
and back 7.97 / 4.10 (posted: 8.21 / 4.29), one node new in every voice 6.96 / 3.48 (7.23 / 3.60); buffers 2.2 / 1.85 and 2.4 / 2.0.
Step 4's follow-up gave 7.93 / 4.09 and 6.95 / 3.48.

## Allocation (`run-1/cpu-alloc.json`, 169 rows; bytes per block)

Scenes: *Drop* 0.57, *steal* 0.85, *arrangement* 1.56, *arp* 1.71, *live-arp* 0.87, *unison-sets* 7.01 (`VoicePool.configure` on
`track/setVoices`); *automation*, *no-notes*, *session-audio*, *count-in*, *routed*, *sets*, *newest*, *telemetry*, *bent*, *bent-still*, *unison*
and *live-arp-held* **0**. No collection in any window. **All 148 node rows and 2 of the 3 graph rows read 0; `graph/stereo-voice` reads
0.134**, the row that flakes at the commit before too. The scenes with notes are not 0 as the plan's check says: the residues are code that
runs once a note (the owner accepted them, BACKLOG X24); the figures are step 6's, row for row.

## The worklet's first callback

See [../worklet/README.md](../worklet/README.md#the-steady-runs-and-the-first-callbacks-limit-i4a-step-7). Fifteen steady runs, no underrun,
worst first callback 1.418 ms; the limit is 1.5 times that, 2.127 ms (the accepted 3.265 caps it).
