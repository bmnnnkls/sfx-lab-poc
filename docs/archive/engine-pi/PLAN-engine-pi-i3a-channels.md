---
status: done
date: 2026-11-16
shipped_in: architecture/mixing-and-routing.md
note: "Done 2026-11-16 on feat/engine-pi (last commit 0abc57c; landed 2026-11-16; not merged to main, which happens once at the PI's end). Iteration 3a of the engine PI (BACKLOG X1): channels and layouts. N channels counted per wire, PatchNode.channels in place of stereo, instruments outputting what their patch makes, layouts on tracks, returns and group buses with the strip as the converter, Reverb and the delay with spread, Downmix, the linked compressor, the sampler in stereo. 10 renders changed (the Hall returns), accepted by ear, and the references retaken. Numbers in reference/baselines.md and measurements/engine-pi-i3a/."
---
# Plan: engine PI, I3a, channels and layouts

Builds [ADR-0006](../../decisions/adr/0006-channels-and-layouts.md) on I1's buffer model and I2's executor: N channels
with a channel layout everywhere, instruments that output what their patch makes, the conversions with one pan curve
and one downmix table, the per-node channel override in place of `PatchNode.stereo`, the layout fields with mono and
stereo selectable, and the nodes that follow (*Reverb* and the delay with `spread`, *Downmix*, *Pan* on a stereo input,
the compressor's linked detector, the sampler in stereo). The first half of the report's I3; I3b is the voices.

## Goal

When I3a is done:

* A signal has N channels (1 to 16) and a layout. `Layout`, the channel order, the downmix table and the pan curve live
  in one module (`src/core/dsp/layout.ts`); the Pan node, the strip, the plan and the device edge use it.
* The plan works out N per wire from the sources forward, honouring `PatchNode.channels`. A mono chain stays mono, and
  buffers are allocated at the compiled N. A `lift` node runs one instance per channel at any N; a `mono` node hears
  the table's downmix of what reaches it; a `layout` node declares what it takes and makes.
* `PatchNode.channels?: number` replaces `PatchNode.stereo`: absent is auto, a number fixes the count, 1 downmixes.
* `Instrument.render` returns what its patch makes: a mono patch gives one channel, as today, heard in every channel
  only at an end. The voice → shared boundaries carry the channels that reach them. *Pan*, *Width*, *Reverb*,
  *Ping-pong* and *Downmix* are allowed in instruments.
* Project `outputLayout` (stereo only in the PI) and track, return and group `layout` (mono or stereo, stereo by default)
  exist; a layout is the width of the graph's end (*Track out*, *Return in*'s graph, the strip). The strip's panner is
  the converter slot, holding today's pan and balance.
* *Downmix* replaces *Mono sum*; *Reverb* is lifted with `spread` and *Stereo reverb* goes (BACKLOG E5 closes); the delay
  gains `spread`; *Pan* on a stereo input is a balance; the compressor's detector is linked across channels; the
  sampler plays both channels of a stereo sample.
* The pan law and the downmix table are documented in `architecture/mixing-and-routing.md`.

Exit criteria (the report's I3 row, its channel half, and ADR-0006's tests): a mono patch renders identically in both
channels, and every shipped graph renders bit for bit as at I2 except the three returns that used *Stereo reverb*; a
lifted node with N = 4 equals four mono runs; the conversions follow the documented pan curve and downmix table;
*Reverb* with `spread` stands in for *Stereo reverb* in the owner's listening check; O2's "stereo instruments" (a voice
with a *Pan* inside plays stereo through the track); the allocation probe as I2 left it; no scene and no preset more
than 10% slower than I2's baseline without a note.

Not I3a's work: the voices (`VoiceSettings`, unison spread, stealing, 32 voices), `pitch` and tuning (I3b); layouts
beyond stereo in the pickers, surround panning, ambisonics, binaural, multichannel export (deferred by ADR-0006);
meters per channel; a channel router node.

## Inventory

**The channel model I1 left** (`src/core/instrument/`, `src/core/dsp/`). `Layout = 'mono' | 'stereo'`
(`dsp/layout.ts`, five lines) and `hasStereoToggle` (`dsp/stereo.ts`) are all there is of layouts: no channel order,
no downmix table, nothing for N above 2. `PortSpec.channels?: 1 | 2`, `ChannelPolicy = 'mono' | 'lift' | 'layout'`
(default `lift`), `NodeSetup.channels` and `layout`. The pool's `PlanBuffer.channels` is `1 | 2`, each buffer
`channels × 128` frames, planar, one `ArrayBuffer` per graph; `channel()` clamps to the last channel, so a mono buffer
asked for channel 1 gives channel 0 (`pool.ts`). `compileStage` (`plan.ts` ~302–424): a node is lifted only when
`node.stereo === true` and its policy is `lift`; an undeclared port has 2 channels on a lifted or wide `layout` node, 1
otherwise; an input whose single source matches its count is read in place, anything else gets a `PlanSum`; a lifted
node gets two setups. The executor (`executor.ts`) makes one instance per setup, gives each a channel's view of a
2-channel port and shares a 1-channel one (so the compressor's declared 1-channel `gr` is written by both, the last
wins), keys its view cache `index * 2 + channel`, and `runSum` adds channel by channel through the clamping view: mono
into stereo is heard in both, **stereo into a mono input gives its first channel** (no node can be wired so today:
`canConnect` refuses a stereo output into a mono input, `node-shape.ts` wire kinds `signal`/`stereo`). Boundaries
(`sum` and `newest`), `voiceSum` and `mix` are mono; `GraphPlan.out` is 2 channels.

**Policies today.** `lift`: comb, compressor (`gr` declared 1), delay, eq, filter (`cutoff` declared 1), gain (`cv`
declared 1). `mono`: the sources (oscillator, noise, sampler, geiger, note), modulators, controls, indicators, analysis
nodes, every math rule, **reverb**, and *Output*. `layout`: pan (1 in, 2 out), width, monoSum (2 in, 1 out),
stereoReverb, pingPong (2 in, 2 out), trackIn (its output undeclared, following `stereo`), trackOut (2 in),
returnIn/masterIn/groupIn (2 out), send (2 in), trackAudio (2 out). `insertOnly`: those twelve layout types (ten files).
`hasStereoToggle`: comb, compressor, delay, eq, filter, gain and trackIn. `shared`: compressor, delay, eq, reverb,
stereoReverb, pingPong.

**Instrument and mix** (`instrument.ts`, `fx-graph.ts`, `src/core/engine/`). `Instrument.render` returns the mono `mix`
(voice sinks read channel 0 only); `TrackRuntime.mixInto` hands it to the insert graph as a one-channel input, writes the
before and after taps, then the strip. *Track in* copies a mono input or averages a stereo one when its output is mono.
`FxGraph.process` adds every sink into left and right (mono into both), sanitizes and returns two channels.
`ChannelStrip.mixInto` reads `signal[0]` and `signal[1]` with no mono fallback; its pan is `volume · (pan === 0 ? 1 :
√2·cos θ / √2·sin θ)`, θ = (pan + 1)·π/4, a balance, bit-transparent at 0; sends are post-fader, unpanned, two
channels. `AudioBoard` (returns, group buses) keeps two-channel slots and widens mono; `StereoBus` runs on a two-channel
fallback; the master's input is two channels; `Engine.render(left, right)` soft-clips each. Taps are two channels; a
peak is one number. The bounce returns `{ left, right }` and writes stereo WAV. The worklet node is
`outputChannelCount: [2]` with no `channelCount`, `channelCountMode` or `channelInterpretation`, and never reads
`maxChannelCount` (`src/audio/audio-host.ts`). Audio tracks: a new one gets a stereo *Track in*
(`NEW_AUDIO_TRACK_STEREO`); `trackInIsStereo` picks the scratch's width; the pre-effects tap is the average.

**The nodes the plan changes.** *Reverb* (`reverb.node.ts`, `reverb-tank.ts`): Freeverb, eight combs and four
allpasses tuned in samples at 44.1 kHz; `ReverbTank(sampleRate, spread = 0)` lengthens every line by `spread`, and
`reverbTailSeconds` takes it. *Stereo reverb* is two tanks, the right one `STEREO_SPREAD` = 23 samples longer, both fed
the mono sum `(L + R) · 0.5` through one predelay, the dry per channel. *Delay*: one line of 8 s, a `DelayTap`
crossfading 20 ms on a time change; *Ping-pong* sums its input into the left line and crosses the feedback. *Pan*:
θ = (pan + 1)·π/4, L = cos θ, R = sin θ, −3 dB at centre, its gains sampled per 16-frame stretch under a buffer.
*Width*: mid and side, side × width. *Mono sum*: `(L + R) · 0.5`. *Compressor*: a detector from `in` or `sidechain`,
averaging two channels when an instance sees two (only a unit test does; lifted in the engine, each channel has its
own detector). *Sampler*: `mono` policy, reads `monoAt` (the stereo average, bit-equal to the old `toMono`);
`channelAt` exists and the audio clips use it.

**The field.** `PatchNode.stereo?: boolean` (`patch/types.ts`). Set by `setNodeStereo` (`patch/edit.ts`, dropping wires
that no longer fit), `createDefaultFxGraph(stereo)` and `trackInIsStereo` (`patch/default-fx-graph.ts`),
`NEW_AUDIO_TRACK_STEREO`; kept by `sanitize-patch.ts` only where `hasStereoToggle`, silently dropped elsewhere; copied by
spread in `flatten.ts`, `node-copy.ts`, `library/assets.ts`. Signed: `assetSignature` (`preset/assets.ts`, key
`stereo: n.stereo ?? false`; `linkShape` hashes it, so a change breaks every library link), `graphShape`
(`library/clips.ts`, a boolean in slot 1 of `[type, stereo, bypassed, config]`), `structureOf` (`sync/diff-project.ts`,
a change rebuilds), `canonicalPortableSignature` (`persistence/signature-migration.ts`, which requires slot 1 to be a
boolean). The DSL: `NodeSpec.stereo?: true` (`examples/builder.ts`). The patcher: the **Stereo** checkbox
(`PropertyEditor.tsx` ~175), the card's stereo tag (`NodeView.tsx`), `soundShape(definition, stereo)` and the
`stereo` wire kind (`node-shape.ts`), `group-module.ts`'s port-kind check. Fixtures carry `"stereo": false` in
signatures (`v16-library`, `v16-presets`, `v16-library-link`) and `"stereo": true` on a node (`v16-sample-markers`).

