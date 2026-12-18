
## nodes

* 1-A: load 4.9/4.8/4.7 → 4.8/4.8/4.7
* 2-B: load 5.2/4.7/4.6 → 5.2/4.7/4.6
* 3-B: load 3.1/3.7/4.2 → 2.9/3.7/4.2
* 4-A: load 5.0/4.6/4.5 → 5.0/4.6/4.5

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| node/note | 0.249 | 0.250 | 0.274 | 0.260 | 1.030 |  |
| node/midiCC | 0.026 | 0.027 | 0.028 | 0.027 | 1.018 |  |
| node/oscillator | 1.16 | 0.292 | 0.294 | 1.20 | 0.248 | <10% |
| node/noise | 0.282 | 0.292 | 0.291 | 0.289 | 1.022 |  |
| node/geiger | 0.612 | 0.616 | 0.622 | 0.628 | 0.998 |  |
| node/sampler | 1.60 | 1.61 | 1.60 | 1.64 | 0.993 |  |
| node/sampler/stereo | 1.47 | 1.50 | 1.49 | 1.50 | 1.006 |  |
| node/tuning | 0.590 | 0.642 | 0.598 | 0.604 | 1.039 |  |
| node/envelope | 0.216 | 0.344 | 0.354 | 0.222 | 1.593 | >10% |
| node/gain | 0.119 | 0.124 | 0.120 | 0.123 | 1.005 |  |
| node/gain/stereo | 0.243 | 0.244 | 0.250 | 0.250 | 0.999 |  |
| node/filter | 0.479 | 0.634 | 0.628 | 0.503 | 1.285 | >10% |
| node/filter/stereo | 0.958 | 1.25 | 1.27 | 1.01 | 1.280 | >10% |
| node/comb | 1.07 | 1.14 | 1.18 | 1.08 | 1.083 |  |
| node/comb/stereo | 2.14 | 2.70 | 2.62 | 2.22 | 1.221 | >10% |
| node/lfo | 2.55 | 1.56 | 1.58 | 2.56 | 0.615 | <10% |
| node/perlin | 2.24 | 2.22 | 2.23 | 2.28 | 0.982 |  |
| node/random | 0.329 | 0.337 | 0.330 | 0.330 | 1.011 |  |
| node/delay | 1.33 | 1.33 | 1.34 | 1.33 | 1.007 |  |
| node/delay/stereo | 2.67 | 2.71 | 2.70 | 2.75 | 0.999 |  |
| node/reverb | 4.02 | 4.12 | 4.03 | 4.10 | 1.003 |  |
| node/reverb/stereo | 8.06 | 8.19 | 8.06 | 8.28 | 0.995 |  |
| node/compressor | 3.63 | 3.63 | 3.63 | 3.74 | 0.984 |  |
| node/compressor/stereo | 4.10 | 4.25 | 4.17 | 4.31 | 1.002 |  |
| node/eq | 0.518 | 0.526 | 0.541 | 0.532 | 1.017 |  |
| node/eq/stereo | 1.04 | 1.05 | 1.06 | 1.09 | 0.990 |  |
| node/output | 0.011 | 0.012 | 0.011 | 0.011 | 1.025 |  |
| node/trackIn | 0.111 | 0.112 | 0.111 | 0.113 | 0.998 |  |
| node/trackIn/stereo | 0.126 | 0.127 | 0.126 | 0.130 | 0.989 |  |
| node/trackOut | 0.011 | 0.011 | 0.011 | 0.011 | 1.012 |  |
| node/pan | 0.130 | 0.134 | 0.136 | 0.131 | 1.032 |  |
| node/width | 0.159 | 0.160 | 0.159 | 0.162 | 0.992 |  |
| node/pingPong | 2.21 | 2.26 | 2.24 | 2.27 | 1.004 |  |
| node/downmix | 0.098 | 0.098 | 0.097 | 0.099 | 0.992 |  |
| node/returnIn | 0.041 | 0.040 | 0.042 | 0.042 | 0.985 |  |
| node/masterIn | 0.040 | 0.040 | 0.042 | 0.042 | 0.994 |  |
| node/groupIn | 0.041 | 0.040 | 0.042 | 0.042 | 0.978 |  |
| node/send | 0.047 | 0.047 | 0.048 | 0.046 | 1.023 |  |
| node/trackAudio | 0.042 | 0.042 | 0.041 | 0.042 | 0.996 |  |
| node/control | 0.073 | 0.073 | 0.073 | 0.075 | 0.988 |  |
| node/xyPad | 0.136 | 0.136 | 0.137 | 0.140 | 0.987 |  |
| node/switch | 0.049 | 0.050 | 0.049 | 0.052 | 0.984 |  |
| node/selector | 0.041 | 0.048 | 0.042 | 0.043 | 1.073 |  |
| node/led | 0.012 | 0.012 | 0.012 | 0.012 | 0.978 |  |
| node/display | 0.012 | 0.012 | 0.012 | 0.012 | 0.975 |  |
| node/bar | 0.012 | 0.012 | 0.012 | 0.013 | 0.970 |  |
| node/add | 0.340 | 0.337 | 0.338 | 0.350 | 0.978 |  |
| node/multiply | 0.338 | 0.345 | 0.337 | 0.343 | 1.002 |  |
| node/invert | 0.275 | 0.275 | 0.272 | 0.279 | 0.987 |  |
| node/min | 0.336 | 0.338 | 0.336 | 0.341 | 0.997 |  |
| node/max | 0.338 | 0.340 | 0.336 | 0.345 | 0.990 |  |
| node/clamp | 0.283 | 0.288 | 0.283 | 0.297 | 0.986 |  |
| node/mapRange | 0.397 | 0.402 | 0.399 | 0.407 | 0.996 |  |
| node/quantize | 0.654 | 0.653 | 0.666 | 0.766 | 0.929 |  |
| node/smooth | 0.552 | 0.519 | 0.565 | 0.518 | 1.013 |  |
| node/mix | 0.400 | 0.405 | 0.400 | 0.417 | 0.984 |  |
| node/compare | 0.587 | 0.594 | 0.603 | 0.677 | 0.947 |  |
| node/midiToHz | 0.905 | 0.913 | 0.907 | 0.938 | 0.988 |  |
| node/hzToMidi | 0.978 | 0.989 | 0.979 | 1.02 | 0.985 |  |
| node/subtract | 0.336 | 0.340 | 0.336 | 0.351 | 0.984 |  |
| node/divide | 0.369 | 0.377 | 0.370 | 0.386 | 0.989 |  |
| node/abs | 0.272 | 0.275 | 0.272 | 0.281 | 0.990 |  |
| node/constant | 0.046 | 0.046 | 0.047 | 0.046 | 0.999 |  |
| node/semitonesToRatio | 1.41 | 1.42 | 1.43 | 1.45 | 0.995 |  |
| node/ratioToSemitones | 0.925 | 0.937 | 0.938 | 0.944 | 1.003 |  |
| node/dbToGain | 1.69 | 1.72 | 1.70 | 1.75 | 0.995 |  |
| node/gainToDb | 1.50 | 1.52 | 1.51 | 1.53 | 1.001 |  |
| node/hzToMs | 0.589 | 0.598 | 0.601 | 0.593 | 1.014 |  |
| node/msToHz | 0.621 | 0.614 | 0.606 | 0.620 | 0.983 |  |
| node/sampleHold | 0.487 | 0.493 | 0.487 | 0.500 | 0.993 |  |
| node/schmitt | 1.08 | 0.929 | 0.933 | 0.972 | 0.908 |  |
| node/edge | 0.434 | 0.442 | 0.442 | 0.437 | 1.016 |  |
| node/flipFlop | 0.567 | 0.571 | 0.588 | 0.573 | 1.017 |  |
| node/counter | 0.612 | 0.613 | 0.636 | 0.621 | 1.013 |  |
| node/clock | 0.404 | 0.409 | 0.412 | 0.407 | 1.011 |  |
| node/divider | 0.558 | 0.564 | 0.575 | 0.563 | 1.016 |  |
| node/controlDelay | 0.610 | 0.610 | 0.606 | 0.611 | 0.995 |  |
| node/follower | 0.547 | 0.536 | 0.541 | 0.534 | 0.996 |  |
| node/level | 1.56 | 1.60 | 1.59 | 1.59 | 1.012 |  |
| node/pitch | 11.00 | 11.16 | 11.06 | 11.20 | 1.001 |  |
| node/audioSelector | 0.106 | 0.112 | 0.107 | 0.109 | 1.017 |  |
| node/audioSelector/stereo | 0.219 | 0.222 | 0.218 | 0.218 | 1.007 |  |
| node/audioRouter | 0.097 | 0.099 | 0.098 | 0.099 | 1.006 |  |
| node/audioRouter/stereo | 0.200 | 0.202 | 0.199 | 0.198 | 1.007 |  |
| node/crossfader | 0.127 | 0.130 | 0.127 | 0.130 | 0.999 |  |
| node/crossfader/stereo | 0.257 | 0.257 | 0.258 | 0.262 | 0.994 |  |
| node/audioSwitch | 0.096 | 0.098 | 0.096 | 0.097 | 1.005 |  |
| node/audioSwitch/stereo | 0.197 | 0.196 | 0.196 | 0.200 | 0.987 |  |
| node/oscillator/fm | 1.22 | 0.950 | 0.933 | 1.25 | 0.763 | <10% |
| node/note/reads-pitch-gate-velocity | 0.068 | 0.071 | 0.073 | 0.070 | 1.033 |  |

Only in B (16):

| row | 2-B | 3-B |
|---|---:|---:|
| node/oscillator/pm | 1.10 | 1.08 |
| node/oscillator/sync | 1.01 | 1.02 |
| node/oscillator/high | 2.15 | 2.08 |
| node/filter/drive | 4.91 | 4.82 |
| node/filter/res | 2.47 | 2.44 |
| node/filter/high | 2.95 | 2.90 |
| node/envelope/curves=1 | 0.351 | 0.347 |
| node/envelope/curves=-1 | 0.333 | 0.331 |
| node/envelope/velocity-ramp | 0.917 | 0.905 |
| node/envelope/velocity-ramp/block | 0.276 | 0.277 |
| node/lfo/smooth | 0.786 | 0.785 |
| node/lfo/one-shot | 1.62 | 1.60 |
| node/lfo/fade | 1.60 | 1.56 |
| node/lfo/block | 0.160 | 0.157 |
| node/comb/position | 1.31 | 1.31 |
| node/comb/glide | 4.13 | 4.09 |

## presets

