# Engine PI, I4a step 2: builds in slices

**Question.** What does a build of a new plan cost when it is placed in slices within a budget of work per quantum (ADR-0010
rule 2, I4a decision 3)? Specifically:

- the work of each node type, in units of a light node's place;
- the time of a slice at the chosen constant (`BUILD_UNITS_PER_BLOCK`), for the flagship voice at the cap and for every plan of
  the shipped content;
- the largest single step, the install, and the replay of the sets kept during a build;
- the pool's allocation at the cap, and the garbage a build leaves.

And does the allocation probe still read as at I3b and step 1: a build allocates in its own blocks, never in a steady one?

**Method.** The build runner (`tests/measure/engine-build.measure.test.ts`: `cpu-build.ts`'s rows, then `cpu-build-slices.ts`'s,
[verification](../../../dev/verification.md#the-cpu-harness)) and the allocation probe (`engine-alloc.measure.test.ts`), each
twice back to back, on the native runner. The rows:

- **The real plans.** Every instrument and insert-graph plan the `track/add` commands of the example projects, the demo and the
  Starters carry (75), each built once in slices of 48. In runs 1 and 2 these are cold builds: the row runs first in its process,
  after the flagship's builds of `cpu-build.ts`. From run 3 the row runs twice, each in a thread of its own (a V8 isolate where
  nothing has run), after a new session's preparation (the empty project's graphs built at once and a second rendered): warmed,
  every node type's `create` run once first as `prepareEngine` now runs them (`build/slice/real@48`), and cold
  (`build/slice/real-cold@48`). The thread observes its heap's collections, so the slices a collection fell in are counted apart.
- **The flagship voice** at 32 voices and 4 lanes (136 copies of its voice stage), nine builds in slices of 24, 48 and 96.
- **Forty oscillators** at 32 × 4 in slices of 48: a patch whose automation and install grow with its nodes.
- **A node type's units:** its `create`'s µs at its defaults, plus the executor's work per node, over a unit's time. A unit is a
  full slice's time over its units at 48.
- **Garbage per node instance:** `scripts/garbage-per-instance.ts`. It measures the flagship at 32 × 4: the bytes allocated
  during a build, less what the instrument keeps (the drop when it is released).

**Runs.**
- 2026-11-19, Apple M3 Pro (12 cores), Node v24.22.1, 48 kHz, 128-frame blocks, the step's uncommitted tree on `ea2f667`.
- The machine was loaded (a VM and an antivirus):
  - allocation probe: the load given with its figures below;
  - build runs: 9.8 to 10.2. The build runner reads the load once around each file, and the two runs, a second apart, recorded
    the same reading.
  - None of these is a baseline.
- `run-1/` and `run-2/` hold `cpu-builds.json`, `cpu-build-slices.json` and `cpu-alloc.json`.
- 2026-11-20, the same machine and Node, the step's uncommitted tree with the warming (`warmNodeCreates`), on `ea2f667`: `run-3/`
  and `run-4/`, the build runner back to back, load 3.32 → 3.30 and 3.30 → 3.30, both baselines by the harness's rule; the
  allocation probe once, in `run-3/`.
- Runs 1–2 and runs 3–4 differ in four things at once: in-process against a fresh isolate per row, a cold build after the
  flagship's builds against one after the empty project's preparation, a load of about 10 against 3.3, and the warming. The
  like-for-like comparison is runs 3–4, cold against warmed; most of the drop of the all-slices p99 from 0.80–0.85 comes from the
  isolation and the load, not the warming.
- The worklet probe (`tests/browser/audio/worklet-scope.audio.spec.ts`, run in the gate) read `typeof performance.now` as
  `'undefined'` in Chromium 156.0.8078.4: the worklet's scope has no clock, decision 3's premise.

## Slices

In the tables below, a figure written as two values (x / y) is run 1 / run 2, or run 3 / run 4 where the row says so.

