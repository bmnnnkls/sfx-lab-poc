# Engine PI, I4b: switching parts off

What the engine sounds like and costs after I4b's switches (a part that is off is not walked), sleep (an effect whose input is silent stops
after its tail), power states, the routing nodes (`audioSelector`, `audioRouter`, `crossfader`, `audioSwitch`) and a Note node that writes only the outputs something reads, against
[I4a](../engine-pi-i4a/README.md). The plan is [PLAN-engine-pi-i4b-switching-off](../../archive/engine-pi/PLAN-engine-pi-i4b-switching-off.md); the rules are
[ADR-0005](../../decisions/adr/0005-node-contract.md) (the node contract), [ADR-0008](../../decisions/adr/0008-switching-parts-off.md) (switching parts off) and [ADR-0012](../../decisions/adr/0012-determinism.md) (golden renders). The code
is `tests/harness/`, `tests/measure/`, `tests/golden/`, `scripts/engine-harness/` and `scripts/review-benchmark/`. Machine for every figure: Apple
M3 Pro (12 cores), Node v24.22.1, Chromium 156 for the worklet, 48 kHz, 128-frame blocks.

| Path | What it holds |
|---|---|
| [cost-pass/](cost-pass/README.md) | Step 10, part B: a voice leaving buffers that hold only zeros out of its sums, A, B, B, A, against part A |
| [x23-rows.md](x23-rows.md), `x23/` | Step 10, the 43 preset rows of BACKLOG X23 sorted by cause, with the profiles, the counts and the scripts that made them |
| `fingerprints/` | One fingerprint per reference render, retaken at `3b943a0` (step 7), which `npm run golden` compares against |
| `references.json` | The retaken reference manifest (61 renders; `3b943a0`); `render-references.ts --verify` reproduces its 61 hashes (it did at `4e735e5`, step 11) |
| [changed-renders.md](changed-renders.md) | Step 7, the 6 of the 61 reference renders that changed from I4a's, each under −104 dBFS |
| [final/](final/README.md) | Step 11, the harness after I4b against I4a, both codes in one session: the four timing runners twice each (interleaved I4a, tree, tree, I4a), the nodes and presets again, the allocation probe, the build runners, the dormancy and note-on runners, and the loads |
| [worklet/](worklet/README.md) | Step 11, the worklet trace: five `steady` runs of Low Light *Drop*, first callback 1.116 to 1.325 ms, and five more after the build fixes, 1.204 to 1.259 ms, no underrun |
| [build-causes/](build-causes/README.md) | Step 11a, why builds, an edit's memory, *Drop* and *arrangement* cost more than at I4a, and five trial fixes with their gains |
| [build-fixes/](build-fixes/README.md) | Step 11b, the three fixes that were built, against I4a and the tree before |
| [probe-startup/](probe-startup/README.md) | Step 11c, the allocation probe with and without the startup code run first |

The WAVs the manifest's hashes belong to are in `renders/`, which git ignores; they exist in the checkout that made them. The summary worth
comparing against later is in [reference/baselines.md](../../reference/baselines.md#engine-pi-i4b).
