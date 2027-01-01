---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0012: Determinism: seeded sources, reproducible renders, golden renders

## Context

* Determinism is already practice: "every random or noise source takes a seed" ([IDEAS](../../IDEAS.md)). Voices get
  a salt from their slot, so voices differ but a render repeats (`NodeSetup.voiceSalt`). WAV export, the
  examples' tests and Randomize's seeds rely on it.
* The PI adds new random things: unison phases, the per-voice `random`, analog drift, Variations
  ([flagship report](../../active/REPORT-flagship-synth.md#4-the-proposal-what-the-flagship-is)).
* It also changes allocation (voices built in the background, spare voices for fades; ADR-0007, ADR-0010). Slot-based
  salts could then depend on timing.
* The PI gives up bit-exact hashes of old projects (ADR-0002); something must still catch a silent DSP regression.

## Decision

### Randomness

1. **Every random source is seeded and stateless across renders**: the node's own seed parameter, the voice's salt,
   and for per-note values the track's **note-on counter** (`VoiceRun.notes`, in the run record the track's runtime
   owns, so it outlives a rebuild; the pool's own `clock` only orders the voices' start times), never the slot. The
   same notes in the same order give the same randomness, whatever the allocation does.
   * The counter resets at transport start, and the bounce starts at 0, so notes played before ▶ change nothing.
   * Note-ons on the same frame are counted in the scheduler's fixed order (by track, then the clip's note order).
   * A unison lane's randomness derives from the note-on counter and the lane index (ADR-0007).
2. **One generator.** `src/core/dsp/random.ts` (seeded, fast) is the only source. `Math.random()` is banned in
   `core/dsp`, `core/instrument` and `core/engine` by an architecture test.
3. **Live and offline agree** at the same quality setting (ADR-0011). The bounce and the worklet run the same code on
   the same events and produce the same samples, within float tolerance where block cuts differ. The existing loop
   audio spec is the model.
   * Renders are reproducible **on the same JavaScript engine**. `Math.sin`, `exp` and `pow` aren't correctly rounded,
     so V8 and JavaScriptCore may differ in the last bits; across browsers, renders agree within float tolerance.
4. **Variations are seeds.** A Variation (mutation, randomize) stores its seed and amount, so a shared project
   reproduces it exactly.
5. **Analog drift and other slow randomness** is seeded per voice salt and note counter, and runs on render time
   (frames), never on wall-clock time.

### Golden renders

6. **A golden render is reference audio, compared within a tolerance.** The harness (I0) renders a scene or a reference
   patch in Node and compares it with the stored reference: a maximum absolute frame difference (1e-6 for a port that
   must be neutral), and for settled sound a spectral fingerprint (band energies over time, averaged over a third of a
   second and floored relative to the loudest band) within a dB tolerance, so float noise never fails the fingerprint
   check and a change beyond its tolerance always does. The committed sha256 of each render holds the rest: `npm test`
   fails when a render's bytes differ from the manifest's, so an intended change comes with a retake of the set,
   rendered at the change's commit and committed straight after it. Renders with seeded random sources can't match
   after a reseed (rule 1), even in their long-term spectrum; they get a coarse guard, and a reseed retakes their
   goldens (rule 8).
7. **Reference audio stays out of git.** The WAVs live in a gitignored folder (`renders/`, or wherever
   `SFX_RENDERS_DIR` points); the harness commits their sha256, the
   fingerprints, the commit they were rendered at and the script that renders them, so anyone can regenerate and
   verify them (BACKLOG W2 wants the existing logs out for the same reason).
8. **Goldens follow the sound.** I0 takes references of today's content for listening. An iteration that changes the
   sound on purpose (I2, I3, I5) retakes the goldens at its end, after a listening check; from the merge (I6) they are
   permanent, and an intended change is accepted by the measured comparison (the hearing measures,
   [verification](../../dev/verification.md#hearing-measures)), and by listening where it leaves a render open, then by
   updating the golden (IDEAS F8).

## Options considered

* **Seed by slot (status quo).** It breaks once allocation changes with background-built voices and spare fade voices.
* **Seed by note-on counter (chosen).** Stable under any allocation strategy.
* **Goldens as hashes alone.** Bit-exact, so every harmless float change fails; and every intended change needs a
  comparison of what changed anyway.
* **Hashes beside the fingerprints (chosen).** Linux x64 gives the same bytes as darwin arm64, so the hashes hold in CI
  what the fingerprints let through (a gain of under 0.91 dB on a settled render, under 6.00 dB on a stochastic one).
  The cost: a Node update that moves the last bits of `Math.sin` or `exp` fails them with no change of ours; then the
  byte check is switched off (`GOLDEN_BYTES=0`), the fingerprints still gate, and the set is retaken.
* **Goldens in git.** Tens of megabytes per set, in a repository already carrying 150 MB of logs.

## Consequences

* The voice-seed tests (`src/core/instrument/voice-seed.test.ts`) move from slot to counter.
* A test renders the same clip with 8 and with 32 voices and requires identical per-note random values.
* The golden harness replaces `old-projects.test.ts` from I2 (ADR-0002).

## Related

ADR-0002, ADR-0007, ADR-0010, ADR-0011, ADR-0013, ADR-0015 (Variations); BACKLOG W2.
