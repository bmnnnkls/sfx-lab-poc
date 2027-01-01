# Engine PI, I2 step 3: derives under buffers

**Question.** What does a parameter that moves inside a block cost each node, against the same node with the parameter
constant, before and after ADR-0005 rule 3 was applied to every node (I2 plan, step 3)? The plan's target is 1.2×; every
row above it after the step is listed here with its reason.

**Method.** The modulated-parameter runner, `tests/harness/cpu-modulation.ts`
([verification](../../../dev/verification.md#the-cpu-harness)): every node type with a numeric parameter alone on the node
runner's inputs, once with every parameter at its default and once per numeric parameter (not an enum, a structural or a
latched one: 164 rows over 62 types) under a curve (a buffer per block, a triangle over a second across a fifth of the
knob's travel around the default, the value after the block the curve's last frame, as the executor leaves it); the math
types again with no input wired (45 rows over 30 types, where an operand under a curve is the signal); seven interleaved
trials of at least 20 ms; and the four executor rows (`automation/...`) kept from the earlier runner. The types with no
numeric parameter (`note`, `output`, `trackIn`, `trackOut`, `monoSum`, `returnIn`, `masterIn`, `groupIn`, `trackAudio`)
have no rows. A run takes about 45 s.

**Runs.** 2026-11-14, Apple M3 Pro (12 cores), Node v24.22.1, V8 13.6, the native runner, 48 kHz, 128-frame blocks, every
run a baseline (1-minute load below 6 before and after; the 5-minute load in brackets):

| File | Engine | Load before → after |
|---|---|---|
| `before-1.json` | HEAD `068af37` (the runner of the time, no node changed) | 1.80 (2.07) → 2.03 (2.09) |
| `before-2.json` | the same | 2.03 (2.09) → 2.42 (2.17) |
| `after-1.json` | `068af37` with step 3's tree, but for one row: `hzToMidi/tuning` there is the sampled version (1.37 µs), from before tuning went back to per frame; its row in the table is the single later run described under the table (5.821 µs, 6.05×), whose figures were printed, not saved | 2.76 (3.05) → 2.82 (3.06) |
| `after-2.json` | the same, with the same one row | 2.82 (3.06) → 2.86 (3.05) |
| `head.json` | HEAD `068af37` with the final runner, right after the after runs | 2.86 (3.05) → 2.59 (2.96) |

The before runs predate the unwired rows; `head.json` gives those rows, and every constant row, a HEAD figure from the same
runner in the same window as the after runs. `compare-runs.ts` flags 3 of 235 rows (`filter/constant` 11.6%; `quantize/constant` 11.2%; `smooth/constant` 38.9%) between the before runs and 3 of 310 (`xyPad/yDefault` 17.5%; `quantize/constant` 18.9%; `quantize/in` 10.5%) between the after
runs: math and analysis rows that jump between two figures from run to run, as I1's README records for `smooth`, `schmitt`
and `quantize`.

```sh
for run in 1 2; do
  uptime
  MEASURE_OUT_DIR=<dir>/run-$run npm run measure -- tests/measure/engine-modulation.measure.test.ts   # cpu-modulation.json
  uptime
done
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

## What changed under a buffer

* **Sampled once per stretch of 16 frames, at the stretch's last frame** (a derive that costs): the filter's and the EQ's
  designs (every setting), the compressor's and the follower's attack and release, the level meter's time, the geiger's
  decay, the perlin's seed and voices, Smooth's time (the one math setting a rule names `sampled`).
  Pan works its law out per stretch and ramps the two gains between stretch ends.
* **Converted per frame through `fast-math.ts`'s `exp2`** (rule 7): the oscillator's detune, the comb's pitch, the
  sampler's root and tune; back to `2 **` at the next block without a buffer.
* **The Send** scales each frame into its own copy and adds once per block.
* **Read per frame, as before**, everything else, bit for bit: a parameter that enters the signal directly or whose derive is
  cheap (a division, a rounding, a clamp, a table lookup). Gain, width, noise, envelope and random now read their
  buffered parameters into a lane in one loop (`HeldParams.lane`); the delays work an unsynced time out inline, and a buffer
  on Feedback, Damp or Mix alone leaves the comb's period alone.

## Result

Of the 164 node rows with their inputs wired, 151 were above 1.2× before and 117 after; 119 were above 2× before and 62 after; the geometric mean of the ratios fell from 3.85 to 2.30 (with `hzToMidi/tuning` from its later run). The largest is `constant/value`, 79.4 to 68.2: a math setting that enters the output directly is taken per frame, as before (below). The executor's filter row, I1's 3.85 to 4.09×, is 1.10× here, and its gain row 1.92 to 1.26×.

The table: the mean of the two runs on each side, µs per 128-frame block; the constant column is the type's constant row
(the same for each of its parameters). Rows still above 1.2× are in bold. `hzToMidi/tuning` was moved back to per frame after
the after runs; its row is one later run of the runner's cases (every case warmed, seven interleaved trials of 20 000
blocks, load 2.70 → 2.72), its constant row 0.962 µs.

| Row | Constant µs before → after | Modulated µs before → after | Ratio before → after |
|---|---|---|---|
| `midiCC/cc` | 0.026 → 0.027 | 0.225 → 0.228 | 8.76 → **8.36** |
| `oscillator/frequency` | 2.126 → 2.278 | 2.792 → 2.841 | 1.31 → **1.25** |
| `oscillator/detune` | 2.126 → 2.278 | 3.477 → 3.485 | 1.64 → **1.53** |
| `oscillator/pitchAmount` | 2.126 → 2.278 | 2.806 → 2.855 | 1.32 → **1.25** |
| `noise/level` | 0.295 → 0.302 | 0.909 → 0.499 | 3.08 → **1.65** |
| `geiger/rate` | 0.834 → 0.842 | 1.714 → 1.646 | 2.05 → **1.95** |
| `geiger/decay` | 0.834 → 0.842 | 2.434 → 1.011 | 2.92 → **1.20** |
| `geiger/spread` | 0.834 → 0.842 | 1.677 → 1.630 | 2.01 → **1.93** |
| `geiger/gate` | 0.834 → 0.842 | 1.735 → 1.690 | 2.08 → **2.01** |
| `sampler/root` | 1.773 → 1.752 | 3.716 → 3.875 | 2.10 → **2.21** |
| `sampler/start` | 1.773 → 1.752 | 3.051 → 3.105 | 1.72 → **1.77** |
| `sampler/tune` | 1.773 → 1.752 | 4.863 → 4.117 | 2.74 → **2.35** |
| `envelope/attack` | 0.354 → 0.227 | 0.773 → 0.496 | 2.19 → **2.19** |
| `envelope/decay` | 0.354 → 0.227 | 0.775 → 0.496 | 2.19 → **2.19** |
| `envelope/sustain` | 0.354 → 0.227 | 0.776 → 0.494 | 2.20 → **2.18** |
| `envelope/release` | 0.354 → 0.227 | 0.776 → 0.496 | 2.20 → **2.19** |
| `gain/gain` | 0.112 → 0.118 | 0.794 → 0.225 | 7.11 → **1.91** |
| `filter/cutoff` | 0.831 → 0.873 | 8.345 → 0.833 | 10.07 → 0.95 |
| `filter/resonance` | 0.831 → 0.873 | 8.035 → 0.807 | 9.69 → 0.92 |
| `filter/cvAmount` | 0.831 → 0.873 | 8.054 → 0.819 | 9.72 → 0.94 |
| `filter/keyTrack` | 0.831 → 0.873 | 10.106 → 0.879 | 12.20 → 1.01 |
| `filter/gain` | 0.831 → 0.873 | 8.036 → 0.811 | 9.69 → 0.93 |
| `comb/pitch` | 1.237 → 1.053 | 3.342 → 3.420 | 2.70 → **3.25** |
| `comb/frequency` | 1.237 → 1.053 | 2.373 → 2.210 | 1.92 → **2.10** |
| `comb/feedback` | 1.237 → 1.053 | 2.376 → 1.892 | 1.92 → **1.80** |
| `comb/damping` | 1.237 → 1.053 | 2.375 → 1.875 | 1.92 → **1.78** |
| `comb/mix` | 1.237 → 1.053 | 2.382 → 1.878 | 1.93 → **1.78** |
| `lfo/rate` | 2.436 → 2.598 | 2.770 → 2.952 | 1.14 → 1.14 |
| `lfo/depth` | 2.436 → 2.598 | 2.883 → 3.094 | 1.18 → 1.19 |
| `perlin/rate` | 1.879 → 1.914 | 3.613 → 3.749 | 1.92 → **1.96** |
| `perlin/octaves` | 1.879 → 1.914 | 3.640 → 3.786 | 1.94 → **1.98** |
| `perlin/persistence` | 1.879 → 1.914 | 3.611 → 3.720 | 1.92 → **1.94** |
| `perlin/depth` | 1.879 → 1.914 | 3.610 → 3.733 | 1.92 → **1.95** |
| `perlin/seed` | 1.879 → 1.914 | 4.572 → 3.266 | 2.43 → **1.71** |
| `random/min` | 0.298 → 0.287 | 1.035 → 0.688 | 3.48 → **2.39** |
| `random/max` | 0.298 → 0.287 | 1.034 → 0.703 | 3.47 → **2.45** |
| `random/step` | 0.298 → 0.287 | 1.348 → 0.742 | 4.53 → **2.58** |
| `delay/time` | 1.359 → 1.063 | 2.977 → 2.680 | 2.19 → **2.52** |
| `delay/feedback` | 1.359 → 1.063 | 2.218 → 1.959 | 1.63 → **1.84** |
| `delay/mix` | 1.359 → 1.063 | 2.215 → 1.975 | 1.63 → **1.86** |
| `reverb/size` | 4.039 → 4.216 | 4.526 → 4.761 | 1.12 → 1.13 |
| `reverb/damping` | 4.039 → 4.216 | 4.533 → 4.787 | 1.12 → 1.14 |
| `reverb/predelay` | 4.039 → 4.216 | 4.692 → 4.951 | 1.16 → 1.17 |
| `reverb/mix` | 4.039 → 4.216 | 4.533 → 4.780 | 1.12 → 1.13 |
| `compressor/threshold` | 4.055 → 4.015 | 6.545 → 6.462 | 1.61 → **1.61** |
| `compressor/ratio` | 4.055 → 4.015 | 6.289 → 6.241 | 1.55 → **1.55** |
| `compressor/attack` | 4.055 → 4.015 | 6.580 → 4.165 | 1.62 → 1.04 |
| `compressor/release` | 4.055 → 4.015 | 6.477 → 4.245 | 1.60 → 1.06 |
| `compressor/knee` | 4.055 → 4.015 | 6.443 → 6.332 | 1.59 → **1.58** |
| `compressor/makeup` | 4.055 → 4.015 | 6.315 → 6.071 | 1.56 → **1.51** |
| `compressor/mix` | 4.055 → 4.015 | 6.321 → 6.218 | 1.56 → **1.55** |
| `eq/lowFreq` | 0.481 → 0.484 | 10.281 → 1.107 | 21.39 → **2.29** |
| `eq/lowGain` | 0.481 → 0.484 | 12.255 → 1.228 | 25.50 → **2.54** |
| `eq/midFreq` | 0.481 → 0.484 | 10.224 → 1.113 | 21.27 → **2.30** |
| `eq/midGain` | 0.481 → 0.484 | 11.500 → 1.189 | 23.93 → **2.46** |
| `eq/midQ` | 0.481 → 0.484 | 10.227 → 1.108 | 21.28 → **2.29** |
| `eq/highFreq` | 0.481 → 0.484 | 10.916 → 1.149 | 22.71 → **2.37** |
| `eq/highGain` | 0.481 → 0.484 | 12.169 → 1.186 | 25.32 → **2.45** |
| `pan/pan` | 0.293 → 0.124 | 2.016 → 0.305 | 6.89 → **2.46** |
| `width/width` | 0.354 → 0.175 | 0.796 → 0.302 | 2.25 → **1.72** |
| `stereoReverb/size` | 7.463 → 7.827 | 8.001 → 8.467 | 1.07 → 1.08 |
| `stereoReverb/damping` | 7.463 → 7.827 | 7.977 → 8.487 | 1.07 → 1.08 |
| `stereoReverb/predelay` | 7.463 → 7.827 | 8.207 → 8.573 | 1.10 → 1.10 |
| `stereoReverb/mix` | 7.463 → 7.827 | 8.005 → 8.437 | 1.07 → 1.08 |
| `pingPong/time` | 2.175 → 2.337 | 5.145 → 4.713 | 2.36 → **2.02** |
| `pingPong/feedback` | 2.175 → 2.337 | 3.946 → 3.224 | 1.81 → **1.38** |
| `pingPong/mix` | 2.175 → 2.337 | 3.940 → 3.214 | 1.81 → **1.38** |
| `send/amount` | 0.046 → 0.048 | 0.259 → 0.344 | 5.67 → **7.16** |
| `control/value` | 0.067 → 0.070 | 0.738 → 0.791 | 11.04 → **11.32** |
| `control/min` | 0.067 → 0.070 | 0.738 → 0.791 | 11.03 → **11.31** |
| `control/max` | 0.067 → 0.070 | 0.740 → 0.790 | 11.07 → **11.30** |
| `control/step` | 0.067 → 0.070 | 0.865 → 0.883 | 12.93 → **12.63** |
| `control/default` | 0.067 → 0.070 | 0.738 → 0.790 | 11.04 → **11.31** |
| `xyPad/x` | 0.126 → 0.134 | 0.953 → 1.025 | 7.53 → **7.66** |
| `xyPad/xMin` | 0.126 → 0.134 | 0.954 → 1.027 | 7.54 → **7.67** |
| `xyPad/xMax` | 0.126 → 0.134 | 0.954 → 1.023 | 7.55 → **7.64** |
| `xyPad/xStep` | 0.126 → 0.134 | 1.106 → 1.194 | 8.75 → **8.92** |
| `xyPad/xDefault` | 0.126 → 0.134 | 0.963 → 1.019 | 7.62 → **7.61** |
| `xyPad/y` | 0.126 → 0.134 | 0.956 → 1.022 | 7.56 → **7.63** |
| `xyPad/yMin` | 0.126 → 0.134 | 0.959 → 1.020 | 7.58 → **7.62** |
| `xyPad/yMax` | 0.126 → 0.134 | 0.954 → 1.022 | 7.54 → **7.64** |
| `xyPad/yStep` | 0.126 → 0.134 | 1.139 → 1.145 | 9.01 → **8.55** |
| `xyPad/yDefault` | 0.126 → 0.134 | 0.955 → 1.111 | 7.55 → **8.30** |
| `switch/offValue` | 0.045 → 0.048 | 1.214 → 1.287 | 26.82 → **27.03** |
| `switch/onValue` | 0.045 → 0.048 | 1.213 → 1.285 | 26.82 → **26.99** |
| `switch/pulse` | 0.045 → 0.048 | 1.216 → 1.299 | 26.88 → **27.28** |
| `selector/index` | 0.038 → 0.041 | 0.717 → 0.764 | 18.88 → **18.46** |
| `selector/count` | 0.038 → 0.041 | 0.727 → 0.776 | 19.16 → **18.74** |
| `led/threshold` | 0.012 → 0.013 | 0.015 → 0.016 | 1.25 → **1.25** |
| `led/low` | 0.012 → 0.013 | 0.015 → 0.016 | 1.25 → **1.25** |
| `led/high` | 0.012 → 0.013 | 0.015 → 0.016 | 1.26 → **1.25** |
| `display/decimals` | 0.012 → 0.012 | 0.015 → 0.016 | 1.25 → **1.27** |
| `bar/min` | 0.012 → 0.013 | 0.015 → 0.016 | 1.25 → **1.26** |
| `bar/max` | 0.012 → 0.013 | 0.015 → 0.016 | 1.24 → **1.26** |
| `add/a` | 0.331 → 0.348 | 1.422 → 0.451 | 4.29 → **1.30** |
| `add/b` | 0.331 → 0.348 | 1.422 → 0.454 | 4.29 → **1.30** |
| `multiply/a` | 0.331 → 0.349 | 1.420 → 0.455 | 4.29 → **1.30** |
| `multiply/b` | 0.331 → 0.349 | 1.420 → 0.456 | 4.29 → **1.31** |
| `invert/in` | 0.255 → 0.269 | 1.302 → 0.336 | 5.10 → **1.25** |
| `min/a` | 0.331 → 0.348 | 1.418 → 0.454 | 4.29 → **1.30** |
| `min/b` | 0.331 → 0.348 | 1.430 → 0.453 | 4.33 → **1.30** |
| `max/a` | 0.330 → 0.347 | 1.425 → 0.453 | 4.31 → **1.31** |
| `max/b` | 0.330 → 0.347 | 1.423 → 0.454 | 4.31 → **1.31** |
| `clamp/in` | 0.265 → 0.280 | 1.314 → 0.351 | 4.96 → **1.25** |
| `clamp/min` | 0.265 → 0.280 | 4.186 → 3.767 | 15.79 → **13.44** |
| `clamp/max` | 0.265 → 0.280 | 4.232 → 3.870 | 15.96 → **13.82** |
| `mapRange/in` | 0.466 → 0.499 | 1.520 → 0.572 | 3.26 → 1.15 |
| `mapRange/inMin` | 0.466 → 0.499 | 4.411 → 4.198 | 9.46 → **8.42** |
| `mapRange/inMax` | 0.466 → 0.499 | 4.535 → 4.158 | 9.72 → **8.34** |
| `mapRange/outMin` | 0.466 → 0.499 | 4.606 → 4.352 | 9.88 → **8.72** |
| `mapRange/outMax` | 0.466 → 0.499 | 4.717 → 4.471 | 10.11 → **8.96** |
| `quantize/in` | 0.440 → 0.452 | 1.526 → 0.543 | 3.48 → **1.21** |
| `quantize/step` | 0.440 → 0.452 | 5.102 → 4.893 | 11.64 → **10.92** |
| `quantize/offset` | 0.440 → 0.452 | 5.121 → 4.858 | 11.68 → **10.83** |
| `smooth/in` | 0.682 → 0.601 | 1.641 → 0.675 | 2.47 → 1.12 |
| `smooth/time` | 0.682 → 0.601 | 4.972 → 0.964 | 7.51 → **1.60** |
| `smooth/rate` | 0.682 → 0.601 | 5.185 → 5.057 | 7.82 → **8.41** |
| `mix/a` | 0.406 → 0.432 | 1.528 → 0.569 | 3.76 → **1.32** |
| `mix/b` | 0.406 → 0.432 | 1.533 → 0.570 | 3.77 → **1.32** |
| `mix/t` | 0.406 → 0.432 | 1.530 → 0.571 | 3.77 → **1.32** |
| `compare/a` | 0.661 → 0.673 | 1.752 → 0.789 | 2.65 → 1.17 |
| `compare/b` | 0.661 → 0.673 | 1.764 → 0.774 | 2.67 → 1.15 |
| `midiToHz/note` | 0.846 → 0.903 | 1.894 → 0.968 | 2.24 → 1.07 |
| `midiToHz/tuning` | 0.846 → 0.903 | 4.771 → 4.779 | 5.64 → **5.29** |
| `hzToMidi/hz` | 0.948 → 0.985 | 1.991 → 1.052 | 2.10 → 1.07 |
| `hzToMidi/tuning` | 0.948 → 0.962 | 6.665 → 5.821 | 7.03 → **6.05** |
| `subtract/a` | 0.331 → 0.347 | 1.424 → 0.450 | 4.30 → **1.30** |
| `subtract/b` | 0.331 → 0.347 | 1.421 → 0.450 | 4.30 → **1.30** |
| `divide/a` | 0.410 → 0.429 | 1.504 → 0.536 | 3.67 → **1.25** |
| `divide/b` | 0.410 → 0.429 | 1.501 → 0.536 | 3.66 → **1.25** |
| `abs/in` | 0.255 → 0.269 | 1.313 → 0.336 | 5.15 → **1.25** |
| `constant/value` | 0.047 → 0.050 | 3.714 → 3.433 | 79.40 → **68.17** |
| `semitonesToRatio/st` | 1.357 → 1.429 | 2.407 → 1.496 | 1.77 → 1.05 |
| `ratioToSemitones/ratio` | 0.882 → 0.916 | 1.923 → 0.993 | 2.18 → 1.08 |
| `dbToGain/db` | 1.587 → 1.630 | 2.641 → 1.695 | 1.66 → 1.04 |
| `gainToDb/gain` | 1.443 → 1.489 | 2.495 → 1.538 | 1.73 → 1.03 |
| `hzToMs/hz` | 0.448 → 0.463 | 1.506 → 0.523 | 3.36 → 1.13 |
| `msToHz/ms` | 0.450 → 0.449 | 1.499 → 0.499 | 3.33 → 1.11 |
| `sampleHold/in` | 0.583 → 0.605 | 1.674 → 0.705 | 2.87 → 1.16 |
| `sampleHold/trigger` | 0.583 → 0.605 | 1.670 → 0.707 | 2.87 → 1.17 |
| `schmitt/in` | 0.840 → 0.848 | 1.930 → 0.953 | 2.30 → 1.12 |
| `schmitt/high` | 0.840 → 0.848 | 1.911 → 0.952 | 2.27 → 1.12 |
| `schmitt/low` | 0.840 → 0.848 | 1.912 → 0.978 | 2.28 → 1.15 |
| `edge/in` | 0.567 → 0.434 | 1.617 → 0.498 | 2.85 → 1.15 |
| `edge/pulse` | 0.567 → 0.434 | 4.589 → 4.122 | 8.09 → **9.49** |
| `flipFlop/trigger` | 0.783 → 0.809 | 1.869 → 0.906 | 2.39 → 1.12 |
| `flipFlop/reset` | 0.783 → 0.809 | 1.875 → 0.912 | 2.40 → 1.13 |
| `counter/trigger` | 0.762 → 0.793 | 1.854 → 0.891 | 2.43 → 1.12 |
| `counter/reset` | 0.762 → 0.793 | 1.852 → 0.891 | 2.43 → 1.12 |
| `counter/limit` | 0.762 → 0.793 | 4.464 → 4.013 | 5.85 → **5.06** |
| `clock/reset` | 0.441 → 0.456 | 1.493 → 0.523 | 3.38 → 1.15 |
| `clock/rate` | 0.441 → 0.456 | 4.318 → 4.041 | 9.79 → **8.86** |
| `clock/width` | 0.441 → 0.456 | 4.545 → 4.238 | 10.30 → **9.29** |
| `divider/in` | 0.774 → 0.804 | 1.860 → 0.907 | 2.40 → 1.13 |
| `divider/reset` | 0.774 → 0.804 | 1.856 → 0.911 | 2.40 → 1.13 |
| `divider/by` | 0.774 → 0.804 | 4.435 → 4.006 | 5.73 → **4.98** |
| `controlDelay/in` | 0.818 → 0.853 | 1.871 → 0.922 | 2.29 → 1.08 |
| `controlDelay/time` | 0.818 → 0.853 | 4.971 → 4.696 | 6.08 → **5.50** |
| `follower/attack` | 0.447 → 0.520 | 2.227 → 0.796 | 4.98 → **1.53** |
| `follower/release` | 0.447 → 0.520 | 3.558 → 0.824 | 7.96 → **1.58** |
| `level/time` | 1.661 → 1.682 | 3.475 → 1.862 | 2.09 → 1.11 |
| `pitch/low` | 10.548 → 10.807 | 10.260 → 10.605 | 0.97 → 0.98 |
| `pitch/high` | 10.548 → 10.807 | 11.112 → 11.468 | 1.05 → 1.06 |
| `pitch/threshold` | 10.548 → 10.807 | 11.105 → 11.432 | 1.05 → 1.06 |
| `executor: gain` | 0.790 → 0.834 | 1.518 → 1.053 | 1.92 → **1.26** |
| `executor: filter` | 1.381 → 1.443 | 5.152 → 1.586 | 3.74 → 1.10 |
| `executor: oscillator` | 1.869 → 2.013 | 2.590 → 2.684 | 1.39 → **1.33** |
| `executor: lfo` | 3.053 → 3.200 | 3.593 → 3.811 | 1.18 → 1.19 |

### The math types with no input wired

Ratio against the same type unwired with no buffer, whose pure rules compute one value and fill the block with it. HEAD is
`head.json`, after the mean of the after runs.

| Row | Constant µs HEAD → after | Modulated µs HEAD → after | Ratio HEAD → after |
|---|---|---|---|
| `add/a/unwired` | 0.052 → 0.051 | 1.377 → 0.509 | 26.35 → **10.04** |
| `add/b/unwired` | 0.052 → 0.051 | 1.384 → 0.521 | 26.50 → **10.29** |
| `multiply/a/unwired` | 0.050 → 0.052 | 1.371 → 0.520 | 27.23 → **10.07** |
| `multiply/b/unwired` | 0.050 → 0.052 | 1.377 → 0.509 | 27.34 → **9.86** |
| `invert/in/unwired` | 0.067 → 0.068 | 1.270 → 0.420 | 18.82 → **6.22** |
| `min/a/unwired` | 0.050 → 0.051 | 1.366 → 0.509 | 27.15 → **9.94** |
| `min/b/unwired` | 0.050 → 0.051 | 1.371 → 0.513 | 27.25 → **10.02** |
| `max/a/unwired` | 0.051 → 0.051 | 1.368 → 0.508 | 26.92 → **10.03** |
| `max/b/unwired` | 0.051 → 0.051 | 1.373 → 0.509 | 27.02 → **10.04** |
| `clamp/in/unwired` | 0.061 → 0.060 | 1.286 → 0.433 | 21.20 → **7.27** |
| `mapRange/in/unwired` | 0.076 → 0.076 | 1.501 → 0.657 | 19.84 → **8.60** |
| `quantize/in/unwired` | 0.064 → 0.063 | 1.324 → 0.485 | 20.75 → **7.69** |
| `smooth/in/unwired` | 0.575 → 0.572 | 1.608 → 0.766 | 2.80 → **1.34** |
| `mix/a/unwired` | 0.077 → 0.077 | 1.469 → 0.605 | 19.20 → **7.87** |
| `mix/b/unwired` | 0.077 → 0.077 | 1.478 → 0.606 | 19.32 → **7.88** |
| `mix/t/unwired` | 0.077 → 0.077 | 1.481 → 0.611 | 19.36 → **7.95** |
| `compare/a/unwired` | 0.051 → 0.050 | 1.395 → 0.525 | 27.54 → **10.41** |
| `compare/b/unwired` | 0.051 → 0.050 | 1.383 → 0.526 | 27.31 → **10.43** |
| `midiToHz/note/unwired` | 0.057 → 0.058 | 1.841 → 0.987 | 32.12 → **16.99** |
| `hzToMidi/hz/unwired` | 0.059 → 0.060 | 1.979 → 1.118 | 33.31 → **18.61** |
| `subtract/a/unwired` | 0.051 → 0.050 | 1.364 → 0.507 | 26.63 → **10.06** |
| `subtract/b/unwired` | 0.051 → 0.050 | 1.374 → 0.515 | 26.83 → **10.23** |
| `divide/a/unwired` | 0.054 → 0.053 | 1.467 → 0.598 | 27.22 → **11.20** |
| `divide/b/unwired` | 0.054 → 0.053 | 1.464 → 0.597 | 27.18 → **11.18** |
| `abs/in/unwired` | 0.047 → 0.047 | 1.269 → 0.421 | 27.08 → **8.94** |
| `semitonesToRatio/st/unwired` | 0.051 → 0.051 | 1.813 → 0.958 | 35.60 → **18.86** |
| `ratioToSemitones/ratio/unwired` | 0.050 → 0.049 | 1.877 → 1.041 | 37.90 → **21.16** |
| `dbToGain/db/unwired` | 0.050 → 0.049 | 2.190 → 1.332 | 43.66 → **26.99** |
| `gainToDb/gain/unwired` | 0.052 → 0.049 | 2.182 → 1.319 | 42.08 → **26.74** |
| `hzToMs/hz/unwired` | 0.047 → 0.047 | 1.286 → 0.435 | 27.15 → **9.21** |
| `msToHz/ms/unwired` | 0.047 → 0.047 | 1.282 → 0.436 | 27.15 → **9.21** |
| `sampleHold/in/unwired` | 0.534 → 0.528 | 1.606 → 0.744 | 3.01 → **1.41** |
| `sampleHold/trigger/unwired` | 0.534 → 0.528 | 1.639 → 0.773 | 3.07 → **1.46** |
| `schmitt/in/unwired` | 0.425 → 0.422 | 1.543 → 0.666 | 3.63 → **1.58** |
| `schmitt/high/unwired` | 0.425 → 0.422 | 1.536 → 0.671 | 3.61 → **1.59** |
| `schmitt/low/unwired` | 0.425 → 0.422 | 1.535 → 0.662 | 3.61 → **1.57** |
| `edge/in/unwired` | 0.415 → 0.411 | 1.443 → 0.591 | 3.48 → **1.44** |
| `flipFlop/trigger/unwired` | 0.708 → 0.696 | 1.830 → 0.955 | 2.59 → **1.37** |
| `flipFlop/reset/unwired` | 0.708 → 0.696 | 1.801 → 0.948 | 2.54 → **1.36** |
| `counter/trigger/unwired` | 0.696 → 0.692 | 1.811 → 0.940 | 2.60 → **1.36** |
| `counter/reset/unwired` | 0.696 → 0.692 | 1.807 → 0.941 | 2.60 → **1.36** |
| `clock/reset/unwired` | 0.408 → 0.407 | 1.474 → 0.622 | 3.62 → **1.53** |
| `divider/in/unwired` | 0.683 → 0.676 | 1.816 → 0.952 | 2.66 → **1.41** |
| `divider/reset/unwired` | 0.683 → 0.676 | 1.782 → 0.921 | 2.61 → **1.36** |
| `controlDelay/in/unwired` | 0.834 → 0.827 | 1.860 → 1.008 | 2.23 → **1.22** |

## The rows above 1.2× after the step, and why

* **The direct math settings, per frame by design.** A setting that enters a math rule's output directly or through cheap
  arithmetic is taken every frame under a buffer, `block` and the rule a frame at a time, as before (bit for bit):
  `constant/value` (68×; its no-buffer path writes one value), `clamp` min and max (13 to 14×), `mapRange`'s bounds (8 to
  9×), `quantize` step and offset (11×), `smooth/rate` (8.4×), `midiToHz/tuning` (5.3×), `edge/pulse` (9.5×), `counter`,
  `divider`, `clock` and `controlDelay`'s settings (5 to 9×). Sampling them per stretch measured −43 dBc products on a ramp
  into a VCA, so they keep the frame-at-a-time path and its cost (the reviewed ruling). Hz to MIDI's tuning is one of them:
  it divides the frequency inside the per-frame `log2`, and its `block` is one multiply by a constant (6.05×; per frame again after the after runs were taken, so this row is a later single run, see the table's note). Only Smooth's
  time (1.60), whose `block` has an `exp`, is sampled; what remains there is `block` and a run of the rule per stretch
  against one run per block.
* **A per-frame read where the node does next to nothing per frame.** Each frame under a buffer takes its value (finite,
  held inside the range). With a lane read in one loop (`HeldParams.lane`): `gain` 1.91 (0.12 µs alone; it was 7.1),
  `width` 1.72, `noise` level 1.65, `random` 2.4 to 2.6, `envelope` 2.2 (three divisions a frame on top; its constant row is
  now 0.23 µs against HEAD's 0.37, which raises the ratio while the buffered row fell from 0.77 to 0.50 µs). With
  `frame(i)`: `control` (11.3), `xyPad` (7.6 to 8.9), `selector` (18.5), `switch` (27, its own loop over five parameters with
  a `clamp` call each, unchanged), `midiCC` (8.4), the `geiger`'s rate, spread and gate (1.9 to 2.0), `oscillator` frequency
  and Pitch CV (1.25), `comb` feedback, damping and mix (1.78 to 1.80), `compressor` threshold, ratio, knee, make-up and mix
  (1.5 to 1.6), `delay` and `pingPong` feedback and mix (1.38 to 1.86), `perlin` (1.94 to 1.98: its per-frame settings in a
  pass of their own, so the noise loop stays inlined). The controls, the selector and the switch are `blockMode` nodes:
  when step 7 renders them one frame per block they take no buffer.
* **A delay time that moves** (`delay/time` 2.52, `pingPong/time` 2.02): per frame, the unsynced case written out (cheaper
  than HEAD's call: `delay/time` 2.98 to 2.68 µs, `pingPong/time` 5.15 to 4.71), but a time that keeps moving keeps the read
  heads crossfading (`DelayTap`, 20 ms fades back to back), two interpolated reads a frame instead of one. The delay's ratios
  rise from before because its constant row fell (1.36 to 1.06 µs).
* **A pitch converted per frame** (rule 7): `oscillator` detune (1.53), `comb` pitch (3.25) and frequency (2.10, the period
  per frame), `sampler` root and tune (2.21, 2.35; a division per frame on top; `sampler/start` 1.77 is its per-frame read).
  `exp2` is a degree-6 polynomial, 6.7 ns a call alone against 4.7 for `2 **`: it is there for the shared accuracy bound,
  not for speed.
* **A derive at rule 3's cadence that still costs next to a cheap node.** `eq` (2.29 to 2.54): three biquad designs per
  stretch, 24 a block, against a node of 0.48 µs. `pan` (2.46): a `cos` and a `sin` per stretch and the ramp. `follower`
  attack and release (1.53, 1.58), `geiger/decay` (1.20, at the edge).
* **The math operands, wired** (1.21 to 1.32): the fixture wires every operand's input (a constant 0.5), so the buffer is
  ignored and what remains is the varying path's bookkeeping, about 0.1 µs a block. **Unwired** (the table above), the
  operand under a curve is the signal and the rule runs over every frame where its no-buffer path computes one value: 1.2 to
  1.6× for the stateful rules, 6 to 11× for the arithmetic, 17 to 27× for the conversions with a `pow` or a `log` per frame
  (HEAD read 2.2 to 44×).
* **`send/amount`** (7.2): the node scales both channels frame by frame into its own copy and adds once per block, against
  a copy of 0.05 µs. The harness's board is a stub whose `add` does nothing, so the before figure (5.7) left out what each of
  the 128 adds cost the real board (a lookup and a loop each); in the engine the change saves.
* **The indicators** (`led`, `display`, `bar`, 1.25): at the harness floor (0.012 against 0.016 µs, the buffer swap); they
  read no parameter.
* **The executor's rows** `gain` (1.26; it was 1.92) and `oscillator` (1.33): the node's share above plus the executor's per
  curve (copying the curve into its float32 buffer, holding the last frame).

## The constant rows

Without a buffer no node changes an output bit (the equivalence suites, `npm run golden` 61 of 61 exact). Against
`head.json` (HEAD's engine, the same runner, the same window), every constant row's ratio, after over HEAD (rows within 3%
left out):

| Constant row | HEAD µs | After µs | After / HEAD |
|---|---|---|---|
| `geiger/constant` | 0.887 | 0.842 | 0.95 |
| `envelope/constant` | 0.374 | 0.227 | 0.61 |
| `comb/constant` | 1.329 | 1.053 | 0.79 |
| `random/constant` | 0.315 | 0.287 | 0.91 |
| `delay/constant` | 1.457 | 1.063 | 0.73 |
| `pan/constant` | 0.313 | 0.124 | 0.40 |
| `width/constant` | 0.377 | 0.175 | 0.46 |
| `quantize/constant` | 0.473 | 0.452 | 0.95 |
| `gainToDb/unwired` | 0.052 | 0.049 | 0.95 |
| `executor: filter/constant` | 1.387 | 1.443 | 1.04 |

The comb, the delay and pan now have a loop of their own without a buffer; the envelope and the width keep one loop, but
the `frame(i)` call left it for a lane filled before it, which made the no-buffer case faster too; the filter's rule-4
guard is written out in `process` again (its row is within 3% of HEAD's, the executor's filter row +4%). The control, the pad and the selector (+7 to 11% before the
last change, 4 ns a block) paid one store per parameter per block in `HeldParams.begin`, now one per block. A first version
of the math node with the buffered path inside `process` read +5 to +29% on the math constants (one `process` serves all
31 rules, and the new path's feedback reached the no-buffer one); the buffered path is a method of its own. A first
version of the delays with two loops in one `process` read up to 1.5 µs slower under a buffer (the read heads' code
inlined twice); the delay's buffered block is a method of its own, and the ping-pong keeps one loop.

## Allocation

`MEASURE_OUT_DIR=docs/measurements/engine-pi-i2/derives npm run measure -- tests/measure/engine-alloc.measure.test.ts`
(`cpu-alloc.json`; `068af37` with step 3's tree, load 5.28 (6.04) → 3.71 (5.38); about 4 minutes), with its new rows: every node type
again with every numeric parameter under a curve at once (`alloc/node/<type>/curve`, run after the late scenes so every
earlier row keeps its place). All 78 plain node rows and all 62 curve rows read 0 bytes a block, clean. An earlier version
read 512 bytes a block for `follower/curve` (the coefficient returned boxed from `smoothingCoefficient`, worked out per
stretch); the follower and the level meter write it out now, with the same arithmetic. The scene rows read the same on
HEAD's engine as with step 3's tree, to the byte (*no-notes* 10 704, *arrangement* 12 540, *session-audio* 4 352, *automation*
4 260, *count-in* 32, *Drop* 1 990, *steal* 143, *arp* 205): not I1's figures (0, 95, 32, 36, 0, 1 161, 79, 141), a change that
came with step 2 (`f75fbd2`), outside this step.