| Row | Slices | Median, ms | p90 | p99 | Longest | Largest step, units | Install, ms |
|---|---|---|---|---|---|---|---|
| Real plans, 75, cold, @48 (runs 1, 2: before the warming) | 153 | 0.157 / 0.156 | 0.234 / 0.211 | **0.848 / 0.797** | 0.895 / 0.891 | 0 / 0 | ≤ 0.038 / 0.044 |
| **Real plans, 75, warmed, @48** (runs 3, 4) | 153 | 0.136 / 0.137 | 0.225 / 0.219 | **0.588 / 0.543** | 0.844 / 0.915 | 0 / 0 | ≤ 0.031 / 0.048 |
| Real plans, 75, cold, @48 (runs 3, 4) | 153 | 0.146 / 0.149 | 0.227 / 0.233 | 0.633 / 0.764 | 0.691 / 0.821 | 0 / 0 | ≤ 0.032 / 0.040 |
| Flagship 32 × 4 @24 | 77 | 0.063 / 0.064 | 0.077 / 0.087 | 0.120 / 0.117 | 2.76 / 2.70 | 5 | 0.021 / 0.021 |
| **Flagship 32 × 4 @48** | **39** | **0.113 / 0.112** | **0.129 / 0.133** | **0.249 / 0.286** | 2.79 / 2.38 | 5 | 0.020 / 0.018 |
| Flagship 32 × 4 @96 | 20 | 0.210 / 0.208 | 0.225 / 0.229 | 1.90 / 2.05 | 2.45 / 2.44 | 5 | 0.014 / 0.015 |
| 40 oscillators 32 × 4 @48 | 245 | 0.085 / 0.083 | 0.107 / 0.107 | 0.357 / 0.440 | 14.1 / 18.6 | 5 | 0.026 / 0.026 |

The largest step reads differently for the two kinds of row. For the flagship and the oscillators it is the largest single step
of a build, whatever its size. For the real plans it is the units of the largest slice over the budget, 0 when none is (a slice
over it is one step taken alone): no slice of the 75 plans went over 48.

The flagship's build is 1833 units:
- 1632 node instances;
- each voice's assembly, one unit a lane (136);
- the automation wired over the instances (65);
- the mix's views (2);
- the install (3).

No step but a single heavy `create` exceeds the budget, save an install that plays many sets kept in the build's last blocks (below). Before this round the install alone was 52 units for the flagship and
184 for the 40 oscillators (0.55 to 0.65 ms, measured in the review). The automation is now wired a node at a time, a unit per 32
instances, and the mix's views are their own step. What is left at the install (the voice pool over the voices, the lanes settled
at the unison set now) costs 0.02 ms at the cap.

**A unit** is 2.2 to 2.7 µs: 2.35 / 2.34 at 48 for the flagship, 1.76 / 1.74 for the oscillators.

**The constant stays 48.** At 48 the flagship's slice has a median of 0.11 ms and a p90 of 0.13 ms, and its p99 is 0.25 to 0.29
ms.

**The longest slice is a garbage collection, not the slice's work:**
- 2.4 to 2.8 ms for the flagship and 14 to 19 ms for the 40 oscillators, at every budget;
- the review's trace showed scavenges of 1.1 to 7.5 ms and a 4.6 ms Mark-Compact during builds, about one block in seventy,
  against a 2.67 ms quantum.

The budget bounds the work, not a collection that falls in a slice.

**The real plans' p99 was 0.80 to 0.85 ms** before the warming (runs 1 and 2), above the 0.3 ms target. These are cold builds,
each plan's first in its process, so their early slices run code V8 has not compiled yet; their median, 0.16 ms, is the
flagship's. `prepareEngine` built every graph of the project at once before the first block, which warmed what that project uses,
and a plan with node types it did not use was built cold.

