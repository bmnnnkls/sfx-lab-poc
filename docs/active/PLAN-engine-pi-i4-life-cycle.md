---
status: active
date: 2026-11-07
note: "Iteration 4 of the engine PI (BACKLOG X1): the graph's life cycle. A draft outline; the full plan is written when I3b lands."
---
# Plan: engine PI, I4, the graph's life cycle (draft outline)

Builds [ADR-0010](../decisions/adr/0010-graph-swaps.md) (plans from the command builder, sliced instantiation,
swaps by identity with a duck) and [ADR-0008](../decisions/adr/0008-switching-parts-off.md) (`active` and
`whenInactive`, bypass pairs, dormancy, routing nodes, sleep), plus per-track event offsets (EG19, ADR-0005's "blocks
and events"). The UI gets a coarse proposal, refined in the review.

## Goal

* `compilePlan` runs where commands are built; `track/setPatch`, `track/setFx` and `master/setFx` carry the plan;
  the worklet instantiates in slices within a per-quantum budget and installs by node identity, moving kept
  instances with their state, resetting rebuilt ones, ducking a sounding path for 10 ms. Voices and lanes are built
  in the background; a change of their count adds or removes, never swaps.
* `active` (a generated, bindings-only parameter with a socket) and `whenInactive` on every node and module use,
  with 5 ms fades (or the node's `fadeMs`), bypass pairs delayed by `latencySamples`, scopes and boundary points in
  `flattenPatch`, note modules releasing their notes; `PatchNode.bypassed` goes.
* Dormancy backward, forward and per voice as skip masks over the plan; declared-tail sleep in shared and insert
  stages with silence flags on buffers; *Audio selector*, *Audio router*, *Crossfader* and *Audio switch*.
* Note events carry a frame offset; only the instrument whose event it is splits its voice stage; the mix renders whole
  blocks.
* Note events are pooled records with numeric identities, from the clip launchers and the arrangement through the note
  effects (`notefx`: arpeggiator, echo, the stateless effects, `childIdentity`) to the voice pool, so a block that
  schedules notes allocates nothing (I1 step 7 left them: `NoteEvent` objects, identities built with `JSON.stringify`,
  per-call lists; 1368 B a block in *Drop* by the probe at the end of step 7). The allocation probe's scene rows then read 0.

Exit criteria (the report's I4 row): O3 (a held note survives a rewire; a reverb tail survives an unrelated insert
edit; no quantum above budget while building a 32-voice, 80-node patch, by the worklet trace) and O4 (a disabled or
dormant branch measures 0 µs; switching is click-free; an idle effect sleeps after its tail and wakes without a
click); an idle reverb return sleeps and wakes; velocity layers switch per voice; the allocation probe reads 0 over
every scene, note events included; no regression in the arrangement-loop audio spec or the MIDI recording timing specs.

## Design (bullets)

* One `ArrayBuffer` per track (ADR-0005), carved for the whole track's plan once the command carries it; I1 has one
  per graph (an instrument track has two or three, rebuilt independently).
* The pending plan state and a swap scheduler per track in `track-runtime.ts`; the pool sized for two generations;
  the budget 0.3 ms per quantum, raised when the engine's own render time leaves room.
* The plan carries producer and consumer lists so the worklet can recompute masks; `active` values and routing
  choices re-plan the masks without a swap.
* `active` in `PatchNode.params.active` and in a module use's params; `whenInactive` on the node; `ModuleDefinition.bypass`
  pairs with a default pair for one-in-one-out modules; the library's signature includes `whenInactive` and drops
  `bypassed`.
* The sleep detector per node (input below −100 dBFS for longer than `tailSeconds`); never for generators,
  `sideEffects` or modulated parameters.
* The routing nodes as `layout`-agnostic lifted nodes with a crossfade time; the 50 ms rule suspends dormancy under
  fast modulation.
* **Coarse UI proposal.** A power control in the node header (click: on or off; right-click or long-press: bypass
  where pairs exist); greyed inactive, hatched dormant with a tooltip naming the cause, a moon for sleeping; routing
  node cards show their choice; a banner in the module editor; the bypass pairs listed under *Ports & knobs*. Built on
  round 13a's `data-power` states and tokens.

## Steps (sketch)

Plans in commands and the pending state; sliced instantiation; identity install and the duck; background voices;
`active`, `whenInactive` and fades; module scopes, boundary points, bypass pairs, note modules; dormancy masks
(static, then per voice); sleep; the routing nodes; event offsets with pooled note events and numeric identities; the
patcher's power control and styling; docs, baselines, references retaken.

## Decisions to sign off (to be filled in)

The per-quantum budget and its adaptation; the pool's second generation against a fresh `ArrayBuffer` per swap; the
crossfade defaults of the routing nodes; whether *Audio switch* stays when every node has `active` (it switches a wire
path, so yes unless the review finds it redundant); the duck's 5 ms halves against a longer dip for inserts with long
tails.

## Changes made while implementing

(none yet)
