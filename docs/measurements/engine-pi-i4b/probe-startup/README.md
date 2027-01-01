# Engine PI, I4b: the allocation probe runs the startup code first

**Question.** The app runs `warmNodeCreates` before the audible engine (`src/audio/worklet/prepare-engine.ts`); the allocation probe did not.
What does the probe read when it runs it first, as the app does?

**Method.** `measureAllocations` (`tests/harness/alloc.ts`) calls `warmNodeCreates(SAMPLE_RATE)` after the inlining flags are set and before its
first scene. Nothing else changed: no row moved, removed or relaxed, no tolerance changed, nothing under `src/`. The probe
(`MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/engine-alloc.measure.test.ts`, 194 rows, about 6 minutes) ran seven times, one at a
time, on 2026-12-03 (Apple M3 Pro, Node v24.22.1): *before* is the tree at `2be6190` as it stands (`before`, from the checkout; `before-2` and
`before-3`, from a copy made with `git archive 2be6190`); *after* is the same tree with the one call (`after-1` to `after-4`). Order of the
runs: before, after-1, after-2, before-2, after-3, before-3, after-4.

**Result.** Every row exists in all seven runs. Rows that differ by more than 0.05 B between any two runs, as median (trials in brackets):

| Row | before | before-2 | before-3 | after-1 | after-2 | after-3 | after-4 |
|---|---|---|---|---|---|---|---|
| *arrangement* | 4.09 (4.09, 2.88, 4.97) | 4.09 (same) | 4.09 (same) | 2.29 (3.00, 2.29, 1.98) | 2.29 (same) | 2.29 (same) | 2.29 (same) |
| *session-audio* | 0 (2.02, 0, 0) | 0 (0.48, 0, 0) | 0 (2.02, 0, 0) | 1.10 (1.15, 0, 1.10) | 0 (0, 0, 0) | 1.10 (1.15, 0, 1.10) | 0 (0, 0, 0) |
| *switch* | 0 (0, 0, 0.43) | 0 (0, 1.49, 0) | 0 (0, 1.49, 0) | 0.43 (0, 5.03, 0.43) | 0 (0, 0, 0.43) | 0 (0, 0, 5.46) | 0 (0, 0.43, 0) |
| *switch-bypass* | 0 (0, 1.08, 0) | 0.87 (3.35, 0.87, 0) | 0.87 (3.35, 0.87, 0) | 0 (0, 0.87, 0) | 0 (0.87, 0, 0) | 0 (0, 0.87, 0) | 1.08 (1.08, 1.28, 0) |
| *arp* | 1.71 (1.71, 1.71, 1.34) | 0 (0, 0, 0.34) | 1.71 (1.71, 1.71, 1.34) | 1.71 (1.71, 1.71, 3.64) | 0 (0, 0, 0.34) | 1.71 (1.71, 1.71, 3.64) | 1.71 (1.71, 1.71, 1.34) |

*Arrangement* reads 4.09 in all three runs without the call and 2.29 in all four with it: under the plan's 3.5. *Drop* reads 5.14 in all seven
(of the six other runs counted below, `build-fixes/alloc-warm`, with the call, reads 0.84 and five read 5.14). Every other row has the same median in all seven runs, including the 0.85, 0.84, 7.01, 2.90, 7.95, 1.64 and 1.64 of
*steal*, *live-arp*, *unison-sets*, *dormancy*, *sleep-knob*, *power* and *power-unread*, and the 0.09 of the curved `audioSelector` and
`audioRouter`; every other node row reads 0.

Single windows over 0 hide behind those medians, and they move between runs: *count-in* 1.15 and *telemetry* 3.46 in `after-1` and `after-3`
only; *switch-use* 3.35 in `after-3`; *routing* 4.6, 0.71 and 0.37 in `after-1`, `after-2` and `after-3`, and 0.71 in `before-3`; *newest* 2.3 and *live-arp-held* 0.45 or 5.18, with and without the call; *midiCC/curve* 1.04 in `after-2`.

**Scenes that must read 0, and do not.** *Session-audio* and *switch* (*switch*, *switch-use*, *sleep* and *routing* must read 0; the late scenes
with no notes must too, and *session-audio* is one of them). Counts of runs whose median reads over 0, with the earlier runs of the probe on earlier trees as
well (the trials are the three windows of each run):

| | Without the call | With the call |
|---|---|---|
| *Session-audio* | 0 of 6: `before` 2.02, 0, 0; `before-2` 0.48, 0, 0; `before-3` 2.02, 0, 0; `build-fixes/alloc-tree` 2.02, 0, 0; `final/run-1` 0.48, 0, 0; `final/run-2` 1.25, 0, 0 | 3 of 7: `after-1` and `after-3` 1.15, 0, 1.10, and `build-fixes/alloc-warm` 1.15, 0, 1.10 read 1.10; `after-2`, `after-4` and the reviewer's two warm runs 0, 0, 0 read 0 |
| *Switch* | 0 of 6: trials `before` 0, 0, 0.43; `before-2` and `before-3` 0, 1.49, 0; `alloc-tree`, `final/run-1`, `final/run-2` 0, 0.43, 0 | 1 of 7: `after-1` 0, 5.03, 0.43 reads 0.43; `after-2` 0, 0, 0.43; `after-3` 0, 0, 5.46; `after-4` 0, 0.43, 0; `alloc-warm` 0, 1.92, 0; the reviewer's two 0, 0, 0.43 and 0, 0.43, 0 read 0 |

What the counts show: with the call a median read over 0 in 3 of 7 runs for *session-audio* and 1 of 7 for *switch*; without it, in none of 6 for
either. Without the call every run has a window over 0 for both scenes, which the median hides; with it, 7 of 7 runs do for *switch* and 3 of 7 for *session-audio*. *Session-audio*'s
three with-call readings are the same trials (1.15, 0, 1.10) each time. The numbers are too few to say whether the call causes it: the
difference of 3 of 7 against 0 of 6 is not beyond what 13 runs can give by chance (Fisher's exact test, two-sided, p about 0.19), and nothing here says it
is not caused either. Summed over a run's three windows, *session-audio* is lower with the call (mean 1.13 against 1.51 in the kept runs) and
*switch* is higher (2.95 against 1.14, from two windows of about 5). No collection fell in any window. Code that V8 compiles late would fit
(inferred, not measured). It is left as read.

**Accepted as they are** (the owner, 2026-12-03): *switch-bypass*, *dormancy*, *sleep-knob*, *power* and *power-unread*, whose
figures stay as accepted (*switch-bypass* moves by run: without it 0.87 in five of six runs and 0 in one, with it 0 in five of seven and 1.08 in two). *Drop* (5.14, falling to 0.3 to 1.4 B over
many windows as the code warms, BACKLOG X24) and *arrangement* against the plan's 3.5 are judged in BACKLOG X24.

The reviewer's two warm runs are not kept in the repository (their trials are quoted from the review). Files: `before/`, `before-2/`, `before-3/`, `after-1/` to `after-4/`, each `cpu-alloc.json`.
