---
status: done
date: 2026-11-17
shipped_in: architecture/graphs-and-nodes.md
note: "Done 2026-11-17 on feat/engine-pi (last commit 5a532da; landed 2026-11-17; not merged to main, which happens once at the PI's end). Iteration 3b of the engine PI (BACKLOG X1): voice settings (count to 32, poly, mono and legato, priority, glide, unison lanes, stealing with a fade), pitch as a note number on the oscillator, the sampler and the comb, the voice's facts and the Note node's outputs, the content's rewire, and project and track tuning (Scala files, the Tuning node). 60 of 61 reference renders changed, accepted by ear, and the references retaken. Numbers in reference/baselines.md and measurements/engine-pi-i3b/."
---
# Plan: engine PI, I3b, voices, pitch and tuning

Builds [ADR-0007](../../decisions/adr/0007-voice-architecture.md) (voice settings, modes, glide, unison, stealing,
per-voice facts), the pitch and tuning rules of [ADR-0003](../../decisions/adr/0003-signal-conventions.md), and the note-on
counter of [ADR-0012](../../decisions/adr/0012-determinism.md), on I2's parameter tables and I3a's channels. The second
half of the report's I3. The voice settings and tuning UI are not specified: a coarse proposal is below, refined in the
UI review.

## Goal

When I3b is done:

* `voices` is a `VoiceSettings` object (count up to 32, mode, priority, glide, unison), carried by library items, a
  preset's saved revision and *Duplicate*, sanitized, sent as `track/setVoices`. A file's or a library record's plain
  number is read as its count.
* Poly, mono and legato modes with last, low or high priority; glide in the pitch domain, by time or per octave, always
  or legato only; unison as lanes inside a voice (1 to 8, detune, spread, blend), the voice stage run once per lane;
  stealing the quietest released voice first, then the oldest held one with the lowest and the highest protected, with a
  3 ms fade while the new note starts in one of two spare voices, and `reset()` on a poly steal. Voices × lanes is
  capped (decision 6).
* A voice's facts (`note`, `pitch`, `gate`, `velocity`, `pressure`, `bend`, `slide`, `random`, `lane`, `age`, and
  `frequency`) live in one typed array per lane, written by the voice and output by the Note node. Per-note random
  values come from a note-on counter that restarts at transport start.
* Pitch is a note number. The oscillator, the sampler and the comb have a `pitch` parameter, bound to `Note.pitch`; the
  oscillator's `frequency`, `pitchAmount` and its `freq` and `pitch` inputs are gone, and so are the filter's `cutoff`
  input and `cvAmount` and the sampler's `freq` input. Pitch and cutoff modulation are routes; linear FM goes into the
  oscillator's `fm` input; key tracking reads the voice's pitch around C4.
* `Note.pitch` moves inside a block where a glide or the wheel does, so an oscillator never steps at a block's edge.
* The shipped content (both examples, the Starters, the demo project, the Factory, the default patches, the harness's
  patches) is rewired to the new ports in the DSL. The full rebuild (macros, the waveshaper) stays I6's.
* The project and each track have a tuning (12-TET at a reference pitch, or a Scala table with a keyboard mapping),
  applied at note-on; the *Tuning* node covers in-patch cases.
* Pitch rows show display units, wires are coloured by what they carry, and the instrument's toolbar has the voice
  settings.

Exit criteria (the report's I3 row, its voices half, and ADR-0007's tests): O2's measures (mono, legato and glide;
unison 1 to 8 with spread; a steal without a click above −60 dBFS; 32 voices); the same notes with 8 and with 32 voices
give identical per-note random values; a bend and a glide cross a block's edge without a step in the oscillator's phase
increment; ADR-0005 rule 7's conversion visible in the harness (the oscillator on a constant and on a moving pitch); the
flagship voice at 1, 4 and 8 lanes in the harness, and the build time and the memory of an instrument at the cap, in
`reference/baselines.md`; the allocation probe's scenes at I3a's figures or below, the held-chord-under-a-bent-wheel
remainder gone and the *arp* row baselined again (BACKLOG X18); no scene and no preset more than 10% slower than I3a's
baseline without a note.

Not I3b's work: MPE and per-note expression (BACKLOG D2; the facts are per voice and filled from the track); release
velocity; the unison fast path inside an oscillator (a hook only); voices and lanes built in background slices and a
count change that keeps the sounding voices (I4, ADR-0010); the band-limited oscillator, `pm`, sync and the
Karplus-Strong comb (I5); macros and the content's full rebuild (I6); the preset gate itself (I6; this plan settles how
its CPU line reads a voice with lanes).

## Inventory

**The voice layer** (`src/core/instrument/`). `VoicePool` (`voice-pool.ts`, 81 lines) scans its voices: a free one
first, else the oldest released, else the oldest (`allocate`); `clock` counts note-ons for good and is each voice's
`startedAt`, which also orders `newest()`; `noteOff` releases by identity, or by pitch for a caller without one; nothing
resets `clock`. `Voice` (`voice.ts`) holds a `VoiceState` object (`frequency`, `velocity`, `gate`, `trigger`,
`pressure?`, `bend?`; `dsp/types.ts` 94), fills it in `express()` at `start` and before every block from the track's
`TrackExpression` through `bentFrequencyAt` (`midi/expression.ts`: `440 · 2 ** ((pitch + bend · range − 69) / 12)`), and
decides when it is done from its sinks' peak (−80 dB for 50 ms after the release, 10 s at most). `start` calls
`restartStage` (the ramps start afresh) and never the nodes' `reset()`, so a stolen voice's envelope goes on from its
level, and a reused voice's oscillators from their phase. `Instrument` (`instrument.ts`) builds one stage per voice
(`instantiateStage(plan.voice, …, slot)`, the slot handed to the nodes as `NodeSetup.voiceSalt`), one `BufferPool`
region per voice, and adds each active voice's sinks and `sum` boundary sources channel by channel; the `newest`
boundaries copy the newest voice's buffers. The count is fixed at construction: `TrackRuntime.setVoices`
(`engine/track-runtime.ts` 268) cancels the track's notes and builds a new `Instrument` from the patch with the values
set since (`PatchSets`), dropping every voice, tail and LFO phase, as `setPatch` does. A live `track/setSample` on the
instrument's own sampler is not written into that patch (BACKLOG X19).

