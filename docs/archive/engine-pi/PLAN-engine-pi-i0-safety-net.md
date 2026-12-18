---
status: done
date: 2026-11-07
shipped_in: dev/verification.md
note: "Done 2026-11-07 on feat/engine-pi (last commit b484a85; not merged to main, which happens once at the PI's end). Iteration 0 of the engine PI (BACKLOG X1): the CPU harness, the worklet trace, the allocation probe, the golden-render harness and 61 reference renders of today's content. No app or engine change. Numbers in reference/baselines.md and measurements/engine-pi-i0/."
---
# Plan: engine PI, I0, the safety net

The first iteration of the [engine-improvements PI](../../active/REPORT-engine-gaps.md#5-the-engine-improvements-pi), on
`feat/engine-pi`. It builds the measurements every later iteration is judged by, and records today's sound before
anything changes. It follows ADR-0012 (golden renders) and ADR-0013 (the harness); ADR-0002 says why the hashes of old
projects are not the safety net.

## Goal

When I0 is done:

* **A CPU harness** reports, in Node, µs per block for every registered node type, µs per voice per block for a patch
  playing the reference phrase (Factory items, the examples' tracks, the flagship reference voice), and ms per block
  for every scene of both examples; **a worklet trace** reports engine and callback time per quantum and the first
  callback in production Chromium. Its numbers reproduce within 10% on a rerun.
* **An allocation probe** says whether a steady-state render allocates, and where. I0 records today's garbage as the
  baseline; I1's exit criterion is 0.
* **A golden-render harness** compares a render with stored reference audio, exactly (for ports that must be neutral)
  or within a spectral tolerance (for settled sound). In I0 it is armed only by hand (`GOLDEN=1`): the hash test still
  guards I1, and the references change on purpose in I2, I3 and I5 (ADR-0012).
* **Reference renders of today's content** exist, with their hashes, fingerprints and the script that made them: every
  scene of Low Light and Glass Rain, the Starters, the demo project and the Factory items. They are what I6's listening
  pass compares against.

Not I0's work: rounds 12d and 13a reaching `main` (they come with a later PR of `feat/ui-themes-1`); any engine change.

## Inventory

What exists, and what the harness reuses.

**Bouncing.** `src/core/engine/bounce.ts`: `renderProject(project, samples, options)` renders a clip, a scene or the
arrangement through the same `Engine` the worklet runs, at 44.1 or 48 kHz, for `bars` bars plus a tail that ends at
silence or `maxTail`, with `normalize` and `bitDepth` 16 or 32; `Bounce` is the step-wise form; `encodeBounce` writes a
stereo WAV through `encodeWavChannels` (`src/core/sample/wav.ts`). Deterministic by design
([audio-export](../../architecture/audio-export.md)).

**Content.** `exampleProjects` (`src/core/examples/index.ts`): Low Light (8 scenes, 125 BPM, `sceneNames` from *Intro*
to *Outro*) and Glass Rain (6 scenes, 92 BPM, *Fog* to *Clearing*). `createStarters()` (`examples/factory/starters.ts`):
8 tracks, one empty scene, five instruments and three effects over a sine. `createDemoProject()`
(`src/core/project/demo-project.ts`): the project a new user gets, 110 BPM. `createFactoryCatalog()`
(`examples/factory/index.ts`): the 50 items, inserted into a project with `insertLibraryAsset`, as `factory.test.ts`
does to play each instrument alone on a held note.

**The examples' tests.** `examples/test-helpers.ts` (`renderScene`, `peak`, `rmsDb`, `allFinite`, `busiestScene`,
`only`), `low-light.test.ts` and `glass-rain.test.ts` (finite, audible and under 0.9 in the first and busiest scene;
the same samples twice; musical checks; Randomize), `factory/factory.test.ts` (each instrument item for 2 bars and
1 s of tail: audible, under 0.97, before and after a Randomize roll). `engine/old-projects.test.ts` hashes both
examples' busiest scene (1 bar, no tail, 32-bit) and a stereo-file project; it stays until I2 (ADR-0002).

**Measurement scripts.** `scripts/review-benchmark/bench.mjs`: whole-engine ms per second of render on synthetic
projects and Low Light's Drop, 1 s warm-up, five interleaved trials, medians, and a `--counts` mode that wraps engine
methods and counts `Map` and `Float64Array` constructions during one block. `worklet-capacity.ts`: Playwright against
a production preview on port 4173, prepends a trace shim to the built worklet bundle (`console.timeStamp` brackets
around the engine render and the whole callback), restores the bundle in `finally`, and writes `report.json` with
p50, p95, p99, max, the first callback and overruns, plus the raw trace gzipped; scenarios `low`, `low-notes`,
`glass`, activities `interactive`, `steady`, `arrangement`. `loader.mjs` resolves `.ts` imports for plain Node
scripts (`--experimental-transform-types`, Node 24 here; CI runs Node 22). `docs/measurements/browser-capacity/examples.mjs`
renders every scene of both examples with 2 s warm-up and five 1 s trials and inventories the compiled node instances.
`tests/measure/timeline-automation.measure.test.ts` is the vitest pattern for a measurement: runs only with
`MEASURE=1`, prints one JSON object ([verification](../../dev/verification.md)). `engine/automation-perf.test.ts`
counts `Map` constructions in a quantum by stubbing the global. `scripts/profile-status.cjs` measures the UI, not the
engine.

**Baselines and limits.** [baselines](../../reference/baselines.md): the F1 campaign (first callback 3.265 ms against
2.667 ms, [measurements/f1-fix](../../measurements/f1-fix/README.md)) and round 12c's ms per block (0.25 to 0.71,
varying by up to 70% under load). [STATUS](../../STATUS.md#accepted-limits) accepts the first-callback overrun.
`docs/measurements/` holds 150 MB of logs in git (BACKLOG W2).

**Reusable DSP.** `src/core/spectrum/fft.ts` (`createFft`) and `stft.ts` (`createStft`, Hann and other windows) are
pure and serve the fingerprint.

**Environment.** Browser runs need a production build and a preview server (`PW_PORT` picks a port when 4173 is taken)
and Chromium outside the sandbox. `npm test` runs on Node 22 in CI.

## Design

### Where it lives

* `tests/harness/`: the library, TypeScript, imported by vitest files and scripts, with tests beside it that run in
  `npm test`. Modules: `environment.ts` (commit, dirty state, Node and V8 versions, CPU, load average, rate, runner),
  `timing.ts` (warm-up, trials, medians, spread, interleaved trials, the 10% comparison), `cpu.ts` (per scene),
  `cpu-nodes.ts` (per node), `phrase.ts` (the reference phrase), `patches.ts` (the reference patches),
  `cpu-presets.ts` (per preset), `report.ts` (the JSON a runner prints and writes), `alloc.ts` (the probe), `golden.ts`
  (compare, fingerprint, the three modes) and `references.ts` (the render set, WAV read and write, the manifest).
* `tests/measure/engine-cpu.measure.test.ts` (scenes), `engine-nodes`, `engine-presets` and `engine-alloc`: the
  runners, `MEASURE=1` only, one file and one JSON section each, under `vitest.measure.config.ts`: native Node modules
  (`experimental.viteModuleRunner: false`, the review benchmark's `loader.mjs` in `execArgv`), one file at a time, each
  in its own process, Node 22.15 or later (`module.registerHooks`). Vitest's module runner makes the engine about 2×
  slower, so the default config is never a baseline. Each runner prints one JSON object, and with `MEASURE_OUT_DIR` also
  writes `cpu-<section>.json` there. `timeline-automation.measure.test.ts` runs under the same config.
* `tests/golden/content.golden.test.ts`: the golden check over the manifest, `GOLDEN=1` only until I2 arms it, under
  the default config (renders are bit-identical under it and under the native one).
* `scripts/engine-harness/render-references.ts` (writes the reference set; `--verify` checks it) and `compare-runs.ts`
  (two harness JSON files, rows over 10% flagged); both through the existing loader. The worklet trace stays
  `scripts/review-benchmark/worklet-capacity.ts`, extended.
* `docs/measurements/engine-pi-i0/`: `README.md` (question, method, commit, result), `references.json` (the manifest),
  `fingerprints/<id>.json`, `run-1/` and `run-2/` with `cpu-<scenes|nodes|presets|alloc>.json`, and
  `worklet-<scenario>-scene-<n>/report.json` with a second run beside it in `worklet-<scenario>-scene-<n>-run-2/`. Raw WAVs (`renders/`, gitignored) and the worklet traces stay out of git.
* `package.json`: `measure` (`MEASURE=1 vitest run --config vitest.measure.config.ts`) and `golden` (`GOLDEN=1 vitest
  run tests/golden`).

### The CPU harness (ADR-0013 rule 4)

* **Per node.** For every `NodeDefinition` in `src/core/dsp/registry.ts` (71 types): `create(48000, 0)`, every
  parameter at its default, then `setSample` and `setTrack`, as `compileStage` sets a node up; inputs filled by port:
  an `audio` port gets seeded noise at −12 dBFS (a 1 s ring of distinct blocks, seeded per input), a `freq` port a
  constant 220 Hz (the note's frequency as the engine wires it) and a `pitch` port, a bend CV, a 220 Hz sine; `gate`
  ports a 2 Hz gate, `reset` ports a 1 Hz gate a quarter period after the trigger's (so `flipFlop`, `counter` and
  `divider` count), and `divider.in` the gate; `control` sockets and `control: true` modulation inputs 0.5. The
  `ProcessContext` is minimal: 128 frames, a held note at 220 Hz and velocity 0.8, a sample lookup holding one
  synthetic 1 s stereo sample for the sampler, a stereo `input`, no-op `sends`, `taps.read` returning noise, a zero
  `TrackExpression`, tempo 120. Nodes that need the engine (`send`, `trackAudio`, the track ends, `returnIn`,
  `masterIn`, `groupIn`) run the same way with their no-op context and are marked `needsEngine`; the indicators are
  marked `indicator`. Warm up, then five trials, interleaved across the cases (reversed on odd trials, as `bench.mjs`
  does) so load drift lands on every row alike. A trial is at least 2 000 blocks or as many as last 5 ms, fixed per
  case (`blocksPerTrial`). Each row reports the median µs per block and the spread; `stereoCapable` nodes (7) also get
  a stereo row, two copies on their channels as the compiler lifts them, so 71 mono and 7 stereo rows. A row within 3×
  of `node/trackOut` (an empty `process`, the harness floor, about 0.012 µs) is `atFloor`. A node alone is a lower
  bound for what it costs in an engine, which adds about 0.3 µs per node.
* **The reference phrase** (ADR-0015 rule 6, shared with the preset gate): at 120 BPM, velocity 0.8, a held C3
  (MIDI 48; the project names 60 C4) for 2 bars, a C3–G3–C4–E4 chord for 2 bars, then a sixteenth-note pattern for 2
  bars: the C-major scale from C3 to C4 and back, 32 sixteenths of 0.2 beat each. `phrase.ts` keeps the three 2-bar
  parts and the whole 6-bar phrase. The runner measures each part on a 4-bar clip (the held note and the chord held
  throughout, the pattern twice), because a 4 s loop restarted inside the window and put a retrigger and a release
  tail in the later trials. Each part gets 1 s of warm-up and five 1 s trials, interleaved across the cases, and the
  same track plays an **idle** part with no notes. **µs per voice per block** is the chord's cost less the idle cost,
  divided by the median number of voices sounding at the chord trials' ends (`chordVoices`, the maximum beside it).
  That is the cost each voice adds (a track costs its idle part plus voices × this), and the figure ADR-0015 budgets at
  40. The chord's cost divided by four stays beside it as `chordDiv4`, for comparison; it puts the track's fixed cost
  into the voices and is off by up to 2× for the cases that don't sound four voices.
* **Per preset.** The phrase on 67 cases, 309 rows (an instrument case has held, chord, pattern, idle and per voice; an
  effect case the first three): the 26 Factory instruments and 10 Factory effects (note effects and clips left out,
  the counts pinned), inserted into an empty project as `factory.test.ts` does; each instrument track of both examples
  **alone** (only that track, its patch and its own effects, sends cleared, on a pass-through master; `only()` left
  the other tracks, returns and master costing about 70 µs); the Starters' tracks; and the two reference patches in
  `patches.ts`. Effects play over the Starters' *sine-sub*. `glass-rain/arp` is skipped (its notes come from the
  pad's note graph, so the scene rows measure it) and listed under `skipped`. The **flagship reference voice** is 3
  saws (−9, 0 and +9 cents) through a 24 dB filter, 2 envelopes, 2 LFOs and six LFO → *Map range* → *Add* chains built
  with today's nodes, onto cutoff (two), level, pitch (two) and saw 2's detune (24 nodes; today's oscillator has no
  pulse width, so the detune takes its place and I5's band-limited oscillator brings a real pulse with PWM). O7's
  ≤ 40 µs target measures this patch after I2 replaces the chains with routes. The **7-saw unison** stack is seven saws
  into a 24 dB low-pass and a 24 dB high-pass (the report's 12% figure).
* **Per scene.** Every scene of both examples, the demo project (4 scenes, the fourth empty) and the Starters (one
  scene, *Start*, the idle cost of its 8 tracks), as `examples.mjs` does: 2 s warm-up, five 1 s trials, ms per block
  and the number of compiled node instances and sounding voices. 19 rows, in a fixed order, since a row depends a
  little on what ran before it in the process.
* **Reproducibility.** Every JSON records the environment (including the `runner`) and the load average before and
  after. A run is a baseline only when the load average is below half the core count and the runner is the native one.
  `compare-runs.ts` flags any row whose medians differ by more than 10% (|a − b| / min(a, b)); it exits non-zero on a
  flagged row, a duplicate id, no rows, or runs from different runners. The exit criterion is two consecutive runs with
  no flagged row.

### The worklet trace

`worklet-capacity.ts` gains `CAPACITY_SCENE` (which scene to launch, by its 1-based number or its name; unset, the
scenario decides as before, and the arrangement activity refuses it) and `CAPACITY_CAMPAIGN=pi-i0`, which writes
`report.json` to `docs/measurements/engine-pi-i0/worklet-<scenario>-scene-<n>/` with the gzipped trace beside it, where
`trace-outliers.ts` looks for it. Two scenes, two runs of 30 s each with `CAPACITY_ACTIVITY=steady`: Low Light's
*Drop* (`CAPACITY_SCENARIO=low CAPACITY_SCENE=7`) and Glass Rain's *Storm* (`glass`, `5`), production build, Chromium.
The second run of each goes to a `-run-2` folder beside the first (`CAPACITY_OUTPUT` sets it).
`report.json` (engine and callback p50, p95, p99, max, the first callback, overruns) is committed; the trace is
gitignored. The first callback is compared with the accepted 3.265 ms; it is a baseline, not a gate, until I4.

### The allocation probe

* **Pass or fail**: a forced collection (`v8.setFlagsFromString('--expose_gc')`, then `gc` through
  `vm.runInNewContext`, so no `NODE_OPTIONS` is needed), then windows. A node's window is 3 750 blocks; a scene's is a
  whole number of its loop (*Drop*: 2 880 blocks, the other two scenes 1 500). A window reads the growth of new space,
  new-large-object space and large-object space (`v8.getHeapSpaceStatistics()`) plus
  `process.memoryUsage().arrayBuffers`, with the reading's own cost subtracted, and the `gc` entries from a
  `PerformanceObserver` (two event-loop turns, then `takeRecords()`). A window that collects is rendered again in
  chunks, and the chunks that collect are dropped: a scene's chunks run on a fork of the engine advanced to the
  window's first block (forks are asserted exact over every trial window), a node's on the same runner, over the blocks
  that follow. Clean means growth under the floor of 256 bytes per window and 0 collections.
* **Warm-up**: nodes get 50 000 blocks, then windows until two agree (up to 100 000), in a fixed order (`caseOrder`);
  scenes get 15 000 blocks and are settled the same way (*Drop* settled at 20 760 blocks, `steal` at 18 000,
  `automation` at 19 500). Rows carry an absolute tolerance of 1 byte per block, for `compare-runs.ts`.
* **What runs**: three scenes (`low-light/7-drop`, `steal`, a pool that steals voices, and `automation`, a lane on a node
  parameter), then each node type alone, 81 rows in `cpu-alloc.json`. The scene rows are the arbiter: a node reads
  clean alone and can still allocate in an engine (`oscillator`), and a node's figure depends on what ran before it.
* **Where**: with `ALLOC_SITES=1` the scenes and the five worst nodes are sampled once more through the `inspector`
  session (`HeapProfiler.startSampling` with a 256-byte interval), and the top twenty stacks and the top twenty
  functions (`topByFunction`, all of a function's stacks added up) are printed and written to the JSON as `sites`, so
  I1's port can go straight to the source. What is attributed to a function depends on what V8 inlined into it, so
  `ALLOC_SITES=noinline` repeats the whole run, rows included, with inlining off (`--no-turbo-inlining`); `compare-runs.ts`
  refuses runs that differ in inlining and warns on different Node or V8 versions. The report EG18 names what to
  expect: `processStage`'s closures and `WeakSet`, the context objects per `processStage` call, `TrackRuntime.schedule`'s
  arrays and closures, `MixContext` per segment, `VoicePool.allocate`'s sorted copy.
* Constructor counting (`bench.mjs --counts`, `automation-perf.test.ts`) stays as it is for the tests that use it; the
  probe is the arbiter from now on.

### The golden-render harness (ADR-0012 rules 6–8)

* `compareAudio(a, b)`: the maximum absolute frame difference and the RMS difference in dB, per channel, with the
  shorter render padded with zeros; it reports whether the lengths agree within one block.
* `fingerprint(audio, sampleRate)`: per channel, an STFT with a 4096 Hann window and a 2048 hop (`createStft`), the
  energy in the 28 third-octave bands from 40 Hz to 20 kHz (standard centres) per frame, in dB; stored as Int16 in
  tenths of a dB, base64 in a small JSON envelope (`fingerprints/<id>.json`). The bands' edges come from the exact
  centres (1000 · 10^(k/10)), so they tile the spectrum without gaps; the standard centres are labels.
  `compareFingerprints(a, b)`: the band power averaged over groups of 8 frames (0.34 s), each cell floored at
  max(−80 dBFS, the group's loudest band − 50 dB) and clamped there, then the maximum and mean difference.
* Three modes: **exact** (max abs ≤ 1e-6, the shorter render padded with zeros; for I1's port, and the harness
  self-check against the fresh references at 0); **settled** (max band difference ≤ 1 dB; for everything after I2);
  and **stochastic**, for renders whose playing graph holds a node with a seed, a random LFO shape or a random
  arpeggiator pattern (the manifest marks them: 33 of 61): a coarse guard (the whole render's average spectrum per
  band within 6 dB, finite and audible), since a reseed (ADR-0012 rule 1, I3b) changes the slow random modulation and
  the long-term spectrum by up to 6 dB without being a fault; I3b retakes their goldens after listening (rule 8).
  *Settled* and *stochastic* sum the contiguous low bands holding fewer than three FFT bins (40–100 Hz at 48 kHz) into
  one before comparing; the file keeps all 28. When the reference WAV is present, *settled* first aligns the renders on
  their global lag within one block (cross-correlation) and reports it; on fingerprints alone (CI) timing must be
  identical. NaN fails every mode. A failure prints which render, channel, time and band moved most.
* The test iterates the manifest: with the WAVs present (`renders/<commit>/`, or `SFX_RENDERS_DIR`) it checks both;
  without them, the fingerprints only, so CI needs nothing outside git. With `GOLDEN=1` and no manifest the run fails;
  without `GOLDEN` nothing is read.

### The reference set

| Content | Scope | Settings |
|---|---|---|
| Low Light | each of its 8 scenes | 4 bars, 4 s of tail at most, 48 kHz, 32-bit float, not normalized |
| Glass Rain | each of its 6 scenes | the same (4 bars at 92 BPM are 10.4 s) |
| The demo project | each scene with a clip (3 of 4; the fourth is empty and listed under `skipped`) | the same |
| The Starters | each track alone, the reference phrase (8) | the whole phrase (6 bars), otherwise the same; effects over their own sine |
| The Factory | each instrument item (26) alone, the reference phrase; each effect (10) over a sine | the whole phrase (6 bars), otherwise the same |

That is 61 renders. Each has an id (`low-light/scene-7-drop`, `factory/keys-and-synths/pad`), and the manifest records
the options, the frame count, the peak in dBFS, the sha256 of the WAV bytes, the fingerprint file and whether the render
is `stochastic`. The script writes each WAV as it renders it, to `$SFX_RENDERS_DIR/<commit>/` (default `renders/` in
the repository, gitignored). It refuses a dirty tree (`--allow-dirty` is for trying it out). If a render is not finite
or not audible it exits 1 before writing the manifest and the fingerprints, so a committed set stays as it was; after a
good run it writes them into `docs/measurements/engine-pi-i0/` and removes the fingerprints of ids no longer in the
set. Rendering again at the same commit must reproduce every hash
(ADR-0012); `--verify` renders again and compares every sha256 with the manifest.

## Steps

Each step is a commit; the link check runs before each.

1. **Skeleton and timing.** `tests/harness/environment.ts`, `timing.ts`, the per-scene runner and
   `engine-cpu.measure.test.ts` reproducing `examples.mjs`'s numbers; `compare-runs.ts`; the `measure` script.
   *Check:* two runs, no row over 10%.
2. **Per node.** The node loop with its contexts and inputs, every registered type.
   *Check:* a table of about 70 rows; two runs within 10%; the ten most expensive nodes listed in the README.
3. **The phrase, the reference patches, per preset.** `phrase.ts`, `patches.ts`, the per-preset runner over the
   Factory, the examples' tracks and the Starters.
   *Check:* the flagship reference voice's µs per voice per block recorded as O7's starting point; two runs within 10%.
4. **The allocation probe.** `alloc.ts`, `engine-alloc.measure.test.ts`, the `ALLOC_SITES` mode.
   *Check:* the per-node run names every node that allocates and its bytes per block (today most do, on non-zero
   inputs: step 2's review saw collections in 62 of 78 rows); the *Drop* run reports today's bytes per block and
   collections per second; `ALLOC_SITES=1` names the sites, and those EG18 predicts appear; two runs agree. The list is
   I1's worklist.
5. **The golden harness.** `golden.ts`, `references.ts`, `content.golden.test.ts`, the `golden` script.
   *Check:* a render compared with itself passes both modes; a 0.5 dB gain change fails *exact* and a 1.5 dB one fails
   *settled*; a 1e-7 perturbation passes *exact* and fails nothing else.
6. **The reference set.** `render-references.ts`, the manifest, the fingerprints, the README.
   *Check:* a second render at the same commit reproduces every hash; the golden test passes against the set in
   *exact* mode; every render is finite and audible.
7. **The worklet trace.** `CAPACITY_SCENE`, the two runs, their reports under `engine-pi-i0/`.
   *Check:* the first callback and the p99 recorded beside the accepted 3.265 ms.
8. **Docs.** `reference/baselines.md` gains an "Engine PI, I0" section (the per-node top ten, the reference voice, the
   scenes, the worklet figures, with commit, machine and method); `dev/verification.md` gains the harness and the
   golden technique, `npm run measure` and its native config (Node 22.15 or later) and `npm run golden`;
   `reference/baselines.md` notes that `timeline-automation.measure.test.ts` now runs natively (2–4× below its Vitest
   figures); `dev/setup.md` and `dev/gotchas.md` gain `renders/` and the module runner's 2× cost; the Design's
   "as built" differences in the ledger are folded into the Design; `measurements/README.md` links the campaign;
   STATUS's "Now and next" and BACKLOG X1 say I0 is done and I1 is next.

## Behavior changes

None in the app. New: `tests/harness/` (the library, with its tests in `npm test`), `tests/measure/engine-*.measure.test.ts`
(four runners) under `vitest.measure.config.ts`, `tests/golden/`, `scripts/engine-harness/` (`render-references.ts`,
`compare-runs.ts`), two npm scripts (`measure`, `golden`), `CAPACITY_SCENE` and `CAPACITY_CAMPAIGN=pi-i0` in
`worklet-capacity.ts`, `/renders/` and the worklet traces in `.gitignore`, and the campaign folder. The existing
`timeline-automation.measure.test.ts` now runs under the native config, so its figures read 2 to 4× below the Vitest
ones in [baselines](../../reference/baselines.md). No format change, no engine change; `old-projects.test.ts` and every
existing test stay as they are.

## Verification

* The exit criteria of the report's I0 row: harness numbers reproduce within 10% on a rerun (steps 1–3, 7, two runs
  each on a quiet machine); the reference renders are archived (step 6: hashes in git, WAVs in the renders folder).
* `npm test` stays green and no slower: the new tests are gated by `MEASURE=1` and `GOLDEN=1`.
* `npm run measure` and `npm run golden` run on Node 22 (CI's version, 22.15 or later for `npm run measure`) without flags.
* The golden harness's self-checks (step 5) are tests of the harness itself and run in `npm test`.
* Not verified in I0: the worklet figures on any machine but this one, Firefox and Safari (V2), and the listening
  pass itself (that is I6's).

## Decisions to sign off

Signed off on 2026-11-07, every row as recommended.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | Where the reference WAVs live | Outside git, under `$SFX_RENDERS_DIR/<commit>/` (amended: `renders/<commit>/` in the repository, gitignored, by default); hashes, fingerprints and the script committed (ADR-0012 rule 7; the repository already carries 150 MB of logs, W2) | Committed under `docs/measurements/`: about 250 MB at 32-bit float, 120 MB at 16-bit |
| 2 | The size of the reference set | The table above: both examples' scenes, the demo project, the Starters, and every Factory item alone (I6's listening pass can then go item by item) | Only the examples' scenes and the Starters |
| 3 | Render settings | 4 bars, 4 s of tail, 48 kHz, 32-bit float, not normalized; the reference phrase for items without clips (amended: the whole 6-bar phrase) | 2 bars, or 16-bit (halves the size, loses the exact mode) |
| 4 | The allocation probe's technique | New-space and large-object growth plus GC events after warm-up and a forced collection, with the sampling heap profiler as the diagnostic mode | Constructor counting (misses literals, closures and spreads); `--trace-gc` parsing (coarse) |
| 5 | The harness's home and runner | `tests/harness/` with vitest runners under `MEASURE=1` and `GOLDEN=1`, scripts only for the renders and the worklet | Plain Node scripts through the loader (needs Node 24 locally, flags in CI) |
| 6 | The golden tolerance | Exact: 1e-6; settled: 1 dB maximum band difference, third-octave bands from 40 Hz to 20 kHz (amended: 28, not 24), 4096/2048 Hann, bands below −80 dBFS ignored (amended: averaged over 8 frames, a relative floor, the low bands under three bins merged, a 6 dB stochastic guard, lag alignment; see the ledger) | 0.5 dB (tighter; float noise in long reverb tails may trip it) |
| 7 | When the golden test arms by default | `GOLDEN=1` only in I0 and I1 (the hash test guards I1); on by default from I2, references retaken at the end of I2, I3 and I5 after a listening check (ADR-0012 rule 8) | On from I0, retaken every iteration |
| 8 | The worklet trace's scope | Two 30 s steady runs (Low Light *Drop*, Glass Rain *Storm*) in production Chromium; the first callback as a baseline against 3.265 ms | The full capacity campaign (120 s and 310 s runs) |
| 9 | The flagship reference voice for O7 | 3 saws, 24 dB filter, 2 envelopes, 2 LFOs, six modulation chains with today's nodes, in `patches.ts`; O7's ≤ 40 µs is measured on the same patch with routes after I2 (amended: saw 2's detune in place of pulse width) | Define it only in I2, when routes exist |
| 10 | npm scripts | `measure` and `golden` in `package.json` | Document the vitest commands only |
| 11 | 12d and 13a on `main` | Stays open; not I0's work | Rebase `feat/engine-pi` onto `main` after that PR |

## Changes made while implementing

**Baselines in one quiet window** (the owner, 2026-11-07). The machine's load ran at 8 to 40 on 12 cores while step 1
was built, far over the baseline limit of 6. Steps 1–3 land their code with the checks that don't depend on load
(typecheck, `npm test`, the reviews, the harness agreeing with `examples.mjs` interleaved); their "two runs within 10%"
checks, the committed `cpu-*.json` and step 7's worklet runs are taken together later, in one window the owner frees,
and each of these steps' entries says "baseline pending" until then.

* Step 1: the skeleton and the per-scene runner. `tests/harness/environment.ts`, `timing.ts` (with `timing.test.ts`
  in `npm test`), `cpu.ts` (per scene only), `tests/measure/engine-cpu.measure.test.ts`,
  `scripts/engine-harness/compare-runs.ts`, the `measure` script. **Found:** Vitest's module runner costs the engine
  about 2× (Low Light *Intro* 0.52 against 0.23 ms per block), so Decision 5's runner could not reproduce
  `examples.mjs`. **Changed from the design:** `measure` is `MEASURE=1 vitest run --config vitest.measure.config.ts`, a
  config of its own that loads native Node modules (`experimental.viteModuleRunner: false`, the review benchmark's
  `loader.mjs` in `execArgv`), one file at a time; `npm test` keeps `vite.config.ts`. It needs Node 22.15 or later
  (`module.registerHooks`); CI's `node-version: 22` qualifies. Each measure file runs in its own child process, so
  per node and per preset go in files of their own. With it the harness matches `examples.mjs` interleaved (Drop 0.310
  against 0.304, Storm 0.328 against 0.316 ms per block; node instances and voices identical). Every JSON records its
  `runner`; a run under the default config is never a baseline, and `compare-runs.ts` refuses runs from different
  runners. "Differs by more than 10%" is |a − b| / min(a, b); `compare-runs.ts` exits non-zero on a flagged row, a
  duplicate id or no rows. The demo project has 4 scenes, the Starters one (*Start*, the idle cost of 8 tracks). Rows
  depend a little on what ran before them in the process (the demo rows 5–15% lower after the examples), so the order
  is fixed. **Check:** two runs at load 11–15 (not baselines), 19 rows, 0 flagged; baseline pending. **Kept findings,
  left for later:** `timeline-automation.measure.test.ts` now runs natively and reads 2–4× below
  [baselines](../../reference/baselines.md)' Vitest figures (step 8 notes the method change there); `spread` and a unit
  scale in `MeasuredRow` (step 2); a rate where a second isn't whole blocks over-counts by 0.1%; trials aren't
  interleaved between rows; a `MEASURE_OUT` inside the repository lists itself as dirty. Commit 46ac5e0.
* Step 2: the per-node loop. `tests/harness/cpu-nodes.ts` (with `cpu-nodes.test.ts`), `report.ts`,
  `tests/measure/engine-nodes.measure.test.ts`; `timing.ts` gains `spread` and a unit scale in every row and
  `timeInterleaved`. 71 registered types give 71 mono rows and 7 stereo rows (two copies on their channels, as the
  compiler lifts `stereoCapable` nodes), µs per block; every type runs alone, the engine-fed ones (`send`, `trackAudio`,
  the track ends, `returnIn`, `masterIn`, `groupIn`) marked `needsEngine`, the indicators `indicator`. Each node is set
  up as `compileStage` does (`create(48000, 0)`, every parameter at its default, then `setSample`, `setTrack`).
  **Changed from the design:** per node runs in its own measure file (its own process); `MEASURE_OUT` became
  `MEASURE_OUT_DIR`, each file writing `cpu-<section>.json`. Trials are interleaved across the cases (reversed on odd
  trials, as `bench.mjs` does) after all are warm, so load drift lands on every row alike. A trial is 2 000 blocks or
  as many as last 5 ms, fixed per case (`blocksPerTrial`); rows within 3× of `node/trackOut` (an empty `process`, the
  harness floor, about 0.012 µs) are `atFloor`. **Inputs, as interpreted:** `freq` ports get a constant 220 Hz, the
  note's frequency as the engine wires it (the plan's "220 Hz sine" would have played the oscillator at 0 Hz);
  `pitch` ports, a bend CV, get the sine; noise is a 1 s ring of distinct blocks, seeded per input; `reset` gets a
  1 Hz gate a quarter period after the trigger's, so `flipFlop`, `counter` and `divider` count; `divider.in` gets the
  gate; `control: true` modulation inputs get 0.5 like `control` sockets; `taps.read` returns noise, so `trackAudio`
  measures its copy; the context carries a zero `TrackExpression`. **Found:** the per-node figures add up to what the
  engine pays (oscillator, filter, envelope and gain in one voice: 2.2, 1.1, 0.8 µs here against +3.6, +1.2, +1.6 in an
  engine, which adds about 0.3 µs per node); stereo costs 1.95–2.1× mono; the pure math nodes cost 1–3 µs, as much as a
  filter. Most nodes allocate on non-zero inputs (the performance review saw collections in 62 of 78 rows, probably
  doubles boxed by `?? 0`): step 4's "expected: none, or few" will not hold, and the fills stay non-zero so the probe
  sees it. **Check:** two runs at load 11–17, 78 rows, 3 flagged (`send`, `trackAudio`, `control`, all under 0.1 µs);
  baseline pending, and the README's top ten with it (mono rows; stereo listed apart). **Kept findings, left for
  later:** `node/follower` moves ±10% between processes, not within one (cause not found); a single slow trial now
  and then under load (the median absorbs it); `edge` never fires on noise at −12 dBFS; 2 000 consecutive calls to one
  node let the branch predictor learn the call, so small rows are a lower bound against the engine. Commit 0bbf1e0.
* Step 3: the phrase, the reference patches, per preset. `tests/harness/phrase.ts`, `patches.ts`, `cpu-presets.ts`
  (each with its test), `tests/measure/engine-presets.measure.test.ts`. **The phrase:** C3 is MIDI 48 (the project
  names 60 C4); the held C3 and the C3–G3–C4–E4 chord as written; the pattern is the C-major scale from C3 to C4 and
  back, 32 sixteenths of 0.2 beat, velocity 0.8. `phrase.ts` keeps the 2-bar parts for ADR-0015's gate; the runner
  measures each part on a 4-bar clip (held and chord held throughout, the pattern twice), because a 4 s loop restarted
  inside the 1 s warm-up and five 1 s trials and put a retrigger and a release tail in trials 4 and 5 (pads 52% apart
  between runs). **The patches:** the flagship reference voice is 3 saws (−9, 0, +9 cents) into the filter at its
  24 dB slope, 2 envelopes, 2 LFOs and six LFO → *Map range* → *Add* chains onto cutoff (two), level, pitch (two) and,
  **in place of pulse width, which today's oscillator lacks, saw 2's detune** (the same cost shape; the owner to
  confirm); 24 nodes. The 7-saw stack is seven saws into a 24 dB low-pass and a 24 dB high-pass, as the report's 12%
  figure measured. **The cases:** 67, 255 rows: 26 Factory instruments and 10 Factory effects (note effects and clips
  left out, the counts pinned), each example instrument track *alone* (only that track, its patch and its own effects,
  sends cleared, on a pass-through master; `only()` left the other tracks, returns and master costing about 70 µs),
  the Starters tracks, the two patches. Effects play over the Starters' *sine-sub*. `glass-rain/arp` is skipped (its
  notes come from the pad's note graph; the scene rows measure it), listed under `skipped`. Trials are interleaved
  across the cases within each part. **Per voice** is the chord's µs per block ÷ 4 as the plan says, a row of its own
  with `chordVoices` and `perVoiceExact`: 33 of 57 instrument cases don't sound four chord voices (one-shots and
  2-voice pools sound 2 or 3, the Organ stab 8), and ÷ 4 includes the track's fixed cost (about 4 µs). The performance
  review measured the flagship's marginal cost per voice at 29.1 against 30.4 by ÷ 4. The definition for ADR-0015's
  budget is the owner's call. **O7's starting point:** the flagship at 30.2 and 30.6 µs per voice per block (two runs
  at load 6, not baselines; the quiet-window figure replaces it), under the 40 µs target already; the 7-saw stack at
  11.4 and 11.8. **Check:** 255 rows, 4 flagged at load 6; baseline pending. **Kept findings, left for later:**
  `low-light/arp`'s pattern falls silent after about 4 s inside the window (no loop there; its arpeggiator on 0.2-beat
  notes, not investigated); one-shots are silent through held and chord (`audibleInTrials: false`), so those rows
  price decaying voices; the voice count is read at each trial's end inside the timed call (once per 375 blocks); the
  Starters appear twice (the Factory's folder and the project), a free noise gauge. Commit 5990cd7.
* Baselines for steps 1–3, taken in one quiet window (2026-11-07). This closes the "baseline pending" of steps 1, 2
  and 3. `docs/measurements/engine-pi-i0/run-1` and `run-2`, back to back with nothing between them. **Where:** commit
  3c6d304, Apple M3 Pro (12 cores), Node v24.22.1, darwin arm64, runner `vitest-native`. **Load** (1-minute, before →
  after; the six JSON files all say `baseline: true`): run 1 scenes 2.38 → 2.25, nodes 2.25 → 2.23, presets 2.42 → 2.38;
  run 2 scenes 2.02 → 2.08, nodes 2.08 → 1.99, presets 2.23 → 2.02. **Compare:** 0 flagged rows in all three sections
  (19, 78 and 255 rows); the largest difference per section is scenes 8.0% (`scene/starters/1-start`, 0.0325 against
  0.0351 ms), nodes 9.0% (`node/midiCC`, 0.031 against 0.033 µs, an `atFloor` row) and presets 6.9%
  (`preset/starters/basic-synth/pattern`, 20.4 against 21.8 µs). **Scenes** (ms per block, run 1 / run 2): Low Light
  *Drop* 0.297 / 0.313; Glass Rain *Storm* 0.305 / 0.305. **Top ten mono node rows** (µs per block, run 1 / run 2), for
  the README that steps 6 and 8 write: `pitch` 11.19 / 11.16, `stereoReverb` 9.32 / 9.07, `compressor` 5.89 / 5.85,
  `reverb` 4.37 / 4.45, `gainToDb` 3.22 / 3.24, `perlin` 3.02 / 2.96, `dbToGain` 2.88 / 2.86, `pingPong` 2.74 / 2.73,
  `hzToMidi` 2.70 / 2.66, `sampler` 2.63 / 2.74. **Stereo rows, apart:** `compressor` 11.73 / 11.72, `delay` 3.30 /
  3.38, `comb` 2.62 / 2.69, `eq` 2.21 / 2.19, `filter` 2.14 / 2.13, `gain` 0.75 / 0.74, `trackIn` 0.22 / 0.22. **O7's
  starting point** (µs per voice per block, chord ÷ 4): the flagship reference voice 27.6 / 27.8 (the 40 µs target
  holds with room), the 7-saw stack 10.7 / 10.7. (The presets rows here are replaced by the retake below.) Commit 823f685.

**The owner's calls after step 3** (2026-11-07). (1) The flagship's sixth chain keeps saw 2's detune in place of pulse
width: the cost shape is the same, I2 measures the same patch, and I5's band-limited oscillator brings a real pulse
with PWM; no engine change in I0. (2) **µs per voice is the cost each voice adds**: (chord − the track's idle cost) ÷
the voices sounding during the chord, with chord ÷ 4 kept beside it (Design, "The reference phrase", rewritten). Chord
÷ 4 put the track's fixed cost into the voices and was off up to 2× for the 33 instrument cases that don't sound four
voices. The presets baseline is retaken with it. (3) Step 4's check no longer expects "none, or few" allocating nodes:
it lists every one with its bytes per block, as I1's worklist.
* Step 3 follow-up (the owner's call 2): an `idle` part per instrument case (the same track, no notes) and per voice
  as (chord − idle) ÷ the median voices sounding at the chord trials' ends (`chordVoices`, the maximum beside it),
  chord ÷ 4 kept as `chordDiv4`; the measure file asserts the rows' assembly and silent, finite idle parts. 309 rows
  (54 instrument cases, 13 effect cases). **The presets baseline, retaken** at aae7f2f in one quiet
  window: load 4.49 → 3.88 and 3.88 → 3.54, both `baseline: true`, 0 of 309 rows flagged (largest 7.4%, the 7-saw
  stack's per voice); it replaces `run-1/` and `run-2/cpu-presets.json`. **O7's starting point:** the flagship
  reference voice 27.2 / 28.2 µs per voice per block (chord ÷ 4: 28.2), the 7-saw stack 10.0 / 10.7 (10.9). Two-voice
  pools roughly double against chord ÷ 4 (the Factory bass 14.8 against 8.5), the Organ stab halves (30.3 against
  62.0); idle tracks cost 4–14 µs per block. Commits aae7f2f (the code) and de992f2 (the retaken runs).

**The owner's calls on step 5** (2026-11-07, decisions 3 and 6 amended). A uniform 0.5 dB gain change moves every band
by 0.5 dB, so it can't fail a 1 dB *settled* limit: the check is now a 0.5 dB change failing *exact* and a 1.5 dB one
failing *settled*; the 1 dB limit stays. True third-octaves from 40 Hz to 20 kHz are 28 bands, not 24: the fingerprint
uses the 28 standard centres. The Factory and Starters render the whole 6-bar phrase (4 bars missed the sixteenth
pattern); the scenes stay at 4 bars. Fingerprints were 360 KB per minute of stereo as plain JSON, not 20 KB: they are
stored as base64 Int16. With `GOLDEN=1` a missing manifest fails rather than skips.

**The owner's calls on step 5's review** (2026-11-07, decision 6 amended, ADR-0012 rule 6 extended). The DSP review
measured *settled* as first specified failing inaudible changes: +1e-4 cent on every oscillator failed by 22–25 dB on
the flagship and the Factory bass (single cells compared alone; the narrow low bands holding 0–4 bins of aliasing
products; a cell crossing −80 dBFS counting its whole distance to −120), timing shifts of 8–128 samples failed
percussive renders by 1–42 dB, and a reseed failed noise content by 26–35 dB. Adopted: power averaged over 8 frames, a
floor of max(−80, the group's loudest − 50 dB) with clamping (measured: +1e-4 cent 0.73 dB, +1.5 dB gain 1.50, cutoff ×
1.06 8.3, attack × 2 11.8–17.7, release × 0.8 5.2–20.3); a *stochastic* mode on the long-term spectrum for renders with
seeded random sources; lag alignment within one block when the WAVs are there. The correctness review found the band
edges, taken from the rounded labels, left 30 bins in no band (14.03–14.25 kHz the widest): a tone there passed against
silence. Edges now come from the exact centres.

**The owner's calls on step 5's measurements** (2026-11-07). Measured on the redesign: a reseed moved the whole-render
band averages of wind, noise-sweep and pluck by 1.4–6.2 dB (8 of 9 cases over 1 dB), and a limit wide enough for them
would miss a 1.5 dB gain change, so *stochastic* is a coarse guard at 6 dB and the reseed is met by retaking goldens
after listening (rule 8). Single-bin low bands moved 1–2 dB under +1e-4 cent (basic-synth 1.04, expressive-lead 1.4):
the bands under two bins are summed before comparing.
Calibrated on the build: the bands under two bins are 40–80 Hz at 48 kHz (40–63 at 44.1); +1e-4 cent (a ratio of
5.8e-8, float32's resolution) passes on the flagship, the bass, basic-synth and expressive-lead (0.30–0.79 dB), +1e-3
cent does not (1.3–1.9) and isn't the criterion; the merge lets basic-synth's release × 0.8 through (0.74 dB). The
stochastic guard at 6 dB passes 8 of 9 reseeds (wind +1 at 6.17; reseeds are met by retaking goldens) and fails
silence, +6.5 dB, +12 dB and a muted kick in *Drop* (9.8 dB), not a muted bass or hat (2.4, 3.0).
Recalibrated after review: merging every band up to the highest one under two bins pulled the capped top band (and
so all 28) into one below 44.1 kHz; the merge is now the contiguous run from the bottom. Under two bins that run is
40–50 Hz at 48 kHz and expressive-lead failed +1e-4 cent (1.38 dB); under three it is 40–100 Hz and all four pass
(0.30–0.62 dB), with every must-fail case still failing. The limit is three. `demo/scene-4` is empty (no clip on any
track) and is skipped, as the Starters' empty scene is: the set is 61 renders.
* Step 4: the allocation probe. `tests/harness/alloc.ts` (with `alloc.test.ts`), `tests/measure/engine-alloc.measure.test.ts`,
  `ALLOC_SITES=1` (sites by stack and by function) and `ALLOC_SITES=noinline` (the whole run without inlining).
  **Method, as built:** new-space, new-large-object and large-object growth plus `process.memoryUsage().arrayBuffers`
  per window, `gc` entries from a `PerformanceObserver` (two event-loop turns, then `takeRecords()`), the reading's own
  cost subtracted; a window that collects is rendered again on a fork of the engine advanced to the same block, in
  chunks, dropping the chunks that collect (forks are asserted exact over every trial window). Nodes: 50 000 blocks of
  warm-up, then windows until two agree (up to 100 000), windows of 3 750 blocks, a floor of 256 bytes per window, the
  order fixed (`caseOrder`). Scenes: settled the same way, trials of whole loops (Drop 2 880 blocks). Rows carry an
  absolute tolerance of 1 byte per block; `compare-runs.ts` refuses runs with different inlining and warns on different
  Node or V8 versions, which every harness JSON now records. The file is `cpu-alloc.json`, not the design's
  `alloc-*.json` (the report helper's naming). **The check:** two runs at da02c12 (run-1 and run-2 in the campaign
  folder, with sites), 81 rows, 0 flagged; scenes within 0.02%. **Today's garbage, I1's worklist:** 13 of 78 node cases
  are clean (midiCC, oscillator, envelope, output, trackIn and its stereo row, trackOut, returnIn, masterIn, groupIn,
  flipFlop, counter, divider) under the harness's inputs; 65 allocate, from 16 bytes per block (one number per block)
  to 12 288 (sampler, stereoReverb), most in multiples of 2 048 (one boxed number per sample). *Drop* allocates
  774 700 bytes per block (about 290 MB/s), the voice-steal scene 317 000, the automation scene 429 900. **Causes,
  measured by the performance review:** the optional chain `input?.[i]` in a sample loop boxes one number per sample
  (`gain`: 2 048 bytes per block with it, 0 with the null check hoisted; `?? 0` is innocent); the math nodes box through
  their per-sample `fn(a, b, c)` call (`add` 6 144 against 0 with a typed loop). **EG18's sites:** `processStage` is
  the largest (265 000 bytes per block, 33% of *Drop*'s sampled 798 000, by function, closures inlined into it); `TrackRuntime.schedule`'s
  `clearAutomation`, `clipEvents` and the note-effects graph, and `mixSegment`'s `MixContext` appear; `VoicePool.allocate`'s
  sorted copy is real but negligible (about 2.6 KB per steal); the automation scene's top sites are `designBiquad`
  (110 500) and `tick` (`automation.ts`), with `processAutomatedRun` among them. **Kept findings, left for later:** the clean list is
  conditional on the harness's inputs (`oscillator` is clean alone and allocates about 25 000 bytes per block in
  *Drop*); rows depend on the run order and the JIT's inlining (without inlining *Drop* reads about 60% more); on Node
  22 `returnIn`, `masterIn` and `groupIn` catch a stray collection; a run takes about 160 s (Drop's settling replays its
  forks from block 0); one automation window now and then reads about 5.6% high, which the median absorbs. Commits da02c12 (the code)
  and c01ab37 (the runs and this entry).
* Step 5: the golden harness, built in a worktree beside step 4 and brought over. `tests/harness/golden.ts` (with
  `golden.test.ts`, 33 tests), `references.ts` (with `references.test.ts`, 19), `tests/golden/content.golden.test.ts`,
  `npm run golden` (`GOLDEN=1 vitest run tests/golden`, the default config: renders are bit-identical under it and
  under the native one). **As built, after two blockers and the owner's calls above:** 28 third-octave bands with edges
  from the exact centres (the labels' edges had left 30 bins in no band); *settled* on power averaged over 8 frames,
  floored at max(−80, the group's loudest − 50 dB) and clamped, the contiguous low bands under three bins merged (40–100
  Hz at 48 kHz), aligned on the lag within ±128 samples by cross-correlation when the reference WAV is there; *exact*
  pads with zeros and keeps the one-block length rule; *stochastic* (renders whose playing graph holds a node with a
  seed, a random LFO shape or a random arpeggiator pattern: 33 of 61) is a 6 dB whole-render guard; NaN fails every
  mode. The set is 61 renders: 17 scenes (Low Light 8, Glass Rain 6, the demo project 3, its empty fourth skipped), 8
  Starters tracks and 36 Factory items (26 instruments, 10 effects; note effects and clips left out), the phrase
  renders at 6 bars. Fingerprints are base64 Int16 in tenths of a dB, about 210 KB per minute of stereo. With `GOLDEN=1`
  and no manifest the run fails; without `GOLDEN` nothing is read. **Check:** a render against itself passes both
  modes; +0.5 dB fails *exact*, +1.5 dB fails *settled* (1.50 dB); a seeded broadband 1e-7 perturbation passes *exact*
  (1.04e-7) and fails nothing. **Measured on the build:** +1e-4 cent passes on the flagship, bass, basic-synth and
  expressive-lead (0.30–0.62 dB); a 1-sample shift 0.04–0.08 dB; cutoff × 1.06 fails at 2.0–7.9 dB, attack × 2 at
  9.6–14.1, a −20 dBFS 14.1 kHz tone at 50 dB. The harness tests take about 1.4 s on Node 24 and 1.7 s on Node 22.
  **Kept findings, left for later:** basic-synth's release × 0.8 passes *settled* (0.69 dB) and expressive-lead's
  changes nothing; the wind +1 reseed is at 6.17 dB against the 6 dB guard (reseeds retake goldens); the guard misses a
  muted bass or hat in a scene (2.4, 3.0 dB); stochastic detection reads stored parameters only, not a wired switch to
  random. Commit dfdaec5 (cherry-picked from `imp/i0-step5`).

**The owner's call on step 6** (2026-11-07). The reference WAVs live in `renders/<commit>/` inside the repository,
gitignored, not in `~/sfx-lab-renders/`; `SFX_RENDERS_DIR` still points elsewhere. Each checkout and worktree has its
own folder.
* Step 6: the reference set. `scripts/engine-harness/render-references.ts` renders the 61 references (Low Light 8
  scenes, Glass Rain 6, the demo project 3, 8 Starters tracks, 36 Factory items; `demo/scene-4` skipped as empty) to
  `renders/<commit>/` (gitignored), writes `fingerprints/` and `references.json` (with `stochastic` per entry, 33 of
  61), refuses a dirty tree (only its own outputs and the README exempt) and a non-finite or silent render before
  writing anything, removes stale fingerprints, and `--verify` re-hashes against the manifest. The campaign README
  covers the CPU baselines, the allocation runs and the set. **Check:** rendered at 9521e6f on a clean tree, every
  render finite and audible; a second render (`--verify`) matched 61 of 61 hashes and the 61 WAVs; `npm run golden`
  passed 62 of 62 (exact against the WAVs for all 61); the review's own trial had already reproduced every hash and
  failed a tampered WAV in *exact*. 297.2 MB of WAVs, 2.7 MB of fingerprints, a 29.7 KB manifest; the render takes
  about 30 s quiet (47.9 s here, the machine in use), `npm run golden` about 80 s. **Kept findings:** `scripts/` is
  outside `tsconfig`'s include, so `npm run typecheck` never checks the scripts (they were typechecked by hand);
  zsh doesn't split a `$LOADER` variable, so the commands spell the flags out. Commits 9521e6f (the script and the
  README) and 65306de (the manifest and the fingerprints).
* Step 7: the worklet trace. `worklet-capacity.ts` gains `CAPACITY_SCENE` (a number or a name; refused with the
  `arrangement` activity, which starts at scene 1), `CAPACITY_CAMPAIGN=pi-i0` (the report in
  `docs/measurements/engine-pi-i0/worklet-<scenario>-scene-<n>/`, the trace beside it, gitignored) and `PW_PORT`; the
  report records the scene, the machine, the dirty state and `firstCallbackBaselineMs`. Measuring is unchanged. Built
  in a worktree, cherry-picked as 42b2704. **Check:** two 30 s steady runs per scene in Chromium 156 at 42b2704 (the
  tree held only step 8's uncommitted docs), back to back at load 2.4–4.7: the first callback 1.19 and 1.47 ms on
  *Drop*, 1.14 and 1.16 on *Storm*, against the accepted 3.265; callback p99 1.23 / 1.00 and 1.17 / 1.25 ms; none over
  the quantum. **Against the Verification's 10%:** the p50s repeat within 4%, but *Drop*'s p99 and first callback move
  by 23% between runs (a single event, and the 99th percentile of 30 s); *Storm*'s are within 7%. Recorded, not
  retried; the owner judges whether worklet tails need more runs than two. **Kept findings:** `CAPACITY_SCENE` with
  `arrangement` is refused rather than starting the cycle there. Commits 42b2704 (the code) and faadc01 (the runs).
* Step 8: the docs. `reference/baselines.md` gains "Engine PI, I0" (scenes, the per-node top ten with the stereo rows
  apart, per voice, allocation, the worklet runs) and notes that `timeline-automation.measure.test.ts` now runs
  natively; `dev/verification.md` describes `npm run measure` and its native config, the allocation probe and the
  golden renders by purpose; `dev/setup.md` the commands; `dev/gotchas.md` the module runner's 2× cost, zsh and flag
  variables, `scripts/` outside the typecheck, rows depending on the run, a checkout without `renders/`, and Chromium
  and the sandbox (merged with the port entry); `dev/common-changes.md` and `architecture/example-projects.md` that
  adding a scene, example or Factory item changes the pinned counts and the reference set; the Design is folded to what
  was built; STATUS and BACKLOG X1 say I0 is built and awaits landing, I1 next. `measurements/README.md` is a single
  report, not an index, so it gets no link; a campaign index is the owner's call. Both reviews found one blocker, the
  allocation warm-up given as 2 s, fixed. Commit a62635c.
* **Verification, the plan as a whole** (2026-11-07, at the step 8 tree). The Node harness reproduces within 10% on a
  rerun in a quiet window: scenes, nodes and presets 0 flagged of 19, 78 and 309 rows, allocation 0 of 81. The worklet
  p50 repeats within 4%; *Drop*'s p99 and first callback moved 23% between two runs (step 7), recorded for the owner.
  The reference renders are archived: hashes, fingerprints and manifest in git, the WAVs in `renders/9521e6f…/`, and
  `--verify` and `npm run golden` pass (61 of 61). On Node 22.23.2 (CI's line): `npm run measure` runs all five files,
  `npm run golden` passes 62 of 62 against the WAVs rendered on Node 24 (the renders are bit-identical across the two
  V8 versions), `npm test` passes 3640 tests in 21.4 s. On Node 24 `npm test` takes 19–22 s against 26–28 s for 3548
  tests at the start (the machine's load moved more than that), so no slower; the golden self-checks and the harness
  tests run in it (about 3 s of test time, in parallel). `npm run typecheck` is clean; the scripts are typechecked by
  hand, since `scripts/` is outside `tsconfig`. Not verified, as the plan says: the worklet on other machines, Firefox
  and Safari, the listening pass.
