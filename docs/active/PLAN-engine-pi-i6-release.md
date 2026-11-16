---
status: active
date: 2026-11-07
note: "Iteration 6 of the engine PI (BACKLOG X1): hardening and release. A draft outline; the full plan is written when I5 lands."
---
# Plan: engine PI, I6, hardening and release (draft outline)

Finishes format v16 ([ADR-0002](../decisions/adr/0002-breaking-engine-changes.md)), rebuilds the content, runs the
listening pass against I0's references, makes the golden renders permanent
([ADR-0012](../decisions/adr/0012-determinism.md)), runs the preset gate's structural checks
([ADR-0015](../decisions/adr/0015-macros-and-presets.md)), ships the modulation UI's first slice, rewrites the docs,
and merges `feat/engine-pi` into `main` once.

## Goal

* **v16 finished**: the `v16-*.sfxlab.json` fixture of the final shape; the library catalog and bundle versions
  bumped (their graphs changed shape: I2 renamed four outputs and left both at 2; I3a kept the signatures' `stereo`
  key and slot beside the new count, and the bump signs `channels` under its own key; I3b keeps `voices` as its count
  alone while the other settings are the defaults, and the bump signs the settings whole), an older catalog moved to a
  backup key; BACKLOG L9's signature fix with that bump; `reference/formats-and-versions.md` updated. Project files below v16
  are refused and the v1–v15 migration chain is gone since I2 (its decision 1).
* **The content rebuilt** in the DSL: Low Light, Glass Rain, the Starters, the demo project and the Factory, on
  routes instead of *Add* and *Map range* chains, the waveshaper in place of the hand-built *Soft clip* module where it
  landed, `spread` and *Downmix* where the returns used the removed nodes; structural tests kept, audio thresholds
  retuned.
* **The listening pass**: I0's references against I6's renders, in pairs, every scene and item (or the reduced pass
  if time is short: the busiest scene of each example and the Factory starters); anything beyond "the same, cleaner"
  noted and fixed or accepted.
* **Goldens permanent**: the golden test on by default in `npm test` in settled mode over the rebuilt content.
* **The preset gate's structural checks** over the rebuilt Factory: finite and audible, peak within the bounds, CPU at
  or under 40 µs per voice per block, stable across save and reload and across two renders.
* **The modulation UI's first slice**: the route list in the property editor (add, depth, polarity, remove) and rings
  on knobs from I2's telemetry, built on the coarse proposals of I2 to I5, then the UI review and refinements.
* **Docs**: `architecture/` rewritten in the present tense for the new engine (graphs and nodes, control nodes,
  mixing and routing, audio export, persistence, limits), STATUS, BACKLOG (G7, P2's sleep part), the decisions
  table, the plans and the report archived under `archive/engine-pi/`.

Exit criteria (the report's I6 row): O6 and O7; all smoke groups and audio specs green; merged to `main`.

## Steps (sketch)

v16's fixture and the catalog and bundle bump; the content rebuild, one project at a time, under the
examples' tests; the listening pass; the preset gate; the UI slice; the UI review; the docs; the harness's final
numbers in `reference/baselines.md`; the merge.

## Decisions to sign off (to be filled in)

The listening pass's scope; the UI review's scope (the coarse proposals of I2, I3a, I3b, I4 and I5 together); what
goes to BACKLOG unfinished; the tag and release note for the merge.

## Changes made while implementing

(none yet)
