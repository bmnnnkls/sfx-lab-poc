# Engine PI, I4a step 4: the worklet trace while voices are built in the background

**Question.** While the 80-node voice at 32 voices is added to a playing scene and then edited every 200 ms (a wire, a node, the
count), built in slices of `BUILD_UNITS_PER_BLOCK` (48) and installed once its sounding voices are built (ADR-0010 rule 2, I4a
decision 11), does the device underrun (the context's own count, `playout.underrunEvents`)? The callbacks over the quantum and the gaps between
two callback starts over two quanta stand beside that, read against the same scene played with the track held and no edit, and so
does the callback's p99.

**Method.** `scripts/review-benchmark/worklet-capacity.ts` against the production bundle in Chromium, as at I0
([its README](../../../../scripts/review-benchmark/README.md)), with three activities:

- `swap`: a Low Light scene plays (`CAPACITY_SCENE`; below); after two seconds the track `capacity_swap` is added (`voice80Patch`,
  80 voice nodes, 32 voices, `tests/harness/patches.ts`) and a chord of four held notes launched on it (its first
  `CAPACITY_SWAP_NOTES`, below); then every 200 ms (`CAPACITY_SWAP_EDIT_MS`) one edit, in turn: a route from an LFO onto a
  cutoff put in or taken out (`track/setPatch`, heard: it ducks), a gain put into one oscillator's path or taken out
  (`track/setPatch`, a new node in every voice, heard), the count from 32 to 24 or back (`track/setVoices`). The commands are
  the host's own (`diffProject` with the context's rate, `scripts/review-benchmark/swap-edits.ts`): plans, posted straight to the
  worklet. With another period the folder is `swap-<ms>ms-…`.
- `held`: the same track added and its chord held, no edit after: the control a swap run's callbacks are read against.
- `steady`: the same scene, no track added, no edit.

**The scene and the chord.** Step 4's runs played *Drop* (scene 7), which alone peaks at 2.5 ms of the 2.667 ms quantum, so its
`held` control ran over the quantum in four runs of five and the callback rule could not be read against the edits. The campaign
after step 4's follow-up plays *Intro* (scene 1: kick, hat, shaker, knocks, drone and dust), the scene whose `held` control had the
most room in a few short runs of 25 s on the follow-up's tree, which were not kept. In those runs the lighter scenes alone stayed
well under the quantum, while with the held chord of the 80-node voice at 32 voices every Low Light scene came within a few tenths
of a millisecond of it: the held track's own render is what comes near the quantum, not the scene. `CAPACITY_SWAP_NOTES` (1 to 4,
4 by default) holds only the chord's first notes in the `swap` and `held` activities, for a control with more room; the report
records it (`swap.notes`) and a folder names it when it is not 4 (`held-2notes-low-scene-1/`).

The report (`report.json`) holds, beside I0's figures:
- `callbackGaps`: the time between consecutive callback starts, each gap over two quanta with the collections and build marks in it.
- `attribution` (`scripts/review-benchmark/trace-attribution.ts`, which also runs alone over a capture folder):
  - each callback over the quantum, with its render, its time on the thread's clock, the build units of its block, its block's slice
    time (the shim times the engine's `builds.step`) and the callback without it, and the structural commands handled before it;
  - each gap over two quanta, with the commands handled in it (the handler's time, `engine.apply`, and the message event's, which
    adds the plan's deserialization), the collections in it, and a cause (`command`, `collection`, `both`, `none`);
  - the callbacks of the blocks with a build and of those without, the slices' own times, and the callbacks with the slices taken out.
- `playout`: the context's own count of underruns (`AudioContext.playoutStats` in Chromium 156: `underrunEvents`, `underrunDuration`),
  the one figure that says whether the device had to fill frames for want of audio.
- `swap` (the edits posted, the commands the worklet saw, the blocks a build placed units in, the installs) and `check`.

The check is the device's underruns: `check.pass` is true when `playout.underrunEvents` is 0 (null where the browser has no
`playoutStats`), with `check.underruns` beside it. The callbacks over the quantum, the gaps over two quanta and the callbacks over
the quantum that the build's slice accounts for (`check.callbacksOverQuantumFromSlices`) are reported beside it, and a `swap` run's
callbacks are read against the `held` control's. The reports recorded before this rule carry the earlier one in `check.pass` (no
callback over the quantum and no gap over two quanta); by the underruns all 31 runs recorded so far pass (16 on scene 7 at step 4,
15 on scene 1 after its follow-up: `playout.underrunEvents` is 0 in every `report.json` here).

