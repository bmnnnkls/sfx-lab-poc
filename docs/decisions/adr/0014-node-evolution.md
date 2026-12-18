---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0014: Node evolution: upgrade in place, no legacy twins

## Context

* The flagship report asked whether to upgrade *Oscillator*, *Envelope*, *LFO* and *Filter* in place, or to add new
  nodes beside them (*VA osc*, *SVF*) and keep the old ones for the examples
  ([decision 4 there](../../active/REPORT-flagship-synth.md#8-decisions-to-discuss)).
* With breaking changes accepted (ADR-0002), the old nodes have no reason to stay: two oscillators and two filters in
  the picker confuse users, twins double the tests, and they keep the old units (Hz pitch, scaled CV inputs) alive.
* Saved files store a node's `type` and its params **by id**, and enums **by index**.

## Decision

1. **Core sound nodes are upgraded in place and keep their `type`.**

   | Node | Becomes |
   |---|---|
   | `oscillator` | Band-limited VA oscillator (ADR-0011): sine, saw, pulse and triangle (the pulse at *square*'s index); `width`, `phase`, `retrigger` (free, note) and `lofi` (the naive waves, ADR-0011 rule 1); `pm`, `fm` and `sync` inputs; a `pitch` parameter, without the `frequency` parameter and the `freq` and pitch-CV inputs (ADR-0003, ADR-0004) |
   | `filter` | ZDF SVF (trapezoidal) for all eight modes, the peak and the shelves included; a `res` at which the lowpass, the highpass and the bandpass self-oscillate at 1 (the other modes stop at Q 50); a drive before it (ADR-0011); key tracking as a pitch amount |
   | `envelope` | DAHDSR: `delay` and `hold` added around `attack`, `decay`, `sustain` and `release`; a curve per moving segment (`attackCurve`, `decayCurve`, `releaseCurve`, −1 to 1, 0 the straight line); a `loop` that cycles attack, hold and decay while the gate is held; a `velocity` amount that scales the output by the voice's velocity fact (as key tracking reads its pitch), whole outside a voice |
   | `lfo` | Sine, triangle, saw, square, random and *smooth* (a new random value each cycle, reached on a smooth curve); a start `phase`; a `fade` from 0 to its depth after a start (a restart under it crossfades from the output it had over 5 ms, so it does not step); `retrigger` (note, free, one-shot: a rise on the gate restarts, is ignored, or restarts for one cycle that then holds); `seed` and `voices` as a seeded source's (ADR-0012); a synced rate in cycles per beat, not locked to the transport's position |
   | `comb` | Extended Karplus-Strong: the line read with third-order interpolation and the loop's own delay (its lowpass's, at the ring's pole, so `feedback` enters it with `damping`) taken off the period, so its ring is heard at the note asked for; a pick `position` (a feed-forward comb on what enters the loop, where the string is struck; out at 0); a change of the period glides, 99% of the way in 7.6 ms (its `pitch` parameter came in I3) |
   | `reverb` | Lifted with a `spread` option; absorbs *Stereo reverb* (ADR-0006, I3) |
   | `sampler` | Stereo through the channel model (ADR-0006, I3) |

   New *kinds* of node get new types: `wavetable`, `ladder`, `fm-op`, `modal`, `chorus`, `phaser`, `waveshaper`,
   `crusher`, `downmix` (ADR-0006), the routing nodes (ADR-0008), and others.
2. **Parameters.** An id is kept where the meaning is kept and changed where it isn't (a `resonance` Q in 0.1..20
   becomes `res` in 0..1, Q = 0.5 / (1 − res)). Enum lists may be reordered and pruned during the PI. After the PI
   the append-only rule applies again, with migrations (ADR-0002).
3. **No legacy flags.** There is no "classic mode" that reproduces the old math (ADR-0002). A deliberately lo-fi
   option is a sound choice, not compatibility.
4. **Replaced nodes go.** A node made redundant (*Stereo reverb*, *Mono sum*) is removed; nothing stays loadable
   beside its replacement. Modules are data in each file, so a module such as the examples' *Soft clip* keeps working;
   the rebuilt examples use the waveshaper instead.

## Options considered

* **New nodes beside the old ones.** Safe for old sounds, but it is the twin problem, and it contradicts ADR-0002.
* **New types, old types migrated to them.** Clean names, but it churns every saved file's `type` field for little
  gain.
* **Upgrade in place (chosen).**

## Consequences

* [node-docs](../../../src/core/dsp/node-docs.ts) entries are rewritten for the upgraded nodes with each upgrade, and
  the patcher's previews (`src/ui/patcher/previews/`) are updated (the filter preview keeps its own copy of the mode
  list).
* The [Effects round 2 spec](../../active/SPEC-effects-round-2.md)'s part 3 becomes `waveshaper` and `crusher` under
  these rules, with ADAA (ADR-0011).

## Related

ADR-0002, ADR-0003, ADR-0006, ADR-0011.
