---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0004: Modulation model: bindings and additive modulation routes

## Context

What the model starts from, and what it keeps:

* A wire into a parameter socket **replaces** the parameter. Several wires add up, and "to add on top of a stored
  value use an *Add* node" ([control nodes](../../architecture/control-nodes-and-panels.md)).
* Sockets were read **once per 128-frame block**: the first frame of each source was summed and delivered as the
  parameter's value (a `setParam` call before I1, a `ParamFrame` value since). A modulated cutoff or level stepped every
  2.67 ms.
* Only automation curves, and wires downstream of one, reached a node per frame. The stage loop did it by re-running the
  whole node once per frame with `frames = 1`, allocating a buffer, a `Map` and closures per call. Automation of a wired
  parameter was dropped.
* Three nodes had dedicated audio-rate modulation inputs, each in its own unit: the oscillator's `pitch` (semitones ×
  *Pitch CV*), the filter's `cutoff` (octaves × *CV amt*) and the gain's `cv` (a multiplier). The first two went, their
  work a route (below); the gain's `cv` stays, an audio multiplier and not a parameter.
* Voice outputs wired into a shared node are summed across voices (`src/core/instrument/stages.ts`), into a socket as
  into an input.
* Flagships (Serum, Vital, Phase Plant, Bitwig) apply modulation the same way: *source × depth*, added to the knob's
  position on the knob's own scale, clamped, and shown as a ring on the knob. Depth and polarity sit on the route. The
  replace model alone can't express "the knob, plus an LFO, plus the mod wheel" without three helper nodes per
  parameter, and can't show it.
* Panels rely on the replace model: a panel knob is a control node wired into a socket. That keeps working.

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
     are bipolar; `unipolar`, `gate`, `trigger` and `phase` are unipolar; `pitch` and `value` are read raw (depth ×
     source, no shaping; the patcher warns on a `pitch` source, since key tracking is a parameter). The route can
     override it, as Serum and Vital allow: an LFO that only opens, an envelope centred on the knob.
3. **`shape`** converts the source to the route's polarity: unipolar to bipolar is `2s − 1`, bipolar to unipolar is
   `(s + 1) / 2`. Macros are 0..1 controls (ADR-0015).
4. **`norm` and `denorm`** are the parameter's knob mapping (`src/core/dsp/param-scale.ts`: linear, log, exp). So
   "+0.25 on cutoff" is a quarter of the knob's travel, a fixed interval in octaves, and "+0.25 on pitch fine" is a
   quarter of its range.
5. **Sum, then clamp.** Routes add up in normalized space and are clamped once, to 0..1. The order of routes never
   matters. A bipolar route on a knob at its top loses half its swing, as in the flagships.
6. **`snap`** rounds a parameter that means whole steps to its `step`, or to an option index, on a binding as on a
   route. A parameter with `options`, or a boolean, is evaluated once per block from the block's last frame and never
   ramps. A stepped count (a `step` with `smoothMs: 0`: a selector's index, a counter's limit) snaps each frame of the
   ramp. Any other `step` is the knob's resolution, and the engine does not snap it: a routed pan or detune would
   otherwise move in a staircase.
7. **Parameters without a real knob range** (math operands, a control's own range: the ±100000 bounds, and every
   `active` switch, ADR-0008) take **bindings only**, declared `bindingsOnly` (ADR-0005). To modulate them, wire into
   the node's input port.
