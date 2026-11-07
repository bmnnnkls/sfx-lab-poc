---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0003: Signal conventions: transports, meanings, pitch, port order

## Context

Every signal is a `Float32Array` block, so the engine itself has no units. The conventions are whatever each node
assumes, and today they differ:

* **Pitch is carried in hertz** (`Note.frequency` → `oscillator.freq`), and pitch modulation in three other units:
  * the oscillator's `pitch` input is "×*Pitch CV* semitones per unit";
  * the filter's `cutoff` input is "×*CV amt* octaves per unit";
  * key tracking divides by middle C in Hz (`KEY_TRACK_CENTRE` in `filter.node.ts`).

  Glide, scale quantizing, unison detune, microtuning and MPE bends are all linear in semitones. In Hz they need
  conversions on every wire.
* **Modulation ranges vary.** The LFO has `out` (±depth) and `uni` (0..depth). The envelope is 0..1. Velocity and
  pressure are 0..1, bend is −1..1, a CC is 0..1.
* **`PortSpec.kind` mixes two things**: how data moves and how wide it is (`'signal' | 'stereo' | 'notes' |
  'control'`, `dsp/types.ts`). With N channels (ADR-0006), `stereo` stops being a kind of its own.
* **There is no rule for port order or names**, nothing about NaN, and nothing about levels above 1.

