---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0008: Switching parts off: off, bypass, dormancy, routing nodes, sleep

## Context

* **Every node of a stage runs every block,** whatever its output feeds. A gain at 0 still runs everything upstream.
* **Only note effects can be bypassed** (`PatchNode.bypassed`), and changing it restarts the graph. Sound nodes can't
  be bypassed at all, and presets "never replace graphs"
  ([library and presets](../../architecture/library-and-presets.md)).
* **A flagship with switchable engines** (three slots, each VA, wavetable, FM or resonator) would run all of them in
  every voice, and a preset couldn't switch any of them off.
* **What others do** (research, 2026-11-06): routers (Max `gate~`, `selector~`, Faust `select2`, SuperCollider
  `Select.ar`) keep every input computing; only real mutes, pauses or plan-time skipping save CPU (Max `mute~`, Pd
  `switch~`, SuperCollider `pause`, VCV's bypass). Off and bypass differ: "off" outputs zeros, "bypass" passes input to
  output along routes **the module declares**, never unrelated signals. Vital keeps effects running at mix 0 so state
  isn't lost; Pd and SuperCollider freeze it. CLAP (`CLAP_PROCESS_SLEEP` with a declared tail) and VST3 (silence flags,
  generators flagged) sleep a node when its input is silent and its tail has elapsed. Toggling a running node clicks,
  so every switch fades. A header power button per module is the norm, and users complain when they can't tell
  whether a disabled module saves CPU.

Three words are used precisely below: a part is **inactive** when its `active` switch is off (or it is inside an
inactive module use); **dormant** when it is on but idle because of its neighbours (rules 7–10); **sleeping** when it is
on and fed, but by silence (rule 9).

## Decision

### One switch per node, with a socket

