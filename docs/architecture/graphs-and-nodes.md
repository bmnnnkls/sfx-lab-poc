# Graphs and nodes

Voices, the keyboard's wheel, pressure and CCs, the sound, modulation and effects nodes, anti-aliasing and the sound
quality, modules (reusable sub-patches), the note graph, switching parts off (off, bypass, dormancy, sleep and the routing nodes) and tempo-synced delay timing.

## Polyphony

* **Each track has a voice pool** (`InstrumentTrack.voices`, a `VoiceSettings`; set in the Instrument tab). A chord or
  overlapping notes play on separate voices; when all are busy the new note **steals** one ("The pool" below).
* **A patch is split into stages** (`instrument/stages.ts`; a third, *global*, is described under "Control nodes" below). *Voice* nodes are instantiated once per voice;
  *shared* nodes (effects) are instantiated once and fed the **sum of all voices**. A node is shared if its
  `NodeDefinition.shared` is true (today: delay, reverb) **or anything upstream of it is shared**, which makes the split a
  clean cut: signals flow from voices into the shared stage, never back. The patcher tags shared nodes.
  Without this split, a delay would be copied into every voice and its echoes would be chopped off whenever a
  voice is reused.
* **Voice to shared** ([ADR-0004](../decisions/adr/0004-modulation-model.md) "Voices and visibility"). A voice output wired to
  an input of a shared node is a `sum` boundary, added up over the sounding voices; one wired to a shared node's parameter
  socket, as a binding or a route, is a `newest` boundary (`planStages`, `PlanBoundary`): the instrument copies the
  **newest sounding voice**'s buffer into it, the active voice whose note started last (`VoicePool.newest`, the largest
  `startedAt`; a releasing voice counts until it is freed, below, and the voice a stealing note starts in is the
  newest), and while no voice sounds the socket holds the last frame it read, through the whole block (0 before any voice has
  sounded). An output wired
  to both has a target of each kind. A `sum` boundary carries the channels its source has (the voices add channel by
  channel, so a shared node behind a stereo voice runs at two); a `newest` boundary is one channel, and a wider voice
  output reaches it as the downmix table's one channel, made once a block for the newest voice. The
  instrument splits its own render at its notes, so the newest voice changes at the note's frame. The voices' indicators show
  the same voice.
* **Freeing voices:** `Voice` is done once it has been released and its audio stayed below −80 dB for 50 ms
  (this works for any envelope shape), or after a 10 s safety cap (a patch with no envelope never goes quiet). Its audio is
  its Output nodes' inputs and what it adds into the shared stage's inputs (with unison, the lanes' sums); its outputs into shared parameters don't count,
  unless it has no audio path at all: then it lives while they still move, and is freed once they have all held still, bit for
  bit, for 50 ms (a released envelope that only modulates runs to its end).
  Idle voices cost nothing: only active voices are rendered.
* **Files:** `stages.ts` plans the split; `plan.ts` compiles a patch to a plan (pure data: every node's buffers,
  sums, parameter feeds and automation slots, ADR-0005), where the command is built, not in the worklet ("Building and
  installing a graph" below); `pool.ts` lays the buffers out in one `ArrayBuffer`, the
  graph's region then one per voice; `executor.ts` instantiates a stage of the plan and runs it (a flat loop, no
  closures, no allocation); `graph-build.ts`, `stage-build.ts`, `instrument-build.ts` and `fx-graph-build.ts` build a plan's instances a
  few at a time, and `install-match.ts` matches a new plan with the running one; `voice.ts` is one note's state and lifetime; `voice-pool.ts` allocates and steals (with `note-stack.ts`, `glide.ts`,
  `voice-run.ts` and `tune-table.ts`); `lanes.ts` places and sums the unison lanes;
  `instrument.ts` ties them together and sums the output. Every node is a Node API v2 definition (ADR-0005) from
  `dsp/registry.ts`; `dsp/probe.ts` runs one outside an engine, for `patch/resolve.ts` and the unit tests.
