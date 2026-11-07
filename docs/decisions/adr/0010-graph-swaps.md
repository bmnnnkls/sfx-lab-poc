---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0010: Graph swaps: built off the critical path, installed without cutting notes

## Context

* A structural edit (a wire, a node, a module change, the voice count) sends `track/setPatch` or `track/setVoices`.
  `TrackRuntime.setPatch` then constructs a **new `Instrument`**: it compiles the patch once per voice, allocating
  every node and buffer.
* This happens inside the worklet's `port.onmessage`, which runs **on the audio thread** between render quanta
  (`audio/worklet/engine-processor.ts`).
* Consequences:
  * A big patch × 16 voices (32 with ADR-0007) is built in one go on the audio thread, which risks an overrun.
  * Every sounding note is **cut**: the old instrument is dropped.
  * `setFx` does the same to the insert graph, so a reverb's tail stops dead.
* Users and sound designers edit while playing. The flagship's panel switches engines (ADR-0008) and morphs presets;
  those must never click or cut.

## Decision

1. **Plan on the main thread.** The main thread computes the compiled *plan*: order, stages, buffer slots, parameter
   and route tables, and the static dormancy that wiring and `active` imply. It is plain data and is posted with the
   command. The worklet doesn't run topological sorts or stage planning. Per-voice dormancy masks and the re-plans
   for `active` and routing choices are bit-mask walks over the plan, done in the worklet (ADR-0008).
2. **Instantiate in slices.** The worklet builds the new instrument's node instances across several render quanta,
   within a time budget per quantum (for example 0.3 ms), while the old instrument keeps playing.
   * Voices (and their unison lanes, ADR-0007) are built in background slices: the first voice first, then the rest
     within the budget. A note that finds no voice built yet takes a built one, by ADR-0007's steal rules. Nothing
     is built at note-on.
   * Buffers come from per-track pools.
   * A change of the voice count or the unison count adds or removes voices or lanes this way; it is not a whole
     swap.
3. **Install with continuity.**
   * Kept instances (rule 5) **move** into the new plan at the swap block, with their state: held notes keep
     sounding, envelopes go on from their current level, a reverb keeps its buffers.
   * New nodes start from `reset()` and see a held note as a note-on (a new envelope attacks). Removed nodes drop.
   * When the edit changes a **sounding** path, the track's output ducks: a 5 ms fade out, the swap, a 5 ms fade in.
     An edit off the sounding paths (an unconnected node, a change downstream of nothing audible) swaps without a
     duck.
   * Insert graphs swap the same way.
4. **Parameter-only changes never swap.** They are `setParam`, binding and route value updates, as today.
   `active` changes and routing choices re-plan without re-instantiating (ADR-0008).
5. **Identity.** Node ids, after flattening, are the key that matches old and new instances. A node whose id and
   type are unchanged keeps its instance and state. Module scopes (ADR-0008) keep inner ids stable while the module's
   definition is unchanged.

## Options considered

* **Compile in a worker and transfer instances.** JS objects can't be transferred into an AudioWorklet; only data can.
* **Keep building on the audio thread, but faster.** It still cuts notes, and still risks one long quantum.
* **A true crossfade from the old plan to the new.** Both would have to run at once, so every kept node would need a
  state copy (a `copyState` on every node) and double memory during the swap. The duck gets a click-free swap for
  none of that.
* **A plan from the main thread, sliced instantiation, and an install that moves instances by identity and ducks
  sounding-path edits (chosen).**

## Consequences

* Patching while playing becomes seamless. That is a feature for a lab, and a requirement for preset browsing on the
  flagship.
* The engine needs a "pending instrument" state and a swap scheduler per track, plus tests:
  * a held note survives a rewire;
  * no quantum exceeds the budget while building a 32-voice patch;
  * a reverb tail survives an insert-graph edit off its path untouched, and an edit on its path with a 10 ms dip;
  * no click on a swap (a measured discontinuity).
* Partial overlap with P1 (the first-callback overrun). Building up front at prepare time could also go through slices.

## Changes

* 2026-11-07, review: kept instances move into the new plan and sounding-path edits duck for 10 ms, instead of a
  crossfade that would need state copies; voices and lanes are built in background slices, never at note-on; new
  nodes start from `reset()`; per-voice dormancy stays in the worklet; ids compared after flattening.

## Related

ADR-0005 (plans, `reset`), ADR-0008; BACKLOG P1; [engine gaps](../../active/REPORT-engine-gaps.md) (EG12, EG13).
