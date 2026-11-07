---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0014: Node evolution: upgrade in place, migrate, no legacy twins

## Context

* The flagship report asked whether to upgrade *Oscillator*, *Envelope*, *LFO* and *Filter* in place, or to add new
  nodes beside them (*VA osc*, *SVF*) and keep the old ones for the examples
  ([decision 4 there](../../active/REPORT-flagship-synth.md#8-decisions-to-discuss)).
* With breaking changes accepted (ADR-0002), the old nodes have no reason to stay:
  * two oscillators and two filters in the picker confuse users;
  * twins double the tests;
  * they keep the old units (Hz pitch, scaled CV inputs) alive.
* Saved files store a node's `type` and its params **by id**, and enums **by index** ("append to the mode list").

## Decision

1. **Core sound nodes are upgraded in place and keep their `type`.**

   | Node | Becomes |
   |---|---|
   | `oscillator` | Band-limited VA oscillator (ADR-0011): PWM, sync, `pm`; a `pitch` parameter, without the `freq` and pitch-CV inputs (ADR-0003, ADR-0004) |
   | `filter` | ZDF SVF with drive (ADR-0011), the static shelves and peak kept |
   | `envelope` | Curved DAHDSR with loop and velocity |
   | `lfo` | Adds phase, fade-in, smooth random and retrigger modes |
   | `comb` | Extended Karplus-Strong |
   | `sampler` | Stereo |

   New *kinds* of node get new types: `wavetable`, `ladder`, `fm-op`, `modal`, `chorus`, `phaser`, `waveshaper`,
   `crusher`, and others.
2. **Parameters.**
   * Ids are kept where the meaning is kept.
   * A changed meaning gets a **new id**, and the old value is converted where that is straightforward (for example a
     `resonance` Q in 0.1..20 becomes a resonance in 0..1 under a new id `res`).
   * Enum lists may be **reordered and pruned** at the PI bump. The migration maps old indices to new ones.
   * After the PI, the append-only rule applies again.
3. **Remaps follow ADR-0002.** Straightforward ones (a renamed id, a rescaled value, a reordered enum) go into the
   v16 migration step, which has one fixture like every bump (decision 4). Anything else breaks and is listed in
   ADR-0002.
4. **No legacy flags.** There is no "classic mode" that reproduces the old math (ADR-0002). A deliberately lo-fi
   option is a sound choice, not compatibility.
5. **Replaced nodes go.** A node made redundant is migrated to its replacement where the mapping is straightforward;
   otherwise it is removed, and files that use it break and are listed (ADR-0002). It never stays loadable beside its
   replacement. (Modules are data in each file, so a module such as the examples' *Soft clip* keeps working; the
   rebuilt examples use the waveshaper instead.)

## Options considered

* **New nodes beside the old ones.** Safe for old sounds, but it is the twin problem, and it contradicts ADR-0002.
* **New types, old types migrated to them.** Clean names, but it churns every saved file's `type` field for little
  gain.
* **Upgrade in place, with remapped parameters (chosen).**

## Consequences

* The v16 migration step holds the straightforward remaps; its fixture and the ADR-0002 tests cover them.
* Docs: [node-docs](../../../src/core/dsp/node-docs.ts) entries are rewritten for the upgraded nodes, and the patcher's
  previews (`ui/patcher/previews/`) are updated (the filter preview keeps its own copy of the mode list).

## Changes

* 2026-11-07, review: remaps follow ADR-0002 (straightforward ones in the v16 step, one fixture); replaced nodes are
  migrated or removed, never kept loadable; the oscillator row names its `pitch` parameter.

## Related

ADR-0002, ADR-0003, ADR-0011; the [Effects round 2 spec](../../active/SPEC-effects-round-2.md) (its part 3 becomes
`waveshaper` and `crusher` under these rules).