**The content.** 17 `stereo: true` (Low Light's room, echo, hall and master filters and VCA, the Kick-duck module's VCA;
Glass Rain's hall, echo and master; the Starters' synced delay and low cut), all in insert, return or master graphs; no
instrument patch and no *Track in* sets it. Three *Stereo reverb* (Low Light's Room and Hall returns, Glass Rain's Hall)
and three *Mono sum* (both masters' meter feeds, the Kick-duck module's `trackAudio → monoSum → follower`). No example,
Factory item or reference render uses the sampler, the compressor or a plain *Reverb*. The Factory reuses the returns
and masters (`factory/content.ts`).

**Project fields.** `TrackBase`, `ReturnTrack`, `MasterBus` ("in stereo"), `GroupBus` and `Project` have no layout
field (`project/types.ts`); `sanitize-project.ts` writes a mix field only when it differs from its default
(`bendRange`'s precedent), `sanitize-groups.ts` drops unknown fields. Fields are added under v16 without a bump
(`reference/formats-and-versions.md`; ADR-0002 rule 2; decision 4). The library's catalog and bundle stay at 2 until I6
(decision 221); stored catalogs aren't re-validated on read, a bundle import re-sanitizes every revision and refuses a
changed signature.

**UI.** The node's Stereo checkbox sits in `PropertyEditor`'s `.switches` row, a `<select>` precedent below it
(Display). A track has no settings menu; the only per-track setting control is the Voices `<select>` in
`GraphEditor.tsx`'s toolbar; mixer strips are `ChannelStrip.tsx`, `BusStrip.tsx`, `MasterStrip.tsx`. There is no
project-settings view. The instrument picker hides `insertOnly` types (`GraphEditor.tsx` ~93).

**Tests that pin channels.** `stereo-nodes.test.ts` (pan, width, mono sum, stereo reverb, ping-pong, *Track in*),
`fx-stereo.test.ts`, `stereo-audio-track.test.ts`, `plan.test.ts` (boundaries mono, layout nodes), `executor.test.ts`
(lifted views, the compressor's `gr`), `patch/stereo.test.ts`, `effects-tails.test.ts`, `tail.test.ts`, `bounce.test.ts`
(pan and normalize), `mixer.test.ts`, `track-fx.test.ts`, `master.test.ts`, `sends.test.ts`, `group-bus.test.ts`,
`track-audio.test.ts` (*Mono sum*), `compressor.node.test.ts` (the averaged detector), `sampler.node.test.ts` (two
sha256 over a stereo bank), `sample/channels.test.ts`, `project-file.test.ts` and `diff-project.test.ts` (the toggle),
`signature-migration.test.ts` (slot 1 a boolean), and the fixtures and suites naming `stereoReverb`.

## Design

### Layouts (`dsp/layout.ts`)

`Layout` is `'mono' | 'stereo' | 'quad' | '5.1' | '7.1' | '7.1.4' | { ambix: order } | { discrete: n }` (ADR-0006 rule
1), `channelsOf(layout)` (1, 2, 4, 6, 8, 12, (order + 1)², n; at most 16) and `channelOrder(layout)` (the internal
order: L R; L R SL SR; L R C LFE SL SR; 7.1 adds SBL SBR; 7.1.4 adds TFL TFR TBL TBR; ambix in ACN order), from which
export and the device edge will map. **The downmix table** is Web Audio's "speakers" rules for mono, stereo, quad and 5.1
into each other, extended for 7.1 and 7.1.4 into the four as the spec's matrix extends (the back pair folded into the
sides at √½, the heights into their floor pair at √½); `discrete` and `ambix` keep the first channels and drop or zero
the rest (Web Audio's discrete rule). Stereo into mono is `0.5 · (L + R)`, computed as *Mono sum* and *Track in*
compute it today, so the rewrite of those two is bit for bit. **The pan curve**, θ = (pan + 1)·π/4: `placeGains`
(cos θ, sin θ: a mono source placed at constant power, −3 dB per side at centre) and `balanceGains` (√2·cos θ, √2·sin θ,
exactly 1 at pan 0: a stereo source balanced), written so that the Pan node and the strip give their current bits.
**A wire carries a count, not a layout.** `layoutOf(n)` is the layout a bare count stands for: `mono` at 1, `stereo` at
2, `discrete(n)` above (four channels are not taken for quad: they could as well be first-order ambisonics), until a
spatial node declares another. Only mono and stereo are reachable from the UI; the other layouts are types, tables and
tests.

### Channels per wire (`plan.ts`, `executor.ts`, `pool.ts`)

One pure function, `channelCounts(patch, definitions, ends, samples)` (in `src/core/patch/`, used by the plan and by the
patcher), works out every output port's N from the sources forward: a source makes what its definition says (1 for the
mono sources; the sampler, its sample's played count, below); a `lift` node makes the widest of what reaches its audio
inputs; a `mono` node makes 1; a `layout` node makes what it declares, its undeclared ports following its input; a
node's `channels` override fixes its count. An input that hears several sources hears the widest. N is capped at 16.
`samples` is the project's `SampleInfo` by id: `PlanSettings` carries it to the two compilers, and the patcher passes
the project's.

* **Wider into narrower** inside a graph (a stereo output into a `mono` node, or a node fixed at 1): the plan's
  `PlanSum` for that input is the table's downmix from `layoutOf` the count, instead of today's first channel: the
  average for stereo, the first channels for a count above 2 (the discrete rule). The patcher marks the wire.
  **Narrower into wider**: mono is heard in every channel, as now. A layout change other than these two goes through a
  converter node.
* `PatchNode.channels` absent is auto; 1 downmixes the node's inputs and runs it mono; a number above the input's width
  widens the input (mono heard in every channel). It counts in structure: a change rebuilds (ADR-0010).
* The pool's buffers take any N from 1 to 16; the executor makes N instances for a lifted node and gives each its
  channel's view; a port a definition declares as 1 channel stays shared across the instances (the filter's `cutoff`,
  the gain's `cv`). The view cache keys by `index * 16 + channel`. Parameter tables stay one channel.
* `NodeSetup` gains `channel`, the instance's index in a lifted node (0 everywhere else), so that a lifted node can
  differ per channel (`spread`, below). ADR-0005's listing of `NodeSetup` takes the field with step 2.
* The `stereo` wire kind goes: an audio output connects to any audio input, and `canConnect` no longer refuses by
  width. `soundShape` caches by type and N.

### The override replacing `stereo`

`PatchNode.channels?: number`, an integer 1 to 16, sanitized (dropped when not an integer in range, or on a node whose
definition fixes every port). Every site that reads, writes, copies or shows `stereo` takes it: `setNodeChannels`
replaces `setNodeStereo` (no wire is dropped any more: widths always connect), `createDefaultFxGraph(channels)`,
`trackInChannels` (these two until step 4, where decision 12 takes them out). The examples' `stereo: true` becomes `channels: 2`, which is the same graph: no stereo signal can reach
a node without the flag today, so auto gives every unflagged node the 1 it has now. **Signatures** keep their shape for
the values that exist today (decision 7): `assetSignature` and `graphShape` write `stereo: channels === 2` in the old
key and slot, and add the count only when it is something else (1, or above 2), so every signature, link and bundle of
today's content stays as it is. The two shapes last until I6's catalog and bundle bump, which signs `channels` under
its own key.

### Instruments output what their patch makes

*Output* becomes a `layout` node whose input is undeclared: it takes what reaches it. The voice → shared boundaries of
kind `sum` carry the width of their source (summed per channel); a `newest` boundary feeds a parameter table and stays
one channel, a wider voice output reaching it downmixed by the table. `voiceSum` and `mix` take the width of the widest
voice sink and shared sink, so `Instrument.render` returns `Channels` of length N (1 for every shipped patch). *Track
in* is a `layout` node whose output is what reaches it, or its override. An audio track hands its *Track in* two
channels, a mono clip heard in both (decision 12): on Auto the track is stereo, and `channels: 1` on *Track in* is the
average, today's mono path. `NEW_AUDIO_TRACK_STEREO`, `createDefaultFxGraph`'s argument and `trackInChannels` go: the
scratch is always two channels. `FxGraph` takes an N-channel input. The twelve `insertOnly` types become seven
(*Send*, *Track in*, *Track out*, *Return in*, *Group in*, *Master in*, *Track audio*): *Pan*, *Width*, *Ping-pong*,
*Reverb* and *Downmix* are allowed in instruments, where *Width* and *Ping-pong* hear a mono input in both channels.

### Ends and layouts (`project/types.ts`, `engine/`)

`Project.outputLayout` (default and only value in the PI: `stereo`), `Track.layout`, `ReturnTrack.layout`,
`GroupBus.layout` (`mono` or `stereo`, default `stereo`, saved only when not the default, sanitized to the two). A
layout is the width of a graph's end: *Track out*'s input, the input *Return in*, *Group in* and *Master in* hand their
graph, the strip, the board slots of returns and groups. Where a graph's end is narrower than what reaches it, the
documented downmix applies and the patcher marks the wire (decision 3). **The strip is the converter slot** (decision
4): between the track's layout and its destination's (a group bus, the master) it holds a pan when the source is mono
and a balance when it is stereo, both on the strip's curve (`balanceGains`: a mono track at centre passes at unity in
both channels, as a mono patch does today through a stereo *Track out*). Sends hand the board what the strip hands it,
widened or downmixed to the return's layout. The meters stay one peak per strip.

### Nodes

* **Reverb**: `lift`, with `spread` (0 to 1, default 0; decision 2). Channel k's tank lengthens every line by
  `round(k · spread · 23)` samples at 44.1 kHz, so at `spread` 1 a stereo reverb's right tank is *Stereo reverb*'s. It
  differs from *Stereo reverb* in one way: each tank hears its own channel, where *Stereo reverb* fed both the mono sum
  (decision 6). An instance reads its k from `NodeSetup.channel`. `spread` is a `structural` parameter (ADR-0005: a
  tank's line lengths are set when it is built), so it has no socket and a change rebuilds the node (ADR-0010).
  `tailSeconds` takes the widest channel's spread. *Stereo reverb* is removed (ADR-0014); BACKLOG E5 closes.
* **Delay**: `spread` (0 to 1, default 0): channel k's time is `time · (1 + k · spread · 0.1)` (decision 2), a plain
  parameter: a change moves the channel's time through the tap's crossfade, which is unchanged. It widens at low
  values; towards 1 the channels' repeats drift apart and a synced delay's later channels leave the grid, which the
  node's doc says. `gapSeconds` and `tailSeconds` from the longest channel. *Ping-pong* stays a `layout` node.
* **Downmix** (type `downmix`, *Mono sum*'s place in the picker): a `layout` node with an undeclared input and a
  `layout` setting for its output (mono or stereo in the PI), applying the table. At stereo → mono it gives *Mono sum*'s
  bits. *Mono sum* is removed.
* **Pan**: its input becomes undeclared. A mono input is placed (`placeGains`, unchanged bits); a stereo input is
  balanced (`balanceGains`), the curve the strip uses.
* **Compressor**: a `layout` node with a linked detector: one detector reads every channel of `in` (or of `sidechain`
  when wired) and the same gain goes to every channel; `gr` is one channel. The detector's one number is the largest
  magnitude across the channels (decision 8), which then goes through the peak or RMS follower as now: one channel
  gives today's bits, and anti-phase or hard-panned sound is read at its full level, where the average its
  two-channel path computes today would cancel it or read it 6 dB low.
* **Sampler**: a `layout` source whose output has the sample's played count, worked out when the plan is compiled:
  `min(SampleInfo.channels, 2)` from `PlanSettings.samples` (the field is the imported file's count; the engine plays
  one or two), and 1 for a node without a sample or with one the project doesn't list. A stereo sample plays
  `channelAt(…, 0)` and `channelAt(…, 1)`, a mono one stays mono. A change of the node's sample stays today's live
  `setSample` command when the played count is the same; where it differs, `diff-project` rebuilds the graph instead
  (decision 9). Its two `sha256` tests change (they render a stereo bank).

### Device and bounce

The worklet node is built with `outputChannelCount: [channelsOf(outputLayout)]` (two in the PI). The request to the
device is made on `context.destination`, after reading its `maxChannelCount`: `channelCount` set to the layout's count,
`channelCountMode: 'explicit'` and `channelInterpretation: 'discrete'`. Those three attributes govern how a node mixes
what arrives at its input, so on the worklet node, which has nothing wired in, they would change nothing, and a
destination left at its default would fold a wider output to stereo by the "speakers" rules. Where `maxChannelCount` is
below the request, the engine downmixes to two, the destination stays at two and the status says so (`outputDownmix`).
ADR-0006 rule 5 names the worklet for the three attributes; step 6 corrects that sentence. The bounce writes stereo, as
now.

### Coarse UI proposal

Refined in the UI review after the engine work. The node's **Stereo** checkbox becomes a **Channels** select (Auto, 1,
2), and the card's tag shows a fixed count. Wires show their width (a thin line for mono, a double one for two or more)
and a downmix marker where a wider signal meets a narrower input or end. The graph editor's toolbar, beside Voices,
gets a **Layout** select for the graph's owner (a track, a return, a group: Mono, Stereo; Quad to 7.1.4 shown and
disabled, "later"); the master's shows Stereo only. No project-settings view is added: `outputLayout` has one value.

## Steps

Each step is a commit; the unit suite, the link check and `npm run golden` run before each. Exact mode holds through
step 4 and from step 6 on for every render but the three returns step 5 changes.

1. **The layout module.** `layout.ts` with the types, `channelsOf`, `channelOrder`, the downmix table, `placeGains` and
   `balanceGains`; the Pan node and the strip read their gains from it; `architecture/mixing-and-routing.md` gains the
   pan curve and the downmix table.
   *Check:* the table's rows against Web Audio's published coefficients for mono, stereo, quad and 5.1 and the
   extension's for 7.1 and 7.1.4, each preserving a full-scale signal within its documented gain; stereo → mono bit for
   bit with `(L + R) · 0.5`; the two curves bit for bit with today's Pan node and strip over a sweep of `pan`; golden 61
   of 61 exact; hashes unchanged.
2. **Channels per wire.** `channelCounts`; the pool, plan and executor at any N; `NodeSetup.channel`; wider into
   narrower by the table. The field is still `PatchNode.stereo`, read as an override of 2 through one accessor, and the
   patcher still refuses a stereo output into a mono input, so the step is the engine alone.
   *Check:* a lifted filter, delay and gain at N = 4 (a four-channel test source ahead of them) equal four mono runs
   bit for bit, each instance's setup carrying its `channel`; at the plan's level, a stereo output into a `mono` node
   is heard as `0.5 · (L + R)` and a four-channel one as its first channel; every shipped graph compiles to the
   channel counts it had; golden 61 of 61 exact; the allocation probe's node rows 0 at N = 1, 2 and 4.
3. **The override.** `PatchNode.channels` in place of `stereo` at every site the Inventory lists, the sanitizer, the
   signatures (decision 7), the DSL and the examples; the `stereo` wire kind gone; the Channels select replacing the
   checkbox.
   *Check:* a node fixed at 1 downmixes, at 2 widens a mono input; signatures of every shipped graph equal their value
   before the step, and a graph with a 1 or 4 override signs differently; the sanitizer's cases (a count out of range,
   on a fixed node); a channel change rebuilds; a stereo output wires into a mono input in the patcher; golden 61 of
   61 exact; every smoke group.