8. **The wire says which it is.** `PatchConnection` gains `role?: 'route'`, `depth?: number` and
   `polarity?: 'unipolar' | 'bipolar'`. A wire into a parameter socket without `role` is a binding, so the DSL and
   panels keep their meaning. `role` and `polarity` are structure; `depth` is a value, changed by a command without
   rebuilding the graph. A parameter with routes and no binding keeps its knob, its automation and `setParam`. When the
   patcher draws a wire into a socket, it is a **binding** when the source is a control node (`panelKind`) or a module
   knob (a module whose output comes from one), or when the source carries `pitch` and the parameter is a pitch
   parameter (ADR-0003: the pitch is the parameter's value, and a route would add to the stored pitch instead of setting
   it), and a **route** otherwise, except where the socket takes no route (a `bindingsOnly` parameter, a note graph's,
   or a note module's: one that holds a note node), where it is a binding; the route's depth starts at 0.5. A module of
   controls and math only takes routes like a module of sound: they play where it is used in a sound graph, a note graph
   reads them as no wire, and the patcher says so on the route. The UI review after the engine work may refine the
   gesture, not the rule.

### Rates and smoothing

The mechanics are ADR-0005's.

1. **Block rate is the default.** The engine evaluates each parameter once per block, from the **last frame** of each
   source in the block, and ramps linearly from the previous block's value to the new one. The ramp then follows a
   source exactly at block edges, with no zipper and no lag. A voice's first block after it starts, and a graph's
   first block, ramp from the value at each source's first frame to the target, not from the previous block's value:
   a note never glides in from where the last one left a parameter, and a bound envelope starts where it starts. The
   exception is a mono retrigger's `Note.velocity`: it ramps from the sounding note's velocity to the new note's, since
   the envelope restarts from its level and would not hide a step (legato keeps the phrase's velocity).
2. **Audio rate.** A parameter declared `rate: 'audio'` reads every source per frame whenever anything feeds it:
   oscillator `pitch` and `detune`, filter `cutoff`, gain `gain`, the sampler's and the comb's `pitch`; nodes added later
   declare their own. When every source holds still through the
   block (each frame the same, bit for bit), the formula is worked out once, as at block rate, and the node gets no
   buffer (ADR-0005's `ParamFrame`), so a parameter bound to a knob that isn't turned sounds and runs as an unwired one.
3. **Automation** curves feed the same buffers. The per-frame re-runs of an automated node go away. A curve is the
   parameter's base, frame by frame; routes on an automated parameter are read at the parameter's rate, and at block
   rate their sum ramps across the block, so automation stays sample-accurate when a route is added.
4. **Smoothing applies where a value enters the graph from outside**: a `track/setParam` command on a stored value
   (from the UI, presets, morphs, snapshots and MIDI mappings), and a control node's own value (so a panel binding is
   smoothed for free). It ramps over the parameter's `smoothMs`, 10 ms by default and 0 for enums and switches
   (ADR-0005), linearly on the knob's scale (`norm`), so a cutoff or a frequency glides by equal intervals and a
   linear parameter in its own unit. A set from outside is a command, an override (touch, a MIDI mapping, armed
   recall) or a lane handing its value back, at transport stop as inside a planning horizon; a ramp still running in
   the frames before a lane's first one runs on there, so where a render is split never matters. The mixer's volume, pan and send levels
   are not node parameters and ramp the same way. So does a
   route's depth set by command (`setRouteDepth`): the route's contribution ramps to the new depth over the parameter's
   `smoothMs`, at block rate as at audio rate.
5. **Signals are not smoothed**: bindings and routes from signals, automation, and expression. Expression stays as
   decisions 152 and 159 say (read once per block, unsmoothed). A block-rate parameter it reaches doesn't step: it ramps
   across the block. The Note node's `pitch`, `bend`, `pressure` and `slide` ramp to a new value over a block's length
   (128 frames) from where they are, carried across the renders an instrument splits at its own notes, and are a
   constant once there, so an audio-rate parameter fed from them doesn't step either; a new value takes 128 frames to
   arrive, where a step arrived at once. The pitch is the glided key plus an offset, each on its own ramp. The offset is
   the bend times the wheel's range, plus the unison lane's detune, and ramps over 128 frames whatever moves it. The
   glided key moves only with the glide: while a glide moves, it ramps to where the glide is over the frames the glide
   moves in each render, so the pitch follows the glide's line and arrives with it however the renders are split. From
   the MIDI CC node or a knob without smoothing an audio-rate parameter steps at the block's start, since
   a source that holds still through a block hands it no buffer (rule 2 of "Rates and smoothing"); a patch that wants a
   glide there puts a *Smooth* node after the source.
6. **Block mode.** A modulator, control or math node whose outputs feed only `block` parameters, routes or other such
   nodes is rendered once per block by the executor (`blockMode`, ADR-0005). The value it delivers is the one the
   parameter would have read at the block's last frame, so the sound is the same; only the cost changes. Block mode
   is used only where one frame is exact: a chain through a node that keeps state from its input (a *Smooth*, a
   *Sample and hold*) runs at full rate.

### Voices and visibility

* **Voice to shared.** A binding or route from a voice source to a parameter of a shared node reads the **newest
  sounding voice**, not the sum of the voices (as Serum and Vital do). Audio wires across that boundary still sum.
  The newest sounding voice is the active voice whose note started last: a releasing voice while its audio sounds (its
  outputs into shared parameters don't keep it alive, unless it has no audio path at all: then it lives while they
  still move), a stolen voice from its restart. While no voice sounds the
  source holds its last frame, on a binding and on a route alike (unlike an inactive part, ADR-0008); before any voice
  has sounded it reads 0.
* **Visibility.** The engine reports the current *effective* value of every modulated parameter of the watched
  owner's graphs (a track's, a group bus's or the master's), at status rate (30 Hz), for the newest sounding voice,
  only while a view shows them (the graph editor asks for its owner).
  The UI draws rings and modulation indicators from it.

### In the patcher

* Bindings and routes are both wires into a parameter's socket. A route shows a depth handle on the wire, and the
  property editor lists the parameter's routes. The details are the coarse proposal in I2's plan, refined in the UI review after the engine work; the first slice (the
  route list and rings) lands in I6, depth handles after the PI.
* The oscillator's pitch-CV input, its `freq` input and the filter's cutoff-CV input go (ADR-0003, I3): their work is
  a route on the oscillator's `pitch` (bound to `Note.pitch`) and on the filter's `cutoff`. The gain's `cv` stays as a
  VCA input: an audio multiplier, not a parameter.

## Options considered

* **A *Mod* node (attenuverter + add) with ramped sockets.** Cheaper, but every modulated parameter costs a node and a
  wire, there is still nothing to show on a knob, and the semantics stay "replace".
* **A separate modulation matrix (Hydrasynth-style slots).** Familiar, but it duplicates the graph and hides routes
  from the patcher.
* **Engine-level routes on the graph's own wires (chosen).** One model for panels, macros, automation and modulation,
  and it can be drawn.
* **A `via` source and curves on the route.** Deferred: `via` is a wire with two sources, awkward on the canvas, and a
  *Multiply* in front of the source does the same. No node in the PI needs curves. Both can come later as fields with
  defaults.

## Consequences

* Node implementations read parameters from per-block values or buffers, never from setters inside a block
  (ADR-0005).
* A macro (ADR-0015) is a 0..1 control node with one route to each target, each with its own depth.
* Cost: parameter evaluation moves into the engine. At block rate about 2 multiply-adds per route per block, plus a
  ramp over the block for each parameter that changed. At audio rate that per frame, plus a fast `log2` or `exp2` (`fast-math.ts`, ADR-0005 rule 7) per frame on a
  logarithmic scale. Both are cheaper than today's per-frame re-run.
* Work: the engine half is I2, with a coarse UI proposal in its plan; the first UI slice (the route list and rings)
  is I6, followed by the UI review.

## Related

ADR-0003 (meanings, polarity, pitch), ADR-0005 (parameter buffers, `smoothMs`, `bindingsOnly`), ADR-0007 (per-voice
expression), ADR-0008 (what an inactive source reads on a binding and on a route), ADR-0015 (macros); BACKLOG C7
(audio-rate sockets), C11 (control ports on module uses).
