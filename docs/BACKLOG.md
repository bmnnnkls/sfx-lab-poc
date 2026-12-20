# Backlog

Open work only. Each item has an ID so it can be referred to ("V1, E2"). When an item ships, delete it here, and
describe the result in [`architecture/`](architecture/). Ideas that nobody has committed to are in [IDEAS.md](IDEAS.md);
the order of the big pieces is in [STATUS.md](STATUS.md#now-and-next).

Reconciled with the code on 2026-10-31 (`feat/ui-redesign` after round 11c, part 3). This replaces `docs/TASKS.md`.

## UI redesign

Planned round by round. Each round gets a plan in [`active/`](active/) before it starts.

- **U3b Round 13b: the design pass**, after the engine PI
  ([roadmap](active/ui-redesign-roadmap.md#round-13b-the-design-pass-after-the-engine-pi)). Left by 13a
  ([notes](archive/ui-redesign/PLAN-round-13a-ui-foundations.md#changes-made-while-implementing)): Dark's `--text-dim`
  on `--panel-raised` (4.19:1, an exception in `contrast.test.ts`); native range inputs in the browser's blue in every
  theme (`accent-color`); the `+` add buttons as text; the Library's recalled ● and preset • marks; spacing and type
  onto the scales.
- **U4 Drops not done in round 6**: regions dragged out of the arrangement, drops that create tracks, OS files outside
  Samples and the Library, library samples, several things at once outside the Library (the Library's tree drags
  several items since library phase 7).
- **U5 Track copy and paste between projects, and *Duplicate group*** (rounds 5 and 7 left it). It needs modules and
  samples to come along, as the Library does.
- **U6 Grouping several tracks at once**: needs a track multi-selection first.
- **U7 Track audio from a bus** (sidechain from a drum bus): the picker, repair and cleanup remain.
- **U8 Preview a wave-editor process before applying it** (a `sample/previewData` command).
- **U10 A crossfaded sampler loop and a loop finder**: round 11c part 2 plays a sample's loop with a plain wrap; snap
  to zero crossings is how to set clean points until then.

## Verification debt

Things that shipped without the check their plan asked for.

- **V1 Press every default key by hand** in Chrome, Firefox and Safari on macOS, with the focus on the background, a
  button, the project name field and a graph canvas. The table to fill in is in
  [round 10's notes](archive/ui-redesign/PLAN-round-10-commands-and-keys.md#changes-made-while-implementing). Change any
  default a browser keeps.
- **V2 Firefox and Safari passes for the redesign**: container queries and sticky scrolling (round 4), Shift+F10
  (round 5), float WAV copies and stereo MP3 (rounds 11a and 11b), the Library tree's drag and drop and spring-open
  (library phase 1), dragging tracks, groups, clips, samples and presets onto the Library with its refusal reason
  (library phase 2), dragging graphs, clips, samples and presets out of the Library's *This project* (library phase 3), dragging a
  preset row out of Sounds (library phase 4), dragging several library items at once (library phase 7).
- **V3 Make V1 and V2 possible**: install Firefox, and download the Playwright Firefox and WebKit builds that match the
  installed Playwright version.
- **V4 Listening passes for 11a, 11b and 11c-2**: an old project with a stereo file; reverse used by a clip, a region
  and a sampler; a delete before a looped clip's trim; cut and paste with 0 and 100 ms crossfades; a 120 s stereo file
  opened in the UI; a sampler in loop mode with a loop set on zero crossings and one not.
- **V5 Physical MIDI**: a keyboard and a controller, for permission, routing, sustain, disconnect and timing. Simulated
  ports and real-worklet tests exist. Recording too: a real keyboard at 90 and 140 BPM with the metronome, and that the
  latency offset nudges notes as expected (MIDI recording part 1); overdubbing a 2-bar loop at 90 and 140 BPM, and a
  1-bar count-in with a downbeat played slightly early (part 2); recording 8 bars from bar 5 into the Arrangement,
  punching in and out with F9, and a 2-bar loop brace over three passes, at 90 and 140 BPM (part 3). Pitch bend,
  aftertouch and CC (part 1): a real keyboard's wheel at bend ranges 2 and 12, channel and polyphonic pressure through
  the Note node's *Pressure*, and a controller's mod wheel through a MIDI CC node. Part 2: drawing a vibrato with a
  CC 1 lane into a MIDI CC node on a real patch, and a real wheel taking over a bend lane until *Read*. Part 3: a real
  keyboard's wheel and pressure recorded at 90 and 140 BPM, played back, then overdubbed, and a controller's knob
  ticked with *Learn* under *Recorded CCs*.
- **V6 Flaky smoke test**: `library.smoke.spec.ts`, the isolated preview case, reads the saved project right after
  loading the Starter, sometimes before the autosave has written it (2 failures in 5 runs on its own, round 8).
  A second one, seen once in five rounds of the group (2026-12-17): *a clip's scenes* presses Delete on a clip that stays. Likely the
  *Library actions* menu, closed by Escape just before, gives the focus back to its button after the test focused the clip. Wait for
  the focus to be back before moving it.
- **V7 What the tempo audio spec's fix left** (2026-11-13). `tempo.audio.spec.ts` failed 2 to 6 runs of 8 because
  Chromium now and then hands a worklet's `process` call the quantum before's `currentFrame`, while the audio is in
  order (9 of 24 instrumented runs, every one bit-equal to the offline render); the spec now counts quanta and sends
  its tempo edits from the page ([gotchas](dev/gotchas.md#browser-tests)). Still open: the engine's processor stamps
  its clock and status messages from `currentTime`, which may be stale the same way (none wrong in 72 stamps), so a
  recorded note or touch could land 2.7 ms early once in a long while; counting frames in the processor would rule it
  out. And `midi-recording.audio.spec.ts`'s first case failed once under load, late in a run of the whole audio suite
  (MIDI recording part 3), and passes on its own.
- **V8 Commit the measuring scripts** that rounds 4 and 11b used (`measure.cjs`, the in-place flow timing). Only
  `scripts/profile-status.cjs`, `scripts/measure-selection-levels.cjs` (round 11c-1) and
  `scripts/measure-revert-and-zero.cjs` (round 11c-2), `scripts/measure-second-pane.cjs` (round 11c-3) and
  `scripts/measure-long-timeline.cjs` (round 12a) are in the repository.
- **V10 Hand pass for the wave editor's handling** (rounds 11c-1 to 11c-3), in Chrome, and Firefox and Safari once V3
  is done: every view key (M, R, L, `[` `]` among them, and Shift with a bracket on a non-US layout) and the edit keys
  with the focus on the lanes, on the mark lane, on the toolbar and in the project name field; middle-drag with a
  mouse; edge drags, marker, region and loop drags and auto-scroll on a trackpad; Alt held during a drag with snapping
  on; rename in place in the mark lane; the folded mark lane under 300 px; the right-click menu with Shift+F10; with
  two panes, copying from one sample into another, the splitter on a trackpad, which pane the toolbar and keys act on,
  and both panes under 300 px; the spectrogram (round 11d-1): its colors and frequency scale in both themes, *Split*
  under 300 px, the fill-in on a long file, zooming in and scrolling on a trackpad (the columns on demand); boxes in the
  spectrogram (round 11d-2): drawing and resizing them on a trackpad, their outline in both themes, and listening to
  *Band gain…* and *Keep band* on real material (ringing, the feathers in time and frequency).
- **V11 Hand pass for the arrangement's timeline** (round 12a), in Chrome, and Firefox and Safari once V3 is
  done: the sticky headers and ruler on a trackpad scroll in both axes, at the editors' minimum size and under 600 px;
  the header splitter; pinch and ⌘-wheel zoom; middle-drag on a mouse; auto-scroll while dragging a region on a
  trackpad; snapping with Alt; follow pausing on a trackpad scroll; every key in the *Arrangement* rows with the focus
  on the timeline, on a region and in the project name field. Round 12b adds: drags in the mark lane on a trackpad
  (markers, drawing the brace, its body and edges, auto-scroll past the side, Alt), rename in place, a marker's and the
  brace's menu with Shift+F10, the brace dimmed and lit in both themes, and listening to a loop of a few bars with held
  notes and an unwarped audio region across the jump, and to a click in the ruler while playing (notes cut, audio
  rejoining in phase). Round 12c adds: drawing, dragging and box-selecting points on a timeline lane with a trackpad and
  a mouse, at high and low zoom; the lanes and the corner twisty in both themes and at 120 px; *+ Lane*'s picker by
  keyboard; and listening to a bus fader lane and a region's own filter sweep on the timeline. Round 12d adds: touch
  on a knob with a trackpad, and on a MIDI controller's knob (V5), over a 2-bar loop at 90 and 140 BPM; a seek while
  touching; the feedback and the ● in a lane header in both themes.
- **V12 Library listening pass** (library round): each Factory instrument and effect auditioned once (▶ in the
  Library; the tests check only that every instrument is finite, audible and not blown up, before and after a
  Randomize roll), and a copy of Low Light's stab on a new track played beside the original.
- **V13 Library wording and layout review** (library round): the labels, tooltips and reports each phase was unsure
  of, listed with their screens in the [runbook's queue](archive/library-ux/RUNBOOK-library.md#queued-for-the-user-never-blocking): the Library menu's disabled reasons and drop
  refusals, *This project*'s details, Sounds' empty state, kind labels and tooltips, the library link's wording, the
  Factory's root, details, descriptions and clip names, and phase 7's *Cut*, *Copy* (beside *Copy to My library* on
  Factory rows), *Paste here*, "Drop one sound at a time" and the hint. Also: with the *Library* button the transport
  bar wraps below about 1250 px instead of 1175 px; Sounds' header at 280 px ends a long owner name in an ellipsis and
  keeps the morph slider across selections; the empty Library at 280 × 200 puts *Save Bass to library* before the hint;
  the Factory's content choices (*Hook stab* for a Groove stab, *Pluck* without its arpeggiator, two *Hall*s told apart
  by their descriptions).
- **V14 Profile round 12c's timeline lanes** (round 12c): `scripts/profile-status.cjs` has a `lanes` setup (Bass's and
  the master's lanes open, a fader lane with three points each, the arrangement playing), not run yet: it needs a dev
  server and a preview server from the round's checkout. Compare with 12b's `editor` 87 and `loop` 87 component renders
  a second; the lanes subscribe to the project, not the status, so they should add none.
- **V17 What I3a did not verify**: a layout beyond stereo outside unit tests (no picker reaches one); the device
  request on `context.destination` and its `outputDownmix` fallback on a real multichannel interface and on a mono
  device; Firefox and Safari, once V3 is done.
- **V18 What I3b did not verify**: Scala files beyond the three examples and the parser's cases (real `.scl` and `.kbm`
  files from a collection); tuning, glide and the ramped wheel on a real keyboard (V5); a unison stack or a 32-voice
  patch on a real device and the build's 6 to 7 ms at the cap on the audio thread in the worklet; Firefox and Safari,
  once V3 is done.
- **V19 What I4b did not verify**: the worklet trace on another machine, and in Firefox and Safari once V3 is done; the power
  control in a card's header by hand on a trackpad and a touch screen (a click, right-click and long press; the smoke spec drives
  it with a mouse in Chromium only); a keyboard playing through a switched part on a real device (V5).
- **V20 What I5 did not verify**: denormals on an Intel machine (X4); the worklet trace on another machine, and in Firefox and
  Safari once V3 is done; the sound of *High* against *Normal* beyond the quality tests' figures; the new parameters in a shipped
  patch (I6's rebuild). Of the second listening check, answered by measurement
  ([results](measurements/engine-pi-i5/listening-2-measured.md)), the checks the measures leave open: 15 of taste (rows 15, 18,
  19, 38 and 40, and a part of rows 2, 9, 11, 12, 17, 20, 37, 41 and 51), 10 near a threshold (rows 1, 3, 4, 16, 28, 32, 34 and
  49), 2 the folder cannot answer (rows 31, which needs a second render, and 43), and row 51's choice between the tick and the
  swoop (X44); and what the measures
  cannot see (towards *the same*: a vibrato's depth on a pure sine, a change more than 40 dB under its frame within one frame, a
  dip shallower than 20 dB; towards *different*: two takes of random or interfering material, no masking in time beyond a frame).

## Performance

- **P1 Strict F1/R1 gate**: the first callback (3.265 ms against 2.667 ms) and the +27/+30% no-lane overhead are
  accepted for the demo but unsolved. C6 (prototype-hook measurement) was proposed and not approved. See the
  [F1 status report](archive/2026-10-perf-library/REPORT-fix-F1-implementation-status.md).
- **P2 Suspend DSP on muted and solo-excluded tracks.** Instruments and effects render before the channel strip applies
  audibility. Measure scheduling, voices, inserts and sends separately. Define safe suspension conditions that account
  for audio and note taps, sidechains, audible returns, automation, held notes and release and effect tails. Verify the
  savings, and verify that unmuting brings no stuck notes, clicks or lost tails. Then update the examples' "mute a few
  tracks" advice. Sleep for idle effects, which I4b built, covers the effects a muted track's returns and buses hold once
  they fall silent, not a muted track's own instrument or inserts.
- **P3 Profile idle-track inserts and sends and dense automated note graphs** with reproducible measurements. CPU
  figures in old exploration notes are not a benchmark.
- **P4 Lazy example loading**, measured against the current chunk graph.
- **P6 Library code loads eagerly.** `core/library` is in the eager `core` chunk because the state layer and the UI
  import it (`linkOf`, `graphFitsOwner`, `insertionScope`, the drops). Moving those behind the lazy library service
  would load it only when needed; measure what it saves first (library phase 5).
- **P5 The in-place edit of a long sample blocks the main thread**: on 120 s of stereo, one task of 100 to 130 ms
  (applying the edit, encoding the WAV and hashing it), with the spectrogram on or off (round 11d-1's measure). Move
  the encode and the hash to a worker, or split them into tasks.
- **P7 The trace's check does not read the first callback.** I4a set its limit, 2.127 ms (one and a half times the worst
  first callback of fifteen steady runs; [worklet README](measurements/engine-pi-i4a/worklet/README.md#the-steady-runs-and-the-first-callbacks-limit-i4a-step-7)),
  but `worklet-capacity.ts` still writes the accepted 3.265 ms as `firstCallbackBaselineMs` and `check.pass` ignores
  `callback.first`; the limit is read by hand. Make the check read it.

## Storage

- **S1 Cleanup of unused imported sample bytes.** Edit-made files are cleaned up already (11b). Imported bytes stay in
  IndexedDB after removal so undo works. Never delete bytes only because an item left the visible library.
- **S2 Ask for persistent storage** (`navigator.storage.persist()`), for example at the first in-place edit. 11b
  deferred it because some browsers ask the user.

## Testing infrastructure

- **T1 Migrate the remaining legacy browser checks** in [browser-checks](browser-checks/README.md) (trim and fades,
  LFO and reverb import, piano-roll editing, menus, module controls, return routing, export), and remove hard-coded
  registry lists.
- **T2 CI audio coverage and deployment concurrency**: assess review findings F23–F25 before changing the workflow.
- **T3 Review leftovers**: F19 concurrent lane ownership, and R5 harness and deployment policy, from the
  [remediation plan](archive/2026-10-perf-library/PLAN-review-remediation.md).
- **T4 Typecheck `scripts/`.** It is outside `tsconfig`'s include, so `npm run typecheck` never checks the engine
  harness's scripts (`render-references.ts`, `compare-runs.ts`) or the review benchmark's; they are checked by hand.
- **T5 The golden stochastic guard is coarse.** It misses a muted bass or hat in a scene (2.4 and 3.0 dB against its
  6 dB), and it reads stored parameters only, so a shape or pattern that a wire switches to random is missed. Look at both
  before the next golden retake ([verification](dev/verification.md#golden-renders)); I3b's retake did not.
- **T7 Low Light's `arp` falls silent after about 4 s** in the CPU harness's window (no loop there; its arpeggiator on
  0.2-beat notes). Not investigated: the harness's clip or the content. Its preset rows price a silent track from
  then on.
- **T8 Noise the harness leaves unexplained.** `node/follower` moves ±10% between processes and not within one; one
  automation window now and then reads about 5.6% high (the median absorbs it).
- **T9 The harness's rows hold under its inputs only.** The allocation probe's list of 13 clean nodes is for non-zero
  noise and default parameters (`oscillator` is clean alone and allocates about 25 000 bytes per block in *Drop*), and
  `edge` never fires on noise at −12 dBFS. Add inputs and modes that reach the other paths when I1 ports a node.
- **T10 A measure run is long.** The allocation run takes about 160 s, because *Drop*'s settling replays its forks
  from block 0. A cheaper settling would shorten it.
- **T11 Test gaps I1 left.** No test of one voice signal counted at two sanitizing points, nor of `setFx` on an audio
  track keeping the count; the `Math.random` architecture test's comment stripper misses `//` inside a string and
  `Math['random']`; the harness's `schmitt`, `smooth` and `quantize` rows jump between two values from run to run
  (flagged by `compare-runs.ts`); the allocation probe's *arrangement* row needs 60 000 warm-up blocks for the
  region-boundary path to optimise.
- **T18 Two test files are too heavy for CI**, so CI's `npm test` leaves them out (`CI_EXCLUDED_TESTS` in `vite.config.ts`); a
  local `npm test` runs them. `dormancy-twin.test.ts` needs about 4.4 GB of heap (5.7 GB resident): `verdicts()` keeps every
  cell's renders, schedules and counters for the file's forty tests. It took 331 s on CI on 2026-12-17 and ran out of heap in
  the next run; the workers' limit is 6 GB, since under Node's default it takes twice as long here (71 s alone, not 34). Keep only what the later
  tests read, or split the file, then drop the limit and bring it back to CI. `dormancy-differential.test.ts` needs 1.9 GB
  resident and took 55 to 72 s on CI, the longest file after the twin: bring it back once no worker of it needs more than
  about 1.5 GB (where its memory goes is not looked into; splitting the generated graphs into a file of their own is one way).
- **T13 The golden test reads one set.** `MANIFEST_FILE` in `tests/harness/references.ts` is fixed to
  `docs/measurements/engine-pi-i3a/`, so the listening pass that compares the content with the set the engine work started
  from (`docs/measurements/engine-pi-i0/`) cannot point the test at it. Add a way to choose the folder (an environment
  variable), or compare the WAVs directly.
- **T14 Nothing pins the sound of sample playback.** Since `old-projects.test.ts` went (I2 step 11), no test holds the
  absolute sound of audio clips playing a 44.1 kHz stereo file (loops, trims, fades, re-pitch), of a sampler playing it, or
  "a stereo sample with equal channels renders like mono"; the golden set plays no sample (`references.ts`), and
  `sampler.node.test.ts` holds the node alone. Add a render that plays a sample to the set, or a behaviour test.
- **T15 Test gaps I2 left.** `block-mode-graphs.test.ts` doesn't count one-frame renders, so a silent fallback to
  whole blocks for a node would pass; no unit or architecture test keeps a two-property `{ from, to }` literal record off
  the audio path (only the probe sees one; gotchas), and the other literal records the audio thread writes doubles into
  (`mixTiming`, `horizonTiming`, `clickClock`, records in `audio-track-runtime.ts`) are safe only while every literal of
  their size and first keys holds numbers; no test fails when `withoutRoutes` is taken out of `engineNoteGraph`;
  `oscillator.node.test.ts` checks the buffered loop against the inline one run a frame at a time, so a frame-index fault
  in the inline loop is left to the golden renders; no smoke spec checks the "Modulated" readout, and the
  `EffectiveValue` test renders static markup; the *newest* probe scene has no voice without audio, and the routed scene
  gained an Add, so its figures don't line up with step 4's; the plan's `isBoolean` branch is untested (no reachable
  boolean has a table); duplicate's `domain` argument is pinned by no test; in `bounce-tails` the long delay's and the
  ping-pong's 2 s cases pass with the decision forced off; one unit test failed once in a gate at `f67a2e2`, not
  identified, and four runs after it passed.
- **T16 Test gaps I3a left.** No test of the wave editor's channel count for a file of more than two channels before
  its audio loads (`keptChannels`, which also sizes Insert silence); the structural parameter's smoke spec doesn't
  exercise `pointercancel` or `blur` alone; nothing pins the frame at which a hard-panned voice is freed; the edited
  `docs/browser-checks/` scripts (`properties`, `master`, `stereo`) pass `node --check` and were not run.
- **T17 Test gaps I3b left.** The held-note test of a settings-only change varies mode, glide and lanes and not every
  field (one path today); no test pins the dropped-wire sentence for a file that holds the sampler's old `freq`; the
  probe's `noinline` pass was not run on the sampler's and the comb's per-frame `exp2`; `compare-pitch-nodes.ts`'s comb
  cases at the 20 Hz and 8 kHz clamps measure nothing (the worst case is unaffected).
- **T19 The CPU harness has no rows for the channel strip.** Since I5 step 13 a mute, a solo and a blocked send fade on the
  strip, and the allocation probe has a row for it (`alloc/strip/mute-fade`, 0 B), but nothing times the strip: rows for a strip
  at rest, one fading and one whose sends fade would keep what the fade costs in view (step 13's review timed it by hand: a strip
  costs about 1.9 times its rest cost for the two blocks of a fade; [baselines](reference/baselines.md#engine-pi-i5)).
- **T20 The allocation probe asserts no row.** Every row, those that must read 0 among them (`alloc/strip/mute-fade`), is printed
  as JSON by `npm run measure` (written to `cpu-alloc.json` with `MEASURE_OUT_DIR`) and read by hand into the campaign's README and
  [baselines](reference/baselines.md); a row that stops reading 0 is caught only when someone reads it. Assert the rows that must
  read 0.
- **T21 The build test's buffer floor reads the whole process.** `tests/harness/cpu-build.test.ts` asserts
  `arrayBufferBytes > copies * 128 * 4`, and `cpu-build.ts` takes that figure from the process-wide
  `process.memoryUsage().arrayBuffers` before and after the build (lines 93 to 111). When earlier builds' buffers are freed inside
  the measured window it reads 0 or less: 5 of about 2,900 measurements under four parallel workers (30 of 30 read 361916 alone).
  It failed once in a full `npm test` during I5 step 13 and passes alone; the floor before the step (4096) fails the same as the
  new one (6144), so the step did not cause it. Proposal: assert the instrument's own buffer sizes, and keep the process delta for
  `npm run measure` only. Changing the assertion is the owner's call.
- **T22 Test gaps I5 left.** The insert graph's test of a quality change (`engine/quality-install.test.ts`) claims the output bit
  for bit its unedited twin's after the dip, which rests on the last differing frame falling inside the dip. The LFO's start reads
  `phase` and `fade` at the block's start, not a buffer's first frame (X40); whether the executor ever hands a first block such a
  buffer is unchecked, the fault the second listening check found in the reverb's predelay being of that kind (the comb was probed
  and does not have it).
- **T24 The 40 µs is not checked in CI.** ADR-0015's Consequences run the preset gate "in CI", but its CPU part, 40 µs per
  voice per block over every Factory instrument's per-voice row, is asserted in `npm run measure`, which CI does not run. Its one
  file, `npm run measure -- tests/measure/engine-presets.measure.test.ts`, would add about 35 s to the job (21 s on an M3
  Pro, CI about 1.6 times slower). The flagship voice's own row waits for I6
  decision 12.

## Engine

- **X1 The engine-improvements PI**: seven iterations (I0–I6) closing the gaps in
  [REPORT-engine-gaps](active/REPORT-engine-gaps.md), on `feat/engine-pi`, after rounds 12d and 13a (done on
  `feat/ui-themes-1`). Its [ADRs](decisions/adr/README.md) are one consistent draft set and its decisions settled
  (2026-11-07); I0, the safety net, I1, the node contract and the plan executor, I2, the modulation model's engine
  half, I3a, channels and layouts, I3b, voices, pitch and tuning, I4a, the graph's life cycle, I4b, switching parts off
  ([I0](archive/engine-pi/PLAN-engine-pi-i0-safety-net.md), [I1](archive/engine-pi/PLAN-engine-pi-i1-node-contract.md),
  [I2](archive/engine-pi/PLAN-engine-pi-i2-modulation.md), [I3a](archive/engine-pi/PLAN-engine-pi-i3a-channels.md),
  [I3b](archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md),
  [I4a](archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md),
  [I4b](archive/engine-pi/PLAN-engine-pi-i4b-switching-off.md)), and I5, the DSP kit and the core upgrades
  ([I5](archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md); one part cut by the owner, the comb's `dispersion`, X37), are done; I6,
  hardening and release ([plan](active/PLAN-engine-pi-i6-release.md), the full plan in 17 steps), is next. It covers P2 in part
  (sleep for idle effects, done in I4b); muted-track suspension (P2) and the feedback pair (G5) are not in it.
- **X2 The flagship synth and the Factory library**, built on the PI
  ([REPORT-flagship-synth](active/REPORT-flagship-synth.md)); L7 (Factory presets) becomes part of it.
- **X3 Presses and per-set actions as sample-accurate events.** I1 keeps a switch's press and a source's reseed
  working through a declared parameter latch (ADR-0005 `latch`): the engine counts the sets between two blocks and the
  node acts at the next block's start, as v1's `setParam` did. A press is still two parameter sets, so it can't carry
  its frame, be recorded, or come from MIDI with its timing. Analyse a press as an event (a command or typed setter with
  a frame offset, or the message transport of [the message-runtime idea](active/IDEA-message-runtime.md)), together
  with MIDI, recording panel gestures and sample accuracy; it changes the command protocol and the node interface.
- **X4 Denormals on an Intel machine.** Feedback state that decays is flushed under 1e-20 (ADR-0005 rule 4; the
  follower, the level meter and the compressor snap below 1e-300, *Geiger* below 1e-46), and ten seconds of silence after an impulse leave no state under
  1e-20 in a filter, a comb, an EQ, a delay, a ping-pong or the math node's *Smooth* (`denormals.test.ts`). The cost was measured on an Apple M3
  Pro, where a denormal costs nothing ([cost pass](measurements/engine-pi-i5/cost-pass/README.md)). Open: the same
  measurement on an Intel machine, where denormals cost (I5 decision 24): the node rows of the five rebuilt nodes, the
  EQ, the delay and the ping-pong fed an impulse and then silence, with and without the flush.
- **X5 A per-node stage hint (EG16)**: `PatchNode.stage` for a node that may run per voice or shared, honoured by
  `planStages`. Not built in I1 (decision 217): `sanitize-patch.ts` rebuilds nodes from a whitelist, so it needs
  persistence, the structural signatures (`library/clips.ts`, `preset/assets.ts`) and `diff-project.ts`, about half a
  day before any UI.
- **X6 Small things I1 left in the engine**, none reached by shipped content or measured as a cost:
  * a finite value that overflows after the last sanitizing point (a fader gain over 1 on a sample near 3.4e38) isn't
    caught live;
  * the arrangement's region-boundary path allocates about 200 bytes a boundary while unoptimised; the audio arrangement's reused start and stop records stay in the engine's `ScheduledEvents` until the next block's `audioEvents.clear()`; `regionNoteEvents` walks every pass to the span's
    end per block; clip settings are cached by object identity (clips are immutable today);
  * the Send copies both 128-frame channels every block; `FxGraph` clears 128 frames, not `frames`, and sanitizes both
    channels of a mono graph; `Automation.set` copies 128 values per stretch; every unwired parameter has a 512-byte
    automation buffer;
  * behaviour that differs from before I1: a curve on a Switch's `on` presses nothing, and a `pulse` set before `on`
    between two blocks times that press by the old length; the pitch detector reads a non-finite input as 0; the
    follower's state drops to 0 below 1e-300; a Sample and hold keeps a non-finite input until its next trigger and a
    Control delay passes one on for up to its time; a NaN event frame sorts differently above and below 512 scheduled
    records;
  * a delay's declared tail for a synced time assumes 40 BPM, and the filter's assumes its cutoff signal within ±1;
    `NonFiniteCount.frames` counts samples.
- **X7 A declared flag for parameters that mean whole steps.** Since I2 step 4 the engine snaps a ramp each frame only
  on options, booleans and stepped counts, and it knows a count by `step` with `smoothMs: 0` (ADR-0004 "The value of a
  parameter" rule 6), which borrows the smoothing field for a second meaning: a count that should smooth, or a setting
  with `smoothMs: 0` that isn't a count, can't be said. Reconsider an explicit `ParamSpec` field (`discrete: true`, ADR-0005's
  table) when a node needs it (the owner, 2026-11-14). Since I2 step 6 a control whose
  own `step` parameter is above 0 also counts, a per-instance mark the same field would carry.
- **X9 Stillness as a fact of the producer.** An audio-rate parameter fed by a source that holds still hands its node no
  buffer, and the engine knows it by comparing every frame of the block (I2 step 5): about 1.6 to 2% of a scene, Low
  Light about 3%, mostly knobs bound to gains and cutoffs. A node that knows its output is a constant fill (a control,
  `control.node.ts`; a pure node whose inputs and parameters didn't move) could say so, an ADR-0005 addition, and the scan
  would go. Look at it alongside I2 step 7's block mode, which already marks the nodes that render one frame (the owner,
  2026-11-14). The scan also runs per voice: `RunningTable.runAudio` (`instrument/param-table.ts`) calls `holdsStill` every
  block in every voice, so a knob in the global stage bound to an audio-rate parameter is scanned once per voice (128
  frames, about 42 ns) plus the call chain `table.run` → `runAudio` → `commit`; a fit over 45 presets gives 0.103 µs per
  audio-rate bound table per voice a block and 0.013 per block-rate table (R² 0.92), about +0.3 µs on a hat or shaker voice.
  Scan a global-stage source once per block for every voice, or let the producer say it holds still: about 0.25 µs per drum
  voice at most, about 4%.
- **X10 A send level as its own command.** `track/setSends` carries the levels as a record keyed by return id, and
  reading a level out of it boxes a double: since I2 step 6 a set that only moves levels changes them in place, 16 B a
  level on the command path (about 2.3 KB a set before). A `track/setSendLevel { trackId, returnId, level }` command
  would make a streamed send free and let the probe's *sets* scene cover it; it changes the command shape (the owner,
  2026-11-14).
- **X11 48 B a block from a return track in the probe's last place.** A project with a return track and no set, run as
  the probe's last scene, allocates 48 B a block (at I2 step 5's HEAD too); without the return it reads 0, and Drop's
  returns read 0 in their own place. Not explained; the sites are `renderBlock` and an out-of-line `Math.min`
  (`docs/dev/gotchas.md`). Bisect it with `ALLOC_SITES=1`.
- **X12 A note node in a module that a sound graph uses.** Whether a node may be added is asked of the graph the
  module was opened from, not of the module's uses, and `moduleDomain` takes the first node that has a domain. So a
  module of controls and math used in a sound graph can gain a note node (opened from a note graph, or from a file):
  it then counts as a note module, its routes are listed as "Not applied here", and the sound use still plays them.
  Refuse the node where a use forbids it, or say what a mixed module is (ADR-0004 rule 8, I2 step 10).
- **X13 The buffered loop out of `process` in the other nodes.** A node whose `process` holds its buffered branch
  (`held.frame(i)` per frame) inside the frame loop is compiled with that branch live once any instance in the process
  runs under a parameter buffer, and its no-buffer path slows: I2 moved the oscillator's buffered loop into a method of its
  own, branched once before the loop, with the no-buffer loop left inline (the pattern the filter's `processSampled` had), and the
  chord total of the 54 instrument presets went from 9.0% over I1's to 4.7%, the rows more than 10% slower from 108 to 19
  (`docs/measurements/engine-pi-i2/final/`). The same shape is in
  `control`, `compressor`, `delay`, `geiger`, `lfo`, `pingPong`, `perlin`, `reverb`, `sampler`, `selector`,
  `xyPad`, `follower`, `level` and `pitch`. Split them node by node, each checked with the node rows and
  `npm run golden` in exact mode.
- **X14 An audio-rate parameter steps when a held source changes.** A source that holds still through a block hands an
  audio-rate parameter (`pitch`, `detune`, `cutoff`, `gain`) no buffer, so a new value from the MIDI CC node or a knob
  without smoothing lands as a step at the block's start, where a block-rate parameter ramps across the block. The Note
  node's `pitch`, `bend`, `pressure` and `slide` no longer step: they ramp over 128 frames (ADR-0004 "Rates and
  smoothing" rule 5). What is left: ramp a held source's change across the block on an audio-rate parameter for the CC
  node and a knob too, or keep the step and the advice to put a *Smooth* after the source.
- **X15 Small things I2 left in the engine**, none reached by shipped content or measured as a real cost:
  * allocation and cost: starting a ramp on a log knob boxes `log2`'s result (32 B a ramp start, about 3.4 B a block
    with a set every few blocks; the *arrangement* row reads 96.4 against 95.5 for it, and `smoothing.ts` says nothing
    allocates); `runAudio` is 440 bytes of bytecode against V8's inlining limit of 460, and `runStage` 492, past it; the
    routed gain makes three passes over the block where a fused one would save about 0.25 µs; `runCurve` takes `norm`
    per frame per voice of a curve every voice shares; option and boolean tables keep an unused ramp buffer;
    `withRouteDepth` rebuilds the connections array on a rebuild; `runOneFrame` fills a moving table's ramp buffer that
    a wired block-mode node reads only the last frame of; an LFO or Perlin whose rate a moving source drives renders the
    whole block every block; the hop loops cost about 80 ns a node a block; `blockModeNodes` is O(nodes × wires) a
    compile; `readFinite` scans a return's and a bus's board when nothing was sent to it; the direct math settings
    read 5 to 68× under a curve (a lane form of the rules would cheapen them), unwired operands 1.2 to 27×, the switch
    27×; `comb/pitch` +5 to 7% through `exp2`; per-frame pan trigonometry under a volume ramp; `status()` builds a throwaway object for the `effective` spread (+25 B a
    report while watched), and `EffectiveReport.rebuild` allocates once per revision on the audio thread; in one
    probe with a single held voice the math node's `emit` allocates about 4 KB a block on `Math.fround` (JIT type
    feedback, not verified, no probe scene reaches it);
  * behaviour: a released voice with no audio path keeps a shared parameter while its outputs still move bit for bit,
    so a *Smooth* after its envelope pins a shared cutoff for 2.4 to 5.4 s while an older held voice waits (a
    threshold on the change a frame, like the audio path's −80 dB, would fix it), and a control into a shared node's
    input counts as audio; before the first note a shared socket reads 0, below a parameter's minimum; a voice wire into a structural or latched socket, or a route into
    a `bindingsOnly` one, gets a newest target copied every block and read by nothing; a hand-written patch can route
    into a knob's `value` or an xyPad's axes, which have no socket; `perlin.octaves`, `display.decimals` and the
    sampler's `root` have a `step` without `smoothMs: 0` and ramp, a control's `min`, `max`, `step` and `default`
    ramp over 10 ms, and a delay's `time` set settles in 40 ms where it took 20; a curve frame beyond float32 range
    leaves a ramp holding Infinity; non-finite volume, pan and master values, and a non-finite level for a send the track
    doesn't have yet, are taken; a wired and buffered math operand leaves its held value at the block's start; `smooth.time`
    and `perlin.voices` stay out of the sampled list though the fixture's runs match; touch recording
    and `library/clips.ts`'s lane insertion take a `'set'`-latched parameter (a lane that does nothing); *Restore
    previous* on a backup below v16 says "no previous project" instead of the version message, and an old
    `sfxlab:pre-signature-v9` entry stays in localStorage unread; `saveProjectPreset` reuses a revision whose
    signature matches, so a depth-only change keeps its old depth;
  * the ADR's wording: what a polarity override on a `pitch` or `value` source means (read raw today), and that a
    binding alone gets no clamp or knob mapping.
- **X16 What the patcher's route rows leave for I6's route list.** Grouping a node whose route comes from outside the
  selection leaves a route into the new use's input with no row; a route from a control (a macro, ADR-0015) can't be
  drawn by hand, only made from a binding with the row's toggle; Paste, Duplicate and Unlink leave routes behind
  without saying so; *Unwire* and *Disconnect* remove routes too; the "Ignored where this module is used in a note
  graph" note shows whether or not a note graph uses the module; with two graph editors for different owners open,
  only the later one shows modulated values, and pinned panels show none.
- **X17 A file of more than two channels folded to stereo at import.** The decoder keeps a file of more than two channels
  as one averaged channel, so the sampler and an audio clip play it mono, though a stereo downmix by the table
  ([mixing and routing](architecture/mixing-and-routing.md#channel-layouts-the-pan-curve-and-the-downmix-table)) would keep
  its image. It changes the decoder (`keepChannels`, `src/audio/decode-audio.ts`), the stored sample and its `SampleInfo`,
  and the wave editor, which counts the kept channels before a file's audio loads; the sampler's and the audio track's
  played count follow (the owner, 2026-11-16).
- **X19 Small things I3a left in the engine and the patcher**, none reached by shipped content or measured as a real
  cost:
  * the layout module: the general downmix path starts its sum at +0, so a −0 input comes out +0 (stereo to mono takes
    the exact path); mono into `ambix` fans out into every component, which is ADR-0006 rule 3's letter but not an
    encode, and `{ discrete: 1 }` into stereo follows the discrete rule (`layoutOf(1)` is `mono`, so neither is
    reachable; decide both before ambisonic nodes); above two channels *Pan* and *Downmix* read a bare count as
    `discrete` and keep the first channels;
  * cost: no check at registration of a declared port count; `downmixFrames` repeats `downmixInto`'s loop (held equal by
    tests) and its taps loop branches per frame on the write; *Pan* and *Downmix* build their matrices at create (about
    6.7 and 3.7 µs an instance); the compressor's mix pass re-reads a per-frame mix with Mix unbuffered; the lifted
    *Reverb* pair repeats the predelay *Stereo reverb* shared (3% at the node); `pan/constant` reads 1.14 from the
    mono/stereo dispatch (decision 254); `StereoBus.process` reads its width through `channelsOf` each block, the
    strip's `mixDown` tests `signalRight` per frame and the engine writes `monoDestination` per track per block (no cost
    measured); an audio track reads a mono sample's channel 1 as a second read of channel 0; no runner and no probe scene has a mono layout, so "mono stays cheap" (ADR-0006
    rule 6) is unmeasured at the ends;
  * behaviour: a compressor with a mono `in` and a
    stereo `sidechain` makes two identical channels (the widest of its inputs; ADR-0006 rule 6 says nothing of a
    sidechain); a stereo send into a mono return is the average within 5.7e-8, not bit for bit (the *Send* node still
    declares two channels); `ReadChannel 'mono'` and `valueAt`'s `monoAt` branch in `audio-clip-playback.ts` have no
    engine caller; neither the sanitizer nor the graph editor checks `insertOnly` for a module's contents; `graphShape`
    is exported through `@core` for its test; `StereoBus` keeps its name;
  * the patcher: no width marks inside an open module (they need the use's context); a module exposing an inner
    *Downmix*'s Layout as a knob shows its outside port at the stored layout; an armed recall of only structural
    entries while stopped throws "Armed recall requires playback…" before anything is recorded; `snapshots.ts` admits a
    structural parameter even when it is non-automatable for another reason (neither structural parameter has a socket
    or a panel kind); an outside change arriving while the Spread slider is dragged can leave it showing its draft
    until it loses focus (Chromium fires no `change` when a drag ends where it started), and the draft resets after
    paint, not during render.
- **X22 Small things I3b left**, none reached by shipped content or measured as a real cost:
  * lanes: with an even lane count lane 0 is detuned by `detune / (N − 1)`, so a shared node read from the newest voice (a
    shared oscillator, a key-tracked shared filter) is that sharp; at detune 0 the lanes' fixed start offsets sum a
    fixed comb in the harmonics, not √N; a gate-only patch clicks at its first note's onset on lanes other than 0
    (`lanes.ts`'s header);
  * tuning: a preset recall and the signatures hold no node's `tuningId` (as `trackId`), so a recall leaves a *Tuning*
    node on its file and a library item plays 12-TET in another project; a key held in a mono stack that a retune
    unmapped comes back at its own 12-TET pitch; a dangling `tuningId` after a file's removal plays 12-TET; keys
    outside a `.kbm`'s first and last play nothing where Scala's words ("to retune") may mean untuned; moving the
    project from a file back to 12-TET forgets an earlier reference pitch; *Project tuning…* is under File while there
    is no Project menu (the UI review decides);
  * voices: the quietest steal measures a note younger than a block on its frames, so a loud one released within 4
    frames of its start can read as the quietest; `age` is float32 and repeats frames on a note past about 300 s;
    `random` is worked out every render (done once at the note-on it ran unoptimised and boxed); a live unison set
    allocates about 37 B (16 of them the pool's `configure`), on a rare path;
  * cost: the sampler's `deriveFrame` redoes the start's floor and Tune's ratio every frame under any buffer
    (`route/sampler/pitch` 8.16 µs a block against 3.00 on a constant); `automation/oscillator/constant` reads 1.92 to
    2.06 µs a block, +7% with no known cause.
- **X23 The presets' per-voice and pattern rows that I3b made slower.** 43 of the 93 preset rows more than 10% slower
  than I3a's had no recorded cause; the owner accepted them (decision 271). I4b step 10 profiled them
  ([x23-rows](measurements/engine-pi-i4b/x23-rows.md)):
  * The Note node wrote all eleven outputs, read or not. It explains 41 rows in part, and no row in full: 7% to 27% of a
    row's rise, by counting calls. It now writes only the outputs something reads (ADR-0005 `NodeIO.read`).
  * The rest of those 41 rows, and both `idle` rows in full: no cause found.
  * The oscillator's copies cost the node time and are gone, but they cause none of the 43 rows.

  Open: on average the 43 rows are no slower than at I4a. I4a's code was run beside the new code in one session
  ([final](measurements/engine-pi-i4b/final/README.md)): the 43 rows read 0.997 of I4a's on average, all between 0.952 and 1.036.
  The unexplained rise against I3b stays accepted. Not due.
- **X24 The allocation probe's note scenes read under 2 B a block, not 0.** After I4a's step 6 made note events rows
  of reused lists, five scenes keep a residue that settles over the trials as V8 warms the code: *Drop* 0.57, *steal*
  0.85, *arp* 0 or 1.71 by run, *arrangement* 1.56 (1.43 before, the 0.13 with no site found) and *live-arp* 0.87 (its
  twin with the same notes held and no commands reads 0). The sites are code that runs once a note, not note-event
  code: `ParamTable.valueAt` in blocks a note splits, the Note node's `writeFact` ramp after a note-on, and
  `Voice.measurePeak` on a steal's search. *unison-sets* reads 7.0 from `VoicePool.configure` on `track/setVoices`, a
  command's garbage (X22). The owner accepted the rows (2026-11-21) and left these paths for a later plan. Since I4b, the probe runs the
  startup code first, as the app does ([probe-startup](measurements/engine-pi-i4b/probe-startup/README.md): four runs with it, three without).
  *Drop* reads 5.14 B a block in all seven (0.57 at I4a); its extra is slow warm-up, and it falls to 0.3 to 1.4 B over many windows as the code warms
  (step 11a's long run, [build-causes](measurements/engine-pi-i4b/build-causes/README.md)). The owner accepted *Drop* on 2026-12-03.
  *Arrangement* reads 2.29 (1.56 at I4a; 4.09 in the probe before it ran the startup code), in all four runs, judged against the plan's 3.5.
  Counting runs kept in other folders and two not kept, *session-audio*, which must read 0, read 1.10 in 3 of 7 runs with the startup code and in none of 6 without it, and *switch* 0.43 in 1 of 7
  and none of 6; the runs are too few to say whether the code causes it, and the counts are in the folder. The owner accepted both readings.
  Since I5 (from steps 1 to 9; step 10 changes nothing here), three scenes read above I4b's figures in the medians: *power*'s first
  window reads 12.7 to 13.3 B a block in every run (I4b never), so its median reads 1.79 when a stray window lands second (I4b 1.64);
  *steal* 1.10 in every run (I4b 0.84 and 0.85); *Drop* 4.74 (I4b 0.84 and 5.39). No site was found: the site report names none, and
  *power* alone in a fresh process reads about 16 B a block on both codes
  ([cost pass](measurements/engine-pi-i5/cost-pass/README.md#the-allocation-probe)).
  In I5 step 13 *steal*'s trials read 0.5 to 7.9 B a block, in runs with two spare voices and with four alike. *power* flips between
  1.64 and 12.7 B a block with the shape of the LFO's code, though the LFO is dormant in that scene: a cheaper version of step 13's
  LFO read 12.7, the one kept 1.643, and the site sampler names no site. The row is a fragile check for a change to a node.
- **X25 An audio track's clip automation is dropped when a quantized launch's boundary falls in the second half of a frame.**
  The automation takes the clip in frame k, the start rounds to k + 1, and the horizon's `finish` runs with no clip playing,
  so the clip's lanes are finished before the clip plays. It predates I4a (the same through `mixSegment` before whole
  blocks; found in step 5's review). Fix it where the horizon is planned, with a test that launches at a boundary just past a
  frame's midpoint.
- **X27 Small things I4a left**, none reached by shipped content or measured as a real cost:
  * builds: a graph that keeps failing to compile freezes every engine update, with only a `console.error` (show it in the UI?);
    the patcher's width (`graphEnds`, `patchOutputChannels`) ignores the unison's spread, which `voiceWidthOf` counts (it predates
    I4a); units near 1.5 flip between runs (`perlin`, `pitch`, `comb`, sometimes `divide`, `clamp`, `schmitt`, `clock`) and stay at 1
    under the constant's 2× margin; each routed parameter of an instrument's global and voice stages has a 1 KB `part` buffer and each
    global output the shared stage reads a 512-byte block, made at build whether or not the instrument splits (heap, not a block's); a
    non-strict engine's tools set the budget only if asked; an insert-graph edit compiles the instrument to read its width; the real
    rows of the build harness run in a worker only under `npm run measure`, and no unit test loads it, so the gate stays green if it
    breaks; the edit's garbage (8 MB allocated and 4 MB live for the 80-node voice at 32 voices) could be cut further by keeping the
    pool and the records of the kept copies (decision 275's other option, which changes ADR-0005); the 16 × 8 build's heap read 1.8 MB above I3b's in one run (11.4 against 9.5 MB), cause not found;
  * installs: a *Track audio* node always counts as heard (`sideEffects`), so an unwired one switched to another track dips the graph
    for 10 ms that nobody needs, and a path only an indicator reads does the same (decision 280); a tool that makes an unheard edit of a
    kept stateful node's input and reads the graph at once sees the old graph for about two blocks; a kept envelope whose gate source
    changes passes the change on (a unit row; no render can show it); a node with two audio inputs, one of them changed, is not a case
    yet; of two kept stateful nodes in series only the first fades; a kept sampler's own switch falls at the bottom of the dip;
  * tests: a copy that joins while a route depth ramps (`rampingDepths` at `joinStage`) is pinned by no test; removing the
    `monoVoice` clear in `VoicePool.letGo` fails none; `plan-form.test.ts`'s `setVoices` case passes by construction (the cover is
    `plan-form.diff.test.ts`); the plan-form golden renders only the first build; the browser helper's `SampleBank` gets no
    `sample/setChannels`; a non-strict engine's `PatchForm` allocates per set (tools and tests only); `qualify` makes a node's
    `qualified` list in a block the first time an effect hands back its own input, which no shipped effect does.
- **X28 A live set survives an install back to the running plan's value.** At an install by identity a kept node takes the new
  plan's value only where it differs from the running plan's (`Automation.share`), and a live set never reaches the running plan;
  so after a set, a structural command whose plan stores the running plan's value (a recall or a replace that also rewires) keeps
  the set, bound or not, and the engine differs from a whole build until the next set. It predates I4b (found in I4b step 2's
  review, `switching-stored.test.ts` pins that bound and unbound agree). First check whether the app's sync can send that
  sequence; if it can, compare against the live value instead.
- **X29 A node reset at a voice's start ticks behind a free-running oscillator.** An oscillator keeps its phase from note to
  note (it restarts only when its voice is reset by a steal). Where a comb or a resonant filter straight behind it is reset at
  a voice's start from silence (it was switched off by its own `active` at the voice's last note, as at I4a, or was dormant
  then, I4b step 6), the oscillator's running frame enters the empty node as a step and returns one period later: a second
  difference of −9.5 dBFS on a comb at feedback 0.95, where a new voice reads −46.0. A fade on the node's input there was
  tried in I4b step 6 and taken out: it softened the attack of every such note by 9 dB in its first 2 ms where the envelope
  comes before the node. The oscillator now has a retrigger choice (I5): at *note* it restarts at its `phase` at each note
  start, a band-limited edge one frame into the voice's first block, so from there the node behind it hears the wave from its
  start, not from where it ran to. Not measured against the tick: the voice's first output frames still carry the old phase
  (the restart is one frame in, and the output two frames late), and only a wave that is 0 at its `phase` (a sine at 0)
  enters the empty node without a step. *free*, the default, is as before. Left: measure the tick with *note*, and the other
  candidate, a declick of a few frames on a reset node's input only where its first frame is not silent. Not reached by the
  shipped content, whose layers are not switched.
- **X30 Small things I4b left**, none reached by shipped content or measured as a real cost:
  * voices: the audio differs between chunk sizes (by 0.27 to 0.39) when a pitch is struck again while its voice still releases.
    It was found in I4b step 5 and is not made by it (the commit before gives the same figures); a chord alone and clip note-ons
    inside a block are exact across sizes. Find where the render splits at the note and why the released voice's tail differs;
  * cost: `tailSeconds` returns a boxed number, so a case that works a tail out every block under a set (`scene/sleep-knob`) allocates
    7.95 B a block. A `Float64Array` out-slot in place of the return would fix it and changes the contract (ADR-0005), so it goes
    with X24;
  * sleep: a switch off, or a walk, of a filter that is asleep wakes the reverb behind it inside a module use for about
    1.5 s before the reverb stops again as unfed (the count starts again after another absence); the bounce asks only
    whether a gap is declared, at the stored values, where the engine's switch reads the tail from the values a node holds;
  * modules: a use's fade scaling a member's output before the stop check reads it (not verified); no test for an install over that
    check in an instrument's shared or voice stage; the crossfader's carried ramp overshoots by about 0.08 past an end; the `ended`
    bit keeps a left port live one block more; no test for a shared-stage latency line fed across voice to shared from inside a module
    use while the use is off (REPORT-i4b-module-boundaries, F4), and none for nested bypassed exits (F2);
  * cost: `audioSelector/curve` and `audioRouter/curve` read 0.085 B a block with no site found; `scene/switch-bypass` reads 0.87 and
    `scene/dormancy` 2.90 B a block;
  * notes: an off note node still gathers its input; the note controls call `flattenScopes` on every call on the main thread (3.9 µs
    against 2.3 with three note uses); the whole note spec is posted at every switch; `processorTurn` repeats the running path's code
    so the hot path stays inline; a switch and a cancellation in one range leave the release's note-offs after the sink's all-off
    (the pool matches by identity); no test pins that a note exit passes nothing in the range where its use stops or that `reset`
    clears the sinks' exit tables;
  * switches: a voice table reading a wider global source through its own downmix reads its own sum at its block's end (untested, no
    switchable global node is wider than mono); in a split block a newest voice's node reaching full level in an earlier segment starts
    the shared blend a block early (timing only); a set on a bound parameter's stored value jumps, there being no automation target to
    ramp it; `adopt` allocates on an install; the tail at a stop counts a parameter as still when its block's first and last values
    match; the curve cache of the fades is never cleared (one table per fade length, bounded by 20 ms); a latency line's gains lack an
    install's fade (no shipped node has a latency); a copy that played under bypass and went idle keeps its pairs built at later
    installs; a node's pairs keyed by port and wiring have no test of their own (no definition has two pairs); no differential
    cell switches two nested levels at once; a cross-stage pair's parts across a change of width were not exercised; `scopeGains` and
    `chainPhaseWith` are copies of `track` and `chainPhase`, so a change to the turn or the phase rule is made twice;
  * dormancy and sleep: `AWAY` (a reader's hold mark) is not stripped at a start while the node stays gated; a dormant-then-gated node
    whose use is read on in the first block is reset twice (harmless); `setDormancyDefault` and `dormancyWalks` are in the barrel; a
    zero-frame block after an adopt clears the silent mark; the modulators run on behind sleeping parts; the highpass at low Q
    declares up to 15 times its ring; `fullRate` carries two meanings; `listeningSharedByPort` could be one cache with the other;
    found and not made by I4b: a use read off in a voice's first block whose member has a bound switch is not reset when the use
    comes on later, and a shared-stage reader whose `active` is bound to a voice's velocity fades in at each note (both HEAD's);
  * patcher and status: `GraphPower`'s layout is built on the render thread at the first read after a watch or a swap (as
    `EffectiveReport`'s); `modulePairLatency` asks nodes at quality `normal` and one channel and the UI shows it at 48 kHz; `setPath`
    keeps a deeper level's use id when a level above changes (no caller does); the module editor's looks for the members of a use are
    not asserted in the spec.
- **X31 What I4b costs that its plan did not allow.** On 2026-12-03 the owner accepted every item but the first, and
  of the first accepted the slice p99, for now.
  * the graph build. **Fixed** ([build-fixes](measurements/engine-pi-i4b/build-fixes/README.md)): the 16 × 8 build went from 12.2 to 6.5 ms
    (I4a 5.6), the flagship's slice p99 from 4.9 to 0.19 ms (0.17), and an edit of the 80-node voice from 14.0 to 14.8 MB down to 11.5 to
    12.5 MB (7.0 to 8.2). **What remains**: the slice p99 on the shipped content's 75 plans reads about 0.6 ms (I4a 0.33), accepted for now
    in place of the 0.3 ms bound; 32 × 4 takes 7.2 ms (5.7 to 6.1), the rest of that time not explained; and the heap a 16 × 8 build holds reads
    10.55 MB (I4a 8.92), the 32 × 4 one 10.07 (8.55), both unexplained, the rise having come with I4b before the fixes. **Not built**: fix 3 (the
    switch's early exit, shared ports and exact lists) and fix 4 (fewer passes per copy), which gained little
    ([build-causes](measurements/engine-pi-i4b/build-causes/README.md));
  * `low-light/drone/idle` reads 6.69 to 7.48 µs, 1.11 of I4a's over four runs on each side;
  * a note-on with three of four parts off costs more than the voice with one part (the floor is about 0.1 µs): 0.33 µs more for
    oscillators stored off, 0.49 off by velocity, 0.48 for uses stored off, 0.99 off by velocity. Step 4's code, run in the same hour as
    the new code, reads +0.04 to +0.12, +0.28 to +0.30, +0.17 to +0.18 and +0.60 to +0.62; the new code there reads +0.29 to +0.32,
    +0.53 to +0.56, +0.35 to +0.52 and +0.97 to +1.02. For the uses the difference rose because the one-use voice got cheaper (3.34 to
    2.77 µs): their full cost is flat or lower. The oscillator rows' full cost rose by 0.07 to 0.1 µs
    ([README](measurements/engine-pi-i4b/final/README.md));
  * the sleeping return costs +0.12 µs a block over the empty one.
- **X32 Second-order ADAA for the drive.** I5's drive (the filter's `tanh` stage) uses first-order ADAA, which takes
  aliasing about 10 dB below plain `tanh` at *Normal* (a 5003 Hz sine at +18 dB: −19.5 to −29.8 dB in band) and
  about 37 dB through *High*'s 2× (−56.1); the plan had asked 20 dB at 1×, which first-order ADAA cannot reach (its
  one-frame average is −9.7 dB at the 7th harmonic's 35 kHz). Second-order ADAA measured −44.1 (24.6 dB better) in
  float64; it needs a dilogarithm for `tanh`'s second antiderivative, two fallbacks for small steps, more cost per
  frame, and ADR-0011 rule 2 extended. The owner accepted first-order on 2026-12-05 and keeps this for later (I5 step 3).
- **X33 Thin pulses alias more.** With I5's four-point edge correction a pulse at width 0.2 to 0.8 meets the 50 dB
  floor at 2000.5 Hz, but at 0.1 or 0.9 it reads about −41 dB against its fundamental (−44.8 at C7): a thin pulse's
  fundamental is weak and its folding harmonics strong. A longer kernel (six points or more) or the oscillator at 2×
  under *Normal* would fix it, at a cost in CPU and delay. Accepted by the owner on 2026-12-05 and recorded with a
  ratchet (I5 steps 2 and 5).
- **X34 Hard sync aliases more.** At *Normal* a saw hard-synced at ratio 2.7 reads −43.3 dB in band at C7 and −45.7
  at 2000.5 Hz, and at ratio 1.5 −49.0 at 2000.5 Hz, against the 50 dB floor; *High* reads −76 to −82. An independent
  synced saw built in the test with exact reset times reads the same within 0.3 dB: a synced wave's fundamental is
  the master's, about 9 dB under its loudest harmonic, and the figure is taken against the fundamental (against the
  loudest harmonic C7 at 2.7 reads about −52). Fixes: the oscillator at 2× while `sync` is wired (wiring it already
  rebuilds the node; about 3.2 µs a block against 1.7), or a longer kernel. Accepted by the owner on 2026-12-05 and
  recorded with a ratchet (I5 step 5); the tripwire is the listening check after step 6: if synced leads sound
  harsh, 2× while `sync` is wired.
- **X35 Higher peaks at *High*.** Under *High* the oscillator's 2× core comes down through the polyphase IIR
  halfband, whose phase shift near the top of the band raises the corrected waves' peaks: a saw at 110 Hz 1.42
  against 1.11 at *Normal*, a pulse about 1.45, 1.59 on a wave switch; the harmonic levels are within 0.15 dB of
  1/k. An export at *High* of a mix near 0 dBFS can clip where *Normal* does not. Recorded by the owner on
  2026-12-05 (I5 step 5); the tripwire is an export at *High* that clips where *Normal* does not, and the fix a
  linear-phase downsampler for the bounce. The filter under *High* (I5 step 6) shows the same phase turn another
  way: mixed in equal parts with its own dry input (the engine's 5 ms bypass fade, or a user's dry/wet patch) it
  notches near 10 kHz (−2.9 dB at 5 kHz, −10.8 at 8 kHz, −21.9 at 10 kHz, for a filter that is itself flat), so a
  dry/wet sound exported at *High* differs from *Normal* there. Same tripwire, plus a dry/wet patch that sounds dull
  at *High*.
- **X36 An LFO locked to the transport's position.** A synced LFO (I5 step 8) runs at cycles per beat of the tempo, but its
  phase counts from its own start (its creation, a reset, a restart by its gate), not from the song's beat: two synced
  LFOs started at different times stay apart, and one heard from the middle of a loop is not where it was the last time
  round. A lock would take the phase from the transport's beat (`rate` × beats since the song's start, plus `phase`),
  so a synced wobble lands on the same part of the bar every pass, as in other DAWs; it needs the beat position in
  `ProcessContext` (a block's start beat, as the scheduler has it) and an answer for a stopped transport and a loop
  jump. Not reached by the shipped content, whose synced LFOs are free sines. From I5 decision 22
  ([plan](archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md)), which keeps a synced rate in cycles per beat.
- **X37 A stiff string.** I5 step 9 built the comb's `dispersion` as two allpasses in its loop, which make the upper
  partials sharp as a stiff string's are, and cut it (the owner, 2026-12-09): an allpass in that loop lets a moving pitch,
  damping or dispersion grow the ring without bound (15 to 17 of 150 random pitch modulations at feedback ±0.995, where the
  plain comb grows in none of 600), and the one stable form found failed the click check and dips the level on every
  downward pitch move ([the analysis](archive/engine-pi/REPORT-i5-comb-dispersion.md)). Stiffness belongs in the modal or string node
  (the flagship report's N10 and N11), where each mode is a decaying rotation, stable whatever moves it, whose stretch
  follows a real string's and whose strike position is exact. Tripwire and rule: that node passes the comb's random-signal
  test (`tests/quality/comb.quality.test.ts`) before anything is built on it.
- **X38 A saw or pulse started from rest.** The oscillator's first edge after a start from rest is not band-limited
  (I5 step 5): the first peak reads 1.22 where a corrected edge reads about 1.11. Left out of I5 (the orchestrator, by the
  owner's leave, 2026-12-17) because the fix moves renders after the first listen. Tripwire: a click heard at a note's
  start in a listening check, or the flagship report's next oscillator work.
- **X39 The mipmap builder, with the wavetable oscillator.** ADR-0011 rule 1 band-limits a table's waves by mipmaps (one
  level per octave, crossfaded, 2048 frames, built in `create`), and its "Tables a node owns" says where a node's tables are
  made and kept. No node has a table yet, so the builder was left out of I5's kit (I5 decision 2): it is written in
  `src/core/dsp/aa/` with the wavetable oscillator, the first node that has one (the flagship report's phases), with tests
  against an FFT.
- **X40 Small things I5 left**, none reached by shipped content or heard in the first listening check:
  * the quality setting: the in-process `PatchForm` (`engine/patch-form.ts`) and `module-latency.ts` compile at `normal`, so
    `plan-form.golden.test.ts` would diverge once a compared project stores another quality; a quality change walks every track
    on the main thread;
  * the oscillator: a signal wire dropped on it lands on `pm`; at *High* a sine with `sync` peaks at 1.16 to 1.24 (X35 has the
    saw's and the pulse's);
  * the filter: first-order ADAA takes 2 dB off at 10 kHz as soon as the drive leaves 0 (X32 would not); at `res` 0.98 to 0.99 a
    held sound swells by 2 to 4 dB for about 600 ms after a loud transient; a block under 0.95 restarts the level followers, so a
    ring a loud note held up falls to −6 dBFS;
  * the LFO: a fade set to 0 while it fades steps to the full level; a restart under *smooth* with a `phase` above 0 lands
    mid-curve; a seed set under *smooth*, then a switch to *random*, holds the old value until the wrap; a start reads `phase` and
    `fade` at the block's start. Since step 13 a restart under a fade crossfades from the value last heard; what a reused voice or
    a wake leaves it to start from is X47. The test "the first frame after a restart is the frame before it" (`toBe`) holds only
    because `sinTurnAt(0.25)²` is 1 + 6.7e-9, below float32's resolution, so a refit of the sine polynomial could break it;
    setting the kept weight to exactly 1 on the restart frame would make it hold by construction;
  * the comb: a three-octave jump up leaves −55.0 dBFS above 8 kHz and a jump from note 33 to 21 −41.8, both outside the check;
    under a buffered pitch with damping, blocks of 1 and 128 leave the read up to 1e-5 frames apart;
  * cost: the filter's key tracking under a curve reads ×2.27 of its constant row (×2.15 in step 6's last run), over the 2× at which
    I5's decision 17 asks for a trial of the coefficient every fourth frame with a line between, and no trial was made (no reason
    recorded; the cutoff under a curve reads ×1.60, under 2×; [campaign](measurements/engine-pi-i5/README.md), step 6's cost);
    a delay or a ping-pong fed silence costs 11 to 13% more than I4b's until it sleeps (0.14 to 0.27 µs); the EQ's gain rows
    under a curve 6 to 11% more; a 4× `Oversampler` holds about 12 KB; the row `node/envelope/velocity-ramp/block` times a path
    the executor never runs; since step 13 the reverb's predelay under a curve or a route costs 20.7% more
    (`modulation/reverb/predelay` 6.18 and 6.44 µs against 5.17 and 5.28, loaded; a held reverb as before), and a glide after a
    knob move about 0.7 µs a block more for about 0.3 s; the LFO 7 to 14% more in the node runner since step 13 (`node/lfo` 1.58 →
    1.69 to 1.73 µs, the crossfade's bookkeeping), unchanged in the modulation runner;
  * step 13's mute and solo fade: `engine/mix-fade.ts` copies the switch fade's curve because `src/core/instrument/index.ts` does
    not export `fadeCurve` and `fadeTurn`; export them and share one. The first mute or solo of a track that sends allocates one
    fade per return on the audio thread, about 1.1 KB, once: make it when the send is added;
  * step 13's predelay glide runs the reverb's dearer loop for about 0.3 s, though the read is within 0.01 frame of its target
    after 0.2 s;
  * step 13's four spare voices: the build figures of the 128-copy cap in [limits](reference/limits.md) (7.1 to 7.2 ms at 32 × 4,
    6.5 at 16 × 8) were measured with two spares. Four cost every shape more (interleaved, loaded): 16 × 8 +9 to 18% (160 copies of
    the voice stage, not 144; heap +11%), 32 × 4 +6 to 12%, 8 × 1 +6 to 17% (heap +16%); an edit's blocks after the install 39 → 42
    for the flagship at 32 × 4 ([baselines](reference/baselines.md#engine-pi-i5)). Retake them on a quiet machine;
  * `describeNode` (`patch/node-shape.ts`) never returns on a module that contains a use of itself. The editor refuses such a
    module and a file's is dropped on load, so nothing reaches it; a depth limit as `flatten.ts` has would close it.
- **X41 What the ADRs could say after I5's step 13** (the owner's call, as every ADR change is):
  * ADR-0012 rule 1 says per-note randomness is never seeded by the slot, but a source set to differ per voice is (rule 5's voice
    salt, `voiceSeed`), so a change of allocation moves its render. Rule 1 should say so;
  * a free-running oscillator (`retrigger` *free*) starts a note at whatever phase its slot's copy has, so a change of allocation
    moves such renders too: four spare voices moved the Factory's *organ stab*, whose stealing notes now start in other slots
    ([step 13's moved renders](measurements/engine-pi-i5/step-13-moved-renders.md)). ADR-0007 or ADR-0012 could say so;
  * ADR-0008 rule 4 could name mute, solo and the send gates as users of the switch fade, and ADR-0014's `reverb` row the
    predelay's glide (99% in 0.1 s).
- **X42 A chord of five or more notes on a full pool still cuts.** Four spare voices (I5 step 13) fade up to four steals in one
  chord; the fifth and later are cut at full level, with four spares as with two: chords of five and six notes on a full pool of 8
  read −0.8 and +3.2 dBFS in the largest second difference (two spares +3.7 and +7.1; step 13's review). More spares cost every
  shape memory and build time. A fix that costs no memory: hold the fifth and later stealers back by the fade's 3 ms, until a spare
  is free.
- **X43 The steal's fade is a straight line.** A stolen voice fades out over 3 ms on a straight line, and its corners are what hold
  a four-note chord on a full pool at −36.9 dBFS in the largest second difference: four fades start and end on the same frames
  (the same chords on 16 voices, where nothing steals, read −45.4). A raised cosine, as the switch fade has (decision 330), would
  round them. ADR-0007 rule 4 and decision 256 give the 3 ms, not the shape, so no rule changes; it moves the 16 reference renders
  that steal, so it goes with a retake.
- **X44 The reverb's predelay on a jump.** Since I5 step 13 a predelay that jumps (a preset change, a stepped curve) glides there
  in 0.1 s, so the reverb swoops in pitch for about 0.3 s where it ticked. Only jumps of 40 ms or less never move the read
  backwards: 0 → 100 ms reads the line backwards for 44 ms, and 100 → 0 ms runs the read at up to 3.28 times speed, where the
  four-point read has no band limit, so the highs fold back (a 15 kHz sine: −22 dBFS on average below 13 kHz, −11 in the loudest
  window, −130 before). The review's option: crossfade two taps on a jump of more than a few ms, and glide only small or slow
  moves. Tripwire: the owner's answer to [listening row 51](measurements/engine-pi-i5/listening-2.md) (the tick or the swoop).
- **X45 An exposed sub-bass still thumps softly at a mute.** The 5 ms fade of a mute or a solo (I5 step 13) leaves a soft thump on
  a low tone: a 40 Hz sine at 0.8 muted at its peak reads above 200 Hz −16.7 dBFS with no fade, −35.2 with 5 ms, −50.4 with 10
  ms, −64.9 with 20 ms. Tripwire: a thump heard when a bass is muted or soloed out.
- **X46 A sample played above its pitch aliases.** The sampler reads between two frames with a straight line and has no band
  limit, so a bright sample played higher folds its highs back: a bright 220 Hz saw as a sample puts energy off its harmonics at
  −31 dB at +7 semitones, −23.5 at +12 and −18 at +24 ([the review before the landing](active/REPORT-pi-review-2026-12.md#five-faults),
  fault 3). The owner left it for after the merge. A fix needs mipmapped samples (a half-rate copy per octave, made when the sample
  loads, which costs memory) and a four-point read, with a test against an FFT; an audio clip's re-pitch reads the same way and
  should be looked at with it.
- **X47 An LFO under a fade on a reused voice starts from the last note.** Since I5 step 13 `restartStage` calls `silenced()`
  where a voice starts from silence, and the LFO then leaves from nothing for 5 ms of time: a gate that rises within them is
  covered. One that rises later (an envelope's output as the gate, a delayed or derived gate) finds the previous note's cycle
  playing at its old level until the rise, then drops to 0. The tremolo probe gated by `env.out` (a 1 ms attack) peaks at 0.294
  in the first 5 ms on a reused voice against 0.008 on a fresh one, the same before step 13, so it is no regression. Proposal, not
  built: `silenced()` also sets the fade's level to 0 when `fade` is above 0, as `start()` does, so a reused voice's LFO is silent
  until its first restart as a new one is, and the 5 ms window can go. Its cost: a reused voice's first frames under a fade change
  (a free LFO with a fade fades in again on a reused voice), so the golden set and the reference set need a recheck. With it, a
  second proposal: call `silenced()` also when an LFO wakes (its own switch, a module use, backward dormancy; `resumeSwitch` in
  `switch.ts` does not today), so a restart on a wake's first frame cannot leave from a value last heard long ago, which today only
  the wake's own 5 ms fade covers. A third, from step 13's performance review (at `91a9bfb`): build a list per stage of the runs
  that have `silenced`, when the stage is made, and call down it, not over every run. At 16 voices × 8 lanes that is 16 calls a
  note instead of a check on each of 96 runs. The loop is about 96% of a start from silence today (1265 to 1278 of 1287 to 1332 ns
  a note), about 13 ns a run, because the one call site sees every node type and so cannot be specialised by the JIT (the
  just-in-time compiler). The whole start is about 1% of a 16 × 8 voice's block, so this is a small gain
  ([baselines](reference/baselines.md#engine-pi-i5)).

## Effects and audio editing

- **E1 Waveshaper and Crusher**: part 3 of [SPEC-effects-round-2](active/SPEC-effects-round-2.md), ready to build.
- **E2 Granular sampler (G6-lite)**: position, density, grain size, pitch spread and spray over a loaded buffer, edited
  from the wave editor. Nodes already read whole sample buffers.
- **E3 Gate, true brickwall limiter, chorus, flanger, phaser.** A chorus or flanger can't be built from the Delay
  (corrected 2026-11-06, [SPEC-effects-round-2](active/SPEC-effects-round-2.md)); they are the flagship's N7 and N12.
- **E4 Mixer meters**: peak hold and numeric readouts; a dB fader law.
- **E6 Audio clips and regions**: loop points inside a region, loop crossfades, time-stretch, recording.
- **E7 Bounce**: stems and batch export.
- **E8 Wave editor**: slicing a selection to pads (the spectrum view is U9).

## Library and reusable sounds

- **L1 Snapshot XY corners**: four-corner blending needs its own design and acceptance criteria.
- **L2 Module-only library items.**
- **L3 Update or replace a module definition from a file.** Inserted sounds are independent copies; linked updates
  need a scope decision (D3).
- **L4 Module usage in the module list** (the module editor already lists uses).
- **L5 More example modules (idea E8), saving a personal module example, and the drum-machine example (idea E5)** with
  independent sampler pads.
- **L6 Sample choices beside the sampler's own sample picker.** Sounds lists a graph's per-use sample choices under
  *Sample choices*; they belong in the Instrument view's property editor, where the shared default is picked (library
  phase 4 left them in Sounds, collapsed).
- **L7 Factory presets.** The Factory's sounds have no presets yet (library phase 6, signed off): a content pass would
  add a few per sound, as rows of `FACTORY_CONTENT` with their states, recallable from Sounds through the link.
- **L8 Sidechain-ready Factory sounds.** Low Light's Bass, Stab, Arp, Drone and Echo duck under the Kick through *Track
  audio*, which the library can't hold, so the Factory has them without the duck (and Low Light's Echo not at all). A
  duck that takes its key from a send or a sidechain input chosen on insert would let them come whole.
- **L11 A set-aside catalog's samples are not kept.** A catalog below version 3 is moved to `catalog/pre-v3` (and a v1
  catalog's upgrade left `catalog/pre-signature-v2`), but sample cleanup takes its catalog from `libraryStorage.read()`
  (`app/services.ts`), the current one, so a file an edit wrote that only a set-aside catalog names is deleted at the first
  start after it is a day old; imported files are never deleted. The set-aside catalog is a record, not a way back
  ([persistence](architecture/persistence.md)). If it should be one: cleanup also reads the set-aside keys' samples, or the
  set-aside keys are dropped once nothing reads them. Either is the owner's call.
- **L12 Five Factory sounds peak above 0.97 on the reference phrase.** The preset gate (I6 step 5) records each item's
  peak on the phrase and bounds it nowhere: ADR-0015 keeps today's bound, 0.97 on `factory.test.ts`'s held note. Above it on
  the phrase, mostly in its chord: *heart* 0.9967, *organ stab* 0.9758, *basic synth* 0.9794, and the two *Hall* returns,
  0.9942 (Low Light) and 0.9898 (Glass Rain); the reference manifest records the same peaks. Both Hall rows carry the
  Starters' sine, which alone peaks at 0.9625. To be looked at in the content rebuild (I6 steps 7 to 10); whether a rebuilt
  item gets headroom is the owner's call (I6 decision 7).
- **L13 The preset gate cannot tell an effect that does nothing.** An audio effect is audible through the Starters' sine
  under it, so one that passes the sine on untouched passes (*Widener* and *Haze and hush* read the bare sine's 0.9625
  exactly). ADR-0015's scope asks the PI for finite and audible only. For the flagship library's full gate (L7): a check
  that each effect changes its input by a spectral or level distance, as rule 6 asks of macros.

## Controls and panels

- **C1 Per-parameter Randomize locks** (locks apply to a whole node today).
- **C2 A combined instrument and effects panel; free control positioning; controls from deeper nested modules** on the
  outer panel.
- **C3 Common control widgets in the mixer; pan, mute and solo in session track headers.**
- **C4 Live indicator values while editing a module definition; scopes and meters on panels; a session-header panel.**
- **C5 Named-value enum controls** created from enum parameters.
- **C6 MIDI note names on suitable controls; right-click to create an XY control paired with another parameter.**
- **C7 Animated node pictures and audio-rate parameter sockets** (telemetry needed).
- **C8 Open a pinned panel in Panel mode**: the mode lives in `ui`'s `localStorage`, so *Open* can't choose it yet.
- **C9 Control groups on a panel**: a frame with a label, direction and items per line (user testing 6,
  [review](active/REVIEW-user-testing-2026-11.md)).
- **C10 Pin parts of a panel**: single controls, groups, module uses and controls inside modules, shown under their
  instrument (user testing 7; groups need C9).
- **C11 Control ports on module uses**: a wire into a module's control replaces it and hides it on panels (user
  testing 8).

## Graph and note workflow

- **G1 Move several selected patch nodes together.** Delete, duplicate, copy and paste of a selection exist.
- **G2 Note effects**: humanize, note length, random pitch, strum; arpeggiator latch; bypass-all.
- **G3 Audition piano-roll notes through the note chain; preview notes from other tracks; a multi-track graph view.**
- **G4 An explicit send-notes-only control.**
- **G5 Feedback cycles in graph routing** behind an explicit delay boundary (cycles are refused today).
- **G6 Launch quantisation other than one bar; triplet grids in the piano roll.**
- **G7 Time signatures** (3/4, 6/8 and others), after the engine PI and with round 13b: a project `timeSignature`
  (numerator and denominator, absent means 4/4) read by the timeline, piano roll, rulers, the transport's bar.beat
  readout, the metronome's accents and grouping, launches, count-in and the bounce. Tempo stays in quarter notes.
  The engine's bar length lives in one place after the PI's I1 (`Transport.beatsPerBar`, default `DEFAULT_BEATS_PER_BAR`
  in `core/shared`, set by `Engine.setBeatsPerBar`; the launches, count-in, metronome and bounce read it), and G7 gives
  it a command. Four beats to a bar is still hard-coded in the UI (`BEATS_PER_BAR` in the timeline, the piano roll's
  ruler and the position readout), in `state/touch-store.ts` (two `Math.ceil(beat / 4) * 4`) and in the preview of
  `heard-notes.ts`. A synced rate or division is a note value, not a bar (I5 decision 22,
  [engine gaps](active/REPORT-engine-gaps.md#iterations)): 1/1 is four beats whatever the signature, so the delay's and
  the ping-pong's longest divisions read `1/1`, `2/1` and `4/1`, and an LFO's synced rate stays cycles per beat. G7
  leaves synced rates alone; a division that follows the project's bar would be a new option. No format bump is needed.
- **V15 MIDI expression checks left at unit level** (pitch bend, aftertouch and CC, part 3): that a recorded bend plays
  back at the beat it was played, within a render quantum, in the real worklet (the audio test reads levels from the
  tap's peaks; it needs a sample capture like `midi-recording.audio.spec.ts`'s); an overdub pass replacing only its
  expression span, and an Arrangement take's lanes across the loop brace, in the browser (both are unit tests); the
  cost of a long take's per-bar lane writes and of live input's per-frame overrides with a real controller sending
  hundreds of messages a second.

- **V16 Hand pass for the themes and icons** (round 13a), in Chrome, and Firefox and Safari once V3 is done: every
  view in Dark, Light and High contrast for anything unreadable or a colour that didn't follow; *View ▸ Theme* and a
  reload (no flash of Dark); keyboard focus through the transport, the activity bar, the session grid, the arrangement,
  the graph editor and the panel, the ring visible on each; icons crisp at 1× and 2×; a screen reader on the slots
  ("Play Root") and the icon-only buttons.
## MIDI

- **M3 A track's MIDI input on its header or mixer strip**: it is set in MIDI settings only, and the header shows a tag.

## Documentation

- **W1 Remove history from `architecture/`.** The split kept the old text word for word. About 40 places still say
  "slice 2a", "round 8", a date or a review finding (most in control-and-automation, midi, library-and-presets and
  samples-and-wave-editor). Rewrite them in the present tense, and move any reasons to [decisions](decisions/README.md).
- **W2 Move the raw measurement logs out of git.** `docs/measurements/` holds about 150 MB in 403 files. Keep the
  READMEs and move the logs, traces and JSON to Git LFS, a release asset or an orphan `evidence` branch. The
  `scripts/review-benchmark/` scripts write there, so update their paths too.

## Decisions needed

Not work yet: each needs a scope decision first.

- **D1 External MIDI clock and output.**
- **D2 MPE**, including polyphonic pressure recorded per note: until then it is folded into channel pressure
  ([pitch bend, aftertouch and CC spec](archive/midi-expression/SPEC-midi-expression.md), decision 3).
- **D3 Linked library updates** (a project copy that follows its library item).
