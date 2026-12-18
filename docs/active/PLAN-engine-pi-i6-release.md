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
  key and slot beside the new count, and the bump signs `channels` under its own key; `voices` stays signed as it is, the
  count, with the lane count above one lane: a recall asks for an equal signature, so signing the other voice settings
  would refuse a preset after a change of glide or mode, and since I5's step 13 a preset whose voice settings or route
  depths differ from the stored copy's gets a copy of its own under the same signature), an older catalog moved to a
  backup key; BACKLOG L9's signature fix with that bump; `reference/formats-and-versions.md` updated. Project files below v16
  are refused and the v1–v15 migration chain is gone since I2 (its decision 1).
* **The content rebuilt** in the DSL: Low Light, Glass Rain, the Starters, the demo project and the Factory, on
  routes instead of *Add* and *Map range* chains, the waveshaper in place of the hand-built *Soft clip* module where it
  landed, `spread` and *Downmix* where the returns used the removed nodes, and I5's new parameters where a sound wants
  them (below); structural tests kept, audio thresholds retuned.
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

## What I5 left for I6

I5 ([plan](PLAN-engine-pi-i5-dsp-kit.md)) changed five nodes in place and left the shipped content on their defaults: no
shipped patch uses a parameter I5 added, and its renders moved only where the oscillator's band-limited edges, the filter's
structure and the content's conversions moved them. The rebuild may now use, by node:

* **Oscillator**: *pulse* with `width` (audio rate, so an LFO or an envelope on it is pulse-width modulation; the flagship
  reference already does), `phase`, `retrigger` (`free`, `note`), `lofi`; the inputs `pm` (turns) and `sync` (hard sync);
  `fm` is a share of the frequency the pitch makes (the content's two FM patches already dropped their multiply).
* **Filter**: `res` 0 to 1 (Q `0.5 / (1 − res)`, self-oscillation at 1 in the lowpass, the highpass and the bandpass;
  the content was converted from Q value by value, its statics at most 0.93), `drive` 0 to 1, all eight modes on one
  structure, a cutoff that may move at audio rate.
* **Envelope**: `delay`, `hold`, `attackCurve`, `decayCurve`, `releaseCurve`, `loop`, `velocity`. The content's voices
  that multiply an envelope by itself for a natural decay, and those that scale a gain by the note's velocity, can use a
  curve and the velocity amount instead.
* **LFO**: the *smooth* shape, `phase`, `fade`, `retrigger` (`note`, `free`, `one-shot`), `seed`, `voices`.
* **Comb**: in tune over its range, `position` (no shipped patch has a comb).
* **The project**: the sound quality (*Normal*, *High*) and *Export at high quality*.

Open points from I5's UI rows (its ledger, step 11), for the UI review:

* the filter's picture is the *Normal* response at every quality (at *High* more than 10 dB apart near 20 kHz for a cutoff
  of 15 kHz); `filterResponseDb` at twice the rate matches *High*, so the picture would need the project's quality;
* with degrees chosen, the automation editor's point field still reads and takes a phase in turns;
* the phase rows' tooltips say "0 to 1 of a cycle" beside "0° to 360°";
* *Randomize* leaves `drive` and the envelope's `delay`, `hold` and `loop` alone and caps `res` at 0.95, but a top-level
  control bound to `drive` or to a curve is still drawn.

## Steps (sketch)

v16's fixture and the catalog and bundle bump; the content rebuild, one project at a time, under the
examples' tests; the listening pass; the preset gate; the UI slice; the UI review; the docs; the harness's final
numbers in `reference/baselines.md`; the merge.

## Decisions to sign off (to be filled in)

The listening pass's scope; the UI review's scope (the coarse proposals of I2, I3a, I3b, I4 and I5 together); what
goes to BACKLOG unfinished; the tag and release note for the merge. Open from I5, for the owner: which of I5's new
parameters the rebuild sets, and by whose ear; whether the filter's picture follows the project's quality; the phase unit in
the automation editor and the phase tooltips; whether *Randomize* skips a top-level control bound to `drive` or a curve;
what the listening pass does if the LFO's one-frame drop on a restart is heard.

## Changes made while implementing

(none yet)
