# Engine PI, I4a: the graph's life cycle

What the engine sounds like and costs after I4a's plans in the commands, builds in slices, installs by identity under a duck,
voices built in the background, whole blocks with events at their frames, and note events as rows, against
[I3b](../engine-pi-i3b/README.md). The plan is
[PLAN-engine-pi-i4a-life-cycle](../../archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md); the rules are
[ADR-0010](../../decisions/adr/0010-graph-swaps.md) (graph swaps), [ADR-0012](../../decisions/adr/0012-determinism.md)
(golden renders) and [ADR-0005](../../decisions/adr/0005-node-contract.md) (blocks and events). The code is `tests/harness/`,
`tests/measure/`, `tests/golden/`, `scripts/engine-harness/` and `scripts/review-benchmark/`. Machine for every figure:
Apple M3 Pro (12 cores), Node v24.22.1, Chromium 156 for the worklet, 48 kHz, 128-frame blocks.

| Path | What it holds |
|---|---|
| [builds/](builds/README.md) | Step 2, builds in slices: the 75 plans of the shipped content built cold, the flagship at 32 voices of 4 lanes and the 80-node voice, the unit of each node type, the pool's allocation and a build's garbage (`run-1` to `run-4`; `scripts/garbage-per-instance.ts` counts the garbage of one instance). Later steps' build rows are in `final/` |
| `fingerprints/` | One fingerprint per reference render, retaken at step 5, which `npm run golden` compares against (exact mode with the WAVs, settled and stochastic mode without) |
| `references.json` | The retaken reference manifest (61 renders; commit `4cc0377`, step 5); `render-references.ts --verify` reproduces its 61 hashes |
| [changed-renders.md](changed-renders.md) | The 15 of the 61 reference renders that changed from I3b's, each with its largest difference, residual, level and peak and the cause, and how the owner's listening check and the retake went |
| [whole-blocks/](whole-blocks/README.md) | Step 5, whole blocks in the harness: the scenes and presets against the commit before and I3b, the new arpeggio scene and denser arpeggios, and the allocation probe |
| [worklet/](worklet/README.md) | The worklet trace in Chromium: structural edits under a playing scene against their control (`swap` and `held`, 60 s each, an edit every 200 ms; no underrun in 31 runs of step 4 and none in the ten taken again on the final code) and the fifteen `steady` runs that set the first callback's limit, 2.127 ms |
| [final/](final/README.md) | The harness after I4a against I3b's final: the scene, node, per-preset and modulated-parameter runners twice, the allocation probe, the build runners (`build`, `build-slices`, `build-garbage`) once, and the loads of each run (`loads.txt`) |

The WAVs the manifest's hashes belong to are in `renders/`, which git ignores; they exist in the checkout that made them.
The summary worth comparing against later is in
[reference/baselines.md](../../reference/baselines.md#engine-pi-i4a).