**`prepareEngine` now runs every node type's `create` once** (`warmNodeCreates`, `src/core/dsp/warm-creates.ts`), before it
builds the project's graphs. Over 153 slices the p99 is the second-longest slice, and in runs 3 and 4 that is a slice a collection
fell in (3 or 4 slices of each row). The figure held against 0.3 ms is the p99 of the slices no collection fell in
(`p99Uncollected`), with the all-slices p99 and the collections reported beside it. Told apart, in ms:

| Row | Slices with a collection | p99 of the others | Longest of the others |
|---|---|---|---|
| Warmed (`real@48`) | 4 / 3 | **0.338 / 0.306** | 0.366 / 0.342 |
| Cold (`real-cold@48`) | 4 / 4 | 0.390 / 0.407 | 0.570 / 0.603 |

- **The warming takes the type's first `create` out of the slices.** The longest slice no collection fell in is the first plan's
  first slice in both rows (the master's insert graph of *Low Light*, 15 types, stereo): 0.57 to 0.60 ms cold, 0.34 to 0.37 ms
  warmed. A slice that places a type no build used before no longer stands out.
- **What is left above 0.3 ms is the first two slices after the preparation**, 0.31 to 0.37 ms, and the collections. The rest are
  below 0.3 ms. Built a second time from a copy of its plan, that first slice takes 0.16 to 0.20 ms: what its first build pays more
  is the build's own code (`StageBuild`, the tables, the lifted and stereo instances) on paths the empty project's preparation did
  not take, not a type's `create`. Warming the stereo setups of the `layout` types as well, or running every `create` eight times,
  measured no better (eight times worse: its 40 MB of lines brought collections into the builds).
- **The cost in `prepareEngine`**, the first run of every `create` in a fresh process, two runs each: 1.56 / 1.57 ms at 44.1 kHz,
  1.58 / 1.75 at 48 kHz, 1.75 / 1.66 at 96 kHz (1.53 / 1.55 in the rows above, `warmMs`); a second run takes 0.33 to 0.46 ms. It
  allocates 0.9 MB of heap and 4.8, 5.2 and 10.3 MB of array buffers at those rates, mostly the 8 s lines of `delay` and
  `pingPong`, all of it collectible when `prepareEngine` returns. These figures come from Node, not the worklet.
- **The collection counts are indicative.** A worker's isolate sizes its young generation differently from the worklet's, so how
  many slices a collection falls in, and which, will differ there.

**The build's start** costs 0.07 to 0.16 ms, made where the command is applied and outside the budget. That covers its parts and
its pool. The plan's deserialisation in `port.onmessage` (about 0.03 ms for the flagship's, step 1) is outside the budget too.

## The sets kept during a build

A set kept during a build is played onto what the build has made, a set a step, after its automation is wired. A set kept after
that is played at the install. A set jumps every instance of its node, so its cost grows with the copies:

| Row | Sets | Replay, ms | µs a set |
|---|---|---|---|
| Flagship 32 × 4, every parameter | 33 | 0.156 / 0.151 | 4.72 / 4.58 |
| 40 oscillators 32 × 4, every parameter | 160 | 0.788 / 0.725 | 4.93 / 4.53 |