The counts are read after the first two seconds, where the activity starts: the first callbacks of every run leave one gap of about
28 ms, the start of playback. `check.wholeRun` counts the whole run.

What the check means: Chromium calls `process` for this device in pairs, two quanta back to back and then about 5.3 ms of nothing; the
steady runs' gaps reach 5.31 ms. A gap over two quanta (5.33 ms at 48 kHz) is a pair that came late, not by itself an underrun: the
context reports an output latency of 28 ms.

**Run.** From the repository root, with nothing else on port 4199 and no other capture running (the script prepends a shim to the
built worklet and restores it):

```sh
npm run build
npx vite preview --host 127.0.0.1 --port 4199 --strictPort &
for run in 1 2 3 4 5; do
  for activity in swap held steady; do
    PW_PORT=4199 CAPACITY_CAMPAIGN=pi-i4a CAPACITY_RUN=$run CAPACITY_ACTIVITY=$activity CAPACITY_SCENARIO=low CAPACITY_SCENE=1 \
      CAPACITY_SECONDS=60 node --experimental-transform-types --disable-warning=ExperimentalWarning \
      --import ./scripts/review-benchmark/loader.mjs scripts/review-benchmark/worklet-capacity.ts > /dev/null
  done
done
```

(`CAPACITY_SWAP_NOTES=<1 to 4>` beside the others holds fewer notes of the chord.) Each run lands in
`docs/measurements/engine-pi-i4a/worklet/<activity>-low-scene-<scene>/run-<run>/report.json`, the trace beside it
(`trace.json.gz`, gitignored); step 4's runs are the `…-scene-7` folders. A further set on a scene that has one already takes
`CAPACITY_SET=<name>`, which ends its folders in `-<name>` (`swap-low-scene-7-<name>/run-1/`) and leaves the others as they are. Chromium does not start inside Claude Code's Bash sandbox ([gotchas](../../../dev/gotchas.md)).
`trace-outliers.ts <run folder>` adds the thread clock to any overrun; `trace-attribution.ts <run folder> [<out file>]` writes the
attribution of a capture taken before the report carried it.

**Results.** Step 4's runs, on scene 7 (*Drop*), the `…-scene-7` folders: sixteen runs of 60 s, one after another with nothing
else running: five `swap`, five `held` and five `steady`, taken in turns (swap, held, steady for each run), then one `swap` at one
edit every 2 s. Apple M3 Pro (12 cores, 36 GB), macOS
(Darwin 27.2.0), Chromium 156.0.8078.4, Node v24.22.1, 48 kHz, on step 4's uncommitted tree on `7db0a9a`, 2026-11-20. Each
folder holds `report.json`, `attribution.json` (`trace-attribution.ts`) and the trace (gitignored). Only the runs that add the
track (`swap`, `held`) carry the `builds.step` and `engine.apply` marks; a `steady` run has neither.

The table's figures are from those files: the load is the 1-minute average at the run's start and end (`initialLoad`,
`finalLoad`); the callback figures are the whole `process` callback (`callback`), its p50 over the run and its p99 and longest
after the first two seconds; the gaps (`callbackGaps.afterFirstTwoSeconds`, split by cause in `attribution.json`) and the major
collections (`attribution.collections`) are after the first two seconds too; the underruns are `playout.underrunEvents`.

