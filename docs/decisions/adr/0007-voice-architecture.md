---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0007: Voice architecture: modes, unison, glide, stealing, per-voice facts

## Context

What the voice layer does today (`instrument/voice-pool.ts`, `voice.ts`):

* **Allocation.** Up to 16 voices per track (`MAX_VOICES`). A new note takes a free voice; otherwise it steals the
  oldest one that is releasing, else the oldest.
* **`voices` is a number** on the track, carried by instrument presets and library items (`preset/types.ts`).
* **Stealing is a hard cut.** The stolen voice's state carries on into the new note: its envelope retriggers from its
  current level, and its filter keeps its state.
* **There is no mono mode, legato, glide, note priority or unison** ([limits](../../reference/limits.md)).
* **A voice knows little.** It knows frequency, gate, velocity, a trigger counter, and the track's pressure and bend.
  It doesn't know its note number, release velocity, a random value of its own, or its unison lane. Note-offs carry
  no velocity, in the engine or in clips.
* **Expression is per track.** The wheel and pressure bend every voice alike, so MPE is impossible (BACKLOG D2).

These are table stakes for a flagship, and the flagship's voice-core contract (ADR-0003) depends on them.

## Decision

1. **Voice modes per instrument.** `voices` becomes one object (count, mode, priority, glide, unison), carried
   everywhere `voices` is today: instrument presets, library items, *Duplicate*. These are settings, not parameters;
   movement per lane comes from the Note node's `lane` through routes (ADR-0004). The modes:
   * `poly` (as today);
   * `mono` (a held-note stack; the envelope retriggers on every note);
   * `legato` (mono; no retrigger while a key is held).

   Note priority for mono and legato: `last` (default), `low` or `high`. Releasing a key returns to the previous held
   note.
2. **Glide** is a voice-level pitch slew, in the pitch domain (ADR-0003). It slews the tuned pitch; the bend is added
   after it.
   * Mode `off`, `always` or `legato only`.
   * Time constant either *time* (seconds to reach the target) or *rate* (seconds per octave).
   * It works in poly mode too: each new voice glides from the last played pitch.
3. **Unison is lanes inside a voice**, not extra voices. It is a per-instrument setting:
   * `unison` 1–8 lanes;
   * `detune` (cents, spread across lanes on a curve);
   * `spread` (stereo, ADR-0006);
   * `blend` (centre against side lanes).

   Phase is random per lane at note-on, seeded (ADR-0012). The voice runs its whole stage **once per lane**,
   envelopes included; lanes differ only by detune (in each lane's `Note.pitch`), phase, `lane` and their own random.
   One note-on, release and steal covers all lanes. The lanes' outputs are summed with a gain of 1/√N, spread with
   the balance curve (ADR-0006).
   * Lane copies cost memory and build time: voices × lanes, up to 256 copies of a voice stage. Copies are built for
     the unison count in use; changing it is a structural change (ADR-0010).
   * A unison-aware oscillator may later handle lanes internally for speed. In the PI that is a hook only; the
     generic per-lane path works for any patch.
4. **Stealing.** In order:
   1. Steal a released voice, the quietest first. A voice already measures its peak.
   2. Otherwise steal the oldest held voice, protecting the lowest and the highest held notes.

   A stolen voice **fades out over 3 ms** in a spare slot while the new note starts. The pool keeps **two** hidden
   spare voices for this; when neither is free, the steal cuts as today. A stolen voice's state is reset with
   `reset()` (ADR-0005), not inherited. In mono and legato modes a new note keeps the voice and its state: mono
   retriggers the envelope from its current level, legato doesn't retrigger.
5. **Voice count** up to 32 (`MAX_VOICES` and the sanitizer; unison lanes don't count, but cost memory, point 3).
   Allocation never allocates memory.
6. **Per-voice facts on the Note node**, in addition to `pitch`, `frequency`, `gate`, `velocity`, `pressure` and `bend`:
   * `note` (the key, before tuning and bend; ADR-0003);
   * `random` (uniform 0..1, rolled at note-on);
   * `lane` (−1..1 position of the unison lane; 0 without unison);
   * `age` (seconds since the note started);
   * `slide` (CC74 per note; the track's CC74 until MPE);
   * `voice` (the voice's slot index, stable for the note's life; the hook for later per-voice spatial placement,
     ADR-0006).

   Release velocity is deferred: it needs velocity on note-offs in the engine, the MIDI adapter and clips (a format
   change), and nothing in the PI needs it.
7. **MPE-ready but not MPE.** The per-voice expression slots (`bend`, `pressure`, `slide`) are per voice. In this PI
   they are filled from the track's values. MPE (BACKLOG D2) later fills them per note without touching nodes.

## Options considered

* **Unison as extra voices (stacked notes).** Simple, but stealing and polyphony counts get confusing, and spread has
  to be faked by note-on panning.
* **Unison only inside oscillator nodes.** Cheap, but a filter or shaper per lane, which per-voice character relies
  on, becomes impossible.
* **Lanes in the voice, with an optional fast path in oscillators (chosen).**

## Consequences

* Running the stage per lane costs N× for that voice. The budget check (ADR-0015) keeps presets honest. Later,
  wavetable and VA oscillators may take a fast path, handling lanes internally while the rest of the stage runs once
  (a "unison scope" boundary, designed when it is built).
* The note graph is unaffected. Arpeggiators and chords still send notes.
* Tests: note priority stacks, legato with no retrigger, glide times, no click on a single steal (a measured
  discontinuity), deterministic unison phases.

## Changes

* 2026-11-07, review: `voices` becomes one settings object carried by presets and library items; lanes run the whole
  stage and cost voices × lanes copies; the unison fast path is a hook only; two spares, cutting when none is free;
  reset on poly steals only; `note` is the key, `slide` follows the track's CC74, `voice` is the slot index; release
  velocity deferred; glide slews the tuned pitch.

## Related

ADR-0003, ADR-0005, ADR-0006, ADR-0012; BACKLOG D2 (MPE).
