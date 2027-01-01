---
status: historical
date: 2026-11-28
note: "Analysis of I4b step 6 (dormancy) after two review-and-rework rounds each ended with new blockers (Fable 5.2). Analysis only. The owner chose option C on 2026-11-28; built in the I4b plan's step 6 and recorded in its ledger. Findings sorted when I4b landed on 2026-12-04."
---
# I4b step 6 (dormancy): why it keeps breaking, and what to build instead

Fable 5.2 analysis, 2026-11-28, of the uncommitted step 6 tree on `feat/engine-pi` at `2d36e9e` (after rework round 2).
Nothing in the repository was changed. The scratch tests are in `/tmp/claude-502/fable-dorm/` (seven test files, a
`common.ts` and a `vitest.config.mts`; a scratch directory, not kept in the repository, and the line numbers below are
those of the uncommitted tree as it then was, since rewritten); each is run with
`cd /tmp/claude-502/fable-dorm && npx vitest run --config /tmp/claude-502/fable-dorm/vitest.config.mts <name> --silent=false`.

## 0. Recommendation

**Do not finish step 6 by fixing blockers 8 and 9. Rebuild the runtime half of it (not the plan's lists, not the walk's
conditions) on four rules, and change one sentence of ADR-0008 rule 6.**

Seven further faults of the same families were predicted from the code and all seven reproduce on the current tree
(section 4): four clicks between −20.3 and −35.8 dBFS, a delay that plays 1.1 s old echoes at −20 dBFS out of silence,
a voice that starts differently after an install, and bursts of stale input recorded by installs. The step's own four
test files pass (58 tests) while they fail. The count is now nine blockers, one saving that was built and removed, and
seven more: patching is not converging.

The four rules, each replacing something that produced faults:

1. **A node's dormancy state lives with the node**, in the state an install already shares with a kept node, as the
   switch's does. An install then carries nothing by cases: it runs the ordinary walk at the adopt. A kept dormant node
   stays dormant through an install, as a kept part that is off stays off.
2. **One stop and one wake**, whoever asks (the node's own switch, a use around it, dormancy, a plan that no longer
   hears it, later sleep). The stop records "when it last ran" once, and only if the node ran since its last stop.
3. **One path for a node's input gain**: every fade in force (an install's, a use's, the switch's, dormancy's)
   contributes a gain and the gains multiply. No pair of fades is combined by a case of its own.
4. **A node that keeps its input in its state and wakes from dormancy is reset, and takes its input in over one
   fade.** It is no longer frozen and resumed. The fade out before dormancy, the "held" nodes, the fade's turn and every
   judgement of an absence by dormancy go. Rule 6's freeze stays for the explicit switch, where the user asked for it.

Rule 4 is the owner's decision (it changes what a dormant delay or reverb sounds like when it comes back: empty, not
with what it held). Rules 1 to 3 are needed whichever way that goes; without rule 4 they are option B of section 7.

The oracle (section 6): a second render in which the test itself skips, resets and fades each node at the node's own
boundary, on the schedule the rules give, compared with the walked render within 1e-6 through every wake.

## 1. What was verified and what is inferred

