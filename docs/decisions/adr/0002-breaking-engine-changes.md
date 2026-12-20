---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0002: Breaking changes: no compatibility during the PI

## Context

* Until now old projects were promised to **sound bit for bit the same** (decisions 5 and 43;
  `src/core/engine/old-projects.test.ts` holds sha256 hashes of the examples' bounces), and every format change came
  with a migration step and a fixture (decision 4; `src/core/persistence/migrations.ts`, `fixtures/`).
* That promise blocks the PI. A band-limited oscillator, an SVF in place of the biquad, curved envelopes, parameter
  ramps and stereo voices all change the samples, even where nobody could hear the difference.
* The project has **no users yet**. The content that matters is built from code: the examples Low Light and Glass
  Rain, the Starters project (`src/core/examples/factory/starters.ts`), the demo project
  (`src/core/project/demo-project.ts`) and the Factory built from them (`FACTORY_CONTENT`). Saved files and library
  entries in a browser are test data.
* Carrying v15 files through the PI's changes (pitch as note numbers, routes, N channels, voice settings, switches)
  would need a judgment about the sound for most graphs, and code that nobody needs.

## Decision

1. **Compatibility is not a constraint during the PI.** Node parameters, ports, graph shapes, the sound and the file
   format change wherever the result is better. The PI's checks are I0's reference renders, the golden renders
   (ADR-0012) and the CPU harness (ADR-0013), not hashes of old files.
2. **One format bump, v16.** `feat/engine-pi` writes v16 from its first change to a file's shape, and its reader
   accepts v16 only. The branch merges to `main` once, with the bump; there are no intermediate releases. A file saved
   from the branch before the merge may break on the branch later; that is accepted.
3. **No migration to v16.** A project file below v16 is refused with a message naming its version and the last build
   that reads it (the demo release). A library bundle below its version 3 is refused with a message naming its version.
   The v1–v15 migration chain and its fixtures are deleted with the bump; git keeps them for whoever writes a migration
   later. A library catalog below its version 3 is moved to a backup key (`pre-v3`), and the Library starts with the
   Factory.
4. **Code-built content is rebuilt**, not migrated: Low Light, Glass Rain, the Starters project, the demo project and
   the Factory, in the examples' DSL, against the new conventions, and compared by ear with I0's reference renders.
   Their structural tests stay; their audio thresholds are retuned.
5. **The bit-exact hashes guard the refactor only.** `old-projects.test.ts` stays green through I1, which is
   sound-neutral by design (ADR-0005); I2 deletes it. Where neutrality would cost the new design quality, that node
   leaves the hash check, with a note in the iteration's plan.
6. **No legacy engine path.** The old math is not kept behind flags (ADR-0014).
7. **Strict compatibility returns at the next polished major version** (ADR-0001): migrations with fixtures, and
   sound baselines.

## Options considered

* **Keep bit-exactness.** Every improvement needs a legacy twin, so the engine grows two of everything.
* **Migrate what is straightforward** (the previous draft). A migration step, fixtures and remaps for files nobody
  depends on, plus a judgment per node about what counts as straightforward.
* **Break everything and rebuild the content from code (chosen).**

## Consequences

* The PI can change DSP and formats freely; regressions are caught by listening and by golden renders.
* Other ADRs state what changes, never how to migrate it.
* Decisions 5 and 43 are reversed by decision 190; decision 6's "instruments stay mono" by ADR-0006.
* [formats and versions](../../reference/formats-and-versions.md) records v16 and the refusal of older files at the
  bump.

## Related

ADR-0001, ADR-0012, ADR-0013, ADR-0014; [persistence](../../architecture/persistence.md).