**`voices` as a number.** `InstrumentTrack.voices` (`project/types.ts` 102), `AssetPayload.voices` for an instrument
(`preset/types.ts` 11), `track/add` and `track/setVoices` (`engine/commands.ts` 65, 132). `MIN_VOICES` 1, `MAX_VOICES`
16, `DEFAULT_VOICES` 8 and `setTrackVoices` (`project/edit.ts`); the clamp in `sanitize-project.ts` 116 and, with the
numbers written out, in `sanitize-presets.ts` 55; `InstrumentSpec.voices` in the examples (`examples/tracks.ts`). Copied
whole by `track-duplicate.ts`, captured by `captureAsset`, set on insert by `library/assets.ts` 150; a preset recall
sets parameter values and samples and never the count (`recallPresetState`), and refuses a preset whose signature
differs. **Signed:** `assetSignature` hashes `payload.voices` as the third entry of an instrument's tuple
(`preset/assets.ts` 52), `linkShape` hashes that, and `signature-migration.ts` passes the entry through; `graphShape`
does not hold it. A bundle import and a stored catalog compare each revision with its sanitized form
(`validate-library.ts`; gotchas, "A renamed field needs a reader"). `diff-project.ts` 123 sends `track/setVoices` on a
change; the count is not in `structureOf`. The UI is one **Voices** `<select>` in `GraphEditor.tsx` (1, 2, 3, 4, 6, 8,
12, 16; Low Light's arp is saved at 5). In the content: Low Light's 13 tracks hold 2 to 8 voices, Glass Rain's 9 hold 2
to 8, the Starters and the demo 8; 15 of the 26 Factory instruments have 2 or 3, so the reference phrase's four-note
chord steals on them. No count of steals per reference render exists.

**Seeds.** A seeded source reads `voiceSalt`, the slot: `voiceSeed(seed, salt, differ)` (`dsp/random.ts`) for noise,
random, geiger and perlin, reseeded on create, `reset()` or a latched set. The LFO's *random* shape runs its own
generator from a fixed state, the same sequence in every voice, with no seed parameter and no Voices option
(`lfo.node.ts`; ADR-0012 rule 2 wants `dsp/random.ts` alone). No per-note random value exists. `voice-seed.test.ts`
holds that voices differ or agree by the node's Voices option and that the same notes render alike.

**Notes and expression.** `NoteEvent` is `noteOn`, `noteOff` or `allOff` with a beat, a pitch, a velocity and an
identity (`session/types.ts`); events are sorted by beat, then kind, stably, so note-ons on one beat keep the order of
their clip's notes, then by frame and track; nothing sorts them by pitch. Expression is per track: one `TrackExpression`
(`bend`, `bendRange`, `pressure`, `cc[120]`), read by every voice once per block (decisions 152 and 159); CC74 is one of
the CCs, and nothing is called slide. The transport's `newRun()` (`engine/engine.ts`) starts a run for `transport/play`,
`arrangement/play` and the launches; a bounce builds a new `Engine`.

**Pitch in the nodes** (`src/core/dsp/nodes/`). The oscillator: parameters `frequency` (20 to 4000 Hz, audio rate),
`detune` (±1200 ct, audio rate), `pitchAmount` (0 to 24 st); inputs `freq` (Hz, overriding `frequency`) and `pitch` (a
CV times `pitchAmount`); `f = (freq or frequency) · 2^(detune/1200) · 2^(cv · pitchAmount / 12)`; it does not read the
voice, and `reset()` puts its phase at 0. The sampler: `root` (a key), `tune` (cents), a `freq` input; speed is `freq /
rootFrequency`, the original speed with nothing wired. The comb: `follow` (note or fixed), `pitch` (an offset, ±36 st),
`frequency`; in *note* it reads `voice.frequency`. The filter: `cutoff` (audio rate), a `cutoff` input scaled by
`cvAmount` (octaves), and `keyTrack` (0 to 1), which reads `voice.frequency` around 261.6256 Hz. The Note node outputs
`frequency`, `gate`, `velocity`, `pressure`, `bend`, each a constant per block, the gate dipping one frame on a new
`trigger`. `registry.test.ts` lists `note.frequency` and `oscillator.pitch` as the two exceptions I3 resolves. The
conversions: *MIDI → Hz* and *Hz → MIDI* (each with its own Tuning (A4) parameter), *Semitones → ratio*, *Ratio →
semitones* (`math/midi.ts`, `math/conversions.ts`); `exp2` and `log2` in `dsp/fast-math.ts`; 440 written out in
`shared/math.ts`, `midi/expression.ts`, the sampler and `math/midi.ts`. No project tuning, no Scala code.

**The content's pitch and cutoff wiring** (the DSL, `examples/builder.ts`: `'a.port>b.port'`, a route as `@depth` with
`u` or `b`, a socket as `node.param:<id>`, every wire checked by `canConnect`). Into an oscillator's `freq`: 26 wire
strings, 46 oscillators once the templates expand: 18 plain `note.frequency>osc.freq` (the default patch, Low Light's
synths, Glass Rain's pad and sub, four in the Starters) and the rest through Hz arithmetic: a ratio multiply (Low
Light's ×2.76 overtone, the organ's five drawbars at 0.5 to 4, the *Overtones* example module's 17, the Starters'
octave), linear FM as `note + mod · index` in Hz (the FM Starter, Glass Rain's Mallet, which also bends its carrier by
`1 − bend · env`), and a multiplied vibrato (`note · (1 + lfo · 0.0035)` into the organ). Into an oscillator's `pitch`
input: 4 (a kick's pitch drop at `pitchAmount` 5 with a knob on it, the riser's whine, a fixed 330 Hz oscillator, at 24,
the lead's vibrato at 0.5 on two oscillators with a knob). Six fixed "metal" squares (205.3 to 800 Hz) have no wire.
Into a filter's `cutoff` input: 16 (envelopes, Perlin and LFOs, a kick's and the heart's resonant ring at 55 Hz), with
eleven `cvAmount` values from 1 to 5 and eleven knobs wired to `param:cvAmount`; three more knobs on
`param:pitchAmount`. `keyTrack` is used once (the lead, 0.5). Glass Rain's *Scale note* module ends in *MIDI → Hz*. No
sampler and no comb in shipped content; `sampler-patch.ts` (a sample added as a track) wires
`note.frequency>sampler.freq`. Signatures hold port ids and not values (`assetSignature`, `graphShape`), so every
rewired graph signs anew.

**Tests and harness that name the ports.** About 31 test files wire `freq`, 12 the filter's `cutoff` input, and a
handful name `pitchAmount`, `cvAmount` or the oscillator's `frequency` (among them `modulation.test.ts`,
`derives.test.ts`, `effects-tails.test.ts`, `property-rows.test.ts`, the browser specs' `automation-project.ts`). The
harness: `tests/harness/patches.ts` (`flagshipPatch`, three saws on `note.frequency>osc.freq`, and `unison7Patch`),
`cpu-nodes.ts` (a `freq` port is fed a constant 220 Hz, a `pitch` port a sine: decision 194; the context's voice is an
object, as `dsp/probe.ts`'s is), `alloc.ts` (the *steal* scene: 4 voices, 16 notes; the *arp* scene; no row plays a note
under a bent wheel, and `engine-alloc.measure.test.ts` records about 32 B per held voice a block while the wheel or
pressure holds a fraction). The musical tests: `low-light.test.ts` (the kick alike on every hit, the bass in A minor),
`glass-rain.test.ts` (the scale, the arp waking), `expressive-lead.test.ts`, `shipped-signatures.test.ts`,
`shipped-channels.test.ts`. No CPU gate exists in code: `cpu-presets.ts` measures µs per voice per block without a
threshold (ADR-0015 rule 6's 40 µs is I6's test).

**UI.** `ParamSpec.unit` is free text shown after the value (`ParamRow.tsx`, `formatParam` in
`ui/shared/param-scale.ts`); `format: 'midiNote'` shows a note name. Route depths show octaves on a logarithmic
parameter and the unit on a linear one (`route-rows.ts`), with "Pitch source: added raw" when the source carries
`pitch`. A drawn wire into a socket is a route except from a control (decision 233). A wire dropped on the canvas
connects to the new node's first input that is not a socket (`wire-drop.ts`). Wires are classed `noteWire`,
`controlWire`, `wideWire` or plain (`WireLayer.tsx`); the tokens `--signal-audio`, `--signal-pitch`, `--signal-gate`,
`--signal-mod`, `--signal-notes`, `--signal-control` exist in the three themes and only `--signal-mod` is used.
`PortSpec.carries` is declared on every port.

**From I3a.** The voice → shared boundaries and the voice sum at N channels, `balanceGains` (`dsp/layout.ts`),
`NodeSetup.channel`, the sampler as a stereo source, a rebuild of the insert graph when the instrument's width changes
(`matchFx`).

## Design

### Settings and the format

`VoiceSettings` as ADR-0007 rule 1 (`src/core/project/voice-settings.ts`, with its defaults, limits and sanitizer in one
place): `count` 1 to 32 (default 8), `mode` poly, `priority` last, `glide` `{ mode: 'off', time: 0.1, unit: 'seconds' }`
(time 0 to 10 s), `unison` `{ lanes: 1, detune: 20, spread: 0.5, blend: 1 }` (detune 0 to 100 ct). `voices` holds it
wherever the number was. The sanitizer reads a number as `{ count }` with the defaults, under v16 without a bump
(ADR-0002 rule 2, as `stereo: true` was read in I3a), writes the whole object, and keeps `count × lanes` within the cap
by lowering the count (decision 6).

**The signature holds what rebuilds** (decision 11): the count, as the same third entry as today while there is one
lane, and `[count, lanes]` otherwise. So every signature, link and bundle of today's content holds, and a change of
mode, glide, detune, spread or blend is a value, as a knob is: it breaks no link and no preset. Those settings travel in
the payload (a library insert, a save, *Duplicate*), and a preset recall, which sets parameter values and samples,
leaves them as the track has them. Old library catalogs and bundles get a reader in front of their strict comparison
(`readLegacyVoices`, beside `readLegacyChannels`).

`track/setVoices` carries the settings. A change of `count`, of `lanes`, or of `spread` across 0 with more than one lane
is structural (ADR-0010; decision 8) and rebuilds the instrument as today; any other change is set on the running pool
and is heard from the next note or block. The rebuild writes a live sample change into the patch first (BACKLOG X19's
gap).

### The pool

* **Voices and spares.** The pool holds `count + 2` voices, two of them held back as spares (at first the last two). A
  note takes the first free voice that is not a spare, as today, so a render without a steal allocates as before.
* **The steal order** (ADR-0007 rule 4): a released voice, the quietest first (each released voice keeps its last
  block's peak); otherwise the oldest held voice, leaving out the lowest and the highest held notes when more than two
  are held.
* **The fade.** The stolen voice is released, gives up its note's identity (a later note-off finds nothing) and goes on
  rendering for 3 ms with its sum scaled by a linear ramp to 0 (in the instrument's add, a path of its own, so an
  unfaded voice is added as now), while the new note starts in a spare voice. A fading voice counts as active, is never
  the newest, and is never stolen again. When the fade ends the voice is `reset()` (every node of every lane) and
  becomes the spare in place of the one the note took. With both spares fading, the victim is cut, reset and restarted
  in place. **A victim that has not rendered a frame since it started** (a chord on too few voices) is cut the same way,
  without a spare: its note never sounded, as today.
* **`reset()`** is called on a poly steal only. A voice that ended by itself is reused as it is, as today (its
  oscillators run on), which keeps every render without a steal exact.
* * **Mono and legato** use one voice whatever `count` says, and a stack of held notes (64 entries, made once, each a
  key, its velocity, its identity and its note number from the counter; the oldest dropped when full). The priority
  picks which held note sounds; a note-off takes its entry out, and when it was the sounding one the voice goes to the
  note the priority picks next, in mono with that note's own velocity, or is released when the stack is empty;
  `allNotesOff` with a scope takes that scope's entries out the same way. **Mono** treats every change of note as a
  start: the gate dips for a frame, the ramps start afresh (`restartStage`), `age` restarts and `random` is the new
  note's, while the nodes keep their state. **Legato** changes the key and the pitch and nothing else while a key is
  held: the phrase keeps its first note's velocity and number, since a velocity changed without a retrigger would step
  the level. No fade and no reset.
* **Glide** (ADR-0007 rule 2) slews the tuned pitch at a constant rate in semitones: by `time` the distance over the
  time, by `perOctave` 12 semitones over the time. It starts from where the track's last started note is now, its glide
  included, so it works in poly too and a note arriving mid-glide does not jump; the first note of a run does not glide.
  `legato` glides only when a key is held as the new note starts.
* **What a run keeps.** The note-on counter and the last note's pitch live in a small record the track's runtime owns
  and hands to each instrument it builds, as it does the expression: they outlive a rebuild, and `newRun()` and a new
  engine put them back (ADR-0012 rule 1), so a live run and a bounce start alike. The pool's `clock` keeps counting for
  `startedAt`: the steal order and `newest()` must not see a restart.
* **A note's number** is the counter at its note-on, in the order the scheduler hands the notes over: by frame, then by
  track, then in the order of the clip's notes, which is stable (decision 16). Its seed is that number and the lane's
  index through `dsp/random.ts`.
* The LFO's *random* shape draws from `dsp/random.ts` with a fixed seed, the same in every voice as today; a seed and a
  Voices option come with I5's LFO.

### The facts and the Note node

`VoiceState` becomes a `Float64Array` per lane with a fixed index per fact (`dsp/voice-facts.ts`: `NOTE`, `PITCH`,
`GATE`, `TRIGGER`, `VELOCITY`, `PRESSURE`, `BEND`, `SLIDE`, `RANDOM`, `LANE`, `AGE`, `FREQUENCY`, and for each of the
five that ramp where its running ramp started and how much of it has played), `ProcessContext.voice` is that array, and
a helper builds one for tests, the harness and `dsp/probe.ts`. The voice writes it before each block; the Note node, the
filter's key tracking and the comb's *note* mode (until step 4) read it, and nothing else. Outside a voice the array is
all zeros, every ramp done.

**The voice's pitch**, per lane: `tune(note)`, glided, plus `bend × bendRange`, plus the lane's detune. `tune` is a
table of 128 pitches the instrument holds (the tuning step fills it; until then the key itself). `FREQUENCY` is the
target pitch at the render's end in Hz, by the arithmetic `bentFrequencyAt` had, so a patch on `Note.frequency` renders
as before. With whole blocks a glide's pitch reaches each block's target at the block's end; where the engine splits the
renders it trails the glide by up to 128 frames, never overshooting, while `FREQUENCY` is already there.

The Note node's outputs: `pitch` (first), `note`, `gate`, `velocity`, `pressure`, `bend`, `slide`, `random`, `lane`,
`age`, and `frequency` (`pitch` in Hz, for math). `slide` is the track's CC74. `age` is written per frame (every
output is, since the node is not told which are wired; the owner accepted the cost after step 3's review). **`pitch`,
`bend`, `pressure` and `slide` ramp over a block's length** (128 frames) from where they are to where they changed, carried
across a render the engine splits (at any track's event), and are a constant where they did not change (decision 14): an
audio-rate parameter reads its source per frame, so a constant per block would step it at each edge. A note's first block
starts at its own values. `velocity` ramps the same way across a mono retrigger, from the sounding note's velocity to the
new one's, since the envelope restarts from its level and does not hide the change (the owner's call after step 2's
review; ADR-0004 rule 1 takes the exception); the sounding note's pressure, bend and slide carry across a mono retrigger
and a legato change the same way (the owner's calls after step 3's review).

### Pitch in the nodes

* **The oscillator**: `pitch` (0 to 135, default 57, the old default's 220 Hz; `rate: 'audio'`; carries `pitch`),
  `detune` as now, and an **`fm` input** in Hz, added to the converted frequency per frame (decision 12): `f = 440 ·
  2^((pitch − 69)/12 + detune/1200) + fm`. Its conversion follows ADR-0005 rule 7: once per block with `2 **` while
  neither parameter has a buffer, per frame through `exp2` otherwise. `frequency`, `pitchAmount`, `freq` and the `pitch`
  input go.
* **The sampler**: `pitch` (default 60, audio rate) in place of the `freq` input; speed is `2^((pitch − root)/12)` times
  `tune` and the rate ratio, so an unwired sampler plays at the original speed while its `root` is 60.
* **The comb**: `pitch` becomes the absolute pitch (default 57) and the offset is `transpose` (±36 st); `follow` and
  `frequency` go, and with them the implicit read of the voice (ADR-0014 rule 2: an id changes where its meaning does).
* **The filter**: the `cutoff` input and `cvAmount` go; `keyTrack` stays and reads the voice's `pitch` fact at the
  block's end, `2^(keyTrack · (pitch − 60) / 12)`, where it read the frequency around 261.6256 Hz (1.3e-7 off C4, so the
  one shipped use moves in its last bits). In a shared stage there is no voice and no tracking, as today.
* **Sockets and wires.** The socket of a `pitch` parameter is `param:pitch` like any other, drawn in the main input's
  place (ADR-0003, "Port order"). A wire drawn from an output that carries `pitch` into a parameter that carries `pitch`
  is a binding (decision 15), and a wire dropped on the canvas from such an output connects to the new node's
  `param:pitch`. A binding alone reaches the node as the source's buffer, unmapped; the node holds it to the parameter's
  range.
* **In two steps, each node whole.** A node cannot hold a stored `frequency` and a stored `pitch` side by side (it sees
  values, not which one is meant), and the comb's `pitch` changes its meaning. So step 4 changes the sampler and the
  comb, which no shipped content uses, and gives the oscillator its `fm` input, all without moving a render; step 5
  changes the oscillator and the filter together with the content. A changed node is compared with its code at the
  commit before, read through `git archive` as I1's port did (decision 205).

### The content's rewire

By rule, in the DSL (decision 4), each rule's sound against the old path stated in the step's check:

| Today | Becomes |
|---|---|
| `note.frequency>osc.freq` | `note.pitch>osc.param:pitch` |
| A fixed `frequency` (the metal squares, the whine) | `pitch` at `69 + 12 · log2(f / 440)` |
| `note.frequency × ratio` into `freq`, the ratio fixed | *Add* of `note.pitch` and `12 · log2(ratio)` |
| The same with the ratio on a knob, and the Mallet's `1 − bend · env` | the ratio through *Ratio → semitones*, added to `note.pitch` |
| Linear FM, `note + wobble` into `freq` | `note.pitch` on `param:pitch`, the wobble (Hz, as now) into `fm` |
| `note · (1 + lfo · d)` (the organ's vibrato) | the LFO times `12 · log2(1 + d)` semitones, added to `note.pitch` before it enters the module |
| A source into the oscillator's `pitch` input at `pitchAmount` A | a route on `param:pitch` at a depth of A semitones (A over the knob's 135), with the source's polarity |
| A source into the filter's `cutoff` input at `cvAmount` A | a route on `param:cutoff` at a depth of A octaves (A over the knob's 9.97), with the source's polarity |
| A knob on `pitchAmount` or `cvAmount` | the source multiplied by the knob (a `value`, read raw), routed at a depth of one semitone or one octave per unit |
| A module's pitch input or output in Hz (the organ, *Overtones*, *Scale note*) | in note numbers; *Scale note* loses its *MIDI → Hz* |

A route's depth is stored in units of the knob's travel (ADR-0004 rule 2) and the sum is clamped at the parameter's
range, where the CV was not (I2's flagship moved by −46.5 dB for it, decision 238); the pitch now goes through one
conversion in the node, so every pitched render moves in its last bits and the filtered ones a little more.

### Lanes

* **Copies.** A voice holds `lanes` stages (`(count + 2) × lanes` from the pool), each with its own facts array,
  parameter tables and buffers; the automation and every set from outside reach every lane's stage. Lanes are ordered
  from the centre outwards: lane 0 is the centre (or the first right of it for an even count), so one lane is today's
  voice and lane 0 is what a `newest` boundary, the readouts, the effective values and the check of a voice without an
  audio path read.
* **Position, detune, level** (decision 1). Lane positions are spread evenly over −1 to 1 (0 alone); the `lane` fact is
  the position; the detune is `position × detune` cents, added to the lane's pitch; the lane's level is its weight (1
  for the centre lane or the centre pair, `blend` for the others) over the root of the sum of the squared weights, so
  `blend` 1 is ADR-0007's 1/√N and `blend` 0 is the centre alone.
* **The sum and the width** (decision 8). With one lane the voice hands the instrument its stage's buffers, as now. With
  more, each lane is added into the voice's own sum buffers, one per sink and `sum` boundary, in a region of the pool
  beside the voice's lanes: at `spread` 0 at the stage's width; above 0 at two channels at least, a lane at `position ×
  spread` on `balanceGains` (a mono lane into both channels, a stereo lane balanced); a stage wider than stereo is
  summed without spread. The silence check and the steal's peak read the sum.
* **Per-lane seeds and phases.** A lane's `random` is drawn from the note's number and the lane's index. Seeded sources
  get `voiceSalt = slot + 64 × lane`, so lane 0 is as today. `NodeSetup` gains `lane`, and **an oscillator's phase after
  creation and after `reset()` is the lane's own**, a fixed value per lane index from `dsp/random.ts` and 0 for lane 0
  (decision 13); the same fraction of a cycle for every oscillator of a lane, so oscillators at one frequency keep
  their relation (a stack at another ratio starts at another relative phase in each lane).
  ADR-0005's listing takes `lane`, the salt's sentence and the hook below with the step, as it took `NodeSetup.channel`
  in I3a.
* **The cap** (decision 6): `count × lanes ≤ 128`, enforced by the sanitizer and the editor. The step measures the build
  time and the memory at the cap.
* **The hook.** `NodeDefinition.unisonScope?: true` marks a node that could take lanes internally; nothing reads it in
  the PI.

### Tuning

`Project.tunings` (files: `{ id, name, scl, kbm? }`, the texts as imported), `Project.tuning` and `Track.tuning` (`{
kind: '12tet', a4 }` or `{ kind: 'scala', tuningId }`; a track's absent means the project's; the default 12-TET at 440).
`core/tuning/` parses `.scl` (cents and ratios) and `.kbm` (decision 2) and builds a `TuningTable` of 128 pitches;
`diffProject` sends each instrument its table when it changes (`track/setTuning`), and the pool looks a key up at
note-on. Sounding notes keep their pitch. A key the mapping leaves out plays nothing. A pitch is always converted at 440
Hz for 69: a reference of 432 Hz is a table shifted by `12 · log2(432/440)`. The *Tuning* node has a typed setting
naming one of the project's files (decision 5) and a mode: *keys* looks its input up as a key, *snap* moves a pitch to
the table's nearest step. The conversion nodes keep their own A4 parameter.

### Coarse UI proposal

Refined in the UI review. **Voices** in the graph editor's toolbar opens a popover: count (1 to 32, a number field),
mode, priority (mono and legato), glide (mode, time, unit), unison (lanes, detune, spread, blend), with the count the
cap allows shown beside the lanes. A pitch row shows its value as a note name with cents, Hz or the note number, chosen
per browser; a phase row as 0 to 1 or degrees (the formatter and its test: no node has a phase parameter before I5).
Wires take the six `--signal-*` tokens from what their source carries. Tuning: the project's reference pitch and file
import in a *Project ▸ Tuning* dialog, and a per-track choice (Follow project, 12-TET, a file) in the voices popover.

## Steps

Each step is a commit; the unit suite, the link check and `npm run golden` run before each. Steps 2 and 5 change renders
on purpose and list them with their before and after for the owner's listening check; the references are retaken at the
end of step 5, after that check, so steps 6 to 8 have an exact baseline. Between step 2 and the retake a step that must
be neutral is shown so by rendering the reference set at its commit and at step 2's (sha256).

1. **Voice settings through the model.** `VoiceSettings`, its sanitizer and the cap; the project, presets, library
   items, *Duplicate*, the examples' spec, `track/add` and `track/setVoices`; the signature's shape and
   `readLegacyVoices` (decision 11); `MAX_VOICES` 32. The engine reads `count` only.
   *Check:* a file and a preset revision holding a number load as its count with the defaults; the sanitizer's cases
   (each field out of range, a count over the cap lowered, an unknown mode); the 272 shipped signatures unmoved, a track
   with two lanes signs differently and one in mono or with a glide signs as before, and a preset recalls across those;
   old bundles and a stored catalog import and keep their links; `diffProject` sends one `track/setVoices` for any
   changed setting; golden exact; every smoke group.
2. **The pool.** The spares, the steal order, the fade, `reset()` on a poly steal; mono and legato with the stack and
   the priority; glide (the voice's pitch as a constant per block for now, through `frequency`); the run's record with
   the note-on counter and the last pitch, put back at `newRun()`; the LFO's random shape on `dsp/random.ts`; which
   settings rebuild and which are set live, with the sample written into the patch. ADR-0012 rule 1's parenthesis
   follows decision 16.
   *Check:* the stack under every priority, against a model that sorts (as `voice-pool.test.ts` does for allocation),
   with note-offs for sounding and for stacked notes and a scoped `allNotesOff`; legato changes pitch without a
   retrigger and mono with one, a returned-to note in mono at its own velocity and in legato at the phrase's; glide
   reaches its target within one block of the set time, by time and per octave, in poly and legato, and a note arriving
   mid-glide starts where the glide is; a steal, measured on a one-voice instrument holding a 110 Hz sine at −20 dBFS
   that a note of velocity 0 steals: the output's largest second difference stays under −60 dBFS through the fade (its
   corners are at −63), where today's cut reaches −20; a third steal within 3 ms cuts, and a victim that never rendered
   is cut without a spare; the quietest released voice goes first, and the lowest and highest held notes are kept; a
   stolen voice starts from `reset()`; the counter and the last pitch restart with a run and survive a rebuild, while
   `startedAt` does not restart; the order of same-frame note-ons pinned; a live setting change keeps the sounding
   voices, a count change rebuilds with the current sample; golden: a counter shows which reference renders hold a steal
   or an LFO on *random*, those are listed with their before and after, every other render exact; the allocation probe's
   *steal* and *arp* rows recorded; `voice-seed.test.ts` holds.
3. **The facts.** The typed array in place of the `VoiceState` object; the voice's pitch (the `tune` table as the
   identity, the glide, the bend) and `FREQUENCY` from it; the Note node's outputs, with the ramps and `age`; `slide`,
   `random`, `lane` (0 until step 6); the filter and the comb reading `FREQUENCY` from the array; the registry test's
   table; ADR-0004 rule 5's sentence (decision 14).
   *Check:* each output against the voice's values, a ramp's first and last frame meeting the blocks beside it at blocks
   of 128, 100 and 7 frames, within a float32 step of the pitch; a bend and a glide give `pitch` no step larger than the
   ramp's slope; a mono retrigger to another velocity, with the velocity on a gain, no step beyond the ramp's slope
   where step 2 stepped (−15 dBFS second difference); `random` identical for the same notes with 8 and with 32 voices, and after a transport restart; a new
   probe scene, a held chord and a note-on under a moving wheel and pressure, at 0 beyond its note events, and the *arp*
   row at or under 140.58 in two orders of the run (BACKLOG X18 closes), and *routed* at 0 and *arrangement* at
   96.41 or below in every run (step 2's tier effects, its ledger entry); the reference set sha256-identical to step 2's
   commit; the node rows flat.
4. **Pitch in the sampler and the comb, `fm`, the patcher's rule.** The sampler's `pitch` in place of `freq` (and
   `sampler-patch.ts`), the comb's `pitch` and `transpose`, the oscillator's `fm` input, a drawn or dropped wire from a
   pitch into a pitch parameter (decision 15; ADR-0004 rule 8 follows), their node docs and tests.
   *Check:* the sampler bound to `Note.pitch` against the commit before on `note.frequency>freq`, over the 128 keys and
   three roots: speed within 1e-3 cent, and at a pitch equal to its root bit for bit, where its hash cases hold; the
   comb's `pitch` with `transpose` against the commit before in *note* mode, its period within the same bound; `fm`
   unwired leaves the oscillator bit for bit, and a constant on `fm` equals the same Hz added into `freq`; a moving
   pitch converts per frame and a still one once per block (the harness's sampler and comb rows for both, the allocation
   probe's node rows 0); a wire drawn from `Note.pitch` to the sampler's socket is a binding, and one dropped on the
   canvas lands on `param:pitch`; the reference set sha256-identical to step 2's commit; the `samples` and `pulse` smoke
   groups.
5. **The oscillator, the filter and the content.** The oscillator's `pitch` parameter in place of `frequency`,
   `pitchAmount`, `freq` and the `pitch` input; the filter without its `cutoff` input and `cvAmount`, key tracking from
   the pitch fact; the rewire table over the examples, the Starters, the demo project, the Factory, the example modules,
   the default patch, the harness's patches and feeding rule (decision 194 follows), the tests' fixtures; the Factory
   presets that relied on a stolen voice carrying its envelope (step 2's list: *sub*, *rain*, *wind*, *riser*),
   Glass Rain's *Pad*, which steals the same way, and *Organ stab*, whose chord changes now cut with a reset (more
   voices), given the voice settings that suit them (mono or legato, or more voices), judged against I3a's references
   in the listening check; node docs; the registry test's exceptions resolved; ADR-0003's `fm` sentence (decision 12);
   the socket of a pitch parameter drawn in the main input's place (ADR-0003, "Port order" rule 1), ADR-0005's listing
   taking the field that declares it; the oscillator's phase wrapped below 0 as above 1, for through-zero FM (both the
   owner's calls after step 4); the signature and channel fixtures written again with the list of what moved and why.
   *Check:* an oscillator bound to `Note.pitch` against the commit before on `note.frequency>freq`, over the 128 keys:
   frequency within 1e-3 cent, a 4 s render within the phase that error allows; a bend and a glide across block edges of
   128, 100 and 7 frames leave no step in the oscillator's phase increment beyond the ramp's slope and a float32 step of
   the pitch; the conversion once per block on a still pitch and per frame on a moving one, with the harness's rows for
   both; key tracking against the old ratio within 2e-7; no wire to a deleted port anywhere (the DSL's `canConnect`, a
   sweep over every shipped graph); the musical tests pass (the kick alike on every hit, the scales, the arp waking, the
   lead's expression); each rewire rule on a small patch against the commit before: plain pitch and fixed ratios within
   the conversion's bound, the knob ratios and the Mallet's bend exact in the arithmetic, the vibrato within its rule's
   own arithmetic (`1200 · log2(1 / (1 − d²))`, 0.021 cent at d = 0.0035, plus a float32 step of the pitch: the error is
   even in the LFO after the best linear depth, so none reaches a hundredth of a cent; the owner's call after step 5's
   review), a cutoff route against the CV equal inside the range and clamped at its ends; golden with exact mode off
   passes or names the renders beyond *settled*, each explained; every render's before and after listed for the owner's
   listening check, then the references retaken into `docs/measurements/engine-pi-i3b/`; scenes and presets against
   I3a's baseline, none more than 10% slower without a note; every smoke group and the audio specs (the MIDI specs: a
   bend reaches `pitch` through the voice).
6. **Lanes.** The stage per lane, positions, detune, levels and `blend`, the sum and the width with `spread`, the
   per-lane seeds and phases, `NodeSetup.lane`, the cap, `unisonScope`; ADR-0007 rules 3 and 5 and ADR-0015 rule 6 take
   their sentences (decisions 6, 7 and 8) and ADR-0005's listing the new fields.
   *Check:* one lane is bit for bit step 5 (golden exact); N lanes at detune 0, spread 0 and equal phases are √N times
   one lane; the detunes and `lane` values for 1 to 8 lanes; `blend` 0 is the centre alone; at `spread` 0 a mono patch
   stays one channel and above 0 the lanes sit at their `balanceGains`, a hard-spread pair on its own channels; a
   `spread` change across 0 rebuilds and another does not; lane phases are the same in two builds and differ between
   lanes; lane `random` values identical with 8 and 32 voices; a steal and a release cover every lane; the cap in the
   sanitizer and the editor; the harness: the flagship voice at 1, 4 and 8 lanes, and the build time and the memory of
   the flagship instrument at the cap, with the cap confirmed or lowered in the ledger; the allocation probe with a
   unison scene at 0 beyond its note events.
7. **Tuning.** The fields and their sanitizing, the parser, the table, `track/setTuning`, the lookup at note-on, the
   *Tuning* node. The step that moves to a plan of its own if time runs short (decision 10); step 3's table stays either
   way.
   *Check:* the parser on Scala's published examples (5-limit just intonation, 24-TET, quarter-comma meantone) within
   1e-9 cent of their definitions, and on malformed files (refused with a message); a `.kbm` with a reference key, a
   mapping size and unmapped keys; 12-TET at 432 Hz is the table shifted by its constant; a track's override beats the
   project's; a change is heard from the next note; the node in both modes; golden exact at the default tuning.
8. **The UI, the docs, the baselines.** The voices popover, the display units, the wire colours, the tuning dialog and
   the track's choice; `architecture/graphs-and-nodes.md` (the voice layer, the Note node's facts, pitch),
   `mixing-and-routing.md` (unison's width), `midi.md` (expression in the facts), `dev/common-changes.md` (a pitched
   node), the guide, `reference/limits.md` and `formats-and-versions.md`, a check that every ADR sentence a decision row
   names was edited by its step; `reference/baselines.md` with the harness after I3b; `render-references.ts --verify`
   against step 5's set.
   *Check:* every suite, every smoke group (among them the popover, a unit switch, a pitch wire's colour), the audio
   specs, the link check; the plan's Verification.

## Behavior changes

Instruments have voice settings: mono and legato modes with a note priority, glide, unison with detune, spread and
blend, and up to 32 voices (fewer with many lanes). A stolen voice fades over 3 ms and its successor starts clean, where
it was cut and carried its state on; which voice is stolen changes (the quietest released one first, the outer notes
kept), and a slow-attack patch on few voices plays fast notes quieter, since a stolen voice no longer carries its
envelope. The oscillator, the sampler and the comb are pitched by a note number: their Hz and CV inputs and the filter's
cutoff input are gone, and files saved on this branch that use them lose those wires (ADR-0002). Pitch and cutoff
modulation are routes, clamped at the parameter's range. A bend or a glide moves the pitch smoothly inside a block, and
the wheel, pressure and CC74 from the Note node ramp over a block's length where they stepped. In mono a retrigger's
velocity ramps from the sounding note's, so a *Sample and hold* that takes `Note.velocity` as the gate rises reads about
the previous note's. The LFO's random shape draws other values. An unwired sampler whose `root` is not 60 plays at
another speed than before, and the comb follows a note only when the pitch is wired to it (a comb saved on this branch
reads its old offset as a pitch). A preset recall leaves the voice settings as they are; a library insert brings its
own. The Note node has outputs for the key, the pitch, slide, a random value, the lane and the age. A project and a
track can be tuned. The shipped content sounds the same to the ear; every pitched render changes in its last bits.

## Verification

* The exit criteria above.
* The harness after step 8 against I3a's baseline ([final](../../measurements/engine-pi-i3a/final/README.md)): no scene and
  no preset more than 10% slower without a note in "Changes made while implementing"; the oscillator's rows on a still
  and a moving pitch; the unison rows; the build time and memory at the cap.
* The allocation probe: every node row 0, *no-notes* and *count-in* 0, the scenes at I3a's figures or below, the
  bent-wheel and unison scenes at 0 beyond their note events, the *arp* row baselined again.
* Golden: exact against step 5's references from step 6 on; the renders steps 2 and 5 changed listened to before the
  retake.
* Every smoke group and the audio specs before the last commit.
* Not verified: MPE (the facts are filled from the track); a real keyboard's wheel and pressure (BACKLOG V5); Scala
  files beyond the three examples and the parser's cases; Firefox and Safari.

## Decisions to sign off

Signed off on 2026-11-16, every row as recommended. Rows 1 to 10 are the outline's, as reviewed on 2026-11-15; rows 11
to 16 came with the full plan and its review. Rows 6, 7, 8, 12, 14, 15 and 16 each change a sentence of an ADR, named in
the row and edited in place by the step that builds it (steps 6, 6, 6, 5, 3, 4 and 2). Written into the Design without a
row: `reset()` on a poly steal only, so a render without a steal stays exact; the spares as two more voices, and a
victim that never rendered cut without one; mono and legato on one voice with a stack of 64; the run's record (the
counter and the last pitch) owned by the track's runtime; lanes ordered from the centre; `NodeSetup.lane`, the lane in
the salt and `unisonScope` (ADR-0005's listing, as `NodeSetup.channel` in I3a); key tracking still read from the voice;
the comb's `transpose`; the LFO's random shape on a fixed seed until I5; the node changes in two steps.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | The unison detune curve and `blend` | Lanes evenly spread over −1 to 1 with the centre lane undetuned for odd counts, `detune` in cents to the outermost lane; `blend` is the level of the outer lanes against the centre, power-normalized, 1 by default (ADR-0007's 1/√N) | Equal steps including the centre; `blend` as a dry/unison mix |
| 2 | `.kbm` support | Full keyboard mappings (reference key, mapping size, the degree list, unmapped keys silent) | Reference pitch only |
| 3 | Glide's `perOctave` unit | Seconds per octave, as ADR-0007 says | Semitones per second |
| 4 | Where the examples' rewire lives | Here, by the Design's table (the inputs are gone): pitch bindings, ratio chains in semitones, FM into `fm`, pitch and cutoff CVs as routes; the full rebuild in I6 | Keep the old inputs as twins until I6 (against ADR-0014) |
| 5 | The *Tuning* node's table source | The project's tuning files, chosen in a picker like the sampler's | Its own file import |
| 6 | A cap on voices × lanes | `count × lanes` at most 128 copies of the voice stage (32 voices up to 4 lanes, 16 at 8), the spares' copies on top; the sanitizer and the editor lower the count. Step 6 measures the build time and the memory at the cap and confirms or lowers the figure. ADR-0007 rule 5 gains the cap | No cap: 256 copies and the spares' 16, a full flagship instrument at 3.4 ms of a 2.67 ms block, every structural edit rebuilding them all. Or 64 copies |
| 7 | ADR-0015's "40 µs per voice" with unison | The voice with all of the preset's lanes: a voice of the flagship's weight (13.1 µs) fits three lanes, a light one eight. ADR-0015 rule 6's CPU line gains the words | Per lane: a preset of 8 lanes could cost 320 µs a voice and pass |
| 8 | A voice's width with unison | It follows `spread`: at 0 the lanes' sum keeps the stage's width, above 0 it is at least stereo; crossing 0 rebuilds. ADR-0007 rule 3 gains the sentence | Stereo whenever there is more than one lane: no rebuild on the spread knob, and everything after a unison voice at `spread` 0 runs twice for identical channels |
| 9 | The voice's facts | One typed array of doubles per lane, each fact at a fixed index: every read has one shape, the bent-wheel remainder and the *arp* row's tiering go | Fields on an object as now, the boxed reads accepted, more of them with ten facts and lanes |
| 10 | What I3b defers if time runs short | Step 7: the parser, the tuning fields and the *Tuning* node move to a plan of their own after I6; step 3's table stays | All of it in I3b, whatever it takes |
| 11 | `voices` in files and signatures | A number is read as the count, under v16 without a bump. The signature holds what rebuilds: the count as today while there is one lane, `[count, lanes]` otherwise; the other settings are values, travelling in the payload and left alone by a preset recall. Old library records get a reader before their comparison. I6's bump signs the settings under their own key | Sign the whole object: any change of glide time, detune or blend refuses the track's saved presets ("Graph differs") and breaks its library link. Or recall the unsigned settings with a preset too, which needs them in the preset's state (with ADR-0015's preset work) |
| 12 | Linear FM between I3b and I5 | The oscillator gets its `fm` input now (Hz, added to the converted frequency), the shape I5's oscillator keeps, so the FM Starter and the Mallet sound as they do. ADR-0003 says `fm` from I3, `pm` from I5. Whether an index should scale with the note (the I5 outline's question) stays I5's | Keep `freq` until I5 (a Hz input beside `pitch`, which ADR-0003 rules out). Or rebuild the FM patches on pitch routes: exponential FM, the pitch drifting with the index |
| 13 | Lane phases | Fixed per lane: an oscillator starts, and restarts after `reset()`, at its lane's phase (0 for lane 0), and runs on across notes as oscillators do today. Deterministic, no hook at note-on, one lane unchanged | Drawn again at every note-on from the counter: every unison note starts on new phases, which needs a note-start hook in the oscillator and either changes every one-lane render or makes one lane a special case |
| 14 | The Note node's facts inside a block | `pitch`, `bend`, `pressure` and `slide` ramp across the block where they changed, so an audio-rate cutoff or gain fed from them no longer steps (BACKLOG X14, for the Note node; the MIDI CC node and an unsmoothed knob keep the step and the advice of a *Smooth*). It arrives up to a block later than a step did, which changes decision 152 for these outputs. ADR-0004 "Rates and smoothing" rule 5 gains the sentence | Only `pitch` ramps (the outline's minimum): a wheel or pressure on an audio-rate parameter still steps every block |
| 15 | A drawn wire from a pitch into a pitch parameter | A binding, since the pitch is the parameter's value: a route at depth 0.5 would add half the note number to the stored pitch. ADR-0004 rule 8 gains the case | A route like any other drawn wire, corrected by hand with the row's toggle |
| 16 | The order of note-ons on one frame | As the scheduler hands them over today: by track, then in the order of the clip's notes, stable and pinned by a test. ADR-0012 rule 1's "(clip order, then pitch)" reads "the clip's note order" | Sort them by pitch as the ADR's words say: a chord's notes would land on other voices than today, and every render with a chord would move for an ordering nothing hears |

## Changes made while implementing

**Step 1: voice settings through the model** (junior; one engineer; one rework round and a follow-up).
`src/core/project/voice-settings.ts` holds `VoiceSettings`, its defaults and limits (`MIN_VOICES` 1, `DEFAULT_VOICES` 8,
`MAX_VOICES` 32, `MAX_VOICE_COPIES` 128, moved from `edit.ts`), `sanitizeVoiceSettings` (a number read as the count with
the defaults; each field clamped, count and lanes rounded, an unknown mode, priority, glide mode or unit and a non-finite
number falling back to the default; the count lowered to `floor(128 / lanes)` over the cap), `defaultVoiceSettings(count?)`
and `sameVoiceSettings`. `voices` holds it on `InstrumentTrack`, an instrument's `AssetPayload`, `track/add`,
`track/setVoices`, `createTrack` and `setTrackVoices` (which sanitizes, so the editor caps too); the project and preset
sanitizers call it; `InstrumentSpec.voices` takes a number or the settings. *Duplicate*, `captureAsset` and the library
insert copy the object as they copied the number. `voicesShape` (`preset/assets.ts`) signs the count alone at one lane and
`[count, lanes]` otherwise; `readLegacyVoices` (`persistence/legacy-voices.ts`) rewrites a revision's numeric `voices`
before the strict comparison, composed as `readLegacyVoices(readLegacyChannels(x))` in `upgradeLibraryCatalog`, the
bundle import and the stored catalog's read. `diffProject` compares by value and sends one `track/setVoices` with the
whole settings. The engine reads `count` only: `TrackRuntime.setVoices` rebuilds and returns true on a new count, and the
engine cancels the track's notes only then (as `track/setNoteGraph` does), so a change of mode, glide or unison leaves
them sounding until step 2 sets it live. The Voices select reads and sends `count`, its options unchanged (step 8).
The persistence fixtures keep their numeric `voices` and now exercise the reading path; tests that built a numeric
`voices` use `defaultVoiceSettings(n)`, and the out-of-range test expects 32 where it expected 16.
Review: the notes cancelled on a settings-only change (DSP and correctness, *should*, fixed with a test that fails with
the guard taken out); the review benchmark's scripts still built numeric `voices` outside the typecheck (*should*, fixed;
`plain-overhead.ts` guarded for a baseline root from before I3b); the examples' spec widened (*nit*, done). Kept as a
*nit*: the held-note test varies mode, glide and lanes, not every field (one path today).
Check: a v16 file and a preset revision holding a number load as the count with the defaults; the sanitizer's cases; the
272 shipped signatures unmoved, two lanes sign as `[8, 2]` and mono or a glide as before, a preset recalls across those
and leaves the track's settings; a bundle (v1 and v2) and a stored catalog with numeric `voices` import with every
signature and link kept (failing without the reader); one `track/setVoices` for each of nine changed fields. Typecheck
clean; 4555 unit tests; golden 62 of 62 exact; smoke 271, audio 36. Commit `7fc8bf2`.

