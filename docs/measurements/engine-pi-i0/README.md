# Engine PI, I0: the safety net

What the engine costs and allocates today, and what it sounds like today, so that every later iteration of the engine PI
is judged against numbers and renders instead of memory. The plan is
[PLAN-engine-pi-i0-safety-net](../../archive/engine-pi/PLAN-engine-pi-i0-safety-net.md); the rules are
[ADR-0012](../../decisions/adr/0012-determinism.md) (golden renders) and
[ADR-0013](../../decisions/adr/0013-runtime-language.md) (the harness). The code is `tests/harness/`, `tests/measure/`,
`tests/golden/` and `scripts/engine-harness/`. Nothing here changes the app or the engine.

Machine for every figure: Apple M3 Pro (12 cores), Node v24.22.1, darwin arm64, 48 kHz, 128-frame blocks, runner
`vitest-native` (`vitest.measure.config.ts`; the default config makes the engine about 2x slower and is never a
baseline). Unless a section says otherwise a figure is the median of five trials. Run 1 and run 2 of the scenes and nodes
were taken back to back in one quiet window on 2026-11-07; the presets (aae7f2f) and the allocation (da02c12) were taken
later, at the commits in the table, each as a pair. `compare-runs.ts` flags no row between the two runs of any section.

| File | Commit | Load (1 min, before to after) | Baseline |
|---|---|---|---|
| `run-1/cpu-scenes.json`, `cpu-nodes.json` | 3c6d304 | 2.38 to 2.25, 2.25 to 2.23 | yes |
| `run-2/cpu-scenes.json`, `cpu-nodes.json` | 3c6d304 | 2.02 to 2.08, 2.08 to 1.99 | yes |
| `run-1/cpu-presets.json` | aae7f2f | 4.49 to 3.88 | yes |
| `run-2/cpu-presets.json` | aae7f2f | 3.88 to 3.54 | yes |
| `run-1/cpu-alloc.json` | da02c12 | 7.56 to 3.72 | no (load; allocation does not depend on it) |
| `run-2/cpu-alloc.json` | da02c12 | 2.77 to 2.60 | yes |

A run is a baseline only when the 1-minute load average is below half the cores (6 here) before and after, on the native
runner. A run taken above that is not a baseline, whatever it reads.

## CPU baselines (steps 1 to 3)

**Question.** What does a block cost: per scene, per node type, per preset and per voice?

