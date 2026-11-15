# Measurement campaigns

Raw logs, traces and JSON from the measurement campaigns, one folder each with a README that states the question, the
method, the commit and the result ([how they are kept](../dev/doc-workflow.md#measurements)). Summaries worth comparing
against later are in [reference/baselines.md](../reference/baselines.md).

| Campaign | When | What it holds |
|---|---|---|
| [engine-pi-i2/block-mode](engine-pi-i2/block-mode/README.md) | 2026-11-15 | I2 step 7, block mode: the per-preset harness with it on and off (what it saves per preset: the idle rows and Glass Rain), the scenes against HEAD, the Perlin's and the LFO's full render warm in both modes, the modulated-parameter runner against step 3's table, and the allocation probe with block-mode nodes in the routed scene |
| [engine-pi-i2/audio-rate](engine-pi-i2/audio-rate/README.md) | 2026-11-14 | I2 step 5, the four audio-rate parameters: the modulated-parameter runner's route rows against the source holding still and against the block ramp, the rows above 1.2× with their reasons, the scenes against HEAD (a knob bound to one of the four), and the cutoff zipper's figures |
| [engine-pi-i2/tables](engine-pi-i2/tables/README.md) | 2026-11-14 | I2 step 4, parameter tables and block ramps: the scene runner twice against I1's baseline, no scene more than 10% slower |
| [engine-pi-i2/derives](engine-pi-i2/derives/README.md) | 2026-11-14 | I2 step 3, ADR-0005 rule 3 over every node: the modulated-parameter runner's table (every node type, each numeric parameter under a curve against a constant) before and after, and the rows still above 1.2× with their reasons |
| [engine-pi-i1](engine-pi-i1/README.md) | 2026-11-08 | The engine after I1 (Node API v2, the plan executor), measured as I0 was: CPU per scene, node and preset against I0, the automated-parameter ratios, and allocation per block with its remaining sites |
| [engine-pi-i0](engine-pi-i0/README.md) | 2026-11-07 | The engine PI's safety net: CPU per scene, node and preset, allocation per block and the worklet trace, taken in a quiet window on the native runner, and the manifest and fingerprints of the 61 reference renders |
| [demo-release](demo-release/README.md) | 2026-10-24 | The demo release candidate's verification: unit, smoke and startup logs, the arrangements' screenshots and the accepted performance disposition |
| [f1-fix](f1-fix/README.md) | 2026-10-19 | The F1/F3 implementation: baseline and candidate builds, the capacity campaigns in the worklet, and the 3.265 ms first callback that STATUS accepts |
| [f1-second-opinion](f1-second-opinion/README.md) | 2026-10-18 | A second look at F1 on clean production source: the structural counts, a timing run and a scheduling diagnostic |
| [browser-capacity](browser-capacity/README.md) | 2026-10-18 | Offline engine timings of every scene of both examples, despite the folder's name; they tell the project's own cost from the notes-lane regression |
| [README.md](README.md) | 2026-10-18 | The bounded remediation report ([review remediation](../archive/2026-10-perf-library/PLAN-review-remediation.md)), whose logs, JSON Lines and library-tree files sit loose in this folder: `unit-final.log`, `smoke-final.log`, `audio-final.log`, `baseline-*`, `current-*`, `library-tree-near-limit.json`, `source-manifest.json` |