**Run on the working tree** (all in `/tmp/claude-502/fable-dorm/`; "static" is the same patch and schedule compiled
with `dormancy: 'static'`, "off" with `dormancy: 'off'`; clicks are the largest second difference of the wet signal on
the 110 Hz sine at −20 dBFS, the measure the plan's checks use, bound −60 dBFS):

| Test | What it does | Result |
|---|---|---|
| `t1` | A delay inside a use, its only reader (a gain inside the use) switched off; the use switched off one block into the delay's input fade into dormancy; both on again 16 blocks later. | **−27.5 dBFS** (static −90.9). Clean (−90.1) in the other seven of the eight blocks tried. |
| `t2c` | A delay dormant for 60 blocks; an install rewires its input (through a new gain); its reader comes back 19 blocks later. | **−20.3 dBFS** (static −70.3). The same install adding a loose LFO instead: −83.8. |
| `t2` first test | The same rewiring install at blocks 43 to 46 (the delay's fade into dormancy is in 43 and 44). | −59.1, **−30.1, −26.4, −22.9 dBFS** (static −66.7 to −61.8). |
| `t2` second test | The delay's own switch goes off during its dormancy fade, an install that changes nothing of it in that fade. | **−20.4 dBFS** worst (static −89.7); −30.1, −27.5 and −58.7 in three more of nine cells. |
| `t3` | A running delay that an install stops hearing while the sine runs on; a second install hears it again 3, 10 and 40 blocks later (inside its tail). | **−35.8, −35.8, −35.6 dBFS**, 2400 frames (the delay time) after the second install. With dormancy off: −96.1. |
| `t6` | A delay inside a use, dormant for about 425 blocks (its tail is 286) with silence in; the use switched off and on; then its reader on. | **Not reset; peak 0.1 (−20 dBFS) of echoes from 1.1 s before, out of silence.** Without the use's off and on: reset, peak 0. Static: 2.6e-8. |
| `t4b` | A voice whose comb was dormant when the note ended; the voice idle; an install; the next note from silence. | **Comb not reset: its largest output in the new note 6.81** (the oscillator off, so all of it is the last note's). With no install: reset, 0. |
| `t7` | A delay dormant for 400 blocks with the sine running; one or three installs that change nothing of it; its reader on. | Before its first new echo it plays **−41.4 dBFS after one install, −25.9 dBFS after three**; with no install, 0. |
| the reviewer's `scratch-k` (`GAP=10`, in `/tmp/claude-502/s6r2-review-k/tree`, whose `dormancy.ts`, `switch.ts`, `executor.ts`, `stage-build.ts`, `plan-dormancy.ts` and `scope.ts` are byte for byte the working tree's) | Blocker 8. | Reproduces: the switch stays `LEAVING` for 400 blocks, one reset at the re-hearing install after 10 blocks. |
| `dormancy.test.ts`, `plan-dormancy.test.ts`, `shipped-dormancy.test.ts`, `dormancy-differential.test.ts` | The step's own tests. | 58 of 58 pass. |

**Read, not run:** `dormancy.ts`, `plan-dormancy.ts`, `switch.ts`, the diff of `executor.ts`, `stage-build.ts`,
`instrument.ts`, `fx-graph.ts`, `plan.ts`; `scope.ts` where it stops and wakes members; the plan's Goal, Design, steps
6 to 11 and ledger; ADR-0008; the step 4 report. **Inferred:** the cause given for each scratch result (each was
predicted from the code before it was run, so the causes fit, but no fix was built to confirm one); everything about
the proposed design (unbuilt); the sizes in section 7; the predictions for steps 7 and 8.

## 2. The history, briefly

The first build froze a delay that went backward dormant while its source ran on; when it woke, the junction between
its frozen line and its new input replayed (−23.7 dBFS). The answer was a second input fade (out before dormancy, in on
waking) and "held" nodes (what feeds a fading node runs to the fade's end). The first review found six blockers and the
test generator a seventh: (1) that fade turned round with a corner; (2) a tail capped at 30 s was taken as ended; (3,
4) a forward-dormant meter and pitch detector had their value outputs cleared; (5) a kept dormant node the new plan
does not hear ran for good after an install; (6) an idle voice copy got a fade-in byte at an install; (7) a reverb read
only by a held delay was sent to fade in from 0. Round 1 also added a "fed since reset" byte, found wrong and removed
whole in round 2. Round 2's review found (8) a kept node whose switch is fading off when an install stops hearing it
never gets a stop recorded, and (9) the differential test's bound after a wake is vacuous for 88 of 115 instrument
wakes.

## 3. Root causes

### 3.1 Where the state is, and who decides

| Question about a node in a block | Where it is decided or kept today |
|---|---|
| Does it take its turn? | Three places in `runStage`: the use's gate (`executor.ts` 575), the dormancy byte (589), the node's own switch (608). |
| Were its outputs cleared since it stopped? | Three flags: `scopes.dirty` (`scope.ts` 522), `dormancy.clear` (`dormancy.ts` 105, 422), the switch's `DIRTY` (`switch.ts` 82). |
| When did it stop (rule 6)? | One record, `STOPPED` and `TAIL` (`switch.ts` 85 to 89), written at eight sites for three reasons: `commitFade` 1300, `firstRead` 1144, `freshSwitches` 1397, `settleGated` 1667, `stopInside` 1687, `stopInsideLongAgo` 1695, `dormantStop` 1728, and `installDormancy` through `dormantStop` (`dormancy.ts` 591). |
| Is it reset when it wakes? | Four functions: `wake` (`switch.ts` 1013), `wakeInside` (1700), `dormantWake` (1751), `firstRead` (1127). |
| What gain does its input take? | Four fades: an install's (`node.fadeLevel`), a use's (`inGains`), the switch's (on `SWITCH_LEVEL`), dormancy's (`dormancy.fade`, `dormancy.speed`, `dormancy.ts` 100 to 101), combined by an if/else cascade (`executor.ts` 659 to 674). |
| What survives an install? | The switch's state is a `Float64Array` shared with the kept node (`switch.ts` 72 to 73): no code. Dormancy's is a new object per stage copy indexed by the new plan's positions (`RunningDormancy`, `dormancy.ts` 93 to 142: `skip`, `fade`, `speed`, `live`, `clear`, `quiet`, `deadline`, `walked`), translated by `installDormancy` (576 to 606) case by case. |

### 3.2 Five families

**A. Dormancy's state is kept apart from the node's shared state, so an install translates it by cases.**
`installDormancy` carries three of the eight fields (`skip`, `fade`, `speed`), restarts the others, and for each kept
node decides between stop, wake, fade in and nothing from the old byte, the two plans' flags and the switch's state.
Each case it does not name is a fault: blockers 5, 6 and 8, the sibling the engineer fixed in round 2, and N2, N3, N4,
N6 below. The Design adds to it: "in the first block after an install every part that is not switched off runs", so
every install is a wake of every dormant node, with rule 6 judged, a fade in, a walk, and a fade out again (N7). The
same Design paragraph also says "a kept node keeps its state byte, its fade and its silent count", which is not what
was built.

**B. One record of the absence, written per reason under guards on the other reasons.** A node can be not running
because of its own switch, a use around it, dormancy or a plan that does not hear it, and these overlap in time. Each
writer of `STOPPED` asks whether the others apply (`dormantStop` returns unless the switch is `RUNNING`, `switch.ts`
1727; `stopInside` returns unless it is `RUNNING` and does not know the node was dormant already, 1686;
`installDormancy` skips a node inside an off use, `dormancy.ts` 591). Nobody owns the one fact rule 6 needs, the end of
the last block the node ran. Blocker 8 and its sibling are two of these guards; N5 is a third. Step 7's sleep would be
a fifth reason with its own guards.

**C. A node frozen while its input runs on needs fades of its own, and they are a second fade beside three others.**
The freeze comes from applying rule 6 ("resumes where it froze") to dormancy. It needs the input faded out before the
freeze and in after it, the feeders kept running meanwhile (`held`, a second pass inside the walk, `dormancy.ts` 359,
369 to 389), a turn when a reader comes back mid-fade (a level and a speed per node), and the multiplication with the
node's own switch fade. The first fault, blockers 1 and 7 and the removed "fed since reset" byte are all in this
machinery. It is combined with the other input fades pair by pair: with the switch's fade the gains multiply
(`executor.ts` 671), with an install's or a use's the dormancy fade "only moves on" and is not applied (674,
`dormancy.ts` 479). N1 and N2 are those two pairs.

**D. Rule 8 takes the declared tail as "its output has died away", and rule 5's clearing as harmless.** Blockers 2, 3
and 4. These follow from the rules, not from the code, and the two "never" rules added to rule 8 (a read value output,
a tail at the cap; `plan-dormancy.ts` 176 to 180, `dormancy.ts` 281) are sound. Step 7's sleep reads the same two.

**E. Rule 6 applied to dormancy makes dormancy audible, so "equal to the render without walks" stops being an
oracle.** Blocker 9. The "buzzy tick" is not a click the mechanism makes: it is old content of a feedback loop that the
rule allows to come back. Any test that compares against the walk-less render must then make room for it, and the room
it made hides real steps (N2, N3 and N4 are steps after a wake around an install, which the generated graphs include;
inferred, not checked, that the widened window is why they pass).

### 3.3 The nine faults mapped

| Fault | Family | A slip, the mechanism, or the rules |
|---|---|---|
| First build: the replayed junction | C | The rules: rule 6's freeze applied to a node whose input runs on. |
| 1, the fade's corner | C | A slip, but in a second fade that exists only because of C. |
| 2, the capped tail | D | The rules. |
| 3 and 4, the meter, the pitch detector, `gr` | D | The rules. |
| 5, the kept dormant node that ran for good | A | The mechanism. |
| 6, the idle copy's fade-in byte | A | The mechanism (the nearest to a slip). |
| 7, the reverb sent to fade in from 0 | C | The mechanism: `held` decided in a second pass of the same walk. |
| "Fed since reset" (built, removed) | C, A | The mechanism: one more byte per copy, wrong after an install. |
| 8, no stop for a node fading off | B, A | The mechanism. |
| 9, the vacuous bound | E | The rules. |

None of the mechanism's faults (the first, 1, 5 to 8) is in what the plan compiles (`plan-dormancy.ts`) or in the
walk's reading of who reads a node now and what feeds it (`readsNow`, `carries`, `fedNow`, `takeAway`, `dormancy.ts`
186 to 328). All are in what happens to a node once the walk has decided, and in installs.

## 4. What else is wrong

Each of these was predicted from the families before it was run. Commands and figures are in section 1.

| | Fault on the current tree | Cause (read) | Family |
|---|---|---|---|
| N1 | A use switched off while a delay inside it fades its inputs into dormancy: −27.5 dBFS when both come back. | The use's inner input fade takes the inputs and the dormancy fade is only advanced (`executor.ts` 661 to 666, 674): the gain jumps from the dormancy fade's level to the start of the use's fade, and the step is stored in the line. | C |
| N2 | An install that rewires the input of a dormant delay: −20.3 dBFS at its next wake. A plain edit in the patcher while part of a patch is off. | The install wakes the delay (`dormancy.ts` 595 to 603); the install's own fade takes the changed input and the dormancy fade is only advanced (674); the walk at that block's end turns the dormancy fade round, it reaches 0 while the install's fade is near full, and the node is frozen with its input cut at that level. | C, A |
| N3 | The delay's own switch going off during its dormancy fade, with an install in that fade: −20.4 dBFS. | `installDormancy` carries the dormancy fade only when the switch is `RUNNING` (598): for a switch that is `LEAVING` the level is dropped and the product of the two gains jumps to the switch's alone. Round 1's fix (the two gains multiply) does not cross an install. | A, C |
| N4 | A running delay that an install stops hearing, heard again inside its tail: −35.8 dBFS. | It is stopped at the install with its input at full level (589 to 592: a stop time and nothing else), and resumed by rule 6. This is the first build's fault, by an install. | A, C |
| N5 | A delay dormant longer than its tail, then its use off and on: not reset, 1.1 s old echoes at −20 dBFS. | The use's stop calls `stopInside` for every member (`scope.ts` 461 to 464), which overwrites the stop time of a node that was dormant already (`switch.ts` 1684 to 1689); the use's wake then judges rule 6 against the later time. | B |
| N6 | An idle voice whose comb was dormant, an install, the next note: the comb is not reset (with no install it is). Step 6's check says "a voice that starts from silence after it starts as with no install". | The install wakes the comb on the idle copy's clock without a reset and gives it a fade-in byte (595 to 603); `restartDormancy` resets only a node whose byte is `SKIP_DORMANT` (553 to 556). Honest context: the render without walks rings too (8.55); the fault is that an install changes what a note does. | A, B |
| N7 | Every install records a burst of the live input into every dormant delay (one block of fade in, two of fade out), which plays when it wakes: −41.4 dBFS after one install, −25.9 after three. | By the Design ("every part that is not switched off runs" in an install's first block). Not a click; stale audio by rule 6's own words. | A |

**Checked and found clean.**

* Block mode against the dormancy fade (`executor.ts` 634 takes the one-frame path without asking for a dormancy
  fade): the block-mode definitions (envelope, control, LFO, selector, random, perlin, XY pad, switch) have no audio
  input, so none fades its inputs. Read.
* The walk's conditions and the plan's lists: no fault found by reading.
* A binding's hold on a forward-dormant producer across an install (the producer wakes for a block, the binding blends
  toward its output and holds the mid-way value): real, but a forward-dormant node has run its tail out, so what is
  held and what it blends toward are both at the tail's residue. Read, not run.
* The `DORMANT` slot in the shared switch state (`switch.ts` 142) against the `skip` byte it mirrors: consistent in
  the install cases traced (it is cleared by `dormantWake` at the install; a node the new plan does not hear keeps a
  stale 1 that nothing reads). Read.

**Predicted, not run.** A use switched off while an inner delay fades its inputs *in* from dormancy (N1's mirror, the
same line 674). A node the new plan stops hearing while it fades into dormancy (frozen mid-fade, the level lost).
A nit: two functions are named `keepsInput` and mean different things (`install-match.ts` 218 by definition,
`dormancy.ts` 275 by the switch's span).

## 5. Is the mechanism sound enough to finish?

No. The plan's lists and the walk's conditions are sound and should stay. What the walk's result does to a node, and
what an install does, should be built differently. The five questions asked:

### 5.1 The install carry-over

Enumerating cases is the cause of family A. Neither "derive from the switch state and the new plan's flags" alone nor
"recompute by a walk" alone is enough; the two together are:

* **Keep the node's dormancy state where the switch's state is**, in the array an install shares with a kept node
  (whether it is dormant, its wake fade's level, its forward count's start, later its silent count). This is what the
  Design's "Installs and switches" already says. A node without a switch has nothing to keep: its byte is derived.
* **Run the ordinary walk at the adopt**, with "what it was" read from that kept state. The walk reads switch states,
  clocks and the new plan's lists (`dormancy.ts` 337 to 459), all known at the adopt for kept nodes; a node the install
  made new is still to be read as in a first block and so runs, as the walk already treats it (`pinned`, 501 to 506).
  The cost is the walk that runs anyway at the first block's end (`recountSwitches`, `stage-build.ts` 1520), one block
  earlier. Inferred from reading; not built.
* **A plan that no longer hears a kept node is one more outcome of that walk**, not a branch of its own: the node
  stops by the one stop of 5.2.
* **Drop "the first block after an install runs every part" for kept nodes.** It is what makes an install a wake
  (N2, N6, N7 and the stated limit "a voice sounding at an install runs its dormant parts in that block"). It stays
  for a voice from silence and for new nodes, where there are no values yet.

`installDormancy` then has no cases, and the eight-field translation is gone.

### 5.2 A byte beside the switch, or a reason in the switch's state machine

Neither, exactly. Dormancy is not another value of the switch's state: a node that is off and passing its bypass pair
can be dormant too (`dormancy.ts` 365, 402), so the two are independent. What dormancy is the twin of is step 4's
**use gate**: "it is not this node's turn, for a reason outside its own switch". Both need the same five things: the
node's own fade settled if one was in flight, its outputs cleared once, the stop recorded for rule 6, its readers'
bindings told, and a wake that resets when rule 6 asks. Step 4 built these as `stopInside`, `wakeInside`,
`settleGated`, `clearGated`; step 6 built them a second time as `dormantStop`, `dormantWake`, `dormantRelease`,
`dormantClear` (`switch.ts` 1711 to 1791), with different guards, and with no settling of a fade in flight (blocker 8:
a node the plan stops hearing stays `LEAVING` for good). The step 4 report's finding was "state derived twice, switch
implemented twice"; this is the same finding one level out.

So: **one byte per node of reasons it does not take its turn** (inside an off use, dormant, not heard, later asleep),
which `runStage` tests once, and **one `suspend` and one `resume`** that every reason calls. `suspend` is idempotent:
it settles an own fade in flight as `settleGated` does, and records the stop only if the node ran since its last stop
(one flag in the shared state, set where the node next runs). `resume` runs when the last reason goes and judges rule
6 once. Blocker 8, its sibling and N5 are then not expressible: there is no guard to get wrong.

### 5.3 The input fades and the "held" nodes

Two separate things are wrong here, and the first needs fixing whatever the second's answer.

**The composition.** A node's input can be under four fades at once and the code combines them by cases (`executor.ts`
659 to 674); two of the pairs with the dormancy fade are missing (N1, N2). One path instead: the sources copied to the
scratch once, then each fade in force multiplies its gain in. Every combination is then right by construction, and the
cost is paid only while a fade runs. The install's and the use's fades already write "onto" (`installOnto`,
`fadeInnerInputs`); the switch's `fadeInputs` and `dormantInputs` are the two that write from the source.

**Whether there is a fade out at all.** The alternatives the brief names, and one more:

| | What a stateful node that nothing reads does | Sound when it is read again inside its tail | Mechanism | CPU |
|---|---|---|---|---|
| Frozen (built) | Fades its input out, freezes, fades it in on waking. | What it held from before the pause, shifted in time by the pause. | A two-way fade with a turn, `held`, a carried level, rule 6 judged. | Stops after one fade. |
| Empty (recommended) | Stops at once; reset when it wakes, its input in over one fade. | Nothing from before; its tail builds again. | A one-way fade in. No `held`, no turn, no judgement of the absence. | Stops at once. |
| Drained | Its input is faded out and it runs on, unread, until its tail has passed, then stops. | Its natural tail of what it took in before, still decaying. | The two-way fade and `held` stay; the stop is forward dormancy's (or step 7's sleep). | Runs its tail out: 58 blocks for a voice filter per note, seconds for a reverb, for ever at a capped tail. |
| Only stateless nodes go backward dormant | Runs on, and so does everything before it. | As without dormancy. | None. | An unselected branch with a filter in it never stops: step 8's exit criterion fails. |

"Only stateless" is not viable. "Drained" sounds best and costs most; it cannot be the rule in a voice (step 8's check
"each run only their branch from their second block"), and it is what step 7's sleep does anyway, so it can be offered
there for shared and insert stages if the owner wants it. Between "frozen" and "empty", see 5.4.

### 5.4 What rule 6 should mean for dormancy

For the explicit switch the user asked that node to stop, and rule 6 answers what it does: freeze, and resume inside
the tail. For dormancy the user asked nothing of the node; the engine inferred that nobody listens. Three consequences
of resuming there:

* What comes back is audio from before the pause, later than it would have played by the length of the pause: blocker
  9's tick, and for a delay in time with the tempo, echoes off the grid. Rule 6's stated purpose is that a node "never
  replays stale audio".
* Backward dormancy of a stateful node whose input runs on cannot be transparent under any rule (its state would have
  moved on). But under "empty" the walked render differs from the walk-less one only by sound that is *missing* (a
  tail not yet built), never by sound that is added. Under "frozen" it adds.
* A voice already does this: "a stateful node dormant at a voice's end is reset at the next start from silence" is one
  of the step's stated limits.

So the recommendation is to add to rule 6: "A node that keeps its input in its state and wakes from dormancy (rules 7
and 8) is reset, whatever the absence, and takes its inputs in over one fade (rule 4)." Rule 4's sentences on the fade
into dormancy, its turn and "what feeds it runs to that fade's end" go, as does rule 10's "when a node's input fade
into or out of dormancy ends". A node with a tail and no audio input (the envelope) keeps rule 6 as it is, judged once
in `resume`. The cost in sound: a gain switched off and on again after a reverb finds the reverb empty where today it
finds its frozen tail. With step 8 this is the sound of every selector (an unselected branch's effects come back
clean); it is the right moment to choose it.