**Method.** Per scene: 2 s warm-up, five 1 s trials, ms per block. Per node: each registered type alone on the harness's
inputs, a trial of at least 2 000 blocks, or as many as last 5 ms (`blocksPerTrial` runs from 2 000 to 416 000), µs per block; `stereoCapable` nodes also as two copies. Per preset: the reference phrase
(held C3, chord, sixteenths) on every Factory item, the examples' tracks alone, the Starters and the two reference patches;
**µs per voice** is (the chord's cost less the same track idle) divided by the voices sounding at the chord, the cost each
voice adds. Details in the plan's "The CPU harness".

### Scenes (ms per block, run 1 / run 2)

| Scene | Run 1 | Run 2 | Node instances | Sounding voices |
|---|---|---|---|---|
| Low Light 1 Intro | 0.225 | 0.229 | 1063 | 7 |
| Low Light 2 Groove | 0.225 | 0.222 | 1063 | 7 |
| Low Light 3 Stab | 0.247 | 0.248 | 1063 | 7 |
| Low Light 4 Hook | 0.278 | 0.278 | 1063 | 10 |
| Low Light 5 Break | 0.229 | 0.226 | 1063 | 8 |
| Low Light 6 Build | 0.337 | 0.331 | 1063 | 14 |
| **Low Light 7 Drop** | **0.297** | **0.313** | 1063 | 10 |
| Low Light 8 Outro | 0.222 | 0.221 | 1063 | 8 |
| Glass Rain 1 Fog | 0.194 | 0.200 | 721 | 7 |
| Glass Rain 2 Rain | 0.246 | 0.250 | 721 | 9 |
| Glass Rain 3 Glass | 0.246 | 0.246 | 721 | 10 |
| Glass Rain 4 Garden | 0.296 | 0.298 | 721 | 12 |
| **Glass Rain 5 Storm** | **0.305** | **0.305** | 721 | 13 |
| Glass Rain 6 Clearing | 0.248 | 0.241 | 721 | 9 |
| Demo 1 | 0.034 | 0.033 | 134 | 4 |
| Demo 2 | 0.030 | 0.030 | 134 | 4 |
| Demo 3 | 0.018 | 0.018 | 134 | 0 |
| Demo 4 (empty) | 0.014 | 0.014 | 134 | 0 |
| Starters 1 Start (idle) | 0.033 | 0.035 | 757 | 0 |

A block is 2.667 ms of audio, so the busiest scene (Low Light 6 Build) uses about 13% of one core. Largest difference between the runs: 8.0%
(`scene/starters/1-start`).

### The ten most expensive mono nodes (µs per block, run 1 / run 2)

71 mono rows, 7 stereo rows. Each node alone, on non-zero inputs, so the math nodes cost 1 to 3 µs, as much as a filter.

| Node | Run 1 | Run 2 |
|---|---|---|
| `pitch` | 11.19 | 11.16 |
| `stereoReverb` | 9.32 | 9.07 |
| `compressor` | 5.89 | 5.85 |
| `reverb` | 4.37 | 4.45 |
| `gainToDb` | 3.22 | 3.24 |
| `perlin` | 3.02 | 2.96 |
| `dbToGain` | 2.88 | 2.86 |
| `pingPong` | 2.74 | 2.73 |
| `hzToMidi` | 2.70 | 2.66 |
| `sampler` | 2.63 | 2.74 |

The stereo rows, apart (two copies on their channels, as the compiler lifts `stereoCapable` nodes; about 2x mono):

| Node | Run 1 | Run 2 |
|---|---|---|
| `compressor` | 11.73 | 11.72 |
| `delay` | 3.30 | 3.38 |
| `comb` | 2.62 | 2.69 |
| `eq` | 2.21 | 2.19 |
| `filter` | 2.14 | 2.13 |
| `gain` | 0.75 | 0.74 |
| `trackIn` | 0.22 | 0.22 |

Largest difference between the runs: 9.0% (`node/midiCC`, 0.031 against 0.033 µs, a row at the harness floor). A node alone
is a lower bound for what it costs in an engine, which adds about 0.3 µs per node.

### Per preset, and O7's starting point (µs per block, run 1 / run 2)

309 rows (54 instrument cases with held, chord, pattern, idle and per voice; 13 effect cases).

| Reference patch | Idle | Held | Chord | Pattern | **Per voice** | Chord / 4 |
|---|---|---|---|---|---|---|
| Flagship reference voice (24 nodes) | 3.95 / 3.95 | 32.7 / 32.3 | 112.6 / 116.8 | 101.0 / 99.6 | **27.2 / 28.2** | 28.2 / 29.2 |
| 7-saw unison | 3.95 / 3.96 | 14.5 / 14.1 | 43.8 / 46.7 | 37.6 / 38.8 | **10.0 / 10.7** | 10.9 / 11.7 |

The flagship's 27.2 and 28.2 µs per voice per block are **O7's starting point**: ADR-0015 budgets 40, and I2 measures the
same patch after it replaces the modulation chains with routes. Its sixth chain modulates saw 2's detune where a pulse width
would be, because today's oscillator has none (the owner's call; I5 brings a real one).

