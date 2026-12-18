# Engine PI, I4b step 11a: why builds and two scenes cost more

**Question.** Why do graph builds, an edit's memory and two scenes' bytes a block cost more than at I4a
([final](../final/README.md))? What could be done about it?

**Method.** A senior engineer tried changes in scratch copies of `6facf8d` and undid them all; no change under `src/` was kept.
Each fix below was measured on the build runner, two runs, interleaved, load 3.2 at the start and 3.4 at the end (an earlier
batch that began at load 6.46 was thrown away). 2026-12-03, Apple M3 Pro, Node v24.22.1. The trial
scripts were not kept; the patches are in `patches/`, and each applies alone to `6facf8d`.

## Causes

| Cost | Cause | How sure |
|---|---|---|
| The 16 × 8 build (12 ms), and the 4.9 ms p99 of the flagship's slices | `instrument-build.ts` 600: `shared.entryOf` is a function made inside the `InstrumentBuild` constructor. With it, a dropped build survives V8's young collections (10.9 MB kept, 0.3 without), and these take 4 to 7 ms (I4a's about 1) | Measured. Since step 7. Why V8 keeps the build is not known |
| An edit's memory | Data made per copy: `listeningOf` (about 3 MB), `makeSwitch`, the reader lists in `switch.ts` | Measured (allocation sites, trials). With no switches and no listening an edit allocates 7.2 MB (I4a 6.9) |
| A slice's p99 on the shipped content | Switch and listening code, and code V8 has not compiled yet | Measured by leaving parts out: 0.605 as it is; 0.545 with no listening; 0.548 with no module uses; 0.444 with no switches and no listening; I4a 0.340 |
| *Drop*'s bytes | Slow warm-up: 20 windows in a row fall from 12.7 to 0.3 to 1.4 B (I4a 3.9 to 0 to 1.5) | Measured |
| *Arrangement*'s bytes | When a clip stops, the filter's tail is worked out again while a lane moves its cutoff (`filterTailSeconds`, `designRing`, `peakInto`, called from `stopTail`). It runs so rarely that each number becomes a small object. It does not die out: 5.2 to 5.7 B over windows 21 to 80 (I4a 1.4 to 1.8) | Measured |

## Possible fixes

Numbers are run 1, run 2.

| | content slice p99, ms | flagship slice p99, ms | 32 × 4, ms | 16 × 8, ms | edit, count / node, MB | lines +/− |
|---|---|---|---|---|---|---|
| I4a | 0.344, 0.344 | 0.14, 0.17 | 5.5, 5.6 | 5.6, 5.7 | 7.9 / 7.0 | |
| unchanged | 0.666, 0.613 | 4.9, 4.9 | 8.4, 8.3 | 12.2, 12.1 | 14.3 / 14.0 | |
| 1: `entryOf` made outside the constructor | 0.622, 0.645 | 0.19, 0.21 | 7.5, 7.3 | 6.8, 6.7 | 14.3 / 14.0 | 3/1 |
| 2: listening sources once per plan node | 0.607, 0.600 | 0.23, 5.08 | 8.1, 8.6 | 11.9, 11.7 | 12.0 / 11.5 | 76/20 |
| 3: switch: early exit, shared ports, exact lists | 0.607, 0.632 | 4.9, 5.0 | 8.3, 8.4 | 11.9, 12.2 | 13.7 / 13.4 | 34/11 |
| 4: fewer passes per copy | 0.614, 0.604 | 4.8, 5.2 | 8.2, 8.2 | 12.3, 12.2 | 14.3 / 14.0 | 38/9 |
| 1 to 5 | 0.588, 0.592 | 0.18, 0.18 | 7.2, 7.2 | 6.4, 6.4 | 11.4 / 10.9 | 161/42 |

Fix 5 (10/1 lines) runs each tail function 500 times at startup, about 3 ms: *arrangement* 5.93 to 3.25 B a block in two runs,
I4a 1.67. *Drop* does not change with any fix. Fixes 1 to 5 together: type check clean, 4503 unit tests in 168 files
(`src/core/instrument`, `dsp`, `engine`, `src/audio`), golden 184 passed. Fixes 1 to 4 one at a time: type check only.

The coordinator measured fix 1 again in copies of its own, in the order unchanged, fix, fix, unchanged, load 2.8 to 3.5: the
16 × 8 build 12.28 and 11.96 ms unchanged, 6.89 and 6.83 with it; 32 × 4 8.49 and 8.18, 7.44 and 7.39; content slice p99
0.613 and 0.619, 0.639 and 0.607; the edit's memory 14.3 and 14.3, 14.3 and 14.2 MB.

## The 0.3 ms bound on a slice

No fix reaches it. I4a itself reads 0.34. The best measured is 0.47: warming up with the first scene project's own plans (about 70 ms)
on top of fixes 1 to 4, a best case, since those plans are then measured too. Once the code is warm, after several repeats of the
whole content, the unchanged tree reads 0.28 to 0.33 and I4a 0.16 to 0.24.

## Not explained, not run

Why V8 keeps a build through `entryOf`; 1.6 B of *arrangement*; step 8's 32 × 4 jump; the last part of the 32 × 4 time (7.2
against 5.5); whether step 2's inferred maps and sets matter. Not run: the full allocation probe, the CPU harness, the worklet,
the browser tests. Each scene was read alone, not in the probe's order; timings can move with the folder a tree lies in.
