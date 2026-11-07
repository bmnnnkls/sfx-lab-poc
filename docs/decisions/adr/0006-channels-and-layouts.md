---
status: guideline
date: 2026-11-07
deciders: project owner
supersedes: "decision 6, the clause 'instruments stay mono'"
---
# ADR-0006: Channels: N channels with a layout, everywhere

## Context

* Today a signal is either mono or stereo:
  * "Instruments are mono; stereo starts in the insert graph" ([mixing-and-routing](../../architecture/mixing-and-routing.md));
  * `Instrument.render` returns one mono buffer, and the voice→shared boundaries are mono;
  * a stereo node is two mono copies (`stereoCapable`, `PatchNode.stereo`); a *Track in* that is not stereo averages
    a stereo input, which is how an audio track's insert chain stays mono;
  * ten nodes are `insertOnly`, among them *Pan*, *Width*, *Stereo reverb*, *Ping-pong* and *Mono sum*;
  * there are two pan curves: the *Pan* node is cos/sin (−3 dB per side at centre, `pan.node.ts`); the strip is the
    same curve scaled by √2, so the centre passes at unity and an untouched pan is bit-transparent
    (`channel-strip.ts`).
* The flagship needs **stereo inside the voice**: unison spread, per-voice pan, stereo oscillators, per-voice stereo
  effects ([flagship report §4](../../active/REPORT-flagship-synth.md#4-the-proposal-what-the-flagship-is)).
* The project owner wants to keep the door open for **spatial sound** (quad, 5.1, 7.1.4, ambisonics, binaural) without
  building it now. Research (2026-11-06, summarized below) gives the cheap-now, expensive-later choices:
  * **Buffers should carry N channels and a layout tag, not a stereo flag.** N alone is ambiguous: 4 is quad or
    first-order ambisonics; 6 is 5.1 or not.
  * **Channels and voices must stay separate concepts.** Max MC and VCV reuse one cable for both, and users pay for
    it.
  * **Each node declares how it handles N channels.** It is lifted per channel (Max's MC wrapper, SuperCollider's
    multichannel expansion), or it understands the layout (panners, decoders, downmixers).
  * **Most spatial work places mono or stereo sources** with a panner or encoder on the track (IEM, Envelop for Live,
    Spat, Atmos objects). But a per-voice position can only be heard if each voice is panned or encoded before the
    voices are summed, so per-voice placement needs instruments that output N channels.
  * **Browsers are the weak link for multichannel output.** It depends on browser, OS and device: Firefox fixed macOS
    channel selection only in 128; Chrome on Windows and Safari are unverified. Offline rendering of any N works.
    Web Audio's built-in panner is mono or stereo in, stereo out, so a worklet panner is needed anyway. Resonance Audio
    was archived in April 2026.
  * **A capped N** (16 covers 7.1.4 = 12 and third-order ambisonics = 16) keeps buffers preallocated.

## Decision

1. **A signal has N channels (1 ≤ N ≤ 16) and a layout.**
   * Layouts:
     * `mono`
     * `stereo`
     * `quad`
     * `5.1`
     * `7.1`
     * `7.1.4`
     * `ambix(order)` (ACN order, SN3D)
     * `discrete(N)`
   * Buffers are planar. N and the layout are fixed when the graph is compiled; a change rebuilds the graph
     (ADR-0010).
   * There is no `stereo` port kind: an `audio` port carries the channels that reach it (ADR-0003).
2. **Nodes declare a channel policy** (`channels`, ADR-0005):
   * `mono` sums or refuses;
   * `lift` runs one state per channel, as stereo works today;
   * `layout` understands the layout and declares what it accepts and produces.

   Reverbs and delays are `lift` by default, with a per-channel decorrelation option. A compressor is `layout`, so
   its detector is linked.
3. **Conversions are visible, never silent.**
   * Mono into an N-channel input is heard in every channel, as mono into stereo is today.
   * Every other change of layout goes through a converter node: *Pan* (mono or stereo to a layout), *Downmix* (today's
     *Mono sum*, generalized), and later *Encode* and *Decode*.
   * **One pan curve, two normalizations**, as now: placing a mono source (the *Pan* node) is constant power at −3 dB
     per side at centre; a balance (the strip's pan, and *Pan* on a stereo input) is the same cos/sin curve scaled to
     unity at centre. **One downmix table** (Web Audio's "speakers" rules for mono, stereo, quad and 5.1, extended in
     the spec for 7.1 and 7.1.4). Both are documented. Changing them later would change existing mixes.
4. **Instruments output the track's layout**, like any other graph.
   * **A layout is the width a graph's end must have**: *Track out*, the channel strip, the master. Wires inside a
     graph carry what their sources make. Mono passes through the instrument's `Output` and the insert graph's *Track
     in* as mono, and is heard in every channel only where an end needs N channels. A wider signal than the end's
     layout needs a converter node; until one is placed the documented downmix applies and the patcher marks it.
   * The voice→shared boundaries carry what reaches them. A part can be sent to its own channel of the track (a kick
     left, a snare right) with *Pan* or a channel router.
   * *Pan*, *Width*, *Stereo reverb*, *Ping-pong* and *Downmix* lose `insertOnly`, so instruments can have stereo
     effects built in. *Send*, *Track in*, *Track out*, *Return in* and *Track audio* stay insert-only.
   * Per-voice spatial placement (later) is a per-voice position (ADR-0007) feeding a per-voice panner or encoder.
5. **Layouts at three levels**, all modelled in this PI, but only `mono` and `stereo` selectable until spatial nodes
   exist:
   * **Project `outputLayout`** (default `stereo`) is the master bus's layout and **the device output's channel
     count**. The worklet asks for that many channels (`channelInterpretation: 'discrete'`, `channelCountMode:
     'explicit'`), and falls back to a stereo downmix when `destination.maxChannelCount` is lower; the status says so.
     A monitoring renderer (stereo downmix, later binaural) can sit after the master. In the PI only stereo can be
     chosen, so the request asks for two channels and the bounce writes stereo, as today.
   * **Track `layout`** (default `stereo`, as in Reaper's per-track channel count) is the width of the track's insert
     graph, its *Track out* and its channel strip. Returns and group buses have one too.
   * **Where layouts meet** (a track into a bus or the master, a send into a return), the **channel strip's panner is
     the converter**:
     * same layout: pan or balance;
     * mono or stereo into a speaker layout: a surround pan;
     * into ambisonics: an encode;
     * wider into narrower: the documented downmix.

     It is chosen from the two layouts, shown on the strip, and its position is automatable like today's pan.
6. **Mono stays cheap.** Channel counts are worked out per wire when the graph is compiled, from the sources forward.
   A node runs with N channels only when an N-channel signal reaches it, or the user sets it; a mono chain inside a
   stereo or 7.1.4 track stays mono. Buffers are allocated at the compiled N, not at 16. The default track layout is
   `stereo`, so inserts can widen a mono instrument.
   * A node in a patch has a **channel override**: `auto` (what reaches it, the default) or a fixed count, where 1
     sums by the downmix table. It replaces `PatchNode.stereo`.
7. **Channel order is defined in one place.** The internal order per layout lives in one module; export and the
   device edge map from it.

## Options considered

* **A stereo boolean (the first draft of this ADR).** It is enough for the flagship, but a second contract change
  would be needed for any spatial work.
* **Fully spatial now** (bus formats, encoders, decoders, binaural). There is no current need, and the browsers'
  device support is uncertain.
* **Instruments capped at mono or stereo** (an earlier version of this ADR). It contradicts per-voice placement and
  makes instruments the one graph with a different rule.
* **N channels with a layout in the contract, everywhere, and the spatial nodes deferred (chosen).**
  The cost now is roughly that of the stereo-only version: the generalization is in types and lifting, not in new
  DSP.

## Consequences

* Breaking (ADR-0002):
  * Old instruments are mono patches and play the same in both channels, as they effectively did through the strip.
  * `PatchNode.stereo` becomes the channel override, a straightforward rewrite: a *Track in* without `stereo` gets 1,
    so an audio track's mono chain stays mono; every other node gets `auto`.
* The bounce, audio taps, *Track audio* sidechains and the meters already handle stereo after the insert graph. The
  instrument→insert hand-off changes type.
* Tests:
  * a mono patch renders identically in both channels;
  * a lifted node with N = 4 equals four mono runs;
  * conversions follow the documented pan law and downmix table.
* **Deferred** (each a later ADR when wanted): layouts beyond stereo in the pickers, surround panning and ambisonic
  encoders and decoders on the strip, binaural monitoring (HRTF/SOFA), VBAP, object positions and their automation,
  meters per channel for N > 2, and multichannel WAV export (`WAVE_FORMAT_EXTENSIBLE`: a channel mask for speaker
  layouts, mask 0 for ambisonics with the order documented). The fields, their persistence and validation, and the
  strip-converter slot exist after the PI.
  A 30-minute browser test page (read `maxChannelCount`, open 6- and 8-channel destinations, an 8-output worklet node,
  an offline render) should come before any of them.

## Changes

* 2026-11-07, review of ADR-0003: instruments output the track's layout (not capped at stereo); no `stereo` port kind;
  channel counts per wire; default track layout `stereo`.
* 2026-11-07, review: two pan normalizations documented as the code has them; a layout is the width at a graph's
  ends, and mono is carried as mono inside; a per-node channel override replaces `PatchNode.stereo`; *Mono sum*
  becomes *Downmix* and, with the four stereo nodes, is allowed in instruments; the PI requests and bounces stereo
  only; multichannel export and per-channel meters deferred.

## Related

ADR-0005 (`channels`), ADR-0007 (per-voice position), ADR-0010 (rebuild on a layout change); decision 6.