* **The node contract** ([ADR-0005](../decisions/adr/0005-node-contract.md)). A node is `process(ctx, io, params)` and
  `reset()`. `params` is a `ParamFrame` filled by the executor: each parameter by its index in the definition, as a
  double in `values`, with a `Float32Array` in `buffers` when it varies inside the block (an automation curve, or a
  ramp to a new target for a parameter a wire moves), and in `latched` the count of sets from outside since the last block for a
  parameter that declares a latch (a switch's press, a reseed). `io` is one planar view per channel per port. A node
  never allocates in `process`; the executor doesn't clamp, so a node keeps its parameters in range and holds the last
  finite value. A definition also declares what the engine can't see from outside: `channels` (`mono`, `lift`, `layout`),
  `tailSeconds` and `gapSeconds` at the parameter values, `generator`, `sideEffects`, `bypass` pairs, `latencySamples`, `fadeMs`, `wake`,
  `routing`, `oversampling` (the factor it runs at under *Normal*, "Anti-aliasing and the sound quality" below) and, on the instance, `live` and `atRest` ("Switching parts off" below) and `silenced` (called on every node of a voice that starts a note from silence, so a node can tell that from a restart while sounding; the LFO has it), `buildUnits` (the work its `create` is worth in a
  build's budget, declared when `create` is heavy, "Building and installing a graph"), `blockMode` (one frame can stand for a block of it,
  [control nodes](control-nodes-and-panels.md#control-nodes-parameter-sockets-and-the-global-stage)), on each parameter its `rate` (`block`, a ramp
  from the last frame of the sources, or `audio`, every frame), `smoothMs` and `bindingsOnly`, and on its ports
  `carries`, what the numbers mean ([ADR-0003](../decisions/adr/0003-signal-conventions.md)). The registry test
  (`instrument/registry.test.ts`) holds the port order, names and meanings; an architecture test bans `Math.random`
  in `core/dsp`, `core/instrument` and `core/engine`.
* **Non-finite samples** are replaced with 0 at the stage boundaries (`instrument/sanitize.ts`,
  [ADR-0003](../decisions/adr/0003-signal-conventions.md) "Safety"; `plan.sanitize` lists a graph's): the voice sum, each
  input of the shared stage (both kinds of boundary) and the instrument's mix in `Instrument.render`, the output of every
  `FxGraph` (each track's, each bus's and the master's), each return track's slot on the send board and each group bus's on
  the bus board before its graph reads it (`AudioBoard.readFinite`), and the master's input, so no signal reaches another graph
  unchecked. A finite sample is never written. The
  engine counts them in one total, `EngineStatus.nonFinite`, in samples, kept across rebuilds and shown nowhere yet. Nodes
  with feedback state clear it when it stops being finite.
* `voices` is saved in the project, an object (below); a file or preset without it, or with anything that is not an
  object (a number among them), loads with the defaults and no warning (a new optional field with a safe default needs
  no format-version bump).

## Voices: the pool, the modes, glide and unison

A track's `voices` is a `VoiceSettings` ([ADR-0007](../decisions/adr/0007-voice-architecture.md);
`core/project/voice-settings.ts` holds its defaults, limits and sanitizer): `count` (1 to 32, default 8), `mode`
(`poly`, `mono`, `legato`), `priority` (`last`, `low`, `high`; which held note sounds in mono and legato), `glide`
(`mode` `off`, `always` or `legato`, `time` 0 to 10 s, `unit` `seconds` or `perOctave`) and `unison` (`lanes` 1 to 8,
`detune` 0 to 100 cents, `spread` and `blend` 0 to 1). The sanitizer clamps each field, falls back to the default for
one of the wrong kind, and lowers the count so that count times lanes stays within 128 copies of the voice stage.

* **The pool** (`voice-pool.ts`) holds `count + 4` voices, the last four **spares** (`SPARE_VOICES`), so a chord of up to four
  notes on a full pool fades every voice it steals. In poly mode a note takes the first
  free voice that is not a spare. With none free it **steals**, in this order: a released voice, the quietest first (a
  peak window each sounding voice keeps over its last block or more, `Voice.level`); otherwise the oldest held voice,
  leaving out the lowest and the highest held notes when more than two are held. The victim fades out over 3 ms on a
  path of its own in the instrument's add (`addFading`) while the note starts in a spare; when the fade ends the victim
  is `reset()` (every node, [ADR-0005](../decisions/adr/0005-node-contract.md)) and becomes the spare. With every spare
  fading, or a victim that never rendered a frame (a chord on too few voices), the victim is cut, reset and restarted in
  place. The pool keeps each voice's note identity (numbers, in typed arrays), so the note-off of a stolen note finds nothing.
* **Mono and legato** play one voice and a stack of held notes (`NoteStack`, 64 entries, made once; the oldest is
  dropped when one more arrives); `priority` picks which held note sounds, and releasing a key returns to the previous
  one. Mono restarts the voice on every change of note, at the new (or returned-to) note's velocity and number, with its
  gate dipped and its envelopes retriggered. Legato changes only the key while a key is held, keeping the phrase's first
  velocity and number, and restarts when no key is held. Neither fades or resets a voice. A change of mode to poly hands
  the sounding note over and forgets the stack.
* **Glide** (`glide.ts`) slews the tuned pitch at a constant rate in semitones a frame, from where the track's last
  started note is now to the new key: `seconds` is the time to the target, `perOctave` seconds per octave. It works in
  poly mode too, and the track's first note does not glide. The bend is added after it. What is heard is the pitch fact
  (next section): the glided key, which ramps over the frames the glide moves in each render while it moves, so the heard
  pitch is the glide's own line and it arrives on its frame whatever the render sizes, plus an offset (the bend times the
  range, plus the lane's detune) on its own 128-frame ramp ([ADR-0004](../decisions/adr/0004-modulation-model.md) rule 5).
  Where the last note is, glide included, is part of the track's **run** (`VoiceRun`,
  `voice-run.ts`): with the **note-on counter** (`notes`, whose value at a note-on is the note's number, the seed of its
  `random`, never the slot) it belongs to the track's runtime, outlives a rebuild of the instrument, and is put back by
  the transport's restart (`newRun()`) and a new engine.
* **Unison lanes** (`lanes.ts`) are the voice's stage run once per lane, in the same voice: one note-on, release and
  steal covers every lane. Each lane has its own facts, parameter tables and buffers, and seeded sources are salted by
  `slot + 64 × lane`, so the lanes differ in what they are told: their `lane` fact, a detune and, in an oscillator, a
  phase. Lanes are ordered from the centre outwards, right before left (with an odd count lane 0 is the centre, then +1 and −1 of the
  three; with four, lane 0 is the first right of the centre, at +⅓, then −⅓, +1 and −1); their positions are spread evenly over −1 to 1 and are the `lane` fact. A lane's
  detune is `position × detune` cents, through the pitch's ramp, and its level is its weight (1 for the centre lane or
  pair, `blend` for the others) over the root of the sum of the squared weights, so `blend` 1 is 1/√N and 0 is the
  centre alone. An oscillator starts, and starts again after `reset()`, at its `phase` plus the lane's time offset times its
  frequency (the lane's fixed draw, `lanePhase`, times 50 ms; 0 for lane 0), so two oscillators of a lane keep their relation
  at any frequency ratio. With more than one lane each voice adds its lanes into a sum buffer of its own, one
  per sink and per `sum` boundary: at `spread` 0 at the stage's width, above 0 at two channels at least, each lane
  placed at `position × spread` on the balance curve ([mixing and routing](mixing-and-routing.md#channel-layouts-the-pan-curve-and-the-downmix-table)).
  `blend` and `spread` ramp the lane gains over 10 ms when set live.
* **What a change builds.** A change of `count`, of `unison.lanes`, or of whether `spread` is above 0 when there is
  more than one lane is a build of the instrument's plan by identity over the running one: every copy both layouts have is
  kept with its note, and the notes that sound go on (`TrackRuntime.setVoices`,
  [ADR-0010](../decisions/adr/0010-graph-swaps.md) rule 2; "Voices in the background" below). Every other field is set on the running pool and heard from
  the next note or block: the sounding voices go on. A `blend`, a `detune` and a `spread` on one
  side of 0 are values, as a knob is.
* **Memory and build time** are linear in the copies of the voice stage: about 39 µs a copy, so a build
  at the cap of 128 copies is about 5 ms of work (5.3 ms for the flagship voice), done in slices of the budget (below) and not in one callback, and the
  instrument holds about 11.5 MB at the cap (about 3 MB of it arrays, the
  rest heap), roughly 85 KB a copy. An edit leaves the old generation's heap to the collector: for the 80-node voice at 32
  voices about 8 MB allocated and 4 MB live ([verification](../dev/verification.md#the-cpu-harness)).
* **A voice's facts.** Each lane's voice holds the facts the Note node outputs (next section) as one `Float64Array`
  (`VoiceState`), written by the voice before each render. They are never an object with optional fields: every read has
  one shape and nothing is boxed (ADR-0005 rule 1).

## Building and installing a graph

A structural edit (a wire, a node, a module's definition, a channel override, a layout, a structural parameter, the voice
count, the unison's lanes or its spread across 0, a control's range edited between 0 to 1 and −1 to 1 while it feeds a
route with a set polarity) never cuts what sounds. The new graph is built beside the running one, in
slices, and installed by node identity under a short dip of the output
([ADR-0010](../decisions/adr/0010-graph-swaps.md)). Everything else is a value (`track/setParam`, `track/setRouteDepth`,
`track/setSample`) and goes to the running graph.

### Plans in the commands

A structural command carries the **plan** of each graph it names, in place of the flat patch (`track/add` an instrument's
`plan` and its insert graph's `fxPlan`, an audio track's `fxPlan`; `track/setPatch`, `track/setFx`, `track/setLayout`,
`master/setFx` and a rebuilding `track/setVoices` a `plan`). `diffProject`, given the engine's settings (`{ sampleRate }`),
compiles them where the command is built: on the main thread for the worklet, in the same process for the bounce and the
tests. It compiles an instrument's plan with its voice width and its insert graph's at the instrument's output width and the
track's layout, so it sends the insert graph again in the same diff when an edit of the patch or of the voices changes that
width. A plan is plain data (it survives a structured clone) and carries its sample rate; an engine refuses a plan compiled
at another rate. The worklet's engine never sorts a node graph, plans its stages or flattens it, and refuses a command
that would make it (the **patch form**, a command that carries the flat patch, exists for tests and tools that write
commands by hand: `engine/patch-form.ts` is the one engine module that compiles, and a strict engine, the worklet's, the
warm-up's and the bounce's, throws on it). A note graph is the exception: `NoteGraph.sync` and `NoteControlGraph` still
work out their order and their helpers' plan in the worklet.

### Builds

A **build** is a plan being instantiated beside the running graph: a pool of its own (one `ArrayBuffer` per graph and
build, the old one dropped at the install), the stages made so far, and a cursor over parts (each stage's nodes, each
voice's assembly, the automation a node at a time, the mix's views, the replay of the sets made meanwhile, the install).
Each owner of a graph (a track's instrument and its insert graph, a bus's, the master's) has at most one pending build
(`GraphBuild`, `InstrumentBuild`, `FxGraphBuild` in `core/instrument`; `GraphBuilds` and `PendingGraph` in `core/engine`).

* **The budget is work, not time.** The worklet's scope has no clock, so a build is counted in units: a node instance
  placed is one, a node whose `create` is heavy declares more (`NodeDefinition.buildUnits(setup)`: *Ping-pong delay* 18, *Delay* 9 and
  *Reverb* 5 at 48 kHz, scaled by the rate; *Pan* 3; 2 for *Track in*, *Return in*, *Group in*, *Master in*, *Downmix*, *Compressor*, *XY pad*, *Smooth*,
  *Control delay* and *Map range*), and the rest of a build's work, the voices put
  together, the automation, the replay and the install, is counted the same way. `GraphBuilds` places at most
  `BUILD_UNITS_PER_BLOCK` (48) units once per quantum, across the pending builds in the order they started; a step that does
  not fit waits unless nothing is placed yet. 48 units is about 0.09 ms on the reference machine (a unit is about 1.9 µs;
  the flagship at 32 voices × 4 lanes is 1841 units in 39 slices, its slices 0.14 ms at p99). A single `create` is
  the smallest slice. A garbage collection that falls in a slice is outside the budget.
* **With no budget set a build finishes inside its command**: before the engine's first render, in a bounce, in the tests
  and in `prepareEngine`, which is why they are deterministic. The worklet sets the budget once it has prepared. A build
  that has to wait (below) is installed at the block's edge after it, even without a budget.
* **The running graph plays on**, bit for bit as without the build. A set (`setParam`, `setRouteDepth`, `setSample`, a curve)
  during a build reaches the running graph at once; the last one of each target is kept (`KeptSets`) and played onto the
  new graph before its first block. A second structural command for the same graph drops the pending build and starts its
  own against the running graph. A build that throws is dropped, counted (`engine.building.failures`) and the running graph
  plays on.
* **A new track** (nothing running) is held whole until all its graphs are installed: it renders, taps and sends nothing,
  keeps time (its clips advance and its launches start on their boundaries) and drops the events it schedules, so a note its clips or
  note graph produce before the install is not played; a live note sent while it is held is taken by the next block, held or not. An audio track that rendered held blocks fades in over 5 ms at its start. A track whose first build
  fails is removed.
* **`prepareEngine` warms every registered node type's `create`** (`warmNodeCreates`), so a build that adds a type the project
  did not use is not built cold. It also runs each type's `tailSeconds` 500 times at its defaults, about 4 ms more at startup for all types, so V8 compiles it before the
  first block.

### Installing by identity

At a block's edge, when the build is ready, each node of the new plan is matched with the running graph's node of the same
flat id and stage (`matchPlans`, `install-match.ts`):

* **Kept**: the same type and the same setups (structural values, channels, layout, quality, sample rate). Its instances move into the new
  stage, copy by copy for a voice node (voice slot and lane), with their state; its parameter values, ramps in flight, latch
  counts and curves carry on. A table whose `wiring` (what reaches it, by the sources' node and port ids, with each route's id,
  polarity and rate) is unchanged carries its state, a changed one starts afresh. A value the new plan stores differently
  is set as `setParam` sets it, ramped. Differently from the running plan, that is, not from a value set since it was built:
  so `diffPatch` follows every replace with the value commands between the graph it last sent and the new one, for the
  nodes, routes and uses both have and no structural parameter, which reach the build while it is pending and are kept.
  A kept node set to play another sample, track or tuning (`sampleId`, `trackId`, `tuningId`) keeps its instances and
  state and has the new one set at the install; it is compared with what the node plays now (`RunningNode.playing`), not
  with the running plan's field, since a sample picked in the app arrives as `track/setSample` without a plan.
* **Rebuilt or new**: created from the plan's values in its created state; it sees a held note as a note-on. A new copy of a
  kept node (a new voice or lane) takes the node's running values from copy 0.
* **Removed**: dropped with the old generation.

What outlives the install beside the instances: every voice with its note, facts, glide, age, fade and level; the pool's owners,
spares, stack and clock; the lanes' gains; the track's run; the automation's ramps for kept nodes; the `newest` boundaries' held
frames. The first block after an install renders every stage at full rate (block mode's frame is the full render's last, bit for
bit, so a kept node does not move), and only new and changed tables ramp from their sources' frame 0. **A kept node with no
changed node upstream renders bit for bit as if nothing had been installed**: a reverb's tail rings on through an edit
elsewhere, a held note goes on through a rewire, an envelope continues from its level.

Plans whose ids cannot be matched one to one (an id twice in either) are not matched: the build is a whole replacement under
the duck, with the track's notes ended, and `engine.building.fallbacks` counts it. A live `track/setSample` and an edit of a tuning
file's data (`tuning/setFile`) are not installs and keep their rule: the sampler switches at its playing position, a tuning's
data is read every block.

### The duck and the input fades

A node is **changed** when it is new, rebuilt or removed, its `wiring` differs, or it is kept but plays another sample, track
or tuning. An install **ducks** when a changed node is heard, in the new plan or the running one (`PlanNode.heard`: it has a
path to a sink or to a `sideEffects` node, whether or not it sounds now). The duck is on the output of the graph that swaps
(`core/engine/duck.ts`): an instrument's mix before its insert graph and its tap, an insert graph's output before the strip and
what its *Send* nodes hand out, the master's output. It fades linearly to 0 over 5 ms, the install happens at the first block edge
where it is down, and it fades back over 5 ms: one dip of about 10 ms, at most a block more. A graph that has never played a
block installs at once with no dip, so a bounce, whose commands all come before its first block, never swaps. An instrument and
its insert graph install each on their own; between the two the insert graph may be handed another width than it was compiled
for, which it plays through *Track in*'s downmix or widening.

**No step enters a state** ([ADR-0010](../decisions/adr/0010-graph-swaps.md) rule 3). Over a graph that has played, a node that
declares a tail or a gap (a delay, a reverb, a filter, a comb, an EQ) fades every changed audio input (`carries: 'audio'`) over
the same 5 ms: a new or rebuilt node's every input up from 0 after the install; a kept node's input whose wiring changed, or that
has a change anywhere upstream of it through kept nodes up to a kept node that fades it, down before the install (with the duck
when it ducks; an install that does not duck waits for the fade alone, about two blocks) and up from the new source after it, if
it has one. An input that is not changed is untouched. What counts as unchanged is worked out over the whole matched plan
(`steadyBuffers`, once when a build starts): a kept node's output goes on only when its wiring is unchanged and everything it
reads goes on, through its inputs, sums, tables and routes, across the stages. A voice that starts a note from silence or is reset
moves its fades to their end; the install waits only for the voices that run. A fade still running at the next install carries
on. At rest the executor checks one count per stage.

### Voices in the background

* **Order.** The global and shared stages; the copies of every voice that sounds (the first voice when none does); then the voice
  the pool hands a note next (the lowest slot that does not sound and that the installed pool does not hold back as a spare) and
  one spare; then the install; then the other spares and the other voices in slot order, into the instrument that runs, with what
  the other builds leave of each block. So an edit of a 32-voice patch is heard after the sounding voices' blocks, and the first
  note after it takes a free voice, in the slot an instrument built whole gives it. Once the install's wait has begun (its duck,
  its fades down, the voices and lanes letting go) nothing a note does holds it up.
* **The pool hands out built voices only.** A note that finds none free steals among the built ones by
  [ADR-0007](../decisions/adr/0007-voice-architecture.md)'s rules; until a second spare is built, a steal made while the first
  steal's victim fades cuts. With nothing to steal it takes a free built spare, and with no voice built it is not played.
  Nothing is built at a note-on.
* **A count, lane or spread change** is a build in which every node of every voice copy both layouts have is kept, with its note; a shared node behind the lane sum whose width the change alters (a spread across 0) is made again, and loses its state and tail. The
  voices in slots the new pool no longer has release their notes and fade over 3 ms, as a stolen voice does, before the install;
  at it, while more voices sound than the new count, those the steal's order takes. Lanes taken away ramp down over the lanes'
  10 ms, a spread taken to 0 brings each lane's pan to the centre the same way, and the install waits for these. Lanes added ramp
  in from 0 and are new instances: under a held note they see a note-on and attack; added to a voice that has been released they
  stay silent and lower its tail by their lane gain. `track/setVoices` ends notes only on the fallback.

## The Note node's facts

The **Note node** (`dsp/nodes/note.node.ts`, *Sources*) outputs the facts of the voice it is in, as signals
([ADR-0007](../decisions/adr/0007-voice-architecture.md) rule 6; the meaning each carries is ADR-0003's):

| Output | Carries | Fact |
|---|---|---|
| `pitch` (*Pitch*) | `pitch` | The sounding pitch, a note number: the key through the tuning, glided, plus the bend |
| `note` (*Note*) | `pitch` | The key as played, before tuning, glide and bend |
| `gate` (*Gate*) | `gate` | 1 while the key is held, 0 after its release; 0 on a note's first frame, a fresh voice's too |
| `velocity` (*Vel*) | `unipolar` | The note's velocity |
| `pressure` (*Press*) | `unipolar` | The track's pressure |
| `bend` (*Bend*) | `bipolar` | The track's pitch wheel |
| `slide` (*Slide*) | `unipolar` | The track's CC 74 |
| `random` (*Rand*) | `unipolar` | From the note's number and its lane, the same for the same notes in the same order |
| `lane` (*Lane*) | `bipolar` | The unison lane's position, −1 to 1; 0 with one lane |
| `age` (*Age*) | `value` | Seconds since the note started, counting on through its release |
| `frequency` (*Freq*) | `value` | The pitch in Hz, for math |

* **Where they live.** `dsp/voice-facts.ts` gives each fact its fixed index in the voice's `Float64Array` (`NOTE`,
  `PITCH`, `GATE`, `TRIGGER`, `VELOCITY`, `PRESSURE`, `BEND`, `SLIDE`, `RANDOM`, `LANE`, `AGE`, `FREQUENCY`, `GLIDED` and `OFFSET`), and to
  each of the six that ramp two more: where its running ramp started and how many of its frames have played. Outside a
  voice (a shared, global or insert stage) the Note node reads `NO_VOICE`, every fact 0, so *Pitch* there is note 0;
  `voiceFacts({…})` builds facts by name for tests and tools.
* **Six ramp.** `velocity`, `pressure`, `bend` and `slide` move to a new value over a block's length (`RAMP_FRAMES`, 128
  frames) from where they are, carried across the renders an instrument's own notes split. `pitch` is two ramps added: the glided key (`GLIDED`), which moves over the frames the
  glide moves in the render, and an offset (`OFFSET`: the bend times the range, plus the lane's detune) over 128 frames, so only a
  glide's movement follows its own frames. All are a constant once they have arrived, so an audio-rate parameter fed from them does not step
  ([ADR-0004](../decisions/adr/0004-modulation-model.md) "Rates and smoothing" rule 5). A note's first render starts at
  its own values. A mono retrigger carries the velocity, pressure, bend and slide ramps on; legato carries all but the
  velocity, which keeps the phrase's. The other facts are constants. `frequency` does not ramp: it is the pitch's target
  in Hz at the render's end, which is what key tracking and math on the frequency read.
* **Every output is written every block**, wired or not (the plan gives every output a buffer, so the node cannot tell).
  Their cost is 0.1 to 0.4 µs a block per voice.
* **`random`** is drawn from the note's number (the run's note-on counter, never the slot) and the lane's index
  ([ADR-0012](../decisions/adr/0012-determinism.md) rule 1), so the same notes in the same order give the same values
  with 8 voices or 32.

## Pitch and tuning

A pitch is a **note number** ([ADR-0003](../decisions/adr/0003-signal-conventions.md) "Pitch"): 69 is 440 Hz and one
unit a semitone of 12-TET. The Note node's `pitch` carries it, and every node that plays a pitch takes it as a
parameter.

* **The pitch parameters.** The oscillator's, the sampler's and the comb's `pitch` are audio-rate parameters (0 to 135,
  with `format: 'midiNote'`, which makes their socket carry `pitch`), defaulting to 57 (220 Hz) on the oscillator and
  the comb and 60 on the sampler. Bound to `Note.pitch` they play the notes, and the bend and the glide with them;
  unwired, at their stored value, a drone. There is no Hz input. The oscillator's frequency is `440 · 2^((pitch − 69)/12
  + detune/1200)` times `1 + fm`, its `fm` input a share of the frequency the pitch makes (ADR-0003); the sampler
  plays at `2^((pitch − root)/12)` times Tune's ratio and the sample's rate ratio, exactly 1 at a pitch equal to the
  root; the comb rings at `pitch + transpose` (±36 semitones), held to 20 Hz to 8 kHz.
* **Conversion.** The exponential is worked out with `2 **` while no buffer feeds the parameter and per frame through `exp2`
  or `exp2At` ([ADR-0005](../decisions/adr/0005-node-contract.md) rule 7) when one does. The oscillator and the sampler do it
  only when the pitch, the detune or the root differs from the last one converted; the comb converts once a block without a
  buffer and, under one, each frame its pitch or transpose moved. A node that takes a pitch does the same.
* **Where its socket is.** `ParamSpec.mainInput` marks the parameter whose socket takes the place of the node's main
  input; the patcher draws it after the audio inputs and before the gate, the trigger and `fm` (`drawnInputs` in
  `dsp/param-sockets.ts`), and keeps it with *Sockets* off.
* **Modulation is a route** on `pitch` (a vibrato, an envelope sweep), its depth shown in semitones, and on the filter's
  `cutoff` (octaves); a route's source is read at the parameter's rate
  ([ADR-0004](../decisions/adr/0004-modulation-model.md)). The filter's key tracking reads the voice's pitch fact.
* **Drawing a pitch wire.** A wire drawn from a `pitch` output into a pitch parameter is a **binding** (the pitch is the
  parameter's value), any other source a route (ADR-0004 rule 8: `isPitchIntoPitch` in `core/patch/draw-wire.ts`); a
  signal dropped on a new node lands on its first pitch parameter (`targetInput`, `ui/patcher/wire-drop.ts`).
* **Outside a voice** `Note.pitch` is 0, so a pitch parameter bound to it plays note 0 (8.2 Hz) there.

### Tuning

A track plays by a tuning, a **table of 128 pitches**, the pitch each MIDI key plays, in note numbers with NaN for a key
the tuning leaves out (`core/tuning`, `tune-table.ts`). The project has a tuning (`Project.tuning`), a track may
override it (`InstrumentTrack.tuning`), and the project holds the Scala files (`Project.tunings`,
[formats](../reference/formats-and-versions.md)):

* **A choice is 12-TET at a reference pitch** (A4 from 400 to 480 Hz, default 440; the table is each key plus `12 ·
  log2(a4 / 440)`, so 440 is the identity exactly) **or a project file**: a `.scl` scale and optionally a `.kbm`
  keyboard mapping, parsed (`tuning/scala.ts`) into the table. A bare `.scl` puts key 60 at degree 0, Scala's middle C;
  a `.kbm` gives the reference key and frequency, the mapping's size, the first and last key, the middle key and the
  degree for each key (`x` for none), and keys it leaves out are unmapped. A key whose pitch is not finite or outside
  −240 to 375 is unmapped too. A track follows the first of its own choice, the project's choice and 12-TET at 440 whose
  file the project holds (`resolveTuning`).
* **The commands.** `diffProject` sends `track/setTuning` with a track's table (`null` for 12-TET at 440; `track/add`
  carries it too) and `tuning/setFile` with a file's `TuningData` (`table`, `keys`, `steps`, built off the audio thread;
  `null` for a file that left or doesn't parse). `TrackRuntime` keeps the table across rebuilds of the instrument and
  `setTuneTable` copies it in place, so the pool reads one array.
* **The lookup is at the note-on** (`tuneInto`, called by `VoicePool.noteOn`): the note takes its number first, then
  plays the table's pitch for its key, which glide slews and the bend is added to. An unmapped key plays nothing: no
  voice, no place in a mono stack, and its note-off finds nothing. Sounding notes keep their pitch when the table
  changes; a change is heard from the next note.
* **The *Tuning* node** (`dsp/nodes/tuning.node.ts`, *Math*; `in` and `out` carry `pitch`) maps a pitch through a
  project file, chosen in a picker beside the sampler's (a typed setting, `tuningId`, set with `setTuning` and declared
  with `usesTuning`; ADR-0005). With no file, or one the project no longer holds, it is 12-TET at 440. *Keys* looks the
  input up as a key: the table's pitch for a whole key, the line between the neighbours' for a fraction, and for a key
  the file leaves out the line between the nearest mapped keys' pitches, so a sweep stays continuous. *Snap* moves a
  pitch to the nearest step the table holds (the lower on a tie; 0 to 135 with no file). A non-finite input holds the
  last output. The node reads the file's data every block through `SampleLookup.tunings`, so editing a file is heard at
  once, while choosing another file is an install (a plan naming another `tuningId`; the node keeps its state), as a send's `trackId` is.

## Channels

A wire carries a count of channels, not a kind ([ADR-0006](../decisions/adr/0006-channels-and-layouts.md); the layouts, the
pan curve and the downmix table are in [mixing and routing](mixing-and-routing.md#channel-layouts-the-pan-curve-and-the-downmix-table)).
A definition says how it handles them, the plan works out the count of every port from the sources forward
(`channelCounts`, `core/patch/channel-counts.ts`) and the executor makes the instances.

* **Three policies** (`NodeDefinition.channels`). `'mono'`: one channel; what reaches the node is downmixed by the table
  (an LFO, an oscillator, the math and control nodes). `'lift'`, the default: one instance per channel of what reaches
  the node, or of its override, each with the same parameters on its own channel's views (the filter, the delay, *Reverb*,
  the gain). `'layout'`: one instance that takes all the channels and writes all of them (*Pan*, *Width*, *Downmix*, the
  compressor, the sampler, *Track in*, *Output*).
* **Declared and undeclared ports.** A port with `channels: n` always carries n, whatever reaches the node: a modulation
  input of a lifted node declares 1 (a filter's `cutoff`, a gain's `cv`), and one signal is shared by every instance, so
  one LFO moves all the channels; a node that needs two says `channels: 2` (*Width*, *Ping-pong delay*, *Send*), and a
  wider signal into it is downmixed. A port with no `channels` follows the node: what reaches it, or its override. A `layout`
  node with an undeclared port makes that port's count what reaches it (*Pan*'s input, *Output*'s input, *Downmix*'s input,
  *Track in*'s output), `channelCounts` counting it as the widest source of its undeclared inputs, 1 when none is wired.
  A `layout` node whose every port is declared fixes its own count and has no override. *Downmix*'s output is its Layout
  setting's.
* **`NodeSetup.channel`** is the instance's index in a lifted node (0 for every other node), so a lifted node can differ per
  channel: *Reverb*'s Spread reads it to lengthen channel k's lines, the delay's to stretch channel k's time.
* **Counts on the wire.** Inputs hear the widest of their sources; a mono source is heard in every channel of a wider
  input and a wider one is downmixed into a narrower input or a parameter socket (a `PlanSum` with the table's matrix, built
  when the plan is compiled). A node's count is at most 16. `layoutOf(n)` is the layout a bare count stands for (mono, stereo,
  `discrete(n)`), which is what the matrices are looked up by; four channels are not taken for quad.
* **The override** (`PatchNode.channels`, ADR-0006 rule 6) fixes a count where `hasChannelOverride(definition)` is true: a
  `lift` node, or a `layout` node with an undeclared audio port, and not a converter (*Pan*, *Downmix*), a graph start or end
  or a sink. It is part of the graph's structure, so a change is a structural edit: the node is made again, and so is every node whose channel count its width changes; the rest is kept.
* **Structural parameters** (`ParamSpec.structural`) are read in `create` and have no socket. The plan carries their values
  in `structureOf`, so a change is a structural edit (the node is made again, and any node whose setup its width reaches), and the editor commits one on release. They are not automation or
  mapping targets.
* **A source's count.** The sampler plays its sample's channels (two for a stereo file, one for anything else), worked out
  from the project's samples when the graph is compiled; *Track in* and the other graph starts take what their owner hands
  them.

## The keyboard's wheel, pressure and CCs

An instrument track's patch hears what the keyboard does besides notes ([midi](midi.md#pitch-bend-pressure-and-cc)).

* **The pitch wheel bends every voice** by the track's bend range (±2 semitones by default): the voice adds the wheel
  times the range to its pitch fact (`PITCH`, and so the Note's *Pitch*, key tracking, and `FREQUENCY` in Hz), so
  whatever follows the note bends with it, with no change to the patch. The oscillator, the sampler and the comb read no
  voice: they bend through a `Note.pitch` bound to their *Pitch*, which carries the bend.
* **The Note node's** *Pressure* (0 to 1), *Bend* (−1 to 1) and *Slide* (CC 74, 0 to 1) are the track's values, per
  voice; to use the wheel for something else than pitch, set the track's bend range to 0 and wire *Bend*. Outside a
  voice (shared, global and insert stages) they are 0, like the note. They move to a new value over 128 frames, not in a
  step ("The Note node's facts").
* **MIDI CC** (`dsp/nodes/midi-cc.node.ts`, *Sources*, global): *CC* (0 to 119, default 1, shown with its common
  name, `format: 'midiCC'`, no socket) and one output, *Value*, the track's value of that CC from 0 to 1, from
  `ProcessContext.expression`; 0 outside an instrument's patch. Being global it reads the same in every voice. An
  output fed only by it still sounds only while a note does, since the Output node runs per voice.
* The Note's facts ramp (above), so an audio-rate parameter they reach does not step. The MIDI CC node's value changes
  once per block. A block-rate parameter it reaches reads it at the block's end and ramps across that block from the
  value the previous block ended on (ADR-0004), so a 7-bit CC does not step it at the block's edge. An audio-rate
  parameter (a filter's `cutoff`, an oscillator's `pitch` or `detune`, a gain's `gain`) gets no buffer from a source
  that holds still through the block, so it takes the new value at the block's start and steps
  (`RunningTable.runAudio`): a cutoff swept by a 7-bit CC steps at each new value. A patch where that steps audibly, or
  that wants a longer glide, puts a *Smooth* node after it.

## Modulation and effects nodes

Every signal in a patch is an audio-rate buffer, so modulation needs no separate machinery: an LFO is a node whose
output you wire into another node's input.

* **Oscillator** (`dsp/nodes/oscillator.node.ts`, per voice): *Wave* sine, saw, pulse or triangle, band-limited (ADR-0011
  rule 1; "Anti-aliasing and the sound quality" below): each edge it makes (the saw's wrap, the pulse's two edges, the
  triangle's corners, a reset) is corrected at the fraction of the frame where it lies, and every wave, the sine included,
  comes out two frames late, so a change of wave moves nothing in time. *Width* (0.01 to 0.99, audio rate) is the pulse's
  high part, 0.5 the square. *Phase* (0 to 1, shown in degrees) is where a cycle starts; *Retrigger* `free` runs on across
  notes, `note` restarts at *Phase* at each note start of its voice (the `TRIGGER` fact; outside a voice it runs free).
  *Lo-fi* plays the naive waves, which alias, with no delay, at every quality; it is structural, so switching it rebuilds
  the node under the install's dip. Inputs, in ADR-0003's order: `pm` (a phase in turns added to its own, 1 a whole
  cycle), `fm` (below) and `sync` (a rise through 0 restarts the cycle at *Phase*, placed between two frames by a line
  through them, and corrected as an edge). An input acts on the step to the next frame, so the output answers three frames
  later. The sidebands `pm` and `fm` make are not band-limited at 1×.
* **Oscillator pitch** is a parameter, a note number (0 to 135, default 57, 220 Hz; ADR-0003), bound to `Note.pitch` to play notes,
  its modulation a route in semitones (one over the knob's 135 per semitone); it converts once per block while it holds still and per
  frame through `exp2` while it moves (ADR-0005 rule 7). Its `fm` input is linear FM, a share of the frequency the pitch makes added to it
  per frame, so 1 doubles it and an index means the same on every note; below −1 the phase runs backwards, wrapped into 0 to 1 and
  corrected the same way. Its socket is drawn first, in the main input's place (`ParamSpec.mainInput`).
* **Filter** (`dsp/nodes/filter.node.ts`): one structure for all eight modes (lowpass, highpass, bandpass, notch, peak, low and
  high shelf, all-pass), Simper's trapezoidal (zero-delay feedback) state-variable filter, two in a row on the same coefficients at
  *Slope* 24 dB. At rest each mode's response is the cookbook biquad's (`biquad.ts` is the EQ's). *Cutoff* 20 Hz to 20 kHz (held
  under 0.45 of the rate), audio rate; *Res* 0 to 1, Q `0.5 / (1 − res)` (0.3 is Q 0.71, 0.75 is 2, 0.95 is 10); *Gain* for the peak
  and the shelves; *Drive*. The coefficient is `tan(π·cutoff / rate)` (`tanPiAt`) and one division: under a buffer on the cutoff,
  `res`, the gain, the key tracking or the drive it is worked out every frame, without one when a setting or the key-tracking ratio
  changes, by the same arithmetic. The structure's state is the signal's own level, so a cutoff that jumps adds nothing of its own.
  * *Res* at 1: the lowpass, the highpass and the bandpass self-oscillate at the cutoff. Once excited they ring on, level with the
    input they had or at about −6 dBFS, whichever is higher; from digital silence they stay silent. Over 0.95 a bound on the loop's
    energy, read from the frame before, holds a loud input back towards what 0.95 gives it and never past it, so the filter is never
    quieter than at 0.95; the bandpass's share of the band rises smoothly from 0.95 into the ring. At 24 dB only the second section is
    bounded and self-oscillates, the first staying at Q 10. The notch, the peak, the all-pass and the shelves stop at Q 50. A filter at
    `res` 1 in those three modes declares the tail cap, so it neither sleeps nor goes forward dormant; any other declares the ring of
    the biquad at its Q (`designRing`).
  * *Drive* is `tanh(g·x) / g` before the filter, g = 2^(6·drive) − 1 (+36 dB into the curve at 1), so small signals keep their level,
    through first-order ADAA (ADR-0011 rule 2). At 0 the stage is left out and the output is the filter's alone, bit for bit; it joins
    and leaves over 16 frames by a crossfade.
* **Filter cutoff modulation** is a route on `cutoff` (ADR-0004): on its logarithmic knob, so a source routed at a depth of one octave
  per unit (1 over the knob's 9.97 octaves) raises it an octave at 1, the sum clamped to 20 Hz–20 kHz. Under it the coefficient is
  worked out every frame.
* **Filter key tracking** (*Key track*, 0 to 1, default 0): the cutoff follows the voice's pitch, `cutoff × 2^(keyTrack · (pitch − 60) / 12)`, so
  at 1 an octave up is an octave brighter and *Cutoff* is where it sits at C4. It reads the voice's pitch fact (`PITCH`, the target at the
  render's end) once per block, so it works in a voice; in a shared, global or insert stage there is no note and nothing moves.
* **Envelope** (`dsp/nodes/envelope.node.ts`, per voice): a DAHDSR on its `gate` input. A rise starts *Delay* (a release it interrupts
  runs on through it; from silence it waits at 0), then *Attack* to 1 from the level it finds, *Hold* at 1, *Decay* to *Sustain*, held
  while the gate is; a fall releases from wherever the envelope is. Each moving segment has a curve, −1 to 1: 0 is the straight line,
  above 0 the segment moves fast first and slow at its end (a capacitor's shape), below 0 the mirror; a curve c moves it by
  `23.03·c·|c|` time constants, so at +1 it is 99% of its way after a fifth of its time. A segment still takes its whole time and ends
  on its target. *Loop*, while the gate is held, starts the attack again from the sustain level at the decay's end (the delay left
  out), so attack, hold and decay cycle. *Velocity* scales the output by `1 − velocity · (1 − v)`, v the voice's velocity fact on its
  ramp (1 outside a voice). The output is `unipolar`; the declared tail is the release.
* **LFO** (`dsp/nodes/lfo.node.ts`, per voice): shapes sine, triangle, saw, square, random (a sample and hold: one value a cycle) and
  smooth (one value a cycle, reached on a curve with no step in value or slope); *Rate* 0.05–30 Hz, *Depth*. Two outputs: `out` swings
  ±depth (vibrato, panning-style effects) and `uni` stays within 0..depth (tremolo, cutoff sweeps). *Sync* `beat` reads *Rate* in cycles
  per beat of the project's tempo (1 is once a beat, 0.25 once in four beats) instead of hertz, so the LFO keeps time when the tempo
  changes (see "Tempo in the DSP"); it counts its cycles from its own start, not from the song's beat. A start puts the cycle at
  *Phase* and the fade at 0: the node's creation, a reset, and a rise on the `gate` input under *Retrigger* `note` (the cycle restarts,
  so each note gets the same modulation; unwired, nothing rises) or `one-shot` (one cycle, then it holds the frame the cycle ends on);
  `free` ignores the gate. *Fade* (0 to 10 s) raises both outputs from 0 to the depth in a straight line after a start. A restart
  under a fade does not step: each output crossfades from the frame before it, as written, to the new cycle fading in, over 5 ms
  on a raised cosine (ADR-0008 rule 4's shape), so it stays within the range both are in (a restart inside those 5 ms leaves from
  where the output is then); with no fade a restart goes to *Phase* at once, and after a creation or a reset, from an output of 0 or
  from one nothing reads, or in the first 5 ms of a voice that starts from silence (`DspNode.silenced`), it leaves from nothing. In block mode the crossfade moves on by the frames a rendered frame stands for. Random and
  smooth draw from a seeded generator (ADR-0012) with the Random node's *Seed* and *Voices*: with `same` and seed 1 every voice draws
  one sequence, and `differ` mixes in the voice's salt; a set of either starts the sequence again (under smooth at the next wrap, so it
  does not click). The card's picture, which only knows hertz, shows a rough number of cycles when synced.
* **Comb** (`dsp/nodes/comb.node.ts`, Filters, per voice): a feedback comb whose delay is one period of a pitch, so it rings at that pitch and its
  harmonics: a short noise burst through it is a plucked string (Karplus-Strong), a drum a metallic ring. It rings at *Pitch* (a note
  number, audio rate; bound to `Note.pitch` it rings at the note, unwired at the stored pitch) shifted by *Transpose* semitones, held
  to 20 Hz–8 kHz; it reads no voice.
  *Feedback* −0.995..0.995 (negative rings an octave lower with odd harmonics only), *Damp* is a one-pole lowpass inside the loop,
  *Mix*. It is in tune: the line is read with four-point Lagrange (third-order) interpolation and the loop's own delay at its ring's
  pole is taken off the period, so a ring is heard at the note asked for wherever it lasts long enough to have a pitch, and moving
  *Feedback* retunes it as *Damp* does. *Position* (0 to 1) is where the string is struck: a feed-forward comb on what enters the loop
  takes out every harmonic with a node there (at 0.5 the even ones); at 0 it is out. A change of the period glides on three one-pole
  smoothers in a row, 99% of the way in 7.6 ms, so the read never jumps and never leaves the range of the periods it was given; a pitch
  that keeps moving is followed about 2.7 ms behind. The line is long enough for 20 Hz. Unnormalised: high feedback can get loud.
* **Delays in beats** (`dsp/nodes/time-sync.ts`): *Delay* and *Ping-pong* have *Sync* (`off` / `beat`). On `beat`, *Time* is in beats of the
  tempo the block is played at (0.75 is a dotted eighth), turned into seconds every block and capped at the 2 s line, so the echoes follow a
  change of tempo; the card's picture draws it at 120 BPM. *Time* shows no fixed unit for that reason (like the LFO's *Rate*). Both examples'
  echo returns use it (0.75 beats, and a *Time* knob from an eighth of a beat to two beats in steps of an eighth of a beat).
* **Gain** already took a `cv` input (that is how the envelope drives the VCA); an LFO into it is tremolo.
* **Reverb** (`dsp/nodes/reverb.node.ts`, **shared**): Freeverb: eight damped feedback combs in parallel, four allpasses
  in series, delay lengths scaled from 44.1 kHz to the engine's rate. Params *Size* (comb feedback 0.70–0.98, always
  stable), *Damp* (lowpass in the loop), *Predelay* (0–100 ms), *Mix* (0 is an exact pass-through), *Spread* (see "Channels"). One tank per channel.
  A held *Predelay* is read as one frame of its line, at the setting rounded to a whole frame; a change glides to the new length on
  three one-pole smoothers in a row, as the comb's period does, 99% of the way in 0.1 s, reading between frames on the way (four-point
  Lagrange), and lands on the whole frame, so a moving predelay bends the pitch of what passes and does not crackle. A reverb just
  made or reset takes its predelay at once, at its first block that renders a frame: under a buffer (a route, an automation) that
  is the buffer's first frame, not the stored value, so a note's start does not bend. Being
  shared, the tail rings on after notes end and one reverb serves all voices. Tests cover tail growth with size,
  damping darkening the tail, boundedness with loud noise at maximum settings and no NaN.
* Added ports are appended and saved by id, so old files and patches load unchanged.

## Anti-aliasing and the sound quality

The oscillator and the filter are band-limited by a kit of helpers, and run at twice the rate when the project asks for it
([ADR-0011](../decisions/adr/0011-anti-aliasing.md)).

* **The kit** (`src/core/dsp/aa/`). A helper works on a block (it reads and fills typed arrays the caller owns) or on one
  element in place, and its state is a typed array the caller made in `create`, so no double crosses a call and nothing
  boxes (ADR-0005 rule 1); none reads a parameter, a context or a node.
  * `blep.ts`, the band-limited step and corner. The caller renders its naive wave, notes each edge it makes (its frame, the
    fraction of the frame, the height of the jump, the change of slope) in an edge list, and calls `applyEdges` once a block: a
    four-point residual of the cubic B-spline around each edge, then a fixed symmetric three-tap filter (−c, 1 + 2c, −c, c = 0.22)
    that puts back the kernel's droop at the top of the band. The output is two frames late, the same at any block size, and peaks
    where the ideal band-limited wave does (a saw at 1.11). `edgeResidualsAt` gives an edge's residuals alone, for a wave that
    skips the taps (the sine's reset).
  * `adaa.ts`, first-order antiderivative anti-aliasing for a memoryless curve: the curve's mean over the line from the last
    input to this one, `(F(x) − F(x₁)) / (x − x₁)`, and the curve at their midpoint when they differ by under 1e-5; half a frame
    late. One curve, `tanh` (its antiderivative `log cosh`, written so that it never overflows), for the filter's drive; a curve
    is added with its antiderivative and its test.
  * `halfband.ts`, a 2× up and down, each two chains of first-order allpass sections (polyphase IIR): 78 dB of rejection from the
    mirror of 20 kHz at 44.1 kHz, flat to 20 kHz; a second stage for 4×; and an `Oversampler` that wraps a node's core (up, the
    core at the higher rate, down). The round trip is an allpass, about 2.3 frames at low frequencies and more near the top of the
    band, declared as latency 0; a node that mixes a dry path with an oversampled one runs the dry side through the same chains.
    Its states are flushed under 1e-20 at a block's end. The coefficients are the output of
    `scripts/engine-harness/design-halfband.ts`, which a test reproduces.
  * `fast-math.ts` has `sinTurn` (the sine of a phase in turns, the oscillator's sine; its harmonics under −169 dBFS) and `tanPi`
    (the filter's coefficient, within 0.0001 cent of the cutoff from 20 Hz to 20 kHz at 44.1, 48 and 96 kHz), each with an
    in-place form (`sinTurnAt`, `tanPiAt`). A frame loop calls the in-place forms: the scalar ones box there.
* **The sound quality** (`Project.quality`: `draft`, `normal` or `high`; absent is `normal`, and `setProjectQuality` drops the
  field for it; *File → Sound quality…*, `ui/quality/`, offers *Normal* and *High*, each with a line on what it costs, a choice
  one undo step; a file at `draft` shows neither picked and says so). A definition that declares
  `oversampling` reads it: its factor is 1 under `draft`, the declared one under `normal` and twice it under `high`, never above
  4 (`oversamplingFactor`); a node that declares none runs at 1 at every quality. The oscillator and the filter declare 1, so they
  run at 2× under *High*: the oscillator's core with its inputs and parameter buffers stepped up by a line between frames, the
  filter's drive and filter together, both coming down through the halfband. Until a node declares 2, `draft` is the same engine as
  `normal`.
* **A change of quality** is a difference between two projects: the compiler writes the project's quality into the setups of the
  declaring definitions and `normal` into every other, and `diffProject` sends a new plan for each graph that holds a declaring
  node and nothing for the others. The install by identity (above) rebuilds those nodes under the dip and keeps every other node
  with its state and its tail; a rebuilt oscillator restarts its phase and a rebuilt filter its state. `EngineSettings.quality`
  overrides the project's; only the bounce passes it (*Export at high quality*, [audio export](audio-export.md)), and the
  library's preview renders at the open project's quality ([library and presets](library-and-presets.md)).
* **Denormals** (ADR-0005 rule 4). A feedback state that falls under 1e-20 is set to 0: at a block's end where the state lives in
  locals (the filter, the comb's lowpass, the halfband's chains; the EQ and the math node's *Smooth* at the end of each run of
  frames, which a buffered setting makes shorter than a block), in the loop where it is a line (the comb writes a value under 1e-20
  as 0), and, for a delay and a ping-pong, whose loop is the line itself, over what a block wrote, at its end, only when it wrote
  such a value (`flushTiny` in `guard.ts`). The reverb's tanks flush under 1e-20; the follower, the level meter and the compressor
  snap below 1e-300, and *Geiger* below 1e-46. *Noise*'s filters need no flush: noise feeds them all the time.
* **Tables a node owns**: no node has one yet; where they are made and kept is ADR-0011 rule 1's "Tables a node owns".

## Modules (reusable sub-patches)

A **module** is a saved sub-patch with chosen inputs, outputs and knobs. It is defined once in the project and
*used* any number of times; editing the definition changes every use. A use can be turned into an independent
copy (**Unlink**). Modules nest.

* **Model** (`core/patch`). `Project.modules: ModuleDefinition[]`, each `{ id, name, patch, inputs, outputs, knobs }`.
  A `ModulePort` maps an outside port to an inner node's port, a `ModuleKnob` an outside knob to an inner node's
  parameter (ids are `<inner node>:<port or param>`, so they stay stable when labels change). A use is a `PatchNode`
  with `type: 'module'` and `moduleId`; its `params` hold the knob settings. Old files have no `modules` and load with
  an empty library.
* **One question answered in one place.** What ports and parameters does this node have? is `describeNode(node,
  modules)`: built-in types come from the DSP registry, module uses from their definition. The connection rules
  (`canConnect`), wire geometry and node views all go through it, so a module node behaves like any other node.
* **The engine plays the flat patch.** `flattenPatch(patch, modules)` replaces each use by its contents, recursively,
  with inner node ids `<use id>/<inner id>`, and bakes in the use's knob values. `diffProject` flattens before
  diffing, so a knob turned on a module arrives as an ordinary `track/setParam` on an inner node, and editing a
  definition updates every track that uses it (only tracks whose flattened patch really changed get commands). The
  voice/shared stage split works unchanged: a module with a reverb inside makes what follows it shared. A test
  renders a patch and its grouped version and requires identical samples. What the flat patch drops, a use's switch, is kept
  beside it as a **scope** (`flattenScopes`, "Switching parts off" below).
* **Grouping** (`groupIntoModule`). The connections that crossed the selection's edge become the module's ports, so
  the surrounding patch keeps working exactly as before; nothing is exposed as a knob until you choose to.
  `unlinkModuleUse` expands one use into plain nodes with fresh ids, and hands the use's switch over: its bypass choice to the inner
  nodes that offer bypass, its stored off and a wire on its socket to each inner switch no wire binds.
* **Consistency** (`project/module-edit.ts`, `reconcileModules`). Deleting an inner node or un-exposing a port prunes
  the ports, knobs, wires and knob values that referred to it, in every track and in other modules. A module that is
  in use cannot be deleted. A module cannot be placed inside itself or inside something it contains
  (`containsModule`); a malformed library that does so anyway is cut off after a bounded number of expansions.
* **Persistence** (`persistence/sanitize-modules.ts`). Modules are read before the tracks. Since a module may use
  another, each is built once the ones it uses are, whatever order the file lists them in; a module that contains
  itself is dropped with a warning. Ports and knobs pointing at nothing are dropped, uses of unknown modules are
  skipped. This is an optional field with a safe default, so the format version did not change.
* **UI** (`ui/patcher`). Shift-click a node header or drag a box on empty canvas to select; **Group into module**
  replaces the selection. A module node shows *Edit* and *Unlink*. *Edit* opens the module's inside in the same
  patcher (breadcrumb to go back out, nesting works), with a name field, where it is used, and **Ports & knobs**:
  tick any inner port or parameter to show it on the module, and name it. The node picker lists the project's modules under *Modules*.
  Changes go through the same undo history; slider drags merge into one step. Nodes, the empty canvas and the module
  bar have menus (see "Actions and context menus"): nodes copy, cut, duplicate and paste with their wires, within one
  kind of graph. The open sub-patch is kept per graph in the graph-view store, so *Open module* works from a menu.
* **Limits.** Selected nodes are not dragged together. The personal library now copies full instrument/effect module
  closures between local projects (slice 5 below); standalone module-only catalog items are not exposed. Cycle detection on the outer patch treats a
  module as one node (any input may reach any output), which can refuse a wiring that would in fact be fine.

## The note graph (MIDI effects)

Each instrument track has a **note graph** between its clips and its instrument: nodes wired together, in which notes
can be transformed, split, merged, and mixed with the notes of other tracks. It is a graph, not a chain, because
splitting a stream, treating the branches differently and joining them again is exactly what people want to do.

```
clip + live notes ─┬─ transpose ─┐
            └─ arpeggiator ┴─ to instrument          (notes from another track can join anywhere)
```

It cannot be nodes of the sound patch: voices are allocated before a patch runs, and a patch only ever sees one
voice's frequency and gate, while an arpeggiator or chord needs all the notes together.

* **Same machinery as the sound patch** (`core/patch`). A note graph is a `Patch` (`InstrumentTrack.noteGraph`) whose
  nodes come from the note registry instead of the DSP registry. Ports have a **kind**, `signal` or `notes`; `canConnect`
  only joins ports of the same kind, so sound cannot be wired into notes. `describeNode` answers for both kinds of node.
  Selecting, wiring, grouping into modules, editing modules in place and persistence are shared; one `GraphEditor`
  component edits either (the Instrument tab shows the sound patch, the **Notes** tab the note graph).
* **Nodes** (`core/notefx`, one registry, `NoteNodeDefinition { role, inputs, outputs, params, create() }`):
  *Clip notes* (this track's merged clip/live input, retaining its saved node type and label), *Track notes* (another track: take its clip
  notes, or what leaves its own graph), *To instrument* (the sink), *Scale lock*, *Transpose*, *Chord*, *Velocity*,
  *Arpeggiator*, *Echo*, and *Range split* (notes inside / outside a pitch and velocity range go to two outputs; a
  note-off follows its note-on even if the range is edited while it sounds). A graph with no *To instrument* is silent.
* **Evaluation** (`NoteGraph`). Each beat range `[from, to)` runs the graph in dependency order. A node's processor
  turns the events of the range into output events, with state across ranges (an arpeggio's note-off, an echo's repeat),
  and may emit events for a later range. Everything is in beats, so it follows tempo and stays sample-accurate. The result
  is the same however time is cut into ranges (tested). An output may feed several inputs (a split, nothing special needed)
  and an input may have several sources (a merge).
* **Merging** (`Merger`). Engine notes carry runtime identities independent of pitch, numbers: a source, a channel, a
  per-press or clip-occurrence origin and place, and a hashed path of the effects they passed through
  ([MIDI](midi.md#held-note-engine-input) says what each is). Merges count duplicate routes of one identity;
  different owners, including equal-pitch/equal-beat notes, remain separate voices. Effect outputs qualify the route (the
  graph, numbered by its track, the effect's place in it and the output; a route through no effect adds nothing),
  mappings remember each identity's original output pitches, and arpeggio/echo children get deterministic identities.
  The voice pool replaces a slot's ownership when stealing, so a delayed old release cannot release its replacement.
  Pure legacy callers without identities retain pitch-counting behavior; engine and heard-note preview always use IDs.
* **No hanging notes.** Knob changes keep running state, and so do a node's or a module use's switch, which is a value
  ("Note effects and note modules" below): it ends no note but the ones the switched part made. Topology and tap changes
  restart the graph; the engine clears held/sustained/generated notes on that track and every transitive note reader. Track removal/replacement and the
  fallback of an install use the same cleanup; an edit of the sound patch or of the voices does not end the notes
  ("Building and installing a graph"). Unrelated tracks keep their notes. Clip all-off is scoped to its track's clip
  source (one per track, also where a *Track notes* tap brings two tracks' notes together), preserving live owners. Source release/disconnect cancels only that source/channel everywhere, including
  scheduled children. Stop resets graphs and keys while release/effect tails keep rendering. A node on a cycle never runs.
* **Between tracks.** Each block, every track writes what its clip player produced and what left its graph on a shared
  `TapBoard`; *Track notes* nodes read it. The engine runs a track after the tracks it reads from (`runOrder`, rebuilt
  when tracks or graphs change; a loop between tracks degrades to reading nothing). The editor only offers tracks that
  would not make a loop (`tappableTracks`), persistence drops references to missing tracks, to itself, and to loops, and
  removing a track clears the inputs that read from it, also inside modules. The source track keeps sounding as normal.
* **Modules of notes.** The same modules as for sound: grouping nodes gives a module whose ports inherit their kind
  (`notes`), and `moduleDomain` says which kind of patch it belongs to, so the Notes tab only offers note modules and the
  Instrument tab only sound ones. A module cannot mix the two (persistence enforces it).
* **Events are rows.** The graph reads and writes lists of typed-array columns (`NoteEvents`): each node's processor has its
  output list, reused every range, keeps its sounding and pending notes in typed tables (`NoteTable`) keyed by identity, sorts in place
  and allocates nothing in a range; `track.schedule` appends the result to the track's own list of rows. `toArray()` gives
  objects to the tests and tools. A processor's output list is refilled at its next call, so a reader takes what it needs, or
  `toArray()`s it, before then.
* **Engine** (`TrackRuntime`). `schedule` merges live input with launcher events before the `NoteGraph`; with just
  clip notes wired to the instrument the graph passes events through. `track/setNoteGraph` carries the flattened graph;
  `diffProject` sends it only when behaviour changed (moving nodes or renaming a module sends nothing).
* **Preview** (`engine/heard-notes.ts`). `heardNotes(clip, graph, modules)` runs the real clip player and graph over two
  loops and returns the second, so the Notes tab's piano roll cannot disagree with what plays. It shows this track's own
  clip through its graph; notes taken from other tracks are not part of it (the tab says so).
* **UI.** Nodes that have a switch have the header's power control ("Switching parts off" below), *Track notes* a track picker in the property editor, note wires are drawn in the accent colour, and a
  track with processing nodes gets an **fx N** badge that opens the Notes tab. New nodes go where the picker was
  opened (see "Adding nodes" under Control nodes).
* **Limits.** Auditioning a note in the piano roll skips the graph. Nodes cannot yet be moved together. An event that falls
  exactly on a 128-sample block edge can land one sample early or late depending on where blocks start (float rounding in
  the transport clock); in the worklet blocks are always aligned, so only odd render sizes in tests show it. Files from the
  short-lived linear chain version (`noteEffects`) are not migrated; they load with the default graph.

## Switching parts off

([ADR-0008](../decisions/adr/0008-switching-parts-off.md); the contract fields are in [ADR-0005](../decisions/adr/0005-node-contract.md).)
A part is **inactive** when its switch is off or it sits inside an inactive module use, **dormant** when it is on but idle
because of its neighbours, and **sleeping** when it is on and fed, but only silence. A part that is not running does no DSP work and costs a skip check of a few
nanoseconds (the ledger measured about 2.5 to 4 ns a node). What each kind of part leaves behind, and what the engine gives up, is in [limits](../reference/limits.md#switching-parts-off).

### The switch: `active` and `whenInactive`

* **`active`** is a parameter that both registries append, last, to every definition that has a switch (`dsp/active.ts`:
  `switchable` is the one function that says which, and everything else asks the shape). A node has one when it makes or
  processes sound, modulation or notes: the categories *Sources*, *Modulation*, *Analysis*, *Filters* and *Effects*, the *Routing*
  nodes that are not an end of a graph, and the seven note effects. None for controls, indicators, math and logic, and none
  for the ends where a graph meets what is outside it: *Note*, *MIDI CC*, *Output*, *Track in*, *Track out*, *Return in*,
  *Group in*, *Master in*, and a note graph's sources and sink (an off end would silence a track by a wire, or strand the
  notes behind an off source). A module use has one beside its knobs.
* **It is stored once it is set and never filled**: absent is on, for a node as for a use. The fills leave it out, so a file,
  a library record and a signature from before it stay valid. It has a socket that takes bindings only (a wired value above
  0.5 is on), and it is a control and automation target like any parameter. What walks every parameter treats it as a switch,
  not a knob: *Randomize* and *Mutate* skip it, a dropped wire never falls back to its socket, the property editor shows no
  row for it (the header's power control stands for it), and the harness's rows per parameter skip it.
* **The node never reads it.** The compiler takes it out of the node's tables and automation buffers and compiles a
  **switch** (`PlanSwitch`, running in `switch.ts`): its stored value, its bindings' sources and a curve's last frame. A
  switch's state is kept per stage copy: each voice and each unison lane has its own.
* **`whenInactive`** is a field of the node and of the use (`off` when absent, or `bypass`), not modulated, and part of the
  graph's structure (the structural signatures hold it under its own key). `bypass` takes effect only where pairs exist;
  elsewhere the part is off. A plan whose only change is a `whenInactive` keeps every node: an active part hears nothing, an
  inactive one fades from one leftover to the other.

### When a switch takes effect, and the fade

* **At the next block's start.** The engine reads every switch at a block's end (a binding's last frame, a curve's last
  frame, else the stored value) and applies it from the next block's start, so a switch is up to one block (2.7 ms) late. A
  consumer never reads a producer that was still asleep.
* **A part that is off is off from the first frame.** A voice that starts from silence, a stage's first block and a node an
  install made new have no block before them to read a switch in. There the engine reads each switch as the stage's order
  reaches it (the stored value, a curve's first frame, or frame 0 of its bindings' sources, which the order puts before it), and
  skips a part that reads off, with no fade. So the wrong velocity layer is never heard, and an off layer costs a small check per part (about 0.1 to 0.35 µs a part at the
  note-on), not its DSP. A voice that starts again while it sounds (a mono note change) has no such first block: its switches go on at
  block edges, with their fades.
* **The fade** is a raised cosine over 5 ms (a node may declare `fadeMs`, 0 to 20), so its gain has no corner. It is applied to
  the part's outputs after it has run, and the part stops computing only when the fade is down. A switch reversed mid-fade
  turns the fade round from its level, with a continuous slope. In a first block nothing fades.
* **A node that keeps its input in its state** (it declares a tail or a gap, and has an audio input wired) also fades its
  inputs, so what froze in it ends in silence and what it takes in after a wake starts from silence: two fades, inputs and
  outputs, in the order that keeps a dry path at one fade. A module use fades at its boundary only (below). A node that hands
  what it reads out of the graph as it runs (a *Send*) has no output to fade: it fades its input.
* **What a reader reads of a part that is not running.** An audio input reads silence. A modulation route reads 0, so its target
  falls back to its base. A binding holds the last value it read before the source began to leave, and returns to the source
  over one fade once the source runs at full level; a binding that has read nothing yet holds the stored value. A reader that
  is not running itself reads nothing, and follows its source again when both wake. Each output buffer has a state per stage copy
  (running, leaving, silent): a part that stops clears its outputs once and marks them silent, and nothing writes them until
  it runs again.
* **Waking.** A node that declares a tail and wakes after being away longer than that tail, worked out from the values it
  held when it stopped, is `reset()` first; `wake: 'reset'` resets it always; otherwise it resumes where it froze, as a node
  with no tail does. Whatever stops a part (its switch, a module use around it, dormancy, a plan that does not hear it,
  sleep), one stop records when it last ran, and one wake judges the absence once the last reason is gone
  (`suspend.ts`). A node's input gain is one product of every fade in force on it (an install's, a use's, its switch's, a wake's).

### Bypass

* **Pairs.** A definition's `bypass` lists pairs of an input port and an output port. Every sound node with one main audio
  input and one audio output declares `in` to `out`: *Gain*, *Filter*, *Comb*, *Delay*, *Reverb*, *EQ*, *Pan*, *Width*,
  *Ping-pong delay*, *Downmix* and *Compressor* (its sidechain and its `gr` output are not paired: `gr` is silent while it is
  bypassed). A note effect with one notes input and one notes output has the pair; *Range split* has two outputs and no pair, and
  *Audio switch*, though it has one audio input and one audio output, declares no pair: a routing node makes its own choice.
  A bypassed node passes each pair from input to output, through the downmix table where the widths differ (*Pan*'s mono in,
  stereo out), and does not run. Its paired output is running for its readers; its unpaired outputs are silent.
* **Latency.** `latencySamples(setup)` is how long a node delays its signal (no shipped node declares one). A bypassed node
  delays its pair by the same amount, with a delay line per pair made with the node, so a parallel dry path stays aligned. The
  line is fed while the node is off or bypassed. With no latency the pass is a copy.
* **The fade** into bypass mixes the processed output down and the pair's source up; out of bypass the other way.

### Module uses as scopes

* **Scopes beside the flat patch.** `flattenScopes(patch, modules)` (`core/patch/flatten.ts`) returns the flat patch as
  `flattenPatch` does and, beside it, each use as a **scope**: its flat id (the prefix of every node inside it), its `active`
  value and the wires on its socket, its `whenInactive`, its ports' inner ends with the outer sources of its inputs, and its
  pairs. A use's socket wires are read by the engine like a node's switch bindings and sorted before every node inside the use.
  `diffProject` and the note graph's `engineNoteGraph` use it; `flattenPatch` and its other callers do not change.
* **Boundary points.** Each inner output that a use's output port exposes is a record of the plan, not a node. Its buffer
  always holds what the readers outside the use read. While the use is plainly active that is what the producer wrote, read in
  place and copied nowhere. While the use fades, is off or is bypassed, the use treats the buffer right after its producer's turn
  as a node treats its own output: fades it in place, clears it once, or writes the bypass source into it. Nested uses go
  innermost first. A reader inside the use that reads such a point takes the frames from before the fade, so a use fades once, at
  its boundary; the inner nodes run on to the fade's end and none of them fades its outputs again.
* **Off is off by membership.** When a use stops, every node inside it stops, whether or not it has a switch, and every
  buffer a member writes is cleared once. An explicit off overrides `sideEffects`, so an indicator inside an off use goes
  dark. An outer bypass skips everything inside, whatever the inner switches say; inner uses keep their own switches
  otherwise. Two uses of one module switch independently.
* **Pairs belong to the definition.** `ModuleDefinition.bypass` lists pairs of one transport (audio or notes). A module with
  exactly one audio input and one audio output, or one notes input and one notes output, has that pair by default. `bypassPairs`
  (`core/patch/node-shape.ts`) gives a pair only where there is an inner path (signal wires, through the uses inside, from
  the input's inner end to the node writing the output) and where each inner output is paired alike, so a use offers
  bypass only where something passes; the file keeps what was declared. The compiler works out each pair's latency as the
  largest sum of `latencySamples` along the inner paths, and a pair is passed per stage part of the use, each part with its
  share of the delay, where the path crosses from the voices into the shared stage.
* **Control.** A use's `active` is a [control target](control-and-automation.md#shared-control-targets-and-effective-values).

### Dormancy and sleep

The engine skips a part that nothing needs, in both directions, by one mechanism for four causes.

* **Not heard.** A node with no path to a sink, a `sideEffects` node or the switch of a heard part does not run, from its
  creation, in every stage. An unwired oscillator on the canvas does no DSP work (its skip check is a few nanoseconds), and its watched values stand still.
* **Backward dormancy: nothing running listens.** A node is dormant when every reader is off, dormant or bypassed around it
  and it has no `sideEffects` (indicators, sends, taps, *Track audio*). A reader that is not running still counts where it
  reads the node (a bypassed node needs its pairs' inputs), a modulation route is a reader, and so is the engine reading a
  switch's binding. A node stopped by silence stays a reader of everything it reads, so the LFO an asleep filter reads is running
  when the filter wakes.
* **Forward dormancy and sleep: nothing arrives.** A node that has a switch, is neither a `generator` nor `sideEffects` and has
  at least one wired audio input (a port that `carries: 'audio'`) stops when every buffer those inputs read is silent, and its
  tail has passed. A buffer is silent because the part that writes it does not run (**stopped**) or because an entry scan found
  it under −100 dBFS (**quiet**). The entries are what a shared stage or an insert graph is handed: *Track in*, *Return in*,
  *Group in*, *Master in* and the voice-to-shared boundaries' targets. Voices end by themselves. A silent buffer keeps its
  cause: a node whose inputs are all stopped is *dormant*, one with a quiet input is *sleeping* (a moving parameter keeps a
  sleeping node awake, not a dormant one). A node with no tail (a gain) stops at once.
* **The tail.** The count starts when the inputs fall silent, with the tail worked out from the values the node holds, and again
  after every block in which a value of the node changed, so a decay turned up while a reverb rings out is not cut. The
  tail functions allocate nothing. The node stops at its first turn past the deadline, and only if its last turn's output was
  under −80 dBFS on every frame; otherwise it runs on and asks again. A node whose instance answers `atRest` false (the
  compressor, which holds its gain reduction with no tail) stays awake until it has let go. Nothing stops by silence in a first
  block, nor in the block after an install.
* **Never.** Generators, `sideEffects` nodes, a node with a read value output (the analysis nodes, a compressor whose `gr` is
  wired: what they give at rest need not be 0), a node whose tail reaches the 30 s cap, a node fed only by values, and a
  routing node (below) are not stopped by silence or by nothing arriving.
* **The wake** is at the node's turn in the block its input is no longer silent, so no block late. A node that keeps its input in
  its state is `reset()`, with no input fade after silence, and with one fade after backward dormancy (its input ran on while
  nobody listened). Its wired parameters start from their sources' frame 0.
* **Per stage and per copy.** A state byte per node per stage, and in the voice stage per voice and per lane, so two voices on
  different velocity layers each run only their own. The voice, shared and insert stages walk; the global stage's nodes run
  unless switched off or not heard. The plan holds each node's readers in typed arrays; a **walk** over them, at
  block edges where a switch or a routing choice changed, at an install's adopt and at a voice's second block, works out which
  nodes are dormant. It allocates nothing, and a plan with no switch binding, no routing node and no part stored off walks
  nothing, so every plan of the shipped content has one mask that never changes.
* **A dormant effect wakes empty.** A node that keeps its input in its state is reset at every wake from dormancy, whatever the
  absence: its input ran on while nobody listened, so what it held would come back displaced in time. What a delay or a reverb
  held is gone, and it takes its input in over one fade and builds its tail again.
* **Installs.** A node's switch and its dormancy are state an install carries for a kept node: a kept part that is off stays off,
  a kept dormant part stays dormant, and nothing runs because an install happened. A changed node that is inactive does not
  duck the install.

### The routing nodes

* *Audio selector* (eight inputs, one output), *Audio router* (one input, eight outputs), *Crossfader* (two inputs, one output,
  equal power) and *Audio switch* (one input, one output) are in the *Routing* category (`dsp/nodes/routing.ts`). The first
  three choose by `index` or `position`, the switch by `on`; the selector, the router and the switch have a `fade` of 0 to 100 ms
  (5 by default), the crossfader none. The choice is a block parameter and can be bound, routed, automated or set per voice. They
  are not the panel *Selector* and *Switch*, which output a value.
* **They tell the engine which ports they use.** The instance's `live` is a bit mask of the input ports it reads and the output
  ports it writes now (`DspNode.live`), read at the block's end with the switches. What feeds only an input it does not read goes
  dormant (backward), and what an output it does not write feeds goes dormant (forward). A choice that moves is reported live from
  the block it arrives in, and its crossfade starts the block after, so the branch it fades to runs from the fade's first frame.
* **The 50 ms rule.** A choice that has not held for 50 ms reports every wired port live, so CPU does not depend on a
  modulation's phase.
* **A routing node never stops by silence** (`NodeDefinition.routing`): stopped, it could not read its choice, and what it
  chooses would never wake. Silence passes through it instead, by the ports it reports.
* **Raw wiring alone never switches anything off.** The routing nodes, and the switches, are how a patch says which part is unused.

### Note effects and note modules

* A note effect's or a note module use's `active` and `whenInactive` are values to the note graph: a switch keeps every
  processor and ends no note except the ones the switched part made.
* **Off releases what the processor made.** `NoteProcessor.release(into, span)` writes a note-off at the span's start for every
  note it sounds and drops its pending notes (the arpeggiator's, the echo's, the mapping effects'). While off, the part reads
  nothing and writes nothing.
* **Bypass passes the input on**, after the same release. The node keeps a table of the notes it passed while bypassed and
  releases them when it switches back, so a note-off its processor would not recognise never strands a note. A key held across a
  switch is not struck again: it sounds at its next press.
* **Modules.** A note module off releases and stops every note effect inside it; bypassed, its outputs read their paired inputs'
  notes. The sources and the sink have no switch and a module around them does not stop them, but nothing leaves a use that
  is not running except what its effects release as they stop and, bypassed, its pairs' notes. A source inside a note module that
  reaches an exit with no effect between, and a sink inside for every feed no effect releases, keep a table of the notes they
  passed and end them when the module stops.

### In the patcher

* **The power control** is in the header of every card whose shape has `active`: a click switches on and off, a right-click or
  a long press offers *Bypass* where pairs exist (it sets `whenInactive` and turns `active` off). With a wire on the socket
  the control shows the live state and does not toggle. A module use has the same control, and inside a module's editor a
  banner says when the use being edited is off or bypassed; *Ports & knobs* lists the bypass pairs with each pair's latency.
* **The looks.** `data-power` on the card is `off`, `bypass`, `dormant` (its tooltip names the cause: nothing listens, nothing
  arrives, not selected by a routing node) or `sleeping`; a routing node's card shows its choice. They are fed by a per-node
  state in the status of the graph being watched ([control nodes and panels](control-nodes-and-panels.md#control-nodes-parameter-sockets-and-the-global-stage)).

## Delay timing and tempo transitions

`dsp/nodes/delay-timing` owns a shared pure resolver and fixed division table. Existing `time` (0.001–2) and `sync`
(off/beat, 0/1) retain their bounds/defaults and normalized automation meanings. Optional `division=0` means legacy
numeric beats; 1–24 enumerate the note values 1/32 through 4/1, each straight/dotted/triplet (quarter note = one beat).
A division is a note value, not a bar: 1/1 is four beats, 2/1 eight and 4/1 sixteen, whatever a project's time signature
would be. Dotted multiplies by 3/2, triplet by 2/3. Sync off ignores division and preserves stored seconds. Example echoes select
index 8 (dotted eighth), keeping their original `time=0.75` bases and original-tempo sound.

Delay/Ping-pong allocate eight seconds/channel once (at 48 kHz, 1,536,008 bytes mono, 3,072,016 bytes stereo/Ping-pong;
at 44.1 kHz, 1,411,208 and 2,822,416). Live audio follows the browser/device native context rate;
per-channel bytes are `4 * (ceil(8 * sampleRate) + 2)`, so at 192 kHz stereo costs 12,288,016 bytes.
No BPM-driven line allocations or resizes occur.
Project tempo is 40–240 BPM: a dotted 4/1 requests 36–6 seconds. The resolver explicitly returns requested/applied
seconds and a cap flag. Requests above eight seconds use eight; node properties visibly report the limit. 4/1
straight/dotted/triplet times fit at ≥120/180/80 BPM respectively. No global delay-count/memory cap is introduced.

`DelayTap` crossfades two stationary, linearly interpolated read heads over 20 ms, applying initial timing immediately.
The same blended signal enters feedback; Ping-pong advances its shared crossfade once per stereo sample. Tempo comes
from `ProcessContext`, so the normal tempo command never replaces graphs or lines. Changes during a fade coalesce
until its end, then take the newest target (≤40 ms settling). Old samples remain in the rings. Transitions can overlap,
attenuate or repeat historical echoes while the taps mix, without a pitch glide or abrupt tap jump. Off/seconds mode
is tempo-independent. Transport Stop preserves effect tails through the existing engine lifecycle.

Properties resolve wired/per-use/Read/override values and display current BPM and applied timing; moving wires retain
a labelled static approximation. Delay pictures share the resolver and follow project BPM, omitting echoes beyond the
existing two-second picture instead of drawing a false earlier tap. Offline `Bounce` detects delay nodes in graphs and
modules and renders its explicit maxTail budget before trimming: 250 ms silence cannot establish an empty long delay,
particularly a serial chain. Existing default/max tail budgets remain 10/30 seconds; delay projects may cost more offline
CPU than the earlier silence shortcut. Other documents retain that shortcut.

Project **v8** adds optional numeric node `division`. The v7→v8 migration (gone with the chain at v16) stripped formerly unknown divisions
and corresponding guarded target records across tracks/modules/saved revisions/automation/presets before sanitizing.
The committed `v16-delay-timing` fixture covers a file with divisions. `sanitizeParams` retains an absent division
instead of inserting zero into older graphs: strict `.sfxlib` v1 records still validate field-for-field, while newly
created nodes carry the default. At slice 7, bundle manifest and catalog remained independently v1, with regression coverage
for legacy and new division assets through staging/insertion/project reload. Existing control ranges and lane values
need no remapping. Browser tests cover timing/limit/undo/reload and full stereo worklet output versus offline at the
actual stamped tempo-edit boundaries; existing finite capture checks and 0.00002 amplitude tolerance remain.
