---
status: active
date: 2026-11-17
note: "Research for the learning lab: what a serious sound-engineering curriculum covers, and which parts SFX Lab can teach as a lab. Nothing decided or built. Written under explicit assumptions (the engine rework lands first, the listed gaps get built); see Assumptions."
---
# A sound-engineering curriculum, and what fits the lab

Follows [the learning-lab idea](IDEA-webmcp-and-learning-lab.md). The question: what would a serious curriculum in
sound engineering, synthesis and sound design include, and which parts suit SFX Lab, where you learn by patching,
listening and measuring rather than with a microphone and a studio?

## What serious curricula cover

Put together from university programmes and the standard texts (sources at the end): Rochester's BS in Audio and Music
Engineering (recording arts and sound design, acoustics, audio electronics, signal processing, software), Johns Hopkins
Peabody's acoustics studies, Imperial's audio experience design, NC State's acoustics and psychoacoustics with a lab,
Stanford CCRMA's Music 220A (synthesis, DSP, curves, spectra, filters, physical models, on the Web Audio API) and Music
320 (spectra, then filters), Jason Corey's *technical ear training*, and Andy Farnell's *Designing Sound* (procedural
sound effects, 35 practicals).

They agree on about eighteen domains:

| # | Domain | What it covers |
|---|---|---|
| 1 | Physics of sound | Vibration, waves, frequency, amplitude, phase, harmonics, resonance, the decibel. |
| 2 | Hearing and psychoacoustics | Pitch and loudness perception, critical bands, masking, beating, roughness, timbre, auditory scene analysis, localization. |
| 3 | Digital audio theory | Sampling, Nyquist, aliasing, quantization, bit depth, dither, sample rates, buffers and latency. |
| 4 | Signals and DSP | Time and frequency domain, Fourier, the spectrum, filters (FIR, IIR, resonance, phase), delay lines, convolution, nonlinearity. |
| 5 | Synthesis | Additive, subtractive, FM and PM, wavetable, sampling, granular, physical modelling, noise. |
| 6 | Modulation and control | Envelopes, LFOs, curves and mappings, control rate vs. audio rate, MIDI, expression. |
| 7 | Effects and processing | EQ, dynamics (compression, gating, limiting), delay, reverb, chorus, flanger, phaser, distortion, stereo tools. |
| 8 | Critical listening | Technical ear training: spectral balance, dynamics, distortion and noise, envelopes and edit points, reverb, analysing a mix. |
| 9 | Recording | Microphones, polar patterns, placement, preamps, signal flow, the studio. |
| 10 | Mixing | Balance, panning, EQ for space, buses, sends and returns, automation, depth. |
| 11 | Mastering and loudness | Loudness standards (LUFS), limiting, true peak, dither, delivery formats. |
| 12 | Sound design | Synthesis for instruments and effects; procedural audio (Farnell: alarms, bells, fire, rain, motors, footsteps, explosions, sci-fi). |
| 13 | Spatial audio | Stereo, surround, binaural, ambisonics. |
| 14 | Room acoustics | Reflections, reverberation time, rooms, treatment. |
| 15 | Audio electronics | Circuits, analog filters and amps, converters. |
| 16 | Audio programming | Real-time constraints, DSP code, plug-ins, web audio. |
| 17 | Music theory and musicianship | Scales, chords, rhythm, tuning systems, composition and arrangement. |
| 18 | Audio for media, live sound, history | Sound for picture and games, PA systems, the history of recording and electronic music. |

## Assumptions

Everything below rests on these. Change one and the fit changes with it.

* **A1. The engine rework lands first**, as its plans describe (`feat/engine-pi`; I4a and I4b are built, I5 and I6 are outlines,
  so details may move). It brings:
  * an oscillator that is band-limited (saw, pulse with PWM, triangle, sine), with hard sync, `fm` and `pm` inputs and a
    *Lo-fi* option that keeps the naive sound;
  * a zero-delay state-variable filter with drive and tuned self-oscillation (the shelves and peak kept);
  * a curved DAHDSR with loop and velocity; an LFO with phase, fade-in, smooth random and retrigger;
  * an extended Karplus-Strong comb;
  * a project quality (draft, normal, high) with oversampling, and export at high quality;
  * modulation routes with depth and polarity, a route list, rings on knobs;
  * unison lanes, mono, legato and glide; tuning per project and track (reference pitch, Scala files);
  * switching parts off (`active`, bypass, fades) and *Audio selector*, *Router*, *Crossfader*, *Switch*.
