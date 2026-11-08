---
status: active
date: 2026-11-07
note: "Iteration 5 of the engine PI (BACKLOG X1): the DSP kit and the core upgrades. A draft outline; what it drops if time runs short is decided before it starts."
---
# Plan: engine PI, I5, the DSP kit and the core upgrades (draft outline)

Builds [ADR-0011](../decisions/adr/0011-anti-aliasing.md) (the anti-aliasing helpers, oversampling, the project's
quality setting, the quality tests) and the in-place upgrades of [ADR-0014](../decisions/adr/0014-node-evolution.md),
and decides what *bar* means for synced rates (BACKLOG G7). The UI (the quality setting, the export option) gets a
coarse proposal.

## Goal

* `src/core/dsp/aa/`: PolyBLEP and PolyBLAMP, a mipmap builder (2048-frame tables, one level per octave, built in
  `create` for the sample rate), first-order ADAA with the safe antiderivatives in one module, a 2× polyphase IIR
  halfband helper that cascades to 4×, and `fast-math.ts` (`exp2`, `pow` for log scales); each with its own tests.
* The upgrades: `oscillator` to a band-limited VA oscillator (saw, pulse with PWM, triangle, sine; hard sync with the
  fractional correction; `fm` and `pm` inputs; a *Lo-fi* option); `filter` to a ZDF SVF with drive (the static shelves
  and peak kept on the biquad); `envelope` to a curved DAHDSR with loop and velocity; `lfo` with phase, fade-in,
  smooth random and retrigger modes; `comb` to an extended Karplus-Strong. (The sampler's stereo and the reverb's
  `spread` are I3a's.)
* The project's `quality` (`draft | normal | high`) in `NodeSetup`; a change is a structural change; the bounce renders
  at it, with *Export at high quality* as an option.
* Quality tests per oscillator and nonlinear node (aliased energy against a threshold in dB; self-oscillation tuning
  within ±5 cents); the thresholds tuned here, O5's 50 dB as the starting point.
* What *bar* means for synced rates: fixed note values (1/1 is four beats) or the project's time signature later;
  the enum lists relabelled, their indices kept where possible, changed lists landing at the bump (ADR-0014 rule 2).
* EG25's design written down: factory tables generated in `create`, user tables through the sample bank later.
* An automated parameter at most 1.2× an unautomated one where I1 couldn't reach it without changing the sound (I1
  decision 10): the oscillator's pitch through the fast `exp2` per frame (ADR-0005 rule 7; also the comb and the filter's
  CV), the filter's and EQ's coefficients sampled or interpolated under a varying buffer instead of redesigned per frame
  (rule 3). I1 measured gain 1.86×, filter 4.07×, oscillator 1.40×, lfo 1.17× (baselines).

Exit criteria (the report's I5 row): O5's measures; the flagship reference voice at or under 40 µs per voice per
block in the harness (O7).

## Design (bullets)

* Helpers first, each measured in the per-node harness before a node uses it.
* One node at a time, under the golden harness in settled mode after each (the sound changes on purpose; references
  retaken at the end after a listening check).
* The quality setting threads through `NodeSetup`; a node reads its oversampling factor from it and reports
  `latencySamples` (0 for the allpass halfbands).
* **Coarse UI proposal.** *Quality* in project settings (Draft, Normal, High) with a one-line explanation; *Export at
  high quality* as a checkbox in the export dialog; the oscillator's *Lo-fi* as a wave option. Refined in the review.

## Steps (sketch)

The helpers and their tests; the oscillator; the filter; the envelope; the LFO; the comb; the quality setting, the
bounce option, the UI rows; the bar-sync decision applied to the delay's and LFO's sync lists; node docs and previews;
baselines; references retaken.

## Decisions to sign off (to be filled in; the first one before I5 starts)

What I5 drops if time runs short (the comb and the LFO extras are the candidates); the oversampling defaults per
node; the envelope's curve model (a shape parameter per segment against fixed curves); `fm`'s scaling (linear
deviation times the carrier's frequency, so an index means the same on every note); the bar-sync meaning (fixed note
values, recommended, so G7 can change it later without touching the engine); the *Lo-fi* option's exact behaviour.

## Changes made while implementing

(none yet)