| Run | Load | Callbacks over the quantum | Longest callback, ms | Callback p50 / p99, ms | Gaps over two quanta (command / collection / both) | Longest gap, ms | Major collections | Underruns |
|---|---|---|---|---|---|---|---|---|
| swap 1 | 2.39 → 2.58 | 0 | 2.286 | 0.974 / 1.539 | 4 (0 / 1 / 3) | 9.02 | 22 | 0 |
| swap 2 | 1.66 → 1.85 | 0 | 2.429 | 1.006 / 1.541 | 6 (1 / 2 / 3) | 9.15 | 21 | 0 |
| swap 3 | 4.25 → 2.64 | 0 | 2.310 | 1.002 / 1.550 | 8 (1 / 3 / 4) | 8.45 | 21 | 0 |
| swap 4 | 2.37 → 2.18 | 1 | 2.883 | 0.996 / 1.549 | 4 (0 / 1 / 3) | 7.52 | 23 | 0 |
| swap 5 | 2.02 → 2.37 | 2 | 2.695 | 1.002 / 1.567 | 1 (0 / 1 / 0) | 7.68 | 20 | 0 |
| held 1 | 2.58 → 1.37 | 2 | 2.771 | 1.202 / 1.734 | 0 | 5.00 | 0 | 0 |
| held 2 | 1.86 → 1.44 | 6 | 3.520 | 1.195 / 1.784 | 0 | 5.01 | 0 | 0 |
| held 3 | 2.64 → 2.87 | 4 | 3.086 | 1.201 / 1.770 | 0 | 5.06 | 0 | 0 |
| held 4 | 2.18 → 1.64 | 0 | 2.526 | 1.198 / 1.713 | 0 | 4.96 | 0 | 0 |
| held 5 | 2.37 → 1.60 | 1 | 2.688 | 1.206 / 1.705 | 0 | 5.00 | 0 | 0 |
| steady 1 | 1.37 → 1.66 | 0 | 2.516 | 0.476 / 1.311 | 0 | 5.31 | 0 | 0 |
| steady 2 | 1.44 → 4.25 | 0 | 2.213 | 0.466 / 1.364 | 0 | 5.30 | 0 | 0 |
| steady 3 | 2.87 → 2.37 | 0 | 2.091 | 0.462 / 1.260 | 0 | 5.26 | 0 | 0 |
| steady 4 | 1.64 → 2.02 | 0 | 2.493 | 0.459 / 1.244 | 0 | 5.29 | 0 | 0 |
| steady 5 | 2.75 → 1.91 | 0 | 2.055 | 0.457 / 1.283 | 0 | 5.30 | 0 | 0 |
| swap at 2 s | 1.91 → 1.58 | 2 | 3.375 | 1.196 / 1.735 | 1 (1 / 0 / 0) | 5.59 | 4 | 0 |

**The check as written fails** (`check.pass` false) in all five `swap` runs, on the gaps in all five (1 to 8 each) and on the
callbacks in runs 4 and 5; in four of the five `held` runs, on the callbacks alone (13 callbacks over the quantum in all, none in a
block with a build); and in the `swap` run at 2 s, on both. It passes in all five `steady` runs. `playout` counted no underrun in
any of the sixteen runs.

From `attribution.json`:
- **The swap runs' callbacks over the quantum.** Run 4's (2.883 ms) had a render of 1.001 ms and 1.220 ms on the thread's clock, a
  slice of 0.072 ms in its block: the thread was descheduled. Run 5's two: 2.695 ms with a render of 2.687 ms and no build in the
  block, and 2.676 ms with a render of 1.301 ms and 1.499 ms on the thread's clock, no build. The run at 2 s: 3.375 and 2.861 ms,
  renders of 3.350 and 2.838 ms, no build in either block.
- **The slices' own time** in the swap runs at 200 ms: p50 0.090 to 0.094 ms, p99 0.278 to 0.293, longest 0.590 to 0.711. The
  callbacks of the blocks with a build and of those without: p99 1.529 to 1.564 ms against 1.521 to 1.575.
- **The gaps over two quanta** after the start, 23 in the five swap runs at 200 ms: 2 hold a structural command alone, 8 a
  collection alone, 13 both. The commands in them: message events of 0.56 to 0.69 ms, of which the handler (`engine.apply`) 0.21 to
  0.39. The major collections in them: 1.26 to 4.98 ms.
- **Major collections** on the audio thread: 20 to 23 a swap run at 200 ms, 4 in the run at 2 s, none in a held or a steady run.

**Results after step 4's follow-up**, on scene 1 (*Intro*), the `…-scene-1` folders: fifteen runs of 60 s, five each of `swap`,
`held` and `steady` taken in turns, the chord of four notes, on the committed tree `86fadcf` (the reports say `dirty: false`),
2026-11-21, the same machine and browser as above. The attribution is in each `report.json` (`attribution`); the columns are read
as in the table above.

