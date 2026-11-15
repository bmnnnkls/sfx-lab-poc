---
status: active
date: 2026-11-07
note: "Iteration 3b of the engine PI (BACKLOG X1): voices, pitch and tuning. An outline, reviewed on 2026-11-15; the full plan is written when I3a lands."
---
# Plan: engine PI, I3b, voices, pitch and tuning

Builds [ADR-0007](../decisions/adr/0007-voice-architecture.md) (voice settings, modes, glide, unison, stealing,
per-voice facts), the pitch and tuning rules of [ADR-0003](../decisions/adr/0003-signal-conventions.md), and the
note-on counter of [ADR-0012](../decisions/adr/0012-determinism.md). The second half of the report's I3. The voice
settings and tuning UI are not specified: a coarse proposal is below, refined in the UI review.

## Goal

* `voices` is a `VoiceSettings` object (count up to 32, mode, priority, glide, unison), carried by presets, library
  items and *Duplicate*, sanitized, sent as `track/setVoices`.
* Poly, mono and legato modes with last, low or high priority; glide in the pitch domain, by time or per octave,
  always or legato only; unison as lanes inside a voice (1 to 8, detune, spread, blend), the stage run per lane, with
  a fast-path hook; stealing the quietest released voice first, then the oldest held with the extremes protected, with
  a 3 ms fade in one of two spare voices and `reset()` on a poly steal. Voices × lanes is capped (decision 6): the
  full setting, 32 voices of 8 lanes, is 256 copies of the voice stage, and at I2's 13.1 µs for the flagship voice
  that is 3.4 ms of a 2.67 ms block.
* `VoiceState` holds `note`, `pitch`, `gate`, `velocity`, `pressure`, `bend`, `slide`, `random`, `lane`, `age`; the
  Note node outputs them (`frequency` too); per-note randomness and lane phases come from the note-on counter, reset
  at transport start. Its numeric facts live in one typed array per lane (decision 9), so every node reads them alike:
  I1 step 9 left the Note node reading voice objects of several shapes, which V8 boxes (32 bytes per held voice under
  a bent wheel), rather than add an array beside the fields.
* Pitch is a note number: the oscillator, sampler and comb get a `pitch` parameter (audio-rate, bound to `Note.pitch`),
  the oscillator loses `frequency`, `pitchAmount` and its `freq` and `pitch` inputs, the filter loses `cvAmount` and
  its `cutoff` input and gets key tracking as a pitch amount around C4; display units for pitch and phase; wire colours
  by meaning.
* `Note.pitch` moves inside a block where the bend or a glide does: an audio-rate parameter reads its source per
  frame without a ramp (ADR-0004), so a pitch written as one constant per block would step the oscillator every block.
  The lfo's random shape draws from the voice's salt and the note-on counter (I1 left it on its own generator, ADR-0012
  rule 2).
* Project and track tuning (12-TET at a reference pitch, or a Scala table with a keyboard mapping) applied at note-on;
  the *Tuning* node for in-patch cases.
* The examples' pitch wiring is rewired in the DSL (`note.pitch>osc.pitch`, the ratio chains through *Ratio →
  semitones*), since the old inputs are gone; the full rebuild (routes, the waveshaper) stays I6's.

Exit criteria: O2's measures (mono, legato and glide; unison 1 to 8 with spread; stealing without a click above
−60 dBFS; 32 voices); determinism with 8 against 32 voices (identical per-note random values); the conversion rule's
cost visible in the harness (ADR-0005 rule 7); the harness's unison rows (the flagship voice at 1, 4 and 8 lanes); the
build time and the memory of an instrument at the cap, measured and written into `reference/baselines.md`; the
allocation probe's bent-wheel row at 0.

## Inventory (to complete when I3a lands)