* 1-A: load 5.5/4.9/4.7 → 5.3/4.9/4.7
* 2-B: load 4.9/4.6/4.6 → 5.6/4.8/4.7
* 3-B: load 3.5/3.9/4.3 → 2.9/3.7/4.2
* 4-A: load 4.9/4.5/4.4 → 5.4/4.6/4.5

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| preset/factory/drums/kick/held | 13.71 | 13.93 | 13.82 | 13.52 | 1.020 |  |
| preset/factory/drums/kick/chord | 22.96 | 23.52 | 22.93 | 23.00 | 1.011 |  |
| preset/factory/drums/kick/pattern | 25.97 | 27.54 | 25.18 | 25.57 | 1.023 |  |
| preset/factory/drums/kick/idle | 4.49 | 4.54 | 4.53 | 4.48 | 1.012 |  |
| preset/factory/drums/kick/per-voice | 9.24 | 9.49 | 9.20 | 9.26 | 1.010 |  |
| preset/factory/drums/clap/held | 10.95 | 12.93 | 12.91 | 10.98 | 1.178 | >10% |
| preset/factory/drums/clap/chord | 31.79 | 38.61 | 38.12 | 31.05 | 1.221 | >10% |
| preset/factory/drums/clap/pattern | 17.12 | 19.92 | 19.69 | 17.32 | 1.150 | >10% |
| preset/factory/drums/clap/idle | 4.34 | 4.59 | 4.37 | 4.32 | 1.035 |  |
| preset/factory/drums/clap/per-voice | 6.86 | 8.50 | 8.44 | 6.68 | 1.251 | >10% |
| preset/factory/drums/hat/held | 10.88 | 12.85 | 13.05 | 10.86 | 1.191 | >10% |
| preset/factory/drums/hat/chord | 25.48 | 30.28 | 29.86 | 24.43 | 1.205 | >10% |
| preset/factory/drums/hat/pattern | 13.20 | 15.41 | 15.49 | 13.34 | 1.164 | >10% |
| preset/factory/drums/hat/idle | 4.37 | 4.54 | 4.36 | 4.30 | 1.026 |  |
| preset/factory/drums/hat/per-voice | 7.03 | 8.58 | 8.50 | 6.71 | 1.243 | >10% |
| preset/factory/drums/open-hat/held | 11.02 | 12.88 | 13.32 | 10.96 | 1.192 | >10% |
| preset/factory/drums/open-hat/chord | 25.10 | 30.26 | 30.02 | 24.62 | 1.212 | >10% |
| preset/factory/drums/open-hat/pattern | 18.96 | 22.96 | 22.99 | 20.00 | 1.179 | >10% |
| preset/factory/drums/open-hat/idle | 4.36 | 4.44 | 4.33 | 4.29 | 1.013 |  |
| preset/factory/drums/open-hat/per-voice | 6.91 | 8.61 | 8.56 | 6.78 | 1.254 | >10% |
| preset/factory/drums/shaker/held | 10.96 | 12.92 | 12.99 | 10.84 | 1.189 | >10% |
| preset/factory/drums/shaker/chord | 25.12 | 30.33 | 29.88 | 24.29 | 1.219 | >10% |
| preset/factory/drums/shaker/pattern | 13.55 | 15.56 | 15.65 | 13.82 | 1.140 | >10% |
| preset/factory/drums/shaker/idle | 4.32 | 4.35 | 4.31 | 4.29 | 1.005 |  |
| preset/factory/drums/shaker/per-voice | 6.93 | 8.66 | 8.52 | 6.67 | 1.264 | >10% |
| preset/factory/drums/knocks/held | 11.16 | 9.48 | 9.48 | 10.90 | 0.859 | <10% |
| preset/factory/drums/knocks/chord | 32.83 | 25.86 | 25.04 | 31.95 | 0.786 | <10% |
| preset/factory/drums/knocks/pattern | 17.43 | 14.58 | 14.62 | 18.50 | 0.813 | <10% |
| preset/factory/drums/knocks/idle | 4.24 | 4.30 | 4.22 | 4.20 | 1.009 |  |
| preset/factory/drums/knocks/per-voice | 7.15 | 5.39 | 5.21 | 6.94 | 0.752 | <10% |
| preset/factory/drums/crash/held | 10.96 | 12.85 | 13.18 | 10.83 | 1.194 | >10% |
| preset/factory/drums/crash/chord | 18.49 | 22.29 | 21.48 | 17.57 | 1.214 | >10% |
| preset/factory/drums/crash/pattern | 20.98 | 24.59 | 24.48 | 21.42 | 1.157 | >10% |
| preset/factory/drums/crash/idle | 4.34 | 4.41 | 4.31 | 4.29 | 1.011 |  |
| preset/factory/drums/crash/per-voice | 7.08 | 8.94 | 8.59 | 6.64 | 1.278 | >10% |
| preset/factory/drums/heart/held | 9.09 | 9.07 | 9.20 | 8.86 | 1.018 |  |
| preset/factory/drums/heart/chord | 14.40 | 14.42 | 13.94 | 14.32 | 0.987 |  |
| preset/factory/drums/heart/pattern | 16.40 | 16.72 | 16.53 | 16.49 | 1.011 |  |
| preset/factory/drums/heart/idle | 4.24 | 4.45 | 4.19 | 4.21 | 1.023 |  |
| preset/factory/drums/heart/per-voice | 5.08 | 4.98 | 4.87 | 5.05 | 0.973 |  |
| preset/factory/bass/bass/held | 14.16 | 13.49 | 13.56 | 13.87 | 0.965 |  |
| preset/factory/bass/bass/chord | 23.12 | 21.80 | 21.40 | 22.61 | 0.945 |  |
| preset/factory/bass/bass/pattern | 20.95 | 20.41 | 20.12 | 22.18 | 0.940 |  |
| preset/factory/bass/bass/idle | 4.62 | 4.93 | 4.60 | 4.56 | 1.038 |  |
| preset/factory/bass/bass/per-voice | 9.25 | 8.44 | 8.40 | 9.03 | 0.921 |  |
| preset/factory/bass/sub/held | 8.33 | 8.02 | 7.98 | 8.26 | 0.965 |  |
| preset/factory/bass/sub/chord | 8.46 | 8.03 | 7.85 | 8.32 | 0.946 |  |
| preset/factory/bass/sub/pattern | 8.70 | 8.42 | 8.29 | 8.72 | 0.959 |  |
| preset/factory/bass/sub/idle | 4.11 | 4.16 | 4.06 | 4.06 | 1.006 |  |
| preset/factory/bass/sub/per-voice | 4.35 | 3.87 | 3.79 | 4.26 | 0.889 | <10% |
| preset/factory/keys-and-synths/organ-stab/held | 105.7 | 88.45 | 88.38 | 104.5 | 0.841 | <10% |
| preset/factory/keys-and-synths/organ-stab/chord | 410.5 | 337.0 | 330.1 | 421.6 | 0.802 | <10% |
| preset/factory/keys-and-synths/organ-stab/pattern | 189.8 | 154.0 | 152.0 | 186.2 | 0.814 | <10% |
| preset/factory/keys-and-synths/organ-stab/idle | 5.05 | 5.19 | 5.04 | 5.09 | 1.010 |  |
| preset/factory/keys-and-synths/organ-stab/per-voice | 25.34 | 20.74 | 20.31 | 26.03 | 0.799 | <10% |
| preset/factory/keys-and-synths/pluck/held | 13.66 | 14.26 | 14.28 | 13.48 | 1.052 |  |
| preset/factory/keys-and-synths/pluck/chord | 39.64 | 42.68 | 42.25 | 40.50 | 1.060 |  |
| preset/factory/keys-and-synths/pluck/pattern | 27.30 | 28.50 | 28.20 | 27.12 | 1.042 |  |
| preset/factory/keys-and-synths/pluck/idle | 4.83 | 4.84 | 4.83 | 4.76 | 1.008 |  |
| preset/factory/keys-and-synths/pluck/per-voice | 8.70 | 9.46 | 9.35 | 8.93 | 1.067 |  |
| preset/factory/keys-and-synths/pad/held | 12.78 | 13.77 | 13.79 | 12.63 | 1.084 |  |
| preset/factory/keys-and-synths/pad/chord | 34.95 | 39.38 | 39.32 | 36.29 | 1.105 |  |
| preset/factory/keys-and-synths/pad/pattern | 27.68 | 30.44 | 30.31 | 28.11 | 1.089 |  |
| preset/factory/keys-and-synths/pad/idle | 4.61 | 4.80 | 4.71 | 4.62 | 1.030 |  |
| preset/factory/keys-and-synths/pad/per-voice | 7.58 | 8.64 | 8.65 | 7.92 | 1.116 |  |
| preset/factory/generative/bells/held | 26.89 | 24.43 | 24.57 | 26.63 | 0.916 |  |
| preset/factory/generative/bells/chord | 66.19 | 58.59 | 59.59 | 66.65 | 0.890 | <10% |
| preset/factory/generative/bells/pattern | 56.22 | 49.71 | 47.98 | 54.42 | 0.883 |  |
| preset/factory/generative/bells/idle | 6.11 | 6.06 | 6.15 | 6.03 | 1.006 |  |
| preset/factory/generative/bells/per-voice | 20.03 | 17.51 | 17.81 | 20.21 | 0.878 | <10% |
| preset/factory/generative/drops/held | 21.36 | 19.06 | 19.88 | 21.71 | 0.904 |  |
| preset/factory/generative/drops/chord | 55.66 | 46.53 | 46.75 | 54.23 | 0.849 | <10% |
| preset/factory/generative/drops/pattern | 32.46 | 27.93 | 27.80 | 33.38 | 0.846 | <10% |
| preset/factory/generative/drops/idle | 5.87 | 5.93 | 5.86 | 5.90 | 1.001 |  |
| preset/factory/generative/drops/per-voice | 16.60 | 13.53 | 13.63 | 16.11 | 0.831 | <10% |
| preset/factory/generative/ticks/held | 11.51 | 11.79 | 11.80 | 11.35 | 1.032 |  |
| preset/factory/generative/ticks/chord | 26.95 | 27.22 | 26.56 | 26.49 | 1.006 |  |
| preset/factory/generative/ticks/pattern | 15.21 | 14.96 | 14.29 | 14.35 | 0.989 |  |
| preset/factory/generative/ticks/idle | 4.19 | 4.41 | 4.23 | 4.22 | 1.027 |  |
| preset/factory/generative/ticks/per-voice | 7.59 | 7.60 | 7.44 | 7.43 | 1.002 |  |
| preset/factory/textures/drone/held | 13.13 | 13.19 | 13.24 | 13.00 | 1.011 |  |
| preset/factory/textures/drone/chord | 39.16 | 38.04 | 37.60 | 39.37 | 0.963 |  |
| preset/factory/textures/drone/pattern | 25.54 | 24.87 | 24.49 | 24.85 | 0.980 |  |
| preset/factory/textures/drone/idle | 4.21 | 4.26 | 4.21 | 4.16 | 1.012 |  |
| preset/factory/textures/drone/per-voice | 8.74 | 8.45 | 8.35 | 8.80 | 0.957 |  |
| preset/factory/textures/riser/held | 12.62 | 12.13 | 11.95 | 12.56 | 0.956 |  |
| preset/factory/textures/riser/chord | 12.81 | 12.01 | 11.95 | 12.69 | 0.940 |  |
| preset/factory/textures/riser/pattern | 13.23 | 11.72 | 11.55 | 12.39 | 0.908 |  |
| preset/factory/textures/riser/idle | 4.19 | 4.28 | 4.16 | 4.15 | 1.013 |  |
| preset/factory/textures/riser/per-voice | 8.62 | 7.73 | 7.79 | 8.54 | 0.904 |  |
| preset/factory/textures/dust/held | 7.14 | 7.14 | 7.11 | 6.88 | 1.016 |  |
| preset/factory/textures/dust/chord | 10.07 | 10.40 | 10.23 | 9.99 | 1.028 |  |
| preset/factory/textures/dust/pattern | 9.26 | 9.21 | 9.05 | 8.82 | 1.010 |  |
| preset/factory/textures/dust/idle | 4.15 | 4.16 | 4.10 | 4.12 | 0.999 |  |
| preset/factory/textures/dust/per-voice | 2.96 | 3.12 | 3.07 | 2.93 | 1.049 |  |
| preset/factory/textures/rain/held | 10.18 | 10.40 | 10.47 | 9.88 | 1.040 |  |
| preset/factory/textures/rain/chord | 10.35 | 10.49 | 10.44 | 10.19 | 1.019 |  |
| preset/factory/textures/rain/pattern | 11.04 | 10.96 | 10.66 | 10.71 | 0.994 |  |
| preset/factory/textures/rain/idle | 4.18 | 4.24 | 4.19 | 4.17 | 1.009 |  |
| preset/factory/textures/rain/per-voice | 6.17 | 6.24 | 6.25 | 6.02 | 1.025 |  |
| preset/factory/textures/wind/held | 11.84 | 11.90 | 12.03 | 11.57 | 1.023 |  |
| preset/factory/textures/wind/chord | 12.29 | 11.98 | 12.06 | 11.92 | 0.993 |  |
| preset/factory/textures/wind/pattern | 12.63 | 12.43 | 12.24 | 12.32 | 0.989 |  |
| preset/factory/textures/wind/idle | 4.27 | 4.52 | 4.21 | 4.19 | 1.032 |  |
| preset/factory/textures/wind/per-voice | 8.02 | 7.46 | 7.86 | 7.72 | 0.973 |  |
| preset/factory/effects/tracks/wander/held | 10.77 | 9.07 | 9.26 | 10.37 | 0.867 | <10% |
| preset/factory/effects/tracks/wander/chord | 25.90 | 19.49 | 18.97 | 25.99 | 0.741 | <10% |
| preset/factory/effects/tracks/wander/pattern | 17.04 | 13.37 | 13.12 | 16.58 | 0.788 | <10% |
| preset/factory/effects/tracks/low-cut/held | 11.13 | 9.95 | 9.99 | 10.97 | 0.903 |  |
| preset/factory/effects/tracks/low-cut/chord | 27.27 | 20.45 | 20.17 | 26.63 | 0.754 | <10% |
| preset/factory/effects/tracks/low-cut/pattern | 17.80 | 14.21 | 13.94 | 17.36 | 0.801 | <10% |
| preset/factory/effects/tracks/widener/held | 10.65 | 8.88 | 9.07 | 10.23 | 0.860 | <10% |
| preset/factory/effects/tracks/widener/chord | 25.87 | 18.85 | 19.01 | 25.69 | 0.734 | <10% |
| preset/factory/effects/tracks/widener/pattern | 17.02 | 13.20 | 12.89 | 16.89 | 0.770 | <10% |
| preset/factory/effects/returns/room/held | 22.57 | 20.90 | 21.31 | 22.06 | 0.946 |  |
| preset/factory/effects/returns/room/chord | 37.48 | 30.84 | 31.01 | 37.52 | 0.825 | <10% |
| preset/factory/effects/returns/room/pattern | 29.37 | 25.25 | 25.02 | 28.16 | 0.874 | <10% |
| preset/factory/effects/returns/hall-low-light/held | 22.40 | 21.11 | 21.54 | 22.04 | 0.960 |  |
| preset/factory/effects/returns/hall-low-light/chord | 37.54 | 30.87 | 31.18 | 37.51 | 0.827 | <10% |
| preset/factory/effects/returns/hall-low-light/pattern | 29.45 | 25.78 | 25.24 | 29.02 | 0.873 | <10% |
| preset/factory/effects/returns/hall-glass-rain/held | 23.31 | 22.43 | 22.45 | 23.15 | 0.966 |  |
| preset/factory/effects/returns/hall-glass-rain/chord | 38.72 | 32.16 | 32.27 | 39.05 | 0.828 | <10% |
| preset/factory/effects/returns/hall-glass-rain/pattern | 30.82 | 26.93 | 26.75 | 29.93 | 0.884 | <10% |
| preset/factory/effects/returns/echo/held | 16.71 | 16.04 | 16.03 | 16.76 | 0.958 |  |
| preset/factory/effects/returns/echo/chord | 32.09 | 26.10 | 26.15 | 33.03 | 0.802 | <10% |
| preset/factory/effects/returns/echo/pattern | 24.15 | 20.32 | 20.05 | 23.36 | 0.850 | <10% |
| preset/factory/effects/master/dj-filter/held | 19.71 | 18.80 | 18.57 | 19.50 | 0.953 |  |
| preset/factory/effects/master/dj-filter/chord | 34.74 | 28.47 | 28.71 | 34.47 | 0.826 | <10% |
| preset/factory/effects/master/dj-filter/pattern | 26.79 | 22.91 | 22.50 | 25.98 | 0.861 | <10% |
| preset/factory/effects/master/haze-and-hush/held | 15.44 | 13.87 | 13.71 | 14.87 | 0.910 |  |
| preset/factory/effects/master/haze-and-hush/chord | 30.12 | 23.48 | 23.74 | 30.48 | 0.779 | <10% |
| preset/factory/effects/master/haze-and-hush/pattern | 21.47 | 18.36 | 17.62 | 21.26 | 0.842 | <10% |
| preset/factory/starters/basic-synth/held | 8.38 | 8.73 | 8.74 | 8.23 | 1.052 |  |
| preset/factory/starters/basic-synth/chord | 18.77 | 19.83 | 20.17 | 18.54 | 1.072 |  |
| preset/factory/starters/basic-synth/pattern | 19.92 | 21.06 | 20.36 | 19.40 | 1.053 |  |
| preset/factory/starters/basic-synth/idle | 4.26 | 4.46 | 4.24 | 4.24 | 1.024 |  |
| preset/factory/starters/basic-synth/per-voice | 3.63 | 3.84 | 3.98 | 3.58 | 1.087 |  |
| preset/factory/starters/fm-bell/held | 10.90 | 9.08 | 9.13 | 10.66 | 0.844 | <10% |
| preset/factory/starters/fm-bell/chord | 29.39 | 22.15 | 22.64 | 29.25 | 0.764 | <10% |
| preset/factory/starters/fm-bell/pattern | 56.51 | 42.62 | 41.89 | 55.46 | 0.755 | <10% |
| preset/factory/starters/fm-bell/idle | 4.59 | 4.73 | 4.55 | 4.55 | 1.015 |  |
| preset/factory/starters/fm-bell/per-voice | 6.20 | 4.35 | 4.52 | 6.17 | 0.717 | <10% |
| preset/factory/starters/noise-sweep/held | 7.99 | 8.15 | 8.16 | 8.12 | 1.012 |  |
| preset/factory/starters/noise-sweep/chord | 17.98 | 18.15 | 18.38 | 18.18 | 1.010 |  |
| preset/factory/starters/noise-sweep/pattern | 15.82 | 15.67 | 15.54 | 15.28 | 1.004 |  |
| preset/factory/starters/noise-sweep/idle | 4.21 | 4.21 | 4.17 | 4.18 | 0.999 |  |
| preset/factory/starters/noise-sweep/per-voice | 3.44 | 3.49 | 3.55 | 3.50 | 1.014 |  |
| preset/factory/starters/sine-sub/held | 9.71 | 8.21 | 8.23 | 9.72 | 0.846 | <10% |
| preset/factory/starters/sine-sub/chord | 24.70 | 18.20 | 18.25 | 25.00 | 0.733 | <10% |
| preset/factory/starters/sine-sub/pattern | 16.40 | 12.43 | 12.29 | 15.84 | 0.767 | <10% |
| preset/factory/starters/sine-sub/idle | 4.08 | 4.16 | 4.04 | 4.04 | 1.009 |  |
| preset/factory/starters/sine-sub/per-voice | 5.15 | 3.51 | 3.55 | 5.24 | 0.680 | <10% |
| preset/factory/starters/expressive-lead/held | 16.66 | 17.66 | 16.96 | 16.78 | 1.035 |  |
| preset/factory/starters/expressive-lead/chord | 44.34 | 46.39 | 47.23 | 44.62 | 1.052 |  |
| preset/factory/starters/expressive-lead/pattern | 48.84 | 50.10 | 49.48 | 47.49 | 1.034 |  |
| preset/factory/starters/expressive-lead/idle | 6.16 | 6.35 | 6.00 | 5.91 | 1.023 |  |
| preset/factory/starters/expressive-lead/per-voice | 9.55 | 10.01 | 10.31 | 9.68 | 1.057 |  |
| preset/factory/starters/synced-delay/held | 14.08 | 12.98 | 12.99 | 14.40 | 0.912 |  |
| preset/factory/starters/synced-delay/chord | 29.12 | 22.78 | 23.03 | 29.81 | 0.777 | <10% |
| preset/factory/starters/synced-delay/pattern | 20.69 | 17.20 | 17.03 | 20.22 | 0.836 | <10% |
| preset/low-light/kick/held | 13.69 | 14.26 | 13.88 | 13.64 | 1.030 |  |
| preset/low-light/kick/chord | 22.90 | 22.69 | 23.49 | 22.54 | 1.016 |  |
| preset/low-light/kick/pattern | 26.15 | 25.62 | 25.40 | 25.38 | 0.990 |  |
| preset/low-light/kick/idle | 4.50 | 4.52 | 4.48 | 4.45 | 1.006 |  |
| preset/low-light/kick/per-voice | 9.20 | 9.09 | 9.50 | 9.05 | 1.019 |  |
| preset/low-light/clap/held | 10.96 | 13.10 | 13.02 | 10.93 | 1.193 | >10% |
| preset/low-light/clap/chord | 31.13 | 38.78 | 38.37 | 31.09 | 1.240 | >10% |
| preset/low-light/clap/pattern | 17.55 | 20.11 | 20.19 | 17.33 | 1.155 | >10% |
| preset/low-light/clap/idle | 4.37 | 4.46 | 4.43 | 4.29 | 1.026 |  |
| preset/low-light/clap/per-voice | 6.69 | 8.58 | 8.49 | 6.70 | 1.274 | >10% |
| preset/low-light/hat/held | 10.96 | 13.02 | 12.96 | 10.89 | 1.189 | >10% |
| preset/low-light/hat/chord | 24.59 | 30.03 | 29.99 | 24.74 | 1.217 | >10% |
| preset/low-light/hat/pattern | 14.06 | 15.65 | 15.56 | 13.55 | 1.130 | >10% |
| preset/low-light/hat/idle | 4.32 | 4.36 | 4.30 | 4.31 | 1.003 |  |
| preset/low-light/hat/per-voice | 6.75 | 8.56 | 8.56 | 6.81 | 1.262 | >10% |
| preset/low-light/open/held | 10.94 | 12.95 | 12.92 | 11.03 | 1.178 | >10% |
| preset/low-light/open/chord | 25.18 | 29.92 | 30.03 | 24.14 | 1.216 | >10% |
| preset/low-light/open/pattern | 19.79 | 23.13 | 22.99 | 19.38 | 1.177 | >10% |
| preset/low-light/open/idle | 4.32 | 4.37 | 4.28 | 4.27 | 1.006 |  |
| preset/low-light/open/per-voice | 6.95 | 8.52 | 8.59 | 6.62 | 1.260 | >10% |
| preset/low-light/shaker/held | 11.09 | 12.99 | 12.94 | 11.18 | 1.164 | >10% |
| preset/low-light/shaker/chord | 24.73 | 29.83 | 29.96 | 24.33 | 1.219 | >10% |
| preset/low-light/shaker/pattern | 13.85 | 15.65 | 15.47 | 13.58 | 1.135 | >10% |
| preset/low-light/shaker/idle | 4.33 | 4.36 | 4.29 | 4.28 | 1.005 |  |
| preset/low-light/shaker/per-voice | 6.80 | 8.49 | 8.56 | 6.68 | 1.264 | >10% |
| preset/low-light/tok/held | 11.15 | 9.57 | 9.49 | 11.39 | 0.845 | <10% |
| preset/low-light/tok/chord | 32.59 | 25.44 | 25.33 | 31.90 | 0.787 | <10% |
| preset/low-light/tok/pattern | 17.62 | 14.44 | 14.20 | 17.17 | 0.823 | <10% |
| preset/low-light/tok/idle | 4.26 | 4.27 | 4.23 | 4.23 | 1.001 |  |
| preset/low-light/tok/per-voice | 7.08 | 5.29 | 5.28 | 6.92 | 0.755 | <10% |
| preset/low-light/bass/held | 16.36 | 16.26 | 16.26 | 17.20 | 0.969 |  |
| preset/low-light/bass/chord | 25.00 | 24.40 | 23.93 | 24.92 | 0.968 |  |
| preset/low-light/bass/pattern | 24.30 | 22.63 | 22.42 | 23.66 | 0.939 |  |
| preset/low-light/bass/idle | 6.61 | 6.78 | 6.68 | 6.59 | 1.020 |  |
| preset/low-light/bass/per-voice | 9.19 | 8.81 | 8.62 | 9.17 | 0.950 |  |
| preset/low-light/stab/held | 110.3 | 94.07 | 90.29 | 111.0 | 0.833 | <10% |
| preset/low-light/stab/chord | 422.5 | 337.3 | 332.3 | 418.9 | 0.796 | <10% |
| preset/low-light/stab/pattern | 190.6 | 152.8 | 152.0 | 188.1 | 0.805 | <10% |
| preset/low-light/stab/idle | 7.43 | 7.67 | 7.57 | 7.36 | 1.030 |  |
| preset/low-light/stab/per-voice | 25.94 | 20.60 | 20.30 | 25.72 | 0.792 | <10% |
| preset/low-light/arp/held | 30.35 | 31.85 | 31.49 | 30.37 | 1.043 |  |
| preset/low-light/arp/chord | 30.09 | 32.04 | 32.10 | 30.50 | 1.059 |  |
| preset/low-light/arp/pattern | 26.86 | 26.39 | 26.27 | 26.71 | 0.983 |  |
| preset/low-light/arp/idle | 7.34 | 7.33 | 7.47 | 7.25 | 1.013 |  |
| preset/low-light/arp/per-voice | 11.37 | 12.36 | 12.32 | 11.62 | 1.073 |  |
| preset/low-light/drone/held | 16.29 | 16.30 | 16.26 | 16.37 | 0.997 |  |
| preset/low-light/drone/chord | 40.50 | 40.18 | 40.13 | 41.35 | 0.981 |  |
| preset/low-light/drone/pattern | 28.40 | 27.92 | 27.95 | 28.76 | 0.977 |  |
| preset/low-light/drone/idle | 7.40 | 7.46 | 7.56 | 7.40 | 1.015 |  |
| preset/low-light/drone/per-voice | 8.27 | 8.18 | 8.14 | 8.49 | 0.974 |  |
| preset/low-light/riser/held | 12.51 | 11.90 | 11.76 | 12.64 | 0.941 |  |
| preset/low-light/riser/chord | 12.57 | 11.80 | 11.86 | 12.54 | 0.942 |  |
| preset/low-light/riser/pattern | 12.48 | 11.72 | 11.54 | 12.62 | 0.927 |  |
| preset/low-light/riser/idle | 4.17 | 4.25 | 4.23 | 4.14 | 1.019 |  |
| preset/low-light/riser/per-voice | 8.40 | 7.56 | 7.63 | 8.40 | 0.904 | <10% |
| preset/low-light/crash/held | 11.02 | 13.06 | 12.91 | 11.11 | 1.174 | >10% |
| preset/low-light/crash/chord | 17.99 | 21.46 | 21.49 | 17.74 | 1.202 | >10% |
| preset/low-light/crash/pattern | 19.83 | 23.14 | 23.00 | 20.29 | 1.150 | >10% |
| preset/low-light/crash/idle | 4.32 | 4.32 | 4.42 | 4.29 | 1.016 |  |
| preset/low-light/crash/per-voice | 6.84 | 8.57 | 8.53 | 6.72 | 1.262 | >10% |
| preset/low-light/dust/held | 7.01 | 7.18 | 7.05 | 6.92 | 1.022 |  |
| preset/low-light/dust/chord | 10.16 | 10.16 | 10.08 | 10.03 | 1.002 |  |
| preset/low-light/dust/pattern | 8.78 | 8.97 | 8.94 | 8.78 | 1.020 |  |
| preset/low-light/dust/idle | 4.18 | 4.15 | 4.18 | 4.10 | 1.005 |  |
| preset/low-light/dust/per-voice | 2.99 | 3.00 | 2.95 | 2.96 | 1.000 |  |
| preset/glass-rain/pad/held | 16.03 | 17.29 | 17.12 | 15.91 | 1.077 |  |
| preset/glass-rain/pad/chord | 38.03 | 42.15 | 41.89 | 38.31 | 1.101 |  |
| preset/glass-rain/pad/pattern | 31.21 | 34.16 | 33.82 | 30.90 | 1.095 |  |
| preset/glass-rain/pad/idle | 7.74 | 7.82 | 8.03 | 7.76 | 1.023 |  |
| preset/glass-rain/pad/per-voice | 7.57 | 8.58 | 8.46 | 7.64 | 1.121 | >10% |
| preset/glass-rain/sub/held | 8.29 | 7.96 | 7.85 | 8.31 | 0.953 |  |
| preset/glass-rain/sub/chord | 8.27 | 7.88 | 7.92 | 8.39 | 0.948 |  |
| preset/glass-rain/sub/pattern | 8.95 | 8.33 | 8.26 | 8.94 | 0.927 |  |
| preset/glass-rain/sub/idle | 4.08 | 4.07 | 4.13 | 4.04 | 1.011 |  |
| preset/glass-rain/sub/per-voice | 4.19 | 3.80 | 3.79 | 4.36 | 0.889 | <10% |
| preset/glass-rain/heart/held | 9.04 | 9.18 | 9.12 | 8.93 | 1.019 |  |
| preset/glass-rain/heart/chord | 13.87 | 13.93 | 14.15 | 13.69 | 1.019 |  |
| preset/glass-rain/heart/pattern | 16.90 | 16.49 | 16.27 | 17.18 | 0.961 |  |
| preset/glass-rain/heart/idle | 4.23 | 4.26 | 4.31 | 4.21 | 1.016 |  |
| preset/glass-rain/heart/per-voice | 4.82 | 4.84 | 4.92 | 4.74 | 1.020 |  |
| preset/glass-rain/bells/held | 27.47 | 25.43 | 25.24 | 27.50 | 0.922 |  |
| preset/glass-rain/bells/chord | 66.59 | 58.65 | 58.95 | 67.57 | 0.877 | <10% |
| preset/glass-rain/bells/pattern | 55.57 | 49.15 | 48.87 | 56.92 | 0.871 | <10% |
| preset/glass-rain/bells/idle | 7.02 | 7.03 | 7.30 | 6.97 | 1.024 |  |
| preset/glass-rain/bells/per-voice | 19.86 | 17.21 | 17.22 | 20.20 | 0.859 | <10% |
| preset/glass-rain/drops/held | 22.51 | 20.39 | 20.35 | 22.74 | 0.900 | <10% |
| preset/glass-rain/drops/chord | 53.44 | 45.17 | 45.30 | 54.29 | 0.840 | <10% |
| preset/glass-rain/drops/pattern | 35.94 | 29.25 | 28.45 | 33.81 | 0.827 | <10% |
| preset/glass-rain/drops/idle | 6.86 | 6.93 | 7.07 | 6.87 | 1.020 |  |
| preset/glass-rain/drops/per-voice | 15.53 | 12.75 | 12.74 | 15.81 | 0.813 | <10% |
| preset/glass-rain/rain/held | 11.88 | 12.12 | 12.38 | 11.84 | 1.033 |  |
| preset/glass-rain/rain/chord | 12.12 | 12.18 | 12.37 | 12.08 | 1.015 |  |
| preset/glass-rain/rain/pattern | 12.79 | 12.69 | 12.45 | 12.54 | 0.993 |  |
| preset/glass-rain/rain/idle | 5.51 | 5.79 | 5.70 | 5.55 | 1.039 |  |
| preset/glass-rain/rain/per-voice | 6.61 | 6.39 | 6.67 | 6.53 | 0.994 |  |
| preset/glass-rain/wind/held | 12.60 | 12.90 | 13.05 | 12.61 | 1.030 |  |
| preset/glass-rain/wind/chord | 12.66 | 12.80 | 12.87 | 12.97 | 1.001 |  |
| preset/glass-rain/wind/pattern | 13.83 | 13.27 | 13.03 | 13.13 | 0.975 |  |
| preset/glass-rain/wind/idle | 5.04 | 5.00 | 5.03 | 4.92 | 1.007 |  |
| preset/glass-rain/wind/per-voice | 7.63 | 7.80 | 7.83 | 8.04 | 0.998 |  |
| preset/glass-rain/ticks/held | 12.40 | 12.63 | 12.77 | 12.39 | 1.024 |  |
| preset/glass-rain/ticks/chord | 26.50 | 26.79 | 27.12 | 26.65 | 1.014 |  |
| preset/glass-rain/ticks/pattern | 16.26 | 15.98 | 15.24 | 15.47 | 0.984 |  |
| preset/glass-rain/ticks/idle | 5.01 | 4.99 | 5.01 | 4.92 | 1.007 |  |
| preset/glass-rain/ticks/per-voice | 7.16 | 7.27 | 7.37 | 7.24 | 1.016 |  |
| preset/starters/basic-synth/held | 8.35 | 8.66 | 8.90 | 8.23 | 1.059 |  |
| preset/starters/basic-synth/chord | 18.40 | 19.63 | 19.83 | 18.42 | 1.072 |  |
| preset/starters/basic-synth/pattern | 19.86 | 20.72 | 20.19 | 19.40 | 1.042 |  |
| preset/starters/basic-synth/idle | 4.29 | 4.30 | 4.43 | 4.23 | 1.024 |  |
| preset/starters/basic-synth/per-voice | 3.53 | 3.83 | 3.85 | 3.55 | 1.086 |  |
| preset/starters/fm-bell/held | 10.62 | 9.06 | 9.28 | 10.59 | 0.865 | <10% |
| preset/starters/fm-bell/chord | 29.08 | 22.43 | 22.56 | 28.93 | 0.776 | <10% |
| preset/starters/fm-bell/pattern | 56.19 | 42.37 | 42.27 | 55.90 | 0.755 | <10% |
| preset/starters/fm-bell/idle | 4.57 | 4.58 | 4.60 | 4.57 | 1.004 |  |
| preset/starters/fm-bell/per-voice | 6.13 | 4.46 | 4.49 | 6.09 | 0.733 | <10% |
| preset/starters/noise-sweep/held | 8.07 | 8.17 | 8.13 | 7.94 | 1.019 |  |
| preset/starters/noise-sweep/chord | 17.72 | 18.05 | 18.56 | 18.15 | 1.021 |  |
| preset/starters/noise-sweep/pattern | 15.75 | 15.79 | 15.88 | 15.22 | 1.022 |  |
| preset/starters/noise-sweep/idle | 4.19 | 4.20 | 4.34 | 4.16 | 1.022 |  |
| preset/starters/noise-sweep/per-voice | 3.38 | 3.46 | 3.56 | 3.50 | 1.020 |  |
| preset/starters/sine-sub/held | 9.82 | 8.13 | 8.23 | 9.63 | 0.841 | <10% |
| preset/starters/sine-sub/chord | 24.44 | 17.94 | 18.28 | 24.86 | 0.735 | <10% |
| preset/starters/sine-sub/pattern | 16.47 | 12.44 | 12.40 | 16.14 | 0.762 | <10% |
| preset/starters/sine-sub/idle | 4.10 | 4.07 | 4.05 | 4.03 | 0.998 |  |
| preset/starters/sine-sub/per-voice | 5.08 | 3.47 | 3.56 | 5.21 | 0.683 | <10% |
| preset/starters/expressive-lead/held | 16.29 | 17.59 | 16.84 | 16.88 | 1.038 |  |
| preset/starters/expressive-lead/chord | 44.05 | 46.28 | 46.82 | 45.05 | 1.045 |  |
| preset/starters/expressive-lead/pattern | 48.76 | 50.31 | 49.51 | 46.81 | 1.044 |  |
| preset/starters/expressive-lead/idle | 6.13 | 5.89 | 5.94 | 5.85 | 0.988 |  |
| preset/starters/expressive-lead/per-voice | 9.48 | 10.10 | 10.22 | 9.80 | 1.054 |  |
| preset/starters/synced-delay/held | 14.15 | 12.90 | 12.90 | 13.99 | 0.917 |  |
| preset/starters/synced-delay/chord | 28.94 | 22.68 | 22.98 | 29.26 | 0.785 | <10% |
| preset/starters/synced-delay/pattern | 20.88 | 17.09 | 17.06 | 20.35 | 0.828 | <10% |
| preset/starters/low-cut/held | 11.07 | 9.84 | 9.81 | 10.96 | 0.892 | <10% |
| preset/starters/low-cut/chord | 25.83 | 19.68 | 19.95 | 26.34 | 0.760 | <10% |
| preset/starters/low-cut/pattern | 18.20 | 14.08 | 14.31 | 17.62 | 0.792 | <10% |
| preset/starters/widener/held | 10.29 | 8.88 | 8.82 | 10.31 | 0.859 | <10% |
| preset/starters/widener/chord | 25.03 | 18.62 | 18.74 | 25.35 | 0.742 | <10% |
| preset/starters/widener/pattern | 17.28 | 13.08 | 13.01 | 16.50 | 0.772 | <10% |
| preset/reference/flagship/held | 16.16 | 20.41 | 20.27 | 16.00 | 1.265 | >10% |
| preset/reference/flagship/chord | 50.90 | 67.70 | 68.17 | 51.35 | 1.329 | >10% |
| preset/reference/flagship/pattern | 45.64 | 58.90 | 58.94 | 45.29 | 1.296 | >10% |
| preset/reference/flagship/idle | 3.93 | 3.88 | 3.93 | 3.87 | 1.001 |  |
| preset/reference/flagship/per-voice | 11.74 | 15.95 | 16.06 | 11.87 | 1.356 | >10% |
| preset/reference/unison-7/held | 10.46 | 12.21 | 12.34 | 10.45 | 1.174 | >10% |
| preset/reference/unison-7/chord | 28.93 | 36.02 | 36.02 | 29.24 | 1.239 | >10% |
| preset/reference/unison-7/pattern | 29.11 | 36.35 | 35.37 | 28.62 | 1.242 | >10% |
| preset/reference/unison-7/idle | 3.92 | 3.93 | 3.96 | 3.87 | 1.012 |  |
| preset/reference/unison-7/per-voice | 6.25 | 8.02 | 8.01 | 6.34 | 1.274 | >10% |
| preset/reference/flagship-4-lanes/held | 51.48 | 68.44 | 67.91 | 51.40 | 1.325 | >10% |
| preset/reference/flagship-4-lanes/chord | 188.7 | 255.8 | 255.7 | 192.2 | 1.343 | >10% |
| preset/reference/flagship-4-lanes/pattern | 167.6 | 220.2 | 217.8 | 164.4 | 1.319 | >10% |
| preset/reference/flagship-4-lanes/idle | 4.07 | 4.07 | 4.15 | 4.01 | 1.017 |  |
| preset/reference/flagship-4-lanes/per-voice | 46.15 | 62.93 | 62.89 | 47.04 | 1.350 | >10% |
| preset/reference/flagship-8-lanes/held | 97.52 | 131.4 | 129.8 | 97.86 | 1.337 | >10% |
| preset/reference/flagship-8-lanes/chord | 369.3 | 502.3 | 515.5 | 386.5 | 1.347 | >10% |
| preset/reference/flagship-8-lanes/pattern | 321.6 | 430.4 | 431.1 | 322.2 | 1.338 | >10% |
| preset/reference/flagship-8-lanes/idle | 4.06 | 4.05 | 4.11 | 4.01 | 1.010 |  |
| preset/reference/flagship-8-lanes/per-voice | 91.31 | 124.6 | 127.8 | 95.63 | 1.350 | >10% |

