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

One value edit is structural because it changes what the plan compiled: under a route with a set polarity
(ADR-0004), the conversion is chosen from the polarity class of the route's source, so a Control's, an XY Pad axis's
or a Switch's range edited from one class to the other (0..1 and −1..1) goes through the swap, and its value follows
as a value. Every other range edit is a value.

### The swap

1. **Plan off the audio thread.** The compiled *plan* (order, stages, buffer slots, parameter and route tables, the
   static dormancy that wiring and `active` imply) is plain data, computed by whoever builds engine commands
   (`diffProject`, on the main thread for the worklet, in the same process for the bounce and the tests) and posted
   with the command, in place of the flat patch. The patch form, a command that carries the flat patch, exists only for
   an engine in the same process made to compile it, for the commands the tests and the tools write by hand. The
   worklet's engine refuses it. The worklet never runs a topological sort or stage planning for a node graph (an
   instrument, an insert graph, the master). A note graph is the exception: its order and its helpers' plan
   (`NoteGraph.sync`, `NoteControlGraph`) are still worked out in the worklet. Per-voice dormancy masks
   and the re-plans for `active` and routing choices are walks over the plan's reader lists, done in the
   worklet (ADR-0008).
2. **Instantiate in slices.** The worklet builds the new instances across several render quanta, within a budget of
   work per quantum, calibrated to 0.3 ms, while the old plan keeps playing. Work is counted in units: a node instance
   placed is one, and a node whose `create` is heavy declares more (`buildUnits`, ADR-0005). Everything else a build does
   is counted the same way: the voices put together, the automation over the instances, the sets made during the build,
   and the install itself. So no step is bigger than the budget but a single heavy `create`, or an install that plays
   many sets made in the build's last blocks (at most one per parameter, route and sample of the plan), or an install
   that waits at the bottom of its duck or for its inputs' fades down (rule 3): that one is taken first at the block's
   edge where they are done, alone, even past the budget, so a dip lasts 10 ms and at most a block more. Builds that
   reach their duck together shared one block's budget, so in practice such a burst stays within one block's budget too
   (measured: never more than 48 units in a quantum). The budget is
   a constant in the code, chosen from the build harness's measurements so that a slice of the flagship voice's build
   stays under 0.3 ms on the reference machine. A slice of the shipped content's builds may take about 0.6 ms at its 99th
   percentile, accepted for now (BACKLOG X31). A budget of work is deterministic and needs no clock; it bounds the
   work, not a garbage collection that falls in a slice. With no budget set, a build finishes inside its command: before
   the engine's first render, in a bounce, in the tests. It is installed there too, unless it ducks a graph that has
   played or fades down an input there (rule 3): then it is installed at the block's edge after the dip or the fade,
   about two blocks on. The worklet sets the budget once it has prepared.
   * Voices and their unison lanes are built in background slices: the voices that sound first (the first voice when
     none does), then the voice the pool hands a note next (the lowest that does not sound and is not a spare) and one
     spare, then the install, then the other spares and the other voices within the budget, into the instrument that
     runs, with what the other builds leave of each block. So the first note after the install takes a free voice, in
     the slot a fully built instrument gives it, and the first steal fades its victim. Once the install's wait has begun
     those two are all it has: a note that takes one then holds nothing up, and the dip keeps its length. A note that
     finds no voice built free takes a built one, by ADR-0007's steal rules; until a second spare is built, a steal
     made while the first steal's victim fades cuts. With nothing it can steal (every built voice a spare or fading) it
     takes a free built spare, and with no voice built it is not played. Nothing is built at note-on.
   * Buffers come from the new graph's own pool, one `ArrayBuffer` per graph and build (ADR-0005). The old pool is
     dropped at the install.
   * A change of the voice or lane count adds or removes voices or lanes this way; it is not a whole swap. Every copy
     both layouts have is kept, with its note. While the install waits, the pool hands out only the voices the build has
     built. Before the install the voices in slots the new pool no longer has let their notes go and fade over 3 ms, as
     stolen voices do; lanes taken away ramp down over the lanes' own 10 ms, and with the spread taken to 0 each lane's
     pan ramps to the centre over the same 10 ms; the install waits for these as it waits for a fade down (rule 3).
     At the install, while more voices sound than the new count, those the steal's order takes fade out over 3 ms.
     Lanes added ramp in from 0, and are new instances: they see a held note as a note-on (a new envelope attacks, a
     sampler plays from its start).
