# Engine PI, I2 step 4: parameter tables and ramps

**Question.** Does evaluating every wired parameter from a table and ramping it across the block (I2 plan, step 4) make
any scene more than 10% slower than I1's baseline? The step is gated on it (the plan's step 4, decision 192).

**Method.** The scene runner, `npm run measure -- tests/measure/engine-cpu.measure.test.ts`
([verification](../../../dev/verification.md#the-cpu-harness)): ms per 128-frame block for every scene of both examples,
the demo project and the Starters, five trials each, taken as two runs back to back, and compared with I1's two baseline
runs ([engine-pi-i1](../../engine-pi-i1/README.md), `run-1` and `run-2`) through `scripts/engine-harness/compare-runs.ts`.

**Runs.** 2026-11-14, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, the native runner, 48 kHz. Both runs are baselines
(1-minute load below 6 before and after). The files record `commit: 051dc47` with the step's uncommitted tree; the step's
commit holds exactly that tree.

| File | Load before → after |
|---|---|
| `scenes-1.json` | 3.36 → 3.33 |
| `scenes-2.json` | 3.33 → 3.46 |

**Result.** The two runs agree: no row is flagged, and the largest difference is 5.2% (`low-light/1-intro`). Against I1,
no scene is more than 10% slower in any pairing. Most scenes are 3 to 6% slower. The largest is `low-light/8-outro` at 8.9%
(I1 run 1 against run 2 here), then `low-light/2-groove` at 8.2% and `glass-rain/1-fog` at 7.7%. *Fog*'s six insert
graphs pan through a Perlin-fed socket, which now ramps every block.
