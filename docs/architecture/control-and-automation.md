# Control targets and automation

How a parameter is addressed and what value it effectively has, clip and return/master automation lanes, and touch recording.

## Shared control targets and effective values

`core/control` is the common framework-free control model. A `ControlTarget` names a track, group or master owner and
either an instrument (`patch`), note (`notes`) or insert (`fx`) graph, a mixer control (volume, pan, send with return
ID), or an instrument track's pitch bend, pressure or a CC ([expression lanes](#expression-lanes-pitch-bend-pressure-and-cc)). Returns use their track IDs; a group (`{ kind: 'group', groupId }`) is its bus. `controlOwnerId(owner)` is the id
an owner has in the project and the engine. Graph targets carry an ordered path of `{ nodeId, moduleId }` uses, the leaf node ID,
expected node type and parameter ID. Names, panel order and canvas positions never enter identity. Canonical keys
serialize these fields in a fixed order. Resolution checks every use before flattening and refuses ambiguous flat IDs;
a replaced module or node type is incompatible, while absent nodes, parameters, returns and owners are missing.

`enumerateControlTargets` walks graphs and nested definitions, including independent XY axes, and lists every parameter (what snapshots read); `enumerateAutomationTargets` is the same list for lane pickers, without the parameters latched as `'set'` (a seed, the voices: a curve on one is a value it never reads as a set, so a lane would do nothing), and neither *Show automation in clip* nor *Show automation on timeline* is offered on those. A `'rise'` one, the Switch's `on`, follows a curve as its state and stays offered. Nor is a `structural` parameter offered (a *Reverb*'s Spread, a *Downmix*'s Layout: a change rebuilds the graph, so a lane or a MIDI mapping on it would cut the graph's tails over and over); it stays in what snapshots and presets read and recall. An A/B morph holds it (switching at the midpoint) rather than sweeping it, and an armed recall applies it as a base value without recording a lane. Resolution provides the
live `ParamSpec`, authored base, availability for performance and linear/hold interpolation. Scale conversion reuses
`dsp/param-scale` (linear, logarithmic and exponential), clamps and snaps, and selectors use their configured count.
Control configuration parameters can be inspected but are unavailable for performance. A parameter with a binding remains
wire-driven (one with only routes keeps its knob and is automatable): base edits still work, but runtime override is refused with “target the upstream control.” Detection uses
the flattened graph, so wires crossing module boundaries retain the same rule.

