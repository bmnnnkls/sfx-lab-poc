---
status: historical
date: 2026-11-23
note: "Analysis of I4b step 4 (module boundaries) after three failed review rounds (Fable 5.2). The owner chose the redesign in place, decisions 1 to 5 and the Send fix as recommended on 2026-11-23; built in the I4b plan's step 4 and recorded in its ledger. Findings sorted when I4b landed on 2026-12-04."
---
# I4b step 4 (module scopes): why it keeps breaking, and what to build instead

Fable 5.2 analysis, 2026-11-23, of the uncommitted step 4 tree against e6382a0 after rework round 2. Analysis only;
nothing in the repository was changed. Its scratch tests were in the session's scratchpad (`fable/`, not kept in the
repository). The coordinator re-ran `sendnode` and `twoports` and confirmed them.

## 0. Recommendation

**Stop patching. Redesign the boundary inside step 4, keeping steps 1 to 3 and about half of the step 4 tree.**
Replace the buffer refill with one rule: *a boundary buffer always holds what the outside reads, written in place
right after its producer, exactly as a node's own output is faded, cleared or passed in steps 2 and 3.* Only a reader
inside the use is special, and only while the use fades.

* All 20 boundary points in the shipped content take the in-place form with no second signal at all.
* Each remaining case is a static compile-time form, not a runtime schedule.
* Five owner decisions are needed first (section 7). Two are forced whatever is built: cross-stage pairs, and ports
  sharing an inner output.

Patching is not converging: 7, then 6, then 4 blockers from the reviews, plus two more found here in the current tree
and one in committed step 2.

## 1. What was verified and what is inferred

**Run:**

| Script | Result |
|---|---|
| `twoports` | A module with `out` (paired) and `tap` (unpaired) on one inner output: bypassed, a reader of `tap` gets the dry input (0.100) instead of silence (control with its own inner node: 0.000). Rule 5 violated. |
| `inst` | A `whenInactive` bypass→off install while a use fades. Leaving: −32.9 dBFS (gain use), −30.8 (filter use). Entering: −34.8 and −27.8, not reported before. Off→bypass clean (−89 to −93). A plain node is at or below −89 in all four directions. |
| `sendnode` | Committed steps 2 and 3: a plain *Send* switched off by its own `active` cuts its bus contribution after the fade, −23.7 dBFS on the bus. Inside a use switched by the use: −91.1. Inside a use by its own switch: −23.7. |
| `shipped`, `shipped2` | Shipped content: 20 uses, 20 points (15 voice, 5 insert), 0 points with a reader inside the use, 0 nested uses, 0 sinks or Sends inside, 0 socket wires, 7 pairs, 1 refused, 8 uses spanning global+voice, 0 buffers added. |

**Read, not run:** the step 4 diff, ADR-0008, ADR-0010, the plan's Design and step 4. **Inferred:** the cause of the
install failures, predictions for steps 6 to 8, and everything about the proposed design (unbuilt).

## 2. Root cause

In the flat plan one buffer B is one signal. Step 4 makes B stand for up to N+1 signals in a block (the producer's
frames, one boundary variant per nested use), time-multiplexed in one piece of memory: the right variant is loaded
before each reader, the producer's frames restored at the stage's end, the outermost variant published for what runs
after. Correctness is a non-local invariant ("B holds variant k at instant t") that no code owns, and holds only if
every read of B, by anything, at any time, is preceded by the right load. The read sites are open-ended: `ios`,
`aliasIos`, block-mode frame sources, install fade scratches; sums, tables' bindings and routes, switch bindings; pair
inputs and their sums; latency-line feeds of skipped nodes; sinks read by the mix after the stage; Sends; the voice sum,
unison lane sums, both voice→shared boundaries, the global reads; the block-end switch scan and hold settle.

The compiler already enumerates every reader once, by wire. The refill enumerates them again, by moment. Every
blocker is a missing cell of that second enumeration, and a miss fails loudly because B's default content is the
producer's unfaded frames.

Following from it:

