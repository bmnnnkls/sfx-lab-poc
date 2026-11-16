---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0006: Channels: N channels with a layout, everywhere

## Context

* Today a signal is either mono or stereo:
  * "Instruments are mono; stereo starts in the insert graph" ([mixing-and-routing](../../architecture/mixing-and-routing.md));
  * `Instrument.render` returns one mono buffer, and the voice→shared boundaries are mono;
  * a stereo node is two mono copies (`channels: 'lift'`, `PatchNode.stereo`); a *Track in* that is not stereo averages
    a stereo input, which is how an audio track's insert chain stays mono;
  * ten nodes are `insertOnly`, among them *Pan*, *Width*, *Stereo reverb*, *Ping-pong* and *Mono sum*;
  * there are two pan normalizations: the *Pan* node is cos/sin (−3 dB per side at centre,
    `src/core/dsp/nodes/pan.node.ts`); the strip is the same curve scaled by √2, so the centre passes at unity and an
    untouched pan is bit-transparent (`src/core/engine/channel-strip.ts`);
  * *Stereo reverb* is the mono Freeverb with a longer right tank (`stereo-reverb.node.ts`): a lifted reverb with
    decorrelation, as a separate node.
* The flagship needs **stereo inside the voice**: unison spread, per-voice pan, stereo oscillators, per-voice stereo
  effects ([flagship report §4](../../active/REPORT-flagship-synth.md#4-the-proposal-what-the-flagship-is)).
* The door to **spatial sound** (quad, 5.1, 7.1.4, ambisonics, binaural) should stay open without building it now.
  Research (2026-11-06) gives the cheap-now, expensive-later choices: buffers carry N channels and a layout tag, not
  a stereo flag (4 is quad or first-order ambisonics; 6 is 5.1 or not); channels and voices stay separate concepts
  (Max MC and VCV reuse one cable for both, and users pay for it); each node declares how it handles N channels;
  most spatial work places mono or stereo sources with a panner or encoder on the track, but per-voice placement needs
  instruments that output N channels; browsers are the weak link for multichannel output (device support differs by
  browser and OS; offline rendering of any N works); a cap of 16 covers 7.1.4 (12) and third-order ambisonics (16).

## Decision

1. **A signal has N channels (1 ≤ N ≤ 16) and a channel layout**: `mono`, `stereo`, `quad`, `5.1`, `7.1`, `7.1.4`,
   `ambix(order)` (ACN order, SN3D) or `discrete(N)`. Buffers are planar. N and the layout are fixed when the graph is
   compiled; a change rebuilds the graph (ADR-0010). An `audio` port carries the channels that reach it (ADR-0003).
2. **Nodes declare a channel policy** (`channels`, ADR-0005):
   * `mono`: one channel; the engine downmixes what arrives by the table below;
   * `lift`: one state per channel, run N times, as stereo works today; the default;
   * `layout`: the node understands the channel layout and declares what it accepts and produces: panners, encoders,
     decoders, *Width*, *Ping-pong*, a compressor with a linked detector.

   Reverbs and delays are `lift`, with a `spread` parameter that decorrelates the channels (slightly different delay
   lengths per channel). *Stereo reverb* merges into *Reverb* that way (`spread` on; BACKLOG E5 closes).
3. **Conversions are visible, never silent.**
   * Mono into an N-channel input is heard in every channel, as mono into stereo is today. A narrower signal that is
     not mono into a wider input follows the table's discrete rule (stereo into four channels is L, R, 0, 0). A
     parameter socket hears the downmix of a wider signal, as a narrower input does.
   * Every other change of layout goes through a converter node: *Pan* (mono or stereo to a layout), *Downmix* (type
     `downmix`, replacing *Mono sum*), and later *Encode* and *Decode*.
   * **One pan curve, two normalizations**, as now: placing a mono source (the *Pan* node) is constant power at −3 dB
     per side at centre; a balance (the strip's pan, and *Pan* on a stereo input) is the same cos/sin curve scaled to
     unity at centre. **One downmix table** (Web Audio's "speakers" rules for mono, stereo, quad and 5.1, extended by
     this project for 7.1 and 7.1.4, which Web Audio doesn't define). Both are documented in `architecture/`; changing them later changes existing mixes.
4. **Instruments output the track's layout**, like any other graph.
   * **A layout is the width a graph's end must have**: *Track out*, the channel strip, the master. Wires inside a
     graph carry what their sources make. Mono passes through the instrument's `Output` and the insert graph's *Track
     in* as mono, and is heard in every channel only where an end needs N channels. A wider signal than the end's
     layout needs a converter node; until one is placed the documented downmix applies and the patcher marks it.
   * The voice→shared boundaries carry what reaches them: a `sum` boundary the channels of its source, a `newest`
     boundary (it feeds a parameter table) one channel, a wider voice output reaching it through the downmix table.
     A part can be sent to its own channel of the track (a kick
     left, a snare right) with *Pan* or a channel router.
   * *Pan*, *Width*, *Reverb*, *Ping-pong* and *Downmix* are allowed in instruments. *Send*, *Track in*, *Track out*,
     *Return in* (and its *Group in* and *Master in* twins) and *Track audio* stay insert-only.
   * Per-voice spatial placement (later) is a per-voice position feeding a per-voice panner or encoder.
5. **Layouts at three levels**, all modelled in the PI, with only `mono` and `stereo` selectable until spatial nodes
   exist:
   * **Project `outputLayout`** (default `stereo`) is the master bus's layout and the device output's channel count.
     The worklet node is built with that many output channels, and the request to the device is made on
     `context.destination` (`channelCount` set to the layout's count, `channelCountMode: 'explicit'`,
     `channelInterpretation: 'discrete'`: those attributes govern how a node mixes what arrives at its input, so they
     belong on the destination, not on the worklet node); it falls back to a stereo downmix when
     `destination.maxChannelCount` is lower, and the status says so. In the PI only
     stereo can be chosen, so the request asks for two channels and the bounce writes stereo, as today.
   * **Track `layout`** (default `stereo`, as in Reaper's per-track channel count) is the width of the track's insert
     graph, its *Track out* and its channel strip. Returns and group buses have one too.
   * **Where layouts meet** (a track into a bus or the master, a send into a return), the channel strip's panner is
     the converter: same layout, a pan or balance; mono or stereo into a speaker layout, a surround pan; into
     ambisonics, an encode; wider into narrower, the documented downmix. It is chosen from the two layouts, shown on
     the strip, and its position is automatable like today's pan. A mono track into a stereo destination is panned on
     the strip's curve, unity in both channels at centre, as a mono patch on a stereo track always sounded.
6. **Mono stays cheap.** Channel counts are worked out per wire when the graph is compiled, from the sources forward. A
   node runs with N channels only when an N-channel signal reaches it, or the user sets it; a mono chain inside a
   stereo or 7.1.4 track stays mono. Buffers are allocated at the compiled N, not at 16.
   * A node in a patch has a **channel override**, `PatchNode.channels?: number`: absent means `auto` (what reaches
     it); a number fixes the count, where 1 downmixes by the table. It replaces `PatchNode.stereo` and is a structural
     change (ADR-0010).
   * **Which nodes take it:** the `lift` nodes (*Reverb* among them), *Track in*, the sampler and the compressor; not
     converters (*Pan*, *Downmix*: their output is their own layout), graph starts and ends (*Return in*, *Group in*,
     *Master in*, *Track out*, *Output*: they have the width their owner's layout gives or take what reaches them), or
     `mono` nodes, which have one channel whatever is set.
   * **The library's structural signature** (`src/core/library/clips.ts`, `src/core/preset/assets.ts`) keeps the old
     `stereo` key for auto and 2, and adds the count only for another value, until the library's catalog and bundle
     are next bumped (I6), which signs `channels` under its own key. Every signature and link of earlier content holds.
7. **Channel order is defined in one place.** The internal order per layout lives in one module; export and the device
   edge map from it.

## Options considered

* **A stereo boolean.** Enough for the flagship, but a second contract change for any spatial work.
* **Fully spatial now** (bus formats, encoders, decoders, binaural). No current need, and the browsers' device support
  is uncertain.
* **Instruments capped at mono or stereo.** It contradicts per-voice placement and makes instruments the one graph with
  a different rule.
* **N channels with a layout in the contract, everywhere, spatial nodes deferred (chosen).** The cost now is roughly
  that of the stereo-only version: the generalization is in types and lifting, not in new DSP.

## Consequences

* The instrument→insert hand-off changes type; the bounce, audio taps, *Track audio* sidechains and the meters already
  handle stereo after the insert graph.
* Tests: a mono patch renders identically in both channels; a lifted node with N = 4 equals four mono runs;
  conversions follow the documented pan law and downmix table; *Reverb* with `spread` matches today's *Stereo reverb*
  within a listening check.
* **Deferred** (each a later ADR when wanted): layouts beyond stereo in the pickers, surround panning and ambisonic
  encoders and decoders on the strip, binaural monitoring (HRTF/SOFA), VBAP, object positions and their automation,
  meters per channel for N > 2, and multichannel WAV export (`WAVE_FORMAT_EXTENSIBLE`: a channel mask for speaker
  layouts, mask 0 for ambisonics with the order documented). The fields, their validation and the strip-converter slot
  exist after the PI. A 30-minute browser test page (read `maxChannelCount`, open 6- and 8-channel destinations, an
  8-output worklet node, an offline render) comes before any of them.

## Related

ADR-0003 (one `audio` transport), ADR-0005 (`channels`, `NodeSetup`), ADR-0007 (unison spread), ADR-0010 (rebuild on
a layout or override change); decision 6.