## scenes

* 1-A: load 5.2/4.9/4.7 → 4.9/4.8/4.7
* 2-B: load 5.6/4.8/4.7 → 5.2/4.7/4.6
* 3-B: load 2.9/3.7/4.2 → 3.1/3.7/4.2
* 4-A: load 5.4/4.6/4.5 → 5.0/4.6/4.5

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| scene/low-light/1-intro | 0.150 | 0.156 | 0.158 | 0.152 | 1.036 |  |
| scene/low-light/2-groove | 0.142 | 0.150 | 0.158 | 0.144 | 1.076 |  |
| scene/low-light/3-stab | 0.155 | 0.158 | 0.160 | 0.161 | 1.004 |  |
| scene/low-light/4-hook | 0.187 | 0.190 | 0.190 | 0.196 | 0.989 |  |
| scene/low-light/5-break | 0.160 | 0.158 | 0.174 | 0.164 | 1.028 |  |
| scene/low-light/6-build | 0.228 | 0.235 | 0.239 | 0.240 | 1.013 |  |
| scene/low-light/7-drop | 0.195 | 0.203 | 0.208 | 0.226 | 0.977 |  |
| scene/low-light/8-outro | 0.147 | 0.149 | 0.149 | 0.186 | 0.896 |  |
| scene/glass-rain/1-fog | 0.132 | 0.134 | 0.137 | 0.136 | 1.010 |  |
| scene/glass-rain/2-rain | 0.159 | 0.161 | 0.160 | 0.165 | 0.993 |  |
| scene/glass-rain/3-glass | 0.158 | 0.158 | 0.163 | 0.170 | 0.981 |  |
| scene/glass-rain/4-garden | 0.179 | 0.177 | 0.180 | 0.178 | 0.997 |  |
| scene/glass-rain/5-storm | 0.186 | 0.184 | 0.184 | 0.272 | 0.804 |  |
| scene/glass-rain/6-clearing | 0.156 | 0.158 | 0.157 | 0.157 | 1.005 |  |
| scene/demo/1 | 0.027 | 0.030 | 0.029 | 0.027 | 1.101 |  |
| scene/demo/2 | 0.023 | 0.025 | 0.025 | 0.023 | 1.105 |  |
| scene/demo/3 | 0.014 | 0.015 | 0.014 | 0.014 | 1.042 |  |
| scene/demo/4 | 0.009 | 0.009 | 0.009 | 0.010 | 1.001 |  |
| scene/starters/1-start | 0.024 | 0.025 | 0.025 | 0.027 | 0.963 |  |
| scene/arpeggio/1-32nds-and-pads | 0.675 | 0.791 | 0.716 | 0.764 | 1.047 |  |

