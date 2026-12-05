---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0003: Signal conventions: transports, meanings, pitch, port order

## Context

Every signal is a `Float32Array` block, so the engine itself has no units. The conventions are whatever each node
assumes, and without a rule they drift apart:

* **Pitch has one unit.** Glide, scale quantizing, unison detune, microtuning and MPE bends are all linear in semitones;
  in hertz each needs a conversion on every wire, and pitch modulation in an oscillator's own scaled input, a filter's
  in octaves and key tracking around a frequency would be three more units.
* **Modulation ranges vary.** The LFO has `out` (±depth) and `uni` (0..depth); the envelope is 0..1; velocity and
  pressure are 0..1, bend is −1..1, a CC is 0..1. A port's range has to be readable from its declaration.
* **A port's kind must say one thing.** How data moves and how wide it is are different questions: with N channels
  (ADR-0006) a stereo wire is not a kind of its own, and a control is a buffer constant over a block, not a second
  transport.
* **A key is not always a pitch.** Microtonal scales and a reference pitch other than 440 Hz turn a key into a pitch
  through a table, so a note number and the pitch that sounds are two things.
* Port order and names need a rule, and so do NaN and levels above 1.

Reaktor Blocks, Bitwig Grid and VCV Rack keep every wire a float signal and converge on a small set of meanings with one
pitch unit; that is what makes modules interchangeable
([flagship report §5](../../active/REPORT-flagship-synth.md#5-the-layered-build)). Typed message systems (Max, Pd) pay
for richer values with a second runtime beside the audio one.

## Decision

### Two axes: transport and meaning

**Transport** (`PortSpec.kind`) says how data moves. It is enforced: a port connects only to a port of the same
transport, except that a parameter socket takes any `audio` wire (ADR-0004).

| Transport | What travels |
|---|---|
| `audio` | A buffer per frame, with N channels (ADR-0006). Takes the place of the former `signal`, `stereo` and `control` kinds. A control node writes its value, ramped (ADR-0004), into its buffer, so a knob and an oscillator travel the same wire. |
| `notes` | Streams of note events (the note graph). |

There is no block-rate transport. A second buffer type in every node would cost more in complexity than it saves, and
the saving is had anyway: where a chain only feeds knobs, the executor renders it once per block (block mode,
ADR-0005), decided from the consumers, never by the user. A message transport (see
[the idea](../../active/IDEA-message-runtime.md)) can be added later without changing this.

**Meaning** (`PortSpec.carries`) says what the numbers mean. It is a hint: the patcher colours wires by it and warns on
a mismatch, but never refuses. Modulation routes take their default polarity from the source's meaning (ADR-0004).

| Meaning | Range | Notes |
|---|---|---|
| `audio` | nominal ±1 (0 dBFS) | May exceed 1 inside a graph; never hard-clipped by the engine. Saturation is a node's job. |
| `pitch` | MIDI note number as a float (69 = A4 = 440 Hz; 60 = C4) | Absolute. Fractions are microtones. Bend, glide, detune and transpose add semitones. |
| `bipolar` | −1..+1 | Rests in the middle, swings both ways: LFO `out`, bend, random, Perlin. |
| `unipolar` | 0..1 | Rests at 0, pushes one way: envelopes, velocity, pressure, CCs, macros, LFO `uni`. |
| `gate` | 0 or 1; "on" is > 0.5 | Held for the note's length. |
| `trigger` | a rise through 0.5 | A one-frame pulse, or a gate's onset. The oscillator's `sync` reads a rise through 0, since its source is an audio wave ("Pitch" below). |
| `phase` | 0..1, wraps | For phase-driven nodes (the oscillator's `pm` from I5, a future phasor). |
| `value` | any, in the port's unit | Knobs, math, conversions, readouts. Read raw by a route. |

A control node's output carries `unipolar` when its range is 0..1, `bipolar` when it is −1..1, otherwise `value`. A
generated parameter socket carries the parameter's meaning (`pitch` for a pitch parameter, `value` otherwise). Every
other port declares its meaning in its definition; `audio` is the default for an undeclared `audio` port.

Wire colours use round 13a's tokens: `--signal-audio`, `--signal-pitch`, `--signal-gate` (gates and triggers),
`--signal-mod` (bipolar, unipolar, phase), `--signal-notes`, `--signal-control` (a plain `value`). A route is drawn in the modulation colour, `--signal-mod`, dashed, whatever its source carries.

**Value types stay on the receiver.** Integers, booleans and choices are parameter properties (`step`, `options`,
toggles); the receiving parameter rounds what arrives (ADR-0004). Audio inputs are never clamped. Strings (a sample, a
track, later a table) are typed settings with their own setters (ADR-0005), never signals.

### Pitch

* **The Note node outputs `pitch`** (the sounding pitch: the key through the track's tuning, plus glide and the bend;
  ADR-0007) and **`note`** (the key, before tuning and bend: for splits, kits and velocity layers). `frequency` stays as
  an output for math recipes; it is `pitch` in Hz.
* **A tuning is a table of 128 pitches**, one per MIDI key, read at the note-on: the note takes its number (ADR-0012)
  first, so a tuning renumbers nothing, then the table's pitch for its key, which glide slews and the bend is added to.
  A key the table leaves out (a `.kbm` mapping leaves keys unmapped) plays nothing, and its note-off finds nothing. A
  change of tuning is heard from the next note: sounding notes keep their pitch.
* **Oscillators, the sampler, the comb or string, and key tracking read `pitch` only.** An oscillator's `pitch` is an
  audio-rate **parameter** (ADR-0004): its stored value sounds when nothing is wired (a drone), and `Note.pitch` is its
  usual binding. There is no Hz input. Linear FM goes through the `fm` input (`value`): a share of the frequency the pitch
  makes, added to it, so 1 doubles it, below −1 the wave runs backwards, and an index means the same on every note (from I5;
  Hz added from I3 to I5). Phase modulation goes through `pm` (`phase`: turns added to the phase, 1 a whole cycle), and hard
  sync through `sync` (`trigger`, read there as a rise through 0, since its source is an audio wave; the restart is placed
  between two frames by a line through them), both from I5 (ADR-0014).
* **Pitch modulation is a route** on `pitch`, its depth shown in semitones (ADR-0004), not a scaled CV input. The
  oscillator's `pitchAmount` and `pitch` input and the filter's `cvAmount` and `cutoff` input go (I3).
* **Key tracking** is a pitch amount around C4 (60): 1 means the cutoff follows the note one to one.
* **Cutoff-like parameters** are shown in Hz and modulated on their knob's logarithmic scale (ADR-0004).
* **Conversions are nodes**: the existing *MIDI → Hz* and *Hz → MIDI* (`src/core/dsp/nodes/math/midi.ts`) are the
  conversions; `midiToHz` and `hzToMidi` stay for nodes' insides.
* **Tuning works at two levels, together:**
  * **Project and track tuning.** The project has a tuning: 12-TET at A4 = 440 Hz by default, a reference pitch, or a
    Scala table (`.scl`, with a `.kbm` keyboard mapping). Each track follows it or overrides it (12-TET for a drum kit,
    where a key picks a sound). It is applied where a key becomes a sounding pitch, at the note-on
    (`src/core/instrument/voice-pool.ts`, before the glide and the bend): one lookup in a table of 128 pitches
    (a note number each, 69 = 440 Hz), built off the audio thread, so every instrument is retuned without changing a
    patch. Examples it handles: 5-limit just intonation, 24-TET, quarter-comma meantone.
  * **The *Tuning* node**, inside a patch, for what a track's tuning can't say: one oscillator in another tuning, a
    sequenced or modulated pitch snapped to a scale. Fed a key (`Note.note`), it maps it through its own table; fed a
    pitch, it snaps it to the nearest step of its table.
  * **Keys and pitches stay apart.** Clips, the piano roll, recording and scale lock work in keys; tuning changes only
    what a key sounds like. Scale lock stays 12 keys per octave.
* **Wires carry one unit; the UI shows others.** The property editor and knobs offer display units (Hz, note name,
  cents for pitch; degrees for phase). Choosing one changes nothing in the signal.
* If a direct Hz input ever proves necessary, it is a unit option **on the port, implemented once by the engine** (a
  conversion at the input, shown on the port's label). Never a second oscillator node, never per node.

### Port order and names

1. Inputs, in this order: audio (`in`, `in2`…), `pitch`, `gate` and `trigger`, dedicated audio-rate inputs (`pm`,
   `fm`, `sync`), sidechains. Parameter sockets come after, generated as usual, except that a parameter which is a
   node's main input (the oscillator's `pitch`) shows its socket in that input's place.
2. Outputs: the main output first (`out`), then the others.
3. Fixed names: `pitch`, `gate`, `trigger`, `velocity`, `pressure`, `in`, `out`. A voice core's module interface is
   `pitch, gate, velocity, pressure, slide, random` in and `out` out (ADR-0007).
4. A test over the registry enforces the order, the names and the declared meanings, like the node-docs test.

### Safety

* An engine stage boundary (voice sum, shared stage input, the instrument's mix, a send's board, track output)
  replaces non-finite frames with 0 and counts them in the status, as a debug readout. No signal crosses from one
  graph into another unchecked.
* Nodes don't check every frame. A node with feedback guards its own state (denormals, NaN; ADR-0005).
* The level budget for presets is ADR-0015's.

## Options considered

* **Pitch in Hz.** Every musical operation needs a conversion; exponential FM and linear pitch modulation
  get mixed up.
* **Pitch in octaves (V/oct, Bitwig's 0.1/oct).** Equivalent, but users and MIDI think in notes.
* **A unit choice on every pitch input, or Hz and pitch oscillator twins.** The same wire would mean different things
  depending on a hidden setting, and every pitch node would carry two paths.
* **A block-rate `control` transport beside `audio`** (SuperCollider's `ar`/`kr`). Two buffer types in every node, a
  conversion rule at every mixed wire, and a rate the user can choose wrongly; the executor's block mode gets the same
  saving without any of it.
* **Typed value wires (int, bool, string, arrays).** A second buffer type for values the receiver can round itself;
  strings and arrays need a message runtime (deferred, see the idea).
* **Pitch as a MIDI note number, two transports, meanings as hints (chosen).**

## Consequences

* `PortKind` becomes `'audio' | 'notes'`; `stereo` and `control` go.
* The examples are rebuilt: `note.frequency>osc.freq` becomes `note.pitch>osc.param:pitch`, and the two ratio chains (the
  FM bell's *Modulator pitch* in `src/core/examples/generative/modules.ts` and `factory/starters.ts`) become semitone
  offsets.
* Declared meanings give the patcher wire colours (IDEAS F6) for free.
* Every node follows the order, names and meanings above, checked by the registry test.

## Related

ADR-0004 (how modulation is applied), ADR-0005 (port declarations), ADR-0006 (channels), ADR-0007 (voice facts and the
voice-core interface); [message runtime idea](../../active/IDEA-message-runtime.md).