Across the Factory and the examples, the most expensive per voice: Factory bells 43.3, Glass Rain bells 43.1, Factory drops
35.0, Glass Rain drops 34.9, Low Light stab 30.4, Factory Organ stab 30.3 (eight voices at the chord); the cheapest, Starters basic-synth at 4.5 to
4.6. An idle track costs 3.9 to 14.1 µs per block. Largest difference between the runs: 7.4% (the 7-saw stack's per voice).
`preset/glass-rain/arp` is not a row (its notes come from another track; the scene rows measure it). One-shot instruments
are silent through held and chord, so their rows price decaying voices (`audibleInTrials: false`).

## Allocation (step 4)

**Question.** Does a steady-state render allocate, how much, and where? I1's exit criterion is 0; this is today's garbage.

**Method.** After a warm-up and a forced collection, the growth of new space, new-large-object space and large-object space
(plus array buffers) over windows of 3 750 blocks, and the `gc` entries from a `PerformanceObserver`; clean means no growth
and no collection. A window that collects is rendered again on a fork of the engine and the chunks that collect are dropped.
`ALLOC_SITES=1` then samples allocations with V8's heap profiler (256-byte interval). Scenes first, then each node type alone.
Each row is the median of three windows (not five trials). Both runs carry the sites and have 81 rows and no flagged row,
scenes within 0.02%.

### The scenes (bytes per block, run 1 / run 2)

| Scene | Run 1 | Run 2 | Collections | Per second |
|---|---|---|---|---|
| Low Light 7 Drop | 774 723 | 774 610 | 34 | 4.4 |
| Voice-steal pool | 316 973 | 316 973 | 7 | 1.8 |
| Lane on a node parameter (automation) | 429 912 | 429 907 | 10 | 2.5 |

*Drop* allocates about 290 MB a second. A collection count depends on how far V8's young generation has grown (one earlier
run read 17 a second for *Drop*); the bytes are the figure to compare.

### Nodes

13 of 78 cases are clean under the harness's inputs: `midiCC`, `oscillator`, `envelope`, `output`, `trackIn` (mono and
stereo), `trackOut`, `returnIn`, `masterIn`, `groupIn`, `flipFlop`, `counter`, `divider`. The other 65 allocate, from under
1 byte per block (`lfo`, 0.09 to 0.10, not clean) and 16 (`note`, `send`, `led`, `display`, `bar`, `constant`) to 12 288. The largest:
`sampler` and `stereoReverb` 12 288, `random` 9 305, `compressor` (stereo) 8 640, `mix` 8 192, `filter` (stereo) 6 593, and
`add`, `subtract`, `multiply`, `divide`, `min`, `max` and `schmitt` 6 144 each. Most are a multiple of 2 048 bytes, one boxed
number per sample. A node that reads clean alone can still allocate in an engine
(`oscillator` allocates about 25 000 bytes per block in *Drop*), so the scene rows are the arbiter.

### Top sites in *Drop* (sampled, by function, run 1: 798 008 bytes per block; run 2 within 1%)

| Function | Bytes per block | Share |
|---|---|---|
| `processStage`, `instrument/compile.ts:213` (closures inlined into it) | 265 233 | 33% |
| `process`, `dsp/nodes/math/math-node.ts:82` | 117 668 | 15% |
| `process`, `dsp/nodes/gain.node.ts:14` | 97 212 | 12% |
| anonymous, `dsp/nodes/math/arithmetic.ts:19` | 52 464 | 7% |
| `process`, `dsp/nodes/filter.node.ts:48` | 50 239 | 6% |
| `process`, `dsp/nodes/oscillator.node.ts:39` | 23 598 | 3% |
| `clipEvents`, `session/clip-launcher.ts:114` | 20 177 | 3% |
| `process`, `dsp/nodes/mono-sum.node.ts:8` | 18 788 | 2% |
| `clearAutomation`, `engine/track-runtime.ts:185` | 15 845 | 2% |
| `process`, `dsp/nodes/stereo-reverb.node.ts:37` | 14 908 | 2% |

Which function a byte is attributed to depends on what V8 inlined into it (`ALLOC_SITES=noinline` reads *Drop* about 60%
higher). The stacks are in `cpu-alloc.json` under `sites`. Two causes, measured by the performance review of step 4:

1. The optional chain `input?.[i]` in a per-sample loop boxes one number per sample: `gain` allocates 2 048 bytes per block
   with it and 0 with the null check hoisted (`?? 0` is innocent).
2. The math nodes box through their per-sample call `fn(a, b, c)`: `add` 6 144 bytes against 0 with a typed loop.

The others EG18 predicted appear too: `TrackRuntime.schedule`'s `clearAutomation`, `clipEvents` and note-effects graph, and
`mixSegment`'s `MixContext`; `VoicePool.allocate`'s sorted copy is real and negligible (about 2.6 KB per steal).

## The reference set (step 6)

**Question.** What does today's content sound like, exactly, so that I1's port can be shown neutral and I6's listening pass
has something to compare against?

