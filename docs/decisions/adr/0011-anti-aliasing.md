---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0011: Anti-aliasing, oversampling and the project's quality setting

## Context

* A naive oscillator (the raw saw, square and triangle) aliases at high pitches. Shapers (a waveshaper, a folder)
  and a filter's drive stage alias when driven. A direct-form biquad has neither a drive nor a resonance that
  self-oscillates in tune.
* A flagship's first impression is a bright saw lead and a driven bass. Aliasing there reads as "cheap".
* CPU is finite but not the blocker: a 3-oscillator voice costs about 11 µs per block
  ([flagship report §1](../../active/REPORT-flagship-synth.md#what-a-flagship-voice-costs-measured)).
* The standard techniques, by cost (DSP research in the flagship report):

| Technique | Use | Cost |
|---|---|---|
| PolyBLEP / PolyBLAMP | Analytic saw, pulse, triangle, hard sync | A |
| Mipmapped band-limited tables | Wavetables, arbitrary waves, FM-friendly | A–B |
| First-order ADAA | Memoryless shapers (tanh, clip, fold) | A–B |
| 2× polyphase halfband oversampling | Nonlinear filters, heavy folding, FM stacks | ×2 on the wrapped node, plus the filters |

## Decision

1. **Oscillators are band-limited by default.** Analytic waves use PolyBLEP/PolyBLAMP, with a correction at the
   fractional reset for sync. Table-based waves use mipmaps: one level per octave, crossfaded, with tables of 2048
   frames built in `create` for the sample rate. There is no naive mode, except a deliberate *Lo-fi* option where
   aliasing is the point.
   * **Tables a node owns** (EG25). A node's factory tables are made by its `create` and kept in a cache of its type,
     keyed by the sample rate; `warmNodeCreates` fills the cache when the engine starts, so no build on the audio thread
     ever makes one, and `buildUnits` declares what is left. A user's table comes through the sample bank, a WAV of N
     times 2048 frames. The mipmap builder is written with the first node that has a table.
2. **Memoryless nonlinearities use first-order ADAA**: the waveshaper's curves and the drive stages in filters. They
   fall back to the midpoint value when the input barely changes. The numerically safe antiderivatives (for example
   `log cosh` written without overflow) live in one shared module.
3. **Oversampling is opt-in per node**, through a shared 2× halfband helper (cascaded to 4×) that a node wraps around
   its core.
   * The halfbands are polyphase IIR (allpass): near-zero latency at the cost of some phase shift, since there is no
     delay compensation. Any latency is reported through `latencySamples` (ADR-0005).
   * Nodes that declare 1 (1× at `normal`, 2× at `high`): the oscillator and the filter, its drive and its filter together
     (I5). Nodes that default to 2×: the nonlinear ladder, the wavefolder at high fold, FM stacks with feedback.
   * **The quality setting** `quality: 'draft' | 'normal' | 'high'` is per project. `draft` runs every node at 1×,
     `normal` at its declared default, `high` one step above the declared factor (2× for a declared 1, 4× for a declared 2,
     never above 4×). A node reads it from `NodeSetup` (ADR-0005); a change is a structural change (ADR-0010). Only nodes
     whose definitions declare `oversampling` read it, so a change rebuilds those and keeps every other node, its delays
     and their tails.
   * The bounce renders at the project's quality, so it matches what was heard (ADR-0012). *Export at high quality*
     is an explicit option.
4. **Quality is tested.** Each oscillator and nonlinear node has a test that renders a sweep or a high note and
   measures the energy of aliased components (below the fundamental, or off the harmonic grid) against a threshold in
   dB. Self-oscillating filters are checked for tuning.
   * **The band and the floors.** The figure is the strongest component off the harmonic grid between 20 Hz and 16 kHz,
     against the fundamental; the whole band, to the Nyquist frequency, is measured and written down without a floor (what
     folds back just under it is not heard). An oscillator holds 50 dB at *Normal* (the saw and the triangle at C7, the pulse
     at 2000.5 Hz with its width anywhere from 0.2 to 0.8) and 70 dB at *High*, at 48 kHz, and its harmonics within ±1 dB of
     the ideal wave's to 10 kHz. A test holds each figure 3 dB under what was measured, never under its floor; a figure with
     no floor (a thinner pulse, 44.1 kHz, hard sync at *Normal*) is recorded and held 3 dB under what it measures.
5. **Filters are trapezoidal (ZDF/TPT).** A linear one needs no oversampling; the filter node declares it (rule 3) for its
   drive and for the level-dependent loop that bounds its self-oscillation and the top of its `res`, so *High* runs both at
   2×. The direct-form biquad remains only for the static EQ and is never modulated at audio rate.

## Options considered

* **Oversample everything (Bitwig Grid's 4×).** Simple, but it costs 4× everywhere, and Grid is criticised as
  "CPU-heavy".
* **minBLEP / BLIT.** Slightly better analytic quality, but a per-voice correction buffer that is awkward in a node
  graph.
* **Targeted techniques per node class (chosen).**

## Consequences

* `src/core/dsp/aa/` holds the BLEP, ADAA and halfband helpers, with their own tests. The mipmap builder is not among
  them: it is written with the first node that has a table, the wavetable oscillator.
* Projects have a sound quality setting. The bounce renders at it, or at `high` when asked.
* The DSP of the oscillator and the shapers changes, so this depends on ADR-0002.

## Related

ADR-0002, ADR-0005, ADR-0010, ADR-0012, ADR-0014; IDEAS D11; [limits](../../reference/limits.md).
