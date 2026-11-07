---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0004: Modulation model: bindings and additive modulation routes

## Context

* Today a wire into a parameter socket **replaces** the parameter. Several wires add up, and "to add on top of a stored
  value use an *Add* node" ([control nodes](../../architecture/control-nodes-and-panels.md)).
* Sockets are read **once per 128-sample block**: `ParamFeed` sums the first sample of each source and applies it with
  `setParam` (`processStage` in `instrument/compile.ts`). A modulated cutoff or level steps every 2.67 ms.
* Only automation curves, and wires downstream of one, reach a node per sample. They do it by re-running the whole node
  once per sample with `frames = 1` (`processAutomatedRun`), which also allocates a buffer, a `Map` and closures per
  call. Automation of a wired parameter is dropped (`setStageAutomation`).
* Three nodes have dedicated audio-rate modulation inputs, each in its own unit: the oscillator's `pitch` (semitones ×
  *Pitch CV*), the filter's `cutoff` (octaves × *CV amt*) and the gain's `cv` (a multiplier).
* Voice outputs wired into a shared node's socket are summed across voices (`instrument/stages.ts`).
* Flagships (Serum, Vital, Phase Plant, Bitwig) apply modulation the same way: *source × depth*, added to the knob's
  position on the knob's own scale, clamped, and shown as a ring on the knob. Depth and polarity sit on the route.
  Our model can't express "the knob, plus an LFO, plus the mod wheel" without three helper nodes per parameter, and it
  can't show it.
* Panels rely on the replace model: a panel knob is a control node wired into a socket. That must keep working.

## Decision

### The value of a parameter

A numeric parameter's value is computed from its base and its routes:

```
value = snap( denorm( clamp01( norm(base) + Σ route.depth × shape(route.source) ) ) )
```