## modulation

* 1-A: load 4.4/4.6/4.6 → 5.9/5.0/4.8
* 2-B: load 5.1/4.6/4.6 → 4.9/4.6/4.6
* 3-B: load 3.0/3.9/4.3 → 3.5/3.9/4.3
* 4-A: load 4.4/4.4/4.4 → 4.9/4.5/4.4

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| modulation/midiCC/constant | 0.027 | 0.027 | 0.027 | 0.027 | 0.999 |  |
| modulation/midiCC/cc | 0.246 | 0.244 | 0.240 | 0.245 | 0.987 |  |
| modulation/oscillator/constant | 1.13 | 0.279 | 0.278 | 1.16 | 0.243 | <10% |
| modulation/oscillator/pitch | 2.23 | 1.45 | 1.45 | 2.24 | 0.649 | <10% |
| modulation/oscillator/detune | 2.19 | 1.46 | 1.48 | 2.21 | 0.667 | <10% |
| modulation/noise/constant | 0.310 | 0.305 | 0.309 | 0.307 | 0.994 |  |
| modulation/noise/level | 0.512 | 0.506 | 0.512 | 0.508 | 0.998 |  |
| modulation/geiger/constant | 0.856 | 0.855 | 0.854 | 0.875 | 0.987 |  |
| modulation/geiger/rate | 1.66 | 1.68 | 1.66 | 1.76 | 0.973 |  |
| modulation/geiger/decay | 1.02 | 1.04 | 1.02 | 1.03 | 1.003 |  |
| modulation/geiger/spread | 1.62 | 1.61 | 1.61 | 1.72 | 0.964 |  |
| modulation/geiger/gate | 1.72 | 1.70 | 1.70 | 1.75 | 0.976 |  |
| modulation/sampler/constant | 1.62 | 1.60 | 1.60 | 1.62 | 0.988 |  |
| modulation/sampler/pitch | 4.06 | 4.14 | 3.99 | 4.03 | 1.005 |  |
| modulation/sampler/root | 4.04 | 4.07 | 3.97 | 3.99 | 1.000 |  |
| modulation/sampler/start | 3.09 | 3.09 | 3.06 | 3.07 | 0.998 |  |
| modulation/sampler/tune | 4.39 | 4.29 | 4.21 | 4.29 | 0.979 |  |
| modulation/envelope/constant | 0.243 | 0.333 | 0.337 | 0.242 | 1.382 | >10% |
| modulation/envelope/attack | 0.523 | 0.875 | 0.879 | 0.520 | 1.682 | >10% |
| modulation/envelope/decay | 0.521 | 0.875 | 0.878 | 0.520 | 1.685 | >10% |
| modulation/envelope/sustain | 0.521 | 0.875 | 0.882 | 0.523 | 1.683 | >10% |
| modulation/envelope/release | 0.523 | 0.881 | 0.887 | 0.524 | 1.688 | >10% |
| modulation/gain/constant | 0.121 | 0.124 | 0.121 | 0.121 | 1.014 |  |
| modulation/gain/gain | 0.232 | 0.236 | 0.236 | 0.233 | 1.015 |  |
| modulation/filter/constant | 0.478 | 0.615 | 0.609 | 0.481 | 1.275 | >10% |
| modulation/filter/cutoff | 0.733 | 0.919 | 0.920 | 0.728 | 1.258 | >10% |
| modulation/filter/keyTrack | 0.799 | 1.31 | 1.31 | 0.797 | 1.642 | >10% |
| modulation/filter/gain | 0.732 | 0.626 | 0.629 | 0.734 | 0.856 | <10% |
| modulation/comb/constant | 1.07 | 1.08 | 1.09 | 1.09 | 1.003 |  |
| modulation/comb/pitch | 3.80 | 7.93 | 8.06 | 3.83 | 2.098 | >10% |
| modulation/comb/transpose | 3.80 | 7.93 | 7.99 | 3.81 | 2.091 | >10% |
| modulation/comb/feedback | 1.93 | 3.69 | 3.69 | 1.92 | 1.914 | >10% |
| modulation/comb/damping | 1.93 | 4.94 | 4.98 | 1.93 | 2.571 | >10% |
| modulation/comb/mix | 1.93 | 2.18 | 2.16 | 1.96 | 1.115 | >10% |
| modulation/lfo/constant | 2.58 | 2.75 | 2.73 | 2.59 | 1.059 |  |
| modulation/lfo/rate | 2.96 | 3.19 | 3.18 | 2.98 | 1.072 |  |
| modulation/lfo/depth | 3.10 | 3.26 | 3.24 | 3.14 | 1.041 |  |
| modulation/perlin/constant | 2.20 | 2.20 | 2.20 | 2.23 | 0.994 |  |
| modulation/perlin/rate | 4.00 | 4.01 | 4.01 | 4.01 | 1.002 |  |
| modulation/perlin/octaves | 4.00 | 4.01 | 4.02 | 4.04 | 0.998 |  |
| modulation/perlin/persistence | 4.01 | 4.00 | 4.00 | 4.06 | 0.991 |  |
| modulation/perlin/depth | 4.00 | 4.01 | 4.01 | 4.09 | 0.991 |  |
| modulation/perlin/seed | 3.50 | 3.50 | 3.50 | 3.52 | 0.997 |  |
| modulation/random/constant | 0.291 | 0.292 | 0.302 | 0.294 | 1.014 |  |
| modulation/random/min | 0.720 | 0.721 | 0.717 | 0.749 | 0.980 |  |
| modulation/random/max | 0.738 | 0.734 | 0.734 | 0.752 | 0.985 |  |
| modulation/random/step | 0.778 | 0.778 | 0.774 | 0.802 | 0.982 |  |
| modulation/delay/constant | 1.09 | 1.11 | 1.12 | 1.09 | 1.024 |  |
| modulation/delay/time | 2.81 | 2.82 | 2.83 | 2.87 | 0.996 |  |
| modulation/delay/feedback | 2.07 | 2.08 | 2.11 | 2.19 | 0.985 |  |
| modulation/delay/mix | 2.07 | 2.08 | 2.10 | 2.19 | 0.981 |  |
| modulation/delay/spread | 2.16 | 2.16 | 2.22 | 2.23 | 0.999 |  |
| modulation/reverb/constant | 4.23 | 4.28 | 4.23 | 4.44 | 0.982 |  |
| modulation/reverb/size | 4.87 | 4.81 | 4.81 | 5.09 | 0.966 |  |
| modulation/reverb/damping | 4.87 | 4.84 | 4.83 | 5.12 | 0.968 |  |
| modulation/reverb/predelay | 4.96 | 4.98 | 5.02 | 5.21 | 0.983 |  |
| modulation/reverb/mix | 4.86 | 4.81 | 4.84 | 5.07 | 0.972 |  |
| modulation/compressor/constant | 3.93 | 3.89 | 3.91 | 4.10 | 0.972 |  |
| modulation/compressor/threshold | 6.26 | 6.19 | 6.23 | 6.49 | 0.975 |  |
| modulation/compressor/ratio | 5.98 | 5.94 | 5.98 | 6.18 | 0.979 |  |
| modulation/compressor/attack | 4.11 | 4.07 | 4.06 | 4.28 | 0.969 |  |
| modulation/compressor/release | 4.18 | 4.12 | 4.13 | 4.29 | 0.974 |  |
| modulation/compressor/knee | 6.09 | 6.04 | 6.04 | 6.27 | 0.977 |  |
| modulation/compressor/makeup | 5.90 | 5.89 | 5.88 | 5.96 | 0.992 |  |
| modulation/compressor/mix | 5.96 | 5.95 | 5.93 | 6.06 | 0.989 |  |
| modulation/eq/constant | 0.517 | 0.505 | 0.518 | 0.528 | 0.979 |  |
| modulation/eq/lowFreq | 1.14 | 1.16 | 1.16 | 1.16 | 1.011 |  |
| modulation/eq/lowGain | 1.28 | 1.34 | 1.34 | 1.30 | 1.035 |  |
| modulation/eq/midFreq | 1.14 | 1.16 | 1.15 | 1.18 | 0.995 |  |
| modulation/eq/midGain | 1.25 | 1.33 | 1.33 | 1.25 | 1.059 |  |
| modulation/eq/midQ | 1.16 | 1.15 | 1.16 | 1.18 | 0.990 |  |
| modulation/eq/highFreq | 1.21 | 1.20 | 1.20 | 1.22 | 0.986 |  |
| modulation/eq/highGain | 1.26 | 1.34 | 1.35 | 1.28 | 1.064 |  |
| modulation/pan/constant | 0.145 | 0.144 | 0.147 | 0.148 | 0.990 |  |
| modulation/pan/pan | 0.337 | 0.327 | 0.323 | 0.330 | 0.974 |  |
| modulation/width/constant | 0.180 | 0.181 | 0.179 | 0.184 | 0.988 |  |
| modulation/width/width | 0.318 | 0.307 | 0.305 | 0.316 | 0.964 |  |
| modulation/pingPong/constant | 2.32 | 2.36 | 2.38 | 2.41 | 1.001 |  |
| modulation/pingPong/time | 4.79 | 4.84 | 4.85 | 4.87 | 1.003 |  |
| modulation/pingPong/feedback | 3.24 | 3.31 | 3.36 | 3.31 | 1.019 |  |
| modulation/pingPong/mix | 3.24 | 3.27 | 3.35 | 3.32 | 1.010 |  |
| modulation/send/constant | 0.047 | 0.050 | 0.052 | 0.050 | 1.053 |  |
| modulation/send/amount | 0.346 | 0.344 | 0.344 | 0.350 | 0.989 |  |
| modulation/control/constant | 0.072 | 0.072 | 0.072 | 0.073 | 0.991 |  |
| modulation/control/value | 0.808 | 0.806 | 0.808 | 0.814 | 0.995 |  |
| modulation/control/min | 0.810 | 0.805 | 0.807 | 0.811 | 0.995 |  |
| modulation/control/max | 0.816 | 0.802 | 0.820 | 0.812 | 0.997 |  |
| modulation/control/step | 0.929 | 0.912 | 0.940 | 0.922 | 1.001 |  |
| modulation/control/default | 0.813 | 0.804 | 0.815 | 0.806 | 1.000 |  |
| modulation/xyPad/constant | 0.139 | 0.138 | 0.141 | 0.140 | 0.998 |  |
| modulation/xyPad/x | 1.02 | 1.02 | 1.03 | 1.03 | 0.999 |  |
| modulation/xyPad/xMin | 1.02 | 1.01 | 1.03 | 1.05 | 0.990 |  |
| modulation/xyPad/xMax | 1.03 | 1.02 | 1.03 | 1.06 | 0.981 |  |
| modulation/xyPad/xStep | 1.21 | 1.22 | 1.21 | 1.24 | 0.994 |  |
| modulation/xyPad/xDefault | 1.02 | 1.01 | 1.02 | 1.05 | 0.986 |  |
| modulation/xyPad/y | 1.02 | 1.02 | 1.02 | 1.03 | 0.993 |  |
| modulation/xyPad/yMin | 1.02 | 1.02 | 1.02 | 1.02 | 0.996 |  |
| modulation/xyPad/yMax | 1.02 | 1.03 | 1.02 | 1.03 | 0.999 |  |
| modulation/xyPad/yStep | 1.13 | 1.16 | 1.14 | 1.16 | 1.000 |  |
| modulation/xyPad/yDefault | 1.02 | 1.02 | 1.02 | 1.03 | 1.001 |  |
| modulation/switch/constant | 0.047 | 0.048 | 0.047 | 0.049 | 0.979 |  |
| modulation/switch/offValue | 1.30 | 1.30 | 1.30 | 1.38 | 0.970 |  |
| modulation/switch/onValue | 1.31 | 1.31 | 1.31 | 1.32 | 1.000 |  |
| modulation/switch/pulse | 1.31 | 1.31 | 1.32 | 1.40 | 0.969 |  |
| modulation/selector/constant | 0.042 | 0.042 | 0.043 | 0.043 | 0.994 |  |
| modulation/selector/index | 0.766 | 0.761 | 0.773 | 0.805 | 0.976 |  |
| modulation/selector/count | 0.781 | 0.777 | 0.775 | 0.828 | 0.964 |  |
| modulation/led/constant | 0.012 | 0.012 | 0.012 | 0.013 | 0.986 |  |
| modulation/led/threshold | 0.016 | 0.016 | 0.016 | 0.016 | 0.980 |  |
| modulation/led/low | 0.016 | 0.016 | 0.016 | 0.017 | 0.963 |  |
| modulation/led/high | 0.016 | 0.016 | 0.015 | 0.017 | 0.965 |  |
| modulation/display/constant | 0.012 | 0.012 | 0.012 | 0.013 | 0.987 |  |
| modulation/display/decimals | 0.016 | 0.016 | 0.016 | 0.016 | 0.985 |  |
| modulation/bar/constant | 0.013 | 0.013 | 0.012 | 0.013 | 0.984 |  |
| modulation/bar/min | 0.016 | 0.016 | 0.016 | 0.016 | 0.983 |  |
| modulation/bar/max | 0.016 | 0.016 | 0.016 | 0.017 | 0.980 |  |
| modulation/add/constant | 0.357 | 0.380 | 0.357 | 0.377 | 1.003 |  |
| modulation/add/a | 0.465 | 0.475 | 0.464 | 0.486 | 0.987 |  |
| modulation/add/b | 0.465 | 0.473 | 0.465 | 0.490 | 0.982 |  |
| modulation/multiply/constant | 0.356 | 0.374 | 0.357 | 0.375 | 0.999 |  |
| modulation/multiply/a | 0.465 | 0.465 | 0.465 | 0.490 | 0.975 |  |
| modulation/multiply/b | 0.466 | 0.463 | 0.465 | 0.491 | 0.971 |  |
| modulation/invert/constant | 0.275 | 0.293 | 0.276 | 0.286 | 1.014 |  |
| modulation/invert/in | 0.345 | 0.347 | 0.348 | 0.366 | 0.977 |  |
| modulation/min/constant | 0.357 | 0.375 | 0.359 | 0.373 | 1.006 |  |
| modulation/min/a | 0.464 | 0.464 | 0.468 | 0.490 | 0.977 |  |
| modulation/min/b | 0.465 | 0.466 | 0.464 | 0.488 | 0.976 |  |
| modulation/max/constant | 0.356 | 0.375 | 0.355 | 0.373 | 1.001 |  |
| modulation/max/a | 0.465 | 0.464 | 0.465 | 0.490 | 0.972 |  |
| modulation/max/b | 0.473 | 0.465 | 0.464 | 0.486 | 0.969 |  |
| modulation/clamp/constant | 0.286 | 0.311 | 0.287 | 0.298 | 1.022 |  |
| modulation/clamp/in | 0.360 | 0.359 | 0.360 | 0.370 | 0.985 |  |
| modulation/clamp/min | 3.75 | 3.78 | 3.75 | 3.80 | 0.998 |  |
| modulation/clamp/max | 3.96 | 3.93 | 3.85 | 4.06 | 0.971 |  |
| modulation/mapRange/constant | 0.503 | 0.532 | 0.502 | 0.527 | 1.004 |  |
| modulation/mapRange/in | 0.585 | 0.586 | 0.575 | 0.598 | 0.982 |  |
| modulation/mapRange/inMin | 4.17 | 4.16 | 4.10 | 4.25 | 0.981 |  |
| modulation/mapRange/inMax | 4.13 | 4.17 | 4.15 | 4.28 | 0.991 |  |
| modulation/mapRange/outMin | 4.37 | 4.32 | 4.34 | 4.40 | 0.988 |  |
| modulation/mapRange/outMax | 4.52 | 4.44 | 4.50 | 4.54 | 0.987 |  |
| modulation/quantize/constant | 0.561 | 0.517 | 0.494 | 0.694 | 0.805 |  |
| modulation/quantize/in | 0.572 | 0.531 | 0.610 | 0.762 | 0.856 |  |
| modulation/quantize/step | 4.90 | 4.90 | 4.90 | 4.99 | 0.992 |  |
| modulation/quantize/offset | 4.91 | 4.89 | 4.88 | 5.05 | 0.981 |  |
| modulation/smooth/constant | 0.613 | 0.627 | 0.612 | 0.633 | 0.995 |  |
| modulation/smooth/in | 0.691 | 0.685 | 0.686 | 0.718 | 0.974 |  |
| modulation/smooth/time | 0.995 | 0.976 | 0.990 | 1.03 | 0.973 |  |
| modulation/smooth/rate | 5.25 | 5.22 | 5.06 | 5.13 | 0.990 |  |
| modulation/mix/constant | 0.448 | 0.457 | 0.449 | 0.444 | 1.016 |  |
| modulation/mix/a | 0.588 | 0.590 | 0.593 | 0.597 | 0.999 |  |
| modulation/mix/b | 0.593 | 0.594 | 0.592 | 0.596 | 0.998 |  |
| modulation/mix/t | 0.587 | 0.595 | 0.587 | 0.588 | 1.007 |  |
| modulation/compare/constant | 0.723 | 0.746 | 0.715 | 0.727 | 1.008 |  |
| modulation/compare/a | 0.824 | 0.831 | 0.821 | 0.831 | 0.998 |  |
| modulation/compare/b | 0.824 | 0.827 | 0.818 | 0.869 | 0.972 |  |
| modulation/midiToHz/constant | 0.913 | 0.926 | 0.919 | 0.921 | 1.006 |  |
| modulation/midiToHz/note | 0.985 | 0.982 | 0.989 | 0.993 | 0.996 |  |
| modulation/midiToHz/tuning | 4.79 | 4.73 | 4.77 | 4.90 | 0.982 |  |
| modulation/hzToMidi/constant | 1.02 | 1.04 | 1.02 | 1.04 | 1.000 |  |
| modulation/hzToMidi/hz | 1.08 | 1.08 | 1.09 | 1.10 | 0.992 |  |
| modulation/hzToMidi/tuning | 6.20 | 6.27 | 6.28 | 6.46 | 0.992 |  |
| modulation/subtract/constant | 0.355 | 0.374 | 0.357 | 0.367 | 1.013 |  |
| modulation/subtract/a | 0.464 | 0.468 | 0.466 | 0.476 | 0.993 |  |
| modulation/subtract/b | 0.464 | 0.465 | 0.465 | 0.479 | 0.987 |  |
| modulation/divide/constant | 0.440 | 0.458 | 0.440 | 0.453 | 1.006 |  |
| modulation/divide/a | 0.550 | 0.550 | 0.549 | 0.577 | 0.974 |  |
| modulation/divide/b | 0.550 | 0.552 | 0.550 | 0.580 | 0.974 |  |
| modulation/abs/constant | 0.275 | 0.293 | 0.276 | 0.286 | 1.015 |  |
| modulation/abs/in | 0.346 | 0.347 | 0.348 | 0.363 | 0.981 |  |
| modulation/constant/constant | 0.051 | 0.051 | 0.051 | 0.055 | 0.963 |  |
| modulation/constant/value | 3.39 | 3.39 | 3.36 | 3.49 | 0.982 |  |
| modulation/semitonesToRatio/constant | 1.48 | 1.48 | 1.46 | 1.50 | 0.987 |  |
| modulation/semitonesToRatio/st | 1.53 | 1.53 | 1.52 | 1.64 | 0.964 |  |
| modulation/ratioToSemitones/constant | 0.946 | 0.964 | 0.948 | 0.972 | 0.997 |  |
| modulation/ratioToSemitones/ratio | 1.02 | 1.02 | 1.02 | 1.04 | 0.988 |  |
| modulation/dbToGain/constant | 1.71 | 1.73 | 1.72 | 1.77 | 0.991 |  |
| modulation/dbToGain/db | 1.78 | 1.79 | 1.79 | 1.81 | 0.998 |  |
| modulation/gainToDb/constant | 1.55 | 1.56 | 1.55 | 1.61 | 0.986 |  |
| modulation/gainToDb/gain | 1.63 | 1.62 | 1.62 | 1.68 | 0.979 |  |
| modulation/hzToMs/constant | 0.492 | 0.507 | 0.492 | 0.504 | 1.003 |  |
| modulation/hzToMs/hz | 0.559 | 0.559 | 0.560 | 0.584 | 0.979 |  |
| modulation/msToHz/constant | 0.492 | 0.511 | 0.497 | 0.485 | 1.032 |  |
| modulation/msToHz/ms | 0.586 | 0.552 | 0.562 | 0.619 | 0.925 |  |
| modulation/sampleHold/constant | 0.628 | 0.643 | 0.627 | 0.650 | 0.993 |  |
| modulation/sampleHold/in | 0.735 | 0.736 | 0.735 | 0.766 | 0.980 |  |
| modulation/sampleHold/trigger | 0.742 | 0.737 | 0.736 | 0.756 | 0.984 |  |
| modulation/schmitt/constant | 0.915 | 0.950 | 0.915 | 0.937 | 1.007 |  |
| modulation/schmitt/in | 1.00 | 1.03 | 1.01 | 1.06 | 0.991 |  |
| modulation/schmitt/high | 1.01 | 1.02 | 1.02 | 1.07 | 0.978 |  |
| modulation/schmitt/low | 1.03 | 1.02 | 1.06 | 1.11 | 0.974 |  |
| modulation/edge/constant | 0.456 | 0.478 | 0.454 | 0.466 | 1.011 |  |
| modulation/edge/in | 0.524 | 0.527 | 0.524 | 0.532 | 0.996 |  |
| modulation/edge/pulse | 4.17 | 4.17 | 4.18 | 4.38 | 0.977 |  |
| modulation/flipFlop/constant | 0.840 | 0.856 | 0.840 | 0.857 | 1.000 |  |
| modulation/flipFlop/trigger | 0.954 | 0.948 | 0.952 | 0.973 | 0.986 |  |
| modulation/flipFlop/reset | 0.948 | 0.951 | 0.948 | 0.978 | 0.986 |  |
| modulation/counter/constant | 0.822 | 0.838 | 0.819 | 0.840 | 0.997 |  |
| modulation/counter/trigger | 0.935 | 0.931 | 0.930 | 0.960 | 0.981 |  |
| modulation/counter/reset | 0.936 | 0.930 | 0.930 | 0.954 | 0.984 |  |
| modulation/counter/limit | 4.00 | 4.04 | 4.01 | 4.14 | 0.989 |  |
| modulation/clock/constant | 0.474 | 0.491 | 0.474 | 0.485 | 1.007 |  |
| modulation/clock/reset | 0.552 | 0.547 | 0.549 | 0.565 | 0.981 |  |
| modulation/clock/rate | 4.10 | 4.06 | 4.11 | 4.27 | 0.976 |  |
| modulation/clock/width | 4.33 | 4.29 | 4.32 | 4.50 | 0.975 |  |
| modulation/divider/constant | 0.832 | 0.848 | 0.840 | 0.849 | 1.004 |  |
| modulation/divider/in | 0.940 | 0.937 | 0.944 | 0.957 | 0.992 |  |
| modulation/divider/reset | 0.941 | 0.938 | 0.947 | 0.964 | 0.989 |  |
| modulation/divider/by | 3.98 | 3.99 | 3.97 | 4.10 | 0.985 |  |
| modulation/controlDelay/constant | 0.877 | 0.895 | 0.879 | 0.895 | 1.001 |  |
| modulation/controlDelay/in | 0.953 | 0.951 | 0.953 | 0.973 | 0.989 |  |
| modulation/controlDelay/time | 4.76 | 4.76 | 4.86 | 5.05 | 0.981 |  |
| modulation/follower/constant | 0.530 | 0.542 | 0.799 | 0.499 | 1.302 |  |
| modulation/follower/attack | 0.809 | 0.810 | 0.816 | 0.779 | 1.024 |  |
| modulation/follower/release | 0.848 | 0.844 | 0.849 | 0.832 | 1.008 |  |
| modulation/level/constant | 1.78 | 1.79 | 1.78 | 1.80 | 0.996 |  |
| modulation/level/time | 1.98 | 2.00 | 2.02 | 2.01 | 1.006 |  |
| modulation/pitch/constant | 11.33 | 11.32 | 11.37 | 11.59 | 0.990 |  |
| modulation/pitch/low | 11.05 | 11.04 | 11.03 | 11.07 | 0.998 |  |
| modulation/pitch/high | 11.99 | 11.93 | 11.92 | 12.48 | 0.974 |  |
| modulation/pitch/threshold | 11.97 | 11.92 | 11.92 | 12.38 | 0.979 |  |
| modulation/audioSelector/constant | 0.109 | 0.109 | 0.110 | 0.110 | 0.997 |  |
| modulation/audioSelector/index | 0.116 | 0.115 | 0.115 | 0.118 | 0.980 |  |
| modulation/audioSelector/fade | 0.110 | 0.111 | 0.111 | 0.114 | 0.990 |  |
| modulation/audioRouter/constant | 0.099 | 0.099 | 0.100 | 0.100 | 0.999 |  |
| modulation/audioRouter/index | 0.107 | 0.106 | 0.108 | 0.109 | 0.991 |  |
| modulation/audioRouter/fade | 0.102 | 0.101 | 0.102 | 0.104 | 0.989 |  |
| modulation/crossfader/constant | 0.129 | 0.128 | 0.128 | 0.131 | 0.981 |  |
| modulation/crossfader/position | 0.935 | 0.922 | 0.923 | 0.943 | 0.983 |  |
| modulation/audioSwitch/constant | 0.098 | 0.098 | 0.099 | 0.100 | 0.992 |  |
| modulation/audioSwitch/on | 0.101 | 0.102 | 0.102 | 0.104 | 0.993 |  |
| modulation/audioSwitch/fade | 0.101 | 0.099 | 0.101 | 0.102 | 0.985 |  |
| modulation/add/unwired | 0.052 | 0.050 | 0.051 | 0.052 | 0.974 |  |
| modulation/add/a/unwired | 0.548 | 0.537 | 0.536 | 0.564 | 0.965 |  |
| modulation/add/b/unwired | 0.552 | 0.537 | 0.537 | 0.560 | 0.965 |  |
| modulation/multiply/unwired | 0.052 | 0.049 | 0.049 | 0.053 | 0.937 |  |
| modulation/multiply/a/unwired | 0.551 | 0.536 | 0.536 | 0.558 | 0.967 |  |
| modulation/multiply/b/unwired | 0.551 | 0.537 | 0.536 | 0.567 | 0.960 |  |
| modulation/invert/unwired | 0.071 | 0.070 | 0.070 | 0.074 | 0.965 |  |
| modulation/invert/in/unwired | 0.445 | 0.442 | 0.441 | 0.466 | 0.969 |  |
| modulation/min/unwired | 0.051 | 0.050 | 0.051 | 0.054 | 0.952 |  |
| modulation/min/a/unwired | 0.538 | 0.533 | 0.536 | 0.566 | 0.969 |  |
| modulation/min/b/unwired | 0.540 | 0.535 | 0.537 | 0.565 | 0.971 |  |
| modulation/max/unwired | 0.053 | 0.051 | 0.050 | 0.056 | 0.925 |  |
| modulation/max/a/unwired | 0.539 | 0.534 | 0.536 | 0.563 | 0.971 |  |
| modulation/max/b/unwired | 0.537 | 0.535 | 0.537 | 0.564 | 0.974 |  |
| modulation/clamp/unwired | 0.060 | 0.060 | 0.060 | 0.062 | 0.978 |  |
| modulation/clamp/in/unwired | 0.454 | 0.451 | 0.453 | 0.459 | 0.991 |  |
| modulation/mapRange/unwired | 0.076 | 0.081 | 0.077 | 0.077 | 1.031 |  |
| modulation/mapRange/in/unwired | 0.682 | 0.678 | 0.680 | 0.677 | 1.000 |  |
| modulation/quantize/unwired | 0.064 | 0.065 | 0.064 | 0.067 | 0.986 |  |
| modulation/quantize/in/unwired | 0.513 | 0.503 | 0.508 | 0.507 | 0.992 |  |
| modulation/smooth/unwired | 0.592 | 0.606 | 0.595 | 0.600 | 1.008 |  |
| modulation/smooth/in/unwired | 0.783 | 0.790 | 0.786 | 0.798 | 0.997 |  |
| modulation/mix/unwired | 0.081 | 0.079 | 0.080 | 0.082 | 0.977 |  |
| modulation/mix/a/unwired | 0.636 | 0.634 | 0.633 | 0.653 | 0.982 |  |
| modulation/mix/b/unwired | 0.644 | 0.635 | 0.640 | 0.644 | 0.990 |  |
| modulation/mix/t/unwired | 0.636 | 0.637 | 0.638 | 0.640 | 0.999 |  |
| modulation/compare/unwired | 0.051 | 0.051 | 0.051 | 0.053 | 0.980 |  |
| modulation/compare/a/unwired | 0.553 | 0.553 | 0.564 | 0.577 | 0.989 |  |
| modulation/compare/b/unwired | 0.556 | 0.556 | 0.569 | 0.558 | 1.010 |  |
| modulation/midiToHz/unwired | 0.058 | 0.059 | 0.059 | 0.061 | 0.983 |  |
| modulation/midiToHz/note/unwired | 1.01 | 1.00 | 1.02 | 1.03 | 0.993 |  |
| modulation/hzToMidi/unwired | 0.058 | 0.061 | 0.064 | 0.063 | 1.035 |  |
| modulation/hzToMidi/hz/unwired | 1.19 | 1.19 | 1.19 | 1.22 | 0.990 |  |
| modulation/subtract/unwired | 0.051 | 0.051 | 0.050 | 0.052 | 0.985 |  |
| modulation/subtract/a/unwired | 0.538 | 0.545 | 0.538 | 0.543 | 1.002 |  |
| modulation/subtract/b/unwired | 0.538 | 0.540 | 0.538 | 0.542 | 0.999 |  |
| modulation/divide/unwired | 0.055 | 0.055 | 0.055 | 0.056 | 0.990 |  |
| modulation/divide/a/unwired | 0.623 | 0.625 | 0.624 | 0.624 | 1.002 |  |
| modulation/divide/b/unwired | 0.625 | 0.624 | 0.628 | 0.626 | 1.001 |  |
| modulation/abs/unwired | 0.047 | 0.047 | 0.047 | 0.051 | 0.965 |  |
| modulation/abs/in/unwired | 0.443 | 0.442 | 0.442 | 0.447 | 0.992 |  |
| modulation/semitonesToRatio/unwired | 0.053 | 0.053 | 0.056 | 0.057 | 0.995 |  |
| modulation/semitonesToRatio/st/unwired | 0.974 | 0.976 | 0.975 | 0.984 | 0.996 |  |
| modulation/ratioToSemitones/unwired | 0.052 | 0.052 | 0.052 | 0.059 | 0.929 |  |
| modulation/ratioToSemitones/ratio/unwired | 1.08 | 1.09 | 1.08 | 1.11 | 0.986 |  |
| modulation/dbToGain/unwired | 0.053 | 0.052 | 0.052 | 0.057 | 0.947 |  |
| modulation/dbToGain/db/unwired | 1.38 | 1.39 | 1.38 | 1.41 | 0.992 |  |
| modulation/gainToDb/unwired | 0.053 | 0.053 | 0.053 | 0.057 | 0.969 |  |
| modulation/gainToDb/gain/unwired | 1.42 | 1.43 | 1.40 | 1.42 | 0.995 |  |
| modulation/hzToMs/unwired | 0.052 | 0.053 | 0.052 | 0.054 | 0.985 |  |
| modulation/hzToMs/hz/unwired | 0.474 | 0.472 | 0.463 | 0.478 | 0.983 |  |
| modulation/msToHz/unwired | 0.053 | 0.053 | 0.053 | 0.053 | 0.997 |  |
| modulation/msToHz/ms/unwired | 0.466 | 0.467 | 0.465 | 0.487 | 0.978 |  |
| modulation/sampleHold/unwired | 0.550 | 0.569 | 0.549 | 0.565 | 1.002 |  |
| modulation/sampleHold/in/unwired | 0.780 | 0.775 | 0.773 | 0.796 | 0.983 |  |
| modulation/sampleHold/trigger/unwired | 0.808 | 0.809 | 0.804 | 0.824 | 0.989 |  |
| modulation/schmitt/unwired | 0.441 | 0.463 | 0.440 | 0.453 | 1.009 |  |
| modulation/schmitt/in/unwired | 0.712 | 0.704 | 0.700 | 0.723 | 0.978 |  |
| modulation/schmitt/high/unwired | 0.704 | 0.702 | 0.702 | 0.721 | 0.985 |  |
| modulation/schmitt/low/unwired | 0.712 | 0.717 | 0.701 | 0.712 | 0.996 |  |
| modulation/edge/unwired | 0.440 | 0.453 | 0.432 | 0.440 | 1.005 |  |
| modulation/edge/in/unwired | 0.620 | 0.620 | 0.620 | 0.629 | 0.993 |  |
| modulation/flipFlop/unwired | 0.723 | 0.738 | 0.720 | 0.741 | 0.996 |  |
| modulation/flipFlop/trigger/unwired | 0.995 | 0.987 | 0.991 | 0.999 | 0.992 |  |
| modulation/flipFlop/reset/unwired | 0.979 | 0.975 | 0.980 | 0.977 | 0.999 |  |
| modulation/counter/unwired | 0.715 | 0.727 | 0.714 | 0.718 | 1.005 |  |
| modulation/counter/trigger/unwired | 0.974 | 0.971 | 0.977 | 0.995 | 0.989 |  |
| modulation/counter/reset/unwired | 0.997 | 0.968 | 0.976 | 1.01 | 0.968 |  |
| modulation/clock/unwired | 0.429 | 0.435 | 0.420 | 0.444 | 0.979 |  |
| modulation/clock/reset/unwired | 0.656 | 0.644 | 0.646 | 0.657 | 0.982 |  |
| modulation/divider/unwired | 0.694 | 0.708 | 0.696 | 0.714 | 0.997 |  |
| modulation/divider/in/unwired | 1.01 | 0.977 | 0.986 | 1.01 | 0.974 |  |
| modulation/divider/reset/unwired | 0.954 | 0.949 | 0.958 | 0.947 | 1.002 |  |
| modulation/controlDelay/unwired | 0.862 | 0.871 | 0.855 | 0.854 | 1.006 |  |
| modulation/controlDelay/in/unwired | 1.06 | 1.05 | 1.05 | 1.05 | 0.993 |  |
| automation/empty-graph | 0.834 | 0.826 | 0.830 | 0.827 | 0.998 |  |
| automation/gain/constant | 0.962 | 0.955 | 0.960 | 0.962 | 0.995 |  |
| automation/gain/automated | 1.20 | 1.21 | 1.21 | 1.23 | 0.997 |  |
| automation/filter/constant | 1.35 | 1.46 | 1.46 | 1.35 | 1.085 |  |
| automation/filter/automated | 1.78 | 1.92 | 1.93 | 1.79 | 1.076 |  |
| automation/oscillator/constant | 2.00 | 1.09 | 1.08 | 2.02 | 0.541 | <10% |
| automation/oscillator/automated | 3.28 | 2.41 | 2.42 | 3.28 | 0.735 | <10% |
| automation/lfo/constant | 3.28 | 3.40 | 3.40 | 3.32 | 1.031 |  |
| automation/lfo/automated | 3.89 | 4.06 | 4.07 | 3.95 | 1.037 |  |
| route/gain/gain/constant | 1.13 | 1.12 | 1.13 | 1.17 | 0.980 |  |
| route/gain/gain | 3.92 | 4.06 | 4.05 | 3.90 | 1.038 |  |
| route/filter/cutoff/constant | 1.56 | 1.67 | 1.67 | 1.55 | 1.072 |  |
| route/filter/cutoff | 4.71 | 5.07 | 5.04 | 4.78 | 1.065 |  |
| route/oscillator/pitch/constant | 2.12 | 1.26 | 1.26 | 2.20 | 0.581 | <10% |
| route/oscillator/pitch | 5.91 | 5.25 | 5.29 | 5.95 | 0.889 | <10% |
| route/oscillator/detune/constant | 2.13 | 1.25 | 1.26 | 2.17 | 0.584 | <10% |
| route/oscillator/detune | 5.84 | 5.24 | 5.33 | 5.82 | 0.907 |  |
| route/sampler/pitch/constant | 2.74 | 2.72 | 2.70 | 2.73 | 0.993 |  |
| route/sampler/pitch | 7.76 | 7.98 | 8.13 | 7.81 | 1.035 |  |
| route/comb/pitch/constant | 2.08 | 2.11 | 2.11 | 2.07 | 1.016 |  |
| route/comb/pitch | 7.43 | 11.74 | 11.84 | 7.43 | 1.587 | >10% |

