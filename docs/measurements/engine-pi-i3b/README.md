# Engine PI, I3b: voices, pitch and tuning

What the engine sounds like and costs after I3b's voice settings, pitch as a note number and tuning, against
[I3a](../engine-pi-i3a/final/README.md). The plan is
[PLAN-engine-pi-i3b-voices-pitch-tuning](../../archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md); the rules
are [ADR-0012](../../decisions/adr/0012-determinism.md) (golden renders) and
[ADR-0015](../../decisions/adr/0015-macros-and-presets.md) (the preset gate). The code is `tests/harness/`,
`tests/measure/`, `tests/golden/` and `scripts/engine-harness/`. Machine for every figure: Apple M3 Pro (12 cores),
Node v24.22.1, darwin arm64, 48 kHz, 128-frame blocks.

| Path | What it holds |
|---|---|
| [changed-renders.md](changed-renders.md) | The 60 of the 61 reference renders that changed since I3a, each with its largest difference, residual, level and peak and the step that moved it, and how the owner's listening check and the retake went |
| `references.json` | The retaken reference manifest (61 renders; its commit reads `79a1490…-dirty`, the retake having been rendered from step 5's uncommitted tree); `render-references.ts --verify` reproduces its 61 hashes |
| `fingerprints/` | One fingerprint per reference render, which `npm run golden` compares against (exact mode with the WAVs, settled and stochastic mode without) |
| [final/](final/README.md) | The harness after I3b against I3a: the scene, node, per-preset and modulated-parameter runners twice, the allocation probe and the build runner once; `final/steps/by-step.json` holds the preset runner at I3a's last step and at each of I3b's steps 2 to 7, to say where the cost came from |

The WAVs the manifest's hashes belong to are in `renders/`, which git ignores; they exist in the checkout that made them.
The summary worth comparing against later is in
[reference/baselines.md](../../reference/baselines.md#engine-pi-i3b).
