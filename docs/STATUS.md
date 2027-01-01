# Status

Where the project stands, in one page. Updated 2027-01-01. Update it whenever a round or a piece of work lands
(see [dev/doc-workflow.md](dev/doc-workflow.md)).

## Branches and releases

* **`main`** holds the performance-and-library work, the compressor, the workbench redesign, the
  library UX round (`397460c`, PR #8), MIDI recording, and pitch bend, aftertouch and CC (`84a25b3`, PR #9), rounds
  12d and 13a (`feat/ui-themes-1`, `534bcfa`, PR #10), and the engine-improvements PI up to I6's part A
  (`feat/engine-pi`, PR #11). `main` writes project format **v16** and library catalog and bundle **v3**.
* **`main` no longer deploys on every push.** A pull request and a push to `main` run the tests only; GitHub Pages
  deploys on a tag `v*` or a run started by hand. No release is tagged (no demo release either, and its listening pass
  is dropped, by the owner's word on 2026-12-20), so the published site still serves the old build, at format v15,
  until I6's release tag. The new build refuses a project the old site saved (below v16) with a message and keeps it
  under `sfxlab:corrupt`, sets a library catalog below version 3 aside, and refuses a bundle below version 3.
* **`feat/engine-pi`** started from `feat/ui-themes-1` and held the engine-improvements PI (BACKLOG X1) from the ADR
  reviews through I5 and I6's part A. It merged to `main` once, with format **v16**; I6's part B is built on `main`,
  a short branch a step.

Current file and storage versions are in [reference/formats-and-versions.md](reference/formats-and-versions.md).

## What exists

| Area | State | Described in |
|---|---|---|
| Session view, clip launcher, scenes | Shipped | [clips-and-arrangement](architecture/clips-and-arrangement.md) |
| Instrument, effects and note graphs; modules; the DSP nodes (compressor, EQ and filter modes among them) | Shipped | [graphs-and-nodes](architecture/graphs-and-nodes.md) |
| The DSP kit (band-limited edges, ADAA, the halfband oversampler), the project's sound quality, and the band-limited oscillator, the state-variable filter with drive and self-oscillation, the curved DAHDSR envelope, the LFO's phase, fade, smooth shape and modes, the comb in tune with a pick position and a glide | Shipped (nothing in the shipped content uses a new parameter yet) | [graphs-and-nodes](architecture/graphs-and-nodes.md#anti-aliasing-and-the-sound-quality) |
| Control nodes, front panels, pinned panels | Shipped | [control-nodes-and-panels](architecture/control-nodes-and-panels.md) |
| Channels and layouts (mono and stereo), sends and returns, master bus, mixer, Track audio | Shipped | [mixing-and-routing](architecture/mixing-and-routing.md) |
| Voice settings (poly, mono and legato, glide, unison, up to 32 voices, stealing with a fade), pitch as a note number, project and track tuning (12-TET at a reference pitch, Scala files) | Shipped | [graphs-and-nodes](architecture/graphs-and-nodes.md#voices-the-pool-the-modes-glide-and-unison) |
| Structural edits while it plays: plans from the command builder, builds in slices of counted work, installs by node identity under a 5 ms duck with input fades, voices built in the background, the voice count and lanes changed by identity; whole blocks with note events at their frames, as rows with numeric identities | Shipped | [graphs-and-nodes](architecture/graphs-and-nodes.md#building-and-installing-a-graph) |
| Switching parts off: a power switch on every sound node, modulator, note effect and module use (fades of 5 ms, bypass where a part has a pair), parts nothing listens to not run, effects that sleep after their tail and wake on the next sound, the *Audio selector*, *Audio router*, *Crossfader* and *Audio switch*, the power control in a card's header | Shipped (nothing in the shipped content is switched) | [graphs-and-nodes](architecture/graphs-and-nodes.md#switching-parts-off) |
| Track groups, group buses, Tracks tree | Shipped (redesign rounds 7–8) | [tracks-and-groups](architecture/tracks-and-groups.md) |
| Automation (clip, return and master, and on the arrangement's timeline for every owner, group buses included), touch recording into clips, slots and the timeline | Shipped (the timeline lanes in round 12c, touch into them in 12d) | [control-and-automation](architecture/control-and-automation.md) |
| Browser MIDI input and learn; recording into Session slots and the Arrangement, overdub, count-in, the metronome; pitch bend, pressure and unmapped CCs played live, drawn as lanes and recorded with the notes | Shipped ([spec](archive/midi-expression/SPEC-midi-expression.md)); physical hardware not verified | [midi](architecture/midi.md) |
| Arrangement timeline: headers, zoom, snap, a position, follow, keys, markers, the loop brace and the transport looping it, rows for returns and the master, automation lanes, a region's own lanes playing, touch recording into the lanes | Shipped (round 12, 12a to 12d) | [clips-and-arrangement](architecture/clips-and-arrangement.md#the-arrangement-clips-on-a-timeline) |
| Samples, audio clips, wave editor (stereo, in-place edits, processes, crossfades, grouped toolbar, right-click menu, keys, mouse, markers, regions, the sampler's loop, snap, *Revert to original*, a second pane, a spectrogram, band selection and spectral edits) | Shipped (round 11 done) | [samples-and-wave-editor](architecture/samples-and-wave-editor.md) |
| Snapshots, presets, personal library, `.sfxlib` bundles | Shipped | [library-and-presets](architecture/library-and-presets.md) |
| Workbench: docking shell, views, layouts, actions, drag and drop, command palette, keys | Shipped (redesign rounds 1–6, 9–10) | [workbench](architecture/workbench.md) |
| Offline WAV export | Shipped | [audio-export](architecture/audio-export.md) |
| Example projects (Low Light, Glass Rain, Starter) | Shipped | [guide/examples](guide/examples.md) |

## Now and next

Round 12, the arrangement editor, is done (2026-11-06), the last part being 12d: while the arrangement plays and
● *Touch* is armed, moving a control records it into its owner's timeline lane (groups with a bus included), over loop
passes, a take an undo step; armed recall records there too ([plan](archive/ui-redesign/PLAN-round-12d-touch-arrangement.md)).
Its parts: 12a (headers and the timeline frame), 12b (markers and the loop, v13), 12c (automation on the timeline,
v14) and 12d, from one [spec](archive/ui-redesign/SPEC-round-12-arrangement-editor.md)
([archive/ui-redesign](archive/ui-redesign/README.md)). Its hand pass is BACKLOG V11.

**Round 13a, the UI foundations, is done** (2026-11-07, on `feat/ui-themes-1`, merged in PR #10;
[plan](archive/ui-redesign/PLAN-round-13a-ui-foundations.md)): every colour is a token by role in `src/ui/theme/`,
checked by architecture tests; *View ▸ Theme* switches between Dark (unchanged), Light and High contrast, kept per
browser; one icon set replaces the text glyphs, with words as the buttons' names; controls share their states' looks,
and `data-power` is ready for the PI's switched-off parts; `?gallery` shows it all. Its hand pass is BACKLOG V16.

**I0, the safety net, is done** (2026-11-07, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i0-safety-net.md)): a CPU harness for every node type, preset and scene and an
allocation probe (`npm run measure`), a worklet trace, and a golden-render harness with 61 reference renders of the
examples, the demo project, the Starters and the Factory (`npm run golden`). Today's cost and garbage are the numbers
every later iteration is judged by, in [baselines](reference/baselines.md#engine-pi-i0) and the
[campaign](measurements/engine-pi-i0/README.md) ([all campaigns](measurements/INDEX.md)). No app or engine change.
Not verified: the worklet on another machine, and the listening pass over the reference renders (I6's).

**I1, the node contract and the plan executor, is done** (2026-11-08, landed 2026-11-13, on `feat/engine-pi`, merged
in PR #11; [plan](archive/engine-pi/PLAN-engine-pi-i1-node-contract.md)): all 71 node types implement Node API v2
(ADR-0005: parameters by index as values or buffers, planar channels, `reset`, declared tails and gaps), and a
compiled plan runs them in a flat executor over one buffer pool per graph, with automation written into parameter
buffers. The sound is unchanged (the hashes and the 61 references, bit for bit). Scenes cost 0.58 to 0.85 of I0, the
flagship reference voice 13.9 µs against 27.2, and a block allocates nothing but its note events
([baselines](reference/baselines.md#engine-pi-i1), [campaign](measurements/engine-pi-i1/README.md)). Stage boundaries
zero non-finite samples and count them in the status; the bar length lives in one place. Not done: the note events'
own garbage (I4a, done), the Note node's 32 bytes per held voice under a bent wheel (I3b), an automated parameter at 1.2× an
unautomated one (I2 and I5; today 1.2 to 4.1×).

**I2, the modulation model's engine half, is done** (2026-11-15, landed the same day, on `feat/engine-pi`, merged
in PR #11; [plan](archive/engine-pi/PLAN-engine-pi-i2-modulation.md)): a wire into a parameter's socket is a binding or a
route (depth, polarity), saved in format v16, and files below 16 are refused. A parameter is worked out once per block
from its sources' last frame and ramps across the block; the oscillator's pitch and detune, the filter's cutoff and
the gain follow their sources frame by frame. Values set from outside (knobs, presets, morphs, MIDI, faders, a route's
depth) ramp over 10 ms on the knob's scale. Modulators, controls and pure math render one frame a block where only
block-rate readers take them, with the same sound. A voice signal into a shared node reads the newest voice. The graph
editor shows the engine's modulated value of the owner it watches, and the patcher draws a route from anything but a
control. 12 renders changed (Perlin-fed pans, random-fed cutoffs): the three audible ones passed a listening check, the other nine
are under −94 dBFS, and the references were retaken. Scenes cost 1.02 of I1; presets 1.04 (19 of 309 rows more than 10% slower, accepted); the flagship voice,
now with routes, 13.1 µs against the 40 µs budget; the allocation probe as I1 left it
([baselines](reference/baselines.md#engine-pi-i2), [campaign](measurements/engine-pi-i2/final/README.md)). Not done:
the route list (I6) and routes in the content beyond the pitch and cutoff CVs I3b put on them; a held source's change on an
audio-rate parameter still steps unless it comes from the Note node, whose pitch, pressure, bend and slide ramp since I3b
(BACKLOG X14); the golden check in CI (done in I6); 117 of 164 modulated-parameter rows still above 1.2× (I5).

**I3a, channels and layouts, is done** (2026-11-16, landed the same day, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i3a-channels.md)): a signal has 1 to 16 channels and a layout, counted per wire
when a graph is compiled, so a mono chain stays mono and a lifted node runs once per channel. A node's Stereo switch is
a Channels choice, widths always connect, and a wider signal into a narrower input, socket or end is downmixed by one
documented table and marked in the patcher. Instruments output what their patch makes, so a voice can pan itself;
tracks, returns and group buses have a layout (mono or stereo), and the strip converts between them. *Reverb* and the
delay have `spread`, *Downmix* replaces *Mono sum*, *Stereo reverb* is gone, *Pan* balances a stereo input, the
compressor's detector is linked, and the sampler plays a stereo sample in stereo. Ten renders changed (the Hall
returns, now *Reverb* at spread 1), passed a listening check, and the references were retaken; every other render is
bit for bit as at I2. Scenes cost 1.006 of I2 and presets 1.007; the allocation probe is as I2 left it but for the
*arp* scene ([baselines](reference/baselines.md#engine-pi-i3a),
[campaign](measurements/engine-pi-i3a/final/README.md)). Not done: layouts beyond stereo in the pickers, and the device
request on a real multichannel interface (V17); a file of more than two channels plays mono (X17); a structural edit
still cut the graph's tails (done in I4a).

**I3b, voices, pitch and tuning, is done** (2026-11-17, landed the same day, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md)): an instrument has voice settings (up to 32 voices;
poly, mono and legato with a note priority; glide by time or per octave; unison of 1 to 8 lanes with detune, spread and
blend, 128 copies of a voice at most) that a preset recall leaves alone and a library insert brings. A stolen voice
fades over 3 ms in a spare while the note starts clean, where it was cut and carried its state on. A voice's facts (key,
pitch, slide, a random value of the note's own, lane, age) are one typed array the Note node outputs, with the pitch,
wheel, pressure and slide ramping over a block. Pitch is a note number: the oscillator, the sampler and the comb have a
`pitch` parameter bound to the Note node, linear FM goes into `fm`, pitch and cutoff modulation are routes, and the
shipped content is rewired. The project and each track have a tuning, 12-TET at a reference pitch or a Scala file, and
the *Tuning* node snaps or looks up a pitch in a patch. The golden renders were retaken at step 5: 60 of 61 changed (26
steals that now fade, the kicks and *Heart* at +0.6 dB, the Factory's voice settings, the pitch in the last bits) and
passed the listening check. Scenes cost 1.033 of I3a, none more than 10% slower; presets 1.066, 93 of 309 rows more
than 10% slower, sorted in the baselines (8 the 16-voice stabs, 42 with a recorded cause, 43 a sum of small
steps the owner accepted, BACKLOG X23); the allocation probe is at I3a's figures or below, *arrangement* 96 to 1.4 and
*session-audio* 32 to 0. The flagship voice costs 11.6, 45.5 and 90.1 µs at 1, 4 and 8 lanes; a build at the cap takes
6.6 ms and 12.1 MB ([baselines](reference/baselines.md#engine-pi-i3b),
[campaign](measurements/engine-pi-i3b/README.md)). Not done: MPE (D2) and release velocity; Scala files beyond the
parser's examples, a real keyboard and Firefox and Safari (V18); the lanes' small things (X22); the 43 preset rows (X23:
profiled in I4b, the Note node is a part of 41 of them, the rest has no cause found); the UI is the plan's coarse proposal, left to the UI review (*Project tuning…* sits under File). The build at the cap on the
audio thread, a structural edit that cuts the tails and a glide's shape under split renders were left to I4 and are done in I4a.

**I4a, the graph's life cycle, is done** (2026-11-22, landed the same day, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md)): a structural command carries the plan the command builder
compiled, so the worklet never compiles or sorts a node graph (note graphs and their control helpers apart, decision 291). A build is placed in slices of counted work (48 units a
block, a typical slice about 0.1 ms, calibrated to a p99 of 0.3 ms) beside the running graph and installed by node identity: a node whose type, stage and setups
are the same keeps its instances, state, values and ramps, and the notes and tails of what the edit did not change go on,
under a dip of 5 ms down and 5 ms up on the output of the graph that swaps, with the inputs of kept delays and reverbs
fading so that no step enters a state. An instrument installs once the voices that sound, a free voice and a spare are
built, the rest after; a change of the voice count, the lanes or the spread keeps the notes that sound. Every track renders
a block once: an instrument splits only its global and voice stages at its own note events, and a glide's pitch follows its
line. Note events are rows of reused lists with numeric identities (a source per track, a 64-bit path for a note effect's
children), so note events allocate nothing (the bytes the probe still reads come from code that runs once a note, BACKLOG X24). 15 of the 61 reference renders changed (a released voice is
freed at another render's end, block-rate ramps in whole blocks), passed the listening check and were retaken. Scenes cost
0.941 of I3b and presets 0.950, none more than 10% slower; a build at the cap takes 5.26 ms and 11.5 MB; the allocation
probe reads under 2 bytes a block in the note scenes, *unison-sets* 7.0 from its command (BACKLOG X24); no worklet run underran (31 of step 4, ten more on the final
code and fifteen `steady`), and the first callback is limited at 2.127 ms ([baselines](reference/baselines.md#engine-pi-i4a),
[campaign](measurements/engine-pi-i4a/README.md)). What an edit while it plays leaves out is in
[limits](reference/limits.md) ("Editing while it plays"). Not done: the trace's check does not read the first callback's
limit (P7); a comb's period jump at a pitch change (done in I5); an audio track's clip automation dropped at a quantized launch
in a frame's second half (X25); the small things in X27; the allocation residues (X24).

**I4b, switching parts off, is done** (2026-12-04, landed the same day, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i4b-switching-off.md)): every sound node, modulator, note effect and module use
has a power switch, and bypass where it has a pair (eleven sound definitions and the note effects with one input and one
output), set by hand, a preset, a snapshot, automation, MIDI or a wire. Switching fades over 5 ms on a raised cosine, from the next
block's start, and a part switched off when a note starts is silent from its first frame. A module use is a scope: its
boundary outputs fade, pass or clear in place, and what is inside an off use is off. A part that is off, that nothing listens
to, or whose input is silent past its tail (down to −80 dBFS) is not run and wakes empty, so an unwired oscillator costs
nothing and an idle reverb return sleeps and wakes on the next sound. A note effect's switch releases what it made and
restarts nothing. The four routing nodes (*Audio selector*, *Audio router*, *Crossfader*, *Audio switch*) are built, and a
node can skip an output nothing reads (the Note node does). The patcher's header has the power control and shows each
part's state (running, off, bypass, unheard, unread, unfed, sleeping, idle) for the owner whose graph is open. Nothing in the
shipped content is switched; I6's rebuild is where the content starts to use switches and routing nodes. 6 of the 61
reference renders changed (each under −104 dBFS, what sleep cuts of a tail) and the references were retaken. Both codes were
run in one session: scenes cost 0.975 of I4a's and presets 1.005, none of the scenes and 318 of 319 presets more than 10%
slower (`low-light/drone/idle` 1.118, no cause found); the 43 rows of X23 read 0.997. The allocation probe now runs the
startup code first, as the app does: *arrangement* reads 2.29 B a block, *Drop* 5.14 (0.57 at I4a, falling as the code warms),
and the new scenes *switch*, *switch-use*, *sleep* and *routing* read 0 (*switch-bypass* 0.87, *dormancy* 2.90, *sleep-knob*
7.95, *power* 1.64). A build of the flagship at 16 voices of 8 lanes takes 6.5 ms (I4a 5.6) and the shipped content's slices read
a p99 of about 0.6 ms, accepted for now (BACKLOG X31). No worklet run underran, and the first callback reads 1.204 to 1.259 ms
over five `steady` runs, under the 2.127 ms limit ([baselines](reference/baselines.md#engine-pi-i4b),
[campaign](measurements/engine-pi-i4b/README.md)). What a switched part gives up is in [limits](reference/limits.md)
("Switching parts off"). Not done: the routed cutoff's 128-frame table (done in I5); the presets' rows of X23 that have no cause
found; the allocation residues (X24); a tick
behind a free-running oscillator at a voice's start (X29); the small things in X30; the build's memory and the note-on
cost of parts that are off (X31); the hand and device checks in V19.

**I5, the DSP kit and the core upgrades, is done** (2026-12-18, landed 2026-12-20, on `feat/engine-pi`, merged in PR #11;
[plan](archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md)): a kit in `src/core/dsp/aa/` (band-limited steps and corners,
first-order ADAA, a polyphase halfband for 2× and 4×) and a project sound quality (*File → Sound quality…*: *Normal* or *High*,
which runs the oscillator and the filter at 2×; *Export at high quality* in the export dialog). The oscillator is band-limited (a
pulse with a width, hard sync, `pm`, `fm` as a share of the frequency, a start phase, a retrigger, *Lo-fi*); the filter is one
state-variable filter for all eight modes, read per frame, with a drive and a `res` from 0 to 1 that self-oscillates in tune; the
envelope has a delay, a hold, a curve per segment, a loop and a velocity amount; the LFO a phase, a fade, a smooth random shape,
one-shot and a seed; the comb is in tune, has a pick position and glides to a new pitch (its `dispersion` was built and cut by the
owner, X37). Feedback state that decays is flushed before it reaches denormals (under 1e-20 in most nodes). A synced *1 bar* is a
note value, `1/1`. Step 13 fixed four of the five faults [the review before the landing](active/REPORT-pi-review-2026-12.md)
found: a chord of up to four notes on a full pool fades every voice it steals (four spare voices, it was two); a mute or a solo
fades over 5 ms; the reverb's predelay glides; a preset saved in a project keeps its own voice settings (the library's two other
saves do too since I6's bump); an LFO with a fade no longer clicks when a note restarts it. The fifth, a sample played above its pitch
aliasing, is not in I5 (BACKLOG X46). At *Normal* a saw at C7 reads −54.6 dB of aliasing in the band (−24.1 naive), the filter's
self-oscillation within 0.0001 cent from 100 Hz to 8 kHz, and its cutoff lines at the multiples of 3000 Hz −194 dBFS (−78 before).
The flagship voice costs 16.0 µs at one lane (I4b 11.8; the oscillator's edges) and 24.4 to 25.0 at *High*, under the 40 µs
budget; fifteen presets rise over 10%, every one by the oscillator; no scene does ([baselines](reference/baselines.md#engine-pi-i5),
[campaign](measurements/engine-pi-i5/README.md)). The owner's first listening check (after the filter) found it all fine; the
renders the oscillator moved (51 of 61), the filter moved (50) and four spare voices moved (*organ stab*) were listed, reviewed and
retaken. The second listening check was answered by measurement, at the owner's request
([results](measurements/engine-pi-i5/listening-2-measured.md), [page](measurements/engine-pi-i5/listening-2.md)): 67 of its 97
checks as expected and 3 not (the notch at *High*, to be fixed in I6 before the release, and two takes of the same
interference), and it found a reverb just made with its predelay under a buffer bending a note's start, fixed. No worklet run underran, and the first callback reads
1.239 to 1.568 ms over five `steady` runs. Nothing in the shipped content uses a new parameter; I6's rebuild does. What the kit, the
quality and step 13 give up is in [limits](reference/limits.md). Not done: the measurement on an Intel machine (X4); thin pulses,
hard sync and the peaks at *High* recorded, not fixed (X33 to X35), *High*'s dry/wet notch among them (I6); a saw's first edge from
rest (X38); second-order ADAA (X32); the LFO locked to the transport (X36); the mipmap builder (X39); the probe's *power*, *steal*
and *Drop* above I4b's figures, no site found (X24); the small things in X40; a fifth steal in one chord, the steal's straight
fade, the predelay's jump, a sub-bass thump at a mute and an LFO on a reused voice (X42 to X45, X47); the library's two saves
(done in I6); the strip's CPU rows and the probe's assertions (T19, T20); the checks in V20.

1. **The engine-improvements PI** ([report](active/REPORT-engine-gaps.md), BACKLOG X1), on `feat/engine-pi` up to I6's
   part A and on `main` since. Its decisions are settled (2026-11-07): all fifteen [ADRs](decisions/adr/README.md) are
   one consistent draft set, edited in place without change logs; no compatibility during the PI (ADR-0002: files below
   v16 are refused, the content is rebuilt from code); one merge at v16; the feedback pair and muted-track suspension
   are out; the modulation UI's first slice (route list and rings) is in I6; the core node upgrades are in I5.
   **Now: I6**, hardening and release ([plan](active/PLAN-engine-pi-i6-release.md), the full plan in 17 steps, written on
   2026-12-18; of its decisions rows 1 to 8, 11 and 14 to 17 are signed off (15: no demo release is tagged; 16: a render's
   bytes gate beside its fingerprint; 17: an outside review's eight findings, six fixed before the merge and two before
   the tag), rows 9, 10, 12 and 13 open). Part A, steps 1 to 6, is done with the merge: the deploy by tag, v16
   strict, the bump (catalog and bundle 3), a visitor of the old site, the goldens in `npm test` and the preset gate
   (`npm run test:gate`), in CI too, and six of the review's findings fixed (step 5a). Part B is under way:
   steps 7 to 10, the shipped content rebuilt on routes and the new parameters, are done (26 of 61 renders moved, all the same by
   the hearing measures; nobody has listened). Steps 11 to 17 (the engine's leftovers, the measured listening pass, the showcase, the modulation UI, the docs, the owner's hand testing and the
   release) are next. The UI is left to coarse proposals in each plan
   and a review after the engine work. The PI prepares the flagship synth and its Factory library
   ([report](active/REPORT-flagship-synth.md), BACKLOG X2).
2. **Round 13b: the design pass**, after the PI
   ([roadmap](active/ui-redesign-roadmap.md#round-13b-the-design-pass-after-the-engine-pi)).

Outside the redesign, [active/SPEC-effects-round-2.md](active/SPEC-effects-round-2.md) has parts 1–2 done, and
part 3 (Waveshaper and Crusher) is ready to build; under the PI's ADRs it would gain anti-aliasing (ADR-0011). Its
chorus section was corrected on 2026-11-06: a chorus built from the Delay steps once per block.

**MIDI recording part 1 is done** (2026-11-05, [plan](archive/midi-recording/PLAN-midi-recording-1-session.md),
[spec](archive/midi-recording/SPEC-midi-recording.md)): arm instrument tracks (● on their headers, or their menu), and ● on an armed
track's empty slot records the keyboard into a new clip from the next bar; pressing it again ends the take at the next
bar and the clip loops. A fixed length, a metronome (♩, never in an export), latency compensation and a manual offset;
a take is one undo step. Not checked: a real keyboard (V5).

**MIDI recording part 2 is done** (2026-11-05;
[plan](archive/midi-recording/PLAN-midi-recording-2-overdub.md)): ● Rec (F9) overdubs what you play into the clips
playing on armed tracks, pass after pass, each overdub one undo step; a count-in of 1 or 2 bars clicks before a take
from a stopped transport; ● Rec's menu holds the fixed length, the count-in and the metronome level.

**MIDI recording part 3 is done** (2026-11-05; [plan](archive/midi-recording/PLAN-midi-recording-3-arrangement.md)): with ● Rec on, ▶ on the arrangement
records every armed track into a new region (red while it records), ● Rec punches in and out, the loop brace merges
passes into one region, takes past 64 bars go on in the next region, and a count-in works there too. Takes recording at
the same time are one undo step, in the Session too. Not checked: a real keyboard (V5).

**Pitch bend, aftertouch and CC, part 1 is done** (2026-11-06;
[plan](archive/midi-expression/PLAN-midi-expression-1-play.md),
[spec](archive/midi-expression/SPEC-midi-expression.md)): the pitch wheel bends what a keyboard plays by a per-track range (*Bend ±* in
MIDI settings, ±2 by default); pressure (polyphonic pressure folded in) and the CCs no mapping takes reach patches
through the Note node's *Pressure* and *Bend* and a new MIDI CC node; Panic, ■, a disconnect and routing put them back
at rest. Not checked: a real keyboard (V5).

**Pitch bend, aftertouch and CC, part 2 is done** (2026-11-06;
[plan](archive/midi-expression/PLAN-midi-expression-2-lanes.md)): an instrument track's clips, regions and timeline can
hold *Pitch bend*, *Pressure* and CC lanes (*+ Lane* has a **MIDI** group and *CC…* for any CC), shown in semitones and
0 to 127. They play in the Session, the Arrangement and a bounce, back to rest when they stop; moving the wheel over a
playing lane takes it over until *Read* or ■. Files save as **format v15**; library clips keep the lanes. Not checked:
a real keyboard (V5).

**Pitch bend, aftertouch and CC, part 3 is done** (2026-11-06;
[plan](archive/midi-expression/PLAN-midi-expression-3-recording.md); the spec and its three plans are archived): ●
records the pitch bend, pressure and mod wheel that reach an armed track, and the CCs ticked under *Recorded CCs* in
MIDI settings, as lanes of the slot take's clip, the overdubbed clip or the Arrangement take's regions, in the take's
one undo step. Spans are written as they end and once a bar; an overdub pass replaces only its spans; a lane past 2048
points stops with a notice while the notes go on. While a take records a control, the wheel owns it over the lane being
written. Not checked: a real keyboard (V5).

**The library UX round is done** (2026-11-05, merged in PR #8;
[spec, plans and runbook](archive/library-ux/SPEC-library-ux.md)). The Library is one tree with four roots: *This
project* (the open project's graphs, presets, clips and samples, live), *My library*, a read-only *Factory* of 49
sounds, effects and clips from the examples, loaded lazily, and *Trash*. Things get in from every menu, the transport
bar's *Library* menu and by dragging, with external routing refused and the reason shown; they drag out onto tracks,
slots and graphs, several at once inside the tree, and cut, copy and paste with ⌘X, ⌘C and ⌘V. Sounds shows the
selection's presets and snapshots, and *From the library* the presets of the library sound it came from, through a
link that survives duplicates and copies and saves new presets back. Not checked: the listening pass and the wording
review (backlog V12, V13), Firefox and Safari (V2).

## Accepted limits

These were accepted on purpose and are not bugs to rediscover. The evidence is in
[archive/2026-10-perf-library](archive/2026-10-perf-library/) and [measurements/f1-fix](measurements/f1-fix/README.md).

* **First audio callback 3.265 ms against a 2.667 ms budget** in the constant-case capacity run, accepted for the demo
  release on 2026-10-23. Since I4a the worklet's first callback is limited at **2.127 ms** (one and a half times the
  worst of fifteen steady runs, 1.418 ms; [baselines](reference/baselines.md#engine-pi-i4a)), which is read by hand
  because the trace's check does not read it (BACKLOG P7). The **+27/+30% overhead on a one-track project with no
  automation lanes** is as accepted then. The strict F1/R1 performance gate is still unmet, and the C6 measurement
  campaign was not approved.
* **Editing while it plays has limits** (a third note within about one voice's build of an install cuts, lanes added under
  a held note attack, an edit leaves garbage, an edit is heard once the voices that sound are built): accepted on
  2026-11-21 and listed in [reference/limits.md](reference/limits.md) under "Editing while it plays".
* **Switching parts off has limits** (a dormant effect wakes empty, a compressor that was dormant resumes its gain reduction
  and swells back over about 300 ms, a key held across a note effect's switch sounds again at its next press, a woken node's wired
  parameters start from their sources' frame 0, an edit of a switch is heard up to one block late): accepted as built and listed in
  [reference/limits.md](reference/limits.md) under "Switching parts off".
* **A graph build's slice may take about 0.6 ms for now** on the shipped content (p99; the budget is calibrated to 0.3 ms and
  the flagship reads 0.19), as are a build's heap above I4a's, a note-on with three of four parts off costing 0.3 to 1.0 µs
  more, a sleeping return 0.12 µs a block over an empty one, and the probe scenes *Drop*, *arp*, *dormancy*, *sleep-knob*,
  *power* and *switch-bypass* above 0 B a block: accepted on 2026-12-03 (BACKLOG X24, X31; ADR-0010 rule 2).
* **The DSP kit and the core upgrades have limits** (FM at *Normal* folds back; a pulse thinner than 0.2 or wider than 0.8 and
  hard sync alias more than the 50 dB floor, accepted by the owner on 2026-12-05 with a ratchet, BACKLOG X33, X34; the corrected
  waves peak higher at *High*, recorded by the owner the same day, X35; a filter at `res` 1 never sleeps; a change of the sound
  quality dips the sound and restarts the oscillators' and the filters' state): signed off with the plan or accepted as recorded,
  and listed in [reference/limits.md](reference/limits.md).
* **Muting a track does not suspend its DSP.** Dense projects can exceed the audio callback budget.
* The deliberate POC limits are listed in [reference/limits.md](reference/limits.md).

## Not verified

Each of these is a backlog item:

* Keyboard shortcuts pressed by hand in Chrome, Firefox and Safari (round 10). Every cell of that round's browser
  table is still "not checked".
* The wave editor's keys, middle-drag, edge drags, auto-scroll and Shift+F10 menu by hand (round 11c-1), and its
  mark drags, Alt with a drag, rename in place and folded mark lane (round 11c-2), and the spectrogram's colors, scale
  and fill-in (round 11d-1); Playwright drove them in Chromium only.
* The arrangement's headers, zoom, snap, follow and keys by hand (round 12a): sticky headers on a trackpad, pinch,
  middle-drag on a mouse, auto-scroll, the keys with the focus on the timeline, a region and a field; Playwright drove
  them in Chromium only.
* Touch into the timeline by hand (round 12d): a trackpad and a MIDI controller's knob over a loop at two tempos, a
  seek while touching, the feedback in both themes; Playwright drove it in Chromium only.
* Firefox and Safari for anything in the redesign: Safari loading float WAV, stereo MP3, Shift+F10.
* Manual listening passes for rounds 11a and 11b, and a looped sampler (11c-2). The bounce hashes and audio specs stand
  in for them.
* Physical MIDI keyboards and controllers.
* The library round's listening pass and its wording and layout review (V12, V13).