A set counts 1 + ⌊copies / 64⌋ units: 3 at 136 copies (7 µs at a unit's time), 1 in an insert graph. The kept sets are coalesced
to the last set of each target, so however many sets stream during a build, the work is at most one set per target of the plan.

The build plays as many sets as were kept when it reached its replay. Those kept after that are played at the install, which counts
them, so sets streaming faster than the replay plays them can't put the install off. With 20 targets set every block on the flagship
at 32 × 4, the install comes within 100 blocks (the test). In that case the install's step can be bigger than the budget alone: at
most every target of the plan, 3 units each at the cap. That is the one step besides a heavy `create` that can exceed it.

## Node types

71 types. A light `create` takes 1 to 3 µs, and the executor adds about 1 µs a node.

A type's units are rounded from a noisy µs reading at 48 kHz. A type near a half unit reads one way or the other from run to run,
and the unit's own time moves with the load and with the executor's cost: it fell from 2.95 to 2.35 µs when this round cut the
build's garbage, so every heavy type reads more units than in the first round.

| Type | µs | Units | Declared at 48 kHz |
|---|---|---|---|
| `pingPong`, the heaviest `create` | 37.3 / 45.4 | 16 / 20 | 18, × the rate over 48 kHz |
| `delay` | 15.3 / 14.4 | 7 / 7 | 9, × the rate over 48 kHz |
| `reverb` | 12.1 / 13.9 | 6 / 6 | 5 per instance, × the rate over 48 kHz |
| `pan` | 5.3 | 3 | 3 |
| `trackIn`, `masterIn`, `returnIn`, `groupIn`, `downmix`, `xyPad`, `controlDelay`, `mapRange`, `compressor`, `smooth` | 2.6 to 4.8 | 2 | 2 |
| `perlin`, `pitch`, `comb`, and in one run `divide`, `clamp`, `schmitt`, `clock` | 2.5 to 3.3 | 2 | 1, within the constant's margin |

The constant's margin covers the last row: 48 units of nodes twice a light one's work take about 0.23 ms.

The lines of `delay` and `pingPong` hold 8 s each, so their `create` grows with the rate (from 48 to 96 kHz, `delay` 16 → 41 µs
and `pingPong` 28 → 89 µs). The declared units follow the rate linearly.

## Garbage per node instance

The flagship at 32 × 4, bytes per node instance (1632), two runs each:

| | Allocated | Kept | Garbage |
|---|---|---|---|
| Before this round | 10,893 / 10,903 | 5,556 / 5,555 | 5,337 / 5,348 |
| After | 10,262 / 10,262 | 5,522 / 5,522 | 4,739 / 4,739 |

**What was cut** (11% of the garbage):
- `StageBuild.step`'s closures;
- a fresh list of views per port and instance, now one list per buffer for all readers;
- the callback-made arrays.

**What remains:**
- the nodes' own `create` (about 5 KB per instance allocated, part of it temporary);
- the setup copied per copy (`{ ...setup, voiceSalt, lane }`);
- the per-copy maps and contexts of the build;
- the lists the executor's records are made from.

Cutting that further is a pooling design, not this step's.

## The pool at the cap

| Shape | Bytes | Allocation, ms | Writing it once, ms |
|---|---|---|---|
| 32 × 4 | 2,277,888 | 0.0030 / 0.0020 | 0.155 / 0.139 |
| 16 × 8 | 2,392,576 | 0.0024 / 0.0032 | 0.158 / 0.155 |

The system hands the pages over untouched, so the first renders pay for them as they first write each one.

## The allocation probe

Bytes a block, run 1 / run 2 (taken after this step's second review round; load 5.7 → 4.3 and 2.4 → 3.1):
- *Drop*: 1160.7 / 1160.7
- *steal*: 80.1 / 80.1
- *automation*: 35.8 / 35.8
- *arp*: 143.2 / 143.2
- *bent*: 43.9 / 43.9; *bent-still* and *unison*: 43.75
- *unison-sets*: 50.8 / 50.8
- *arrangement*: 1.43 / 1.43
- every other scene: 0
- 0 of 151 node and graph rows

This is as at I3b and step 1. Run 3, with the warming (load 2.68 → 4.02), reads the same: *Drop* 1160.6, *arp* 140.8 (a row that
moves with V8's tiering, [gotchas](../../../dev/gotchas.md#measuring)), every other scene as above, 0 of 151 node and graph rows.
The probe measures steady blocks only and never runs `prepareEngine`, so its rows, unmoved, say nothing of the warming's own
allocation (above). The first round's earlier runs read *sets* 312, *bent* 84 and *unison-sets* 70. The cause was
closures in `Engine.applyPlanned`, which made V8 allocate a context on every command; they moved out of it (`notesEnder`), and
the one for a `track/setVoices` is made only for a structural one.
