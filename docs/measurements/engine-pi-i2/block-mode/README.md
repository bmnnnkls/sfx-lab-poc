# Engine PI, I2 step 7: block mode

**Question.** What does block mode save per preset (I2 plan, step 7: a modulator, control or pure math node whose outputs
only block-rate readers take renders one frame per block, ADR-0005 "Rates are decided by the executor, not by the wire"),
and does the modulated-parameter runner's table stay where step 3 left it? Block mode must not change the sound; that is
checked by the tests, not here (below).

**Method.** Two runners ([verification](../../../dev/verification.md#the-cpu-harness)), on the native runner, and the
allocation probe:

* The per-preset harness, `tests/measure/engine-presets.measure.test.ts`: µs per 128-frame block for every preset playing the
  reference phrase (held, chord, pattern), the same track idle, and µs per voice. Run with block mode on (the default) and with
  `BLOCK_MODE=0` (every node renders its whole block), alternating on, off, on, off. The JSON's `blockMode` says which.
* The modulated-parameter runner, `tests/measure/engine-modulation.measure.test.ts`, twice, against step 3's after runs
  ([derives](../derives/README.md), `after-1.json`, `after-2.json`). Its node rows run each node alone with `ctx.hop` 1, and its
  executor and route rows feed audio-rate parameters, so block mode is not used in any of them: the table checks that the
  block-mode paths added to `process` (the LFO's, Perlin's, the envelope's and the switch's) and to `runStage` cost the full
  render nothing.
* The allocation probe, `tests/measure/engine-alloc.measure.test.ts` ([the allocation probe](../../../dev/verification.md#the-allocation-probe)):
  each case warmed up until two windows agree, then the growth of the heap over a window, collections counted; its ten scenes
  and every node type alone, plain and under a curve. The routed scene now holds two nodes in block mode (a multiply whose
  inputs are their last frames, an Add whose bound operand ramps every block, taken at its last frame), and the sets scene's
  insert-graph LFO is in block mode (the whole block while a recall ramps its parameters).

**Runs.** 2026-11-15, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, 48 kHz, 128-frame blocks, every run a baseline
(1-minute load below 6 before and after; the 5-minute load in brackets). The files record `commit: bb73ffc` with the step's
uncommitted tree, after the rework that gave the LFO's and Perlin's full render a method of their own (below).

| File | Runner, block mode | Load before → after |
|---|---|---|
| `modulation-1.json` | modulated-parameter | 3.81 (3.08) → 2.32 (2.79) |
| `modulation-2.json` | modulated-parameter | 2.32 (2.79) → 2.58 (2.79) |
| `presets-on-1.json` | per-preset, on | 2.58 (2.79) → 2.60 (2.78) |
| `presets-off-1.json` | per-preset, off | 2.60 (2.78) → 2.43 (2.74) |
| `presets-on-2.json` | per-preset, on | 2.40 (2.73) → 2.18 (2.67) |
| `presets-off-2.json` | per-preset, off | 2.18 (2.67) → 1.92 (2.59) |
| `cpu-alloc.json` | the allocation probe, after the rework | 3.76 (2.83) → 8.15 (5.62), beside the unit suite; allocation is not load-sensitive |

`compare-runs.ts` flags no row of 318 between the two modulation runs; between the two preset runs with block mode on it
flags 2 of 309 (`expressive-lead/idle`, 12%), and between the two with it off 7 (drum per-voice and chord rows, 10 to 13%):
single preset rows move by that much from run to run here, so a part's mean is what to read.

```sh
for run in 1 2; do
  for mode in 1 0; do
    uptime
    BLOCK_MODE=$mode MEASURE_OUT_DIR=<dir>/presets-$mode-$run npm run measure -- tests/measure/engine-presets.measure.test.ts   # cpu-presets.json
    uptime
  done
done
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## What block mode saves per preset

The mean of the two runs on each side; the ratio is block mode on over off, so below 1 is a saving. Three independent pairs
were taken: these files' (after the rework), the step's first pair (before it, same method) and the performance reviewer's.

| Part | Rows | These files | First pair | Reviewer's pair |
|---|---|---|---|---|
| held | 67 | 1.001 | 0.982 | 1.007 |
| chord | 67 | 0.975 | 0.989 | 0.996 |
| pattern | 67 | 0.990 | 0.991 | 1.002 |
| idle | 54 | **0.943** | **0.957** | **0.954** |
| per voice | 54 | 0.984 | 0.999 | 1.006 |

Only the idle rows and Glass Rain save reliably: Glass Rain's rows, every part together, read 0.924 here, 0.928 and 0.931 in
the other pairs. Held, chord, pattern and per voice move between pairs by 1 to 3%, as much as two runs of the same mode
differ, so on them block mode's saving is within the noise and is not claimed. Low Light reads 0.988 here, the Factory
0.987, the Starters 0.995, the reference patches 0.995. No row is more than 10% slower with block mode on in any pair (the
slowest here 1.03, `low-light/dust/per-voice`).

The largest savings in these files, µs per block:

| Row | Off | On | On/off | Saved |
|---|---|---|---|---|
| `glass-rain/wind/idle` | 6.23 | 4.05 | 0.65 | 2.18 |
| `glass-rain/ticks/idle` | 6.24 | 4.19 | 0.67 | 2.05 |
| `glass-rain/drops/idle` | 7.69 | 5.40 | 0.70 | 2.29 |
| `glass-rain/bells/idle` | 7.76 | 5.53 | 0.71 | 2.23 |
| `low-light/drone/idle` | 8.34 | 6.10 | 0.73 | 2.24 |
| `glass-rain/pad/idle` | 8.87 | 6.74 | 0.76 | 2.13 |
| `factory/effects/tracks/wander/held` | 11.61 | 9.69 | 0.83 | 1.92 |
| `glass-rain/wind/held` | 11.92 | 10.08 | 0.85 | 1.84 |
| `glass-rain/ticks/held` | 12.44 | 10.72 | 0.86 | 1.72 |
| `glass-rain/ticks/pattern` | 15.05 | 13.06 | 0.87 | 1.99 |

The saving is a fixed 2 µs or so a block per track that has a Perlin and the math on it feeding pans (the insert graphs of
Glass Rain, *wander*) or knobs feeding block-rate parameters; it doesn't grow with the voices, since what block mode takes
is mostly in insert graphs and the global stage, so it shows in the idle part and is lost in the noise of the others. In the shipped graphs block mode
takes 147 of 335 controls, 15 of 177 multiplies, 8 of 18 Perlins, two of 8 xy pads, one of 5 switches and one of 5 mixes
(the 119 distinct graphs the reference set builds); none of the content's 7 LFOs, 95 envelopes and 14 Randoms. The rest
feed an audio-rate parameter (a gain, a cutoff, a frequency, a detune), an audio input or a sink, are read across into a
shared stage, or have their gate or trigger wired, and render the block.

## The scenes against HEAD

The performance reviewer's run of the scene harness (`engine-cpu`), the step's tree (before the rework) against HEAD
`bb73ffc`, four interleaved pairs at load 3.75 to 4.97 (not kept here): the tree over HEAD 0.965 on the geometric mean; the
worst scene `low-light/5-break` at 1.036, within HEAD's own spread between its runs (1.03); Glass Rain's scenes 0.87 to 0.94.

## The Perlin and the LFO, warm in both modes

With the block-mode call beside the full render's loop in `process`, V8 re-optimised the Perlin's `process` once a block-mode
Perlin had run, and the full render lost an inline of `gradientNoise`: the reviewer's micro-benchmark (six Perlins routed
into block-rate parameters of an insert graph, µs per block) read 16.0 full rate before any block-mode Perlin ran, 42.1 after
(this machine; the reviewer's 16.5 → 24.3). The LFO read 27.4 full rate in a process where no LFO had run in block mode and
18.6 after, against HEAD's 19.1 to 20.2. With each full render in a method of its own (`renderFrames`), the Perlin reads 16.5
full rate whatever ran before and 6.3 in block mode, the LFO 19.3 to 20.4 full rate and 6.5 in block mode, and the envelope,
which showed neither effect, 3.9 to 4.2 (HEAD 4.2) and 2.4 in block mode. The output is unchanged bit for bit.

## The runner's table against step 3's

213 rows have a ratio in both; the geometric mean of the ratios now over step 3's is 1.007. One row is more than 10% worse:
`hzToMidi/tuning`, 1.43 → 6.18, an artefact of step 3's files, whose `after` runs hold the sampled version of that setting
(1.37 µs); step 3's table gives it as 6.05 from a later run, against which 6.18 is 2.1% worse. So no row is worse than after
step 3.

## Allocation

`cpu-alloc.json`, bytes a block (load 3.5 to 4.7): *Drop* 1160.6 (1161.9 in a run beside the unit suite), *steal* 79.3, *automation* 35.8, *no-notes* 0, *arrangement* 96.4,
*session-audio* 32.0, *count-in* 0, *arp* 140.6, *routed* 0, *sets* 0, and all 140 node rows 0 (78 plain, 62 under a curve):
the figures before the step, with the routed and sets scenes running block-mode nodes.

## Sound

Not measured here, checked by the tests: every render of the reference set is bit for bit the same with block mode on and
off (`tests/golden/block-mode.golden.test.ts`, 61 of 61, the largest difference 0) and the same as before the step (61 of 61
WAVs sha256-identical); every block-mode node's frame equals the last frame of its full render over 2000 blocks at 128, 100,
7 and mixed lengths (`dsp/nodes/block-mode.test.ts`, the largest difference 0 for every type), and so do the executor's
graphs with parameters moving at block edges, voices starting and the cases it renders whole (`instrument/block-mode.test.ts`),
and graphs with the LFO in every shape, the trigger switch, the selector and Random in block mode, at 44.1 and 48 kHz
(`instrument/block-mode-graphs.test.ts`, every frame identical).