| Run | Load | Callbacks over the quantum | Longest callback, ms | Callback p50 / p99, ms | Gaps over two quanta (command / collection / both) | Longest gap, ms | Major collections | Underruns |
|---|---|---|---|---|---|---|---|---|
| swap 1 | 3.70 → 2.21 | 2 | 2.926 | 0.924 / 1.606 | 8 (2 / 2 / 4) | 6.37 | 28 | 0 |
| swap 2 | 2.28 → 2.19 | 0 | 2.263 | 0.878 / 1.617 | 7 (0 / 5 / 2) | 8.91 | 27 | 0 |
| swap 3 | 1.92 → 2.66 | 1 | 2.835 | 0.915 / 1.541 | 5 (1 / 2 / 2) | 6.37 | 28 | 0 |
| swap 4 | 7.92 → 4.11 | 1 | 3.122 | 0.909 / 1.396 | 7 (1 / 4 / 2) | 8.22 | 27 | 0 |
| swap 5 | 2.21 → 2.11 | 0 | 2.637 | 0.917 / 1.411 | 5 (1 / 3 / 1) | 6.21 | 23 | 0 |
| held 1 | 2.21 → 2.99 | 0 | 2.256 | 1.185 / 1.633 | 0 | 5.00 | 0 | 0 |
| held 2 | 2.19 → 1.52 | 0 | 2.431 | 1.187 / 1.633 | 0 | 5.13 | 0 | 0 |
| held 3 | 2.66 → 4.32 | 26 | 3.352 | 0.854 / 2.217 | 0 | 5.04 | 0 | 0 |
| held 4 | 4.11 → 2.56 | 1 | 2.885 | 1.168 / 1.616 | 0 | 5.06 | 0 | 0 |
| held 5 | 2.11 → 1.77 | 0 | 2.466 | 1.175 / 1.553 | 0 | 5.04 | 0 | 0 |
| steady 1 | 2.99 → 2.28 | 0 | 1.926 | 0.349 / 0.845 | 1 (0 / 1 / 0) | 5.67 | 2 | 0 |
| steady 2 | 1.72 → 1.92 | 0 | 1.905 | 0.347 / 0.844 | 3 (0 / 2 / 0; 1 with neither) | 6.20 | 2 | 0 |
| steady 3 | 4.53 → 7.92 | 0 | 1.499 | 0.387 / 0.945 | 0 | 5.31 | 2 | 0 |
| steady 4 | 2.56 → 2.21 | 0 | 1.563 | 0.342 / 0.931 | 4 (0 / 2 / 0; 2 with neither) | 6.31 | 2 | 0 |
| steady 5 | 1.77 → 2.15 | 0 | 2.087 | 0.337 / 0.972 | 1 (0 / 1 / 0) | 7.37 | 2 | 0 |

