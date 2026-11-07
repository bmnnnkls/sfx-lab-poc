---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0009: Feedback: inside primitives, or through an explicit block delay

## Context

* Patches must be acyclic. `planStages` throws on a cycle, the editor refuses one, and BACKLOG G5 asks for "feedback
  cycles behind an explicit delay boundary".
* Tight feedback needs sample-by-sample loops, which a block graph can't run:
  * FM operator feedback;
  * Karplus-Strong and waveguides;
  * the phaser's resonance;
  * a ladder's resonance.
* Bitwig's Grid solves graph feedback with a *Long delay* node whose minimum delay is one block.

## Decision

1. **Tight feedback lives inside primitives.** Operators, strings, resonators, filters and phasers implement their own
   loops at sample rate. This is a rule for node design (ADR-0005).
2. **Graph feedback goes through an explicit *Feedback* node pair**: *Feedback send* and *Feedback return*, sharing an
   id.
   * The return outputs what the send received **128 samples earlier** (2.67 ms at 48 kHz), from a ring buffer. The
     delay is fixed, whatever the engine's segmentation of the block (EG19), so the sound never depends on unrelated
     events (ADR-0012). That is enough for slow feedback textures, delay networks and modulation loops (a follower
     driving its own source).
   * The compiler treats the pair as cut, so the graph stays acyclic for ordering.
   * The pair works within any one stage, insert graphs included; in the voice stage it is per voice. Across stages
     it is refused (voice→shared only flows one way).
3. Other cycles are refused, as today, with a hint naming the *Feedback* node.

## Options considered

* **Allow cycles and run the cycle per sample.** It is correct, but the cost is unbounded and it breaks the block
  model and the stage split.
* **No graph feedback ever.** It forbids a class of experimental patches that a lab should allow.
* **Primitives, plus an explicit one-block pair (chosen).**

## Consequences

* N9 (FM operator), N10 (modal), N11 (string) and N12 (phaser) in the flagship report are self-contained by design.
* The pair is a stretch item of the PI (EG15, I6; [§6](../../active/REPORT-engine-gaps.md#6-decisions-to-make)).

## Changes

* 2026-11-07, review: the pair's delay is a fixed 128 samples, independent of segmentation; it works within any one
  stage; its place in the PI points to the report.

## Related

ADR-0005; BACKLOG G5; [flagship report §3](../../active/REPORT-flagship-synth.md#3-node-gaps-what-to-build).
