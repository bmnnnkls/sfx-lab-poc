# The 43 preset rows of BACKLOG X23, sorted (I4b step 10)

The 43 rows read 10% to 21% slower at I3b than at I3a, with no recorded cause. X23 named two suspects: the Note node
writing all eleven outputs, and the oscillator copying parameters that have no buffer.

## The answer

| Rows | What was found |
|---:|---|
| 0 | explained in full |
| 41 | **the Note node in part; the rest: no cause found** |
| 2 | **no cause found** (both `idle`: no voice sounds, so neither suspect runs) |

* **The Note node's share, by counting calls: 7% to 27% of a row's I3a-to-I3b rise, 15% for the middle row.** This is the
  figure to use: the calls were counted, and the node alone costs 0.069 µs a block with three outputs read against 0.247 µs at
  step 9 (eleven written).
* **Two timings of the same saving disagree, so neither is the headline.** See [Where the two timings differ](#where-the-two-timings-differ).
* **The 43 rows read 1.051 of I4a's stored figures on average, so about 5% slower.** That is not proof that the code got slower:
  I4a's code was not run again here, and the machine's own speed moves from day to day. Two inferences from other days:
  * **The better one: the machine alone may explain all of it.** On 2026-11-28, on a quiet machine, I4a's own code read 6.9%
    (scenes) and 7.1% (presets) above its own stored figures (the plan's ledger, "After step 6, 2026-11-28"). That is more than
    the 5% here. It times whole scenes and presets, as these rows do.
  * **The weaker one: about 3%.** The 81 node rows, whose code mostly did not change, read 1.029 of I4a's stored figures. They
    time a node alone, not a voice.
* **The oscillator's copies cost the node, but cause none of these rows.** Only 8 of the 43 rows run that path at all, at most
  1.1 calls a block. Alone, skipping them saved 0.06 to 0.15 µs of 1.1 to 2.3 µs a call on most cases (the runs behind this one
  sentence were not kept).
* **No row is slower than step 9 beyond noise**: the 43 read 0.972 of it on average. The worst is *drops* `idle`, 1.0003.

## Where the two timings differ

There were two ways to time what the Note node's change saves:

1. **Step 9 less this tree**, run in turn in one session. This takes in every change of part A.
2. **This tree less a copy of it in which every Note output counts as read**, a second session. This takes in the Note node alone.

The first should be at least as large as the second. It is smaller in 35 of the 43 rows, and in 11 rows the two are more than
0.25 µs apart:

| Row | Step 9 less this tree µs | All read less plain µs | By count µs |
|---|---:|---:|---:|
| factory/drums/knocks/chord | 0.81 | 1.33 | 0.71 |
| factory/bass/bass/pattern | 0.29 | 0.59 | 0.30 |
| factory/starters/noise-sweep/chord | 1.15 | 1.58 | 0.71 |
| low-light/kick/pattern | 0.62 | 0.91 | 0.38 |
| low-light/bass/pattern | 0.41 | 0.70 | 0.30 |
| low-light/arp/pattern | 0.17 | 0.72 | 0.22 |
| low-light/drone/pattern | 0.28 | 0.83 | 0.44 |
| glass-rain/pad/held | 0.16 | 0.46 | 0.18 |
| glass-rain/drops/chord | 0.83 | 1.21 | 0.53 |
| starters/expressive-lead/pattern | 0.24 | 0.90 | 0.71 |
| reference/unison-7/pattern | 1.55 | 1.17 | 0.62 |

Over the 43 rows the mean saving is 0.47 µs by the first, 0.59 µs by the second and 0.30 µs by
count. Why the timings are above the count is not known. A guess: the voice's buffers are fewer, so they sit better in the
cache. The second way said 15% to 55% of the rise. A timed share under about 0.5 µs is weak evidence: the same rule
first blamed the oscillator in eight rows, and the counts showed seven of them never run its changed path.

## What is stored, and from when

[x23/](x23/) holds what the claims need, reduced from the runs of 2026-12-02:

| File | What it holds |
|---|---|
| `presets.json` | All 319 preset rows, three runs each: step 9, this tree, a copy of it, and the copies with every Note output read and with step 9's oscillator |
| `nodes.json` | The node rows, three runs each: step 9 and this tree |
| `counts.json` | Per row of the 43: calls a block of the Note node and the oscillator, and the Note outputs something reads |
| `profiles.json` | Per row of the 43: the CPU profile's samples, the Note node's share and the five largest functions |
| `loads.txt` | The load average around each run |

The command behind each file is below. Two things are not stored: the raw runs, and the script that reduced them to these
files. The scripts in [x23/scripts/](x23/scripts) are the ones that ran, except that the output folder is now a variable.
Run one from the repository root, where `<folder>` has a slash at the end and holds `rows43.json` (the 43 row names):

`ROOT=$PWD SP=<folder> node --experimental-transform-types --import ./scripts/review-benchmark/loader.mjs <script>`

| File | Command |
|---|---|
| `presets.json` | `MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/engine-presets.measure.test.ts`, three times in each tree: step 9 and this tree in turn, then the three copies in turn. Reduced to one value per run |
| `nodes.json` | `MEASURE_OUT_DIR=<folder> npm run measure -- tests/measure/engine-nodes.measure.test.ts`, three times in step 9 and in this tree, in turn with the preset runs |
| `counts.json` | `notecalls.ts`, `vary.ts` and `count.ts`. Each builds the 43 rows' cases with `presetCases` and `PresetRun` (`tests/harness/cpu-presets.ts`). The first two count the calls of a node's `process` over 5 s of audio, the third the plan's read Note outputs |
| `profiles.json` | `profile.ts`, with `OUT=<file name>`: V8's sampling profiler (`node:inspector`, 100 µs) around `PresetRun.render(5)` of each of the 43 rows, after one second of warm-up |
| `loads.txt` | `uptime`, before and after each run |

**These figures are from before the step's rework**, and were not run again. They stand for the 43 rows because
the rework changes nothing a sounding block runs:

* The Note node, the oscillator and what the plan marks as read are the same code as before.
* Buffers differ only for nodes with two or more unread outputs that may stop for silence. Today that is a compressor or a
  pitch detector nothing hears, and such a node does not run.
* A compressor's switch lists its `gr` again. The list is used only while a switch fades, when a part is cleared, and before a
  node stops for silence, all as at step 9.

## How it was measured

* All timings: µs per 128-frame block, the median of three runs of `engine-presets`, native runner, 2026-12-02, on a
  machine with 12 cores. The load average over one minute was 1.7 to 3.2 (step 9 against this tree) and 2.6 to 4.0 (with and
  without each change).
* **I3a, I3b, I4a**: stored runs of other days (the mean of two). **Step 9** (`2d96337`) and **this tree**: one session, run in turn.
* **By timing** ("All read less plain"): the order was fixed (plain, all read, old oscillator), so the result can lean by up to
  0.4% (the old oscillator read 1.0035 on all 319 rows, most of which never run its changed path).
* **By count**: Note calls a block (counted over 5 s) times 0.178 µs, the node alone at step 9 less the node alone with three
  outputs read. Rows that read fewer than three save a little more than this. One row reads more and so saves a little less:
  `starters/expressive-lead/pattern` reads four outputs, so its stated 0.71 µs is too high by a little.
* **Cause**: "Note node in part" where all three paired runs agree, the timed share is above the spread of the plain tree, and the
  row calls the node.
* A CPU profile of each row (100 µs samples, 5 s of audio, 77 to 860 samples a row) shows the Note node at 0% to 2.0% of the
  time, after the change.

## The rows

"Rise" is I3b less I3a. "Note" is the Note node's share: by count, and by the second timing above.

| Row | I3a→I3b | Rise µs | I4a µs | Step 9 µs | Now µs | Now/I4a | Now/step 9 | Note calls a block | Note by count µs | Note by timing µs | Cause |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| factory/drums/kick/pattern | 1.128 | 2.84 | 24.35 | 26.21 | 25.30 | 1.039 | 0.965 | 2.12 | 0.38 | 0.95 | Note node in part, the rest: no cause found |
| factory/drums/knocks/chord | 1.117 | 3.33 | 30.14 | 32.95 | 32.14 | 1.066 | 0.975 | 4.00 | 0.71 | 1.33 | Note node in part, the rest: no cause found |
| factory/drums/knocks/pattern | 1.115 | 1.79 | 16.60 | 17.68 | 17.17 | 1.034 | 0.971 | 1.65 | 0.29 | 0.32 | Note node in part, the rest: no cause found |
| factory/drums/knocks/per-voice | 1.128 | 0.78 | 6.55 | 7.18 | 6.97 | 1.066 | 0.972 | 1 a voice | 0.18 | 0.34 | Note node in part, the rest: no cause found |
| factory/drums/heart/held | 1.124 | 0.98 | 8.62 | 9.22 | 8.90 | 1.032 | 0.965 | 1.00 | 0.18 | 0.31 | Note node in part, the rest: no cause found |
| factory/drums/heart/chord | 1.165 | 1.94 | 12.90 | 14.37 | 13.81 | 1.070 | 0.961 | 2.00 | 0.36 | 0.68 | Note node in part, the rest: no cause found |
| factory/bass/bass/pattern | 1.143 | 2.58 | 19.59 | 21.19 | 20.90 | 1.067 | 0.986 | 1.69 | 0.30 | 0.59 | Note node in part, the rest: no cause found |
| factory/bass/sub/per-voice | 1.207 | 0.73 | 3.90 | 4.45 | 4.27 | 1.095 | 0.959 | 1 a voice | 0.18 | 0.27 | Note node in part, the rest: no cause found |
| factory/keys-and-synths/pad/held | 1.139 | 1.52 | 11.98 | 13.05 | 12.71 | 1.060 | 0.974 | 1.00 | 0.18 | 0.38 | Note node in part, the rest: no cause found |
| factory/generative/drops/idle | 1.112 | 0.58 | 5.52 | 5.93 | 5.94 | 1.074 | 1.000 | 0.00 | 0.00 | 0.02 | no cause found |
| factory/textures/drone/held | 1.110 | 1.28 | 12.32 | 13.46 | 13.07 | 1.061 | 0.971 | 1.00 | 0.18 | 0.54 | Note node in part, the rest: no cause found |
| factory/textures/drone/pattern | 1.162 | 3.52 | 24.03 | 25.56 | 24.87 | 1.035 | 0.973 | 2.49 | 0.44 | 0.82 | Note node in part, the rest: no cause found |
| factory/textures/riser/pattern | 1.106 | 1.21 | 11.94 | 12.73 | 12.27 | 1.028 | 0.964 | 1.04 | 0.18 | 0.41 | Note node in part, the rest: no cause found |
| factory/textures/wind/held | 1.148 | 1.51 | 11.22 | 12.02 | 11.74 | 1.046 | 0.976 | 1.00 | 0.18 | 0.36 | Note node in part, the rest: no cause found |
| factory/starters/basic-synth/held | 1.118 | 0.87 | 7.98 | 8.55 | 8.29 | 1.039 | 0.970 | 1.00 | 0.18 | 0.32 | Note node in part, the rest: no cause found |
| factory/starters/basic-synth/chord | 1.162 | 2.59 | 17.57 | 19.52 | 18.34 | 1.044 | 0.939 | 4.00 | 0.71 | 1.21 | Note node in part, the rest: no cause found |
| factory/starters/fm-bell/idle | 1.125 | 0.50 | 4.28 | 4.64 | 4.58 | 1.070 | 0.988 | 0.00 | 0.00 | -0.00 | no cause found |
| factory/starters/noise-sweep/held | 1.127 | 0.90 | 7.81 | 8.26 | 7.90 | 1.011 | 0.957 | 1.00 | 0.18 | 0.37 | Note node in part, the rest: no cause found |
| factory/starters/noise-sweep/chord | 1.190 | 2.89 | 17.31 | 18.88 | 17.73 | 1.024 | 0.939 | 4.00 | 0.71 | 1.58 | Note node in part, the rest: no cause found |
| low-light/kick/pattern | 1.119 | 2.66 | 23.07 | 25.82 | 25.20 | 1.092 | 0.976 | 2.12 | 0.38 | 0.91 | Note node in part, the rest: no cause found |
| low-light/kick/per-voice | 1.112 | 0.89 | 8.19 | 9.22 | 8.90 | 1.087 | 0.966 | 1 a voice | 0.18 | 0.38 | Note node in part, the rest: no cause found |
| low-light/tok/held | 1.122 | 1.23 | 10.82 | 11.42 | 11.10 | 1.027 | 0.973 | 1.00 | 0.18 | 0.39 | Note node in part, the rest: no cause found |
| low-light/tok/chord | 1.130 | 3.72 | 30.68 | 32.79 | 31.68 | 1.032 | 0.966 | 4.00 | 0.71 | 1.25 | Note node in part, the rest: no cause found |
| low-light/tok/pattern | 1.138 | 2.11 | 16.23 | 17.38 | 16.93 | 1.043 | 0.974 | 1.65 | 0.29 | 0.52 | Note node in part, the rest: no cause found |
| low-light/tok/per-voice | 1.148 | 0.90 | 6.66 | 7.14 | 6.86 | 1.030 | 0.961 | 1 a voice | 0.18 | 0.32 | Note node in part, the rest: no cause found |
| low-light/bass/pattern | 1.143 | 2.89 | 21.27 | 23.64 | 23.23 | 1.092 | 0.983 | 1.69 | 0.30 | 0.70 | Note node in part, the rest: no cause found |
| low-light/bass/per-voice | 1.100 | 0.81 | 8.14 | 9.30 | 8.95 | 1.099 | 0.962 | 1 a voice | 0.18 | 0.22 | Note node in part, the rest: no cause found |
| low-light/arp/held | 1.168 | 4.34 | 28.50 | 30.82 | 30.30 | 1.063 | 0.983 | 2.40 | 0.43 | 0.64 | Note node in part, the rest: no cause found |
| low-light/arp/pattern | 1.143 | 3.21 | 24.32 | 25.19 | 25.02 | 1.029 | 0.993 | 1.23 | 0.22 | 0.72 | Note node in part, the rest: no cause found |
| low-light/drone/held | 1.121 | 1.73 | 15.21 | 16.54 | 16.23 | 1.067 | 0.981 | 1.00 | 0.18 | 0.49 | Note node in part, the rest: no cause found |
| low-light/drone/pattern | 1.165 | 4.05 | 26.06 | 28.42 | 28.13 | 1.080 | 0.990 | 2.49 | 0.44 | 0.83 | Note node in part, the rest: no cause found |
| low-light/riser/pattern | 1.115 | 1.31 | 11.76 | 12.67 | 12.28 | 1.043 | 0.969 | 1.04 | 0.18 | 0.45 | Note node in part, the rest: no cause found |
| glass-rain/pad/held | 1.113 | 1.60 | 15.22 | 16.15 | 15.98 | 1.050 | 0.990 | 1.00 | 0.18 | 0.46 | Note node in part, the rest: no cause found |
| glass-rain/heart/held | 1.149 | 1.17 | 8.69 | 9.25 | 8.93 | 1.027 | 0.965 | 1.00 | 0.18 | 0.44 | Note node in part, the rest: no cause found |
| glass-rain/drops/held | 1.120 | 2.45 | 21.46 | 22.88 | 22.48 | 1.047 | 0.982 | 1.00 | 0.18 | 0.39 | Note node in part, the rest: no cause found |
| glass-rain/drops/chord | 1.118 | 5.61 | 50.18 | 54.23 | 53.39 | 1.064 | 0.985 | 3.00 | 0.53 | 1.21 | Note node in part, the rest: no cause found |
| glass-rain/drops/per-voice | 1.126 | 1.74 | 14.63 | 15.77 | 15.49 | 1.059 | 0.982 | 1 a voice | 0.18 | 0.32 | Note node in part, the rest: no cause found |
| glass-rain/wind/held | 1.137 | 1.52 | 11.91 | 12.85 | 12.51 | 1.050 | 0.974 | 1.00 | 0.18 | 0.39 | Note node in part, the rest: no cause found |
| starters/basic-synth/held | 1.121 | 0.90 | 8.03 | 8.55 | 8.25 | 1.027 | 0.964 | 1.00 | 0.18 | 0.35 | Note node in part, the rest: no cause found |
| starters/noise-sweep/held | 1.122 | 0.88 | 7.75 | 8.33 | 7.98 | 1.030 | 0.958 | 1.00 | 0.18 | 0.42 | Note node in part, the rest: no cause found |
| starters/sine-sub/pattern | 1.107 | 1.60 | 15.30 | 16.39 | 15.61 | 1.020 | 0.952 | 2.21 | 0.39 | 0.69 | Note node in part, the rest: no cause found |
| starters/expressive-lead/pattern | 1.101 | 4.45 | 45.82 | 47.17 | 46.93 | 1.024 | 0.995 | 3.98 | 0.71 | 0.90 | Note node in part, the rest: no cause found |
| reference/unison-7/pattern | 1.161 | 4.06 | 26.40 | 29.59 | 28.05 | 1.062 | 0.948 | 3.50 | 0.62 | 1.17 | Note node in part, the rest: no cause found |