**The check as written fails** in all five `swap` runs, on the gaps in all five (5 to 8 each) and on the callbacks in runs 1, 3
and 4; in two `held` runs, on the callbacks (run 3's 26 came while the load rose from 2.7 to 4.3, its median callback lower than
the others'); and in four `steady` runs, on the gaps: on *Intro* the scene alone runs two major collections a minute, and a gap
holds one or nothing. `playout` counted no underrun in any of the fifteen runs.

- **The swap runs' callbacks over the quantum.** Run 1's two had renders of 2.914 and 2.672 ms, 48 units and a slice of 0.25 and
  0.36 ms in their blocks: 2.67 and 2.32 ms without the slice, the second under the quantum without it. Run 3's (2.83 ms) had a
  render of 0.98 ms and run 4's (3.12 ms) one of 1.17 ms: descheduled.
- **The slices' own time:** p50 0.068 to 0.077 ms, p99 0.264 to 0.299, longest 0.582 to 0.897. The callbacks of the blocks with a
  build and of those without: p99 1.388 to 1.579 ms against 1.385 to 1.672.
- **The gaps over two quanta**, 32 in the five swap runs: 5 hold a structural command alone, 16 a collection alone, 11 both. The
  commands' message events: 0.43 to 0.98 ms. The major collections in them: 1.10 to 5.68 ms.
- **Major collections:** 23 to 28 a swap run, 2 a steady run, none in a held run. The follow-up's cut of what an edit allocates
  (12.1 to 7.9 MB of heap in the harness) does not show in this count; the scene differs from step 4's runs, and V8 sizes its
  heap to what it sees.

**Results on the final I4a code**, on scene 1 (*Intro*), the `…-scene-1-final` folders (`CAPACITY_SET=final`): ten runs of 60 s,
five `swap` and five `held`, taken in turns (swap, held for each run), the chord of four notes, on `0cc7452` (the reports say
`dirty: false`; the production bundle was built from it), 2026-11-22, the same machine and browser as above. Steps 5 and 6 changed the
render path after the runs above (`86fadcf`), so the `swap` and `held` runs were taken again; the `steady-*-final` folders of the same
campaign are the step 7 runs below. The load is the 1-minute average at the run's start and end; the callback figures are after the first
two seconds (p50 over the whole run); "Edits posted / installs" is `swap.posted` (the edits the harness sent) against `swap.installs`.

| Run | Load | Underruns | Callbacks over the quantum | Longest callback, ms | Callback p50 / p99, ms | Gaps over two quanta (command / collection / both) | Longest gap, ms | First callback, ms | Edits posted / installs | Major collections |
|---|---|---|---|---|---|---|---|---|---|---|
| swap 1 | 2.22 → 2.21 | 0 | 0 | 2.650 | 0.837 / 1.643 | 9 (0 / 6 / 3) | 7.51 | 1.097 | 250 / 251 | 27 |
| swap 2 | 2.50 → 3.30 | 0 | 1 | 2.924 | 0.899 / 1.386 | 6 (0 / 5 / 1) | 7.72 | 1.105 | 247 / 248 | 25 |
| swap 3 | 4.90 → 3.63 | 0 | 1 | 2.718 | 0.918 / 1.382 | 7 (0 / 4 / 3) | 7.85 | 0.988 | 245 / 246 | 22 |
| swap 4 | 2.44 → 1.93 | 0 | 1 | 3.042 | 0.866 / 1.348 | 9 (2 / 5 / 2) | 7.25 | 1.148 | 245 / 245 | 24 |
| swap 5 | 2.56 → 2.18 | 0 | 0 | 2.177 | 0.894 / 1.359 | 6 (1 / 2 / 3) | 6.77 | 1.103 | 246 / 247 | 24 |
| held 1 | 2.21 → 2.29 | 0 | 0 | 2.451 | 1.150 / 1.448 | 0 | 5.06 | 1.064 | none / 2 | 0 |
| held 2 | 3.30 → 4.90 | 0 | 0 | 2.015 | 1.138 / 1.441 | 0 | 5.07 | 0.965 | none / 2 | 0 |
| held 3 | 3.66 → 2.44 | 0 | 0 | 2.391 | 1.158 / 1.634 | 0 | 5.03 | 0.900 | none / 2 | 0 |
| held 4 | 1.93 → 1.74 | 0 | 0 | 2.326 | 1.165 / 1.535 | 0 | 5.04 | 1.020 | none / 2 | 0 |
| held 5 | 2.18 → 2.65 | 0 | 0 | 2.154 | 1.148 / 1.459 | 0 | 5.10 | 1.018 | none / 2 | 0 |

The device's underruns are 0 in all ten runs (`playout.underrunEvents`), so `check.pass` is true in all ten. Every `swap` run
installed its edits: 245 to 251 installs for 245 to 250 edits posted, as many or up to two more (the difference was not traced). Three of the five `swap` runs have one callback over the 2.667 ms quantum (2.718 to 3.042 ms) against none in the `held`
runs; the gaps over two quanta are 6 to 9 a `swap` run and none in a `held` run, as in step 4's runs on this scene (0 to 2 callbacks
over the quantum, 5 to 8 gaps, 0 underruns). The `swap` p99 (1.35 to 1.64 ms) is at or under the `held` one (1.44 to 1.63), the
p50 lower (0.84 to 0.92 against 1.14 to 1.17, as at step 4), and the first callback 0.90 to 1.15 ms.

## The steady runs and the first callback's limit (I4a, step 7)

**Question.** BACKLOG P7: the worklet's tails were a baseline, not a gate, until I4a, which sets the first callback's limit from at least
five runs a scene (decision 18: one and a half times the worst first callback of five steady runs a scene, and at most the accepted
3.265 ms).