`voice-pool.ts` (`allocate`, `clock`, `noteOff` by identity), `voice.ts` (`VoiceState`, `bentFrequencyAt`, the peak and
silence detection), `instrument.ts` (the pool and the voice stages), `project/edit.ts` (`MAX_VOICES`, `setTrackVoices`),
`persistence/sanitize-project.ts` (the clamp), `preset/types.ts` and the library items (`voices: number`),
`track-duplicate.ts`, `commands.ts` (`track/setVoices`), the Note node (`note.node.ts`), the oscillator, sampler,
comb and filter nodes, `math/midi.ts` (the conversion nodes) and `math/conversions.ts` (*Ratio → semitones*),
`voice-seed.test.ts`, `midi/expression.ts` (bend range, pressure, CC74), the examples' pitch wiring
(`tech-house/synths.ts`, `generative/modules.ts`, `factory/starters.ts`, the demo project), the property editor's
unit display (`ParamRow.tsx`, `NumberField.tsx`), `WireLayer.tsx` for colours. From I3a, once it lands: the voice →
shared boundaries and `voiceSum` at N channels, `balanceGains` (`dsp/layout.ts`), `NodeSetup.channel`, the sampler as
a stereo source, and how many of the reference renders hold a steal.

## Design

* **Settings.** `VoiceSettings` as ADR-0007 rule 1; `voices.count` where the number was; defaults poly, last, glide
  off, one lane. The sanitizer and the editor keep `count × lanes` within the cap by lowering the count (decision 6).
* **The pool.** A held-note stack per instrument for mono and legato; the steal order with the two spares and the
  3 ms fade; `reset()` on poly steals; the note-on counter (`clock`) reset by `transport/play` and at the bounce's
  start, with simultaneous note-ons in clip order then pitch.
* **Lanes.** The plan compiles the voice stage once per lane (voices × lanes instances from the pool); per lane a
  detune offset on a curve, a seeded phase, `lane` in −1..1 and its own `random`, and its own slots of the facts'
  array (decision 9); the sum at 1/√N through the balance curve (I3a's `balanceGains`, each lane at `lane · spread`)
  into the voice's channels. The voice's width (decision 8): at `spread` 0 the sum keeps the stage's width, so a mono
  patch with unison stays mono; above 0 it is at least stereo, a mono lane placed and a stereo lane balanced; a stage
  wider than stereo is summed without spread. Crossing 0 changes the width, so it rebuilds (ADR-0010); a move above 0
  only changes the gains. A `unisonScope` hook on oscillators that can take lanes internally, unused.
* **Pitch.** The voice computes `pitch = tune(note) + glide + bend` per lane, the lane's detune added: one constant
  for the block when neither the glide nor the bend moves in it, and a per-frame ramp from the block's first value to
  its last when one does, written by the voice into the buffer `Note.pitch` hands out (a constant per block would
  step the oscillator at every block edge, the Goal's point). `tune` is the seam the tuning step fills: until then
  12-TET at 440 Hz. Nodes read `pitch` with ADR-0005 rule 7's conversion. The oscillator's `pitch` parameter is
  `rate: 'audio'`; the DSL binds `Note.pitch` to it; the patcher's default wiring for a new oscillator does the same.
* **Tuning.** `Project.tuning` and `Track.tuning` (`{ kind: '12tet', a4 }` or `{ kind: 'scala', scl, kbm? }`), a
  `.scl` and `.kbm` parser in `core/tuning/`, a `TuningTable` of 128 pitches built when the setting changes, one
  lookup per note-on. The *Tuning* node with a typed `setTuning` and a picker, mapping keys or snapping pitches.
* **Coarse UI proposal.** Voice settings in the instrument header's popover: count, mode, priority, glide (mode, time,
  unit), unison (lanes, detune, spread, blend). Tuning in project settings (reference pitch; import a Scala file) and
  per track (Follow project, 12-TET, a file). The property editor's unit menu on pitch and phase rows (Hz, note, cents;
  degrees). Wire colours from the tokens. Refined in the UI review.

## Steps (sketch)

1. `VoiceSettings` through the model, sanitizing, presets, library, Duplicate, the command.
2. The pool: modes, priority, the stack, the steal order, spares, fades, resets; the note-on counter and the seed
   tests.
3. `VoiceState` in its typed array, the Note node's outputs, per-voice expression slots.
4. Pitch: the `pitch` parameters, the conversions, the `tune` seam, the ramp inside a block, the CV inputs removed, key
   tracking, the examples rewired; a listening check and a retake of the references.
5. Lanes: compile per lane, detune, spread and the voice's width, blend, the cap, the fast-path hook; the determinism
   test with 8 and 32 voices; the unison rows, the build time and the memory at the cap.