Between steps 1 and 2, on the owner's calls (2026-11-16), from the questions step 2's build raised: legato keeps the
phrase's first velocity and number, and only mono goes to a returned-to note's own velocity (the Design and step 2's
check say so); ADR-0007 rule 4's cut with no spare free is "reset and restarted in place", as the Design had it; the
Factory presets that relied on a stolen voice carrying its envelope are given fitting voice settings in step 5, judged
in its listening check, and Behavior changes names the quieter fast notes. Step 2's code is not in this commit.

**Step 2: the pool** (senior; one engineer, resumed on a first build left in the tree; two rework rounds and a
follow-up). The pool holds `count + 2` voices, the last two spares; a poly steal takes a released voice, the quietest
first, else the oldest held one with the lowest and highest kept when more than two are held; the victim gives up its
identity and fades over 3 ms on a path of its own in the instrument's add (`addFading`, `accumulateFading`) while the
note starts in a spare, then is `reset()` (every node, `resetStage`) and becomes the spare; with both spares fading, or
a victim that never rendered, it is cut, reset and restarted in place. "Quietest" is a peak window kept per sounding
voice over its last block or more (`Voice.level`, `gather`, `measurePeak`), held or released, cleared at `start()` and
`reset()`; the silence check still reads each render's own peak. Mono and legato run one voice with `NoteStack` (64
entries, made once); mono restarts on a change of note at the new or returned-to note's velocity and number, legato
keeps the phrase's. Glide (`glide.ts`) slews in semitones, constant per block through `frequency`, from the track's
last started note. `VoiceRun` (`voice-run.ts`) holds the note-on counter and the last note's glide, owned by
`TrackRuntime`, put back by `newRun()` and a new engine; the pool's `clock` still orders `startedAt`. `track/setVoices`
rebuilds on a change of count, of lanes or of spread across 0, after writing a live sample into the patch (BACKLOG
X19's gap), and sets every other field on the running pool. The LFO's random shape draws from `SeededRng(1)`. `noteSeed` and `noteRandom`
(`dsp/random.ts`) are in for step 3. ADR-0012 rule 1 takes decision 16's order and names `VoiceRun.notes` as the
counter; ADR-0007 rule 4 says "when more than two are held" (both the owner's calls). Rules read by the engineer:
of equal-peak released voices the oldest goes; legato with no key held retriggers; a mode change to poly hands the
sounding note over and forgets the stack; a note-off without identity in mono takes the oldest unidentified entry of
its key; an arrangement seek restarts the counter. Expectations changed on purpose (each because a poly steal now
fades and resets): `effective`, `newest`, `control-targets`, `instrument`, `ramp` and `automation-mixed-timeline`, the
last two moving their "a voice keeps its state into a new note" case to mono.
Review: the `sameNote` test deleted by the first build (correctness, *blocker*, restored); the steal measured a voice
on its last render, 1 frame after a split (correctness and DSP, *should*, then the staggered note-off case as a
*blocker* of round 2; fixed with the window over held voices too, each part pinned by a test that fails without it);
the stack's overflow untested (*should*, tested); the note number of a returned-to note unasserted (*nit*, done);
`measurePeak`'s gathering window and the silence check on the render's own peak unguarded (*should*, tested). Owner's
calls from the review: *Organ stab*, whose later chord changes are cut and reset (−23.9 dBFS second difference where
the reference read −34.4), and Glass Rain's *Pad* join step 5's list; velocity ramps across a mono retrigger in step 3
(a −15 dBFS step on a velocity-scaled gain today); the probe's *routed* (1.152 B/block in about half the runs, 0 at
HEAD) and *arrangement* (96.84 against 96.41) are recorded as tier effects of two more voices on the Note node's boxed
reads (BACKLOG X18; HEAD's code with `count + 2` voices reads 96.84 too, and *routed* flips with code layout, no site
found) and re-measured in step 3's check. Kept as *nits*: a note younger than a block is measured on its frames, so a
loud one released within 4 frames of its start can read as the quietest; the glide is a block-rate staircase (0.32 st
a block at 0.1 s an octave) until step 3; `count-steals.ts` names the step in its header; the stale steal order in
`architecture/graphs-and-nodes.md` and `reference/limits.md` (step 8); Low Light *4-hook* and *5-break* 3.7% and 7.6%
slower at a load of 6 to 9 (the spares' regions and the held voices' peak scan, about 1 to 3% of it), to measure again
quietly before the I3b baseline; the build time and memory of `count + 2` stages, measured with the cap in step 6.
Check: every item of the step's check has a test (`voice-pool`, `voice-modes`, `steal`, `engine/voice-run`,
`held-notes`); the fade's largest second difference −62.9 dBFS at 48 kHz over 420 cuts and phases (−62.1 at 44.1 kHz),
a cut −22.4; `count-steals.ts`: of 61 renders 26 hold a steal and changed, none plays an LFO on random, 35 are
sha256-identical and none changed before its first steal. The 26, for the listening check (before in I3a's
`renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/`, after in `renders/i3b-step2-after/`): Low Light *5-break*,
Glass Rain's six scenes (the *Pad*, about 3 dB quieter after 10.4 s), *fm-bell* twice (about −0.5 dB), the Factory's
*kick*, *hat*, *open-hat*, *shaker*, *knocks*, *crash*, *heart*, *bass*, *organ-stab*, *bells*, *drops*, *ticks*,
*dust* (within 0.7 dB) and *sub*, *rain*, *wind*, *riser* (−3.2, −3.3, −2.8 and −4.0 dB from the first steal; their
attacks of 0.35 to 3.8 s on two voices no longer carried over). Allocation probe: *steal* 79.81 (I3a 79.64; the one
instrument site is `param-table.ts` `runAudio`, unchanged by the step), *arp* 140.58, every node, graph and zero row
0. `voice-seed.test.ts` holds. Typecheck clean; 4606 unit tests; golden 26 failing, exactly the steal renders; smoke
271, audio 36. Commit `9083e68`.

