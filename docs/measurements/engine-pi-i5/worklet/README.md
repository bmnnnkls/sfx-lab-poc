# Engine PI, I5 step 12: the worklet trace

**Question.** After I5, is the first callback of a `steady` run under the 2.127 ms limit (I4a step 7), five runs on one scene?

**Method.** As [I4b's](../../engine-pi-i4b/worklet/README.md): `scripts/review-benchmark/worklet-capacity.ts` against the production
bundle in Chromium (156.0.8078.4), `steady` (no edits), 60 s, Low Light 7 *Drop*, five runs one after the other. Taken on 2026-12-17 on
`ff20af7` with step 12's changes in the tree (hence `dirty: true`; the engine's one change is the flush of the math node's `smooth`),
on an Apple M3 Pro at 48 kHz. The traces (`trace.json.gz`) were kept out of the folder.

```sh
npm run build
PW_PORT=4199 npm run preview -- --host 127.0.0.1 --port 4199 --strictPort &
PW_PORT=4199 CAPACITY_SECONDS=60 CAPACITY_ACTIVITY=steady CAPACITY_SCENARIO=low CAPACITY_SCENE=7 CAPACITY_RUN=<1..5> \
  CAPACITY_OUTPUT=docs/measurements/engine-pi-i5/worklet/steady-low-scene-7/run-<n> node --experimental-transform-types \
  --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/review-benchmark/worklet-capacity.ts
```

| Run | Load (1 min) before → after | First callback, ms | Callback p50 / p95 / p99, ms | Longest, ms | Over the quantum | Gaps over two quanta | Underruns |
|---|---|---|---|---|---|---|---|
| 1 | 4.25 → 4.92 | 1.443 | 0.440 / 0.983 / 1.368 | 2.207 | 0 | 2 | 0 |
| 2 | 4.92 → 4.74 | 1.390 | 0.434 / 0.950 / 1.293 | 2.183 | 0 | 1 | 0 |
| 3 | 4.74 → 3.70 | 1.239 | 0.459 / 0.971 / 1.373 | 2.126 | 0 | 1 | 0 |
| 4 | 3.70 → 4.33 | 1.261 | 0.461 / 0.989 / 1.339 | 2.345 | 0 | 1 | 0 |
| 5 | 4.33 → 3.19 | 1.568 | 0.460 / 1.012 / 1.401 | 2.385 | 0 | 0 | 0 |

**The first callback is 1.239 to 1.568 ms, under the 2.127 ms limit in all five** (read by hand from each report's `callback.first`; the
script does not check it). No underrun, no callback over the 2.667 ms quantum, `check.pass` true in each. I4b's five runs after its build
fixes read 1.204 to 1.259 ms first, p50 0.407 to 0.438 and p99 1.233 to 1.317: these read up to 0.31 ms later first and up to 0.08 ms more
at the p99, from another day and at a higher load (I4b's 2.1 to 3.2), so the two sets are not a measure of I5's cost.
