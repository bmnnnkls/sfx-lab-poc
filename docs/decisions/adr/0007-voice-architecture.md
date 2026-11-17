---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0007: Voice architecture: modes, unison, glide, stealing, per-voice facts

## Context

What the voice layer does today (`src/core/instrument/voice-pool.ts`, `voice.ts`):

* **Allocation.** Up to 16 voices per track (`MAX_VOICES` in `src/core/project/edit.ts`, clamped by
  `persistence/sanitize-project.ts`). A new note takes a free voice; otherwise it steals the oldest one that is
  releasing, else the oldest (`VoicePool.allocate` sorts a copy of the voices to do it).
* **`voices` is a number** on the track, carried by instrument presets and library items (`src/core/preset/types.ts`).
* **Stealing is a hard cut.** The stolen voice's state carries on into the new note: its envelope retriggers from its
  current level, and its filter keeps its state.
* **There is no mono mode, legato, glide, note priority or unison** ([limits](../../reference/limits.md)).
* **A voice knows little.** `VoiceState` holds frequency, gate, velocity, a trigger counter, and the track's pressure
  and bend. It doesn't know its key, a random value of its own, or its unison lane. Note-offs carry no velocity, in the
  engine or in clips.
* **Expression is per track** (`TrackExpression`). The wheel and pressure bend every voice alike, so MPE is impossible
  (BACKLOG D2).

These are table stakes for a flagship, and the flagship's voice-core contract (ADR-0003) depends on them.

## Decision

1. **Voice settings per instrument.** `voices` becomes one object, carried everywhere the number is today
   (instrument presets, library items, *Duplicate*):

   ```ts
   interface VoiceSettings {
     count: number                                   // 1..32
     mode: 'poly' | 'mono' | 'legato'
     priority: 'last' | 'low' | 'high'               // mono and legato
     glide: { mode: 'off' | 'always' | 'legato'; time: number; unit: 'seconds' | 'perOctave' }
     unison: { lanes: number; detune: number; spread: number; blend: number }  // 1..8 lanes; cents; 0..1; 0..1
   }
   ```

   These are settings, not parameters; movement per lane comes from the Note node's `lane` through routes
   (ADR-0004). `poly` is the default mode; `mono` keeps a held-note stack and retriggers the envelope on every note;
   `legato` is mono without a retrigger while a key is held. Releasing a key returns to the previous held note.
2. **Glide** is a voice-level pitch slew in the pitch domain (ADR-0003). It slews the tuned pitch; the bend is added
   after it. *time* is seconds to reach the target; *perOctave* is seconds per octave. It works in poly mode too: each
   new voice glides from the last played pitch.
3. **Unison is lanes inside a voice**, not extra voices. The voice runs its whole stage **once per lane**, envelopes
   included; lanes differ only by detune (in each lane's `pitch`), phase, `lane` and their own `random`. One note-on,
   release and steal covers all lanes. The lanes' outputs are summed with a gain of 1/√N (at `blend` 1; the outer lanes'
   weight is `blend` against the centre's 1, power-normalized) and spread with the balance curve (ADR-0006).
   * With more than one lane, a voice's width follows `spread`: at 0 the lanes' sum keeps the stage's width, above 0 it
     is at least stereo, and a change of `spread` across 0 is a structural change (ADR-0010). A voice of one lane keeps
     its stage's width whatever the spread.
   * Lane copies cost memory and build time: voices × lanes, at most 128 copies of a voice stage, the spares' on top
     (rule 5). Copies are built for the lane count in use; changing it is a structural change (ADR-0010).
   * A unison-aware oscillator may later handle lanes internally for speed. In the PI that is a hook only; the generic
     per-lane path works for any patch.
4. **Stealing.** In order: a released voice, the quietest first (a voice already measures its peak); otherwise the
   oldest held voice, protecting the lowest and the highest held notes when more than two are held. A stolen voice
   **fades out over 3 ms** in a spare slot while the new note starts; the pool keeps **two** hidden spare voices for
   this, and when neither is free it cuts the voice, which is reset and restarted in place. A stolen voice's state is reset with
   `reset()` (ADR-0005), not inherited. In mono and legato modes a new note keeps the voice and its state.
5. **Voice count** up to 32 (`MAX_VOICES` and the sanitizer; unison lanes don't count, but cost memory, point 3).
   `count × lanes` is at most 128 copies of the voice stage (32 voices up to 4 lanes, 16 at 8), with the spares' copies
   on top; the sanitizer and the editor lower the count to keep it there. Allocation never allocates memory.
6. **Per-voice facts.** The voice holds a `VoiceState` the Note node outputs:

   | Fact | Meaning (ADR-0003) | What it is |
   |---|---|---|
   | `note` | `pitch` | The key, before tuning and bend |
   | `pitch` | `pitch` | The sounding pitch: the key through the track's tuning, glided, then bent |
   | `gate` | `gate` | Held for the note's length; 0 on a note's first frame, a fresh voice's too, and again for one frame when a new note starts in a voice whose gate is high (the `TRIGGER` fact counts note starts) |
   | `velocity` | `unipolar` | 0..1 |
   | `pressure` | `unipolar` | The track's pressure until MPE |
   | `bend` | `bipolar` | The track's wheel until MPE |
   | `slide` | `unipolar` | CC74 per note; the track's CC74 until MPE |
   | `random` | `unipolar` | Rolled at note-on from the note-on counter (ADR-0012) |
   | `lane` | `bipolar` | The unison lane's position, −1..1; 0 without unison |
   | `age` | `value` (seconds) | Since the note started |

   The tuning is a table of 128 pitches, one per key, read at the note-on (ADR-0003 "Pitch"): a note takes its number
   first, a key the table leaves out plays nothing (no voice, no place in a mono stack, and its note-off finds
   nothing), and a change of tuning reaches the next note only.

   `frequency` stays as a Note output (`pitch` in Hz). There is no slot-index output: a voice's slot depends on
   allocation, which ADR-0012 keeps out of the sound; per-voice placement later gets a position of its own.
   Release velocity is deferred: it needs velocity on note-offs in the engine, the MIDI adapter and clips, and nothing
   in the PI needs it.
7. **MPE-ready but not MPE.** `bend`, `pressure` and `slide` are per voice. In this PI they are filled from the
   track's values. MPE (BACKLOG D2) later fills them per note without touching nodes.

## Options considered

* **Unison as extra voices (stacked notes).** Simple, but stealing and polyphony counts get confusing, and spread has
  to be faked by note-on panning.
* **Unison only inside oscillator nodes.** Cheap, but a filter or shaper per lane, which per-voice character relies
  on, becomes impossible.
* **Lanes in the voice, with an optional fast path in oscillators (chosen).**

## Consequences

* Running the stage per lane costs N× for that voice. The preset gate (ADR-0015) keeps presets honest. Later,
  wavetable and VA oscillators may take a fast path, handling lanes internally while the rest of the stage runs once
  (a "unison scope" boundary, designed when it is built).
* The note graph is unaffected. Arpeggiators and chords still send notes.
* Tests: note priority stacks, legato with no retrigger, glide times, no click on a single steal (a measured
  discontinuity), deterministic unison phases.

## Related

ADR-0003, ADR-0005, ADR-0006, ADR-0010, ADR-0012; BACKLOG D2 (MPE).