3. **Install with continuity.**
   * Kept instances (rule 5) **move** into the new plan at the swap block, with their state: held notes keep
     sounding, envelopes go on from their current level, a reverb keeps its buffers.
   * New and rebuilt instances start from `reset()` and see a held note as a note-on (a new envelope attacks).
     Removed instances drop.
   * **No step enters a state.** At an install over a graph that has played, a node that keeps its input in its
     state (a delay line, a reverb, a filter, a comb, an EQ: any node that declares a tail or a gap) fades every
     **changed audio input** (`carries: 'audio'`; parameter inputs ramp by ADR-0004) linearly over the duck's 5 ms,
     whether or not the install ducks:
     * a new or rebuilt one: every audio input, from 0 up after the install, whatever feeds it;
     * a kept one whose input changes (rewired; a node added, retyped or rebuilt in front of it, or set to play another
       sample, track or tuning; a new source into it): that input fades down to 0 before the install, in the running
       graph, with the duck when it ducks, and up from 0 after it, from the new source if it has one. An install that
       does not duck waits for those fades down, as one that ducks waits for its duck. A kept node's sample, track and
       tuning are compared as it plays them now: a sample picked in the app reaches the running node without a plan. Two
       changes are not installs and stay outside this rule: a live `track/setSample` (the sampler switches at its
       playing position) and an edit of a tuning file's data (`tuning/setFile`). A crossfade from the old source to the
       new under the dip is not possible: after the install the old source no longer runs. An input changes with any
       change upstream of it, through kept nodes, up to a kept node that fades it: that node's output goes on without a
       step. Its unchanged inputs are untouched, so a kept node with nothing changed upstream renders bit for bit as
       before;
     * a fade still running at the next install carries on from where it is, not cut short;
     * an insert graph's input that is silent because its owner's duck is all the way down at the install (and only
       then) needs no fade in a node whose faded inputs come only from the graph's input: they rise with the owner's
       fade, and a second ramp in series would double the bend where the two end. An input behind a kept node that
       keeps its input in its state does not come only from the graph's input: that node's tail is not silent;
     * a voice that starts a note from silence, or is reset, moves its fades to their end (a fade up to full, a fade
       down held at 0): nothing sounded into its state. A sounding voice that starts again (a mono note change) keeps
       its fade. The install waits only for the voices that run.

     The bound the tests hold for this rule is relative to the duck's corner, not an absolute level, and is taken on
     the difference from the same render without the edit: two and a half corners, a corner counted with the tone's
     own slope across it, which adds to it as the pitch rises. A tone of peak A through the fades bends by A over
     5 ms at each corner, and by twice that where two ramps start or end together: an input fading down with the duck,
     at the start of the dip; an input fading up with it, at the end; an instrument's duck and its insert graph's, at
     both. The "no click" rows of a 110 Hz sine at −20 dBFS hold −60 dBFS as well, just above two corners there.
   * When the edit changes a **sounding** path, the graph's output ducks (the output of the graph that swaps: an
     instrument's mix before its insert graph, an insert graph's output, the master's): a 5 ms fade out, the swap, a 5 ms
     fade in.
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
  a changed structural parameter (the reverb's spread; with the downmix's layout, the only structural parameters there
  are) rebuilds only that node.
* Partial overlap with BACKLOG P1 (the first-callback overrun): building up front at prepare time can go through the
  same slices.

## Related

ADR-0005 (plans, `reset`, `NodeSetup`), ADR-0006, ADR-0007, ADR-0008, ADR-0011; BACKLOG P1;
[engine gaps](../../active/REPORT-engine-gaps.md) (EG12, EG13).