### 5.5 What steps 7, 8 and 10 inherit

* **Step 7 (sleep)** adds a fifth reason a node does not run, a silent count per node, a tail kept current, and a wake
  inside the block (the scan comes before the stage), which the block-end walk cannot give. On today's structure that
  is a fourth skip in `runStage`, a ninth writer of the stop time, a new branch of `installDormancy` and a count to
  translate. On section 5.2's it is one more bit in the byte, tested where the order reaches the node, with the count
  in the shared state. Under "empty" neither dormancy nor sleep judges an absence for a node that keeps its input.
* **Sleep and forward dormancy are the same statement** ("nothing arrives, and the tail has passed"), once from the
  feeders' states and once from the buffers' silent flags. Step 7 should decide at its start whether rule 8's forward
  half moves onto the buffers' states. If it does, the feeder lists, the crossings and the forward count
  (`plan-dormancy.ts` 58 to 68 and 210 to 241; `quiet`, `deadline`, `candidate`) go, step 10's "node never fed" falls
  out, and step 8's router marks its unselected outputs silent instead of masking feed ports. Inferred.
* **Step 8 (routing nodes)** makes backward dormancy of stateful nodes with a live input the main case (an unselected
  branch with a filter and a delay), where today it takes a gain switched off after a delay. Whatever section 5.4
  decides is what a selector sounds like. The selector's `live` mask applies to reads, and the reader lists carry no
  input port (`plan-dormancy.ts` 54 to 57; only the feeds do, 62 to 64). The 50 ms rule is one more timer per copy:
  it should start in the shared state.