1. **Variants keyed by nesting level, not by wire.** Rule 5 is per wire; two ports on one inner output are merged into
   one point (`plan-scopes.ts:203-208`), so an unpaired port passes the bypass (`twoports`).
2. **Exits (sinks, Sends) have no reader identity**, so they get synthetic ones (`SINK_PORT`, `SEND_PORT`,
   `PlanPoint.reader`) and a boundary on someone else's buffer; own/external, paired-around and nesting compose badly.
3. **A pair has no place in the plan**: no node, edge or boundary, so nothing guarantees its source is computed before
   its output, in the same stage, or summed over voices.
4. **State derived twice, switch implemented twice**: per-node flags, group state, `holds`, `live`, `rawValid`,
   `INSIDE_DIRTY`, `wrote` (inferring after the fact); and a use's fade (`scopeGains`, `scopeCommit`, leftover,
   `settleGated`) beside the node's (`fadeOutputs`, `offBlock`, `settleRebypassed`).
5. Independent of the mechanism: **the inside of an off use is not really off.** Latency lines are fed regardless, and
   clearing is keyed on `node.switch`, which Math, Controls and Logic nodes lack.

### The history mapped

| Family | Blockers |
|---|---|
| **F1** one buffer, several signals | R0 multi-source pair input unloaded; R1 gated line fed without loads; open: later-stage inner reader faded twice; new: two ports on one output |
| **F2** exits as reader points on shared buffers | R0 sink replayed its last block; R1 Output reading an outside buffer never silent; Send wrote silence into a shared buffer; Send reading its use's output sent unfaded then cut; R2 nested sink takes `v`'s fade not `u`'s (−2.4) |
| **F3** pairs have no place in the plan | R0 cross-stage pair dropped; R1 sort edge moved voice nodes to shared; R2 refusal written into rule 17, `n_organ`'s default pair refused |
| **F4** the inside of an off use | R0 line went cold; R1 inner-fed line replayed stale frames; R2 mixed input marked `fadesIn` whole (−35.4); switchless inner node never cleared (−35.8) |
| **F5** derived state, second switch implementation | R0 `wrote` read the switch after OFF; install during a use's fade; R2 bypass→off install during the fade (−32.9); new: entering direction (−34.8, −27.8) |
| **F6** rule 5 per wire across stages | R0 shared binding across `newest` fell to 0 |

Nine of nineteen are in F2 and F4, where the tree has per-kind special cases. At least seven of the ten round 1 and 2
blockers are defects in a fix for an earlier one.

### Families with members still open

* F1 verified: two ports on one inner output. Inferred: `publish` decided from `readersOf`, which does not count a
  use's socket bindings or pair inputs in a later stage. Predicted for steps 6 to 8: dormancy's reader lists and sleep's
  silence flags become per variant; `wrote` must learn every new reason a producer did not write.
* F2: more nesting × classification combinations (inferred).
* F4: an inner use's line while an outer use is off; a shared-stage line fed across voice→shared from inside.
* F5 verified: the entering-direction install; reported: a kept use's line looked up by declared pair index.
* Outside step 4, verified: a Send's own `active` clicks (committed step 2); the right fix is at node level.

## 3. Is the buffer refill the wrong abstraction?

Yes: it re-enumerates readers by moment, with the unsafe signal as the default.