Only in A (1):

| row | 1-A | 4-A |
|---|---:|---:|
| modulation/filter/resonance | 0.731 | 0.729 |

Only in B (15):

| row | 2-B | 3-B |
|---|---:|---:|
| modulation/oscillator/width | 0.927 | 0.935 |
| modulation/oscillator/phase | 0.867 | 0.886 |
| modulation/envelope/delay | 0.932 | 0.931 |
| modulation/envelope/hold | 0.974 | 0.974 |
| modulation/envelope/attackCurve | 0.857 | 0.866 |
| modulation/envelope/decayCurve | 0.905 | 0.915 |
| modulation/envelope/releaseCurve | 0.897 | 0.905 |
| modulation/envelope/velocity | 1.04 | 1.04 |
| modulation/filter/res | 1.79 | 1.79 |
| modulation/filter/drive | 5.96 | 5.93 |
| modulation/comb/position | 5.04 | 5.07 |
| modulation/lfo/phase | 3.24 | 3.25 |
| modulation/lfo/fade | 3.48 | 3.44 |
| route/oscillator/width/constant | 1.57 | 1.56 |
| route/oscillator/width | 5.79 | 5.79 |

## alloc

* 1-A: load 3.9/4.3/4.6 → 3.4/4.0/4.5
* 2-B: load 4.8/4.8/4.7 → 4.2/4.5/4.6
* 3-B: load 5.1/4.7/4.6 → 6.4/5.2/4.8
* 4-A: load 2.9/3.7/4.2 → 4.9/4.3/4.4

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| alloc/scene/low-light/7-drop | 0.769 | 0.594 | 0.594 | 0.769 | 0.773 | <10% |
| alloc/scene/steal | 0.837 | 0.837 | 0.837 | 0.837 | 1.000 |  |
| alloc/scene/automation | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/note | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/midiCC | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/oscillator | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/noise | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/geiger | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/sampler | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/sampler/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/tuning | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/envelope | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gain | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gain/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/filter | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/filter/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/comb | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/comb/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/lfo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/perlin | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/random | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/delay | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/delay/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/reverb | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/reverb/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/compressor | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/compressor/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/eq | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/eq/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/output | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/trackIn | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/trackIn/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/trackOut | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pan | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/width | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pingPong | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/downmix | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/returnIn | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/masterIn | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/groupIn | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/send | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/trackAudio | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/control | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/xyPad | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/switch | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/selector | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/led | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/display | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/bar | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/add | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/multiply | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/invert | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/min | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/max | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/clamp | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/mapRange | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/quantize | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/smooth | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/mix | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/compare | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/midiToHz | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/hzToMidi | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/subtract | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/divide | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/abs | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/constant | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/semitonesToRatio | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/ratioToSemitones | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/dbToGain | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gainToDb | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/hzToMs | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/msToHz | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/sampleHold | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/schmitt | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/edge | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/flipFlop | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/counter | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/clock | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/divider | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/controlDelay | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/follower | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/level | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pitch | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/no-notes | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/arrangement | 2.29 | 1.58 | 1.58 | 2.29 | 0.688 | <10% |
| alloc/scene/session-audio | 0.000 | 0.000 | 0.000 | 1.15 | 0.000 |  |
| alloc/scene/count-in | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/arp | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/midiCC/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/oscillator/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/noise/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/geiger/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/sampler/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/envelope/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gain/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/filter/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/comb/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/lfo/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/perlin/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/random/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/delay/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/reverb/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/compressor/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/eq/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pan/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/width/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pingPong/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/send/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/control/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/xyPad/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/switch/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/selector/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/led/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/display/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/bar/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/add/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/multiply/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/invert/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/min/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/max/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/clamp/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/mapRange/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/quantize/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/smooth/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/mix/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/compare/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/midiToHz/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/hzToMidi/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/subtract/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/divide/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/abs/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/constant/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/semitonesToRatio/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/ratioToSemitones/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/dbToGain/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gainToDb/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/hzToMs/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/msToHz/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/sampleHold/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/schmitt/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/edge/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/flipFlop/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/counter/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/clock/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/divider/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/controlDelay/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/follower/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/level/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/pitch/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/routed | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/sets | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/newest | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/telemetry | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/gain/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/filter/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/comb/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/delay/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/reverb/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/eq/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/graph/downmix | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/graph/lifted-4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/graph/stereo-voice | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/bent | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/bent-still | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/oscillator/fm | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/unison | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/unison-sets | 7.01 | 7.01 | 7.01 | 7.01 | 1.000 |  |
| alloc/scene/live-arp | 0.868 | 0.668 | 0.668 | 0.868 | 0.770 | <10% |
| alloc/scene/live-arp-held | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/switch | 0.000 | 0.000 | 0.000 | 1.92 | 0.000 |  |
| alloc/scene/switch-bypass | 0.455 | 0.000 | 0.000 | 0.000 | 0.000 |  |
| alloc/scene/switch-use | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/dormancy | 2.90 | 2.90 | 2.90 | 2.90 | 1.000 |  |
| alloc/scene/sleep | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/sleep-knob | 7.95 | 7.90 | 7.90 | 7.95 | 0.995 |  |
| alloc/node/audioSelector | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSelector/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioRouter | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioRouter/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/crossfader | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/crossfader/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSwitch | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSwitch/stereo | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSelector/curve | 0.085 | 0.085 | 0.085 | 0.085 | 1.000 |  |
| alloc/node/audioRouter/curve | 0.085 | 0.085 | 0.085 | 0.085 | 1.000 |  |
| alloc/node/crossfader/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSwitch/curve | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSelector/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioRouter/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/crossfader/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/node/audioSwitch/4 | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/routing | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/power | 1.64 | 1.64 | 1.79 | 1.64 | 1.044 |  |
| alloc/scene/power-unread | 1.64 | 1.64 | 1.64 | 1.64 | 1.000 |  |