**Step 3: the facts** (senior; one engineer; two rework rounds). `VoiceState` is a `Float64Array` (the name kept, so
ADR-0005's listing and ADR-0007 rule 6 hold) with a fixed index per fact (`dsp/voice-facts.ts`): `NOTE`, `PITCH`, `GATE`,
`TRIGGER`, `VELOCITY`, `PRESSURE`, `BEND`, `SLIDE`, `RANDOM`, `LANE`, `AGE`, `FREQUENCY`, and for each of the five that ramp
its newest target at its own index, where its running ramp started (`…_FROM`) and how many of its 128 frames have played
(`…_DONE`); `NO_VOICE` is all zeros with every ramp done, `voiceFacts({…})` builds facts for tests, the harness and the
probe. The instrument holds a 128-entry tune table (`tune-table.ts`, the identity until step 7) that the pool looks a key
up in; the glide targets the tuned pitch. `PITCH` is the glided pitch plus `bend × bendRange`; `FREQUENCY` is the target
pitch at the render's end in Hz by the arithmetic `bentFrequencyAt` had (now in `Voice.express`; the function is deleted),
so `Note.frequency`, the filter's key tracking and the comb's *note* mode, which read it from the array, are bit for bit.
A new target starts a 128-frame ramp from where the fact is, carried across renders; a reached target is a constant; a
note's first render starts at its own values; a mono retrigger carries the velocity, pressure, bend and slide ramps on
(legato all but the velocity, which keeps the phrase's), and a carried change that glides retargets the pitch's ramp
rather than resetting it; `render(0)` leaves the facts alone. The Note node outputs `pitch`, `note`, `gate`, `velocity`,
`pressure`, `bend`, `slide`, `random`, `lane` (0), `age` and `frequency`, the old ids kept; every output is written every
block (the plan gives every output a buffer, so the node cannot tell which are wired), through nine `ConstantBlock`s and
the ramps' frames. `random` is `noteRandomInto` of the note's number and lane 0, worked out every render (done once at
note-on, the call ran unoptimised and boxed); `age` restarts at a start and a mono restart and runs on through legato.
The registry's exception is `note.pitch`. ADR-0004 rule 1 takes the mono velocity's exception and rule 5 decision 14's
sentence; `verification.md` the *bent* and *bent-still* probe scenes (a held chord and a note-on under a moving wheel and
pressure, and the same with them still). The channel fixture moved by the six new outputs (each of the 34 instrument
patches by six mono buffers, nothing else); the 272 signatures held.
Owner's calls after the review (2026-11-17): the ramps run 128 frames carried across renders, since the engine renders
every instrument once per segment, split at any track's event (`track-runtime.ts` `mixInto` from `mixSegment`; ADR-0005's
"only the instrument whose event it is splits its voice stage" is not yet so, I4), where a ramp per render shrank to a
step (a mono retrigger at frame 127 of a block −17.2 dBFS, step 2's −15); the velocity ramp on a mono retrigger kept, with
ADR-0004 rule 1's exception, and Behavior changes names what it costs (a *Sample and hold* on `Note.gate` reads about the
previous note's velocity, 0.114 for 0.1 to 1); the carry of pressure, bend and slide across a mono retrigger and a legato
change confirmed; the Note node's cost accepted (0.09 to 0.24 µs a block per voice, 0.41 with every ramp moving; skipping
unwired outputs would change ADR-0005's contract); the *arp* row kept as it reads (below), BACKLOG X18 rewritten to its
note-event part for I4. The plan's Design and Behavior changes say so.
Review: the ramp per render (DSP, *should*, the call above); `render(0)` overwrote the ramps' ends (correctness,
*should*, fixed and tested); a mid-glide mono retrigger or legato change stepped `Note.pitch` by r·k·(1 − k/128), 0.32 st
at 64 frames into a block and 1.27 st under 1-frame renders (DSP, *should* of round 2, fixed and tested); the velocity
ramp outside any ADR sentence (correctness, *should*, the call above); three conditions of the carry and the arrival
frame untested (correctness, *should* and *nit*, tested, each failing without its code); doc wording in `verification.md`,
`ramp.test.ts` and ADR-0004 (docs and correctness, *should* and *nits*, done). Kept: under split renders `Note.pitch`
trails a glide by up to 128 frames, never overshooting, while `Note.frequency` is already there; `random` worked out every
render; `age` in float32 repeats frames on notes past about 300 s; plan decision numbers in code comments; the `fresh`
and `advanceFacts` doc comments in `voice.ts` not yet naming the gliding carry. For step 5, from round 2's review (two
rework rounds spent; nothing reads `Note.pitch` before step 5 binds the oscillator to it): "glides" is decided by the
glide's rate above 0, so a mono retrigger of the same key less than 128 frames after its glide arrived (glide in seconds,
rate 0 at no distance) still resets the trailing pitch, 1.26 st under 1-frame renders and 0.71 st split at 64 (keep the
ramp whenever a carried start's glide begins where its last render left it); the gliding carry is tested in mono only,
not through `legato()` (correct today, measured: 0.0099 against a slope of 0.0100); the mid-glide test fails without the
fix by a thin margin at offsets 1 and 127 (about 50 float32 steps; 64 and the split cases by 30 times); `NO_VOICE`'s
`pitch` 0 is MIDI 0 (8.18 Hz) where `frequency` reads 0 Hz, which an oscillator bound to `Note.pitch` outside
a voice would play; the oscillator's per-frame `exp2` boxes a double a frame when it is not inlined (4994 B a block with
*bent* first in a fresh process, 12187 for *routed* after it, 0 in the probe's order), the path step 5 takes on every
moving pitch. For step 8: `architecture/midi.md` and `graphs-and-nodes.md` still name `VoiceState`'s fields and the Note
node's five outputs; the gotcha on a probe row following V8's tiering names the old cause; the Note node is taller in the
patcher.
Check: each output against the voice's values; ramps meeting their neighbours at renders of 128, 100, 7 and 1 frames
against an independent model; a held voice's bend and pitch with its renders split at 1, 7 and 100 frames identical to
unsplit; a mono retrigger with the velocity on a gain at offsets 0, 64, 120, 126 and 127 of a block −44.4, −43.3, −45.3,
−44.7 and −44.6 dBFS largest second difference (the ramp's corner −43.1); a mid-glide retrigger at 1, 64 and 127 frames,
under 1-frame renders and with every block split at 64 no step beyond the glide's slope; legato under a moving wheel;
`random` identical with 8 and 32 voices and after a transport restart. Allocation probe: *bent* 43.90 and *bent-still*
43.75 B a block, both only the clip launcher's note events; *routed* 0 (1.15 at HEAD), *arrangement* 1.43 (96.84),
*session-audio* 0 (32), *steal* 79.81, every node, graph and channel row 0; *arp* 140.58 to 145.59 in the probe's order
and 120 to 189 in others, HEAD alike, its sites only the arpeggiator's note events. Node rows: note 0.09 to 0.24 µs, the
filter and the comb flat; the 19 scenes within −2.3% to +3.7%. The reference set 61 of 61 sha256-identical to step 2's
(`renders/i3b-step3-gate3/` against `renders/i3b-step2-after/`, and a reviewer's render at HEAD); golden 26 failing,
step 2's list. Typecheck clean; 4639 unit tests; smoke 271, audio 36. Commit `2b2d845`.

**Step 4: pitch in the sampler and the comb, `fm`, the patcher's rule** (senior; one engineer; two rework rounds of
*should*s, no *blocker*). The sampler's `pitch` (0 to 135, the oscillator's range so a route's depth is the same
semitones on every pitched node, the engineer's call; default 60, audio rate, `format: 'midiNote'`, which makes its
socket carry `pitch`) replaces the `freq` input, its inputs now `[gate]`; speed is `2^((pitch − root)/12)` times Tune's
ratio and the rate ratio, worked out with `2 **` once per block without a buffer and through `exp2` per frame under one,
only when Pitch or Root moved; at a pitch equal to the root the ratio is exactly 1 on both paths. The comb's `pitch` is
absolute (0 to 135, default 57, audio rate), its offset is `transpose` (±36 st, block rate), `follow` and `frequency`
are gone and it reads no voice; its frequency is held to 20 Hz to 8 kHz, and its tail is declared from `pitch +
transpose`. The oscillator has a third input, `fm` (Hz, carries `value`), added to the frequency per frame, nothing
added when unwired; its phase is reset to 0 at a block's end when it is not finite (ADR-0005 rule 4, from the review), a
finite phase kept bit for bit. The patcher: `paramMeaning` (`dsp/param-sockets.ts`), `isPitchIntoPitch` in
`draw-wire.ts` makes a drawn wire from a `pitch` output into a pitch parameter a binding (decision 15; ADR-0004 rule 8's
sentence edited), and `targetInput` (`wire-drop.ts`) lands a dropped pitch wire on the new node's first pitch parameter,
`GraphEditor.tsx` passing the source's meaning. `sampler-patch.ts` binds `note.pitch>sampler.param:pitch`. The harness:
a `node/oscillator/fm` row after the other node rows and probed after *bent-still*, so no row moved;
`route/sampler/pitch` and `route/comb/pitch` with their `/constant` rows; the `modulation/…/pitch` and the probe's
`node/…/curve` rows come by themselves. `scripts/engine-harness/compare-pitch-nodes.ts [<commit>]` reads the commit
before through `git archive` (decision 205) and compares. Docs: the node docs, ADR-0004 rule 8,
`control-nodes-and-panels.md`, `graphs-and-nodes.md`, `samples-and-wave-editor.md`, `gotchas.md`, `verification.md`, and
a clause in Behavior changes (a comb saved on this branch reads its old offset as a pitch).
Expectations changed on purpose: the sampler's hash tests are split, at a pitch equal to the root keeping bit-for-bit
hashes taken from `1197fbe`'s code with nothing on `freq` (`437601ae…`, `18c1c009…`, `bb4923db…`) and off the root new
hashes taken at this step, backed by a speed test over 128 keys and roots 24, 60 and 96 held and per frame; the comb's
"tuned to fixed, or with no note, it rings at Freq" went with the mode, replaced by "reads no voice" and a period test
over 128 keys, bent and transposed, held and per frame (each new speed and period test fails with the divisor at
12.0001); the port shapes (`channel-counts`, `executor`, `registry`, `audio-rate`); the comb's tail tests at the same Hz
as pitches; the persistence fixture `v16-sample-lineage.sfxlab.json` rewired to `param:pitch`, since the old one loads
with a dropped-wire warning, as ADR-0002 expects of a file saved on this branch.
Review: a NaN on `fm` silenced the oscillator for good (DSP, *should*, the guard above, tested, failing without it in
either loop); the drawn and dropped pitch wire not described in `control-nodes-and-panels.md` (correctness, *should*,
done); history notes and step tags in present-tense docs, ADR-0004 rule 8's wording and wrap, the `effects-tails` and
`combPeriod` comments on the tail's values, the `fm` test's "bit for bit" holding only where the float32 sum is exact,
the stale wheel paragraph and the missing `fm` in `graphs-and-nodes.md` (docs, DSP and correctness, *should*s and
*nits*, done); the per-frame path never compared with the commit before (DSP, *nit*, two lines added to the script). For
step 5: the oscillator's phase wraps only at 1, so through-zero FM drives saw and triangle without bound (−2001 after 10
s at a net −100 Hz, as a negative `freq` did at HEAD); `if (phase < 0) phase -= Math.floor(phase)` changes nothing in
[0, 1) but may move the FM bell in its last bits, so it lands with step 5, before the content moves onto `fm`. The
socket of a pitch parameter is not yet drawn in the main input's place (ADR-0003 "Port order" rule 1; the sampler shows
Gate, then Pitch among the sockets): it needs a declaration in ADR-0005's listing (such as `ParamSpec.mainInput`) and no
step's text names it, so step 5 does it with the oscillator, else step 8. A sampler bound to `Note.pitch` outside a
voice plays at MIDI 0 (1/32 speed at root 60) where `frequency` 0 froze it, with step 3's `NO_VOICE` item. For I4: the
comb's tail is declared at the stored pitch, since `nodeTailSeconds` passes stored values (6.7 times short for a bound
comb playing C1); nothing reads it at runtime yet. Kept as *nits*: the sampler's `deriveFrame` redoes the start's floor
and Tune's ratio every frame under any buffer (`route/sampler/pitch` 8.16 µs a block against 3.00 on a constant); the
comb keeps the id `pitch` with a new meaning, as the plan and ADR-0014's table name it; `reference/limits.md` still says
note sync reaches the comb (step 8); no test pins the dropped-wire sentence for the sampler's `freq`; the script's comb
cases at the 20 Hz and 8 kHz clamps measure nothing (the worst case unaffected) and its first sampler line is at the
read's resolution (the increment line decides); the probe's `noinline` pass not run on the sampler's and the comb's
per-frame `exp2`; one older line of `gotchas.md` over 120 columns.
Check (`compare-pitch-nodes.ts 1197fbe`, every line ok): the sampler on `Note.pitch` against `note.frequency>freq` over
128 keys and roots 24, 60 and 96, the increment within 9.6e-5 cent and the speed read within 2.3e-4; at the root 12 of
12 renders and the three hash cases bit for bit, held and on a buffer; the comb's period within 2.75e-4 cent of *note*
mode over 1280 periods (1.2e-12 at whole keys); on a moving pitch (`exp2` per frame) the sampler within 1.4e-4 cent and
the comb 3.1e-4 of the commit before, 7.3e-5 and 4.4e-6 of `2 **` per frame; the oscillator with nothing on `fm` 48 of
48 renders bit for bit, and a constant or moving `fm` equal to the same Hz on `freq` where the sum is exact. A drawn
`Note.pitch` to the sampler's socket is a binding and a dropped one lands on `param:pitch` (`draw-wire.test.ts`,
`wire-drop.test.ts`, `sampler-patch.test.ts`). The harness (load 3.8 to 7.4, not a baseline), µs a block against HEAD:
`node/oscillator` 2.10 (2.09), `node/oscillator/fm` 2.24, `node/sampler` 1.65 (1.83, the per-frame divide gone),
`node/comb` 1.11 (1.14); a moving pitch `modulation/sampler/pitch` ×2.45 to 2.68 and `modulation/comb/pitch` ×3.5 to 3.7
(HEAD's comb offset under a curve the same), `route/sampler/pitch` 8.16 against 3.00 and `route/comb/pitch` 7.81 against
2.27 on a constant. Allocation probe: all 150 node and graph rows 0 (`node/sampler/curve`, `node/comb/curve`,
`node/oscillator/fm` among them); *steal* 79.81, *arrangement* 1.43, *arp* 140.6 to 145.6, *bent* 43.75 to 43.90,
*bent-still* 43.75, the zero rows 0. The reference set 61 of 61 sha256-identical to step 2's (`renders/i3b-step4-gate2/`
against `renders/i3b-step2-after/`); golden 26 failing, step 2's list. Typecheck clean; 4658 unit tests; smoke 271,
audio 36 (every group, `samples` and `pulse` among them). Commit `4d5e6f3`.

