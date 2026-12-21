# Mixing and routing

Insert graphs, channels and layouts, returns and sends, the master bus, the mixer (mute and solo rules) and Track audio.

## Effects on tracks (the insert graph)

Every track, instrument or audio, has an **insert graph** (`Track.fx`, a `Patch`) between its own sound and its fader:
`Track in -> effects -> Track out`. A fresh track has just the two ends wired together, which passes the sound through
bit for bit. It is the same machinery as everything else: effect nodes (filter, delay, reverb, LFO, gain) and modules
work in it unchanged (a module whose ports are `signal` goes anywhere sound goes), and one `GraphEditor` edits it in the
**Effects** tab (`PatchTarget { trackId, graph: 'fx' }`; the other graphs are `'patch'` and `'notes'`).

* **Nodes.** `trackIn` (a source that copies the track's own signal, read from `ProcessContext.input`) and `trackOut`
  (a sink). `NodeDefinition.sink` marks every node whose input is audible (`output`, `trackOut`), and
  `NodeDefinition.insertOnly` keeps *Send*, *Track in*, *Track out*, *Return in*, *Group in*, *Master in* and *Track
  audio* out of the Instrument tab's picker; *Pan*, *Width*, *Ping-pong*, *Reverb* and *Downmix* can sit in an instrument. The Effects picker leaves out
  `note`, `output` and `sampler`, which need a note. A stray one in the wrong graph is harmless: it is silent.
* **Runtime** (`FxGraph`, `core/instrument`). Made from the graph's plan (`compileGraphPlan` compiles it off the audio
  thread, in the command builder: one copy of every node, no voices), run by the executor; `process(input, frames)` returns
  what reaches the sinks. It runs every block, also when the track is idle, so reverb and delay tails ring on after the sound
  stops. `TrackRuntime` runs it over the whole block after its instrument has rendered it (`mixInto`, "Blocks and where
  events split" below); `AudioTrackRuntime` renders its clip into a scratch buffer first (the 5 ms declick tail is unchanged)
  and runs it on that. The fader comes after the graph.
* **Commands and diff.** `track/add` carries `fxPlan`; a change of wiring, of a structural parameter or of a node's channels
  sends `track/setFx` with the new plan, which is built beside the running graph and installed by node identity
  ([graphs and nodes](graphs-and-nodes.md#building-and-installing-a-graph)): the nodes that did not change keep their
  state, so a reverb's tail rings on through an edit off its path, and an edit on it dips the output once, for about 10 ms.
  The replace is followed by the value commands between the graph sent last and the new one, for the parts both have, since
  the install sets only the values the new plan stores differently from the running one, and a knob turned since then would
  outlast a recall.
  A knob or sample change sends the ordinary `track/setParam` / `track/setSample`, which the track applies to the running
  graphs (node ids are unique across a track's graphs), so turning a knob never cuts a tail. When an edit of the patch or of
  the voices changes the width of the instrument's output, the same diff sends the insert graph again, compiled at the new
  width. `diffPatch` in `sync/diff-project.ts` is one function for both slots.
* **Files.** A missing `fx` loads as the default graph (silently), a stored one goes through `sanitizePatch` in the sound
  domain, so a note node or an unknown node in it is dropped with a warning. No format-version bump was needed.
* **UI.** The **Effects** tab sits beside Instrument and Notes and works for every track. A track header shows **fx N**
  (sound effects, opens the Effects tab) and **notes N** (note-graph processing, opens the Notes tab). The graph editor's
  toolbar has a **Layout** select after the title (after the **Voices** button on an instrument's patch tab), on the patch and fx tabs of
  every kind of track and on a group bus's graph: Mono and Stereo, with "Quad (later)", "5.1 (later)", "7.1 (later)" and
  "7.1.4 (later)" disabled; the master's is disabled at Stereo. It is hidden inside a module and on a notes tab.

## Channel layouts, the pan curve and the downmix table

`core/dsp/layout.ts` is the one place for them (ADR-0006 rules 1, 3 and 7). Changing a number here changes existing mixes.

* **Layouts and order.** `mono`, `stereo`, `quad`, `5.1`, `7.1`, `7.1.4`, `ambix(order)` and `discrete(n)`, at most 16
  channels (`channelsOf` throws a `RangeError` for more, and for a name it does not know). The internal order is L R; L R SL SR;
  L R C LFE SL SR; 7.1 adds SBL SBR; 7.1.4 adds TFL TFR TBL TBR; ambix is in ACN order (`channelOrder`). A wire carries a
  count; `layoutOf(n)` is the layout a bare count stands for (mono at 1, stereo at 2, `discrete(n)` above: four channels are
  not taken for quad).
* **The pan curve.** One curve, θ = (pan + 1) · π/4, two normalizations. *Placing* a mono source (the *Pan* node,
  `placeGains`) is cos θ and sin θ: constant power, -3 dB per side at centre. A *balance* (the channel strip's pan,
  `balanceGains`) is √2 · cos θ and √2 · sin θ, exactly 1 in both channels at pan 0, so a project that never touches pan
  sounds as it did before there was one. The `Pan` node and the strip call the `...Gains` forms, which write into a
  caller-owned `Float64Array(2)`, so the audio thread makes no object. The single-gain functions they are built from stay
  inside the module.
* **The downmix table.** Web Audio's "speakers" down-mix rules (section 4.5, *Down Mixing Speaker Layouts*) define rows for
  1, 2, 4 and 6 channels only: 2 to 1, 4 to 1, 5.1 to 1, 4 to 2, 5.1 to 2 and 5.1 to 4, with the LFE dropped. The 7.1 and
  7.1.4 rows are this project's extension, not the spec's: the back pair is folded into the sides at √½ (SBL into SL, SBR
  into SR), the heights into their floor pair at √½ (TFL into L, TFR into R, TBL into SBL, TBR into SBR), then the row of
  the narrower layout applies. `downmixMatrix(from, to)` returns the matrix (rows are output channels, columns input
  channels in the internal order); `downmixInto` applies it to planar buffers without allocating, and reads only the
  non-zero coefficients, so a dropped channel never reaches the output.

  H = √½.

  | Downmix | Output rows | Worst-case gain |
  |---|---|---|
  | stereo to mono | 0.5 L + 0.5 R | 1 |
  | quad to mono | 0.25 (L + R + SL + SR) | 1 |
  | quad to stereo | L = 0.5 (L + SL), R = 0.5 (R + SR) | 1 |
  | 5.1 to mono | H (L + R) + C + 0.5 (SL + SR) | 2 + 2H = 3.41 |
  | 5.1 to stereo | L = L + H (C + SL), R = R + H (C + SR) | 1 + 2H = 2.41 |
  | 5.1 to quad | L = L + H C, R = R + H C, SL, SR | 1 + H = 1.71 (L, R), 1 (SL, SR) |
  | 7.1 to 5.1 | L R C LFE as they are, SL + H SBL, SR + H SBR | 1 + H = 1.71 (SL, SR), else 1 |
  | 7.1 to quad | 7.1 to 5.1, then 5.1 to quad | 1 + H = 1.71 |
  | 7.1 to stereo | 7.1 to 5.1, then 5.1 to stereo | 1 + 2H + H² = 2.91 |
  | 7.1 to mono | 7.1 to 5.1, then 5.1 to mono | 2 + 3H = 4.12 |
  | 7.1.4 to 7.1 | L + H TFL, R + H TFR, SBL + H TBL, SBR + H TBR, the rest as they are | 1 + H = 1.71 (L, R, SBL, SBR), else 1 |
  | 7.1.4 to 5.1 | each height into its floor pair, then 7.1 to 5.1 | 1 + H + H² = 2.21 (SL, SR), 1 + H (L, R), else 1 |
  | 7.1.4 to quad | the same, then 5.1 to quad | 1 + 2H = 2.41 (L, R), 1 + H + H² = 2.21 (SL, SR) |
  | 7.1.4 to stereo | the same, then 5.1 to stereo | 1 + 2H + H² + H + H³ = 3.97 |
  | 7.1.4 to mono | the same, then 5.1 to mono | 2 + 3H + 3H² = 5.62 |

  The worst case is the sum of the absolute coefficients of an output channel: the loudest it gets when every input is at
  full scale with the signs that add up. The rows do not sum to unity (Web Audio's do not either), so a fold of a loud wide
  mix can go above full scale. The master's soft clip (`Math.tanh`) saturates it, which is not transparent. This applies
  once a wider layout reaches the master; nothing wider than stereo does today.
* **Everything else is the discrete rule.** Any pair not in the table (the same layout, anything with `ambix` or
  `discrete`, a narrower speaker layout into a wider one) copies the first min(in, out) channels and drops or zeroes the
  rest. Mono into a wider input is the exception: it is heard in every channel (ADR-0006 rule 3). Any other up-mix goes
  through a converter node.

## Channels in a graph

A signal has as many channels as its sources make (1 to 16); nothing in a graph is stereo by default. A mono patch stays
mono through its instrument and its insert graph, and is heard in every channel only where an end needs more. The
rules are ADR-0006's.

* **A layout is the width of a graph's end, stated here once.** Wires inside a graph carry what their sources make. A
  **layout** (`mono` or `stereo`; the others exist as types, tables and tests, and no picker reaches them) fixes the
  width of the places where a graph meets the rest of the engine: the input of *Track out*; what *Return in* and
  *Group in* hand their graph, which is the width of the return's or bus's own slot on its board; the channel strip; and
  the board slots (below). A track, a return and a group bus each have a `layout` (`Track.layout`,
  `ReturnTrack.layout`, `GroupBus.layout`: `mono` or `stereo`, stereo when absent, saved only when mono). The master is
  stereo: `Project.outputLayout` holds only `stereo`, is never written, and *Master in* hands the master graph two
  channels. A signal wider than the end's layout is downmixed at *Track out* by the table
  (the plan's `PlanSum.downmix`, which the patcher marks); a mono signal reaching a stereo end is heard in both
  channels. A layout change is `track/setLayout` (carrying the graph's plan): the engine builds the new graph and installs it by identity (the nodes whose width
  the layout changes are made again), and remakes the board slots.
* **A wire carries a count, not a wire kind.** The patcher's `WireKind` is `signal`, `control` or `notes`, and any audio
  output connects to any audio input (ADR-0006 rule 3): a mono signal is heard in every channel of a wider input; a wider
  one is downmixed by the table into a narrower input or a parameter socket (the socket reads a one-channel buffer
  filled with that downmix); a narrower signal that is not mono follows the table too, which leaves the channels it
  lacks silent (stereo into four channels is L, R, 0, 0). The editor draws the count: a thin line for one channel, a
  thick one for two or more, and a downmix marker (a dot with an arrowhead before the input, tooltip "Downmixed: N channels into M") where a wider signal meets a narrower input or end
  (`ShapePort.channels` is what a node's definition or override says, and `channelCounts` the width over the whole patch;
  a module's port takes its inner port's). Inside an open module, wires are drawn by their ports' declared counts and carry no downmix marks: a module is one definition used in many places, each handing it something different. The marks show in the track's, return's, group's or master's own graph, where the owner's layout and what it hands the graph are known.
* **Channels per wire** (`channelCounts` in `core/patch/channel-counts.ts`, used by the plan and the patcher). It works
  from the sources forward; a source makes what its definition says (1 for the mono sources; the sampler, the channels of
  its sample that it plays; *Track in* what its track hands it), a `lift` node the widest of what reaches its audio inputs, a
  `mono` node 1, a `layout` node what it declares, its undeclared ports following what reaches it. An input that hears
  several sources hears the widest. A port that declares a count keeps it (`channels: 1`: `cv`, filter `cutoff`, `gr`).
  The wire carrying a count is `layoutOf(n)`: mono at 1, stereo at 2, `discrete(n)` above.
* **Buffers.** A node's port is a list of planar channel views (`NodeIO`). The plan gives every port the buffer of its
  compiled count (one view per channel in the stage's pool, `instrument/pool.ts`, any count from 1 to 16) and, for an
  input with several sources or sources of another width, sums into a buffer of its own: a mono source is added to every
  channel, a wider one through the table. What the engine's mixing hands across is planar too: a `Channels` list
  (`dsp/types.ts`), one `Float32Array` per channel, in `ProcessContext.input`, `SignalTaps.read` and `SendSink.add`,
  `FxGraph.process`'s input and output, and the buses, channel strips, taps, audio boards and master input in
  `core/engine`. Every list is made once with its buffers; none is made per block.
* **Every effect without rewriting it.** A `lift` node runs one processor per channel with the same parameters, each on
  its own channel of the node's ports (`NodeSetup.channel` says which, so a node can differ per channel); a `layout` node
  stays one instance that writes every channel it makes; a `mono` node hears the table's downmix of what reaches it and
  makes one channel. See [graphs and nodes](graphs-and-nodes.md#channels) for how a definition declares them.
* **The channel override.** `PatchNode.channels` is absent for auto (what reaches the node), or a whole count from 1 to
  16: 1 downmixes the node's inputs and runs it mono, a count above the input's widens it. It applies to the `lift`
  nodes (the filter, the EQ, the comb, the gain, the delay and *Reverb*), *Track in*, the sampler and the compressor
  (`hasChannelOverride`); not to converters (*Pan*, *Downmix*: their output is their own layout), graph starts
  (*Return in*, *Group in*, *Master in*: the width their owner's layout gives), sinks (*Track out* has its owner's layout,
  *Output* takes what reaches it), or `mono` nodes. The property editor has a **Channels** select (Auto, 1, 2, and a file's other count so it is never
  misstated; the card shows a fixed count as `2 ch`); `setNodeChannels` sets it and keeps every wire. A change is a structural edit,
  installed by identity (ADR-0010): the node is made again, and so is every node whose own channel count the change reaches (a lifted
  node has one setup per channel, so the Auto nodes behind it that take the new width are made again too); the others and their tails are kept.
* **Instruments output what their patch makes.** `Instrument.render` returns a `Channels` list of the width the patch
  makes: one for a mono patch, which is every shipped patch, and the same bits as before. *Output* is a `layout` node that
  takes what reaches it, and a voice with a *Pan*, a *Width* or a stereo sampler inside plays in stereo through its track.
  At the voice → shared boundaries a `sum` boundary carries the width of its source (the voices add channel by channel,
  so a shared node behind a stereo voice runs at two), and a `newest` boundary, which feeds a parameter table, is one
  channel: a wider voice output is downmixed into it by the table, once a block, for the newest voice. The voice sum is
  as wide as the widest voice sink, and the mix as the voice sum and the widest shared sink. When an edit changes the instrument's
  width, the same diff sends the insert graph's plan again, compiled at the new width, and it installs by identity.
* **Unison's width** ([ADR-0007](../decisions/adr/0007-voice-architecture.md) rule 3). A voice with more than one unison
  lane adds its lanes into a sum of its own, and the sum's width follows `spread`. At 0 it keeps the stage's width: a
  mono patch stays one channel, every lane added at its level, and what follows runs once. Above 0 it is at least
  stereo: a lane is placed at `position × spread` on `balanceGains` (a mono lane into both channels, a stereo one
  balanced; a stage wider than stereo is summed by level only), and the voice sum and the shared nodes behind it widen
  to match (`PlanSettings.voiceWidth`, `ChannelEnds.least`). A change of `spread` across 0 therefore changes the
  instrument's width and is built again by identity, with more than one lane only; a voice of one lane keeps its stage's width whatever
  the spread, and any other change of `spread`, `blend` or `detune` is a value (the first two ramp over 10 ms, the
  detune through the pitch's 128-frame ramp). The build is by identity, so the voice copies and the notes that sound go on, but a shared node behind the lane sum whose width changes (a shared reverb) is made again and loses its state and tail; on a mono patch the
  change of width also sends the insert graph again, compiled at the new width, which installs under a dip of its own
  output (as any change of the instrument's width does).
* **The nodes that need a word.** *Pan* places a one-channel input (constant power, -3 dB in each channel at the centre)
  and balances a two-channel one on the strip's curve (unity at the centre); more than two are downmixed to stereo first.
  *Width* (mid/side; 0 mono, 1 unchanged, 2 wider) and *Ping-pong delay* take two channels. *Downmix* turns what reaches it
  into its Layout setting (mono or stereo) through the table; stereo into mono is `(L + R) · 0.5`. *Reverb* and *Delay* are
  lifted with a **Spread** (0 to 1) that decorrelates the channels: the reverb's channel k lengthens every line by
  `round(k · spread · 23)` samples at 44.1 kHz (a structural parameter, below), so a stereo reverb at 1 has Freeverb's
  right tank and each tank hears its own channel; the delay's channel k runs at `time · (1 + k · spread · 0.1)`. The
  compressor has one linked detector: the loudest channel of its input (or sidechain) sets one gain for every channel,
  and `gr` is one channel. The sampler plays a stereo sample in two channels and anything else in one (a file of more
  than two channels is stored as its average, so it plays mono); the count is worked out from the project's samples
  when the graph is compiled (`sample/setChannels` tells the engine), and a swap to a sample of another count is a structural edit: the sampler and the nodes its width reaches are made again, the rest is kept. There is no *Stereo reverb* or *Mono sum*: a saved file that holds either loses those nodes, as any node
  of an unknown type (ADR-0014 rule 4).
* **A structural parameter** (*Reverb*'s Spread, *Downmix*'s Layout) is read once in `create`, so a change is a structural edit installed by identity: the node is made again, and so is any node whose
  setup the change reaches (a *Downmix* Layout changes the width that flows behind it, so the nodes after it, a reverb's tail among them, are made
  again); the rest of the graph and its tails are kept. It is not an automation or mapping target: it is absent from the automation target
  and MIDI mapping lists, and presets and snapshots still hold it. Its slider commits when released, so a drag does not
  make the node a hundred times. An A/B morph holds it (switching at the midpoint) rather than sweeping it, and an armed recall
  applies it as a base value without recording a lane.
* **The strip is the converter slot** between a track's layout and its destination's (ADR-0006 rule 5). Into a stereo
  destination (the master, or a stereo group bus) a mono source is panned and a stereo one balanced, both on
  `balanceGains`: unity in both channels at the centre, so a mono track sounds as a mono patch on a stereo track
  always did. Into a mono group bus a stereo source is averaged (as the table downmixes it, rounded to float32 as
  `downmixInto` writes it) and a mono one passes, at the fader's level; the pan has nothing to move there, so it is
  ignored and the strip shows it inert (disabled, with a tooltip that says why).
* **Sends and returns.** A send hands the board what the strip hands it, widened or downmixed to the return's layout: a
  mono source is heard in both channels of a stereo slot, a stereo one is averaged into a mono slot. A return's input
  is its slot at its own width, so an effect on a return runs at that width on Auto.
* **Engine.** `Track out` takes its owner's layout (two when it is stereo) and `FxGraph.process` returns that many
  channels (a mono signal reaching a stereo end is duplicated, bit for bit, so untouched tracks sound as before);
  `mixInto` adds the channels separately. The master soft clip and the peak meter are per channel; the meters stay one
  peak per strip. The bounce writes stereo.
* **The device.** The worklet node is built with `outputChannelCount` for the project's output layout (two), and the
  request goes on `context.destination` (`channelCount` set to the count, `channelCountMode: 'explicit'`,
  `channelInterpretation: 'discrete'`; `chooseDeviceOutput` in `audio/device-output.ts`), only when its
  `maxChannelCount` takes the request. Those attributes govern how a node mixes what arrives at its input, so they
  belong on the destination: the worklet has nothing wired into it, and a destination left at its default would fold a
  wider output to stereo by the "speakers" rules. Where `maxChannelCount` is known and below the request, or the
  setter throws, the engine plays two, the destination stays as the browser made it and `EngineStatus.outputDownmix`
  says so; an unknown maximum leaves it alone and claims nothing.
* **Files.** `channels` is kept only as a whole count from 1 to 16 on a node it applies to; a `stereo` key is not read
  (it goes as any field a node does not have). The library's structural signatures hold the override under its own key,
  `channels`, where it is set ([library](library-and-presets.md#snapshots-asset-revisions-and-project-presets)).
  `diffProject` counts the override as wiring (the graph is rebuilt), a knob is still a `setParam`. The layouts are
  sanitized to `mono` and `stereo`, the project's to `stereo`.
* **Audio tracks and Track in.** `Track in` is a `layout` node (ADR-0006 rule 4): its output is what its track hands it
  (`FxGraph`'s `input`, worked out when the graph is compiled: an instrument's channels, an audio track's two), or
  `PatchNode.channels` when set, and it reads `ProcessContext.input`, not its inputs. At 1 it writes the average of a
  wider input, at 2 each channel of a two-channel input (a mono input heard in both), and at any other count every
  channel, a mono input heard in each and another width through the table. The audio track runtime always hands it **two
  channels**: a two-channel scratch, the read position, fade and level worked out once per frame and both channels read
  there (`readRegionAt(sample, channel, …)`), a mono clip heard in both. So a track on Auto plays in stereo, and one
  whose `Track in` is set to 1 plays the average of the two reads (for a mono clip, the clip itself, to within the last
  bit for a stereo one). The track's tap 0 stays one signal, the average of the two channels. A new audio track's
  `Track in` is on Auto. A mono track's taps hold two channels too (a mono signal is stored in both). The examples'
  sound is held by the golden test.

## Return tracks and sends

A **return track** (`ReturnTrack`, `kind: 'return'`) has automation-only session slots and no note/audio clips: it is a volume and an insert graph that starts at
**Return in**, the sum of what other tracks have sent to it, and ends at Track out. One reverb or delay can serve many
tracks; a return track *is* the bus, so there are no bus names.

* **One primitive.** "Add this much of this signal to return track X" is `SendSink.add` (`dsp/types.ts`), implemented by the
  engine's `AudioBoard` (`engine/audio-board.ts`): one buffer per return track, as wide as its layout (two channels for a stereo one, one for a mono one), cleared before every block the
  engine mixes (`mixBlock`), added to by senders, read by the return as its
  input, made finite first (`AudioBoard.readFinite`: a non-finite sample a sender left is replaced with 0 and counted in
  `EngineStatus.nonFinite`, [ADR-0003](../decisions/adr/0003-signal-conventions.md) "Safety"; a group bus reads its members'
  board the same way, and the master's input is checked before the master graph). The **Send** node uses it from anywhere in an insert graph (its `trackId` is the return, `amount` the level, its
  input is two channels, so a mono signal is accepted and a wider one downmixed, and the board widens or downmixes it to the return's layout; where it sits is where the signal is taken, before or after other effects).
  The per-track send knobs use the same call, post-fader.
* **Return in has the width of its return's layout** (two for a stereo return), so an effect on a return runs on every
  channel on Auto (a `lift` node takes the channels that reach it; its **Channels** select fixes another count: a
  *Reverb* runs a tank per channel, its Spread decorrelating them), or use *Ping-pong delay*, *Width*; `Track in` gives
  out what its track hands it (an instrument's channels, one for a mono patch; an audio track's two) unless its
  **Channels** select fixes a count. The editor offers `Track in` on every track but returns and `Return in` only on
  returns. **Group in**, where a group bus's graph starts, is the same source under a second name at the bus's layout,
  offered only on buses.
* **Order** (`Engine.runOrder`). A track runs after the tracks it takes notes from, and a return after every track or group
  bus that sends to it (`PlayableTrack.sendTargets()`, read from the flattened insert graph). Mixing now follows that order too. A loop
  between returns degrades to the plain order (the later one reads a buffer that is not complete); the editor and files
  prevent it. Sending to a missing return does nothing.
* **Rules** are the same as for notes taken from other tracks. `sendableReturns` offers each Send the other returns that do
  not send back to its track (any track may send to any return; a return may send to a later one); `repairTrackReferences`
  (`persistence/sanitize-track-references.ts`, shared with notes) drops a Send to a missing track, to its own track, to a track
  that is not a return, or that would close a loop; `removeTrack` clears the `trackId` of Sends everywhere (also inside
  modules), and undo restores track and sends together.
* **Commands.** `track/add` has a `return` variant (`fx`, `volume`); a return's effects and volume use the same
  `track/setFx` / `setParam` / `setVolume` as other tracks. Re-pointing a Send changes the graph's structure (its `trackId`
  counts, so it is `track/setFx`); turning its Amount is a `setParam`.
* **UI.** The `+` menu adds a **Return track**; returns are drawn after the clip tracks with a dashed header, hatched empty
  slots and no stop button. The Instrument and Notes tabs say a return has neither; the Effects tab edits its graph. The
  Send node has a picker of return tracks in the property editor (`NodeShape.usesTrack` says which kind of track a node picks: `notes` or `return`).

### Send knobs

`InstrumentTrack.sends` and `AudioTrack.sends` (`SendLevels`: return track id -> 0..1, an absent id means nothing) are the
header knobs, one per existing return track. They are the same primitive as the Send node (`AudioBoard.add`), taken
**post-fader**: the engine adds the track's output times `level * volume` to the return, so turning the track down turns
its sends down, while a Send node (anywhere in the insert graph, so usually pre-fader) is not affected by the fader. The two
add together on the same return. A track's send targets for ordering are its Send nodes and its knobs.

* `setTrackSend` clamps, removes the entry at 0, ignores return tracks as senders and targets that are not returns, and
  returns the same project when nothing changes. `removeTrack` drops the entries for the removed return (undo restores
  them with the track). Dragging a knob merges into one undo step (`send:<track>:<return>`).
* `track/setSends` carries the whole record; `track/add` carries it too. Persistence reads numbers clamped to 0..1
  (`readSends`), and `repairSendLevels` drops entries for tracks that are not return tracks of the file, with a warning.
* The knobs live in the **Mixer** tab (they used to be in the session-view headers, which were too cramped): one per
  return track, labelled with the return's real name, only when return tracks exist and never on a return track; each says
  "post-fader" in its tooltip and is disabled when `mixesAfter` says it would make a loop. The model, the command and
  `setTrackSend` are unchanged.

## Blocks and where events split

`Engine.render` cuts its output into blocks of at most 128 frames, and at a loop's end and a count-in's. Each block is
mixed once (`mixBlock`): every curve handed to its target, every track in the mix order, the boards and the master, each
over the block's whole length.

* **Events are collected first, each at its frame.** Every track schedules its events for the block (`TrackRuntime.schedule`,
  `AudioTrackRuntime.schedule`) into a list of its own (an instrument's `scheduled`; the audio tracks' starts and stops share
  one), each with the frame the beat rounds to. The planning horizons (at an audio track's starts, stops and one-shot ends)
  and the per-frame cadence of the tracks with note controls stay as they are, for scheduling only: they decide what is
  collected, not where the mix is cut. A live note has no frame: a command queues it, and it lands at the start of the next
  block.
* **An event splits only its own track.** An instrument track runs its notes as it renders: its global and voice stages
  render the frames up to the next note, the note runs, and they go on; the voices add into the voice sum and the `sum`
  boundaries at the segment's offset, the newest voice's buffers are copied there, and the global outputs the shared stage
  reads are assembled the same way. The shared stage, the insert graph, the strip, the sends and the boards then run the
  block whole, and so does the master. A block without a note of its own is one segment with no copy. An audio track starts
  and stops its clips at their frames inside its own playback and runs its insert graph over the whole block. A note on one
  track, an arpeggio in 32nd notes among them, leaves every other track rendering whole blocks.
* **A parameter's ramp** (a block-rate parameter's, the filter's and the EQ's 16-frame cadence, the sets' ramps) therefore
  runs over the whole block in every stage but an instrument's own global and voice stages, where it restarts at its own
  notes.
* **Curves** (automation) are planned for the whole block and handed to their targets once; a lane's hand-back keeps its rule
  (a target's value after the lane ends), and ramps when it falls at a frame after 0 in the block.
* **Where a released voice is freed** is the end of one of its instrument's renders, so a voice runs up to a render longer
  than it did when every track was split at every note.

## The master bus

`Project.master` (`MasterBus { fx: Patch }`) is an insert graph on the final mix: `Master in -> effects -> Track out`, in
stereo (two channels at the project's output layout), with the same graph editor, modules and persistence as every other graph (`PatchTarget { master: true }`). Nothing
sends to it; it just processes what the tracks and returns have summed.

* **Engine.** `Engine.render` runs the master `FxGraph` on each block of the mix after the tracks are mixed (`processMaster`)
  and before the sample preview (an audition is not part of the mix) and the output soft clip, so a limiter or glue reverb
  sits where it should. It runs every block, so tails ring on after the tracks stop. The engine starts with a pass-through
  graph; `master/setFx` carries a new plan, installed by node identity under a dip of the master's output (the nodes that did not change keep their tails), `master/setParam` and `master/setSample` are the knob and picker
  changes. `diffProject` sends `master/setFx` when a project is loaded, then only what changed, by the same function that
  diffs track graphs (`diffPatch('master', ...)`).
* **Nodes.** `Master in` is the same source as `Return in` and `Group in` (one implementation, three names), at two channels. The master's picker
  has `Master in`, not `Track in`, `Return in` or `Send` (the returns are mixed before the master, so there is nothing to
  send to).
* **Project.** The default graph comes with every new project, files without one load with it silently, and a stored one
  goes through `sanitizePatch`. Modules, `moduleUsage` ("Master" is listed as a user), `removeSample` and `removeTrack`
  treat it like any track's graph.
* **UI.** A **Master** strip ends the session grid (select it to open its graph in the Effects tab; the tab then edits
  `GraphEditor owner="master"`); `useSelectionStore.master` says it is selected. The Mixer tab ends with a master strip too.
* **Master volume.** `MasterBus.volume` (0..1, absent = 1) is a gain applied in `processMaster` right after the master
  graph and before the soft clip, so it scales the final mix exactly. The sample preview skips it, like it skips the graph
  (an audition is not part of the mix). `master/setVolume`; `diffProject` sends it on load and on change. There is still no
  limiter: the soft clip is the only one.
* **The metronome** (`core/engine/metronome.ts`) is mixed in after each block's `processMaster`, beside the preview and
  before the soft clip, so effects and the master fader never touch it. While the transport plays, in either mode, it
  starts a click on the first sample at or after each whole beat (a click running past a block goes on into the next):
  a 25 ms sine with a 1 ms attack and an exponential decay, 1500 Hz on the first beat of a bar (4/4) and 1000 Hz on the
  others. A loop jump makes the next click the loop start's beat. `transport/metronome { on, level }` (level in dB, −40
  to 0, default −12) sets it; it starts off and is not part of the project, so `diffProject` never sends it: the
  browser preference is sent by `app/project-sync`, and a bounce, which builds its own engine from the project, never
  clicks.
* **The count-in** (`transport/countIn { bars, then }`) clicks through the same metronome, at its level, **even while it
  is off**: the count-in's own beats, −4 × bars up to −1, the bar's first beat higher. While it runs the transport is
  stopped, so clips are silent and live notes sound; at its end the block is split and `then` (▶, a clip or scene
  launch, or an arrangement play) starts the transport on that exact frame. A bounce never sends it.

## Mixer

The **Mixer** tab (`ui/mixer/`, view `mixer`) is a row of vertical channel strips: every shown track in the order of
`trackRows` (clip tracks group by group, then returns), then the master. Groups are bands over their members' strips; a
bus has a strip of its own, first under its band, and a collapsed group is one strip, its bus's or a narrow one with M
and S for a folder (see "Tracks and groups"). An expanded folder's band has its M and S. A strip has the track's name (select), an fx badge (opens the Effects tab),
pan, one send knob per return, **M**ute, **S**olo, the fader and a level meter. The session grid keeps its header volume
slider (the same `track.volume`) and gains no other control; its header only strikes through the name of a muted track
(muted by its own flag or through a group).

* **Strips share their parts.** `ChannelStrip.tsx` exports `PanControl`, `SendKnobs`, `FaderRow`, `MuteSolo` and
  `OutputLine`, fed by a small `StripOwner` (`owner`, `name`, `volume`, `pan`, `sends?`), so a track's strip and a
  bus's (`BusStrip.tsx`) draw the same controls. Under the name, a bus shows where it sums into (*→ Drums*, *→
  Master*), and a member does when that isn't the master. A strip muted or soloed only through a group lights its M or
  S halfway (`data-through-group`), so the cause shows on the group.

* **Model.** `TrackBase` gets optional `pan` (-1..1), `muted` and `soloed`, and `MasterBus` an optional `volume`. They are
  saved only when they differ from the default (centre, false, false, 1): `setTrackPan` & co. delete the key when the value
  returns to the default, and the sanitizer writes none for a default, so old files load identically and the format version
  did not change. Edits clamp and return the same project when nothing changes (no empty undo step). Pan drags merge into one
  undo step (`pan:<track>`), so do master-fader drags (`master-volume`); mute and solo are single steps.
* **Channel strip** (`engine/channel-strip.ts`). Every `PlayableTrack` has a `strip` holding fader, pan, mute, solo, the
  engine-decided `audible` flag, the send gate and the peak. A runtime runs its insert graph and writes its taps as before,
  then hands its signal (its layout's channels) to `strip.mixInto`, which scales it by `volume` and the pan gains and adds it
  to the buses; it is the converter slot described under "Channels in a graph". **Pan law**: the balance curve of the layout section above, exactly 1 at pan 0 (`balanceGains`), for a mono source panned into a stereo destination and for a stereo one balanced. Pan is after the insert graph, next to the fader; **sends stay post-fader and are not
  panned** (they carry the track's signal to the return as before). Into a mono destination (a mono group bus) the strip averages a stereo track by the table and passes a mono one, and the pan has no effect there: the Mixer's pan control shows it inert.
* **Smoothing** (ADR-0004 "Rates and smoothing" rule 4). A fader, pan or send level set from outside (`track/setVolume`,
  `track/setPan`, `track/setSends`, an override, a lane handing its value back at a stop or inside a planning horizon) ramps over
  10 ms from where it is (`strip.setVolumeAt`, `strip.setPanAt`, `SendKnobs.set`, with `instrument/smoothing.ts`'s ramp), as a
  node parameter does; so does the master fader (`master/setVolume`, in `processMaster`). Their knobs are linear (the fader law
  is linear 0..1, the pan −1..1, a send level 0..1), so the ramp is a line in the value itself. A curve is never smoothed and
  ends a ramp; a lane stopping inside a horizon hands its value back in its curve's frames and the strip runs the ramp on
  (`handBackVolumeAt`, `peekVolume`). The values a track is built with, any set before its strip's first block and a level that
  is not a finite number are taken at once or ignored. A `track/setSends` that only moves levels (the same returns, in the same
  order) changes them in place, 16 bytes a level for reading each out of the command's record (BACKLOG X10); one that adds or
  removes a return rebuilds the knobs and may reorder the mix, as before.
* **Mute** silences the track everywhere it is heard: its output *and* its sends (both the knobs and the Send nodes in its
  graph, through a per-track `SendGate`). Its insert graph keeps running, so tails ring on, and its taps are still written,
  so Track audio nodes that read it keep working. Only what it adds to the output is silenced.
* **Solo** is "solo in place". When any channel is soloed, a channel is heard only if it is soloed, or it is a **bus fed
  by a heard channel**, or a **return fed by a heard channel** (so a soloed track keeps its group's bus and its reverb,
  however deep: the set grows until nothing changes). A muted return or bus stays muted.
* **Through groups.** The rules apply to **effective** flags (`mixRouting`): a track or a bus is muted when it or any
  enclosing group is, soloed likewise. So muting a group, folder or bus, silences its members everywhere they are heard,
  sends included, and soloing a group solos its members and its bus. Rules, in full, for tracks, returns and buses:
  * no solo anywhere: heard = not muted;
  * under solo, a soloed channel is heard; a bus fed by a heard channel is heard unless muted; a return fed by a heard
    channel through an open send is heard unless muted;
  * a **soloed return** is heard, and channels that send to it keep sending to it even though they are not heard
    themselves (solo a reverb to hear only the wet signal). A bus that sends to it gets nothing from members that are
    not heard, so its share of the wet signal goes;
  * a channel that is both muted and soloed is heard (solo wins); a soloed member of a muted bus is then heard only
    through its own sends;
  * a send from X to return R is open when X is soloed, or X is not muted and (X is heard or R is soloed). A member's
    output into its bus is not a send: it follows whether the member is heard.
  `mixState(channels)` (`engine/mix-state.ts`) is these rules as a pure function, with table tests;
  `Engine.updateMixState` calls it when a mute, solo, output, track, send or graph changes (`mixStateStale`), never per
  sample. The result is each strip's `audible` and its set of blocked send targets.
* **Fades.** A strip that starts or stops being heard fades over 5 ms from the next block's start, and so does
  each send it is blocked from or unblocked to (the gate's fade per return): a switch's fade (ADR-0008 rule 4, a raised
  cosine, turned round from its level when the change is undone halfway; `engine/mix-fade.ts`). The engine moves every
  strip's fades on by the block before it mixes it (`ChannelStrip.startBlock`, whether the track mixes or is held), so a
  fade counts frames whatever the block cuts, and a Send node, which sends before the strip mixes, reads the block's gains.
  The meter reads the faded signal. A strip's first block takes its state at once, so a project loaded, a track added or
  a render started with a track muted is silent from its first frame; so is a send added to a track already blocked from
  it. With no fade moving the strip and the gate run the paths they ran before, bit for bit.
* **Buses in the engine.** A bus is a channel in the engine's track map, keyed by its group id: `GroupBusRuntime`, which
  shares the return's input, graph and taps code (`StereoBus`) and adds real send knobs. Each channel has an output (a
  bus id or none, in the engine's `routes`); `mixBlock` hands it its destination: the master's arrays at the block's
  offset, or its bus's slot on a second `AudioBoard` (`outputs`, views made at `sync` by `channels(id)`) at offset 0. A
  channel whose bus isn't there mixes into the master. The mix order puts a bus after the channels that sum into it.
* **Commands.** `track/setPan`, `track/setMute`, `track/setSolo`, `master/setVolume`, small and separate like
  `track/setVolume`; `track/add` carries the three track fields too (so a project loaded with a muted track starts muted),
  and an `output`. A bus is `track/add` kind `group`, then the same `track/*` commands with the group id;
  `track/setOutput` moves a channel to another bus. `diffProject` sends mute, solo and output through `mixRouting` of
  both projects, for every channel: a group's mute is one `track/setMute` per member, a track moved into a bus group one
  `track/setOutput`. `diffTrack` compares pan with its default, so a field that appears or disappears is a command only
  if the value changed.
* **Meters.** `EngineStatus.peaks` is a record track or bus id -> the loudest sample the channel *added to its output* (the
  master, or its bus) since the previous status, after fader, pan, mute and solo (zero for a track that is not heard), read-and-reset like `peak`. The
  master strip shows `peak`. The bars are drawn by `LevelBar` from the status store (~30 Hz): the engine reports raw peaks and
  the bar falls with a fixed factor per update, on a dB scale (the raw value is in `data-peak`).
* **Fader law.** The stored volume is linear 0..1, as before; the control is linear too (no dB taper yet).
* **Files.** `sanitizeTrack` reads `pan` (finite, clamped), `muted` and `soloed` (only a real `true` counts) and the
  master's `volume` (clamped, anything else is 1).

## Track audio (taking another track's sound)

The **Track audio** node is the audio mirror of *Track notes*: a source in an insert graph (two channels) that plays another track's
sound, `Take` before or after that track's own effects (both before its fader, so a track turned all the way down can still
be used). It makes parallel chains possible (process a copy of a drum loop differently on another track) and modulation
(through *Downmix* into a Gain's CV the other track scales this one). The **Envelope follower** node turns a signal's
level into a control, and the **Compressor** node ducks one sound under another (its `Sidechain` input, whose loudest channel
it listens to, with a gain-reduction out for metering).

* **Engine** (`engine/audio-taps.ts`). Each track writes its sound before and after its insert graph to `AudioTaps`, one two-channel
  buffer each (a mono signal is stored in both), only for tracks someone reads; Track audio nodes read it through `ProcessContext.taps`. Like the sends board
  it is cleared before every block the engine mixes (`mixBlock`), which is why the master graph, which runs after the
  tracks, has no Track audio node. A return track can be taken too (its `before` is its input, its `after` its output).
* **Two orders.** Notes are passed on before any sound is mixed, so the engine keeps two orders: the schedule order (a track after
  the tracks it takes notes from) and the mix order (a return after the tracks that send to it, a track after the tracks it
  takes audio from). A notes loop and a sound dependency in opposite directions are therefore not a loop.
* **Rules** (`project/mix-order.ts`). `mixDependencies(track)` = the tracks it takes audio from, plus for a return the tracks that
  send to it (Send nodes and send knobs). `audioSourceTracks` offers each node every other track that is not mixed after its
  own, `sendableReturns` every return that is not mixed before the sender, and `setTrackSend` refuses a knob that would
  loop (the header disables it). `repairTrackReferences` applies the same test to files (a pointer to a missing track, to its
  own track or that closes a loop is dropped, one at a time, with a warning), and `repairSendLevels` to the knobs.
  `removeTrack` clears the inputs that took from the removed track, also inside modules.
* **UI.** The node has a track picker (`NodeShape.usesTrack: 'audio'`) and a Take choice.