1. **Base.** The parameter's stored value, or its **bindings**: wires that *set* the base, as sockets do today (a
   panel control, a module knob, any signal when replace semantics are wanted). Several bindings add up, as today's
   wires do; one is the usual case. Automation writes the stored value, so on a bound parameter it has no effect (a
   lane targets the binding's control instead).
2. **Modulation routes.** Any number of wires that *add* to the base, on top of automation. Each has:
   * a `depth` from −1 to 1, in units of the knob's full travel. It is stored that way and **shown in the parameter's
     unit**: semitones on pitch, octaves on a logarithmic cutoff;
   * a **polarity**, `unipolar` or `bipolar`, defaulting from the source's meaning (ADR-0003): `bipolar` and `audio`
     are bipolar; `unipolar`, `gate`, `trigger` and `phase` are unipolar. The route can override it, as Serum and
     Vital allow: an LFO that only opens, an envelope centred on the knob. A `pitch` source is read raw, with a warning
     (key tracking is a parameter).
3. **`shape`** converts the source to the route's polarity: unipolar to bipolar is `2s − 1`, bipolar to unipolar is
   `(s + 1) / 2`. Sources are otherwise read as they are. Macros are 0..1 controls (ADR-0015).
4. **`norm` and `denorm`** are the parameter's knob mapping (`param-scale.ts`: linear, log, exp). So "+0.25 on cutoff"
   means a quarter of the knob's travel, a fixed interval in octaves, and "+0.25 on pitch fine" means a quarter of its
   range.
5. **Sum, then clamp.** Routes add up in normalized space and are clamped once, to 0..1. The order of routes never
   matters. A bipolar route on a knob at its top loses half its swing, as in the flagships.
6. **`snap`** rounds to the parameter's `step`, or to an option index. Enum and switch parameters take wires like any
   other numeric parameter. They are evaluated once per block and never ramp.
7. **Parameters without a real knob range** (math operands, a control's own range: the ±100000 bounds) take
   **bindings only**, marked `bindingsOnly` (ADR-0005). To modulate them, wire into the node's input port.
8. **Which wire is which.** A wire into a parameter with no role is a binding, so today's sockets keep their meaning.
   The default role of a newly drawn wire is the modulation UI spec's call, within two rules: a wire made by *Add to
   panel* (or a module knob) is a binding, and a macro's wires are routes (ADR-0015).

### Rates and smoothing

The mechanics are in ADR-0005.

1. **Block rate is the default.** The engine evaluates each parameter once per block, from the **last frame** of each
   source in the block, and ramps linearly from the previous block's value to the new one. The ramp then follows a
   source exactly at block edges, with no zipper and no lag.
2. **Audio rate.** Parameters a node declares `audio` get a true per-sample buffer when an audio source feeds them:
   oscillator `pitch`, filter `cutoff`, gain `gain`; nodes added later declare their own. A control source is still
   ramped per block.
3. **Automation** curves feed the same buffers. `processAutomatedRun` and its per-sample re-runs go away.
4. **Smoothing applies where a value enters the graph from outside**: `setParam` on a stored value, from the UI,
   presets, morphs, snapshots and MIDI mappings, and on a control node's own value (so a panel binding is smoothed for
   free). It ramps over the parameter's `smoothMs`, 10 ms by default and 0 for enums and switches (ADR-0005).
5. **Signals are not smoothed**: bindings and routes from signals, automation, and expression. Expression stays as
   decisions 152 and 159 say (once per block, unsmoothed); a parameter it reaches no longer steps, because of the ramp.

### Voices and visibility

* **Voice to shared.** A binding or route from a voice source to a parameter of a shared node reads the **newest
  sounding voice**, not the sum of the voices (as Serum and Vital do). Audio wires across that boundary still sum.
* **Visibility.** The engine reports, per instrument, the current *effective* value of every modulated parameter of
  the selected track's graph, at status rate, for the newest sounding voice. The UI draws rings and mod indicators
  from it.

### In the patcher

* Bindings and routes are both wires into a parameter's socket. A route shows a depth handle on the wire, and the
  property editor lists the parameter's routes. The details are the modulation UI spec's.
* The oscillator's pitch-CV input and the filter's cutoff-CV input go: their work is a route on the oscillator's
  `pitch` parameter (bound to `Note.pitch`, ADR-0003) and on the filter's `cutoff`. The oscillator's `freq` input goes
  too (ADR-0003). The gain's `cv` stays as a VCA input: an audio multiplier, not a parameter.

## Options considered

* **A *Mod* node (attenuverter + add) with ramped sockets.** Cheaper, but every modulated parameter costs a node and a
  wire, there is still nothing to show on a knob, and the semantics stay "replace".
* **A separate modulation matrix (Hydrasynth-style slots).** Familiar, but it duplicates the graph and hides routes
  from the patcher.
* **Engine-level routes on the graph's own wires (chosen).** One model for panels, macros, automation and
  modulation, and it can be drawn.
* **A `via` source and curves on the route.** Deferred: `via` is a wire with two sources, awkward on the canvas, and a
  *Multiply* in front of the source does the same at block rate. No node in the PI needs curves. Both can come later
  as fields with defaults, with a format bump of their own (decision 4).

## Consequences

* Node implementations read parameters from per-block values or buffers, not from `setParam` calls inside the block
  (ADR-0005).
* Saved files: per ADR-0002. Socket wires load as bindings and sound the same except for the ramp.
* A macro (ADR-0015) is a 0..1 control node with one route to each target, each with its own depth.
* Cost: parameter evaluation moves into the engine. At block rate that is about 2 multiply-adds per route per block,
  plus a ramp over the block for each parameter that changed. At audio rate it is that per sample, plus a `pow` per
  sample on a logarithmic scale. Both are cheaper than today's per-sample re-run.
* **Work:** a spec with the UI (wire depth handles, rings, the route list) before implementation. The engine half is in
  the PI (I2).

## Changes

* 2026-11-07, review: bindings add up as today's wires do, and a wire with no role is a binding; the formula gains
  polarity and rounding; enums and switches take wires; parameters without a real knob range take bindings only;
  sources are read at the block's last frame; smoothing only at `setParam`, so expression keeps decisions 152 and 159;
  voice sources reach shared parameters from the newest voice; `via` and curves deferred; the default role of a new
  wire left to the UI spec, with macros as routes (ADR-0015).

## Related

ADR-0003 (meanings, polarity, pitch), ADR-0005 (parameter buffers, `smoothMs`), ADR-0007 (per-voice expression),
ADR-0008 (an inactive part's binding sources hold, its route sources fall to 0), ADR-0015 (macros); BACKLOG C7
(audio-rate sockets), C11 (control ports on module uses).
