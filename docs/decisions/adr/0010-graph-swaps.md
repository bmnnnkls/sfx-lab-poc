---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0010: Graph swaps: planned off the audio thread, installed without cutting notes

## Context

* A structural edit (a wire, a node, a module change, the voice count) sends `track/setPatch` or `track/setVoices`.
  `TrackRuntime.setPatch` (`src/core/engine/track-runtime.ts`) then constructs a **new `Instrument`**: it compiles the
  patch once per voice, allocating every node and buffer.
* This happens inside the worklet's `port.onmessage`, which runs **on the audio thread** between render quanta
  (`src/audio/worklet/engine-processor.ts`).
* Consequences: a big patch × 16 voices (32 with ADR-0007) is built in one go on the audio thread, which risks an
  overrun (measured 0.6–1.3 ms warm; 3–5 ms extrapolated for flagship sizes); every sounding note is **cut**, since
  the old instrument is dropped; `setFx` does the same to the insert graph, so a reverb's tail stops dead.
* Users and sound designers edit while playing. The flagship's panel switches engines (ADR-0008) and morphs presets;
  those must never click or cut.

## Decision

### What is a structural change

A **structural change** is anything that would reallocate: a wire, a node, a module definition change, the voice or
unison count (ADR-0007), a channel layout or override (ADR-0006), a `structural` parameter (ADR-0005), the project's
quality setting (ADR-0011). It goes through the swap below. Everything else is a value: a `track/setParam`, a binding
or route value, `active`, a routing node's choice. Values never swap; `active` and routing choices re-plan the skip
masks without re-instantiating (ADR-0008).

### The swap

1. **Plan off the audio thread.** The compiled *plan* (order, stages, buffer slots, parameter and route tables, the
   static dormancy that wiring and `active` imply) is plain data, computed by whoever builds engine commands
   (`diffProject`, on the main thread for the worklet, in the same process for the bounce and the tests) and posted
   with the command, in place of the flat patch. The patch form, a command that carries the flat patch, exists only for
   an engine in the same process made to compile it, for the commands the tests and the tools write by hand. The
   worklet's engine refuses it. The worklet never runs a topological sort or stage planning for a node graph (an
   instrument, an insert graph, the master). A note graph is the exception: its order and its helpers' plan
   (`NoteGraph.sync`, `NoteControlGraph`) are still worked out in the worklet. Per-voice dormancy masks
   and the re-plans for `active` and routing choices are bit-mask walks over the plan, done in the worklet (ADR-0008).
2. **Instantiate in slices.** The worklet builds the new instances across several render quanta, within a budget of
   work per quantum, calibrated to 0.3 ms, while the old plan keeps playing. Work is counted in units: a node instance
   placed is one, and a node whose `create` is heavy declares more (`buildUnits`, ADR-0005). Everything else a build does
   is counted the same way: the voices put together, the automation over the instances, the sets made during the build,
   and the install itself. So no step is bigger than the budget but a single heavy `create`, or an install that plays
   many sets made in the build's last blocks (at most one per parameter, route and sample of the plan). The budget is
   a constant in the code, chosen from the build harness's measurements so that a slice of the flagship voice's build
   stays under 0.3 ms on the reference machine. A budget of work is deterministic and needs no clock; it bounds the
   work, not a garbage collection that falls in a slice. With no budget set, a build finishes inside its command:
   before the engine's first render, in a bounce, in the tests. The worklet sets the budget once it has prepared.
   * Voices and their unison lanes are built in background slices: the first voice first, then the rest within the
     budget. A note that finds no voice built yet takes a built one, by ADR-0007's steal rules. Nothing is built at
     note-on.
   * Buffers come from the new graph's own pool, one `ArrayBuffer` per graph and build (ADR-0005). The old pool is
     dropped at the install.
   * A change of the voice or lane count adds or removes voices or lanes this way; it is not a whole swap.
3. **Install with continuity.**
   * Kept instances (rule 5) **move** into the new plan at the swap block, with their state: held notes keep
     sounding, envelopes go on from their current level, a reverb keeps its buffers.
   * New and rebuilt instances start from `reset()` and see a held note as a note-on (a new envelope attacks).
     Removed instances drop.
   * When the edit changes a **sounding** path, the track's output ducks: a 5 ms fade out, the swap, a 5 ms fade in.
     An edit off the sounding paths (an unconnected node, a change downstream of nothing audible) swaps without a
     duck.
   * Insert graphs swap the same way.
4. **Identity.** Node ids, after flattening, are the key that matches old and new instances. A node keeps its instance
   and state when its id and type are unchanged **and** nothing in its `NodeSetup` changed (structural parameters,
   channels, layout, quality; ADR-0005); otherwise it is rebuilt. Module scopes (ADR-0008) keep inner ids stable while
   the module's definition is unchanged.

## Options considered

* **Compile in a worker and transfer instances.** JS objects can't be transferred into an AudioWorklet; only data can.
* **Keep building on the audio thread, but faster.** It still cuts notes, and still risks one long quantum.
* **A true crossfade from the old plan to the new.** Both would run at once, so every kept node would need a state copy
  (`copyState` on every node) and double memory during the swap. The duck gets a click-free swap for none of that.
* **Structural parameters set on the audio thread** (reallocating in a setter). An allocation on the audio thread for
  the sake of one setter; the swap already exists.
* **A plan from the command builder, sliced instantiation, and an install that moves instances by identity and ducks
  sounding-path edits (chosen).**

## Consequences

* Patching while playing becomes seamless: a feature for a lab, and a requirement for preset browsing on the
  flagship.
* The engine needs a "pending plan" state and a swap scheduler per graph, plus tests: a held note survives a rewire; no
  quantum places more than its budget of work while building a 32-voice patch; a reverb tail survives an insert-graph
  edit off its path untouched, and an edit on its path with a 10 ms dip; no click on a swap (a measured discontinuity);
  a changed delay maximum rebuilds only that node.
* Partial overlap with BACKLOG P1 (the first-callback overrun): building up front at prepare time can go through the
  same slices.

## Related

ADR-0005 (plans, `reset`, `NodeSetup`), ADR-0006, ADR-0007, ADR-0008, ADR-0011; BACKLOG P1;
[engine gaps](../../active/REPORT-engine-gaps.md) (EG12, EG13).
