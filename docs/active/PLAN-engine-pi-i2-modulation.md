---
status: active
date: 2026-11-07
note: "Iteration 2 of the engine PI (BACKLOG X1): the modulation model's engine half, block mode, v16. An outline; the full plan is written when I1 lands."
---
# Plan: engine PI, I2, the modulation model (engine half)

Builds [ADR-0004](../decisions/adr/0004-modulation-model.md) on I1's executor: bindings and additive routes, block
ramps, audio-rate parameters, smoothing, block mode ([ADR-0005](../decisions/adr/0005-node-contract.md)),
effective-value telemetry, and the first file-shape change of the PI, so the branch writes v16 from here
([ADR-0002](../decisions/adr/0002-breaking-engine-changes.md)). The UI is not specified: this plan carries a coarse
proposal, to be refined in the UI review after the engine work.

## Goal

* A parameter's value is `snap(denorm(clamp01(norm(base) + Σ depth × shape(source))))`, evaluated per block from
  the last frame with a linear ramp, or per frame for `rate: 'audio'` parameters (oscillator `pitch`, filter `cutoff`,
  gain `gain`).
* A wire into a socket is a binding (default) or a route (`role`, `depth`, `polarity` on `PatchConnection`), saved as
  v16. Enums and switches never ramp; `bindingsOnly` parameters refuse routes.
* `track/setParam` and a control node's own value are smoothed over `smoothMs`; signals, automation and expression
  are not.
* A voice source reaching a shared node's parameter reads the newest sounding voice.
* Modulators, controls and math render in block mode when only block-rate readers consume them, decided by the plan;
  the harness shows what it saves.
* The engine reports effective values of the selected track's modulated parameters at status rate, while a view asks.
* `old-projects.test.ts` is deleted; the golden references are retaken after a listening check
  ([ADR-0012](../decisions/adr/0012-determinism.md) rule 8). The modulation UI spec is replaced by this plan's coarse
  proposal.

Exit criteria (the report's I2 row): socket-wired projects sound the same except for the ramp; the route tests
(order independence, clamp, polarity by meaning, rounding, newest voice across voice → shared); O1's zipper test
(energy at multiples of 375 Hz below −80 dBFS on a slow cutoff sweep).

## Inventory (to complete when I1 lands)

I1's `plan.ts` and `executor.ts` (parameter slots, feeds, `ParamFrame` filling), `param-scale.ts` (`norm`/`denorm`
for linear, log, exp), `param-sockets.ts`, `PatchConnection` (`src/core/patch/types.ts`), `sanitize-patch.ts`,
`persistence/format.ts` (the version), the examples' DSL (`patchOf` with `a.out>b.param:cutoff` wire syntax,
`examples/builder.ts`), the status path (`engine/status.ts`, the worklet's 30 Hz report), the control nodes'
value path (`control-value.ts`, `track/setParam`), `control/expression.ts` and decisions 152 and 159, the patcher's
`WireLayer.tsx`, `PropertyEditor.tsx`, `ParamRow.tsx`, `wire-drop.ts`, the knobs in `ui/controls/` and
`EffectiveValue.tsx`.

## Design

* **Wires.** `PatchConnection` gains `role?: 'route'`, `depth?: number` (−1..1), `polarity?: 'unipolar' | 'bipolar'`;
  `sanitize-patch` validates them; the DSL gains `a.out>b.param:cutoff@0.3` and `@-0.3u` for a route with depth and an
  overridden polarity. `format.ts` writes 16; the reader refuses below 16 with ADR-0002's message (the old migration
  chain is deleted in I6).
