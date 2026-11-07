---
status: guideline
date: 2026-11-07
deciders: project owner
supersedes: "decisions 5 and 43 (old projects stay bit for bit)"
---
# ADR-0002: Breaking engine changes; migrate only what is straightforward

## Context

* Until now, old projects were promised to **sound bit for bit the same**:
  * [decisions 5 and 43](../README.md) state it;
  * `src/core/engine/old-projects.test.ts` holds sha256 hashes of the examples' bounces;
  * new behaviour had to hide behind defaults that reproduce the old math.
* That promise blocks most of the engine PI. A band-limited oscillator, an SVF in place of the biquad, curved
  envelopes, parameter ramps and stereo voices all change the samples, even where nobody could hear the difference.
* The project has **no users yet**. The content that matters is built from code: the examples (Low Light, Glass
  Rain), the starters and the Factory (`core/examples`, the patch DSL, `FACTORY_CONTENT`). Saved files and library
  entries in a browser are little more than test data.
* The PI is judged by its result (quality, performance, a base that later work can build on), not by the cost of
  carrying old files along. Strict compatibility comes back with the next polished major version (ADR-0001).

## Decision

1. **Compatibility is not a constraint during the PI.** Node parameters, port names, graph shapes and the sound change
   wherever the result is better. The checks are I0's reference renders (for listening) and the CPU harness, not
   hashes.
   * **Backward compatibility and migration are nice to have.** Where either would cost quality or performance in the
     result, or add significant complexity to the engine work, it is dropped.
   * There are no intermediate releases: the PI merges to `main` once, with the format bump.
2. **The bit-exact hashes guard the refactor only.** `old-projects.test.ts` stays green through I1, which is meant to be
   sound-neutral. The first iteration that changes the sound on purpose (I2's ramps) deletes the test. Golden renders
   of the rebuilt examples replace it once the sound has settled (EG26). Sound-neutrality is a way to verify the
   refactor, not a promise: where it would cost the new design quality, that node leaves the hash check.
3. **The examples, the starters and the Factory are rebuilt in code** against the new conventions, and compared by ear
   with I0's reference renders. Their structural tests stay; their audio thresholds are re-tuned.
4. **Saved files and library entries are migrated when it is straightforward, and broken when it isn't.**
   * Straightforward: a renamed parameter or port, a wire moved to another port, a value rescaled, a field with a
     default, and adding no complexity to the engine. Such a rewrite goes into the format bump's migration step.
     Even then it is optional: if time is short, the file is refused instead.
   * Not straightforward: anything needing a judgment about the sound or the graph's structure. The loader then drops
     or refuses that part with a warning, or refuses the file.
   * The PI bumps the format once (v16). The library catalog and bundle versions bump with it if their graphs
     change shape. If the catalog can't be carried, a v2 catalog is kept under a backup key (as the v1 upgrade already
     does) and the Library starts empty.
   * **Every break is listed** in this ADR's `## Changes`, so the review at the next major version knows what was
     given up.
5. **No legacy engine path.** The old math is not kept behind flags (ADR-0014).

## Options considered

* **Keep bit-exactness (status quo).** Every improvement needs a legacy twin, so the engine grows two of everything.
* **Full structure-preserving migration** (the first draft of this ADR). A migration, a fixture per rewrite and
  remaps for every changed node, for files nobody depends on yet.
* **Never migrate.** Throws away the easy wins, such as a renamed parameter.
* **Rebuild code-built content, migrate the easy parts, break the rest (chosen).**

## Consequences

* The PI can change DSP and formats freely; regressions are caught by listening and, after the PI, golden renders.
* Other ADRs state what they change, not how to migrate it; the plan of each iteration decides which rewrites are
  straightforward.
* Older builds can't read v16 files (as with every bump).
* Decisions 5 and 43 are marked *superseded by ADR-0002*. Decision 6's "instruments stay mono" is superseded by
  ADR-0006.

## Changes

* 2026-11-07: backward compatibility and migration are nice to have, dropped wherever they would cost quality,
  performance or significant engine complexity; no intermediate releases; I1's sound-neutrality is a verification
  aid, not a promise.

Breaks made during the PI are listed below.

(None yet.)

## Related

ADR-0001, ADR-0006, ADR-0014; [persistence](../../architecture/persistence.md);
[formats and versions](../../reference/formats-and-versions.md).