Between steps 4 and 5, on the owner's calls (2026-11-17), from step 4's review: step 5 draws the socket of a pitch
parameter in the main input's place, with the field ADR-0005's listing takes for it (step 8 had been the fallback), and
wraps the oscillator's phase below 0 as above 1, so through-zero FM stays within ±1 (it may move the FM bell in its last
bits, listed with step 5's renders). Step 5's text says so.

**Step 5: the oscillator, the filter and the content** (senior; one engineer; two rework rounds, no *blocker*, and the
retake). The oscillator's parameters are `waveform`, `pitch` (0 to 135, default 57, audio rate, `mainInput`) and
`detune`, its only input `fm`; `f = 440 · 2^((pitch − 69)/12 + detune/1200) + fm`, pitch and detune converted together
with `2 **` once per block while neither has a buffer and through the new `exp2At(values, at)` (`fast-math.ts`,
converting in place so no number crosses the call) per frame otherwise, only when they moved; under a buffer the
parameters are taken once per block into lanes (`held.lane`), bit for bit the per-frame read. The phase wraps below 0 as
above 1 in one guarded branch and is always in [0, 1), so through-zero FM stays within ±1 (the owner's call after step
4). The filter's `cutoff` input and `cvAmount` are gone; key tracking reads the `pitch` fact, `2^(keyTrack · (pitch −
60)/12)`, when there is a note; its tail is declared from the stored cutoff and key tracking. `ParamSpec.mainInput`
(ADR-0005's listing) marks the oscillator's, the sampler's and the comb's `pitch`, and `drawnInputs`
(`param-sockets.ts`, used by `node-shape.ts`) draws that socket after the audio inputs and before gate, trigger and `fm`
(ADR-0003 rule 1); `visibleShape` keeps it with Sockets off. The conversion nodes (`math/conversions.ts`) convert a run
that holds one value once and copy it. The rewire table is applied in the DSL (`builder.ts`: `semitones`, `octaves`,
`pitchOfHz`, `semitonesOf`) over both examples, the Starters, the demo, the Factory, the example modules, the default
patch and the harness; *Scale note* ends in a pitch; `shipped-wires.test.ts` sweeps every shipped graph through
`canConnect`. ADR-0003's `fm` sentence (decision 12), ADR-0004's rate rule 2 and Context, ADR-0005 rule 3 and the
`mainInput` row, decisions 194 (the harness feeding rule) and 223 in place, and the node docs follow. From step 3's
list: a same-key mono retrigger keeps the pitch's ramp when its glide is moving or starts where the last render left it
(`glideLeft`, `voice.ts`; tested, failing without it by 1.07 st); the gliding carry tested through `legato()`; the
mid-glide test's margin about 1300 float32 steps; no shipped graph plays a Note-bound pitch outside a voice (a sweep of
76), so `NO_VOICE` is unchanged.
The owner's calls after the review (2026-11-17): the vibrato keeps the table's rule and is checked by its own arithmetic
(the check's text says so); the kicks and *Heart* at +0.6 dB accepted (a routed cutoff is read at each 16-frame
stretch's last frame, where the old input read its first: patched to read the last, the old code matches within 3e-7);
Glass Rain's *Sub* (the Factory *sub*) mono with low priority, keeping the chord's root; *Organ stab* and Low Light's
*Stab* at 16 voices at their old level (a trim to I3a's chord put the held notes and the pattern 6 dB under, and was
reverted); *Rain*, *Wind* and *Riser* legato; Glass Rain's *Pad* at 16 voices; the oscillator's buffered loop and the
conversion nodes' constant run (a file outside the step's text, approved) for the presets' cost. The references were
retaken after the listening check into `docs/measurements/engine-pi-i3b/` (`changed-renders.md` lists the 60 that
changed against I3a: step 2's 26 steals, the cutoff's read point, the voice settings, the last bits), from the
uncommitted tree as I3a's were.
Expectations changed on purpose: about 45 test files moved to the new ports with their assertions; the port and buffer
counts (`executor`, `plan`, the channel tests); `property-rows`, `visible-shape`, `wire-drop` (a signal dropped on an
oscillator lands on `fm`); `modulation.test`'s input cases moved to `audio-rate.test` as routes; the filter tail's "CV
amount 0" case became key tracking 1, and the overflow test drives the cutoff through a buffer; 14 persistence fixtures
rewritten mechanically (nothing now tests that an old-port file loads with a dropped-wire warning); signatures 131 of
272 moved (every graph with a bound or routed oscillator or a routed cutoff, every asset of the two examples through
their modules, 18 Factory revisions; the 16-voice counts signed, mono and legato not, decision 11); channels 44 of 115
graphs in mono buffer counts only; `wire-signatures` pins three route-free graphs' preset signatures computed at
`747cd63`, before routes (`pin-route-free-signatures.ts`), and the examples at this step.
Review: the pitch socket hidden with Sockets off, the `held-notes` audio spec on a port that never existed, the
route-free signature guard lost, the stale decision rows 194 and 223, STATUS and docs (correctness and docs, *should*s,
fixed); the vibrato bound unreachable (DSP and correctness, the call above); the preset cost (performance, *should*, the
buffered loop and the conversions' constant run: presets' geomean against the commit before from 1.059 to 1.002, rows
over 10% from 97 to 43 of 309); the *routed* row's "converted once a block" (correctness, *should*, fixed). Left for
step 8: the frozen guard covers preset signatures only, not a lane's graph signature or an instrument payload (those
pinned at this step's values); `docs/reference/baselines.md`'s I3a links; ADR-0004's Context mixing tenses and naming
the gain's `cv` among the inputs that went; the vibrato comment's missing 1200; no test reaching the phase's `= 0`
branch; the Note's bend doc naming *Frequency* for *Freq*; STATUS's I2 paragraph and decision 194's "no Hz port" loose.
For I4: the filter's and the comb's tails declared from stored values, short under a route or a bound pitch; a routed
cutoff worked out for 128 frames where the filter reads 8 (about 3 µs a block, a sampling stride). Kept: the stab's 16
voices cost ×2.7 in its chord; the routed cutoffs and the rewire's math nodes keep about 43 preset rows over 10% against
the commit before, each from the rewire (notes for the baseline in step 8).
Check (`compare-pitch-oscillator.ts 79a1490`, 11 of 11 ok): the oscillator on `Note.pitch` within 9.6e-5 cent over 128
keys and a 4 s render within 1.000 of the phase that allows; a bend and a glide at renders of 128, 100 and 7 frames, the
increment within 2.57e-9 and its largest step 0.999 of the ramp's slope plus a float32 step; a still pitch converted 0
times per frame over 100 blocks, a moving one 99 times with `2 **` and 12573 through `exp2`; key tracking within
1.33e-7; fixed ratios 4.1e-4 cent, the knob ratio 6.4e-4, the Mallet's bend 2.8e-4, the vibrato 0.0214 within 0.0220; a
cutoff route equal to the CV within 5.6e-8 inside the range, 21 of 21 stretches held at its ends. The musical tests
pass. Allocation probe: all 150 node and graph rows 0; *bent* 43.90 and *bent-still* 43.75 (note events), *steal* 79.81,
*arp* 140.58, *arrangement* 1.43, *Drop* 1160.7; in a fresh process with *bent* first 44.84, *routed* 0 (step 3: 4994
and 12187). The harness against the commit before (load 2.9 to 3.1): scenes geomean about 1.0, none over 10%; presets
geomean 1.002 and 1.006, 43 and 44 of 309 rows over 10% (*stab* held 108 to 111 µs against 82 to 84, *organ-stab* chord
405 against 153 with 16 voices sounding, *basic-synth* pattern 19.2 against 16.0, *riser* per voice 8.6 against 6.5);
`node/oscillator` 1.17 µs (2.0), `route/oscillator/pitch` 5.92 (the frequency row 5.79). Golden before the retake with
exact mode off: 12 failing, each named in `changed-renders.md`; after it 62 of 62 exact, `render-references.ts --verify`
61 of 61. Typecheck clean; 4680 unit tests; smoke 271, audio 36. Commit `7d87cc2`.

**Step 6: lanes** (senior; one engineer; two rework rounds, no *blocker*). `src/core/instrument/lanes.ts` holds the
lanes: lane 0 is the centre, or the first right of it for an even count, then left before right outwards; positions
spread evenly over −1 to 1 are the `lane` fact; a lane's detune is `position × detune / 100` semitones (exactly 0 for a
centre lane); its level is its weight (1 for the centre lane or pair, `blend` for the others) over the root of the sum
of the squared weights, through one element-form `levelsInto` the engine and the tests share. The `BufferPool` takes a
`'lanes'` region, each voice's lane stages followed by its sum region (one lane is the old layout, byte for byte);
`instantiateStage(…, voice, lane)` puts a stage in copy `voice × lanes + lane` with `voiceSalt = slot + 64 × lane` and
`NodeSetup.lane`; automation and every set reach every lane; lane 0 is what the `newest` boundaries, the readouts, the
effective values and the no-audio-path check read. Each lane has its own facts, its `RANDOM` from the note's number and
the lane's index; start, legato, release, reset, the steal, the fade, the silence check and the steal's peak cover every
lane, the last three reading the sum. With more than one lane each voice adds its lanes into a `LaneSum` per distinct
buffer a sink or `sum` boundary reads: at spread 0 at the stage's width, above it at two channels on
`balanceGains(position × spread)` (a stage wider than stereo by level only), `PlanSettings.voiceWidth` and
`ChannelEnds.least` widening the voice sum and the shared nodes behind it. Live `blend` and `spread` ramp the lane gains
over 10 ms (the engineer's call, as a mixer level under ADR-0004 rule 4), a live detune reaches each lane through the
128-frame pitch ramp, and `Lanes.configure` does only what a set changed, in element form. An oscillator starts and
resets at `lanePhase(lane)` (`dsp/random.ts`, seed 127147: 0 for lane 0, the eight phases at least 0.074 of a cycle
apart, the first N starting the fundamental at 0.93 to 1.28 × √N); it is a fraction of a cycle, so oscillators at one
frequency keep their relation and a stack at another ratio does not (the Design's sentence corrected).
`NodeDefinition.unisonScope` is declared and set on no node. A spread change across 0 rebuilds only with more than one
lane (with one the new instrument was identical and the cut was for nothing; the Design's sentence says so now).
ADR-0007 rule 3 takes the width sentence and `blend`'s meaning beside 1/√N, rule 5 the cap; ADR-0015 rule 6 decision 7's
words; ADR-0005's listing `lane`, the salt and `unisonScope`. The oscillator's `private phase` gained an initializer (it
boxed every store, about 1 µs a voice a block).
The cap of 128 copies is confirmed: a build is linear at about 45 to 50 µs and 65 to 85 KB a copy, so lowering it
removes no cliff. At the cap a rebuild takes 6.3 to 7.2 ms, about 2.6 blocks on the audio thread, until I4's sliced
builds (ADR-0010), and an instrument holds about 3 MB of arrays and 9 MB of heap.
Expectations changed on purpose: the presets runner's reference ids gain `flagship-4-lanes` and `flagship-8-lanes`;
every `NodeSetup` literal gains `lane: 0`; the `held-notes` case of a one-lane spread change to 0 moved from "rebuilds"
to "live". Review: a live set allocated about 84 B a call, one lane included (performance, *should*, rewritten in
element form: one lane 16 B as at HEAD, and a new probe row *unison-sets*); the one-lane rebuild on spread (DSP,
*should*, fixed); the random test passing with `random` from the slot (correctness, *should*, 16 notes on 8 against 32
voices with the slots asserted different); the lane-phase comments overclaiming (DSP, *should*, corrected);
`configure`'s change paths unpinned and the level formula in two copies (correctness, *should*s of round 2, tested, each
failing under its mutant, and one copy); ADR-0007 rule 3's 1/√N and width sentences without `blend` and the lane
condition, a round tag in `verification.md`, a comment on lane 0's detune (docs and correctness, *should*s and *nits*,
done). For the owner, from the DSP review: with more than one lane a spread change across 0 rebuilds, which cuts the
held notes in one sample and, on a mono patch, the insert graph's tails (`matchFx`), as decision 8 accepts, until I4's
swaps fade; with an even count lane 0 is detuned by `detune / (N − 1)`, so a shared node read from the `newest` voice (a
shared oscillator, a key-tracked shared filter) is that sharp (the Design's choice of lane 0). For I5: a per-lane time
offset in place of a phase fraction, so a stack at another ratio keeps its relation. Kept as *nits*: at detune 0 random
lane phases sum a fixed comb in the harmonics, not √N (h7 at three lanes −22 dB); a gate-only patch clicks at its first
note's onset on lanes other than 0 (both in `lanes.ts`'s header); step 2's steal criterion (−60 dBFS absolute) is −59.5
to −59.9 with lanes, −42.5 to −42.9 dB under the voice's peak as with one; *unison-sets* reads 7.02 B a block beyond its
note events, about 37 B a set (16 of them the pool's `configure`, as at HEAD), unoptimised on a rare path; `LaneSum.sum`
zero-fills before adding the first lane; the `cpu-build` harness header names decision 6.
Check: one lane bit for bit (golden 62 of 62 exact against step 5's references; a one-lane `{ count, unison }`
instrument sample-identical to the numeric build, and to HEAD over 40 notes with steals at blocks of 128 and 100/28/7);
N lanes at detune 0, spread 0 and equal phases within N·2⁻²³ of √N times one lane for 2 to 8; the positions, detunes and
`lane` values for 1 to 8 lanes; `blend` 0 bit-identical to one lane at 3, 5 and 7 lanes, an even count's centre pair at
1/√2; spread 0 keeping one channel, above it the channels at the lanes' `balanceGains`, a hard-spread pair of
`Note.lane` at −1 and 1; a spread change across 0 rebuilding and one on the same side not; lane phases equal in two
builds and distinct; lane `random` identical with 8 and 32 voices and four values a note; release and reset covering
every lane; the cap in the sanitizer and the editor (32 × 8 becomes 16). The harness (load about 4): the flagship per
voice 12.1 µs at one lane (HEAD 12.1 to 13.3), 47 at 4 lanes, 94 at 8; held 19.5, 56.3 and 106.5; chord 52.3, 193 and
380; scenes and presets against HEAD within ±2%, no preset row over 10% on the mean of two runs; build `8×1` 0.9 ms,
`32×1` 2.3, `32×4` (136 copies) 6.3 to 6.9, `16×8` (144) 6.4 to 7.2, `32×8` 11.0 to 12.1. Allocation probe: all 150 node
and graph rows 0; *unison* 43.75 B a block (*bent-still*'s note events), *unison-sets* 50.77; *steal* 80.15 (HEAD 79.81,
its sites the clip launcher's events and a sort; alone 81.46 against 82.28), the other scenes as at step 5. Typecheck
clean; 4704 unit tests; smoke 271, audio 36. Commit `58d7ed3`.

**Step 7: tuning** (junior; one engineer; two rework rounds, one *blocker*). `src/core/tuning/` parses `.scl` (cents and
ratios; a value that is not finite refused) and `.kbm` (size, first and last key, middle key, reference key and
frequency, formal octave degree, the degree list with `x`; entries left out at the end are unmapped and lines past the
size ignored; a size of 0 walks the scale's degrees with its own last degree as the period, and an octave degree of 0
means the last degree at any size) and builds a 128-entry table in note numbers (69 = 440 Hz) with NaN for an unmapped
key. A bare `.scl` puts key 60 at degree 0, pitch 60 (Scala's default, 261.6256 Hz); a reference frequency is a shift of
`12 · log2(f / 440)`; 12-TET at 440 is the identity exactly. A key whose pitch is not finite or outside −240 to 375
semitones is unmapped; the file is refused only when the reference key overflows or lies outside that range.
`Project.tunings` (at most 64, texts at most 65536 characters, 1024 degrees), `Project.tuning` and
`InstrumentTrack.tuning` are optional under the current version, as `voices` was: absent means 12-TET at 440, a track's
absent the project's; `sanitize-tunings.ts` drops an invalid choice (`a4` outside 400 to 480 Hz, a file the project
doesn't hold) or a file that doesn't parse with a warning, and the setters (`tuning-edit.ts`) refuse the same choices.
`diffProject` sends `track/setTuning` with a track's resolved table (and `track/add.tuning`), and `tuning/setFile` with
a file's `TuningData` (`table`, `keys`, `steps`) built off the audio thread; `TrackRuntime` keeps the table across
rebuilds, `setTuneTable` copies it in place. The pool takes the note's number, then plays nothing for an unmapped key
(ADR-0003: tuning changes only what a key sounds like); its note-off finds nothing; sounding notes keep their pitch. The
*Tuning* node (`tuning`, mono, `in` and `out` carrying pitch, `mode` keys or snap, a typed `tuningId` setting with a
picker beside the sampler's, `usesTuning`, `DspNode.setTuning`) reads its file per block through `SampleLookup.tunings`:
*keys* reads the key line with holes filled between the nearest mapped keys and a semitone a key past the ends, *snap*
the nearest step, the lower on a tie, 0 to 135 with no file; a non-finite input holds the last output. Choosing another
file is structural, as `trackId` is; a file's content edit is heard at once. ADR-0005's listing takes `usesTuning`,
`setTuning` and `samples.tunings`.
Expectations changed on purpose (all in the step's own tests): the note after an unmapped key takes the next number; the
`.kbm` refusals of a short or long mapping and of an octave degree of 0 became their readings; the refusal of a table
past the range became unmapped keys. Review: a cents line overflowing to Infinity reached the engine as NaN and
−Infinity (correctness, *blocker*, refused and bounded, then the reference's overflow too in round 2); the note number
skipped for an unmapped key, the `.kbm` size 0 and octave degree 0, trailing entries, a bare `.scl`'s reference, a hole
in keys mode stepping by up to 15.7 st, the steps built on the audio thread, ADR-0005's listing, the setters
(correctness, DSP and performance, *should*s, fixed and tested); the size-0 test pinning nothing (fixed, failing under
its mutant). Left for step 8: the store actions for the dialog (`setProjectTuning`, `setTrackTuning`, `importTuning`,
`removeTuning`); ADR-0003's "Pitch" and ADR-0007 rule 6 on the table and unmapped keys, the engine command list, the
node list, the project format's fields, `common-changes.md`'s recipe for an optional field. Kept: a preset recall and
the signatures don't hold a node's `tuningId` (the `trackId` precedent), so a recall leaves the node on its file and a
library item plays 12-TET in another project; a key held in a mono stack that a retune unmapped comes back at its own
12-TET pitch; keys outside a `.kbm`'s first and last are silent where Scala's words ("to retune") may mean untuned; a
dangling `tuningId` after a file's removal plays 12-TET.
Check: the parser on 5-limit just intonation, 24-TET and quarter-comma meantone within 1e-9 cent of their definitions
over every key (a reviewer: 1.1e-13, 0 and 4.6e-6 against meanquar.scl's 5-decimal cents), and malformed `.scl` and
`.kbm` files refused with a message naming the line; a `.kbm` with a reference key, a mapping size and unmapped keys
against a closed form within 1.7e-12 cent; 12-TET at 432 Hz exactly the identity plus `12 · log2(432/440)`; a track's
415 beating the project's 432 in the resolution, `diffProject` and the engine; a change heard from the next note while
the sounding one keeps its pitch, a table change mid-glide keeping the glide's target; the node in both modes, blocks of
128, 7 and 1 identical; 8 against 32 voices identical. Allocation probe: `node/tuning` 0 (0.98 µs a block), every node
and graph row 0, the scenes as at step 6. Golden 62 of 62 exact. Typecheck clean; 4784 unit tests; smoke 271, audio 36.
Commit `6e2983b`.

**Step 8: the UI, the docs, the baselines** (junior; two engineers in parallel, the UI in the main checkout and the
docs in a worktree, merged before the gate with no shared file; two rework rounds for the UI, one for the docs, no
*blocker*). **UI.** *Voices · N* in the graph editor's toolbar opens a popover (`VoicesPopover.tsx`, `voices-model.ts`):
count, mode, priority (mono and legato), glide (mode, time, unit), unison (lanes, detune, spread, blend) with the count
the cap allows beside the lanes, and the track's tuning (Follow project, 12-TET at the track's reference, a project
file). Every field goes through `setTrackVoices`, which sanitizes, and shows what came back (32 at 8 lanes reads 16); a
number commits on Enter, on leaving the field and on a click outside; Escape inside the popover closes it and commits
nothing, and an Escape elsewhere reaches its own view. A pitch row has a unit select (note name with cents, Hz, note
number; `display-units.ts`, per browser under `sfxlab:pitch-unit`, reads and writes guarded); a key row (`midiNote`
with `step: 1`: the sampler's root, *Range split*'s keys) is never shown or typed in Hz (ADR-0003). The phase formatter
(0 to 1, degrees, `sfxlab:phase-unit`) is in with its test and offered by no row. Wires take the six `--signal-*`
tokens from what their source carries (`carriesClass`: audio, pitch, gate and trigger, the modulation meanings, `value`
as control, notes), a route in `--signal-mod`; `.noteWire` and `.controlWire` keep their dashes and take the colour.
The store has `setProjectTuning`, `setTrackTuning`, `importTuning` and `removeTuning` through the core's setters, one
undo step each; `setTrackVoices` and `setProjectTuning` are no edit when the result equals what the track or project
holds (an absent project tuning counting as 12-TET at 440). *Project tuning…* (`TuningDialog.tsx`, `tuning-model.ts`)
opens from the File menu and the palette (there is no Project menu; the menu test's labels moved by the entry and a
separator): the reference pitch, file import with the parser's refusal shown, removal. The Note node's 11 outputs fit.
**Docs.** `graphs-and-nodes.md` (the voice layer, the Note node's facts, pitch and tuning), `mixing-and-routing.md`
(unison's width), `midi.md`, `control-nodes-and-panels.md` (the popover, the units, the wire colours, the *Tuning*
node), `workbench.md`, the guide, `common-changes.md` (a pitched node; an optional field under the current version),
`limits.md`, `formats-and-versions.md`, `verification.md` (the new specs; comparing with the commit before and its
scripts), `gotchas.md`, ADR-0003 ("Pitch" on the table, the wire colours), ADR-0004's Context, ADR-0007 rules 4 and 6,
decisions 152 and 194, STATUS's I2 paragraph, BACKLOG X14 rewritten and X20 to X22 for what the steps left (the tails
from stored values and the routed cutoff's stride, I4; the glide's shape following the render splits, I4; the lane,
tuning and sampler items). From the earlier steps' lists: the oscillator's `phase >= 1` branch tested (two tests, at
1e30 Hz and at 48 kHz, each failing with the branch taken out of either loop), the frozen signature guard extended to
three lane graph signatures and three instrument payloads, the vibrato comment, the Note's docs. The ADR check: rows 6,
7, 8, 12, 14, 15 and 16 each read as decided (ADR-0007 rules 3 and 5, ADR-0015 rule 6, ADR-0003's `fm`, ADR-0004 rules
5 and 8, ADR-0012 rule 1). Left for the owner at the landing: ADR-0007's and ADR-0003's Contexts describe the state
before I3b.
Review: the popover's Escape swallowed every Escape in the app and committed a typed field; Hz on key rows stored a
fractional key; a sanitized-back commit pushed an empty undo step; the key-row path untested (correctness, *should*s,
fixed, each test failing with its fix taken out); a typed number dropped by an outside click, the 12-TET label, the
storage keys' names (*nits*, done); the *Tuning* node in the math nodes' sentence, X14 stale, the ledger's open items
not in BACKLOG, an undated measurement, the glide described as a constant rate, the oscillator test's phase assertion
blind at 128 frames and its triangle cases passing without the branch (docs and DSP, *should*s, fixed); the gate's
first frame, lane order, the comb's conversion, the memory figures and smaller wording (*nits*, done); the uncaused
preset rows counted 29 where they are 30 to 43, and step 7's pattern rows at 1.050 in one run (performance, *should*s:
recounted; step 7 against step 6 A B A B reads 1.002 on the pattern rows, run-to-run 0.3 to 0.6%, so noise). Kept:
"Project tuning…" lives under File; moving the project from a file back to 12-TET forgets an earlier reference;
`automation/oscillator/constant` 1.92 to 2.06 µs, cause unknown, under the bar.
**Baselines** (`docs/measurements/engine-pi-i3b/final/`, `reference/baselines.md` "Engine PI, I3b"): ten runs, the
1-minute load 3.1 to 4.8 before each. Scenes: none more than 10% slower than I3a, geomean 1.033 (Low Light *4-hook*
1.080 and *5-break* 1.068, step 2's two, measured quietly as it asked). **Presets: 93 of 309 rows more than 10% slower
than I3a, geomean 1.066** (15 faster, the legato presets' chords); by step, from the runner at each commit (I3a's code
reproducing its baseline at 0.999): 8 rows the 16-voice *stab* and *organ-stab* (1.37 to 2.71, the owner's call), 42
with a step of 1.10 or more whose cause the ledger records (32 step 5's rewire, 10 step 3's Note node), and **43 (30 at
1.08 or below) that add up from steps 2, 3, 5 and 6 with no recorded cause** of their own. Nodes 0.989 (`note` 0.091 to
0.243 µs, step 3; `oscillator` 1.18 against 1.98, `filter` 0.48 against 0.91, `tuning` 0.57). The modulated parameter
1.005 over 308 rows; the oscillator's pitch 1.21 µs constant, 2.29 under a curve, 6.05 under a route;
`automation/oscillator/automated` 2.70 to 3.25, the per-frame conversion by design. Unison: the flagship voice 11.6,
45.5 and 90.1 µs at 1, 4 and 8 lanes. Build at the cap: 32 × 4 6.62 ms and 12.1 MB, 16 × 8 6.79 ms and 9.5 MB.
Allocation: all 148 node and 3 graph rows 0; *no-notes*, *count-in*, *routed*, *sets*, *newest*, *telemetry* 0; *bent*
43.90, *bent-still* 43.75, *unison* 43.75, every site the clip launcher's note scheduling; *steal* 80.08 (I3a 79.64,
inside the probe's 1 B tolerance), *Drop* 1160.7, *arrangement* 1.43 (96.4), *session-audio* 0 (32), *arp* 140.58
rebaselined. Check: typecheck clean; 4811 unit tests; golden 62 of 62 exact; `render-references.ts --verify` 61 of 61
against step 5's manifest; smoke 278 (the popover, the unit switch, a pitch wire's colour, the tuning dialog, a key row
without Hz, Escape and the outside click among them), audio 36; link check 154 files. The owner accepted the 43 uncaused rows on 2026-11-17, in the landing session, with the note in `reference/baselines.md` and X23 to profile them in I4. Commit `5a532da`.