## 6. The oracle

"Equal to the render without walks" fails after a wake because a frozen or reset node legitimately differs. A click
bound at the output fails because a note-on is a larger step than the one looked for. What works is to state the rules
at the one place they are simple, the node's own boundary, and to build the second render there:

**The twin.** Render the same patch with `dormancy: 'static'` (no walks), and let the test wrap each node instance's
`process` (as the tests' spies already do). Given a schedule saying in which blocks each node is dormant, the wrapper
(a) does not call the node in those blocks and zeroes its outputs; (b) at a wake, calls `reset()` where the rule says
(under "empty": always for a node that keeps its input; else by the absence); (c) scales the node's audio inputs by
the rule's gain (under "empty": 0 to 1 over one fade on the switch's curve from the wake). It uses nothing of
`dormancy.ts`, the dormancy hooks in `switch.ts` or the skip in `runStage`. The walked render must equal the twin
within 1e-6, in every block, through every wake and install; the one stated tolerance is a forward-dormant node's
residue (the twin's node rings on at −80 dB below its input where the walked one was stopped and cleared).

**The schedule** is checked separately, and is discrete: an independent walk in the test over the patch's connections
(not the plan's lists), reading the switches' states from the walked run (the switch is committed and has its own 918
renders), predicts which nodes run in each block; the `process` counters must agree.

Why this fits "empty" better than "frozen": the wrapper's rule (c) for "frozen" must reproduce the fade out, the turn
over a sixteenth of the fade and the `held` order, so the model re-implements the mechanism's hardest part; for
"empty" it is a ramp.

**Short of that, for any option:** read the click bound at the input each stateful node is *given* (captured by the
wrapper, the blocks it ran laid end to end), not at the graph's output. A junction, a corner, a cut or a missing fade
in is a step there whatever the notes are doing; N1 to N4 would each fail it. (The round 2 review found that the
current test's instrument half still passes with every wake's fade in removed; not re-run here.)

## 7. Options

| | A. Fix 8 and 9, commit | B. Rules 1 to 3, sound as built | C. Rules 1 to 4 (recommended) |
|---|---|---|---|
| What | Two more cases in `installDormancy`, a new bound in the differential test. | State with the node, the walk at the adopt, one `suspend` and `resume`, one input-gain path. The fade out, its turn and `held` stay, their level in the shared state. | B, and a node that keeps its input wakes from dormancy reset with a fade in. No fade out, no `held`, no turn. |
| Closes by construction | Nothing. N1 to N7 are open and need seven more patches in the same three places. | Families A and B; C's missing pairs. Blockers 5, 6, 8; N1 to N7. | A, B and C whole, and E. Every fault listed except 2 to 4 (rules, already closed). |
| Leaves | Every family. | The two-way fade and `held` (blockers 1 and 7 came from them); what a dormant delay held comes back (blocker 9's tick is allowed sound). | The one-way fade in, on the one gain path. |
| Rules that change | None. | The Design's "Installs and switches" (kept nodes do not run in an install's first block). | That, and rule 6's new sentence; rule 4 and rule 10 lose their fade-out sentences. For the owner. |
| Sound that changes against the tree | None. | An install no longer runs dormant parts for a block (a stated limit goes). | That, and an effect nothing read comes back empty, not with what it held. |
| Code (estimates) | About 30 lines. | `dormancy.ts`: the apply loop, `restartDormancy`, `installDormancy` rewritten, about 200 of 658 lines; `switch.ts`: the 90-line dormancy block folded with `stopInside`, `wakeInside`, `settleGated` into two functions; `executor.ts` 659 to 674 as one path. The lists, `takeAway`, the walks' triggers stay. | B, less the second pass, `leaving`, the turn and the carried speed (about 120 lines fewer); `dormancy.test.ts`' "waking" tests (656 to 788) rewritten. |
| Oracle | None that is not vacuous. | The twin, with a model of the fade out and its turn. | The twin, with a ramp. |
| Steps 7, 8, 10 | Each adds a reason, a writer of the stop time and install cases. | One bit and one count each. | The same, and no absence judged by dormancy or sleep. |
| Stated limits | As the ledger has them, plus whatever is not found. | A dormant effect resumes what it held inside its tail. | A dormant effect comes back empty. The first block of a voice still runs every part not switched off. |
| Size (estimates) | A day; then the next review. | Two to three engineer sessions and a review round. | The same, with less code at the end. |

**How one would know it is right** (B or C): the seven scratch tests and `scratch-k`, turned into tests, pass; the twin
agrees within 1e-6 over the generated graphs, with installs at every block of every fade and installs that rewire a
dormant node's input; removing the wake's fade in fails it, and so does skipping a reset; the switch's own fades stay
bit for bit HEAD's over the 918 renders and golden stays exact (with every part active nothing here runs);
`installDormancy` has no branch on the old byte.

**I would choose C.** B closes what I found but keeps the part of the mechanism that has failed in every round (the
first build, blockers 1 and 7, the removed byte, N1 to N3), and keeps the one rule that takes the oracle away. C
removes that part instead of guarding it, makes the difference from the walk-less render one-sided (sound missing,
never added), matches what a voice already does, and is decided before step 8 makes it the sound of every selector. If
the owner wants a dormant effect to keep its tail, "drained" in step 7 gives the natural one for shared and insert
stages; "frozen" gives a displaced one.

## 8. Decisions for the owner

1. Option A, B or C.
2. If C: rule 6's sentence as in 5.4, and rule 4 and rule 10 without the fade out.
3. Under B or C: kept nodes do not run in an install's first block because of the install (the Design's "Installs and
   switches" and one stated limit change).
4. The twin of section 6 in step 6's check, in place of the bound after a wake.
5. For step 7's start, not now: whether forward dormancy moves onto the buffers' silent states, and whether a stateful
   node nothing reads is drained there instead of stopped.