Only in B (23):

| row | 2-B | 3-B |
|---|---:|---:|
| alloc/node/oscillator/pm | 0.000 | 0.000 |
| alloc/node/oscillator/sync | 0.000 | 0.000 |
| alloc/node/oscillator/high | 0.000 | 0.000 |
| alloc/node/filter/drive | 0.000 | 0.000 |
| alloc/node/filter/res | 0.000 | 0.000 |
| alloc/node/filter/high | 0.000 | 0.000 |
| alloc/kit/blep-saw | 0.000 | 0.000 |
| alloc/kit/sin-turn | 0.000 | 0.000 |
| alloc/kit/tan-pi | 0.000 | 0.000 |
| alloc/kit/adaa-tanh | 0.000 | 0.000 |
| alloc/kit/adaa-tanh-at | 0.000 | 0.000 |
| alloc/kit/halfband-2x | 0.000 | 0.000 |
| alloc/kit/halfband-4x | 0.000 | 0.000 |
| alloc/node/envelope/curves=1 | 0.000 | 0.000 |
| alloc/node/envelope/curves=-1 | 0.000 | 0.000 |
| alloc/node/envelope/velocity-ramp | 0.000 | 0.000 |
| alloc/node/envelope/velocity-ramp/block | 0.000 | 0.000 |
| alloc/node/lfo/smooth | 0.000 | 0.000 |
| alloc/node/lfo/one-shot | 0.000 | 0.000 |
| alloc/node/lfo/fade | 0.000 | 0.000 |
| alloc/node/lfo/block | 0.000 | 0.000 |
| alloc/node/comb/position | 0.000 | 0.000 |
| alloc/node/comb/glide | 0.000 | 0.000 |