* **A2. The gaps the curriculum needs get built** (none of them is planned today; the table near the end says where
  each stands):
  * a live scope and spectrum on a wire, a node or a panel;
  * a waveshaper, a bit crusher and a sample-rate reducer;
  * a filter response curve in the editor;
  * a gate, a brickwall and true-peak limiter, a LUFS meter, and dither on export;
  * chorus, flanger and phaser;
  * convolution with impulse responses;
  * wavetable, granular and modal synthesis;
  * audio input: recording a microphone or line into a sample.
* **A3. Not assumed:** output beyond stereo (the rework draws layouts up to 7.1.4 but leaves them for later; binaural
  is not planned), video or picture, hardware and electronics, live sound.
* **A4. The learning layer is new work**: lessons, drills, grading, the trees and the notebook from the
  [idea doc](IDEA-webmcp-and-learning-lab.md). Nothing here exists yet.
* **A5. Unchanged from today**: deterministic offline rendering (`renderProject`), the FFT in `core/spectrum`, WAV export,
  a client-side app in desktop Chromium (Firefox where it works), GitHub Pages hosting.
* **A6. Our own content.** Lessons, texts and patches are written by us; the books and courses below are references, not
  sources to copy (see [Using the references](#using-the-references)).

## Which parts fit the lab

Under those assumptions the lab can play, patch, record, measure and render, in stereo and without picture. That splits
the domains into three groups:

| Fit | Domains | Why |
|---|---|---|
| **Strong** | 1 Physics, 2 Psychoacoustics, 3 Digital audio, 4 DSP, 5 Synthesis, 6 Modulation, 7 Effects, 8 Critical listening, 10 Mixing, 11 Mastering, 12 Sound design, 17 Music theory | Everything can be built from nodes, heard right away and measured. These are the lab's core. |
| **Partial** | 9 Recording, 13 Spatial, 14 Room acoustics, 16 Audio programming, 18 Audio for media | Recording works with the learner's own microphone, but placement and the studio can't be simulated; stereo only; convolution stands in for rooms; no code node; no picture. |
| **Outside** | 15 Electronics, live sound, business | They need a soldering iron or a venue. At most theory pages that point elsewhere. |

The strong group happens to be the hard part of a real degree: the theory students struggle with on paper. A lab where
the theory is a knob you can turn is the most useful thing SFX Lab could add.

## The strong modules in detail

For each one: topics, what you would do in the lab, what the app has after the rework (A1), and what A2 adds.

### 1. Sound itself

* **Topics:** frequency and pitch, amplitude and the decibel, phase, the harmonic series, timbre as a spectrum.
* **In the lab:** hear a sine rise until it becomes a tone; stack sines into a saw one harmonic at a time; cancel two sines by
  flipping phase; double the amplitude and see +6 dB.
* **Has:** the oscillator (sine, saw, square, triangle), Gain, unit-conversion nodes (dB to gain, Hz to MIDI, ms to Hz), Level
  and Display indicators, the overtone-oscillator example module, the wave editor's spectrogram.
* **A2 adds:** the live scope and spectrum, so every one of these is seen as well as heard.

### 2. Hearing

* **Topics:** loudness vs. level, equal-loudness, critical bands, beating and roughness, masking, the missing
  fundamental, pitch illusions (Shepard tones), how we separate sounds.
* **In the lab:** two sines a few Hz apart beat; move them apart until they roughen, then split into two notes; play
  harmonics 2 to 6 without the fundamental and still hear it; hide a quiet tone under noise.
* **Has:** everything needed for these demos (oscillators, noise, mixing, the pitch detector to compare with the ear).
* **A2 adds:** the LUFS meter next to the level meter, so loudness vs. level is a reading, not a claim.

### 3. Digital audio

* **Topics:** sampling and Nyquist, aliasing, quantization and bit depth, sample rate, latency.
* **In the lab:** sweep a saw up with *Lo-fi* on and hear its harmonics fold back; switch it off and hear them stop.
  The same with the project's quality: draft vs. high is oversampling you can hear. Crush bits and hear the noise floor
  rise.
* **Has:** the band-limited oscillator and its *Lo-fi* option side by side, the quality setting, `quantize` in the math
  nodes, WAV export at 16-bit or 32-bit float, 44.1 or 48 kHz.
* **A2 adds:** the bit crusher and sample-rate reducer for quantization and aliasing on any signal, and dither on export.

### 4. Signals and DSP

* **Topics:** the spectrum and Fourier, filters (low, high, band, notch, peak, shelf, all-pass; resonance; slope;
  phase), delay lines and comb filters, feedback, convolution, nonlinearity.
* **In the lab:** sweep a resonant low-pass over noise and hear the peak; turn a delay down to a few milliseconds until it
  becomes a comb, then a pitch; feed back a delay until it rings; drive a signal into clipping and watch the harmonics
  appear.
* **Has:** the state-variable filter with drive and self-oscillation, plus all the modes, the Comb (extended
  Karplus-Strong), Delay with feedback, the spectral core (FFT, STFT) inside the app.
* **A2 adds:** the waveshaper (nonlinearity with harmonics you can watch appear), convolution, and the filter's response
  curve beside its knobs.

### 5. Synthesis

* **Topics:** additive, subtractive, FM and PM, wavetable, sampling, granular, physical modelling, noise-based.
* **In the lab:** the classic subtractive voice (the Starters already have it); a drawbar organ by addition; a plucked
  string from a noise burst into a comb; FM bells.
* **Has:** subtractive complete, **FM and PM** through the oscillator's inputs, hard sync, pulse width, additive
  through example modules, sampling (one-shot, hold, loop), noise colours, extended Karplus-Strong, unison lanes and
  glide.
* **A2 adds:** wavetable, granular and modal synthesis, which completes the list of synthesis methods.

### 6. Modulation and control

* **Topics:** envelopes (ADSR and curves), LFOs, control vs. audio rate, mapping and scaling, MIDI, expression.
* **In the lab:** shape a pluck vs. a pad with one envelope; vibrato and tremolo from one LFO; map a knob through a
  curve; play with velocity, pressure and the wheel.
* **Has:** curved DAHDSR with loop and velocity, LFO with phase, fade-in, smooth random and retrigger, Perlin, Random,
  sample and hold, Smooth, Map range, **modulation routes with depth and polarity** (and rings on knobs that show them),
  MIDI input, CCs, pressure and bend, automation lanes.
* **A2 adds:** nothing this module needs.

### 7. Effects

* **Topics:** EQ, compression, gating, limiting, delay, reverb, modulation effects, distortion, stereo width.
* **In the lab:** pump a pad with a sidechained compressor (Low Light does it); carve space with EQ; echoes in time with
  the tempo; widen and collapse to mono.
* **Has:** EQ, compressor with a sidechain, delay, ping-pong, reverb and stereo reverb, width, pan, the envelope follower.
* **A2 adds:** gate and limiter, chorus, flanger and phaser, the waveshaper: the full standard set of effects.

### 8. Critical listening

* **Topics** (following Corey): spectral balance and EQ, dynamic range, distortion and noise, envelopes and edit points,
  reverb and space, analysing a sound.
* **In the lab:** the ear-gym drills from the idea doc: which band was boosted, by how much; is it compressed; which
  reverb is longer; match the target. Graded by rendering both and comparing.
* **Has:** deterministic offline rendering (`renderProject`), the FFT, A/B by switching snapshots.
* **Still to build (A4):** the drill and grading layer, and a fast A/B switch made for it.

### 12. Sound design and procedural audio

* **Topics:** synthesis for effects, the physics behind a sound, procedural models of everyday sounds.
* **In the lab:** this is where SFX Lab's name points. Everyday sound families make good patches: signals and alarms,
  struck and scraped objects, weather and water, machines, creatures and footsteps, impacts and explosions, science
  fiction. Farnell's book covers the same ground; our lessons would be our own (see
  [Using the references](#using-the-references)). With audio input (A2), a learner records the real sound and rebuilds it.
* **Has:** noise, filters with drive, curved and looping envelopes, random and Perlin sources, the Geiger node (crackle
  and triggers), clocks and logic, samplers, extended Karplus-Strong, FM, and the selector, router and crossfader for
  switching between layers.
* **A2 adds:** the waveshaper, granular, recording real sounds. **Still open:** a way to vary a sound on every trigger
  made for games (variations exist through seeds).

### 17. Music theory

* **Topics:** scales and modes, chords, rhythm and groove, tuning systems, arrangement.
* **In the lab:** hear a mode change in a clip; build chords with the Chord node; feel swing; compare 12-TET with just
  intonation and Scala files; arrange scenes into a song.
* **Has:** the piano roll, note nodes (arpeggiator, chord, scale lock, transpose), groove, project and track tuning with Scala import,
  scenes and the arrangement.
* **Still to build (A4):** theory pages and drills.

## The other modules, briefly

* **Mixing (10), strong:** balance, pan, EQ, buses, sends and returns, automation, LUFS readings; the app's own projects
  are the material.
* **Mastering (11), strong:** EQ, compression, the limiter, the LUFS meter and dither (A2) cover a mastering chain and
  loudness targets.
* **Recording (9), partial:** with audio input (A2): gain staging, noise floor, editing, comparing takes. Microphone
  types and placement need the learner's own microphone and room; the lab can only explain them.
* **Spatial (13), partial:** stereo only (A3). Panning, width, ping-pong and stereo reverb cover the stereo chapter.
* **Room acoustics (14), partial:** convolution with impulse responses (A2) teaches reverberation time and early
  reflections by ear; room modes and treatment stay theory.
* **Audio programming (16), partial:** the patcher teaches signal flow, block processing and control vs. audio rate
  without code; real coding would mean a code node or the app's own source.
* **Audio for media (18), partial:** sound effects and music yes, picture no (A3).

## What A2 asks of the app

Roughly by how many modules each item serves, and where it stands today:

| Item | Serves | Where it stands |
|---|---|---|
| Live scope and spectrum on a wire, node or panel | 1, 2, 3, 4, 5, 7, 8 | B4, B5 in IDEAS; in no plan |
| Waveshaper, bit crusher, sample-rate reducer | 3, 4, 7, 12 | D2; the waveshaper is a flagship phase, maybe I5 |
| Gate, brickwall and true-peak limiter, LUFS meter, dither | 2, 7, 10, 11 | D6, C9; dither listed under F2 |
| Filter response curve in the editor | 4, 7 | new |
| Chorus, flanger, phaser | 7 | D7; flagship phases |
| Convolution with impulse responses | 4, 14 | new |
| Wavetable, granular, modal | 5, 12 | flagship phases; granular out of the rework |
| Audio input (microphone or line) | 9, 12 | new |

The first row matters most: seeing the signal is what turns a patch into a lab.

## A possible shape for the trees

Following the brainstorm (several trees as a guide, an open world, a notebook that lights up what you discover):

* **Sound** (1, 2, 3): the physics and perception tree, mostly demos and drills.
* **Synthesis** (5, 6): oscillators to FM, envelopes to modulation.
* **Processing** (4, 7): filters, delays, dynamics, effects.
* **Ears** (8): the ear gym, alongside everything.
* **Sound design** (12): everyday sound families as a branching tree of effects to build.
* **Music** (17, 10, 11): notes, tuning, arrangement, mixing, mastering.

Each tree starts from something that already sounds good (an example or a starter) and leads towards the theory, not
the other way round.

## Using the references

Not legal advice; a note on how to stay clear.

* ***Designing Sound* is not public domain.** Andy Farnell's book (MIT Press, 2010) is under copyright. Its companion Pure
  Data examples on the MIT Press server carry no license statement, and Farnell's site states no terms either, so the
  default applies: all rights reserved.
* **What is free to use:** ideas, facts, physics and methods are not protected by copyright. That a rain sound is many
  short filtered noise drops, that a siren is a swept tone, that footsteps follow the gait: anyone may teach these.
  Neither is a list of everyday sounds; "fire, rain, wind" belongs to no one.
* **What to avoid:** copying his text, figures or patches (porting a patch node for node, with his values, is a
  derivative work), copying the book's structure wholesale (the seven series with his titles in his order), and naming
  lessons or the product after the book in a way that suggests endorsement.
* **What to do instead:** write our own explanations from the physics, design our own patches and our own order, and
  credit the book as further reading. A precedent: *Designing Sound in SuperCollider* on Wikibooks recreates the examples
  without the text, as an independent project; it does not say it has Farnell's permission, so it shows what people do,
  not what is cleared.
* **If we want to align closely** (ports of his patches, his structure, his name on a track), ask Farnell and MIT Press
  for permission first.

The same holds for the other references: Corey's book and the course pages are sources of topics, not material to
copy.

## Sources

* [Rochester, BS in Audio and Music Engineering](https://hajim.rochester.edu/ame/undergraduate/major.html)
* [Johns Hopkins Peabody, acoustics curriculum](https://peabody.jhu.edu/academics/instruments-areas-of-study/acoustics/curriculum)
* [Imperial College, Audio Experience Design](https://imperial.ac.uk/design-engineering/study/meng/modules/year-3/audio-experience-design)
* [NC State, music technology courses](https://catalog.ncsu.edu/course-descriptions/mut)
* [Stanford CCRMA, Music 220A syllabus](https://ccrma.stanford.edu/courses/220a/syllabus) and [schedule](https://ccrma.stanford.edu/courses/220a/schedule/)
* [Stanford CCRMA, Music 320](https://ccrma.stanford.edu/courses/320-fall-2025/info)
* [Jason Corey, *Audio Production and Critical Listening*](https://www.oreilly.com/library/view/audio-production-and/9781317541042/)
* [Andy Farnell, *Designing Sound*, code examples and practicals](https://mitp-content-server.mit.edu/books/content/sectbyfn/books_pres_0/8375/designing_sound.zip/index.html) (no license stated)
* [*Designing Sound in SuperCollider*, Wikibooks](https://en.wikibooks.org/wiki/Designing_Sound_in_SuperCollider) (CC BY-SA, an independent recreation)
* [AES, audio education](https://aes.org/education) and [Tough, "Shaping Audio Engineering Curriculum" (AES, 2010)](https://www.aes.org/e-lib/browse.cfm?elib=15726)
