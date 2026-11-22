---
status: active
date: 2026-11-17
note: "Iteration 4b of the engine PI (BACKLOG X1): switching parts off. A draft outline, reviewed with I4a's full plan on 2026-11-17 (the decision rows below are open); the full plan is written when I4a lands."
---
# Plan: engine PI, I4b, switching parts off (draft outline)

Builds [ADR-0008](../decisions/adr/0008-switching-parts-off.md) (`active` and `whenInactive`, bypass pairs, module
scopes, dormancy, routing nodes, sleep) on [I4a](../archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md)'s plans in the commands and installs
by identity. The second half of the report's I4. The UI gets a coarse proposal, refined in the review.

## Goal

* `active` (a generated, bindings-only parameter with a socket) and `whenInactive` on every node and module use, with
  5 ms fades (or the node's `fadeMs`), bypass pairs delayed by `latencySamples`, and ADR-0008 rule 5's reads (silence,
  0 on a route, the last value on a binding). `whenInactive` is structure and goes through I4a's install; `active`
  is a value. `PatchNode.bypassed` goes, and a note effect's switch no longer restarts its graph.
* Module uses as scopes with boundary points in `flattenPatch`; `ModuleDefinition.bypass` pairs with the default pair;
  nesting; note modules releasing the notes they made.
* Dormancy backward, forward and per voice as skip masks over the plan, recomputed in the worklet from the plan's
  consumer and producer lists; declared-tail sleep in shared and insert stages with silence flags on buffers.
* *Audio selector*, *Audio router*, *Crossfader* and *Audio switch*.
* The power control and the inactive, dormant and sleeping looks in the patcher.

Exit criteria (the report's I4 row, its O4 half): a disabled or dormant branch measures 0 µs; switching on, off and
bypass is click-free; an idle effect sleeps after its tail and wakes without a click; an idle reverb return sleeps and
wakes; velocity layers switch per voice, and two voices on different layers each run only their own; a bypassed
module with latency inside stays aligned with a parallel dry path; a note module switched off or bypassed leaves no
note hanging; two uses of one module switch independently and an outer bypass overrides inner switches; a patch with
every use active renders bit for bit as its flattened form does today.

## What the inventory found (2026-11-17)

* **The contract's fields exist as types and nothing reads them.** `generator` (10 nodes), `sideEffects` (7),
  `tailSeconds` (7), `gapSeconds` (2) are declared; `bypass`, `fadeMs`, `wake`, `latencySamples` and `DspNode.silent`
  by no node. Only the bounce reads a declaration (`declaresGap`). No shipped node has a latency, so the bypass delay
  is tested with a node made for the test.
* **`bypassed` works for six note effects only** (`NodeShape.bypassable`: one notes input, one notes output). It is in
  the note graph's `structureOf`, so a toggle rebuilds every processor, sends an all-off and ends the track's notes.
  The sanitizer drops it on sound nodes and module uses; `flattenPatch` would copy a use's flag onto its inner nodes.
  No shipped content sets it. It has a slot in `assetSignature` and `graphShape`, in all 272 pinned signatures.
* **Flattening leaves no trace of a use** but the id prefix `<use id>/<inner id>`: a use's port is re-pointed at one
  inner `PortRef`, its knob values are written into the inner nodes, nesting is repetition. Seventeen callers read the
  flat patch's nodes and wires. `ModuleDefinition` has `id`, `name`, `patch`, `inputs`, `outputs`, `knobs`.
* **A use's own parameters are not control targets.** Snapshots, presets and morphs key a value by the path of uses
  and the inner node's parameter (`ControlTarget`), and `enumerateControlTargets` emits nothing for the use itself.
  A morph holds options, switches and selectors at the midpoint; a plain boolean flips there through the step's
  rounding, by no rule of its own.
* **No cancel by node or module exists.** A `NoteScope` is a source and a channel; a generated note's path is never
  looked at. ADR-0008 rule 19's "existing scoped cancel" does not reach a module's notes.
* **The UI hooks are there and unused**: `data-power` (`off`, `bypass`, `dormant`, `sleeping`) and its tokens in the
  three themes, the icons `power`, `sleep`, `dormant`, `bypass`; only the gallery sets the attribute. A node card's
  header has no power control; bypass today is a checkbox in the property editor and the action `nodes.bypass`.
* **A *Routing* category exists** with nine nodes (the graph ends, *Send*, *Track audio*, *Downmix*).

## Design (bullets)

* **`active` as a parameter of every definition** (decision 1), appended by the registry after the node's own, so the
  plan, the tables, presets, snapshots, morphs and automation carry it with no second mechanism; hidden from the
  parameter rows, shown as the header's power control. A use's `active` is a parameter of the use and becomes a
  control target (the first a use has of its own).
* **When a switch takes effect** (decision 2): `active` values and routing choices are read at a block's end and
  apply from the next block's start, where the fade begins and the masks already account for them, so a consumer
  never reads a producer that was still asleep. A voice's first block runs every branch awake and snaps its switches
  from its sources' frame 0; its mask applies from its second block.
* **Fades at the outermost switched unit** (decision 3): a use fades at its boundary outputs while its inner nodes
  run on to the fade's end; a node inside it does not fade again.
* **What a part that is not running leaves behind**: its outputs cleared once and flagged, per buffer and copy:
  silent to an input and to a route, held to a binding, whose table keeps the value it read last before the fade
  began.
* **Scopes** (decision 4): `flattenPatch` returns its nodes and wires as today and, beside them, the scopes: each
  use's id path, its `active` and the wires into its socket, its `whenInactive`, its ports' inner ends and its pairs.
  Membership is the id prefix. A boundary point is a record of the plan, not a node: an active use's outputs are read
  in place.
* **Masks.** Per stage and per copy of the voice stage (decision 6), recomputed by a walk over the plan's consumer
  and producer lists when a switch or a choice changed. Dormancy runs inside the voice, shared and insert stages and
  across the voice→shared boundary; the global stage's nodes run unless switched off themselves (decision 5).
* **Sleep.** A scan for −100 dBFS at a stage's entries (*Track in*, *Return in*, the boundaries' targets), flags from
  there on; a node's tail from the values it holds when its input falls silent (BACKLOG X20); never for generators,
  `sideEffects`, infinite tails or a parameter a running source modulates.
* **Note effects and note modules**: `active` is a value set like any note parameter, through the helper graph when
  wired; off releases what the processor made (each processor knows its sounding and pending notes), bypass passes
  the input on (decision 11).
* **The routing nodes** as lifted nodes of the *Routing* category with a block-rate choice and a crossfade time; the
  50 ms rule keeps every branch awake while a choice has not held that long.
* **An output nothing reads** (BACKLOG X23): the plan knows it, and a node may skip it; ADR-0005's `NodeIO` says how
  (decision 14).
* **Coarse UI proposal.** A power control in the node header (click: on or off; right-click or long-press: bypass
  where pairs exist); greyed inactive, hatched dormant with a tooltip naming the cause, a moon for sleeping; routing
  node cards show their choice; a banner in the module editor; the bypass pairs listed under *Ports & knobs*. Built on
  round 13a's `data-power` states and tokens, fed by a per-node state in the status.

## Steps (sketch)

`active`, `whenInactive`, fades, the reads and the wake on nodes, with bypass pairs and their latency, and the note
effects; module scopes, boundary points, the definition's pairs, nesting, note modules; the masks from the plan's
lists, backward and forward; per voice; sleep and the silence flags; the routing nodes; the patcher's power control
and styling; the cost pass (the preset rows of X23, the unread outputs), docs, baselines, references retaken.

## Decisions to sign off (open; completed with the full plan)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | Where `active` lives | A parameter the registry appends to every definition, stored in `params.active` | A field of its own beside `params`: presets, morphs, automation and the tables each need a second path |
| 2 | When a switch takes effect | At the next block's start (up to 2.7 ms late), the masks and the fade together; a voice's first block all awake | Inside the block the value changes in: a consumer can read a producer the mask left asleep |
| 3 | What fades when a module switches | Its boundary outputs only | Every inner node: a chain fades several times over |
| 4 | Module boundaries in the flat patch | Scopes beside unchanged nodes and wires; boundary points as plan records | Boundary pseudo-nodes in the flat patch: its seventeen readers and every signature see them |
| 5 | Dormancy in the global stage | None: its nodes cost one frame a block; an explicit off still applies | Masks there too, across every voice's readers |
| 6 | A voice's mask with unison | Per lane copy | One per voice, read by all its lanes: a lane's own position or random value could not switch |
| 7 | Which nodes declare bypass pairs | Every sound node with one main audio input and output (the filters, the effects, *Downmix*), a width change through the downmix table | Effects only |
| 8 | The selector's and the router's ports | Eight, fixed; an unwired port costs nothing | Four; or a structural count, which the patcher's ports do not support |
| 9 | The crossfade defaults | 5 ms for the selector, the router and the switch, 0 to 100 ms; the crossfader has none | 10 ms |
| 10 | *Audio switch* beside `active` | It stays: it switches a wire's path, and a patch can show it | Dropped as redundant |
| 11 | A note module's notes when it switches off | Each processor releases what it made; a toggle is a value and no longer restarts the graph | A cancel by the path's tokens: I4a's identities hash the path |
| 12 | The sleep detector | A scan at the stage's entries, flags after | A scan at every node |
| 13 | The tail a sleep and a wake read (X20) | From the held values when the input falls silent | The stored values, as the bounce reads them |
| 14 | An output the plan leaves unread (X23) | Marked in `NodeIO`; a node may skip it, the Note node does | No buffer for it: every node checks for null |
| 15 | `whenInactive` in the signatures | In `bypassed`'s slot until I6's bump, so the 272 pinned signatures and the links hold | A new key now: every signature and link changes twice |
| 16 | What I4b defers if time runs short | The *Audio router* and the *Crossfader*: the selector and the switch cover the flagship's layers and engine slots | Sleep |

## Changes made while implementing

(none yet)