**Switches are targets.** A node's `active` is a parameter its registry appends ([switching parts off](graphs-and-nodes.md#switching-parts-off)),
so it resolves like any other: a snapshot captures it, a preset holds it, a MIDI mapping or a lane can drive it, and a wire on its
socket drives it (above 0.5 is on). A module use's `active` is a graph target whose node is the use itself (`nodeType: 'module'`,
`paramId: 'active'`; no other parameter belongs to a use, its knobs are the inner nodes' targets). Its value is the use's own
`params.active` (an empty path) or a saved control value (a use inside other uses), else what an outer knob that exposes it gives,
else on. The engine finds a use by its flat id among the plan's scopes, so `track/setParam`, automation and MIDI reach it as they reach
a node. **A boolean holds**: every boolean parameter (a `step` of 1 over 0 to 1: `active`, a *Switch*'s `on`) interpolates by `hold`,
so a morph switches it at its midpoint and an automation lane on it steps at its points, and never passes through a value between.

`editControlBase` is a pure edit with an explicit result. Root/mixer edits use existing document fields. Values inside a
module use go in optional `Project.controlValues`, a list of target/value records; they never edit the shared definition.
Old exposed knob/control values on module uses remain defaults until an explicit target value supersedes them.
Format **v2** added this field (its v1 migration went with the chain at v16). The parser bounds the list (4096), path
length (32) and ID lengths, rejects malformed values with warnings, deduplicates by canonical key and retains well-formed
unavailable references. The committed `v16-instance-values` fixture round-trips. Group/unlink rewrite saved routes, including all uses
when editing a shared definition. `remapControlTarget`/`remapControlValues` accept explicit routes and owner/node/module/
return ID maps for duplication and future asset insertion, validate the destination and report failures without guessing.
Deleting/replacing a graph leaves references explicitly unavailable rather than matching nodes by labels or position.

`projectWithControlValues` builds an ephemeral engine projection, applying saved instance values and then active
runtime overrides. `diffProject` applies saved instance values for both live and offline rendering. `state/control-store`
holds only transient overrides; `app/project-sync` subscribes separately and diffs successive effective projections.
It never writes the project, history or autosave. Release restores the latest base, transport stop releases all overrides,
document replacement/reset releases ownership, and edits that remove/invalidate/wire a target drop its live override.
The project store's `documentEpoch` is unsaved lifecycle metadata for this purpose. Offline exports use authored bases.
Instrument/insert `track/setParam` commands carry graph scope so equal IDs across domains cannot affect each other;
legacy unscoped commands retain their behavior. Runtime instrument parameters are kept across voice-count rebuilds.

`createControlGesture` gives panel instance, graph/property and mixer controls one shared transaction path, committing an XY
change atomically. Explicit begin/end boundaries use a unique merge key with no duration cutoff: long drags undo once,
and consecutive gestures do not merge accidentally. Wheel bursts use an 800 ms inactivity boundary. Pointer cancellation ends the gesture and keeps its latest value;
undo restores its starting value. Shared-definition panels keep the graph editor's authoring path. Panel, property and mixer
`EffectiveValue` outputs show active Read/override values, show the base in a tooltip and provide re-enable/release, and a parameter a wire moves
shows what the engine holds for it as *Modulated: x* while a graph editor of its owner is open ([control nodes and panels](control-nodes-and-panels.md)). The pure
`effectiveControlReadouts` helper returns only active compatible overrides rather than every parameter on every frame.

**A group as an owner.** A group's bus has a fader, pan, sends and an insert graph in domain `fx`; they resolve,
enumerate, edit (`editControlBase` writes back to the bus) and project (`projectWithControlValues`) like a track's. A
folder has nothing to control: its targets are missing, "The group has no bus". `patch` and `notes` are incompatible, as
on a return. Panel controls, MIDI learn, snapshots and presets (`SnapshotScope { owner: group, domain: 'fx' }`), sample
bindings, the bounce and automation on the arrangement's timeline (below) reach a bus. A group has no clips or session
cells to hold a lane, so the clip and slot parsers keep refusing a group owner with their unsupported-owner warning,
*Show automation in clip* is not offered on a group's control (neither it nor *Show automation on timeline* on a parameter latched as `'set'`, above), and touch on one authors its base in the Session; while
the arrangement plays it records into the bus's timeline lanes ([touch](#touch-automation-recording)). `ungroup`,
`removeGroup` and a group losing its last track drop the control values, mappings and timeline lanes its bus owned;
switching the bus off keeps them, unavailable, for undo.

This control foundation is reused by MIDI and clip automation below. Snapshots and project presets ship in slice 4 below; library insertion ships in slice 5 below. Touch recording is described below. Manual overrides reach the engine through main-thread commands; lane evaluation follows its beat clock.
The existing panel shows directly nested controls; deeper paths are supported by the control API and saved values,
while opening a module definition still edits the shared definition deliberately.

## Clip and return/master automation

`core/automation` owns serializable lanes/points, bounded canonicalization, pure resize/double/copy/remap edits,
normalized evaluation and compilation against current control specs. Clip lanes address only their own track's
instrument, note graph, insert effects or mixer. Missing/wired targets stay in the document with feedback and do
not acquire runtime ownership. Group/unlink remap lane paths together with instance values and MIDI mappings.
Return/master slots arrived in format **v5** (clip lanes in v4; v6 adds saved sounds; v7 adds library origins below; v8 adds optional delay divisions; v9 versions deterministic signatures; current format v10 adds track groups): optional `Clip.automation` / `AudioClip.automation`, at most 64 lanes per clip and
2048 points per lane, bounded IDs/paths and finite numbers. The v3→v4 and v4→v5 migrations (gone with the chain at v16) dropped formerly unknown
lane data and return/master slot fields. The committed `v16-automation` and `v16-automation-slots` fixtures cover the round trips. Saved bases remain authored values.

Each point holds a normalized value and linear/hold interpolation to the next point. Points are sorted, equal
times collapse with last input winning, and the valid time interval is [0, clip length]. Before/after the point
range, hold its first/last value. The endpoint is approached before wrap; there is no implicit last-to-first ramp.
Shortening trims, doubling repeats with explicit join boundaries (a 1e-9 beat left-limit point), and undo restores
trimmed material. Doubling refuses point-limit overflow. Session copies use fresh clip/note/lane/point IDs; moves
preserve identities and rewrite the owner. Incompatible destination nodes remain visibly unavailable.

`EngineAutomation` owns launch queues, beat-phase evaluation and temporary overrides. Configuration is compiled
from authored data, separately from the main thread's effective-value projection. The engine evaluates automation once per required sample in a bounded planning horizon, routing note writes
immediately to the note runtime and retaining audio/mixer writes in reusable block curves. Instrument stages apply curves only to addressed DSP processors; varying helper
buffers propagate to parameter-socket consumers without taking ownership away from the wire. Mono/stereo scratch
buffers preserve port shape. Send sinks accept an optional offset so automated Send nodes write at the
correct frame. Mixer volume/pan/post-fader sends read curves inside their sample loops. Curves are never smoothed; a write
outside a horizon (an override, a base restored by a stop, a mode switch or a reconfigure: `writeAutomation`'s direct branch) is
a set from outside and ramps over the parameter's `smoothMs` or a mixer level's 10 ms (ADR-0004 "Rates and smoothing" rule 4),
except a note-graph parameter's and an expression control's, which go on at once. Inside a horizon a lane that stops (a scene
switch, a clip's or region's end, a replaced slot) hands its value back the same way: its release (`AutomationWrite[2]`) has the
target start the ramp from the lane's last value at that frame, whose frames `Engine.fillCurveTo` writes into the curve up to
the next frame a lane writes there (any number of lanes may stop in one horizon), and with no lane after it the target runs it on
after the horizon; the frames before a lane's first value carry on a ramp the target is still running, else the
base. So a render split anywhere sounds the same. Unrelated processors keep
normal block processing. An outer block is at most 128 frames and is mixed whole: a curve is planned for the block's
frames, horizon by horizon, and handed to its target once (`Engine.mixBlock`), and only an instrument track's own global
and voice stages split at its notes ([mixing and routing](mixing-and-routing.md#blocks-and-where-events-split)). A lane's
hand-back in a target's first block ramps when it stops at a frame after 0 in the block, where it once jumped, since the
whole block is planned before it renders.
Planning stops at audio start/stop/replacement or the current one-shot end; newly started clips supply their new end
before further planning. This keeps base restoration ahead of the first effect-tail sample.

Before first audible playback, `AudioHost` suspends its context, sends queued commands and requests preparation.
The worklet primes a separate temporary Engine, sharing decoded assets for read access, and precompiles only topology/
routing caches on the actual Engine. It does not render, schedule notes, tick automation or advance actual helper/
transport clocks during preparation. A processor guard emits zeros before ready. The host queues later commands,
waits for readiness, flushes them, then connects/resumes; preparation failure closes the suspended context. Initial
sample buffers transfer once. This reviewed C4 phase adds first-use startup latency and temporary memory, measured
in `docs/measurements/f1-fix/startup/README.md`. The entire actual callback window still includes the first render.
The [implementation status and decision review](../archive/2026-10-perf-library/REPORT-fix-F1-implementation-status.md) records approved
tradeoffs, passing correctness checks and the remaining F1 capacity failures; startup preparation is not gate signoff.

Note lanes use sample-sized scheduling and `NoteControlGraph` for control/math helpers that ordinary note graphs bake
once. Installed helper nodes advance chronologically once per rendered sample at the engine rate, including while
transport is stopped or their lane is inactive/queued/disabled/overridden. Installation scope is unchanged. Compatible
parameter/configuration edits preserve helper state without processing an extra sample; a node/type/wiring change
rebuilds the helper runtime. Helper-fed parameters are applied before that sample's input and generated notes.
This deliberately corrects the previous fixed-48-kHz, once-per-scheduling-call helper speed and restores normal
block sampling of unrelated DSP sockets (C1 reviewed on 2026-10-18); no saved format or compatibility mode changed.
Clip and generated-event half-open boundaries share automation's 1e-10 beat tolerance so floating-point block ends
cannot apply the pre-boundary parameter to the next sample's note. Transport and existing event rounding remain in use.

Note graphs compile input adjacency and reuse their output maps; effective lane metadata and alternating ownership
maps are retained. Empty live/mapping outputs and per-track tap entries are reused only after downstream consumption.
Deferred actions are rows of the note effects' own typed lists (a note effect keeps its pending and sounding notes in
typed tables, [clips and arrangement](clips-and-arrangement.md)); legitimate bursts have no event cap, the lists growing by doubling
outside the steady state. Clip ownership identities are numbers written only for emitted events. The reviewed C3 scheduler compiles full undirected note-tap components,
including upstream sources and transitive readers. Components containing playing/queued notes automation or
installed clocked helpers retain sample cadence; other components keep their existing interval processors, including
autonomous generators. Topology edits rebuild the component/order caches; compatible note-graph scalar edits keep them. Deferred actions retain the original
global track order at equal frames. The separately reviewed constant-range proof allows interval scheduling only after first-sample ownership/values
commit and when endpoints plus intermediate points prove the normalized controls constant. Nonuniform wraps and
queued ownership transitions conservatively retain sample cadence; uniform loops and constant overrides remain
constant. Clocked helpers always retain sample cadence. Capacity acceptance remains open; see `docs/measurements/f1-fix/README.md`.

Clip launch/retrigger/stop/empty-scene behavior follows the shared quantized launch queue. Audio one-shot boundaries
end a planning horizon so automation releases when playback ends, including unwarped clips and tempo changes. Stop
clears lane/override ownership and restores bases while existing effect/release tails continue. `Bounce` configures
its own `Engine` with `diffProject`, so clip and scene exports use exactly the live evaluator and no UI clock.

`useControlStore.playback` contains sparse engine readouts, separate from saved data. Common pointer/MIDI gestures
intercept an active lane and write temporary overrides; unautomated gestures still author base values. MIDI pickup
uses the current Read/override value. Re-enable or an actual quantized clip launch restores Read; revision-acknowledged
engine snapshots discard released overrides without racing newer edits. Neither readouts nor override traffic enters
history or autosave. `ui/automation` provides a lane picker/list and beat/value editor; each point drag has a unique
history key. The internal clipboard, numeric fields, snapping, zoom, segment choice and multi-selection follow piano
roll conventions. Context menus expose Show automation, with missing/wired feedback. The built-in React pointer
capture API was checked through Context7 `/reactjs/react.dev` on 2026-10-17.

Production tests draw/undo/reload a looping filter sweep and compare captured worklet output across two loops with
offline clip/scene samples. Unit tests cover normalized/scaled/stepped evaluation, uneven blocks, loop boundaries,
BPM changes, wire-owned upstream controls, note helpers, one-shots, missing/disabled/empty lanes, edits,
MIDI/manual pickup/override/re-enable, relaunch and zero playback history/autosave writes. Note-graph lane scheduling
can cost more CPU than audio/mixer lanes. Touch recording is described below.

`ReturnTrack.automationSlots` and `MasterBus.automationSlots` are optional scene-indexed arrays of automation-only
`AutomationSlot` documents (ID, name, independent 0.25–256 beat loop, lanes). Missing/null cells stop the prior slot
at the next bar and restore authored bases. Scene launches launch/retrigger every present slot; individual slot
launch/stop uses the typed `automation/launch` owner command. Owner keys distinguish master from every possible
track ID. Return launch status joins `EngineStatus.tracks`; master has `masterAutomation`. Configuration edits
preserve launch phase; deletion drops ownership. Queued empty slots also cancel pending launches before first playback.
Clip and slot parsing retains well-formed cross-owner lanes with explicit unsupported-owner warnings; the editor marks
them unavailable and runtime compilation excludes them. Valid same-owner missing targets also remain recoverable.
Slots reuse the editor/evaluator and bounds, and remap nested routes through group/unlink.
Removing a return removes its slots plus saved control/MIDI/send-lane references without changing other owners' slots.

The session grid creates/edits/deletes/launches these cells. The Clip tab shows their loop-length setting and the same
lane editor; shortening is undoable and trims points. Show automation on a return/master control opens its slot in the
selected automation scene (scene 1 initially), creating it when empty. Editor keys reset point selection on slot changes,
following React's state-reset contract checked through Context7 `/reactjs/react.dev` on 2026-10-17.

Master effects and fader curves run over each whole block; a curve's value in the block is planned horizon by horizon, up to the audio endings.
Scene WAV exports launch the row's return/master slots and use the longest selected clip/slot for default duration.
Clip WAV exports launch only that clip's lanes, keeping the return/master authored bases and normal effect routing.
Production tests cover slot editing/trim/undo/reload, live status, no playback saves and real-worklet master-filter /
return-volume output against offline scene samples across wraps. A render-thread capture worklet copies every quantum
through its MessagePort after a silent readiness check; the tests require the complete comparison window and finite
samples. This avoids legacy ScriptProcessor startup/underflow capture loss. The AudioWorklet contract was checked
through Context7 against the current Web Audio specification. Simulated MIDI/manual tests cover all owner kinds;
no physical MIDI hardware check has been performed.

## Timeline automation

Automation lanes on the arrangement's timeline, in beats from the song's start, for every owner: tracks, returns, the
master and groups with a bus (`core/automation/timeline.ts`).

* **Model.** `Project.arrangementAutomation` is one `TimelineLanes { owner, lanes, open? }` per owner. The lanes are
  ordinary `AutomationLane`s with every clip-lane rule (normalized values, linear or hold, sorted, at most 64 lanes and
  2048 points, one lane per target), over `[0, MAX_TIMELINE_BEATS]`. `timelineOwnerAllowed` is the one predicate for
  who may own lanes: a track or return that exists, the master, a group with a bus. `open` is the lanes twisty, a view
  field written with `editView` and carried across undo by `withViewOf`; an entry with no lanes is kept only while open.
* **Edits.** `setTimelineLanes(project, owner, lanes)` keeps the owner's own targets, canonical, and refuses an owner
  not allowed; `editTimelineAutomation` makes it one undo step, a point drag merging under its gesture key. Lanes
  belong to owners, not regions: moving a track, a group or a region changes none. `removeTrack` drops the track's entry
  and lanes elsewhere that reference it (a send to a removed return); `withoutGroups` drops a removed group's;
  `setGroupBus(false)` keeps them, unavailable; `duplicateTrack` copies them onto the copy with fresh ids.
* **Which lane plays.** In arrangement mode, per target, at most one source: a timeline lane of its owner while it is
  enabled and has points; else a lane of the region playing on its track at the beat (the newest start under it),
  evaluated at the region's phase, wrapped while it loops up to its loop end; else the base. In session mode timeline
  and region lanes don't play. A timeline lane takes its target **for the whole song**, not only between its first and
  last point: outside them it holds its first or last value, and a region's own lane on the same target is silent
  everywhere. So the first touch take on a target a region automates silences that region's lane; touch's feedback
  says so. A region moved to another track has its own lanes' owner rewritten (`movedTo`), as a
  session clip's.
* **Engine.** `compileTimelineAutomation(project)` compiles the owners' lanes and every region's own lanes (with
  start, end or loop end, and clip length) against the current specs, and the note graphs they need;
  `automation/configure` carries it as `timeline`, from `diffProject` and `project-sync` alike, so the bounce plays
  them too. `ArrangementAutomation` (`core/engine/arrangement-automation.ts`) finds the regions under a beat once and
  keeps them while the beat stays in their span, so the per-sample `tick` searches nothing; a seek or a loop jump lands
  outside the span and finds them again. `EngineAutomation.setArrangement` follows the engine's mode: switching
  restores what the other source wrote, and into the arrangement the session's queues stop. `configured` counts only
  the current mode's lanes, so a project with none there keeps the fast block path. The constant-range proof for note
  lanes treats a region edge or a wrap inside a range as not constant. Overrides win over timeline lanes as over clip
  lanes, and last until *Read* or ■.
* **Files.** Since format v14 (`sanitizeTimelineAutomation`): an entry of a missing owner is dropped, a duplicate owner
  skipped, a lane naming another owner warned about and kept unavailable, `open` kept only for a real `true`; a group's
  entry stays while the group exists, bus or not. A region's own lanes are read with its track as their owner.
* **In the view** ([the arrangement](clips-and-arrangement.md#the-arrangement-clips-on-a-timeline)): lanes under each
  owner's row. *Show automation on timeline* (on any control, a group's included) reveals the Arrangement, opens the
  owner's lanes, adds the lane if missing and gives it the focus; *Show automation in clip* is the session clip or slot
  route above. The point gestures are shared with the clip editor (`ui/automation/point-gestures.ts`).

## Expression lanes: pitch bend, pressure and CC

What a keyboard plays besides notes ([MIDI](midi.md#pitch-bend-pressure-and-cc)) has lanes of its own on an
instrument track: a third kind of control target, `{ kind: 'expression', owner, control: 'pitchBend' | 'pressure' | 'cc', cc? }`
(`core/control/expression.ts`), `cc` present exactly for a CC, 0 to 119 but not 64. Its key adds `[control, cc]`.

* **Resolution.** On an instrument track it is always available and automatable, linear, with base 0 (the rest value);
  any other owner is incompatible (*Only an instrument track has pitch bend, pressure and CC*), as is a CC out of range.
  The spec is the stored range: bend −1 to 1 with `format: 'bend'` and the track's bend range as `displayScale`, so
  the view shows semitones (*+1.40 st*, *±0* at a range of 0); pressure and a CC 0 to 1 with `format: 'midi7'`, shown 0
  to 127. Labels read *MIDI / Pitch bend*, *MIDI / Pressure*, *MIDI / CC 1 Mod wheel*.
* **Enumeration.** `expressionTargets(project, trackId)` lists *Pitch bend*, *Pressure*, CC 1 and the CCs the track's
  patch reads through MIDI CC nodes (modules included), once each; `enumerateControlTargets` includes them for every
  instrument track. Any other CC is added by number.
* **What has no part in it.** An expression target has no saved value: `editControlBase` refuses it,
  `projectWithControlValues` and `effectiveControlReadouts` skip it (an override of one goes to the engine only),
  snapshots and presets never capture it (`isSnapshotControl` is false), and a MIDI mapping can't name it.
* **Owners follow** as for a mixer target: `remapControlTarget`, *Duplicate*, a region moved to another track
  (`movedTo`) rewrite only the owner, and the lane shows unavailable on a track that isn't an instrument.
* **Playing.** `compileLanes` compiles them like any lane, in clips, regions and the timeline, with the same precedence.
  `Engine.writeAutomation` writes an expression target at once, never into a curve:
  `TrackRuntime.express(LANE_SOURCE, 0, control, value)`, where `LANE_SOURCE` (`'lane'`) is a source no keyboard has,
  so a keyboard's release never puts a lane's value back. Within a planning horizon the last value written is the one
  the block hears (blocks are at most 128 frames). Deactivation writes the override or the base, so a stopping clip or
  an ending region puts the control back at rest, and the bounce plays the lanes as playback does.
* **Live input over a lane.** When a live control reaches a track whose lane for that control is playing
  (`useControlStore.playback`), or is already overridden, `app/midi-input` also sets a control-store override (once
  per frame, the latest value);
  `track/expression` still goes at once. The engine then skips the lane and writes the override (as the lane source)
  until *Read* or ■, and the lane header shows *Override*.
* **Recorded.** ● writes these lanes with the notes, into the take's clip or region
  ([recording pitch bend, pressure and CC](midi.md#recording-pitch-bend-pressure-and-cc)); while a take records a
  control, live input owns it over the lane being written.
* **Files.** Format v15 (`targetOf(raw, { allowExpression })`, which only lanes pass): a malformed expression target is
  an invalid lane, skipped with a warning; one on an owner that isn't an instrument track (an audio clip, a return or
  master slot, a non-instrument timeline owner) is kept with the *Unsupported automation owner* warning and doesn't play.
  Library clips keep expression lanes as portable lanes without their owner, rebound to the destination instrument
  track on insertion.
* **In the view.** *+ Lane* in the clip editor and on the timeline list an instrument track's targets under a **MIDI**
  heading, then **CC…**: a number field (`ui/automation/CcLaneField.tsx`) that adds that CC's lane, refusing 64, numbers
  out of range and a CC that already has a lane. The point value field reads and takes the displayed unit (semitones,
  0 to 127).

## Touch automation recording

`state/touch-store` owns explicit transient arm, per-gesture/source takes, target ownership and feedback.
`touchDestination` has one branch per mode: in the Session, the owner's instrument/audio clip or return/master slot
that is actually playing; while the arrangement plays (`EngineStatus.mode`), the owner's timeline lane for the target,
for every owner `timelineOwnerAllowed` admits (tracks, returns, the master, groups with a bus), created on the first
sample ([below](#touch-into-the-timeline)). A folder has neither: its controls author their base, and the feedback says
to give the group a bus. The common control gesture (including the session header volume slider, the mixer's and the
group header's bus controls, panels, pinned panels and the graph editor) intercepts armed edits only when the owner has
a destination. Selection cannot redirect capture. Learned MIDI enters after effective-value pickup; competing sources are
refused on a touched target. Native UI/MIDI event timestamps pass through the gesture path. Pointer/key release,
cancellation, unmount, disarm and re-enable finish; wheel/CC inactivity finishes after 800 ms. Disconnect finishes
valid takes. Document-epoch replacement cancels and disarms; incompatible, removed or resized destinations discard
that take atomically. Stop finishes before dispatch, and runtime status closes takes at actual launch/stop/retrigger
or one-shot boundaries. `LauncherStatus.stopBeat` carries owner stops even when a queued status was never delivered.

The worklet sends a compact tempo/playing/beat/audio-time clock anchor at the next quantum's start after tempo,
transport or launch commands. It builds the full track/readout/peak status once at that quantum's end, then at the
existing 30 Hz cadence. Clock snapshots do not traverse readouts or reset peaks. `AudioHost` updates recording from
both packet types but publishes only full status to UI listeners; readouts may arrive one quantum after the anchor
(2.667 ms at 48 kHz/128 frames). `audio/recording-clock` retains sparse audio-time
segments across tempo and transport changes; `AudioHost.recordingBeat` bridges AudioContext.currentTime and native
performance event timestamps into beats. Delayed events and MIDI release callbacks use their original timestamps;
render frames, animation callbacks and status message arrival times never advance recording. Suspended contexts
return no recording clock. Timing precision follows the render quantum and browser timestamp precision. Web Audio
and native Event timestamps were checked via Context7 official Web Audio and MDN docs on 2026-10-17.

`core/automation/record`'s `applyTouch(lane, samples, span, base)` splits absolute capture beats at the passes of its
span (pass 0 from `offset`, each `length` long, the lane's points over `[0, extent]`; a clip's span is
`{ offset: 0, length, extent: length }`) and applies them in chronological order. Later passes replace only their own
touched regions. Original values/interpolation outside the span are retained with 1e-7
beat boundary guards; a new lane uses the normalized saved base around its span. Iterative linear simplification has
a tested 0.002 vertical normalized error bound and preserves endpoints/hold transitions. Takes stop after 256 beats,
64 targets or a bounded 16,384-sample raw buffer; saved limits remain 64 lanes and 2048 points per lane. Point overflow
rejects the whole take, preserving the project. Captured lanes become enabled. Source buffers never enter the
project/history/autosave; release commits all gesture targets and loop passes once, then releases overrides to Read.
Format v5 already stores the resulting lanes, so this slice needs no migration. Playback/offline rendering keep the
same evaluator, including the known extra CPU cost of sample-sized note-graph automation scheduling.

### Touch into the timeline

* **Take time.** A timeline capture keeps its samples in take time, `beat + lap × brace length`, within the run it
  began in, so a take only goes forward across loop jumps, as MIDI recording's do. The touch clock reads positions
  (`ClockPosition`: beat, loop pass, run) from `AudioHost.recordingPosition` through `setTouchClock`;
  `touchBeatNow` is the position's beat, and a reader that gives only a beat takes the status's run and pass. The
  brace counts when the take began before its end; played from past it, the transport never jumps.
* **Writing a take.** `applyTimelineTouch` writes it into the owner's lane for the target: with no brace, one pass over
  `[0, MAX_TIMELINE_BEATS]` in song beats; with the brace, what came before its start straight, and the rest by passes
  of the brace (`applyTouch` with the span `{ offset: from, length: to − from, extent: MAX_TIMELINE_BEATS }`), the last
  pass winning where passes overlap, into one lane and one undo step (`setTimelineLanes`). The clip's guards,
  simplification and limits hold: 256 beats of take time, 64 targets a take, 64 lanes an owner and 2048 points a lane,
  a take past them refused whole.
* **Ending a take.** At release and at ■, where the transport is. At its last sample on a seek (a later run, in the
  status or in the next sample), a change of the brace, or a switch between Session and Arrangement, each named in
  the feedback ("Touch take saved; the transport jumped", "…; the loop changed", "…; playback switched"); a sample of an
  earlier run is dropped. A run is compared one way, since the clock's anchors can be ahead of the 30 Hz status. A
  control still held records on into a new take. An owner no longer allowed (its bus switched off, its track removed)
  discards the take ("Touch destination changed; take discarded"). A session take ends at its last sample when the
  arrangement starts.
* **Feedback.** "Touch → timeline" while recording in the arrangement, "Touch take saved to the timeline" after, with
  "· replaces the region's lane on this control" when a region on the track has its own lane on the target. A take that
  adds a lane opens the owner's lanes (`setTimelineLanesOpen`, a view field, outside the undo step); a lane's header
  shows ● while touch records its target. The arm's tooltip and the effective-value hint name the arrangement.
* **Armed recall.** A preset or snapshot recalled while touch is armed and the arrangement plays writes its steps into
  the owners' timeline lanes at the song beat (`stepRecallLane` over the timeline's bound, no passes), in the recall's
  one undo step, opening the lanes it adds.
* **The engine** plays a take as any timeline lane; nothing in it is touch's.
* **Tests.** `state/touch-arrangement.test.ts` (destinations for every owner kind in both modes, passes, the brace,
  each way a take ends, the limits, undo); `timeline/touch-arrangement.smoke.spec.ts`; and on the real worklet
  `audio/touch-arrangement.audio.spec.ts`, a bus fader and a track fader over two loop passes played back after a
  reload against the bounce of the saved project.
