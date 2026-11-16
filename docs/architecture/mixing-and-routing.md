# Mixing and routing

Insert graphs, stereo, returns and sends, the master bus, the mixer (mute and solo rules) and Track audio.

## Effects on tracks (the insert graph)

Every track, instrument or audio, has an **insert graph** (`Track.fx`, a `Patch`) between its own sound and its fader:
`Track in -> effects -> Track out`. A fresh track has just the two ends wired together, which passes the sound through
bit for bit. It is the same machinery as everything else: effect nodes (filter, delay, reverb, LFO, gain) and modules
work in it unchanged (a module whose ports are `signal` goes anywhere sound goes), and one `GraphEditor` edits it in the
**Effects** tab (`PatchTarget { trackId, graph: 'fx' }`; the other graphs are `'patch'` and `'notes'`).

* **Nodes.** `trackIn` (a source that copies the track's own signal, read from `ProcessContext.input`) and `trackOut`
  (a sink). `NodeDefinition.sink` marks every node whose input is audible (`output`, `trackOut`), and
  `NodeDefinition.insertOnly` keeps the two ends out of the Instrument tab's picker. The Effects picker leaves out
  `note`, `output` and `sampler`, which need a note. A stray one in the wrong graph is harmless: it is silent.
* **Runtime** (`FxGraph`, `core/instrument`). Compiles the whole patch to a plan (`compileGraphPlan`: one copy of every
  node, no voices) run by the executor, and `process(input, frames)` returns what reaches the sinks. It runs every block, also when the track is idle,
  so reverb and delay tails ring on after the sound stops. `TrackRuntime` runs it on `instrument.render()`;
  `AudioTrackRuntime` renders its clip into a scratch buffer first (the 5 ms declick tail is unchanged) and runs it on
  that. The fader comes after the graph.
* **Commands and diff.** `track/add` carries `fx`; a change of wiring sends `track/setFx` (the graph restarts, and so
  do its tails); a knob or sample change sends the ordinary `track/setParam` / `track/setSample`, which the track applies
  to its patch and its insert graph alike (node ids are unique across a track's graphs), so turning a knob never cuts a
  tail. `diffPatch` in `sync/diff-project.ts` is one function for both slots.
* **Files.** A missing `fx` loads as the default graph (silently), a stored one goes through `sanitizePatch` in the sound
  domain, so a note node or an unknown node in it is dropped with a warning. No format-version bump was needed.
* **UI.** The **Effects** tab sits beside Instrument and Notes and works for every track. A track header shows **fx N**
  (sound effects, opens the Effects tab) and **notes N** (note-graph processing, opens the Notes tab).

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

## Stereo

Instruments are mono; stereo starts in the insert graph, so a pan, a wide reverb or a ping-pong delay can sit on any
track. Samples keep one or two channels (round 11a, below), and an audio track hands both to its insert graph once its
`Track in` runs in stereo. It reuses the typed-port machinery the note graph introduced.

* **Width is not a wire kind**: the patcher's `WireKind` is `signal`, `control` or `notes`, and any audio
  output connects to any audio input (ADR-0006 rule 3): a narrower signal is heard in every channel of a wider input, a
  wider one is downmixed by the table into a narrower input or a parameter socket. A shape's port carries the channels
  the node alone says (`ShapePort.channels`: a declared count, or the node's override), which draws a wire of more than
  one channel thicker; a module's port takes its inner port's. The width `channelCounts` works out over the whole patch,
  and a downmix marker, are not drawn yet.
* **Buffers**. A node's port is a list of planar channel views (`NodeIO`). The plan gives stereo ports
  two-channel buffers (two planar views, one after the other, in the stage's buffer pool, `instrument/pool.ts`) and, for a stereo
  input with several sources or a mono source, sums into a buffer of its own (a mono source is added to both channels).
  What the engine's mixing hands across is planar too: a `Channels` list (`dsp/types.ts`), `[mono]` or `[left, right]`, one
  `Float32Array` per channel, in `ProcessContext.input`, `SignalTaps.read` and `SendSink.add`, `FxGraph.process`'s input and
  output, and the buses, channel strips, taps, audio boards and master input in `core/engine`. Every list is made once with
  its buffers (a mono source is added to both channels, as before); none is made per block. The nodes at those boundaries
  (`trackIn`, `returnIn`, `send`, `trackAudio`) read and write channel by channel. There is no single-array stereo layout
  left.
* **Every effect without rewriting it.** `PatchNode.channels`, the channel override (ADR-0006 rule 6): absent is auto,
  what reaches the node; a whole count from 1 to 16 fixes it, 1 downmixing its inputs. On a node it applies to
  (`hasChannelOverride`: a `lift` node, or a `layout` node with a port that declares no count: *Track in*, *Pan*, the
  compressor, the sampler; not *Downmix*, whose output is its Layout setting's) it sets the
  node's count: for a `lift` node the plan and the executor create one processor per channel with the same parameters,
  each on one channel of the node's ports; a `layout` node stays one instance that writes every channel (*Track in*'s
  output). A port
  that declares one channel (`channels: 1`: `cv`, filter `cutoff`) stays one mono signal that every channel follows, so one LFO moves all. The property editor has a
  **Channels** select (Auto, 1, 2; the card shows the fixed count); `setNodeChannels` sets it and keeps every wire.
* **The stereo nodes** (all of them can sit in an instrument too): *Pan* (a mono input placed at constant power, -3 dB in
  each channel at the centre; a stereo input balanced on the strip's curve, unity at the centre), *Width* (mid/side; 0 mono,
  1 unchanged, 2 wider), *Ping-pong delay*, and *Downmix* (what reaches it through the downmix table below into its Layout
  setting, mono or stereo; stereo into mono is `(L + R) · 0.5`). *Reverb* and *Delay* are lifted, one tank or line per
  channel, with a **Spread** (0 to 1) that decorrelates the channels: the reverb's channel k lengthens every line by
  `round(k · spread · 23)` samples at 44.1 kHz (a structural parameter: a change rebuilds the graph), so a stereo reverb at 1 has
  Freeverb's right tank and a mono source comes out with different channels yet a sum that is a clean reverb; the delay's
  channel k runs at `time · (1 + k · spread · 0.1)`. The *Compressor* has one linked detector: the loudest channel of its
  input (or sidechain) sets one gain for every channel. The *Sampler* plays a stereo sample in two channels, worked out
  from the project's samples when the graph is compiled. There is no *Stereo reverb* or *Mono sum*: *Reverb* at Spread 1
  (each tank hearing its own channel) and *Downmix* take their place, and a saved file that holds either loses those nodes,
  as any node of an unknown type (ADR-0014 rule 4).
* **Engine.** `Track out` is a stereo sink and `FxGraph.process` returns two channels (a mono signal reaching it is
  duplicated, bit for bit, so untouched tracks sound as before); `mixInto` adds the two channels separately. The master
  soft clip and the peak meter were already per channel.
* **Files.** `channels` is kept only as a whole count from 1 to 16 on a node it applies to; an older file holds
  `stereo: true`, read as 2 (no format bump), and only `channels` is written back; so do older library catalogs and
  bundles (`readLegacyChannels`). The library signs it in the shape
  `stereo` had (`stereo` is whether it is 2, the count added only for another value), so every signature and link of
  earlier content holds, until the library's catalog and bundle are next bumped. `diffProject` counts the override as wiring (the graph is rebuilt), a knob is still
  a `setParam`.
* **Decision for later.** A return track starts from a stereo source (its sends are stereo), so it will have its own
  `Return in` node rather than reuse the mono `Track in`; an effect on a return then runs on both of its channels, on Auto.
* **Stereo samples on audio tracks** (round 11a). `Track in` has the Channels select. It handles the layout itself (a
  `layout` node, ADR-0006 rule 4): its output is what the track hands it (`FxGraph`'s `input`, worked out when the graph is
  compiled: an instrument's channels, an audio track's two), or `PatchNode.channels` when set, and it reads
  `ProcessContext.input`, not its inputs. In stereo it writes each channel from that channel of a stereo input, and a mono input is heard in both; in mono it reads a mono input as it is and a
  stereo one as the average; at any other count every channel is written, a mono input heard in each and a wider or
  narrower one through the downmix table. The audio track runtime always hands it **two channels**: a two-channel scratch,
  the read position, fade and level worked out once per frame and both channels read there (`readRegionAt(sample, channel,
  …)`), a mono clip heard in both. So a track on Auto plays in stereo, and one whose `Track in` is set to 1 plays the
  average of the two reads (for a mono clip, the clip itself). The track's tap 0 stays one signal, the average of the two channels. A new audio track's `Track in` is on Auto; an
  instrument track's `Track in` gives out the instrument's channels, one for a mono patch, and the track builds its insert
  graph again when an edit changes them. The examples' sound is held by the golden test.

## Return tracks and sends

A **return track** (`ReturnTrack`, `kind: 'return'`) has automation-only session slots and no note/audio clips: it is a volume and an insert graph that starts at
**Return in**, the sum of what other tracks have sent to it, and ends at Track out. One reverb or delay can serve many
tracks; a return track *is* the bus, so there are no bus names.

* **One primitive.** "Add this much of this signal to return track X" is `SendSink.add` (`dsp/types.ts`), implemented by the
  engine's `AudioBoard` (`engine/audio-board.ts`): one stereo buffer per return track, cleared before every stretch the
  engine mixes (`mixSegment`, so it follows the segments a block is split into), added to by senders, read by the return as its
  input, made finite first (`AudioBoard.readFinite`: a non-finite sample a sender left is replaced with 0 and counted in
  `EngineStatus.nonFinite`, [ADR-0003](../decisions/adr/0003-signal-conventions.md) "Safety"; a group bus reads its members'
  board the same way, and the master's input is checked before the master graph). The **Send** node uses it from anywhere in an insert graph (its `trackId` is the return, `amount` the level, its
  input is stereo so a mono signal is accepted; where it sits is where the signal is taken, before or after other effects).
  The per-track send knobs use the same call, post-fader.
* **Return in is stereo**, so an effect on a return runs on both channels on Auto (a `lift` node takes the channels that
  reach it; its **Channels** select fixes another count: a *Reverb* runs a tank per channel, its Spread decorrelating them), or use *Ping-pong delay*, *Width*; `Track in` gives out what its track hands it (an instrument's
  channels, one for a mono patch; an audio track's two) unless its **Channels** select fixes a count. The editor offers `Track in` on every track but returns
  and `Return in` only on returns. **Group in**, where a group bus's graph starts, is the same stereo source under a third
  name, offered only on buses.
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

## The master bus

`Project.master` (`MasterBus { fx: Patch }`) is an insert graph on the final mix: `Master in -> effects -> Track out`, in
stereo, with the same graph editor, modules and persistence as every other graph (`PatchTarget { master: true }`). Nothing
sends to it; it just processes what the tracks and returns have summed.

* **Engine.** `Engine.render` runs the master `FxGraph` on each block of the mix after the tracks are mixed (`processMaster`)
  and before the sample preview (an audition is not part of the mix) and the output soft clip, so a limiter or glue reverb
  sits where it should. It runs every block, so tails ring on after the tracks stop. The engine starts with a pass-through
  graph; `master/setFx` replaces it (restarting its tails), `master/setParam` and `master/setSample` are the knob and picker
  changes. `diffProject` sends `master/setFx` when a project is loaded, then only what changed, by the same function that
  diffs track graphs (`diffPatch('master', ...)`).
* **Nodes.** `Master in` is the same stereo source as `Return in` and `Group in` (one implementation, three names). The master's picker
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
  then hands the stereo signal to `strip.mixInto`, which scales each channel by `volume` and the pan gains and adds them to the
  buses. **Pan law**: the balance curve of the layout section above, exactly 1 at pan 0 (`balanceGains`). Pan is after the insert graph, next to the fader; **sends stay post-fader and are not
  panned** (they carry the stereo signal to the return as before). Into a mono destination (a mono group bus) the strip downmixes a stereo track by the table and passes a mono one, and the pan has no effect there.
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
* **Buses in the engine.** A bus is a channel in the engine's track map, keyed by its group id: `GroupBusRuntime`, which
  shares the return's input, graph and taps code (`StereoBus`) and adds real send knobs. Each channel has an output (a
  bus id or none, in the engine's `routes`); `mixSegment` hands it its destination: the master's arrays at the stretch's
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

The **Track audio** node is the audio mirror of *Track notes*: a stereo source in an insert graph that plays another track's
sound, `Take` before or after that track's own effects (both before its fader, so a track turned all the way down can still
be used). It makes parallel chains possible (process a copy of a drum loop differently on another track) and modulation
(through *Downmix* into a Gain's CV the other track scales this one). The **Envelope follower** node turns a signal's
level into a control, and the **Compressor** node ducks one sound under another (its `Sidechain` input, whose loudest channel
it listens to, with a gain-reduction out for metering).

* **Engine** (`engine/audio-taps.ts`). Each track writes its sound before and after its insert graph to `AudioTaps`, one stereo
  buffer each, only for tracks someone reads; Track audio nodes read it through `ProcessContext.taps`. Like the sends board
  it is cleared before every stretch the engine mixes (`mixSegment`), which is why the master graph, which runs on the whole
  block, has no Track audio node. A return track can be taken too (its `before` is its input, its `after` its output).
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
