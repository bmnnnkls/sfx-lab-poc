# Engine PI, I4a step 5: whole blocks, the harness

**Question.** What do whole blocks (step 5 of the [I4a plan](../../../archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md): every track renders a
block once, an instrument splits only its own global and voice stages at its own notes) cost against the commit before, on the
scenes and on a new scene made for it, an arpeggio in 32nd notes on one track beside eight held pads; how do the scenes and the
presets stand against [I3b's baseline](../../engine-pi-i3b/final/README.md); and does the allocation probe move?

**Method.** The scene runner (`engine-cpu`) and the preset runner (`engine-presets`) on the native runner (`npm run measure`), the
probe (`engine-alloc`) once. The new scene is `scene/arpeggio/1-32nds-and-pads` (`tests/harness/arpeggio-scene.ts`): Glass Rain's
*Arp* playing a bar of 32nd notes at 120 BPM, each a 64th long, through the plain note graph, beside eight copies of its *Pad* each
holding a four-note chord, with the project's returns and master; it is the last scene row (`measuredProjects`), and not in the
reference set. Against the commit before, `bf740c2` with only the scene's harness code copied in (uncommitted, in a worktree of its
own: A) and step 5's tree (B), timed in one window as A, B, B, A, twice (`scenes-A1` … `scenes-B4`); each side's figure is the mean
of its four runs' medians. Against I3b, the mean of step 5's four scene runs and two preset runs (`presets-P1`, `presets-P2`) against
the mean of I3b's two runs of each. Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks; the 1-minute load
1.7 to 2.3 before and after every run, a baseline by [verification](../../../dev/verification.md#the-cpu-harness)'s rule. The files
record `commit: bf740c2` with step 5's uncommitted tree (`dirtyFiles`), the A runs the worktree's.

**Against the commit before** (ms a block; B/A):

| Scene | A | B | B/A |
|---|---|---|---|
| `scene/arpeggio/1-32nds-and-pads` | 0.6589 | 0.6559 | 0.995 |
| `scene/low-light/2-groove` | 0.1422 | 0.1381 | 0.971 |
| `scene/low-light/3-stab` | 0.1672 | 0.1613 | 0.965 |
| `scene/low-light/4-hook` | 0.1896 | 0.1820 | 0.960 |
| `scene/glass-rain/6-clearing` | 0.1517 | 0.1542 | 1.017 |
| `scene/demo/1` | 0.0266 | 0.0270 | 1.017 |

Over the 20 scenes the geometric mean of B/A is 0.992; the largest +1.7% (*glass-rain/6-clearing*, *demo/1*), the smallest −4.0%
(*low-light/4-hook*). The arpeggio scene does not move: at 120 BPM a 32nd note is 3000 frames, so its on and its off cut about two
blocks in 23, and before step 5 those cuts added a render of each of the nine instruments, their insert graphs and strips and the
master to those blocks only; within the four runs' spread (0.639 to 0.697 ms). Low Light's scenes, whose sixteen tracks play off the
block grid (swung hats, the shaker), gain 1 to 4%.

**Against I3b's baseline** (the exit criterion: no scene and no preset more than 10% slower without a note): 19 scenes, geometric mean
0.972, the largest +1.7% (*demo/4*); 319 presets, geometric mean 0.991, the largest +5.1% (*factory/textures/dust/per-voice*), then
+3.6% and +3.5%. Between step 5's two preset runs, |P2 − P1| over P2 is at most 6.2% (*factory/drums/open-hat/pattern*), then
5.2% (*low-light/arp/held*); over P1, the smaller of the two, as `compare-runs.ts` divides, 6.6% and 5.5%. I3b's runs were taken at a
load of 3 to 5.

**The allocation probe** (`alloc/cpu-alloc.json`), bytes a block, against step 4's rows: *Drop* 1160.7 (1161), *steal* 79.8 (80),
*automation* 35.8 (36), *arp* 143.0 (140 to 144 by its place in the process, BACKLOG X18), *bent*, *bent-still* and *unison* 43.75
(44), *unison-sets* 50.8 (51), *arrangement* 1.43 (1.4), every other scene 0, and 0 on all 151 node and graph rows. No collection in
any window.

**After the first review's rework** (the pitch as the glided key's ramp plus an offset's, bend times range and detune, in the Note node; the per-track lists
starting at 16 records), the same runs again, not kept: the load was 4.4 to 8.2, so no baseline. Against `bf740c2`, timed A, B, B, A
twice in the same window: scenes 0.994 (largest +2.0%, *starters/1-start*), the arpeggio scene 0.985. Against I3b at that load:
scenes 1.033 (largest +6.7%, *demo/4*), presets 1.016 (largest +6.8%, *factory/starters/expressive-lead/per-voice*). The probe read as
above (*arp* 140.6, *Drop* 1160.9), 0 on all 151 node and graph rows. After the second rework (the offset with a ramp of its own) the
probe read *arp* 142.3, the rest as above.

**Denser arpeggios** (the performance review's scratch script, not in the harness; the arpeggio scene stays as the plan names it, the
owner's call). N arpeggio tracks (Glass Rain's *Arp*, the plain note graph) beside the eight held pads and the returns, at 120 BPM, two
runs a side, load 3.1 to 5.5, so not a baseline:

| Case | Blocks split | A, ms a block | B, ms a block | B/A |
|---|---|---|---|---|
| 1 arpeggio, a step every eighth of a beat | about 1 in 8 | 0.775, 0.776 | 0.768, 0.762 | about 0.99 |
| 4 arpeggios, eighths, staggered | about 40% | 1.025, 1.012 | 0.982, 0.975 | about 0.96 |
| 8 arpeggios, 32nds of a beat, staggered | about all | 1.732, 1.696 | 1.527, 1.340 | 0.79 to 0.88 |

The gain grows with how often a block is split; the last row's two B runs differ by 14%, so it reads "faster", not a figure.