**(a) Second views per outer reader** (the Design's original). Removes F1's timing, but adds a like-sized enumeration
of view holders (about fifteen kinds in five files, times N+1 for nesting); a missed holder fails the same loud way;
"which set is in force" is derived state again; F2, F3, F4 unchanged. Not recommended.

**(b) Boundaries as real pass-through steps in a second plan installed on a switch.** The right idea (exits as real
nodes, readers enumerated by the compiler, switching by steps 2 and 3), the wrong delivery: it contradicts ADR-0010
("values never swap; `active` … re-plan the skip masks without re-instantiating"), decision 2 (next block), and
per-voice switching (rule 10). As a hybrid it breaks the absolute invariant.

**(c) Recommended: the boundary in place, the inside as the exception.**

1. **B always holds what the outside reads.** Right after the producer's turn (run or skipped), the use's switch treats
   B as its output: fade in place, clear once, pass the pair into it, crossfade into bypass (what `fadeOutputs`,
   `clearOutputs`, `passPairs`, `mixPairs` do for a node). Nested uses on one output apply innermost first, in place. No
   variant, load, restore or publish. Everything outside (outer nodes, later stages, the voice sum, both boundaries, the
   mix, block-end reads, and steps 6 to 8's dormancy and silence flags) is right with no code. The plan is exactly the
   flat patch's with no appended buffer.
2. **A reader inside the use that reads an exposed output** (a static list per point; empty for all 20 shipped points)
   is the one exception, only while the use fades. Three forms: *exact* (the producer's frames kept in a scratch and
   swapped in around each inside reader's turn: today's `load`, confined and inverted, so a miss reads the faded signal
   for at most 10 ms instead of an unfaded one then a cut); *simplest* (the inside reader reads what the outside reads;
   amends decision 3 for this topology); *static* (a pass-through buffer; the plan is not the flat patch's for that
   module).
3. **Rule 5 per port.** Two ports on one inner output with different pairing: a buffer for the second port, or refused
   by the definition's sanitizer.
4. **Exits are the node's business.** A Send fades its input through the executor's existing scratch
   (`SwitchInputs`, `fadeInnerInputs`) for its own switch and any use around it: fixes the committed step 2 click and
   removes `SEND_PORT`. A sink inside a use is faded in place when its input buffer is its alone, through a buffer of
   its own (`PlanSinkInput`) otherwise: one rule.
5. **A pair is compiled per stage part of the use** (section 4).
6. **The inside of an off use is off, by member index.** Every buffer a member writes is cleared once when the use
   stops; a latency line inside takes the inner input fade on its whole input and is fed silence while off. Replaces
   `fadesIn`, `fedInside`, `clearInside`, `INSIDE_DIRTY`.
7. **One switch implementation.** Split the node's `fadeOutputs` into gains, apply and commit (`scopeGains` and
   `scopeCommit` are already that split) and run node and use through it, with the leftover's fade and
   `settleRebypassed`. The bypass→off install then has one fix. No group state left to resync at an install.

| Requirement | In (c) |
|---|---|
| Absolute invariant | Exact with no added buffer for every point without an inside reader, and for those too under *exact*. |
| Rule 5 holds | B owned, for an outside reader, by the outermost use it crosses that is not plainly running (`HoldLink.scopes`, `chainPhase`, `BoundaryHold.scopes`, kept). |
| Fades | One heard fade at the boundary, in place; the inner input fade as built. |
| Sinks, Sends | Node level, private input; no points. |
| Latency lines | One rule (item 6). |
| Installs | A use's switch is a node switch; a point has a three-state "what B holds", default "work to do", so a new build heals itself. |
| Cost | At rest: a check per producer of a point and per node inside a use. Off: nothing per block. Bypassed: one copy per pair. Fading: one in-place multiply per point. |

**Kept:** `flattenScopes` and `UseScope`; `scopeOrderPatch`, `scopeReads`, `pairLatency`, `joins`; `PlanScope` (members,
parent, points, pairs, `inputFade`); the stand-in node and `setParam` by flat id; gating, first reads, `wakeInside`,
`stopInside`; `fadeInnerInputs`, `innerInputGains`; holds across boundaries; `ScopeSkip`; the `install-match` and
`diff-project` changes; `module-scopes.test.ts`'s behavioural tests as the acceptance suite. **Removed:** groups,
variants, `from`, `publish`, `load`, `raw`, restore and publish passes, reader points, the sink classification,
`INSIDE_DIRTY`, `fadesIn` (about 350 of `scope.ts`'s 765 lines, 130 of `plan-scopes.ts`'s 402, 120 of the 400 added to
`stage-build.ts`, estimated). Steps 1 to 3 untouched apart from the Send fix and the split of `fadeOutputs`.

Removed by construction: F1 (with a decision for the per-port case), F2, F3 (with section 4), F6, F5's derived half;
F4 becomes one rule. Left by case: inside readers under *exact*, with a benign failure mode.

## 4. Cross-stage pairs

**Refusing them is not acceptable under rules 14 and 16 as written.** Neither makes a pair depend on its source's
stage; an unrelated shared reader of the source makes the same bypass work; `PlanScope.refused` reaches nothing
outside `instrument/`, so the patcher offers bypass and plays off; a per-voice filter into a shared delay is the
flagship's own shape; and the rule 17 sentence is an ADR change made without the owner.

Refusing a pair with **no inner path** is rule 14's "pair only what the module processes", but it belongs in the
definition (sanitizer, default-pair rule, *Ports & knobs*), where the UI sees it. Low Light's `n_organ` default pair
(pitch input to audio output) shows why.

For a per-voice filter → shared delay, bypassed:

* **X1, bypass per stage part (recommended).** The voice part passes `in` to the crossing buffer (`f.out`, per voice);
  the existing `sum` boundary adds the voices; the shared part passes the boundary's target to `d.out`. Nothing moves,
  no boundary added, the plan stays flat. Each part delays by its share of the latency. The crossing buffer cannot carry
  processed and dry at once, so the two parts crossfade together (as two bypassed nodes in series do today; the dry
  passes two crossfades) or in order (downstream first into bypass, upstream first out of it). Where several inner
  wires cross, one carries the dry and the others go silent.
* **X2, a real `sum` boundary for the pair's source**, added when the use is set to bypass (structural). Exact fade,
  but the plan's boundaries are not the flat patch's while the use is active, which the invariant forbids.
* Or refusal as a recorded limitation: an owner-decided amendment to rule 14, shown in the patcher (the use offers only
  *off*).

## 5. Why the in-place form is the common case

Of the 20 shipped points none has a reader inside its use; no use is nested; none contains a sink or a Send; none has a
socket wire. Under (c) every shipped use switches with the node's operations and nothing else. The machinery that
produced the blockers is exercised by none of the shipped content, which is why golden never sees it.

## 6. Options

| | Continue patching | Rework within the refill | Redesign (c) |
|---|---|---|---|
| What | Fix the 4 blockers, the entering install, the two-port case | Invert the default, move Sends and sinks to node level, unify the switch code | Section 3(c) |
| Removes | Nothing by construction | F1's loud failure, F2, half of F5 | F1, F2, F3, F6, F5's derived half; F4 to one rule |
| Leaves | Every family open; steps 6 to 8 multiply F1 | Groups, variants, publish; F3 and F4 open | Inside readers (rare, benign) |
| Risk | Not converging | Most of (c)'s work without its simplification | Five decisions first; the in-place exit must compose with the producer's own switch |
| Size | Open-ended | About (c)'s | 2 to 3 engineer sessions and one review round, decisions first; about 600 lines out, 300 in |

## 7. Decisions for the owner

1. An inside reader of an exposed output during the use's fade: *exact* (recommended), *simplest* (amends decision 3),
   or *static* (relaxes the invariant for such modules).
2. Two ports on one inner output with different pairing: a buffer for the second port, or refused at the definition.
3. Cross-stage pairs: X1 (simultaneous or ordered fades), X2, or a recorded limitation surfaced in the UI. Rule 17's
   refusal sentence comes out until this is decided.
4. A pair with no inner path: refused at the definition (sanitizer, default-pair rule, editor); `n_organ`'s default pair
   goes with it.
5. Latency lines inside a use: one rule (inner input fade on the whole input, silence while off).

Separately: a Send's own `active` clicks in committed step 2 (−23.7 dBFS on the bus); it needs a node-level fix and a
row in step 2's Check.

## 8. A test that would have found most of this

A differential test with an oracle: for a generated patch, materialise each use's boundary as explicit switched nodes (a
gain after each output port, before each Send and sink), switch them with the use's schedule, and compare with the use
switched, through the fade and the off period. Generate over reader kind (input, sum, binding, route, switch binding,
pair input, sink, Send), inside or outside, nesting 0 to 2, same stage or later, ports sharing an output, blocks of
128, 37 and 1, and an install at each quarter of the fade. The sink, Send, nested-sink and two-port failures are each
one cell of that grid.