**What is in it.** 61 renders, each playing one scene then up to 4 s of tail, at 48 kHz, 32-bit float, not normalized.

| Group | Renders | Plays |
|---|---|---|
| `low-light/` | 8 | each scene, 4 bars |
| `glass-rain/` | 6 | each scene, 4 bars (10.4 s at 92 BPM) |
| `demo/` | 3 | each scene with a clip, 4 bars (`demo/scene-4` is empty and left out, listed under `skipped`) |
| `starters/` | 8 | each track alone on the reference phrase, 6 bars (effects over their own sine) |
| `factory/` | 36 | each instrument (26) and effect (10) alone on the reference phrase, 6 bars (note effects and clips left out) |

An id is also the path of the render's WAV and fingerprint (`low-light/scene-7-drop`, `factory/keys-and-synths/pad`). 33
renders are marked `stochastic`: a patch in the scene holds a seeded random source (a node with a `seed`, a random LFO shape
or a random arpeggiator pattern).

**Where things are.**

* `references.json`: the manifest. The commit, and per render the options, frame count, peak in dBFS, sha256 of the WAV
  bytes, fingerprint path and `stochastic`; plus `skipped`.
* `fingerprints/<id>.json`: the spectral summary (28 third-octave bands, 4096-point Hann window, 2048 hop, base64 Int16 in
  tenths of a dB).
* `renders/<commit>/<id>.wav` at the repository root: the audio, 32-bit float. Gitignored, so
  one folder per checkout (a worktree has its own, and renders its own set). `SFX_RENDERS_DIR` points elsewhere
  (`$SFX_RENDERS_DIR/<commit>/<id>.wav`).

**Render and verify.** The render needs a clean tree (this script's own outputs, `references.json`, `fingerprints/` and this
README, do not count). `--verify` does not; it reports whether HEAD is the manifest's commit.

```sh
# writes the WAVs, fingerprints and manifest
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts
# renders again, compares every sha256, writes nothing
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
```

The render refuses a dirty tree so the commit in the manifest is true; `--allow-dirty` is for trying it out (WAVs go to
`renders/<commit>-dirty/`, the manifest says `"dirty": true`). A render that is not finite or not audible makes the script
exit 1 before it writes the manifest or the fingerprints. A render removes the fingerprint files of ids that are no longer in
the set; WAVs of older commits stay. `--verify` exits 1 on any hash that differs; at the manifest's commit a second render reproduces every hash, and at
a later one a mismatch means the engine's output changed.