Reaktor Blocks, Bitwig Grid and VCV Rack keep every wire a float signal and converge on a small set of meanings with
one pitch unit. That is what makes modules interchangeable
([flagship report §5](../../active/REPORT-flagship-synth.md#5-the-layered-build)). Typed message systems (Max, Pd) pay
for richer values with a second runtime beside the audio one.

## Decision

### Two axes: transport and meaning

**Transport** (`PortSpec.kind`) says how data moves. It is enforced between numbers and notes: `notes` connect only to
`notes`. A parameter socket takes `audio` and `control` wires (ADR-0004), and a `control` output into an audio input
gives its ramped value.

| Transport | What travels |
|---|---|
| `audio` | A buffer per sample, with N channels (ADR-0006). Replaces today's `signal` and `stereo`. |
| `control` | One value per block, ramped by the engine: control nodes, the MIDI CC node, parameter sockets (which also take `audio` wires; ADR-0004, ADR-0005). |
| `notes` | Streams of note events (the note graph). |

Nothing assumes there are only three. A message transport (see [the idea](../../active/IDEA-message-runtime.md)) or a
table transport can be added later without changing these.

**Meaning** (`PortSpec.carries`) says what the numbers mean. It is a hint: the patcher colours wires by it and warns
on a mismatch, but never refuses. Modulation routes take their default polarity from it (ADR-0004).

| Meaning | Range | Notes |
|---|---|---|
| `audio` | nominal ±1 (0 dBFS) | May exceed 1 inside a graph; never hard-clipped by the engine. Saturation is a node's job. |
| `pitch` | MIDI note number as a float (69 = A4 = 440 Hz; 60 = C4) | Absolute. Fractions are microtones. Bend, glide, detune and transpose add semitones. |
| `bipolar` | −1..+1 | Rests in the middle, swings both ways: LFO `out`, bend, random, Perlin. |
| `unipolar` | 0..1 | Rests at 0, pushes one way: envelopes, velocity, pressure, CCs, macros, LFO `uni`. |
| `gate` | 0 or 1; "on" is > 0.5 | Held for the note's length. |
| `trigger` | a rise through 0.5 | A one-sample pulse, or a gate's onset. |
| `phase` | 0..1, wraps | For phase-driven nodes (oscillator `pm`, a future phasor). |

Wire colours use round 13a's tokens: `--signal-audio`, `--signal-pitch`, `--signal-gate` (gates and triggers),
`--signal-mod` (bipolar, unipolar, phase), `--signal-notes`, `--signal-control`.

**Value types stay on the receiver.** Integers, booleans and choices are parameter properties (`step`, `options`,
toggles). The receiving parameter clamps and rounds what arrives (ADR-0004). Audio inputs are never clamped. Strings
(a sample, a table, a mode by name) are structural parameters (ADR-0005), never signals.

### Pitch

* The Note node gains `pitch` (the note number, bent by the wheel and later MPE). `frequency` stays as an output for
  math recipes.
* Oscillators, the sampler, the comb or string, and key tracking read **`pitch` only**. Linear FM goes through the
  `fm` and `pm` inputs.
* **Conversions are nodes**: *Hz → Pitch* and *Pitch → Hz*.
* **Tuning works at two levels, together:**
  * **Project and track tuning.** The project has a tuning: 12-TET at A4 = 440 Hz by default, a reference pitch, or a
    Scala table (`.scl`, with a `.kbm` keyboard mapping). Each track follows it, or overrides it (12-TET for a drum kit,
    where a key picks a sound, or another tuning). It is applied where a key becomes a sounding pitch, at the voice's
    note-on (`instrument/voice.ts`, where the bend is added today), so every instrument is retuned without changing a
    patch. One lookup per note-on. Tunings beyond 12-TET that it should handle, as examples:
    * **just intonation** (5-limit): pure fifths (3:2) and thirds (5:4) from a root key, so chords beat less, at the
      cost of keys far from the root;
    * **24-TET** (quarter tones): 24 equal steps per octave, the basis of Arabic maqam and much contemporary music;
    * **quarter-comma meantone**: the Renaissance and early Baroque keyboard tuning, with pure major thirds.
  * **The *Tuning* node**, inside a patch, for what a track's tuning can't say: one oscillator in another tuning, a
    sequenced or modulated pitch snapped to a scale. Fed a key (`Note.note`), it maps it through its own table,
    replacing the track's tuning on that path. Fed a pitch, it snaps it to the nearest step of its table.
  * **Key and pitch stay apart.** The Note node outputs `note` (the key: for splits, kits, velocity layers) and `pitch`
    (tuned by the track, then bent). Clips, the piano roll, recording and scale lock work in keys; tuning changes only
    what a key sounds like. Scale lock stays 12 keys per octave for now.
* **Wires carry one unit; the UI shows others.** The property editor and knobs offer display units (Hz, note name,
  cents for pitch; degrees or radians for phase). Choosing one changes nothing in the signal.
* If a direct Hz input ever proves necessary, it is a structural unit option **on the port, implemented once by the
  engine** (a conversion at the input, shown on the port's label). Never a second oscillator node, never per node.
* An oscillator's `pitch` is an audio-rate **parameter** (ADR-0004): its stored value is the pitch when nothing is
  wired (a drone; it replaces the `frequency` parameter in Hz), and `Note.pitch` is its binding.
* Pitch modulation is a modulation route on `pitch`, its depth shown in semitones (ADR-0004), not a scaled CV input.
* Key tracking is a *pitch amount* around C4: 1 means the cutoff follows the note one-to-one.
* Cutoff-like parameters are shown in Hz but modulated on their knob's logarithmic scale (ADR-0004).

### Port order and names

1. Inputs, in this order: audio (`in`, `in2`…), `pitch`, `gate` and `trigger`, then dedicated audio-rate inputs (`pm`,
   `fm`, `sync`), then sidechains. Parameter sockets come after, generated as today, except that a parameter which is
   a node's main input (the oscillator's `pitch`) shows its socket in that input's place.
2. Outputs: the main output first (`out`), then the others.
3. Fixed names: `pitch`, `gate`, `trigger`, `velocity`, `pressure`, `in`, `out`. A voice core's interface is `pitch,
   gate, velocity, pressure, slide, random` in, `out` out (ADR-0006, ADR-0007).

### Safety

* An engine stage boundary (voice sum, shared input, track output) replaces non-finite samples with 0 and counts them
  in the status (a debug readout).
* Nodes don't check every sample. A node with feedback guards its own state (denormals, NaN) (ADR-0005).
* Level budget for presets: ADR-0015.

## Options considered

* **Pitch in Hz (status quo).** Every musical operation needs a conversion node; exponential FM and linear pitch
  modulation get mixed up.
* **Pitch in octaves, V/oct-style (VCV, Bitwig's 0.1/oct).** Equivalent, but users and MIDI think in notes.
* **A unit choice on every pitch input, or Hz and pitch oscillator twins.** The same wire would mean different things
  depending on a setting not shown on the canvas, and every pitch node would carry two paths.
* **Typed value wires (int, bool, string, arrays).** A second buffer type in every node for values the receiver can
  round itself; strings and arrays need a message runtime (deferred, see the idea).
* **Pitch as a MIDI note number, meanings as hints, conversions as nodes (chosen).**

## Consequences

* `PortKind` becomes `'audio' | 'control' | 'notes'`; `stereo` goes (ADR-0006).
* The examples are rebuilt (`note.frequency>osc.freq` becomes `note.pitch>osc.pitch`; the two ratio chains, the FM
  bell's *Modulator pitch* in `generative/modules.ts` and `factory/starters.ts`, become semitone offsets). Saved files
  follow ADR-0002; the pitch rewire is a straightforward one.
* `midiToHz` and `hzToMidi` stay, for the conversion nodes and for nodes' insides.
* Declared meanings give the patcher wire colours (IDEAS F6) for free.
* Every new node in the PI follows the order, names and meanings above. A test over the registry enforces names and
  meanings, like the node-docs test.

## Changes

* 2026-11-07, review: transport and meaning split (`stereo` removed); value types stay on parameters; `trigger` added;
  oscillators read `pitch` only, with conversion and *Tuning* nodes and display units; the gate threshold matches the
  code (> 0.5); SuperCollider dropped as the source of the names (its convention is `freq` in Hz).
* 2026-11-07: project and track tuning added beside the *Tuning* node (applied at note-on; the node for in-patch
  cases); the Note node's `note` and `pitch` kept apart.
* 2026-11-07, with ADR-0004's review: parameter sockets take `audio` wires as well as `control` ones (only `notes` is
  kept apart); the oscillator's `pitch` is a parameter bound to `Note.pitch`, its socket placed as an input.

## Related

ADR-0004 (how modulation is applied), ADR-0005 (port declarations), ADR-0006 (channels), ADR-0007 (voice-core
interface); [message runtime idea](../../active/IDEA-message-runtime.md).
