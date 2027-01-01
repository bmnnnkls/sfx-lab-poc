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

## Under load at `91a9bfb`

Step 13's performance review ran the same five runs on 2026-12-18 at `91a9bfb` (a clean tree, after step 13's fixes and the
`silenced()` hook), the same machine and browser, at a one-minute load of 5.7 to 7.7. That is about half again the load of the runs
above, so these are runs under load, not a baseline. The reports were kept outside the repository.

| Run | Load (1 min) before → after | First callback, ms | Callback p50 / p95 / p99, ms | Longest, ms | Over the quantum | Gaps over two quanta | Underruns |
|---|---|---|---|---|---|---|---|
| 1 | 5.89 → 6.89 | 1.377 | 0.441 / 1.055 / 1.434 | 2.744 | 1 | 2 | 0 |
| 2 | 6.89 → 6.69 | 1.272 | 0.442 / 1.082 / 1.523 | 2.413 | 0 | 4 | 0 |
| 3 | 6.69 → 6.67 | 1.427 | 0.431 / 1.102 / 1.533 | 2.288 | 0 | 3 | 0 |
| 4 | 6.67 → 5.74 | 1.289 | 0.432 / 1.056 / 1.510 | 2.467 | 0 | 2 | 0 |
| 5 | 5.74 → 7.68 | 1.312 | 0.431 / 1.057 / 1.558 | 2.586 | 0 | 1 | 0 |

**The first callback is 1.272 to 1.427 ms, under the 2.127 ms limit in all five**, inside the range of the runs above. No underrun and
`check.pass` true in each. The p99 reads 1.43 to 1.56 ms, about 0.15 ms above the runs above, at the higher load. One callback in run 1,
9.2 s in, took 2.744 ms of wall time, over the 2.667 ms quantum (a block's time: 128 frames at 48 kHz). The report finds no build, no
command and no garbage collection in it; the engine's own time in it is 2.729 ms. No underrun followed.
