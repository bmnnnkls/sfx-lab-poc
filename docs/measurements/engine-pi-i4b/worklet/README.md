# Engine PI, I4b step 11: the worklet trace

**Question.** After I4b, is the first callback of a `steady` run under the 2.127 ms limit (I4a step 7; BACKLOG P7), five runs on one scene?

**Method.** `scripts/review-benchmark/worklet-capacity.ts` against the production bundle (`npm run build`, then `npm run preview` on port
4199, since 4173 may be taken) in Chromium 156.0.8078.4, as I4a's [worklet README](../../engine-pi-i4a/worklet/README.md): `steady` (no
edits), 60 s, Low Light 7 *Drop*, five runs one after the other, on the machine's usual load (the 1-minute load 2.5 to 3.9 at the start of each run). The
script has no `pi-i4b` campaign and was not edited: the reports went to `steady-low-scene-7/run-<n>/` through `CAPACITY_OUTPUT`, with `CAPACITY_RUN`
set, by hand. The traces (`trace.json.gz`) were kept out of the folder. Tree `4e735e5`, 2026-12-03, Apple M3 Pro, 48 kHz. Chromium needs the Bash
sandbox off (it denies the Mach port); the capture ran outside it.

```sh
npm run build
PW_PORT=4199 npm run preview -- --host 127.0.0.1 --port 4199 --strictPort &
PW_PORT=4199 CAPACITY_SECONDS=60 CAPACITY_ACTIVITY=steady CAPACITY_SCENARIO=low CAPACITY_SCENE=7 CAPACITY_RUN=<1..5> \
  CAPACITY_OUTPUT=docs/measurements/engine-pi-i4b/worklet/steady-low-scene-7/run-<n> node --experimental-transform-types \
  --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/review-benchmark/worklet-capacity.ts
```

| Run | Load (1 min) before → after | First callback, ms | Callback p50 / p95 / p99, ms | Longest, ms | Over the quantum | Gaps over two quanta | Underruns |
|---|---|---|---|---|---|---|---|
| 1 | 3.72 → 3.32 | 1.325 | 0.436 / 0.906 / 1.174 | 2.167 | 0 | 4 | 0 |
| 2 | 3.19 → 2.48 | 1.116 | 0.405 / 0.925 / 1.285 | 2.378 | 0 | 1 | 0 |
| 3 | 2.52 → 3.44 | 1.318 | 0.415 / 0.901 / 1.292 | 2.199 | 0 | 0 | 0 |
| 4 | 3.40 → 3.24 | 1.221 | 0.429 / 0.930 / 1.287 | 2.149 | 0 | 1 | 0 |
| 5 | 3.24 → 3.23 | 1.189 | 0.432 / 1.001 / 1.379 | 2.150 | 0 | 3 | 0 |

**The first callback is 1.116 to 1.325 ms, under the 2.127 ms limit in all five** (read by hand from each report's `callback.first`; the script
does not check it). No underrun (`playout.underrunEvents` 0), no callback over the 2.667 ms quantum, `check.pass` true in each. I4a's five runs on
the same scene (`steady-low-scene-7-final`) read 1.002 to 1.067 first, p50 0.388 to 0.444, p99 1.158 to 1.233: the tree's first callback is 0.05 to 0.32 ms
later and its p99 reads 1.17 to 1.38 against 1.16 to 1.23, from different days and bundles (I4a's were taken 2026-11-21).

Runs 2 to 5 report `dirty: true`: the only dirty file is this folder's earlier reports (untracked), as the report itself lists.

## After the build fixes

The same five runs at `7ca8472` (steps 11b and 11c in, 2026-12-03, clean tree, load 2.1 to 3.2), reports in `after-fixes/run-1` to `run-5`.
The traces were not kept.

| Run | First callback, ms | p50 / p95 / p99, ms | Longest, ms | Underruns |
|---|---|---|---|---|
| 1 | 1.232 | 0.438 / 0.874 / 1.270 | 2.127 | 0 |
| 2 | 1.218 | 0.435 / 0.902 / 1.283 | 2.550 | 0 |
| 3 | 1.204 | 0.407 / 0.832 / 1.233 | 2.016 | 0 |
| 4 | 1.207 | 0.436 / 0.900 / 1.317 | 2.134 | 0 |
| 5 | 1.259 | 0.438 / 0.887 / 1.284 | 2.078 | 0 |

The first callback is 1.204 to 1.259 ms, under the 2.127 ms limit in all five. `check.pass` is true in each.