4. **Instruments output what their patch makes.** *Output* and *Track in* as `layout` nodes, the boundaries and the mix
   at N, `Instrument.render` returning `Channels`, `FxGraph` taking N, `insertOnly` off *Pan*, *Width*, *Ping-pong*;
   the instrument picker showing them.
   *Check:* every shipped patch renders one channel out of the instrument and both channels identical at the track
   (golden 61 of 61 exact); a voice with a *Pan* inside plays stereo through the track, each voice's placement summed
   per channel at the boundary; a stereo voice output into a shared parameter is downmixed into the `newest` table;
   an audio track on Auto plays a stereo clip's two channels and a mono clip identically in both, and with *Track in*
   at `channels: 1` gives the average, bit for bit with today's mono path (`stereo-audio-track.test.ts`); the
   allocation probe (every scene at I2's figures, a stereo-voice scene at 0); the scene harness against I2's baseline (two runs in a quiet
   window): no scene more than 10% slower.
5. **The nodes.** *Reverb* lifted with `spread`, *Stereo reverb* removed; the delay's `spread`; *Downmix* in place of
   *Mono sum*; *Pan* on a stereo input; the compressor's linked detector; the sampler in stereo; the registry, node docs,
   previews; the examples' three returns on *Reverb* at `spread` 1 and the three *Mono sum* on *Downmix*.
   *Check:* *Reverb* at `spread` 0 on two channels gives identical channels, at 1 bit for bit with *Stereo reverb* when both
   channels carry the same signal (its mono sum is then exact), its tails within the declared one, and a change of its
   `spread` rebuilds that node alone; the delay's channels at `spread` 1 a tenth apart in time; *Downmix* bit for bit with
   *Mono sum*; *Pan* on a stereo input equals the strip's balance; the compressor's channels share one gain from the
   loudest channel: two anti-phase channels and a hard-panned sound are compressed as the one channel alone is, one
   channel through it is identical to before, `gr` one channel; a stereo sample plays its
   two channels (`channelAt`), a mono one identical to before, a file of more than two channels plays two, a sample
   change of the same played count sends `setSample` and one of another count rebuilds; golden: the renders that change
   are those with the three returns, listed for the owner's listening check with their before and after, every other
   render exact.
6. **Layouts at the ends.** The fields and their sanitizing; *Track out*, *Return in*'s graph, the strip, the boards
   and the buses at the layout's width; the strip as the converter slot; the device request on the destination and its
   fallback, ADR-0006 rule 5's sentence corrected; the bounce.
   *Check:* a mono track at centre is bit for bit what a stereo track with the same mono patch gives; a stereo patch on
   a mono track is downmixed at *Track out* and marked; a send into a mono return downmixes; a layout change rebuilds
   the graph; the sanitizer keeps mono and stereo and drops the rest; the device request read against the Web Audio
   spec's `AudioDestinationNode` and channel-mixing sections before it is written; the host sets the destination's
   `channelCount`, mode and interpretation and gives the worklet node `outputChannelCount` only, and the status reports
   a fallback when `maxChannelCount` is below the request (unit tests on the host's choice); golden exact for the
   default layouts; every smoke group and the audio specs.
7. **The UI, the docs, the baselines, the references.** The Layout select and the wire marks; `architecture/`
   (`mixing-and-routing.md`'s "Instruments are mono" section rewritten, `graphs-and-nodes.md`'s channels),
   `dev/common-changes.md` (declaring a node's `channels`), `reference/baselines.md` (the harness after I3a), the old
   channel tests rewritten for the layout model; the references retaken into `docs/measurements/engine-pi-i3a/` after
   the owner's listening check (ADR-0012 rule 8).
   *Check:* every suite, every smoke group, the audio specs, the link check; the plan's Verification.

## Behavior changes

A node's Stereo checkbox becomes a Channels choice (Auto, 1, 2), and widths always connect: a stereo signal into a
mono input is downmixed (its average) where it gave its left channel, and the patcher marks the wire. Instruments can be
stereo inside, and *Pan*, *Width*, *Ping-pong*, *Reverb* and *Downmix* can be placed in them; a mono patch sounds as
before. *Stereo reverb* and *Mono sum* are gone: *Reverb* with `spread` and *Downmix* take their place, and the shipped
returns that used *Stereo reverb* sound slightly different, each channel's tank hearing its own side. The delay gains
`spread`. *Pan* on a stereo signal balances it. The compressor's detector is linked across channels, on the loudest,
where each channel had its own. The sampler plays a stereo sample in stereo, where it played the average. Tracks, returns and groups have a
layout (mono or stereo); a mono track pans like a mono patch on a stereo track does today. An audio track plays its
clips in stereo unless its *Track in* is set to 1, as a new audio track already did; one whose *Track in* was left mono
was the average. Nothing else changes in a shipped project.

## Verification

* The exit criteria above.
* The harness after step 7 against I2's baseline ([final](../../measurements/engine-pi-i2/final/README.md)): no scene and
  no preset more than 10% slower without a note in "Changes made while implementing"; the node rows at N = 1 and 2.
* The allocation probe: every node row 0, *no-notes* and *count-in* 0, the scenes at I2's figures, a stereo-voice scene
  at 0.
* Golden: every render exact against I2's references but the listed ones, and those listened to before the retake.
* Every smoke group and the audio specs before the last commit.
* Not verified: layouts beyond stereo except in unit tests (no picker reaches them); the device fallback on a real
  multichannel interface; Firefox and Safari.

## Decisions to sign off

Signed off on 2026-11-15, every row as recommended. Row 5 adds a sentence to ADR-0006 rule 5, edited in place. Rows 8
and 12 come from a review the same day, after the first sign-off: 8 had been the average and was signed off again as
the loudest channel, and 12 is new. The review also wrote into the Design, without a row, what a bare count stands for
(`layoutOf`), `NodeSetup.channel`, the reverb's `spread` as a structural parameter, the sampler's width from
`SampleInfo` through `PlanSettings`, the device request on the destination, and the split of step 2 into steps 2 and 3.
ADR-0006's own choices (N channels with a layout, the three policies, one pan curve
and one downmix table, instruments outputting what they make, layouts at three levels, mono staying cheap, one
channel-order module) are not repeated.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | *Width* | Stays a `layout` node of its own | Folded into *Pan* as a mode |
| 2 | `spread` on the reverb and the delay | 0 to 1, default 0: the reverb's channel k lengthens its lines by k·spread·23 samples at 44.1 kHz (1 is *Stereo reverb*'s offset); the delay's channel k runs at time·(1 + k·spread·0.1) | A boolean; or offsets up to 10% of the tank's length (the outline's figure, about five times *Stereo reverb*'s) |
| 3 | A wider signal reaching a narrower end (or a narrower input inside a graph) | The documented downmix applies and the patcher marks it, so a patch always plays | Refused until a converter node is placed |
| 4 | The strip converter in the PI | The slot exists and holds today's curve: a pan for a mono source, a balance for a stereo one, both unity at centre | Fields only, no slot |
| 5 | A mono track's strip at centre | Unity in both channels (the strip's curve), so a mono track sounds like a mono patch on a stereo track today | Constant power, −3 dB per side (the Pan node's placement): a mono track would be 3 dB quieter than today |
| 6 | The shipped returns on *Stereo reverb* (Low Light's Room and Hall, Glass Rain's Hall) | *Reverb* at `spread` 1, each tank hearing its own channel; the three returns' renders change and go to the listening check | A *Downmix* before a `channels: 2` *Reverb* to keep *Stereo reverb*'s mono-summed input (closer to today's sound, a node more per return) |
| 7 | Library signatures | Keep today's shape for the values that exist (`stereo: channels === 2` in the old key and slot), the count added only for other values: every signature, link and bundle of today's content holds | Sign `channels` under a new key: every library link reports "This sound has changed" and every stored bundle fails its import check until I6's bump |
| 8 | The compressor's detector | Linked on the loudest channel: the largest magnitude across the channels of `in` or `sidechain`, one gain for every channel. One channel gives today's bits, and no shipped graph uses the compressor, so nothing in golden moves | Linked on the table's downmix (the average, as its two-channel path computes now): the signal is averaged before it is rectified, so anti-phase content cancels in the detector and a hard-panned sound reads 6 dB low, which *Width*, *Ping-pong* and `spread` now produce. Or left per channel (lifted) |
| 9 | The sampler's width | The sample's channel count at compile time; a change of the node's sample to another width rebuilds | Always stereo when a stereo sample might be loaded (costs every mono sampler two channels) |
| 10 | `outputLayout` in the PI | Stereo only, as ADR-0006 rule 5 says; the field exists and is sanitized to stereo; no picker | Mono selectable too (a mono master needs a mono device path and bounce) |
| 11 | Wires' width in the patcher | Shown on the wire (thin for mono, double for wider) with a downmix marker; the `stereo` wire kind and its refusal go | Keep refusing a wider output into a narrower input inside a graph |
| 12 | What an audio track hands a *Track in* on Auto | Two channels, a mono clip heard in both: Auto is stereo, as "what reaches it" says, and `channels: 1` is today's average. `NEW_AUDIO_TRACK_STEREO` and `createDefaultFxGraph`'s argument go. No shipped content has an audio track, so golden holds; a track of mono clips runs its lifted inserts twice until it is set to 1, as a new audio track does today (clips change while playing, so their width can't be compiled in) | Today's rule: one channel (the average) unless the override is 2, so Auto means mono under a stereo clip, and a new audio track is made with `channels: 2` |

## Changes made while implementing

**Step 1: the layout module** (junior; one engineer; two rework rounds). `src/core/dsp/layout.ts` holds `Layout` (the
eight forms of ADR-0006 rule 1), `MAX_CHANNELS`, `channelsOf` (a `RangeError` for an unknown name, an ambix order above
3, a discrete count outside 1 to 16), `channelOrder` (mono's channel is `M`, ambix `ACN0`…, discrete `1`…), `layoutOf`,
the pan curve and the downmix table. The table holds downmix rows only (ADR-0006 rule 3 calls it one downmix table):
Web Audio's "speakers" rules (§4.5, read from the spec: 2→1, 4→1, 5.1→1, 4→2, 5.1→2, 5.1→4, the LFE dropped) and this
project's extension, which the spec doesn't define: 7.1 folds SBL and SBR into the sides at √½, 7.1.4 folds each height
into its floor pair at √½, both then through the 5.1 rows. Two rows beyond the plan's "into the four", from the
review: 7.1.4 → 7.1 (the height fold itself, so a height-only source doesn't vanish into 7.1 while it survives into
5.1), and mono into any wider layout heard in every channel (ADR-0006 rule 3's first bullet; the discrete rule had put
it left only). Every other pair follows the discrete rule. `downmixMatrix(from, to)` is looked up off the audio thread;
`downmixInto` loops over the non-zero taps only (a NaN or Inf in a dropped channel never reaches the outputs), checks
its channel counts before the loop, allocates nothing, and computes stereo → mono as `(L + R) * 0.5`, bit for bit with
*Mono sum* and *Track in*. `architecture/mixing-and-routing.md` gains the layouts, the curve (the strip's pan balances;
*Pan* places) and the table with each row's worst-case gain, from 1.71 (5.1 → quad) to 5.62 (7.1.4 → mono), saturated
by the master's soft clip once a wider layout reaches it; the old pan-law sentence points there.

The review's blocker: the strip first called scalar `balanceLeft`/`balanceRight`, and V8 boxed their double results,
which took the allocation probe's *no-notes* scene from 0 to 48 bytes a block (verified). The Pan node and the strip
now call `placeGains` and `balanceGains` into a caller-owned `Float64Array(2)`; the scalar forms stay inside the module
and are no longer exported. **A non-inlined function that returns a double allocates on the audio thread**; one that
fills a caller-owned typed array does not (for gotchas at landing).

Kept for later: the general downmix path starts its sum at +0, so a −0 input comes out +0 (stereo → mono takes the
exact path); mono into `ambix` fans out into every component, which is rule 3's letter but not an encode (rule 5), and
`{ discrete: 1 }` into stereo follows the discrete rule; neither is reachable (`layoutOf(1)` is `mono`), for the owner
before ambisonic nodes. ADR-0006 rule 3 says the table is "extended in the spec for 7.1 and 7.1.4", but Web Audio
defines no 7.1 rule: the extension is this project's (for the owner; the ADR is not edited).

*Check:* the table's rows against the spec's coefficients and the composed 7.1 and 7.1.4 rows; every row fed full scale
under every sign pattern reaches exactly its documented worst-case gain; stereo → mono byte for byte with
`(L + R) * 0.5` over 4096 random frames; `placeGains` and `balanceGains` bit for bit (`Object.is`) with the old
expressions over 2001 points of `pan` plus 0, −0, ±1 and values near 0; the review also compared the Pan node and the
strip's four `mixInto` paths with HEAD, 123,800 samples byte-identical. Typecheck clean; 4366 unit tests (38 in
`layout.test.ts`); golden 62 of 62 (61 renders exact); the allocation probe's 152 rows as at HEAD (*no-notes*,
`node/pan` and `node/pan/curve` 0); every smoke group (266) and the audio specs (36); link check clean. The CPU
harness at load 2.4 to 4.1: the pan rows within ±4% of HEAD either way, the scenes' geometric mean 1.024 with the
excess in one noisy run. Commit `593604f`.

Between steps 1 and 2, on the owner's go-ahead ("fix whatever is required to continue"): ADR-0006 rule 3 now names the
7.1 and 7.1.4 rows as this project's extension, which Web Audio doesn't define, and `agent-assignments.md` follows the
seven steps (commit `46e5d14`).

**Step 2: channels per wire** (senior; one engineer; two rework rounds, no blocker). `channelCounts(patch, definitions,
ends)` in `src/core/patch/channel-counts.ts` gives every node its count and every port its width, in topological order
(patch order in a cycle, an unreached source counting 1): `mono` nodes 1; `lift` and `layout` nodes the override, else
the widest source reaching a following input, capped at `MAX_CHANNELS` and floored at 1; declared ports keep their
count, `notes` ports 1, wires into parameter sockets widen nothing. The override is read through one accessor,
`channelOverride(node)` (`stereo === true` is 2), the plan's only read of `stereo`; `trackInIsStereo` stays for step 4.
`samples` is left for step 5. **`ends` is this step's own shape**: `ChannelEnds.wire(connection)` lets a boundary fix
what a wire delivers, and `compileInstrumentPlan` holds the voice→shared wires at 1 (the `Instrument` sums channel 0 of
each voice's buffer there, as at HEAD), so a stereo voice node doesn't widen a shared node behind it; steps 4 and 6 may
reshape it. The plan lifts a `lift` node at a count above 1, one setup per channel with `NodeSetup.channel`, now a
required field (0 for every other node; `engine/tail.ts` and five tests fill it; ADR-0005's listing takes it, citing
ADR-0006 rule 2). A `layout` node's setup takes its widest port's count and `layoutOf` it, which is HEAD's 2/stereo or
1/mono for every shipped node. A sum whose source is wider than its target carries `PlanSum.downmix`,
`downmixMatrix(layoutOf(from), layoutOf(to))` built at compile time; absent when no entry needs one, so every shipped
plan keeps its shape. `PortSpec.channels` is widened from `1 | 2` to `number` (beyond the step's text; the four-channel
test source needs it). The pool takes any count from 1 to 16 (`BufferTable.add` throws a `RangeError` outside it).

The executor keys its views by `index * MAX_CHANNELS + channel`; a lifted instance gets its own channel of every port
that follows the node's count, and a port that declares its count (`cutoff`, `cv`, `gr`, the last instance still
winning) is shared. `runSum` and `sumLastFrame` go through one ranged `sumFrames`, so a block-mode reader's last frame
matches the full render. A sum clears and adds its sources in patch order (channel by channel, mono heard in every
channel, or through the matrix's taps, `downmixInto`'s arithmetic over a frame range); a downmixed term is rounded to
float32 before it is added (the DSP review), so it adds exactly what `downmixInto` into its own buffer would, and a sum
whose only source is downmixed writes it. A non-mono source narrower than its input (2 into 4) follows the table,
L, R, 0, 0, where HEAD's clamped view gave L, R, R, R; nothing shipped makes more than 2 channels.

Behaviour notes: a graph built in code with a stereo output wired into an unflagged `lift` node now runs that node
lifted, where HEAD read the first channel. No loaded file reaches it: the sanitizer re-adds every wire through
`connect`, which refuses stereo into mono (verified), and the patcher refuses it too until step 3.

Kept for later: a stereo output into a parameter socket reads channel 0 while into a declared one-channel port it is
downmixed (step 3, which lifts the patcher's refusal, must make these agree); tests of the override's floor, cap,
rounding and NaN (step 3, when `PatchNode.channels` reaches it); no registration-time check of a declared port count;
`downmixFrames` repeats `downmixInto`'s loop (pinned bit for bit by tests, unit and non-unit matrices); the taps loop's
per-frame write branch (no cost in shipped graphs); comments in `executor.ts`, `common-changes.md` ("Add a DSP node")
and `mixing-and-routing.md`'s ports paragraph (stereo-only wording, `describeNode`) for step 7; ADR-0006 rule 3 says
nothing of an implicit widening of a non-mono source (the table's discrete rule applies), for the owner with step 7's
docs. For gotchas at landing: a `vi.mock` registry of test node definitions must be built with `vi.hoisted`
(`core/patch/example-modules` calls `findNodeDefinition` while modules load); a test that mocks only
`requireNodeDefinition` breaks when the compiler looks definitions up another way.

*Check:* a quad test source and a mono noise through a lifted filter, delay and gain (an LFO into `cutoff` and `cv`):
every output channel bit for bit with a mono run of that channel over 120 blocks, setups `[0, 1, 2, 3]` and each
instance created with its `channel`; the DSP review repeated it for comb, eq, compressor, filter and delay over 400
blocks of sizes 1 to 128 with a parameter jump. Stereo into a `mono` node is `(L + R) * 0.5` and `downmixInto` bit for
bit; four channels into a `mono` node and into the filter's `cutoff` are channel 0. Every shipped graph (115: Low
Light, Glass Rain, the demo project, the Starters, their helpers, the eight default graphs; fixture captured at
`46e5d14` and shown by the review to pass against that compiler and to fail when a count changes) compiles to the
counts it had, with no downmix sum; the DSP review's renders of all 19 scenes are bit-identical to HEAD. Typecheck
clean; 4392 unit tests; golden 62 of 62 (61 renders exact); the allocation probe's 160 rows: every node row 0, among
them `node/<type>/4` for the six `lift` types, `graph/downmix` and `graph/lifted-4` (a hand-built four-channel graph
through the executor and the taps path); the scenes as at HEAD within its trials (drop 1161.4 against 1160.7, steal
79.64 against HEAD's 79.3 to 81.4); every smoke group (266) and the audio specs (36); link check clean. The CPU
harness (ABBA at load 1.9 to 3.5): no row beyond HEAD's own run-to-run spread; preset totals flat. Commit
`c0b8f52`.

**Step 3: the override** (senior; one engineer; two rework rounds, no blocker). `PatchNode.channels?: number` replaces
`stereo` at every site the Inventory lists. `channelOverride(node)` reads it and holds it to a whole count (rounded,
floored at 1, capped at 16, a non-finite value auto), so the plan and the patcher's shape read the same value; the
tests of the clamp left by step 2 are in. **Which nodes take an override**: `hasChannelOverride`
(`dsp/channel-override.ts`, replacing `dsp/stereo.ts`'s `hasStereoToggle`, the same set: comb, compressor, delay, eq,
filter, gain, *Track in*) is false for a `mono` node and a `layout` node whose audio ports all declare a count; the
sanitizer, the Channels select, `setNodeChannels`, the DSL and `resolve.ts` all ask it. The sanitizer keeps a whole
count 1 to 16, reads a saved `stereo: true` as 2 when `channels` is absent, and writes only `channels` (no bump, ADR-0002
rule 2). Signatures as decision 7: `assetSignature` writes `stereo: channels === 2` and adds `channels` only for
another count; `graphShape` writes slot 1 as before and a fifth entry only for another count, which
`canonicalPortableSignature` accepts as a whole number 1 to 16 other than 2 with slot 1 `false`; `structureOf` carries
the count, so any change rebuilds. `setNodeChannels` replaces `setNodeStereo` and drops no wire; the `stereo` wire kind
and the width refusal are gone (`canConnect`, the module port check, the wire drop); `soundShape` caches by type and
count. The Channels `<select>` (Auto, 1, 2, and a file's other count so the UI never misstates it) replaces the
checkbox; the card shows `{n} ch` for a fixed count; a wire is drawn wide from its output's known count, so today's
stereo wires look as they did. The DSL's `NodeSpec.channels` throws on an invalid count or a node without an override;
the 17 `stereo: true` are `channels: 2`. `trackInChannels` (the widest *Track in* override, else 1) and
`createDefaultFxGraph(channels?)` keep audio tracks as they were until step 4.

Beyond the step's text, each found by the engineer or the review and fixed in the step:

* **Old library records.** A bundle import compares each revision with its sanitized form, whole, and refuses a
  difference; stored IndexedDB catalogs are inserted unsanitized. So decision 7 alone did not let a record holding
  `stereo: true` import or keep its link. `readLegacyChannels` (`persistence/legacy-channels.ts`) turns it into
  `channels: 2` in every revision's graphs, module patches included, before the comparison: in
  `upgradeLibraryCatalog`, the v2 branch of `migrateLibraryManifest` (bundles) and the v2 branch of `library-storage`
  (stored catalogs). Signatures don't move. Whether this reading needs a line in ADR-0002 or only the formats
  reference (row 16 now says it) is for the owner.
* **One-channel reads agree** (left by step 2): a binding or route into a parameter socket from a wider source reads a
  one-channel buffer filled by a `PlanSum` with the table's downmix, as a declared one-channel port does; nothing new in
  the executor. No `blockMode` type has an audio-rate parameter, and block mode on and off are bit-identical with it.
* **The voice → shared boundaries** (the DSP review): lifting the refusal let a user module holding *Pan* (modules are
  filtered by domain only, so it can sit in an instrument) feed a shared node, which read channel 0: a hard-right voice
  went silent, a hard-left one 6 dB loud. A voice output wider than one channel now crosses as the table's downmix,
  written by the voice after each block into a one-channel buffer made at build time (`BoundaryDownmix` in `voice.ts`),
  read by both `sum` and `newest`; the voice's silence check reads that buffer, so a hard-right voice is not freed while
  it sounds (a test holds it past its release). A mono voice source crosses as before. Step 4 replaces the boundaries
  and should remove `BoundaryDownmix` with them.
* ***Track in* fixed above 2** writes every output channel (mono into all, a wider input by `downmixInto`); 1 and 2 bit
  for bit as before. Its audio-track scratch stays at two channels until step 4.

Behaviour notes: a stereo output wires into a mono input and is downmixed, but **the patcher doesn't mark it until
step 7**, and a wire from an auto node is drawn thin even when two channels reach it (ADR-0006 rule 3's "the patcher
marks it" is open until then). Moving the boundary downmix after the voice's silence check would delay a voice's free by
one block and is not caught by a test (pinning the frame would be fragile).

Kept for later: `graphShape` is exported through `@core` for its test; neither the sanitizer nor the graph editor
checks `insertOnly` for a module's contents (step 4 allows *Pan* in instruments); a voice output wired to a shared input
and a shared socket is downmixed twice (redundant, not wrong); ADR-0006 rule 6 says the override "counts in the
library's structural signature as `stereo` does today", which decision 7's interim shape refines (for the owner);
`docs/decisions/README.md` row 213 and `IDEAS.md` name `stereo` (step 7); proposals for ADR-0006 rule 6 (what "fixes
every port" means, as `hasChannelOverride`) and rule 3 (a parameter socket hears the downmix too), for the owner with
step 7's docs. The edited `docs/browser-checks/` scripts (`properties`, `master`, `stereo`) pass `node --check` but were
not run.

*Check:* a node fixed at 1 downmixes (six lifted types under a stereo *Track in*, 400 blocks, bit for bit with *Track
in* at 1 and L equal to R; *Pan* into a gain at 1 is `0.5·(L+R)` exactly) and at 2 widens a mono input (each channel bit
for bit with the auto node); every shipped graph's `assetSignature` and `graphShape` and every Factory signature equal
their value at `4edb99d` (272 sha256, fixture captured before the change and shown to pass against that code), and a 1,
4 or 16 override signs differently; old project files, a master-fx preset revision, v1 and v2 bundles and a stored
catalog load as `channels: 2` with byte-equal signatures; the sanitizer's cases (out of range, not whole, not a number,
`channels` over `stereo`, on pan, width, reverb, oscillator and *Track out*); a channel change rebuilds (auto↔1, auto↔2,
2→4); a stereo output wires into a mono input and a socket in the patcher. The DSP review: all 19 scenes bit-identical
to `4edb99d`, built and loaded from that version's files; 94 insert, return and master graph runs and 12 audio-track
runs bit-identical. Typecheck clean; 4414 unit tests; golden 62 of 62 (61 renders exact); the allocation probe's 161
rows, every node and graph row 0, the new `graph/stereo-voice` (an instrument with stereo voices crossing by `sum` and
`newest`) among them, the scenes as before; every smoke group (266) and the audio specs (36); link check clean. Commit `c5355e5`.

**Step 4: instruments output what their patch makes** (senior; one engineer; one rework round, no blocker kept).
*Output* is a `layout` node with an undeclared input; `hasChannelOverride` is false for a sink, so it takes what reaches
it and has no Channels select (the override set is unchanged). `ChannelEnds` is now `{ input }`, the channels a graph's
owner hands its *Track in* (a whole count 1 to 16, a non-finite one 1): on auto *Track in* gives that, its override still
wins. `ChannelEnds.wire` and step 3's `BoundaryDownmix` are gone: a `sum` boundary's target has its voice source's count
and the voices add channel by channel, so a shared node behind a stereo voice runs at 2; a `newest` target stays one
channel and a wider source is downmixed into it by the table, once a block for the newest voice (matrices built with
the instrument). A voice output wired to both a shared input and a shared socket is no longer downmixed twice. The voice
sum is as wide as the widest voice sink, the mix as the voice sum and the widest shared sink; `Instrument.render` returns
`Channels` (one for every shipped patch, by the same loops and additions as before). The voice's silence check reads
every channel it outputs. `FxGraph(…, input = 1)` compiles at the width handed to it: the instrument's, 2 for audio
tracks, buses and the master. **Beyond the step's text:** `TrackRuntime` rebuilds its insert graph when an edit changes
the instrument's width (`matchFx`), from `fxPatch` and the values set on it since (`fxSets`, the instrument's
`PatchSets`), and a live `track/setSample` on the insert graph is written into `fxPatch` so the rebuild keeps it (the DSP
review). Decision 12: `NEW_AUDIO_TRACK_STEREO`, `createDefaultFxGraph`'s argument and `trackInChannels` are gone; the
audio track's scratch is always two channels, a mono clip heard in both; the pre-effects tap is the average. `insertOnly`
is off *Pan*, *Width* and *Ping-pong*: the seven of the Design plus *Mono sum* and *Stereo reverb* until step 5. The
instrument picker's rule moved, unchanged, to `src/ui/patcher/palette.ts` for its test. Docs: the sentences this made
false in `mixing-and-routing.md` (*Track in*, `insertOnly`), `samples-and-wave-editor.md` (`monoAt`), `reference/limits.md`
(an audio clip's channels), `verification.md`'s probe row.

Found and decided in the step:

* **Two signatures move**, as decision 12 implies: `shipped-signatures.test.ts`'s default project has a new audio track,
  whose insert graph had *Track in* at 2 and is now on auto, so `default/2:audio/fx/graph` and `/asset` were re-captured
  (the graph's now equals a new instrument track's). The 270 shipped-content signatures hold; saved tracks keep their
  own graphs, so no link breaks.
* ***Track in* at 1 on a stereo clip is the average within the last bit, not bit for bit.** Each channel is read and
  rounded before the average, where `monoAt` averaged the sample before reading; they agree on mono clips (bit for bit,
  20 of 20) and differ on stereo clips by at most 5.96e-8 (2^-24, about −144 dBFS) in roughly half the frames. The
  step's check asks for bit for bit; the Design's "the scratch is always two channels" rules out the old read. Kept,
  for the owner.
* **The allocation probe's *arp* scene reads 144.68 B/block** against I2's and `f496ecc`'s 140.58; every other scene,
  node and graph row is as before. The performance review found it on the note-on path (`express` in `voice.ts`,
  unchanged by the step), not in the new render paths, and showed the row tier-dependent: the arp scene run alone at
  `f496ecc` gives 177.32, 140.58 or 161.77 by its order in the process, the tree 177.32 or 161.77; the variants follow
  `voice.ts` and `instrument.ts` through V8's tiering (`express` reoptimised after a `VoiceState` field generalises),
  not through an allocating path. The correctness review counted it a blocker of "every scene at I2's figures"; kept as
  is, for the owner (the real fix is `VoiceState`'s field types, the probe header's remainder for I3b).
* **A width change rebuilds the insert graph**, so its delay and reverb tails stop at the edit (the DSP review: a tail
  at RMS 0.53 to 0 at the `setPatch` frame). `setFx` does the same today; ADR-0010's duck is I4's.

Kept for later: `ReadChannel 'mono'` and `valueAt`'s `monoAt` branch in `audio-clip-playback.ts` have no engine caller
left; an audio track reads a mono sample's channel 1 as a second read of channel 0 (no timing effect measured);
`setParamAt` with no insert graph now also records into `fxSets` (two `Map.get`, no allocation); a live
`track/setSample` on the instrument's own sampler is not written into `this.patch`, so `setVoices` rebuilds it from the
old sample (as at `f496ecc`; the same fix as the insert graph's would close it). For step 7:
`mixing-and-routing.md`'s "Decision for later" bullet ("reuse the mono `Track in`") and `ProcessContext.input`'s JSDoc
("absent elsewhere": the master graph is handed two channels too). Also for step 7:
`mixing-and-routing.md`'s "Instruments are mono" section (its "once its `Track in` runs in stereo" clause too),
ADR-0006's context ("ten nodes are `insertOnly`"), `docs/decisions/README.md` row 213 (*Track in* follows
`PatchNode.stereo`), the patcher's thin wire from an auto *Track in*. Proposals for the owner: ADR-0006 rule 6, a sink
takes no override; rule 4, a `newest` boundary is one channel and hears the table's downmix.

*Check:* every shipped instrument renders one channel and both track channels are bit-identical through the default
insert graph (`instrument-channels.test.ts`); two voices hard left and hard right land on their own channels through the
track, each alone equal per channel to both together; a *Pan* voice into a shared parameter is the table's downmix in
the `newest` table, bit for bit with an in-voice downmix; an audio track on auto plays a stereo clip's two channels and
a mono clip identically in both, bit for bit with `f496ecc`'s *Track in* at 2 (60 of 60), and at 1 the average as
above. The DSP review: all 19 scenes in 128-frame and mixed blocks (76 channel files) and 18 project bounces
bit-identical to `f496ecc`; instrument tracks with *Track in* on auto, 1 and 2 bit-identical. Typecheck clean; 4430 unit
tests; golden 62 of 62 (61 renders exact); the allocation probe's 161 rows, every node and graph row 0, `graph/stereo-voice`
now through a two-channel `sum`, a lifted shared *Delay*, a `newest` downmix and an insert graph compiled for 2; the
scenes as at `f496ecc` but *arp* (above). The scene harness, ABBA against `f496ecc` (load 3.2 to 3.7): every scene
−2.4% to +0.8%; against I2's baseline the worst scene 1.072, as `f496ecc`'s own; none over 10%. Every smoke group (266)
and the audio specs (36); link check clean. Commit `b22c01a`.

**Step 5: the nodes** (senior; one engineer; two rework rounds, one blocker). *Reverb* is `lift` with `spread` (0 to 1,
`structural`): instance k's tank lengthens every line by `spreadOffset = round(k · spread · 23)` samples at 44.1 kHz,
read from `NodeSetup.channel`. *Stereo reverb* and *Mono sum* are deleted (ADR-0014 rule 4); the sanitizer already
skips an unknown type with a warning and drops its wires, so a file saved on the branch holding them loses those nodes
(ADR-0002 rule 2). The delay's `spread` is a plain parameter: channel k's time is `min(8 s, time · (1 + k · spread ·
0.1))`, through the tap's crossfade; gap and tail per channel. *Downmix* (`downmix.node.ts`) is a `layout` node with an
undeclared input and a structural `layout` option (mono, stereo; default mono) for its output, special-cased by type in
`channelCounts` as *Track in* is, with a matrix per input count built in `create`; it takes no channel override (the
rework: its output is its Layout), and `soundShape` reads the Layout. *Pan*'s input is undeclared: one channel placed
(`placeGains`), two balanced (`balanceGains`), more downmixed to stereo first. The compressor is a `layout` node whose
detector reads the largest magnitude across the channels of `in` or `sidechain` (a non-finite channel counts 0) and
puts one gain on every channel; `gr` stays one channel. The sampler is a `layout` source whose output has its sample's
played count, 2 for a sample of exactly two channels and 1 otherwise; at 1 it plays `monoAt`, at 2 `channelAt` 0 and 1.
`channelCounts` takes `samples` and `PlanSettings.samples` carries them to both compilers. The registry, node docs,
previews, the examples (the three returns on *Reverb* at `spread` 1, the three *Mono sum* on *Downmix*) and BACKLOG
(E5 deleted, X13 without `stereoReverb`; the I6 plan's list follows) are updated.

Beyond the step's text, each needed by its Design:

* **`sample/setChannels`**, a new engine command (as `sample/setLoop`), held in `SampleBank.infos`: the engine had no
  `SampleInfo` at compile time. `diffProject` sends it before any graph, and re-diffs every track when a sample's played
  count changes.
* **`structureOf`** (`diff-project.ts`) carries every structural parameter's value and a sampler's played count: a
  Spread or Layout change, or a swap to a sample of another played count, rebuilds; a swap of the same count stays
  `track/setSample`. "Rebuilds that node alone" has no mechanism before I4 (ADR-0010's install): the whole graph is
  rebuilt and every tail in it stops, as any structural edit does today; the plan-level check shows only the reverb's
  setups differ, which I4's identity rule will use.
* **A structural parameter's control commits on release** (`ParamRow.tsx`'s `ReleaseSlider`, `NumberField`'s
  `onRelease`; the DSP review): Spread is a slider, and a rebuild on every move would cut the tail up to a hundred times
  in a drag. Other parameters behave as before.
* `nodeTailSeconds` and `nodeGapSeconds` (`engine/tail.ts`) take a channel count (default 2) and read the longest over a
  lifted node's instances, as the Design's "the widest channel's spread" asks.
* The sampler's `derive` writes `midiToFrequency` and `centsToRatio` out inline: once `process` grew, V8 stopped
  inlining them and `node/sampler/curve` read 64 B/block (found with `ALLOC_SITES`). For gotchas at landing.

Found and decided in the step:

* **A file of more than two channels plays mono, not two** (the correctness review's blocker). The decoder keeps such a
  file as one averaged channel (`keepChannels`, `src/audio/decode-audio.ts`) while `SampleInfo.channels` holds the
  file's count, so the Design's `min(SampleInfo.channels, 2)` played one averaged channel twice. The played count is 2
  only for exactly two channels; the step's check "a file of more than two channels plays two" was written against a
  wrong reading of the decoder, and the wave editor's pre-load count follows the same rule. Keeping a file's first two
  channels would be a decoder change, for the owner.
* **The override set grows from 7 to 11 minus *Downmix***: *Reverb* is `lift`, and *Pan* and the sampler have an
  undeclared port, so `hasChannelOverride` (step 3's rule) gives them a Channels select (the sampler at 1 plays the
  average); `channelCounts` now applies an override only where `hasChannelOverride` allows it. For the owner, with the
  ADR-0006 rule 6 proposal.
* **Fixtures:** `shipped-signatures.json`, 60 of 272 keys, exactly the graphs holding the replaced nodes or carrying Low
  Light's modules (the Kick-duck module holds *Downmix*), shown equal to the old ones with the two types read back;
  among them Factory revisions 24, 25, 26, 28, 29. `shipped-channels.json`, 15 of 115: 10 by the renames (identical
  buffer runs), 5 (`demo/0..2`, `default/patch`, `starters/5:instrument/fx`) by one more one-channel buffer, the delay's
  `spread` automation buffer. `shipped-channels.test.ts` gains `WRITE_CHANNELS=1`.
* *Pan* on a stereo signal balances: a return using *Pan* at −1 gets √2 on the left where it placed the average
  (`send-invalidation.test`). A plain *Reverb* or compressor behind stereo now runs stereo; a compressor with a mono
  `in` and a stereo `sidechain` makes two identical channels (the widest of its inputs; ADR-0006 rule 6's "mono stays
  cheap" says nothing of a sidechain, for the owner).

Kept for later: **automation, MIDI and overrides on a structural parameter** (Spread, Layout) are offered and resolve as
automatable but do nothing (the node reads them only in `create`; snapshots and presets do recall them): whether they
leave the target lists is for the owner (ADR-0005 doesn't say). A module exposing an inner *Downmix*'s Layout as a knob
shows its outside port at the stored layout (cosmetic). *Pan* and *Downmix* build their downmix matrices at create
(about 6.7 and 3.7 µs an instance); the compressor's mix pass re-reads a per-frame mix with Mix unbuffered; the lifted
*Reverb* pair repeats *Stereo reverb*'s shared predelay (3% at the node, presets 1.02 to 1.05). Above two channels
*Pan* and *Downmix* go through `layoutOf(n)`, `discrete`, so they keep the first channels (a wire carries a count, as
the Design says; no picker reaches it). For step 7: the patcher's canvas drawing a stereo *Downmix*'s wire (the shape
says 2), the patcher's `channelCounts` call without the project's samples, the property-editor paragraph's "**Stereo**"
switch (`control-nodes-and-panels.md`), `mixing-and-routing.md`'s "Instruments are mono" (a sampler with a stereo sample
is stereo now), `docs/decisions/README.md` row 213 and `IDEAS.md`'s snapshot naming the old nodes, `reference/baselines.md`'s
`stereoReverb` rows. The edited `docs/browser-checks/` scripts pass `node --check` and were not run. From the second
rework's review: no test covers the wave editor's count for a file of more than two channels before its audio loads
(`keptChannels`, which also sizes Insert silence); an outside change arriving mid-drag and the drag ending at its start
can leave the Spread slider showing a draft until it loses focus (Chromium fires no `change`); the draft resets after
paint, not during render; the smoke spec doesn't exercise `pointercancel` or `blur` alone; the sampler's comment on a
caller handing fewer views than its count (it gets the average, not the left).

*Check:* *Reverb* at `spread` 0 on two channels gives identical channels, channel 0 bit for bit with `ef1394b`'s mono
*Reverb*; at 1 with the same signal in both channels bit for bit with *Stereo reverb* (`ef1394b`'s sha256, 44.1 and
48 kHz, blocks of 1 and 37); every line's length as the Design's rule at four rates; tails within the declared one (the
worst 22.5 s against 28.0 s); a Spread or Layout change rebuilds, another knob sends `setParam`, and across a Spread
change only the reverb's setups and buffers differ. The delay at `spread` 1: first echoes 14400, 15840, 17280 frames
for 0.3 s at 48 kHz (a tenth apart), the 8 s cap held, no click on a `spread` jump, `spread` 0 bit for bit with
`ef1394b`. *Downmix* bit for bit with *Mono sum* (with −0, NaN, Inf). *Pan* on stereo equals the strip's balance over
201 positions, on mono bit for bit with `ef1394b`. The compressor: anti-phase and hard-panned input compressed bit for
bit as the one channel alone, one channel bit for bit with `ef1394b` (`out` and `gr`, peak and RMS, sidechain, NaN),
`gr` one channel. The sampler: a stereo sample at 2 plays `channelAt` 0 and 1, each bit for bit with a mono sample of
that channel; a mono sample bit for bit with `ef1394b`; a six-channel file plays its stored average, mono; a swap of the
same played count sends `track/setSample`, of another count rebuilds. Golden: 51 renders exact; the 10 that change
(Low Light scenes 1, 5, 6, 8; Glass Rain scenes 1 to 6) are bit-identical to `ef1394b` with the reverb returns muted,
and only the Hall returns moved (Low Light's Room bit-identical), each within ±0.36 dB a channel, correlation within
0.008, no click, NaN or denormal; the Factory's three return items byte-identical (the same signal in both channels).
Their before and after WAVs, for the owner's listening check, are in the session scratchpad (`step5-listening/`, with
a README); the references are not retaken (step 7). Typecheck clean; 4471 unit tests; golden 62 with exact mode off,
52 with it (the 10 above); the allocation probe's 162 rows (`node/stereoReverb`, `/curve`, `node/monoSum` and
`node/compressor/4` gone; `node/downmix`, `node/reverb/stereo`, `node/reverb/4`, `node/pan/stereo`,
`node/sampler/stereo` new), every node and graph row 0, the scenes as at `ef1394b`. The CPU harness, ABBA against
`ef1394b` at load 2.0 to 4.1: scenes geomean 1.002 (none over 1.5%), presets geomean 1.000 (worst 1.049; the returns
1.02 to 1.05); against I2 the worst scene 1.07, the worst preset 1.04; the linked compressor 4.1 µs at two channels
against 7.7 for two lifted ones; *Pan* 4 to 5% and the sampler 5% over `ef1394b` (7% over I2); no node row over 10% but
the two that swing between two readings at HEAD and in I2 (`smooth`, `follower`). Every smoke group (267, with the new
structural-parameter spec) and the audio specs (36); link check clean. Commit `91a7abb`.

**Step 6: layouts at the ends** (junior; one engineer; two rework rounds, the second tests only, no blocker). `Track.layout`,
`ReturnTrack.layout` and `GroupBus.layout` are `mono | stereo`, written only when mono, anything else dropped with a
warning (`sanitize-layout.ts`); `Project.outputLayout` is sanitized to stereo and never written; the formats reference's
v16 row records them (no bump, ADR-0002 rule 2). `ChannelEnds` gains `output`, the owner's layout width: *Track out*'s
input takes it (default 2), and *Return in*, *Group in* and *Master in* are N-channel graph starts at `ends.input` (2
when nothing is handed) that take no override (`GRAPH_STARTS` in `channel-override.ts`). `FxGraph` and
`compileGraphPlan` take `output`. A stereo source into a mono end is the plan's `PlanSum.downmix` at *Track out*, which
is what step 7's wire mark will read ("marked" in the step's check; no UI is built). **The strip is the converter
slot**: a mono source is panned into a stereo destination on `balanceGains` (unity at centre), so a mono track is bit for
bit a stereo track with the same mono patch; into a mono destination (`monoDestination`, set per track from its group
bus's width) a stereo source is averaged and a mono one passes, at the fader's level. `AudioBoard` slots are as wide as
their owner's layout; a mono source is widened, a stereo one downmixed into a mono slot (sends into a mono return). The
board's and the strip's average is rounded to float32 before it is added, as `downmixInto` writes it, so a stereo track
into a mono bus is bit for bit the same track set to mono. **A layout change is `track/setLayout`** (a new command
carrying the flattened graph, emitted by `diffTrack` and `diffBus` before the graph's own commands; on load and in a
bounce the layout rides on `track/add`), not a `structureOf` change, since the layout is not in the patch; the engine
rebuilds the graph and remakes the board slots and the mix order. The master stays at two channels and the bounce
writes stereo. The device: `chooseDeviceOutput(requested, maxChannelCount)` (`src/audio/device-output.ts`) gives the
worklet `outputChannelCount` only and sets `channelCount`, `explicit` and `discrete` on `context.destination` when the
maximum is a whole number at least the request; a maximum below it leaves the destination at its default and sets
`EngineStatus.outputDownmix` (by the host); an unknown maximum (missing, NaN, 0) leaves it alone and claims nothing, and
a throwing setter falls back to `outputDownmix` rather than failing the start (both reviews: before this step the host
never wrote to the destination). Written after reading the Web Audio spec's `AudioDestinationNode` section and the
`AudioNode` channel attributes and their enums (the "Channel up-mixing and down-mixing" section did not come through the
fetch; `explicit` and `discrete` were taken from the enum descriptions). ADR-0006 rule 5's sentence is corrected in
place. The patcher's shape shows the four graph ends at 2 channels, as before (their ports no longer declare a count);
the CPU harness runs their node rows at 2, as I2 did. Node docs say the four ends follow the layout.

Found and decided in the step:

* **Into a mono group bus the strip ignores the pan** (its ramp and lanes run without effect): ADR-0006 rule 5's "wider
  into narrower, the documented downmix", and for mono into mono there is nothing to move. Decision 4 and the Design say
  nothing of it; `mixing-and-routing.md` says it now. For the owner, and for step 7's strip (the pan shown inert).
* A stereo track into a mono bus and the same track set to mono agree bit for bit; a stereo send into a mono return is
  the average of the stereo return's channels within 5.7e-8 (after the *Send* node, which still declares 2).

Kept for later: the Layout select, the wire marks and `mixing-and-routing.md`'s stereo-only sentences (the "Instruments
are mono" section, *Track out* a stereo sink, one stereo buffer per return, *Return in*, *Group in* and *Master in*
stereo, the strip scaling each channel, the taps) for step 7, which should also state the layout-width rule once and
where sends and the converter slot live; `reference/limits.md` has no layout line (the owner's call). A layout change
while playing cuts the graph's tails, as `setFx` does (ADR-0010's duck is I4's). The browser check of a real mono device
is not done (the Verification's "not verified"). From the performance review: no runner or scene has a mono
layout, so "mono stays cheap" is unmeasured for the new paths (every number below is stereo-ended); `StereoBus.process`
reads its width through `channelsOf` each block and the strip's `mixDown` tests `signalRight` per frame (no cost
measured); the engine writes `monoDestination` per track per block.

*Check:* a mono track at centre, at pans −1 to 1, under a pan ramp and per-frame curves, is bit for bit a stereo track
with the same mono patch; a stereo patch on a mono track is `fround((L + R) · 0.5)` at *Track out*, a `PlanSum.downmix`
there (a stereo end has none); a send into a mono return downmixes (the knobs, steady and curved, and the *Send* node),
the slot bit for bit what a mono-layout track's send gives; a stereo track into a mono bus bit for bit the same track set
to mono (each test fails with its `fround` removed); `track/setLayout` on a track, a return and a group bus rebuilds the
graph and remakes the slots at the new width, mid-play with no NaN and no click beyond the tail cut; the sanitizer keeps
mono and stereo and drops the rest, `outputLayout` to stereo; the host's choice in unit tests (maxima 0, NaN, missing,
1, 2, 8, a request of 6, a throwing setter): the destination's `channelCount`, `explicit` and `discrete` set only when
the maximum allows, the worklet given `outputChannelCount` only, `outputDownmix` on a fallback. The DSP review: all 61
references and all 19 scenes in 128-frame and mixed blocks sha256-identical to `241f59c`; every shipped track set to
mono still bounces two finite channels. Typecheck clean; 4503 unit tests; golden 62 with exact mode off, 52 with it (the
10 renders step 5 changed, awaiting the retake); signatures unmoved; the allocation probe's 162 rows, every node and
graph row 0, the scenes as at `241f59c`; the CPU harness, ABBA against `241f59c` at load 2.3 to 3.7: scenes geomean 1.005
(none over 5%), presets 1.000 (none over 10% against I2), the graph ends' node rows within 0.002 µs; every smoke group
(267) and the audio specs (36); link check clean. Commit `fee7cae`.

**The owner's calls before step 7** (2026-11-16), on the items steps 2 to 6 left "for the owner":

* The ten renders step 5 changed (the Hall returns on *Reverb* at Spread 1) are accepted by ear; step 7 retakes the
  references.
* **A structural parameter is not an automation or mapping target** (Spread, Layout): it leaves the automation-target
  and MIDI-mapping lists and stays in presets and snapshots, since a change rebuilds the graph. ADR-0005 gains the line.
* **Into a mono group bus the strip ignores the pan** (the track is averaged), as ADR-0006 rule 5's "wider into
  narrower, the documented downmix" implies; step 7 shows the pan inert there.
* **The channel override** is on the `lift` nodes (*Reverb* among them), *Track in*, the sampler and the compressor, and
  not on converters (*Pan*, *Downmix*), graph starts and ends, or `mono` nodes: *Pan* loses its Channels select (2 on a
  mono input would balance where it places).
* **A file of more than two channels** keeps playing its stored average, mono; folding it to stereo by the table at
  import is a BACKLOG item (a decoder, stored-sample and wave-editor change).
* Accepted as they are: the *arp* scene's figure (tier-dependent, re-baselined with I3b's `VoiceState` fix); *Track in*
  at 1 on a stereo clip within the last bit; no ADR-0002 line for reading an old record's `stereo: true` (the formats
  reference records it; the reader goes with I6's bump).
* ADR-0006 is edited in place in step 7: rule 3 (a parameter socket hears the downmix; a narrower non-mono signal into a
  wider input follows the table, stereo into four channels L, R, 0, 0), rule 4 (a `newest` voice→shared boundary is one
  channel and hears the downmix), rule 6 (the override set above, and decision 7's interim signature shape until I6).
  Its Context stays as it was: it describes the state the decision was made in.

**Step 7: the UI, the docs, the baselines, the references** (junior; three parts: A, the UI and code, in the main
checkout, and B, the docs and ADRs, in a worktree, in parallel, A owning `src/` and `tests/` and B `docs/`, meeting at
the UI B documents as A built it; then C, the references and the harness; A two rework rounds, one blocker; B one).
**A.** The **Layout** select in the graph editor's toolbar, after the title (after Voices on an instrument's patch tab),
on the patch and fx tabs of every track kind and a group bus's graph: Mono, Stereo, and "Quad (later)", "5.1 (later)",
"7.1 (later)", "7.1.4 (later)" disabled; the master's disabled at Stereo; one undoable edit (`setTrackLayout`,
`setGroupLayout`; stereo never written) that the sync turns into `track/setLayout`. **The wire marks** come from the
counts the engine compiles: `wireWidths(patch, modules, ends, samples)` (`src/core/patch/wire-widths.ts`) with
`graphEnds(project, owner, graph, samples)` (`src/core/project/graph-ends.ts`) gives each wire its channels, its input's
width and whether it is downmixed; a wire of two or more channels is drawn with the existing thick `wideWire` stroke
(not a double line, as the Design and decision 11 say: the thick stroke is what stereo wires already looked like), and a
**downmix marker** (a dot with an arrowhead before the input, tooltip "Downmixed: N channels into M") sits where a wider
signal meets a narrower input, a parameter socket or a mono end. Inside an open module the wires keep the ports'
declared counts and carry no mark (a module is one definition used in many places; the graph view's open path holds
module ids, not uses). The widths are keyed on a string of the graph's structure, the owner, the samples and the
modules (`wire-key.ts`), so a node drag or a knob turn doesn't recount. The owner's calls: a structural parameter
resolves `automatable: false` with its reason and `interpolation: 'hold'`, leaves the lane pickers and MIDI learn, stays
in snapshots and presets (an A/B morph switches it at the midpoint; an armed recall applies it as a base value without
recording a lane, where it threw "Recall control cannot be recorded": the correctness review's blocker; a Touch drag on
one is silent and applies as a base edit); *Pan* takes no channel override; the strip's pan is disabled and dimmed, with
a tooltip, on a track or bus whose destination is a mono group bus. Comments and JSDoc left for step 7 are corrected.
Six test files are renamed and retitled to the layout model (`patch/channel-ports`, `instrument/fx-channels`,
`dsp/nodes/channel-nodes`, `engine/audio-track-channels`, `engine/instrument-channels`, `engine/sampler-channels`), no
assertion removed. **B.** `mixing-and-routing.md`'s stereo section is now "Channels in a graph" (the layout-width rule
once, counts per wire and the marks, the policies and the override set, instruments outputting what they make with the
two boundaries, structural parameters, the strip as the converter slot with the pan inert into a mono bus, sends, the
device request); `graphs-and-nodes.md` has "Channels"; `common-changes.md` has "Declare a node's channels"; the guide
tour, `control-nodes-and-panels.md`, `control-and-automation.md`, `library-and-presets.md`, `reference/limits.md`,
`IDEAS.md` and `decisions/README.md` row 213 follow; BACKLOG X17 (a file of more than two channels folded to stereo by
the table at import). ADR-0006 rules 3, 4 and 6 and ADR-0005's line on structural parameters are edited in place as the
owner's calls say; ADR-0006's Context is left as the state the decision was made in (a first edit of its `insertOnly`
count was reverted, and the owner's-calls note above corrected: the owner had agreed to the rules, not to the Context).

Kept for later: the patcher's marks inside a module (they would need the use's context); an armed recall of only
structural entries while stopped still throws "Armed recall requires playback…" before anything is recorded (the
existing rule); `snapshots.ts` admits a structural parameter even when it is non-automatable for another reason (latent:
neither structural parameter has a socket or a panel kind); `StereoBus` keeps its name. BACKLOG X1 and STATUS still
name I3a as next: for the landing.

**C.** Before the retake, golden against I2's references failed exact on exactly the ten renders step 5 changed (Low
Light scenes 1, 5, 6, 8; Glass Rain 1 to 6; largest differences 6.7e-3 to 3.5e-2, residuals −46 to −60 dB) and passed
62 with exact mode off. The references are retaken into `docs/measurements/engine-pi-i3a/` (`references.json`, 61
fingerprints, `changed-renders.md` with the ten, their cause and the owner's listening check), rendered with
`--allow-dirty` from `414d33a` and the step's uncommitted tree (the manifest's `-dirty` folder, as I2's was); 51 of 61
hashes equal I2's. `MEASUREMENTS_CAMPAIGN` and every pointer to the current folder name `engine-pi-i3a`. The harness
after I3a is in `engine-pi-i3a/final/` (the four timing runners twice and the probe once, native runner, load 2.3 to
2.9) and `reference/baselines.md`; BACKLOG gains the *arp* row's `VoiceState` item for I3b.

*Check (the plan's Verification):* golden 62 of 62 exact against the new references, and `render-references.ts
--verify` reproduces 61 of 61 hashes; every other render exact against I2's through steps 1 to 7. The harness against
I2's baseline (mean of two runs each): scenes geomean 1.006, none over 10% (worst Low Light 6 Build 1.048); presets
geomean 1.007, none over 10% (worst 1.048); nodes geomean 0.981, none over 10% slower (the graph ends 1.07 to 1.08 at
0.04 µs; `sampler` 1.05, every run above I2's, the node step 5 grew; `smooth`, `controlDelay`, `schmitt` the known
two-figure jumpers); the node rows at N = 1 and 2 in the README (*Reverb* at two channels 8.06 µs against *Stereo
reverb*'s 7.62, the linked compressor 4.16 against 7.58 lifted); modulation geomean 0.999, one row over 10%,
`pan/constant` 1.14 (a stable +0.018 µs per *Pan* per block from step 5's mono/stereo dispatch; scenes and presets flat;
noted, not fixed). The allocation probe: 161 rows, every node row 0 (61 under a curve), the graph rows 0
(`graph/stereo-voice` among them), *no-notes* and *count-in* 0, the scenes at I2's figures (drop 1160.9, steal 79.6,
automation 35.8, arrangement 96.4, session-audio 32) but *arp* 144.68 against 140.58 (tier-dependent, step 4; the BACKLOG
item). The exit criteria: a mono patch renders identically in both channels (step 4); every shipped graph bit for bit as
at I2 but the three returns' renders (steps 2 to 6, and the ten above); a lifted node at N = 4 equals four mono runs
(step 2); the conversions follow the documented curve and table (steps 1, 5, 6); *Reverb* at Spread 1 stands in for
*Stereo reverb* by the owner's ear (2026-11-16); O2's stereo instruments (step 4's hard-left and hard-right voices through
the track). Typecheck clean; 4534 unit tests; every smoke group (271, among them the Layout select, the wire marks, the
inert pan and the structural parameter's release) and the audio specs (36) on the step's final tree; link check clean.
Not verified, as the plan says: layouts beyond stereo outside unit tests, the device fallback on a real multichannel
interface, Firefox and Safari. Commit `0abc57c`.