**Method.** `steady`, 60 s, five runs on each of three scenes the earlier campaigns traced (Low Light 1 and 7, Glass Rain 5), taken in turns
(each run on the three scenes in order), nothing else running, on the production bundle built at `214d5d4` with only docs edited (the reports say
`dirty: true`, the tree's docs; no file under `src/` differs from the commit), 2026-11-21, Apple M3 Pro, Chromium 156.0.8078.4, 48 kHz. The
folders end in `-final` (`CAPACITY_SET=final`): `steady-low-scene-1-final/`, `steady-low-scene-7-final/`, `steady-glass-scene-5-final/`.

```sh
npm run build
npx vite preview --host 127.0.0.1 --port 4199 --strictPort &
PW_PORT=4199 CAPACITY_CAMPAIGN=pi-i4a CAPACITY_SET=final CAPACITY_RUN=<1..5> CAPACITY_ACTIVITY=steady CAPACITY_SCENARIO=<low|glass> \
  CAPACITY_SCENE=<n> CAPACITY_SECONDS=60 node --experimental-transform-types --disable-warning=ExperimentalWarning \
  --import ./scripts/review-benchmark/loader.mjs scripts/review-benchmark/worklet-capacity.ts
```

| Run | Load (1 min) | First callback, ms | Callback p50 / p99, ms | Longest, ms | Over the quantum | Gaps over two quanta | Underruns |
|---|---|---|---|---|---|---|---|
| Low Light 1 *Intro* 1 | 2.87 → 3.19 | 1.071 | 0.295 / 0.927 | 1.480 | 0 | 4 | 0 |
| Low Light 1 *Intro* 2 | 2.48 → 2.29 | 1.052 | 0.322 / 0.944 | 2.162 | 0 | 5 | 0 |
| Low Light 1 *Intro* 3 | 1.97 → 1.58 | 1.032 | 0.321 / 0.896 | 1.538 | 0 | 2 | 0 |
| Low Light 1 *Intro* 4 | 2.17 → 1.58 | 1.031 | 0.306 / 0.890 | 1.340 | 0 | 3 | 0 |
| Low Light 1 *Intro* 5 | 1.99 → 2.28 | 0.965 | 0.331 / 0.926 | 1.379 | 0 | 3 | 0 |
| Low Light 7 *Drop* 1 | 3.19 → 2.09 | 1.056 | 0.388 / 1.158 | 1.842 | 0 | 2 | 0 |
| Low Light 7 *Drop* 2 | 2.59 → 2.27 | 1.067 | 0.444 / 1.233 | 1.981 | 0 | 2 | 0 |
| Low Light 7 *Drop* 3 | 1.58 → 2.99 | 1.002 | 0.419 / 1.189 | 1.865 | 0 | 1 | 0 |
| Low Light 7 *Drop* 4 | 1.58 → 1.46 | 1.032 | 0.414 / 1.201 | 1.859 | 0 | 1 | 0 |
| Low Light 7 *Drop* 5 | 2.42 → 1.82 | 1.046 | 0.435 / 1.160 | 1.977 | 0 | 1 | 0 |
| Glass Rain 5 *Storm* 1 | 2.09 → 2.48 | 1.221 | 0.485 / 1.197 | 1.959 | 0 | 1 | 0 |
| Glass Rain 5 *Storm* 2 | 2.27 → 1.97 | 1.338 | 0.486 / 1.131 | 1.868 | 0 | 1 | 0 |
| Glass Rain 5 *Storm* 3 | 2.99 → 2.17 | 1.418 | 0.474 / 1.147 | 1.745 | 0 | 2 | 0 |
| Glass Rain 5 *Storm* 4 | 1.46 → 1.99 | 1.266 | 0.466 / 1.107 | 1.615 | 0 | 2 | 0 |
| Glass Rain 5 *Storm* 5 | 1.82 → 1.28 | 1.177 | 0.478 / 1.128 | 2.214 | 0 | 1 | 0 |

**Results.** No run underran (`playout.underrunEvents` 0 in all 15) and no callback went over the 2.667 ms quantum. The first callbacks are
0.965 to 1.071 ms on *Intro*, 1.002 to 1.067 on *Drop* and 1.177 to 1.418 on *Storm*; the worst is Glass Rain 5's third run, 1.418 ms (load 2.99
to 2.17). The gaps over two quanta (1 to 5 a run) are the device's pair rule with nothing but the scene, as in the step 4 runs.

**The limit: 1.5 × 1.418 = 2.127 ms** (below the accepted 3.265 ms, so the cap does not bind). A steady run whose first callback is
over 2.127 ms is a regression to look at; the script does not check it (`check.pass` ignores the first callback and `firstCallbackBaselineMs` stays 3.265), so it is read by hand; the figure is `callback.first` of the report
(`callback.firstCallbackBaselineMs` there still holds the accepted 3.265). I0's runs read 1.19 and 1.47 ms on *Drop* and 1.14 and 1.16 on *Storm*.