**Check the engine against it.** `npm run golden` (`GOLDEN=1 vitest run tests/golden`) renders every entry
again and compares it with the reference: settled mode for the non-stochastic renders and the 6 dB stochastic guard for the
33 stochastic ones (both against the fingerprints, which are in git), and exact mode for every render whose WAV is in
`renders/<commit>/`. It prints a warning when the set was rendered from a dirty tree. Without `GOLDEN` the test reads nothing, and with it a missing
manifest fails. Armed by hand (`npm run golden`), part of the gate for engine paths; since I2 the test reads [I2's set](../engine-pi-i2/changed-renders.md), and this one stays for the listening pass against where the engine work started.

**The three modes and their limits** ([ADR-0012](../../decisions/adr/0012-determinism.md) rules 6 to 8):

| Mode | Passes when | For | Limits |
|---|---|---|---|
| exact | no frame differs by more than 1e-6 (the shorter render padded with zeros; lengths within a block) | I1's port, which must be neutral; needs the WAV | none for neutrality; a reseed or any change of sound fails it |
| settled | no band differs by more than 1 dB, power averaged over 8 frames, floored at max(-80 dBFS, the group's loudest band less 50 dB), the bands under three bins (40 to 100 Hz) merged, aligned on the global lag within 128 samples when the WAV is there | everything after I2 | passes a +1e-4 cent detune (0.3 to 0.6 dB) and a 1-sample shift, fails a 1.5 dB gain change, a cutoff x 1.06 and an attack x 2; a small release change can pass (0.7 dB) |
| stochastic | the whole render's average spectrum per band within 6 dB, finite and audible, length within a block | the 33 renders with seeded random sources | coarse: fails silence and a muted kick, misses a muted bass or hat in a scene (2.4 to 3.0 dB); a reseed moves these up to 6.2 dB, so reseeds retake the goldens after listening (rule 8) |

A render that hasn't been listened to is only a record of what the engine did; I2, I3 and I5 retake the set on purpose.

| | |
|---|---|
| Commit of the manifest | 9521e6f (clean tree), Apple M3 Pro, Node v24.22.1 |
| Renders, skipped | 61 rendered, all finite and audible; 1 skipped (`demo/scene-4`, an empty scene) |
| WAV bytes, fingerprint bytes, manifest bytes | 297.2 MB (in `renders/9521e6f…/`), 2.7 MB, 29.7 KB |
| Time to render, and to verify | 47.9 s, 34.0 s (the machine in use) |
| `--verify` | 61 of 61 hashes match, and the 61 WAVs; 0 mismatches |
| `npm run golden` | 62 of 62 tests pass (the set's list and 61 renders, exact against the WAVs), 80 s |

## The worklet trace

Step 7: `scripts/review-benchmark/worklet-capacity.ts` against the production build in Chromium 156, 30 s with
`CAPACITY_ACTIVITY=steady`, at 42b2704 (the tree held uncommitted docs only), the Apple M3 Pro, two runs per scene
back to back at load 2.4–4.7. Reports: `worklet-low-scene-7/` and `-run-2/`, `worklet-glass-scene-5/` and `-run-2/`
(`report.json`; the gzipped trace beside it is gitignored).

| ms | *Drop* run 1 | run 2 | *Storm* run 1 | run 2 |
|---|---|---|---|---|
| engine p50 / p99 / max | 0.460 / 1.195 / 1.743 | 0.467 / 0.979 / 1.946 | 0.530 / 1.134 / 1.691 | 0.548 / 1.217 / 1.583 |
| callback p50 / p99 / max | 0.468 / 1.230 / 1.748 | 0.477 / 1.000 / 1.968 | 0.538 / 1.168 / 1.751 | 0.557 / 1.250 / 1.661 |
| first callback (accepted: 3.265) | 1.192 | 1.466 | 1.143 | 1.158 |
| callbacks over the quantum | 0 | 0 | 0 | 0 |

The first callback is well under the accepted 3.265 ms in all four runs; it is a baseline, not a gate, until I4. The
p50 repeats within 4%; the p99 and the first callback, a single event, move by up to 23% between runs (*Drop*), so
they are compared over several runs, not one.

Run it: `npm run build`; in a second terminal `npm run preview -- --host 127.0.0.1 --port 4173 --strictPort`; then
`CAPACITY_CAMPAIGN=pi-i0 PW_PORT=4173 CAPACITY_SECONDS=30 CAPACITY_ACTIVITY=steady CAPACITY_SCENARIO=low
CAPACITY_SCENE=7 node --experimental-transform-types --disable-warning=ExperimentalWarning --import
./scripts/review-benchmark/loader.mjs scripts/review-benchmark/worklet-capacity.ts` (and `glass`, scene 5); a
second run of each takes `CAPACITY_OUTPUT=docs/measurements/engine-pi-i0/worklet-<scenario>-scene-<n>-run-2`.
Chromium needs Claude Code's sandbox off.

## Rerunning

Each measure file is its own process, one at a time. Use Node 22.15 or later; keep the machine quiet (nothing else
running, 1-minute load below half the cores, and check `uptime` before and after) or the run is not a baseline.

```sh
# scenes
npm run measure -- tests/measure/engine-cpu.measure.test.ts
# nodes
npm run measure -- tests/measure/engine-nodes.measure.test.ts
# presets
npm run measure -- tests/measure/engine-presets.measure.test.ts
# allocation, with sites; about 160 s
ALLOC_SITES=1 npm run measure -- tests/measure/engine-alloc.measure.test.ts
# each prints one JSON object; MEASURE_OUT_DIR=<folder> also writes it to <folder>/cpu-<section>.json
# compare two runs: rows over 10% are flagged
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts docs/measurements/engine-pi-i0/run-1/cpu-scenes.json docs/measurements/engine-pi-i0/run-2/cpu-scenes.json
```

Take two runs back to back; a baseline needs no flagged row between them.