1. **`active`** is a parameter on every node that makes or processes sound, modulation or notes, and on every module
   use: boolean, default on. That is the categories *Sources*, *Modulation*, *Analysis*, *Filters* and *Effects*, the
   *Routing* nodes that are not an end of a graph, and the note effects. Controls, indicators, math and logic have
   none, nor do a graph's ends (*Note*, *MIDI CC*, *Output*, *Track in*, *Track out*, *Return in*, *Group in*,
   *Master in*, a note graph's sources and its sink): they cost a frame a block or nothing once dormancy runs, and a
   switch there would silence a track by a wire or strand the notes behind an off source.
   * The registries append it, last, to the definitions that have a switch (one function says which), and a use's
     shape has it beside its knobs. Everything else asks the shape: a part with `active` has a socket, a control
     target and a power control.
   * It is stored in `PatchNode.params.active` (and in a module use's params) once it is set, and never filled:
     absent is on. Snapshots and presets carry it, and it holds to the midpoint of a morph and switches there, as
     every boolean does.
   * It has a **socket**, so a toggle, a macro, a gate, a logic node or a note's velocity can drive it. It takes
     **bindings only** (ADR-0004): a wired value above 0.5 is on, the rule for every boolean (ADR-0003's gate).
   * It is a `block` parameter with `smoothMs: 0`. The engine reads every switch at a block's end (a binding's last
     frame, a curve's last frame, the stored value) and applies it from the next block's start, so a switch is up to
     one block late; the fade (rule 4) keeps it click-free. Where no block came before (a voice that starts from
     silence, a stage's first block, a node an install made new) the engine reads each switch as it reaches the part
     in the stage's order (the stored value, a curve's first frame, or frame 0 of its bindings' sources, which the
     order puts before it), and a part that reads off is skipped from that first frame, with no fade. A voice that
     starts again while it sounds (a mono note change) is not a first block: its switches are read and applied at
     block edges. The node never reads the switch: it has no table and no automation buffer, and the plan holds a
     switch per part that the engine reads.
2. **`whenInactive`** is a field of the node in the patch (`PatchNode.whenInactive?: 'bypass'`; absent is `off`), not
   modulated:
   * `off` (the default): the node outputs silence, doesn't run, and freezes its state;
   * `bypass`: the node's declared **bypass pairs** pass input to output (ADR-0005), delayed by its `latencySamples` so
     parallel branches stay aligned, and the node doesn't run.

   Only nodes that declare bypass pairs offer `bypass`. `whenInactive` belongs to the graph's structure (it counts in
   the library's structural signature, where the `bypassed` slot counts today); `active` is a value.

   A tri-state on, off, bypass control in the UI sets both: `active` and, when off, the `whenInactive` choice. A wire
   only moves `active`. Note effects use the same two fields; `PatchNode.bypassed` goes.
3. **Module uses switch like nodes** ("Modules and sub-modules" below). What is heard fading when a use switches is its
   boundary outputs only, with the fade of rule 4 (a raised cosine over 5 ms, a reversal's slope continuous): the
   nodes inside it run to the fade's end, then stop, and none of them fades its outputs again. A node inside it that
   keeps its input in its state and has an audio input wired fades its inputs, unheard, in rule 4's order for the
   use's switch, so the use takes two fades as that node would and what froze in it ends in silence. A bypassed
   node's latency line inside the use keeps its input too: it takes that fade on its whole input, and is fed silence
   while the use is off. A latency line takes a wake's fade (rule 4) the same way, whether or not its node declares a
   tail; for a wake from dormancy a node that declares a latency counts as keeping its input where the stop
   found it running.

### No clicks, no stale state

4. **Fades.** Every change of `active` crossfades over 5 ms (a node may declare 0 to 20 ms as `fadeMs`, ADR-0005),
   starting at the next block's start (rule 1), except in a first block (rule 1). The fade is a raised cosine, so its
   gain has no corner where it starts or ends. A node that keeps its input in its state (it declares a tail or a gap)
   and has an audio input wired fades its inputs, then its outputs, when it switches off, and its outputs, then its
   inputs, when it switches on, so it takes two fades to switch. Into bypass the two fades go the other way: its outputs
   crossfade to the bypass first while its input runs, then its inputs fade, unheard; out of bypass its inputs come up
   first, unheard, then its outputs crossfade back, so the dry signal passes one crossfade. A switch reversed mid-fade
   turns the fade round from its level, its slope continuous. The node stops computing only after the fade. A node that
   keeps its input in its state and has an audio input wired, waking from backward dormancy (rule 7), is reset (rule 6)
   and takes its inputs in over one fade, so nothing enters it as a step: its input ran on while nobody listened. Woken
   where nothing arrived (rules 8 and 9), it is reset too and takes no fade: what arrives starts from silence. A voice's
   start from silence is a first block (rule 1) and has no fade, whatever wakes a node in it (the start, a module use
   read on, an install before the voice's first block): a node that was dormant when the voice last rendered is reset
   there and takes its input as a new voice's does, and nothing of its dormancy is carried past the start. Every wake in
   a first block counts the absence as longer than any tail: a module use read on there resets its members that declare
   a tail, as a node's own switch read on there does. Every fade in force on a node's inputs (an install's, a module
   use's, its switch's, a wake's) multiplies in: the gains are one product. A node that hands what it reads out of the
   graph as it runs (a *Send*) has no output to fade: it fades its input, for its own switch and for a module use's
   around it, so what it sends fades and stops with the switch.
5. **What a running reader reads of a part that isn't running** (an inactive, dormant or sleeping node or module use),
   decided per wire (one output can feed both); a reader that is itself not running reads nothing, and follows its
   source again when both wake:
   * audio outputs without a bypass pair are silent;
   * on a modulation **route** they read 0, so the target falls back to its base (ADR-0004 adds nothing);
   * on a **binding** they hold their last value, so a parameter never jumps because its source stopped; a binding
     that has read nothing of its source holds the stored value while the source is not at full level.
6. **Waking.** A node that declares a tail and wakes after not running for longer than its `tailSeconds` calls
   `reset()` first, so it never replays stale audio. Otherwise it resumes where it froze, as a node with no declared
   tail does. A node may declare `wake: 'reset'` to always reset. A node that keeps its input in its state and has an
   audio input wired is reset when it wakes from dormancy (rule 7), whatever the absence: the engine stopped it
   because nobody listened, its input ran on meanwhile, and what it held would come back displaced in time; and when it
   wakes where silence had stopped it (rules 8 and 9): its tail had passed. It takes its
   wired parameters from their sources' frame 0 in the block it wakes in, as in a first block. If its own switch is
   off when the dormancy ends, it is reset then, if dormancy had stopped it while it ran, and the fade waits for its
   switch. The freeze is for the switch, where the user asked for it. Whatever the reason a part is not running (its switch, a module use
   around it, dormancy, a plan that does not hear it, sleep), the engine records once when it last ran, and judges
   the wake once, when the last reason goes.

### The engine skips what isn't needed, in both directions

7. **Backward dormancy: nothing running listens.** A node that no sink reads (no path to a sink, to a `sideEffects` node
   or to the switch of a part that is heard) is dormant from its creation, in every stage: an unwired oscillator costs
   nothing. Any other node is dormant when **all** its consumers are inactive (off, or bypassed around it) or dormant by
   this rule, and it has no `sideEffects` (indicators, sends, taps, *Track audio* sources). An inactive consumer still
   counts where it reads the node: a bypassed node reads its pairs' inputs, and an off one feeds its latency line from
   them. A consumer that silence has stopped (rules 8 and 9) is not running, but still counts as a consumer of
   everything it reads, as a running one does: at its audio inputs, where it listens for its wake (an entry of the graph
   taken away for its sake would be dormant when the sound came back, and nothing would wake), and at its parameters,
   `cv`, gate and pitch, so nothing upstream of it stops because of it and the LFO or envelope it reads is running in
   the block it wakes in. A modulation route counts as a consumer, and so does the engine reading a switch's binding,
   for as long as the uses around the switched part run, whatever the part's own state: a compare node that only
   switches a part stays awake while the part is off, so the part can come back.
8. **Forward dormancy: nothing arrives.** A node that has a switch (rule 1) and is neither a `generator` nor
   `sideEffects`, with at least one wired audio input (a port that `carries: 'audio'`), is dormant when every buffer its
   wired audio inputs read is silent because the part that writes it does not run (it is inactive, inside a module use
   that is not running, dormant, not heard, or itself stopped by this rule) or is a routing node's output it does not
   write now (rule 11), and its tail has elapsed since they all were. Silence is a state of the buffers, and one
   mechanism with rule 9, which gives its other cause: a part that stops clears what it wrote and leaves it silent;
   anything a running node writes is running, but for a routing node's outputs it does not write (rule 11); a bypassed
   part's paired output runs for its readers; an input that sums several sources is silent when all are.
   * **The count.** The node reads that state itself, as its stage's order reaches it, in every stage copy but the
     global stage's. Its count starts at the first block in which all are silent, its tail worked out from the values it
     holds there and again after every block it runs while it counts (each value at the block's last frame: a set, a
     curve or a moving table alike). The count's deadline is its start plus the longest tail its values have given
     since; a tail turned down never shortens it (what rang before still rings out), and one turned up lengthens it (so
     a decay turned up while it rings out is not cut at the old tail). It stops, with no fade, at its turn in the first
     block whose start is not before the deadline, and only if its own output in its last counted turn was under
     −80 dBFS; otherwise it runs on and asks again. A node with no declared tail stops in the first silent block, and one
     whose inputs have been silent since its state was last reset (a voice's start from silence among the resets) has
     nothing to ring out and stops at once. None of them stops, fed or not, while an instance of it answers that it is
     not at rest (ADR-0005 `atRest`): it runs on and is asked again at its next silent turn, so the compressor stops
     only once it has let go of its gain reduction. The question is asked for this stop alone. The time it does not
     run for another reason (its switch, a module use, rule 7) is no part of a count: it is frozen then, not ringing
     out, and the count starts again at its next silent turn.
   * **The wake** is in the block one of those buffers is no longer silent, at the node's turn (what writes them ran
     before it), so no block late: reset where it keeps its input in its state (rule 6), with no input fade (rule 4),
     its wired parameters from their sources' frame 0, whose modulators ran on while it was stopped (rule 7).
   * A node whose own switch fades runs to the fade's end (woken for it, as from rule 7), and in a first block
     (rule 1) every part runs, nor in the block after an install does a node stop: there a node only counts (an
     install hands a kept node new, empty buffers, so its last turn can't be read there; its count goes on, and a
     node already stopped stays stopped).

   A wire into a parameter socket, a gate, a trigger or a pitch input does not count, so a filter after a
   switched-off oscillator stops too, though a running LFO moves its cutoff; the LFO runs on, since the stopped filter
   still reads it (rule 7). A node fed only by values (a control, math, logic) does not go forward dormant: it
   costs a frame a block, and a value held where its inputs changed would mislead; what it writes is running, so
   silence does not pass through it. Nor does a routing node (rule 11): stopped, it could not read its choice, and what
   it chooses would never wake; silence passes through it instead, an output it writes as silent as the inputs it
   reads now. Nor does a node with an output that carries a value and has a reader (the
   analysis nodes, a compressor whose gain reduction is wired): what it gives at rest need not be 0 (a level meter's
   floor, a pitch detector's last pitch) and need not be reached when the audio has died away, and a cleared output
   would move its readers. Nor does a node whose tail reaches the cap of ADR-0005's `tailSeconds`: that tail is not
   known to have ended.
9. **Runtime sleep: silence arrives.** The same rule under the other cause of silence. A buffer is *quiet* in a block
   all of whose frames are under −100 dBFS (|x| < 1e-5 on every channel). The engine scans the entries of a shared stage
   and of an insert graph once a block, before their nodes run: what the graph is handed, for *Track in*, *Return in*,
   *Group in* and *Master in*, and the target of each voice→shared boundary that sums the voices. A node that rule 8
   lets stop, whose wired audio inputs read only silent buffers, one of them quiet, sleeps: the count, the deadline, the
   stop (a node not at rest runs on: the compressor while its detector follows a quiet input above the level it lets go
   at) and the wake are rule 8's. What a sleeping node leaves on its outputs is quiet too, so silence travels
   downstream as the buffers' state and no other node scans. A silent buffer keeps its cause, stopped (rule 8) or quiet,
   quiet winning where both meet. Never: generators, `sideEffects`, a tail at the cap, or, where a quiet buffer is among
   its inputs, a node one of whose tables moved in the block it last ran (a parameter a running source modulates: a
   table at audio rate moved where it handed the node a buffer, whatever its value did; one at block rate where its held
   value changed). While a table moves so, its tail is not
   worked out, and the count starts again at the first block that ends with its tables still. A knob bound and held
   still does not keep it awake, nor does a set or a curve, which lengthen its deadline where they lengthen its tail;
   and where every silent input is a stopped part's (rule 8) a moving table keeps nothing awake. A voice has no entries:
   what is silent in it is what its stopped parts leave, and voices end by themselves. What sleep cuts is what was left
   of a tail, under −80 dBFS by rule 8's check, and what an entry under −100 dBFS still carried. A node with no tail
   (a gain) that raises such an input still stops at once, so what it would have played of it is cut whatever its
   gain: a stated limit, not a bound.
10. **Dormancy is computed per plan, per voice and per lane.**
    * The plan (ADR-0005, ADR-0010) holds the readers of every node, the nodes no sink reads and the nodes that may stop
      when nothing arrives; each stage copy holds a skip mask, recomputed by a walk when an `active` value or a routing
      node's choice changes; a stop or a wake by silence (rules 8 and 9) changes nothing the walk reads (rule 7) and
      causes none. That is a re-plan over the existing instances, never a rebuild. A node's dormancy is kept with the
      node, as its switch's state is, so an install (ADR-0010) carries it: the walk runs at the install, a kept part
      that is dormant stays dormant through it, and no part runs because an install happened. The voice, shared and
      insert stages walk, a voice node read only by a shared node that is not running being dormant in every voice; the
      global stage's nodes run unless switched off, or read by no sink.
    * **Each voice, and each unison lane of it, has its own mask.** Values in the voice stage (a selector driven by
      velocity, note number, the per-voice random, a lane's position or a per-voice envelope) switch branches **per
      voice and lane**: velocity layers, key splits inside one instrument.
    * A voice's mask is recomputed at note-on, and applied from the voice's second block, and at block edges where one
      of its routing values changed: a walk over the plan's lists, a few microseconds.
    * A first block (rule 1) skips what is switched off from its first frame, but the masks need a block's values:
      there every part that is not switched off runs, except a node no sink reads (rule 7), and the masks apply from
      the second block. Only the walks and the routing nodes' live ports wait for the second block (a routing node
      reads its choice from frame 0).

### Routing nodes express the choice; the engine does the rest

11. **New nodes** (sound category *Routing*):

    | Node | What it does | Dormant when |
    |---|---|---|
    | **Audio selector** | N inputs → 1, by index, with a crossfade time | Branches that feed only unselected inputs |
    | **Audio router** | 1 input → one of N outputs, by index, with a crossfade | Branches fed only from unselected outputs (forward) |
    | **Crossfader** | 2 inputs → 1 by position, equal-power (unlike the linear math *Mix*) | The other branch, at either end |
    | **Audio switch** | 1 → 1, on or off with a fade | Its upstream when off (and its downstream, forward) |

    Their index or position is a block parameter; it can be bound, automated, modulated, or set per voice. If one is
    modulated faster than every 50 ms, dormancy is suspended for that node and all its branches run, so CPU doesn't
    depend on the modulation phase. They are distinct from the control-panel *Selector* and *Switch* (`panelKind`),
    which output a value.

    A routing node tells the engine its choice through its instance's `live` (ADR-0005), a mask of the input ports it
    reads and the output ports it writes now, read at the block's end with the switches: the switch off and the selector
    and the crossfader at an end drop input bits, the router and the switch output bits (the switch off drops both: its
    upstream goes dormant, and what it feeds stops). It reads its choice in a block's last call only (a block split at a
    track's own note events, ADR-0005, is read at its end). A choice that moves is reported live from the block it
    arrives in, and its crossfade starts the block after, so the branch it fades to is running from the fade's first
    frame; one that has not held for 50 ms (for the crossfader, a position that has not stayed at one end, or between
    them) reports every wired port live. It never stops by silence (rule 8): silence passes through it by its live
    ports.

    Raw wiring alone never switches anything off; the routing nodes are how a patch says which part is unused.

### Modules and sub-modules

Modules are the building blocks of the flagship (flagship report, L2–L4): engine slots, filter sections, effect lanes.
Switching them must work exactly like switching a node.

12. **Every module use has `active` (with a socket) and `whenInactive`**, stored per use like its knob values, and
    included in snapshots, presets and morphs. Two uses of one module switch independently.
13. **Off.** Everything inside the use is inactive, at any depth: a node runs only if it and every module use around
    it are active. An explicit *off* overrides `sideEffects`, so an indicator inside an off module goes dark rather
    than keeping it awake. Membership decides, not the inner node's own switch: a node inside with no switch (math,
    logic, a control) stops too, and every output a node inside writes follows rule 5. A note module's sources and
    its sink are the one exception (rule 19).
14. **Bypass pairs belong to the definition.** `ModuleDefinition.bypass` lists pairs of an input port and an output
    port of the same transport, edited in the module's *Ports & knobs* editor. VCV's rule applies: pair only what the
    module processes, never unrelated signals. A module with exactly one audio input and one audio output (or one
    notes input and one notes output) gets that pair by default. Two rules decide whether a pair, declared or default,
    exists, and the patcher offers bypass only where one does:
    * **an inner path**: signal wires between the module's nodes, through the uses inside it, join the input's inner
      end (a signal input, not a parameter socket) to the node writing the output. A pitch input and an audio output
      are no pair;
    * **one pairing per inner output**: two output ports with the same inner end are both unpaired or both paired with
      the same inputs (counting the pairs that have a path), since one buffer cannot be silent for one reader and carry
      the bypass for another (rule 5). Where they differ, neither port has a pair.

    Without pairs, a use offers only *off*.
15. **Outputs of a use that isn't running** follow rule 5, like a node's.
16. **Bypass latency.** The compiler computes the latency along the inner path from each paired input to its output
    (sum of `latencySamples`) and delays the bypass path by the same amount, as for a node. A pair passed in several
    stage parts (rule 17) is delayed in each by its share: the longest inner path to the buffer the path crosses on,
    then the rest.
17. **Flattening keeps the boundaries.** `flattenPatch` (`src/core/patch/flatten.ts`) wires outer connections straight
    to inner nodes and the use disappears (inner ids are `<use id>/<inner id>`); it is the flat graph everything else
    reads. A second function, `flattenScopes`, returns the same flat patch and, beside it, each use as a
    **scope**: its flat id (the prefix of every node inside it, at any depth), its `active` value and the wires into its
    socket, its `whenInactive`, its ports' inner ends with the outer sources of its inputs, and its pairs. The plan
    compiles a use's socket wires as a node's switch bindings: their sources are read by the engine and sorted before
    every node inside the use.
    * **Boundary points.** Each inner output a use's output port exposes is a boundary point, a record of the plan,
      not a node. Its buffer **always holds what the readers outside the use read**. While the use is plainly active
      (on, and not fading) that is what its producer wrote, read in place (nothing copied, so the plan's nodes,
      buffers and order are the flat patch's). While it fades, is off or is bypassed, the use's switch treats the
      buffer right after its producer's turn as a node's switch treats the node's own output: faded in place, cleared
      once, or the bypass source passed into it, with the same fades as a node's. Nested uses on one inner output go
      innermost first. No reader outside the use, in this stage or a later one, needs to know the use is there.
    * **A reader inside the use** that reads one of its points reads what the producer wrote: while the use fades,
      those frames are kept and swapped in around that reader's turn, so the use fades once, at its boundary (rule 3).
      The stage's reads at the block's end (a switch's binding) are outside that turn and take the faded frames: a
      node inside whose switch is bound to the point can switch up to a fade and a block early or late, a level
      difference with no click. One signal crosses a stage boundary, the one the outside reads: a node inside the use in a later stage that reads
      the point passes the use's fade twice, for the fade's length.
    * **What leaves the graph from inside a use** (a *Send*'s input, a sink's) fades and stops with the use at the
      leaving node (rule 4), never touching what another reader reads of the same buffer.
    * **A pair is passed per stage part of the use**, from what the flat patch's plan has there already, so a pair
      moves no node and adds no boundary. Where its inner path stays in one stage, the pair is read where its output is
      written. Where the path crosses stages (a voice filter into a shared delay), each part passes on what it is
      given: the first passes the input into the buffer the path crosses on, the boundary the plan has there carries it
      over (the voice sum adds the voices' dry signals), and the next passes that on. Where several inner buffers
      cross, the first in the plan's order on a path from the input to the output carries the pair and the others are
      silent. The parts crossfade together, as two bypassed nodes in series do. A crossing buffer that is also exposed
      with another pairing cannot carry the pair (rule 14's second rule, met here because a module's stages depend on
      the graph it is used in): in that graph the pair is not passed, and its output is silent while the use is
      bypassed.

    Dormancy (rules 7–10) sees through scopes.
18. **Nesting.** Inner uses keep their own switches. An outer *bypass* skips everything inside, whatever the inner
    switches say. An inner switch can be exposed on the outer module like any knob, so an outer panel can switch an
    inner block.
19. **Note effects and note modules** (note-graph domain) switch the same way, with the same two fields. A switch is
    a value: it keeps every processor and restarts nothing.
    * On *off*, each note processor **releases** what it made: a note-off at the switch for every note it sounds, its
      pending notes dropped, so nothing hangs and the track's other notes go on. While off it reads nothing and writes
      nothing. A note module off releases and stops every note effect inside it.
    * On *bypass*, after the same release, notes pass along the pair. The part keeps a table of the notes it passed
      while bypassed and releases them when it switches back on or off, so a note-off its processor would not
      recognise never strands a note. A key held across the switch is not struck again: it sounds at its next press.
    * A note graph's sources and its sink have no switch (rule 1): an off source would pass no note-off on, and
      everything behind it would hang. A module around them does not stop them either (the exception to rules
      13 and 18), but nothing leaves a module that is not running, off or bypassed, except what its effects release
      as they stop and, bypassed, its pairs' feed. An output port that a source inside reaches without
      passing a note effect, and a sink inside the module for every feed that no effect inside the module releases
      (a source, or a node outside the module), ends the notes it passed when the module stops running, and passes
      nothing from that feed until the module runs again.
20. **In the patcher.** A module use's card has the same power control as a node; inside the module editor a banner
    shows when the use being edited is off or bypassed, and the editor shows the bypass pairs and their latency.

### In the patcher

21. **On the node.** The header has a **power** control: on, off, or bypass where supported; shown on every part that
    has an `active` switch (rule 1) and on module uses, hidden on controls, indicators, math, logic and a graph's ends.
    Inactive nodes are greyed; dormant nodes are hatched, with a tooltip naming the cause; sleeping effects show a small
    moon; a routing node shows its current choice on its card. Round 13a's `data-power` states (`off`, `bypass`,
    `dormant`, `sleeping`) are the hooks.
22. **CPU.** A track's live CPU share (the harness, ADR-0013) is shown after the PI, so users can see that switching
    things off helps.

## Options considered

* **Detect silence at runtime for everything.** Unreliable for generators (a silent input doesn't mean silent output).
  Kept only for effects with declared tails, as CLAP and VST3 do.
* **Routers without dormancy** (Max, Faust, SuperCollider). They save no CPU.
* **Presets that change structure.** That breaks the library's model of preset against revision compatibility.
* **Engine-only skipping, no routing nodes.** The engine can skip what nothing hears, but it can't know which of two
  branches the user means to use.
* **One `active` switch with a socket, `whenInactive` off or bypass, dormancy backward, forward and per voice, routing
  nodes, and declared-tail sleep (chosen).**

## Consequences

* The flagship can be one instrument with switchable engines, and its presets choose engines by value.
* Idle returns and silent insert chains stop costing CPU (part of BACKLOG P2). Muted tracks remain P2's own policy
  question, outside the PI.
* Module model additions: `bypass` pairs on `ModuleDefinition`; `active` and `whenInactive` per use; scopes and
  boundary points beside the flat patch (`flattenScopes`).
* **Tests:** a disabled branch costs 0 µs (harness); switching on, off and bypass is click-free (measured
  discontinuity); a reverb sleeps after its tail and wakes on input without a click; a selector's unselected branches
  are dormant, and a router's unselected outputs downstream; velocity layers switch per voice with no click, and two
  voices on different layers each run only their own; a bypassed module with a delay inside stays aligned with a
  parallel dry path; an off module's binding sources hold their value, and its route sources fall to 0; a note module
  switched off or bypassed while notes sound leaves none hanging; two uses of one module switch independently, and an
  outer bypass overrides inner switches; a flattened render of a patch with modules equals the same patch grouped (the
  existing test), with every use active; an indicator keeps its source awake; a node no sink reads never runs; a delay read only by a switched-off gain, its
  source running on, wakes empty and without a click, whatever its own switch, a module use around it or an install
  does meanwhile; a kept dormant part stays dormant through an install; the render equals one in which the test itself
  skips, resets and fades each node by these rules.

## Related

ADR-0004 (bindings and routes), ADR-0005 (`bypass`, `tailSeconds`, `generator`, `sideEffects`, `fadeMs`, `wake`),
ADR-0010 (re-plans against rebuilds), ADR-0015 (no unused parts running); BACKLOG P2;
[engine gaps](../../active/REPORT-engine-gaps.md) (EG14, EG20).