* **Route tables in the plan.** Per parameter: the base source (stored value or the binding sum), the routes (source
  slot, depth, polarity, the source's meaning for the default), the scale, the snap. The executor evaluates at block
  rate into `values` with a ramp buffer when the value moved, or per frame into `buffers` for audio-rate parameters
  with a shared fast `pow` on logarithmic scales.
* **Smoothing.** A per-parameter smoother in the plan for `track/setParam` targets (10 ms default, 0 for enums and
  switches); control nodes smooth their own value the same way and write the ramp into their buffer.
* **Block mode.** `blockMode` nodes get `ctx.hop = 128` and one frame when the plan finds only block-rate readers;
  the LFO, envelope, perlin, random, sampleHold, smooth, clock and the math nodes implement the hop; the test checks
  equality with the last frame of a full render within 1e-6.
* **Block-level derives.** A parameter under a buffer no longer re-derives per frame where the derive is costly and a
  block-level form exists: `HeldParams` (2 to 30× under a curve in I1), the math nodes' settings, smooth's `Math.exp`
  per frame; ramps make this the common case. Toward I1's 1.2× target (I1 decision 10), measured by the harness's
  automation runner; bit changes allowed here only where the golden check in settled mode passes.
* **Latched parameters aren't automatable.** A curve on a `latch` parameter latches nothing (ADR-0005), so a lane on
  the Switch's `on` or on noise's, geiger's and random's `seed` and `voices` does nothing since I1 (steps 4 and 5);
  `src/core/control/resolve.ts` stops offering them for automation (the owner's call, I1 step 5).
* **Newest voice.** The voice→shared boundary carries, beside the audio sums, the newest sounding voice's buffers for
  the sockets a shared node reads.
* **Telemetry.** A `track/watchParams` command names the graphs a view shows; the status carries the effective value
  per watched parameter at 30 Hz, from the newest voice.
* **Coarse UI proposal** (the implementer's, for the review after the engine work): drawing a wire into a socket makes
  a binding from a control node or module knob and a route from anything else, at depth 0.5; route wires are drawn
  dashed in the mod colour with a small depth tag at the socket; the property editor's wire row shows the role, a
  depth field in the parameter's unit and a polarity toggle; the route list per parameter and rings on knobs come in
  I6 (the report's first UI slice). Nothing more until the review.

## Steps (sketch)

1. Wire fields, sanitizing, DSL syntax, v16 written, older files refused. The main outputs not yet named `out` are renamed with it (`midiCC.value`, `geiger.click`, `xyPad.x`, the pitch
   analyser's `frequency`; ADR-0003 rule 3), and their exceptions leave I1's registry test.
2. Route tables and block-rate evaluation with ramps; the clamp, polarity and rounding tests.
3. Audio-rate parameters with buffers; the oscillator, filter and gain read them; the zipper test.
4. Smoothing for `track/setParam` and control nodes.
5. Block mode in the plan and the nodes; the equality test; the harness before and after.
6. The newest-voice boundary and its test.
7. Telemetry: `track/watchParams`, the status field, `EffectiveValue.tsx` reading it.
8. The minimal patcher affordance (role by source, the wire row).
9. `old-projects.test.ts` deleted; listening check; references retaken; baselines updated.

## Behavior changes

Wired parameters ramp instead of stepping; knob turns, preset recall and morphs are smoothed over 10 ms; files are
v16 and older files are refused. Nothing else audible until routes are drawn.

## Verification

The exit criteria above; the golden harness in settled mode after step 9; the harness's per-preset figures with and
without block mode; the audio specs (expression reaches parameters through the ramp now).

## Decisions to sign off (open until the full plan)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | The default depth of a new route | 0.5 of the knob's travel, polarity from the source | 1.0 |
| 2 | The patcher affordance in I2 | The minimal one above, so routes can be made by hand; list and rings in I6 | DSL and tests only until I6 |
| 3 | Telemetry transport | A field of the existing status, gated by `track/watchParams` | A separate message stream |
| 4 | When the refusal of older files lands | Here, with the first v16 write | I6 only, with a stub migration until then |
| 5 | Block mode's node set | Modulators, controls, math, logic, conversions, analysis | Modulators only at first |

## Changes made while implementing

(none yet)
