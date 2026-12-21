# Engine PI, I4b: the cheaper builds

**Question.** Do the three fixes the owner chose from [build-causes](../build-causes/README.md) (1, 2 and 5) bring the graph build's
time and memory, and *arrangement*'s bytes, within the plan's limits?

**Method.** The build runner (`npm run measure -- tests/measure/engine-build.measure.test.ts`) ran in the order I4a, before, after,
after, before, I4a, one run at a time, at a 1-minute load of 2.2 to 3.7 (`loads.txt`). *I4a* is `e86b154`, *before* is a copy of `00364e6`,
*after* is `00364e6` with the three fixes (commit `b7d652e`). The allocation probe ran once on *after* (`alloc-tree`). It never runs the
startup warming that fix 5 adds, so *arrangement* was also read alone with `scripts/arr.mts`, with and without that warming, twice.
`scripts/table.py` makes the table from the raw files. 2026-12-03, Apple M3 Pro, Node v24.22.1.

**Result.** Run 1, run 2.

| | I4a | before | after | limit | |
|---|---|---|---|---|---|
| 16 × 8 build, ms | 5.63, 5.61 | 12.26, 12.21 | 6.42, 6.56 | 1.25 of I4a's: 7.03 | met, 1.15 |
| flagship slice p99 at 48 units, ms | 0.169, 0.166 | 4.90, 4.84 | 0.191, 0.183 | 1.25 of I4a's: 0.209 | met, 1.12 |
| an edit, count, MB | 7.94, 7.99 | 14.28, 14.14 | 11.99, 11.96 | 12.5 | met |
| an edit, node, MB | 6.96, 6.97 | 13.96, 13.93 | 11.53, 11.50 | 12.5 | met |
| an edit, count, posted, MB | 8.20, 8.19 | 14.84, 14.84 | 12.48, 12.44 | 12.5 | met |
| *arrangement* alone, startup warming run, B a block | 1.56 | 4.80, 4.80 | 2.70, 2.70 | 3.5 | met |
| *arrangement* in the full probe, no warming, B a block | | 4.42, 4.97 ([final](../final/README.md)) | 4.09 (trials 2.9 to 5.0) | 3.5 | **not met** |
| *arrangement* in a copy of the probe with the startup warming first, B a block | | | 2.29 (three runs) | 3.5 | met; the probe runs it now ([probe-startup](../probe-startup/README.md)) |
| 32 × 4 build, ms | 5.69, 6.08 | 8.40, 8.37 | 7.14, 7.20 | | |
| 32 × 8 build, ms | 13.28, 13.84 | 17.83, 17.98 | 11.13, 11.06 | | |
| shipped content slice p99, no collection, ms | 0.324, 0.341 | 0.618, 0.613 | 0.590, 0.589 | | accepted for now at about 0.6 (BACKLOG X31) |

* The *before* tree run with its older warming (creates only) also reads 4.80 alone, so the gain in *arrangement* is the tail warming.
* *Arrangement*. The probe as it stands reads 4.09 (trials 2.9 to 5.0), over the plan's 3.5 limit. With the startup warming run first it reads
  2.29 in three runs (one engineer, two reviewer), and 2.70 alone. The
  app runs it (`prepareEngine`). The owner decided that the probe runs it too; see [probe-startup](../probe-startup/README.md).
* The probe ran on a copy with one line added, the startup warming before its first row (`alloc-warm`, one run; the reviewer ran it twice more).
  *Drop* reads 0.84 in the engineer's run and 5.14 in both of the reviewer's, so *Drop* is not shown to change; its extra is slow warm-up,
  which [build-causes](../build-causes/README.md) shows in a long run over many windows. *Session-audio* reads 1.10 in the engineer's run, but
  the reviewer's two runs read 0 and 0 (trials 0, 0, 0), the engineer's trials were 1.15, 0, 1.10, and the probe as it stands has a trial of
  2.0. Later runs of the probe, with and without the startup code, are counted in [probe-startup](../probe-startup/README.md). The engineer's 0 for *arp* and *switch-bypass* did not repeat in the reviewer's runs (1.71, and 0 and 1.08), but both read 0 again in later runs.
* *Drop* reads 5.14 in the unchanged probe, as before.
* **The held heap of a 16 × 8 build**, six repeats a process and three processes a tree (the reviewer's `heap.mts`, output not kept): base
  10.50 to 10.76 MB, the change 10.52 to 10.60, I4a 8.91 to 9.00. The harness's own row reads 7.72 MB at base (both
  of the engineer's runs, one of the reviewer's two, all four of the coordinator's) and 10.55 with the change (all four). The buffers
  beside it read 2 219 673 bytes at base and 2 959 564 with the change, exactly 3 to 4. The row holds four builds and divides the growth
  by four, so the base row very likely misses one build: one left over from before, freed while the row was read (inferred, not shown).
  So the change does not raise what a build holds. The rise over I4a came with I4b before this step, and nothing in this check names its cause. The 32 × 4 heap reads
  10.07 MB at base and after (I4a 8.55).
* **The startup warming costs more.** `warmMs` in the slice rows reads 5.13 to 5.23 ms against 1.54 to 1.65 at base, about 4 ms more. The
  reviewer's standalone runs of `warmNodeCreates` read 6.2 to 6.5 ms against 2.6 to 2.7 (output not kept).
* **The reviewer's comparison of the change with base**, the engine's own runs, one at a time, base and change interleaved. Scenes: 0.9994
  (geometric mean over 8 runs); the worst row on the first reading, *Drop*, 1.071, then 1.001 in 10 more runs. Presets: 0.9963 over 8 runs.
  Base against base differs by 3 to 4% from run to run, and no row stays over 3% on repeat. Builds again: 16 × 8 6.46 and 6.43 ms (I4a 5.66,
  5.61); the flagship's slice p99 0.183 and 0.178 (I4a 0.156, 0.168); an edit 11.93 and 11.96 MB; a copy of the plan posted 12.48 and 12.48
  against the limit 12.5.
* A first set of runs, before one wasteful line in `listeningOf` was removed, read 12.27 to 12.37 MB an edit, 12.8 posted, and is not kept here.
* `scripts/arr.mts` prints *arrangement* with or without the warming; its output is not kept.
