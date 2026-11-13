---
status: active
date: 2026-11-07
note: "Iteration 3a of the engine PI (BACKLOG X1): channels and layouts. An outline; the full plan is written when I2 lands."
---
# Plan: engine PI, I3a, channels and layouts

Builds [ADR-0006](../decisions/adr/0006-channels-and-layouts.md) on I1's buffer model: N channels with a channel
layout everywhere, instruments that output the track's layout, the conversions, the per-node override, the layout
fields with mono and stereo selectable, and the node changes that follow (*Reverb* with `spread`, *Downmix*, the
sampler in stereo). The first half of the report's I3; I3b is the voices.

## Goal

* A signal has N channels and a layout; `Layout` and the channel order live in one module (`src/core/dsp/layout.ts`).
  N is compiled per wire from the sources forward; a mono chain stays mono.
* Nodes follow their `channels` policy: `lift` (the default), `mono`, or `layout` (*Pan*, *Width*, *Ping-pong*, the
  compressor's linked detector).
* `PatchNode.channels?: number` replaces `PatchNode.stereo`, counts in the library's structural signature, and is a
  structural change.
* `Instrument.render` returns the track's layout; the voice→shared boundaries carry what reaches them; *Pan*, *Width*,
  *Reverb*, *Ping-pong* and *Downmix* are allowed in instruments.
* Project `outputLayout` and track, return and group `layout` exist, mono and stereo selectable, stereo by default;
  the strip's converter slot exists (a pan or balance between equal layouts in the PI).
* *Downmix* (`downmix`) replaces *Mono sum*; *Reverb* gains `spread` and *Stereo reverb* goes; the delay gains
  `spread`; the sampler reads both channels of a stereo sample.
* The pan law and the downmix table are documented in `architecture/`.

Exit criteria: a mono patch renders identically in both channels; a lifted node with N = 4 equals four mono runs
(in a test, since the pickers stop at stereo); conversions follow the documented pan law and downmix table; *Reverb*
with `spread` matches today's *Stereo reverb* in a listening check; O2's "stereo instruments".

## Inventory (to complete when I2 lands)

I1's pool and plan (channel counts per slot), `stereo.ts`'s remains, the `insertOnly` nodes (ten:
`track-in`, `mono-sum`, `width`, `ping-pong`, `track-audio`, `stereo-reverb`, `return-in`, `pan`, `send`,
`track-out`), `pan.node.ts` (cos/sin) and `channel-strip.ts` (√2-scaled), `stereo-bus.ts`, `audio-board.ts`,
`audio-taps.ts`, the meters, `library/clips.ts` and `preset/assets.ts` (the signature with `stereo`), `sanitize-*`
for the new fields, the worklet's output node options (`src/audio/audio-host.ts`), `bounce.ts` (stereo out), the
examples' uses of *Mono sum* and *Stereo reverb* (Low Light's returns), BACKLOG E5.

## Design

* **Layouts.** `Layout` as ADR-0006 rule 1 lists; `channelOrder(layout)`; the downmix table for mono, stereo, quad
  and 5.1 from Web Audio's rules, extended for 7.1 and 7.1.4; the pan law with its two normalizations. Only mono and
  stereo are reachable from the UI; the rest exist in types and tests.
* **Compile.** The plan computes N per slot from the sources, honours `PatchNode.channels`, inserts the documented
  downmix where a wider signal meets an end, and marks it for the patcher.
* **Nodes.** `channels` declared on every node (I1 declared what the old engine did: `mono` on sources, modulators, math and the plain reverb, `lift` on filter, comb, delay, compressor, EQ and gain, `layout` on *Track in*, pan, width, the stereo reverb, ping-pong and mono sum; here each gets what it should be: the reverb and the delay lifted with `spread`, the compressor a linked `layout` node);
  `NodeSetup.channels` and `layout` filled for `layout` nodes; *Reverb* lifted with per-channel delay offsets under
  `spread`; the delay the same; *Downmix* as a new type with the table; the sampler's stereo read; *Stereo reverb* and
  *Mono sum* removed (ADR-0014).
* **Fields.** `Project.outputLayout`, `Track.layout`, `ReturnTrack.layout`, `GroupBus.layout`, defaults stereo,
  sanitized to mono or stereo; the strip gets a converter slot chosen from the two layouts (pan or balance for now).
* **Device.** The worklet asks for `outputLayout`'s channel count with `channelInterpretation: 'discrete'` and falls
  back to a stereo downmix below `maxChannelCount`; in the PI that is two channels, as today.
* **Coarse UI proposal.** The node's property editor gets a *Channels* row (Auto, 1, 2); the track header's settings
  and the project settings get a *Layout* picker showing Mono and Stereo, the others greyed with "later"; the patcher
  marks an implicit downmix on the wire. Refined in the UI review.

## Steps (sketch)

1. `layout.ts`, the tables, their tests.
2. Channel counts per slot in the plan; the override replacing `stereo`; the signature; the examples' `stereo` flags
   rewritten in the DSL.
3. Instruments output the layout; the boundary sums; `Instrument.render` and the insert hand-off; the lifted
   `layout` nodes.
4. *Reverb* with `spread`, the delay's `spread`, *Downmix*, the sampler's stereo read; the removals; the examples'
   returns rebuilt on them.
5. The fields, their sanitizing, the strip converter slot, the device request, the bounce.
6. The UI rows and pickers; docs (`architecture/mixing-and-routing.md`'s pan and downmix sections); baselines; the
   references retaken (ADR-0012 rule 8) after a listening check.

## Behavior changes

Instruments can be stereo inside; a mono patch sounds the same in both channels; *Stereo reverb* and *Mono sum* are
gone, with *Reverb* (`spread`) and *Downmix* in their place; the audio-track mono chain stays mono through
`channels: 1` on its *Track in*.

## Verification

The exit criteria above; the golden harness after step 6; `stereo-nodes.test.ts`, `fx-stereo.test.ts`,
`stereo-audio-track.test.ts` and the bounce's stereo cases rewritten for the layout model; the smoke groups `pulse`
and `timeline` (track headers), and the audio specs.

## Decisions to sign off (open until the full plan)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | *Width* | Stays a `layout` node of its own | Folded into *Pan* as a mode |
| 2 | `spread` on the lifted reverb and delay | A 0..1 parameter, 0 by default, offsets up to 10% of the tank's or line's length | A boolean |
| 3 | The implicit downmix at an end | Allowed and marked, so a patch always plays | Refused until a converter is placed |
| 4 | The strip converter in the PI | The slot exists and holds today's pan or balance; no surround choices | Fields only, no slot |

## Changes made while implementing

(none yet)
