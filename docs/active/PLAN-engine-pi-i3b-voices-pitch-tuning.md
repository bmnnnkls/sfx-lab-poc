---
status: active
date: 2026-11-07
note: "Iteration 3b of the engine PI (BACKLOG X1): voices, pitch and tuning. An outline; the full plan is written when I3a lands."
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
  a 3 ms fade in one of two spare voices and `reset()` on a poly steal.
* `VoiceState` holds `note`, `pitch`, `gate`, `velocity`, `pressure`, `bend`, `slide`, `random`, `lane`, `age`; the
  Note node outputs them (`frequency` too); per-note randomness and lane phases come from the note-on counter, reset
  at transport start. To decide with it: whether `VoiceState`'s numeric fields live in one typed array by design, so
  every node reads them alike (I1 step 9 left a few bytes a block in the Note node's reads from voice objects of several
  shapes, which V8 boxes, rather than add an array beside the fields; the owner's call).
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
cost visible in the harness (ADR-0005 rule 7).

## Inventory (to complete when I3a lands)

`voice-pool.ts` (`allocate`, `clock`, `noteOff` by identity), `voice.ts` (`VoiceState`, `bentFrequencyAt`, the peak and
silence detection), `instrument.ts` (the pool and the voice stages), `project/edit.ts` (`MAX_VOICES`, `setTrackVoices`),
`persistence/sanitize-project.ts` (the clamp), `preset/types.ts` and the library items (`voices: number`),
`track-duplicate.ts`, `commands.ts` (`track/setVoices`), the Note node (`note.node.ts`), the oscillator, sampler,
comb and filter nodes, `math/midi.ts` (the conversion nodes) and `math/conversions.ts` (*Ratio → semitones*),
`voice-seed.test.ts`, `midi/expression.ts` (bend range, pressure, CC74), the examples' pitch wiring
(`tech-house/synths.ts`, `generative/modules.ts`, `factory/starters.ts`, the demo project), the property editor's
unit display (`ParamRow.tsx`, `NumberField.tsx`), `WireLayer.tsx` for colours.

## Design

* **Settings.** `VoiceSettings` as ADR-0007 rule 1; `voices.count` where the number was; defaults poly, last, glide
  off, one lane.
* **The pool.** A held-note stack per instrument for mono and legato; the steal order with the two spares and the
  3 ms fade; `reset()` on poly steals; the note-on counter (`clock`) reset by `transport/play` and at the bounce's
  start, with simultaneous note-ons in clip order then pitch.
* **Lanes.** The plan compiles the voice stage once per lane (voices × lanes instances from the pool); per lane a
  detune offset on a curve, a seeded phase, `lane` in −1..1 and its own `random`; the sum at 1/√N through the balance
  curve into the voice's channels (I3a). A `unisonScope` hook on oscillators that can take lanes internally, unused.
* **Pitch.** The voice computes `pitch = tune(note) + glide + bend` at note-on and per block while gliding; nodes read
  `pitch` with ADR-0005 rule 7's conversion. The oscillator's `pitch` parameter is `rate: 'audio'`; the DSL binds
  `Note.pitch` to it; the patcher's default wiring for a new oscillator does the same.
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
3. `VoiceState`, the Note node's outputs, per-voice expression slots.
4. Pitch: the `pitch` parameters, the conversions, the CV inputs removed, key tracking, the examples rewired.
5. Lanes: compile per lane, detune, spread, blend, the fast-path hook; the determinism test with 8 and 32 voices.
6. Tuning: types, parser, table, note-on lookup, the *Tuning* node.
7. Display units, wire colours, the settings UI; docs; baselines; the references retaken after a listening check.

## Behavior changes

Mono, legato, glide and unison exist; stealing fades; voices up to 32; the oscillator, sampler and comb are pitched
by note number and lose their Hz inputs; the filter's CV input is gone; tuning can be changed per project and track.

## Verification

The exit criteria above; the golden harness after step 7; the examples' musical tests (the kick's identical hits,
the arp waking, the scale checks) still pass after the rewire; the MIDI audio specs (bend reaches `pitch` through the
voice); `voice-seed.test.ts` on the counter.

## Decisions to sign off (open until the full plan)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | The unison detune curve | Lanes spread symmetrically with the centre lane undetuned for odd counts; detune in cents to the outermost lane | Equal steps including the centre |
| 2 | `.kbm` support | Full keyboard mappings (reference key, mapping size, the degree list) | Reference pitch only |
| 3 | Glide's `perOctave` unit | Seconds per octave, as ADR-0007 says | Semitones per second |
| 4 | Where the examples' pitch rewire lives | Here (the inputs are gone), with the full rebuild in I6 | Keep the old inputs as a twin until I6 (against ADR-0014) |
| 5 | The *Tuning* node's table source | The project's tuning files, chosen in a picker like the sampler's | Its own file import |

## Changes made while implementing

(none yet)