6. Tuning: types, parser, table, note-on lookup behind the seam, the *Tuning* node. The step to defer if time runs
   short (decision 10).
7. Display units, wire colours, the settings UI; docs; baselines; the references retaken after a listening check.

The full plan says, per step, which renders stay exact, as I3a's does. Expected: all of them through step 1; step 2
changes the renders that hold a steal (the new order, the fade, `reset()`); step 3 none; step 4 every pitched render,
since the pitch goes through the conversion, so the references are retaken there and steps 5 to 7 have an exact
baseline again; step 5 none at one lane; step 6 none at 12-TET and 440 Hz.

## Behavior changes

Mono, legato, glide and unison exist; stealing fades; voices up to 32, fewer with many lanes (the cap); the
oscillator, sampler and comb are pitched
by note number and lose their Hz inputs; the filter's CV input is gone; tuning can be changed per project and track.

## Verification

The exit criteria above; the golden harness after step 7; the examples' musical tests (the kick's identical hits,
the arp waking, the scale checks) still pass after the rewire; the MIDI audio specs (bend reaches `pitch` through the
voice); `voice-seed.test.ts` on the counter; a bend and a glide across a block edge without a step in the oscillator's
phase increment (a measured discontinuity); the preset gate's CPU line read with lanes (decision 7).

## Decisions to sign off (open until the full plan)

Rows 6 to 10 come from the review on 2026-11-15. Rows 6 to 8 each change a sentence of an ADR when they are signed
off, named in the row.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | The unison detune curve | Lanes spread symmetrically with the centre lane undetuned for odd counts; detune in cents to the outermost lane | Equal steps including the centre |
| 2 | `.kbm` support | Full keyboard mappings (reference key, mapping size, the degree list) | Reference pitch only |
| 3 | Glide's `perOctave` unit | Seconds per octave, as ADR-0007 says | Semitones per second |
| 4 | Where the examples' pitch rewire lives | Here (the inputs are gone), with the full rebuild in I6 | Keep the old inputs as a twin until I6 (against ADR-0014) |
| 5 | The *Tuning* node's table source | The project's tuning files, chosen in a picker like the sampler's | Its own file import |
| 6 | A cap on voices × lanes | `count × lanes` at most 128 copies of the voice stage (32 voices up to 4 lanes, 16 at 8), the spares' copies on top; the sanitizer and the editor lower the count. The figure is provisional: step 5 measures the build time and the memory at the cap and the full plan confirms or lowers it. ADR-0007 rule 5 ("unison lanes don't count") gains the cap | No cap: 256 copies and two spares' 16, a full flagship instrument at 3.4 ms of a 2.67 ms block, and every structural edit rebuilding them all. Or 64 copies (32 voices at 2 lanes, 8 at 8) |
| 7 | ADR-0015's "40 µs per voice" with unison | The voice with all of the preset's lanes, which is how ADR-0007's "the preset gate keeps presets honest" reads: a voice of the flagship's weight (13.1 µs) fits three lanes, a light one eight. ADR-0015 rule 6's CPU line gains the words | Per lane: a preset of 8 lanes could cost 320 µs a voice and pass |
| 8 | A voice's width with unison | It follows `spread`: at 0 the lanes' sum keeps the stage's width (a mono patch stays mono, ADR-0006 rule 6), above 0 it is at least stereo; crossing 0 rebuilds. ADR-0007 rule 3 gains the sentence | Stereo whenever there is more than one lane: no rebuild on the spread knob, and everything after a unison voice at `spread` 0 runs twice for identical channels |
| 9 | `VoiceState`'s numeric facts | One typed array of doubles per lane, each fact at a fixed index, written by the voice and read by the Note node: every read has one shape, and the probe's bent-wheel row goes to 0 | Fields on the voice object as now, the boxed reads accepted (I1 step 9's choice), more of them with ten facts and lanes |
| 10 | What I3b defers if time runs short | Step 6: the Scala and `.kbm` parser, track tuning and the *Tuning* node move to a plan of their own after I6. Step 4's `tune` seam stays, with the project's reference pitch if that is cheap; nothing else in I3b depends on the rest | All of it in I3b, whatever it takes |

## Changes made while implementing

(none yet)
