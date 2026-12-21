
## nodes

* 1-A: load 3.8/4.2/4.1 → 3.8/4.2/4.1
* 2-B: load 2.6/3.1/3.5 → 2.8/3.1/3.5
* 3-B: load 2.6/2.9/3.2 → 2.5/2.8/3.2
* 4-A: load 2.2/2.8/3.1 → 2.3/2.8/3.1

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| node/note | 0.256 | 0.278 | 0.276 | 0.251 | 1.092 |  |
| node/midiCC | 0.028 | 0.027 | 0.027 | 0.028 | 0.969 |  |
| node/oscillator | 1.16 | 0.290 | 0.290 | 1.16 | 0.250 | <10% |
| node/noise | 0.284 | 0.282 | 0.282 | 0.282 | 0.998 |  |
| node/geiger | 0.619 | 0.613 | 0.614 | 0.612 | 0.996 |  |
| node/sampler | 1.60 | 1.60 | 1.61 | 1.59 | 1.009 |  |
| node/sampler/stereo | 1.49 | 1.47 | 1.48 | 1.47 | 1.002 |  |
| node/tuning | 0.599 | 0.599 | 0.598 | 0.589 | 1.007 |  |
| node/envelope | 0.217 | 0.343 | 0.343 | 0.216 | 1.581 | >10% |
| node/gain | 0.120 | 0.119 | 0.119 | 0.119 | 0.999 |  |
| node/gain/stereo | 0.245 | 0.241 | 0.247 | 0.240 | 1.005 |  |
| node/filter | 0.497 | 0.609 | 0.599 | 0.478 | 1.239 | >10% |
| node/filter/stereo | 0.960 | 1.23 | 1.16 | 0.958 | 1.245 | >10% |
| node/comb | 1.07 | 1.11 | 1.15 | 1.07 | 1.060 |  |
| node/comb/stereo | 2.20 | 2.63 | 2.64 | 2.13 | 1.216 | >10% |
| node/lfo | 2.54 | 1.55 | 1.55 | 2.51 | 0.615 | <10% |
| node/perlin | 2.27 | 2.20 | 2.20 | 2.21 | 0.981 |  |
| node/random | 0.330 | 0.329 | 0.328 | 0.332 | 0.992 |  |
| node/delay | 1.32 | 3.28 | 3.28 | 1.32 | 2.488 | >10% |
| node/delay/stereo | 2.65 | 6.61 | 6.56 | 2.64 | 2.492 | >10% |
| node/reverb | 4.03 | 4.01 | 4.00 | 4.02 | 0.995 |  |
| node/reverb/stereo | 8.12 | 8.05 | 8.07 | 8.04 | 0.997 |  |
| node/compressor | 3.64 | 3.63 | 3.61 | 3.62 | 0.996 |  |
| node/compressor/stereo | 4.19 | 4.16 | 4.14 | 4.15 | 0.995 |  |
| node/eq | 0.518 | 0.518 | 0.484 | 0.517 | 0.969 |  |
| node/eq/stereo | 1.04 | 1.04 | 0.996 | 1.04 | 0.981 |  |
| node/output | 0.011 | 0.012 | 0.011 | 0.011 | 1.021 |  |
| node/trackIn | 0.110 | 0.111 | 0.110 | 0.110 | 1.003 |  |
| node/trackIn/stereo | 0.127 | 0.126 | 0.127 | 0.127 | 0.995 |  |
| node/trackOut | 0.011 | 0.012 | 0.011 | 0.011 | 1.037 |  |
| node/pan | 0.132 | 0.129 | 0.128 | 0.128 | 0.989 |  |
| node/width | 0.160 | 0.159 | 0.158 | 0.158 | 0.998 |  |
| node/pingPong | 2.28 | 4.91 | 4.86 | 2.20 | 2.180 | >10% |
| node/downmix | 0.099 | 0.098 | 0.096 | 0.096 | 0.993 |  |
| node/returnIn | 0.043 | 0.041 | 0.041 | 0.041 | 0.976 |  |
| node/masterIn | 0.042 | 0.041 | 0.041 | 0.041 | 0.981 |  |
| node/groupIn | 0.042 | 0.041 | 0.040 | 0.041 | 0.982 |  |
| node/send | 0.049 | 0.048 | 0.047 | 0.054 | 0.925 |  |
| node/trackAudio | 0.043 | 0.041 | 0.041 | 0.042 | 0.969 |  |
| node/control | 0.075 | 0.073 | 0.073 | 0.074 | 0.985 |  |
| node/xyPad | 0.142 | 0.136 | 0.135 | 0.136 | 0.973 |  |
| node/switch | 0.051 | 0.049 | 0.049 | 0.049 | 0.980 |  |
| node/selector | 0.043 | 0.045 | 0.042 | 0.042 | 1.032 |  |
| node/led | 0.012 | 0.012 | 0.012 | 0.012 | 0.977 |  |
| node/display | 0.012 | 0.012 | 0.012 | 0.012 | 0.987 |  |
| node/bar | 0.012 | 0.012 | 0.012 | 0.012 | 0.982 |  |
| node/add | 0.337 | 0.337 | 0.337 | 0.340 | 0.995 |  |
| node/multiply | 0.337 | 0.337 | 0.338 | 0.337 | 1.001 |  |
| node/invert | 0.271 | 0.273 | 0.272 | 0.272 | 1.003 |  |
| node/min | 0.336 | 0.337 | 0.335 | 0.335 | 1.001 |  |
| node/max | 0.336 | 0.336 | 0.338 | 0.337 | 1.001 |  |
| node/clamp | 0.283 | 0.283 | 0.282 | 0.285 | 0.994 |  |
| node/mapRange | 0.399 | 0.397 | 0.397 | 0.401 | 0.993 |  |
| node/quantize | 0.666 | 0.618 | 0.649 | 0.693 | 0.932 |  |
| node/smooth | 0.518 | 0.849 | 0.586 | 0.518 | 1.387 | >10% |
| node/mix | 0.402 | 0.401 | 0.401 | 0.403 | 0.997 |  |
| node/compare | 0.590 | 0.591 | 0.591 | 0.750 | 0.882 |  |
| node/midiToHz | 0.908 | 0.906 | 0.905 | 0.923 | 0.990 |  |
| node/hzToMidi | 0.988 | 0.980 | 0.997 | 0.982 | 1.004 |  |
| node/subtract | 0.340 | 0.337 | 0.335 | 0.341 | 0.987 |  |
| node/divide | 0.383 | 0.371 | 0.369 | 0.370 | 0.982 |  |
| node/abs | 0.276 | 0.273 | 0.273 | 0.272 | 0.996 |  |
| node/constant | 0.047 | 0.046 | 0.045 | 0.046 | 0.979 |  |
| node/semitonesToRatio | 1.45 | 1.42 | 1.41 | 1.41 | 0.988 |  |
| node/ratioToSemitones | 0.943 | 0.926 | 0.926 | 0.942 | 0.983 |  |
| node/dbToGain | 1.75 | 1.69 | 1.69 | 1.70 | 0.982 |  |
| node/gainToDb | 1.57 | 1.52 | 1.51 | 1.52 | 0.983 |  |
| node/hzToMs | 0.594 | 0.582 | 0.556 | 0.584 | 0.966 |  |
| node/msToHz | 0.626 | 0.623 | 0.595 | 0.623 | 0.975 |  |
| node/sampleHold | 0.507 | 0.488 | 0.487 | 0.495 | 0.974 |  |
| node/schmitt | 0.939 | 1.02 | 1.05 | 0.917 | 1.115 |  |
| node/edge | 0.442 | 0.435 | 0.434 | 0.436 | 0.990 |  |
| node/flipFlop | 0.587 | 0.570 | 0.568 | 0.567 | 0.986 |  |
| node/counter | 0.620 | 0.617 | 0.611 | 0.613 | 0.996 |  |
| node/clock | 0.406 | 0.405 | 0.403 | 0.402 | 1.001 |  |
| node/divider | 0.558 | 0.561 | 0.558 | 0.556 | 1.004 |  |
| node/controlDelay | 0.612 | 0.609 | 0.606 | 0.610 | 0.995 |  |
| node/follower | 0.532 | 0.531 | 0.534 | 0.544 | 0.990 |  |
| node/level | 1.57 | 1.57 | 1.56 | 1.56 | 0.999 |  |
| node/pitch | 11.07 | 11.03 | 11.00 | 11.01 | 0.998 |  |
| node/audioSelector | 0.107 | 0.107 | 0.106 | 0.107 | 0.996 |  |
| node/audioSelector/stereo | 0.216 | 0.216 | 0.216 | 0.217 | 0.997 |  |
| node/audioRouter | 0.098 | 0.097 | 0.097 | 0.097 | 0.995 |  |
| node/audioRouter/stereo | 0.198 | 0.199 | 0.197 | 0.200 | 0.994 |  |
| node/crossfader | 0.131 | 0.127 | 0.127 | 0.126 | 0.988 |  |
| node/crossfader/stereo | 0.267 | 0.259 | 0.256 | 0.257 | 0.983 |  |
| node/audioSwitch | 0.099 | 0.096 | 0.096 | 0.096 | 0.983 |  |
| node/audioSwitch/stereo | 0.199 | 0.195 | 0.195 | 0.198 | 0.981 |  |
| node/oscillator/fm | 1.25 | 0.931 | 0.931 | 1.23 | 0.750 | <10% |
| node/note/reads-pitch-gate-velocity | 0.072 | 0.071 | 0.071 | 0.070 | 0.997 |  |

Only in B (16):

| row | 2-B | 3-B |
|---|---:|---:|
| node/oscillator/pm | 1.09 | 1.09 |
| node/oscillator/sync | 1.01 | 1.01 |
| node/oscillator/high | 2.08 | 2.07 |
| node/filter/drive | 4.83 | 4.76 |
| node/filter/res | 2.45 | 2.32 |
| node/filter/high | 2.90 | 2.91 |
| node/envelope/curves=1 | 0.349 | 0.348 |
| node/envelope/curves=-1 | 0.332 | 0.332 |
| node/envelope/velocity-ramp | 0.904 | 0.906 |
| node/envelope/velocity-ramp/block | 0.277 | 0.276 |
| node/lfo/smooth | 0.784 | 0.780 |
| node/lfo/one-shot | 1.60 | 1.61 |
| node/lfo/fade | 1.56 | 1.56 |
| node/lfo/block | 0.158 | 0.158 |
| node/comb/position | 1.29 | 1.30 |
| node/comb/glide | 4.09 | 4.10 |

## presets

* 1-A: load 2.5/3.4/3.7 → 2.4/3.3/3.7
* 2-B: load 3.0/3.2/3.5 → 2.7/3.1/3.5
* 3-B: load 2.7/2.9/3.3 → 2.4/2.9/3.2
* 4-A: load 2.2/2.9/3.1 → 2.2/2.8/3.1

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| preset/factory/drums/kick/held | 14.66 | 13.91 | 13.76 | 13.61 | 0.979 |  |
| preset/factory/drums/kick/chord | 22.02 | 22.81 | 22.75 | 22.91 | 1.014 |  |
| preset/factory/drums/kick/pattern | 25.03 | 26.02 | 25.90 | 25.22 | 1.033 |  |
| preset/factory/drums/kick/idle | 4.50 | 4.45 | 4.56 | 4.65 | 0.984 |  |
| preset/factory/drums/kick/per-voice | 8.76 | 9.18 | 9.09 | 9.13 | 1.021 |  |
| preset/factory/drums/clap/held | 11.55 | 12.92 | 12.90 | 10.89 | 1.150 | >10% |
| preset/factory/drums/clap/chord | 30.54 | 38.22 | 38.18 | 30.67 | 1.248 | >10% |
| preset/factory/drums/clap/pattern | 17.16 | 19.89 | 19.96 | 17.39 | 1.153 | >10% |
| preset/factory/drums/clap/idle | 4.33 | 4.30 | 4.34 | 4.46 | 0.982 |  |
| preset/factory/drums/clap/per-voice | 6.55 | 8.48 | 8.46 | 6.55 | 1.293 | >10% |
| preset/factory/drums/hat/held | 11.40 | 13.01 | 12.87 | 10.81 | 1.165 | >10% |
| preset/factory/drums/hat/chord | 24.12 | 30.11 | 29.98 | 24.32 | 1.240 | >10% |
| preset/factory/drums/hat/pattern | 13.52 | 15.80 | 15.42 | 13.39 | 1.160 | >10% |
| preset/factory/drums/hat/idle | 4.32 | 4.32 | 4.31 | 4.46 | 0.984 |  |
| preset/factory/drums/hat/per-voice | 6.60 | 8.60 | 8.56 | 6.62 | 1.297 | >10% |
| preset/factory/drums/open-hat/held | 11.78 | 12.96 | 12.82 | 10.98 | 1.132 |  |
| preset/factory/drums/open-hat/chord | 24.30 | 30.07 | 29.85 | 24.27 | 1.234 | >10% |
| preset/factory/drums/open-hat/pattern | 19.64 | 22.88 | 22.78 | 19.45 | 1.168 | >10% |
| preset/factory/drums/open-hat/idle | 4.34 | 4.31 | 4.33 | 4.37 | 0.992 |  |
| preset/factory/drums/open-hat/per-voice | 6.65 | 8.59 | 8.50 | 6.64 | 1.286 | >10% |
| preset/factory/drums/shaker/held | 11.67 | 12.96 | 12.90 | 10.94 | 1.144 | >10% |
| preset/factory/drums/shaker/chord | 24.35 | 30.03 | 29.72 | 24.48 | 1.224 | >10% |
| preset/factory/drums/shaker/pattern | 13.69 | 15.62 | 15.75 | 13.27 | 1.164 | >10% |
| preset/factory/drums/shaker/idle | 4.33 | 4.29 | 4.30 | 4.39 | 0.986 |  |
| preset/factory/drums/shaker/per-voice | 6.68 | 8.58 | 8.47 | 6.70 | 1.275 | >10% |
| preset/factory/drums/knocks/held | 11.50 | 9.59 | 9.38 | 10.86 | 0.848 | <10% |
| preset/factory/drums/knocks/chord | 31.85 | 25.38 | 24.84 | 31.72 | 0.790 | <10% |
| preset/factory/drums/knocks/pattern | 16.92 | 14.67 | 14.65 | 17.07 | 0.863 | <10% |
| preset/factory/drums/knocks/idle | 4.21 | 4.23 | 4.18 | 4.23 | 0.996 |  |
| preset/factory/drums/knocks/per-voice | 6.91 | 5.29 | 5.17 | 6.87 | 0.759 | <10% |
| preset/factory/drums/crash/held | 11.50 | 13.05 | 12.81 | 11.04 | 1.148 | >10% |
| preset/factory/drums/crash/chord | 17.68 | 21.63 | 21.37 | 17.78 | 1.212 | >10% |
| preset/factory/drums/crash/pattern | 20.87 | 24.51 | 24.29 | 21.01 | 1.165 | >10% |
| preset/factory/drums/crash/idle | 4.32 | 4.32 | 4.31 | 4.29 | 1.002 |  |
| preset/factory/drums/crash/per-voice | 6.68 | 8.65 | 8.53 | 6.75 | 1.280 | >10% |
| preset/factory/drums/heart/held | 9.19 | 9.21 | 9.06 | 8.92 | 1.009 |  |
| preset/factory/drums/heart/chord | 13.88 | 14.19 | 13.96 | 13.84 | 1.016 |  |
| preset/factory/drums/heart/pattern | 16.20 | 16.60 | 16.48 | 16.13 | 1.023 |  |
| preset/factory/drums/heart/idle | 4.20 | 4.21 | 4.20 | 4.23 | 0.997 |  |
| preset/factory/drums/heart/per-voice | 4.84 | 4.99 | 4.88 | 4.80 | 1.024 |  |
| preset/factory/bass/bass/held | 13.99 | 13.44 | 13.44 | 13.94 | 0.963 |  |
| preset/factory/bass/bass/chord | 22.24 | 21.32 | 21.25 | 22.44 | 0.953 |  |
| preset/factory/bass/bass/pattern | 20.58 | 20.32 | 20.18 | 20.57 | 0.984 |  |
| preset/factory/bass/bass/idle | 4.65 | 4.55 | 4.61 | 4.61 | 0.989 |  |
| preset/factory/bass/bass/per-voice | 8.80 | 8.39 | 8.32 | 8.91 | 0.943 |  |
| preset/factory/bass/sub/held | 8.36 | 8.02 | 7.90 | 8.20 | 0.961 |  |
| preset/factory/bass/sub/chord | 8.32 | 7.94 | 7.90 | 8.45 | 0.945 |  |
| preset/factory/bass/sub/pattern | 8.70 | 8.29 | 8.39 | 8.69 | 0.959 |  |
| preset/factory/bass/sub/idle | 4.07 | 4.06 | 4.06 | 4.08 | 0.996 |  |
| preset/factory/bass/sub/per-voice | 4.24 | 3.88 | 3.84 | 4.36 | 0.896 |  |
| preset/factory/keys-and-synths/organ-stab/held | 104.9 | 88.02 | 86.64 | 104.2 | 0.835 | <10% |
| preset/factory/keys-and-synths/organ-stab/chord | 409.2 | 331.8 | 325.8 | 402.7 | 0.810 | <10% |
| preset/factory/keys-and-synths/organ-stab/pattern | 182.3 | 149.9 | 149.1 | 181.4 | 0.822 | <10% |
| preset/factory/keys-and-synths/organ-stab/idle | 5.13 | 4.99 | 5.04 | 5.03 | 0.987 |  |
| preset/factory/keys-and-synths/organ-stab/per-voice | 25.25 | 20.43 | 20.05 | 24.85 | 0.808 | <10% |
| preset/factory/keys-and-synths/pluck/held | 13.61 | 14.43 | 14.22 | 13.51 | 1.056 |  |
| preset/factory/keys-and-synths/pluck/chord | 39.08 | 42.31 | 41.93 | 39.18 | 1.077 |  |
| preset/factory/keys-and-synths/pluck/pattern | 26.49 | 28.03 | 27.96 | 26.52 | 1.056 |  |
| preset/factory/keys-and-synths/pluck/idle | 4.75 | 4.73 | 4.77 | 5.08 | 0.966 |  |
| preset/factory/keys-and-synths/pluck/per-voice | 8.58 | 9.40 | 9.29 | 8.52 | 1.092 |  |
| preset/factory/keys-and-synths/pad/held | 12.74 | 13.82 | 13.69 | 12.68 | 1.082 |  |
| preset/factory/keys-and-synths/pad/chord | 34.77 | 40.23 | 38.80 | 35.74 | 1.121 |  |
| preset/factory/keys-and-synths/pad/pattern | 27.26 | 30.22 | 30.31 | 27.20 | 1.111 | >10% |
| preset/factory/keys-and-synths/pad/idle | 4.58 | 4.58 | 4.56 | 4.84 | 0.970 |  |
| preset/factory/keys-and-synths/pad/per-voice | 7.55 | 8.91 | 8.56 | 7.72 | 1.144 | >10% |
| preset/factory/generative/bells/held | 26.95 | 24.29 | 24.48 | 26.83 | 0.907 |  |
| preset/factory/generative/bells/chord | 66.23 | 58.23 | 57.72 | 65.36 | 0.881 | <10% |
| preset/factory/generative/bells/pattern | 54.04 | 48.30 | 48.20 | 54.00 | 0.893 | <10% |
| preset/factory/generative/bells/idle | 6.11 | 6.06 | 6.08 | 6.31 | 0.977 |  |
| preset/factory/generative/bells/per-voice | 20.04 | 17.39 | 17.21 | 19.68 | 0.871 | <10% |
| preset/factory/generative/drops/held | 21.72 | 19.01 | 19.50 | 21.54 | 0.890 | <10% |
| preset/factory/generative/drops/chord | 53.67 | 44.48 | 44.52 | 52.05 | 0.842 | <10% |
| preset/factory/generative/drops/pattern | 32.35 | 27.96 | 27.72 | 32.21 | 0.863 | <10% |
| preset/factory/generative/drops/idle | 5.91 | 5.86 | 5.82 | 6.20 | 0.964 |  |
| preset/factory/generative/drops/per-voice | 15.92 | 12.87 | 12.90 | 15.28 | 0.826 | <10% |
| preset/factory/generative/ticks/held | 11.47 | 11.63 | 11.71 | 11.49 | 1.017 |  |
| preset/factory/generative/ticks/chord | 25.73 | 26.72 | 25.97 | 25.90 | 1.021 |  |
| preset/factory/generative/ticks/pattern | 14.23 | 14.32 | 15.44 | 13.97 | 1.056 |  |
| preset/factory/generative/ticks/idle | 4.17 | 4.20 | 4.16 | 4.22 | 0.997 |  |
| preset/factory/generative/ticks/per-voice | 7.19 | 7.51 | 7.27 | 7.23 | 1.025 |  |
| preset/factory/textures/drone/held | 13.27 | 13.25 | 13.11 | 13.07 | 1.001 |  |
| preset/factory/textures/drone/chord | 37.63 | 37.60 | 37.24 | 38.31 | 0.985 |  |
| preset/factory/textures/drone/pattern | 24.97 | 24.59 | 24.60 | 24.97 | 0.985 |  |
| preset/factory/textures/drone/idle | 4.16 | 4.19 | 4.16 | 4.19 | 0.999 |  |
| preset/factory/textures/drone/per-voice | 8.37 | 8.35 | 8.27 | 8.53 | 0.984 |  |
| preset/factory/textures/riser/held | 12.78 | 12.07 | 11.96 | 12.59 | 0.947 |  |
| preset/factory/textures/riser/chord | 12.58 | 11.96 | 11.79 | 12.63 | 0.942 |  |
| preset/factory/textures/riser/pattern | 12.23 | 11.58 | 11.52 | 12.13 | 0.948 |  |
| preset/factory/textures/riser/idle | 4.15 | 4.14 | 4.15 | 4.16 | 0.998 |  |
| preset/factory/textures/riser/per-voice | 8.43 | 7.82 | 7.64 | 8.48 | 0.915 |  |
| preset/factory/textures/dust/held | 6.98 | 7.19 | 7.15 | 7.00 | 1.026 |  |
| preset/factory/textures/dust/chord | 9.92 | 10.28 | 10.19 | 9.97 | 1.029 |  |
| preset/factory/textures/dust/pattern | 8.75 | 9.24 | 9.02 | 8.96 | 1.031 |  |
| preset/factory/textures/dust/idle | 4.10 | 4.11 | 4.12 | 4.09 | 1.005 |  |
| preset/factory/textures/dust/per-voice | 2.91 | 3.09 | 3.03 | 2.94 | 1.047 |  |
| preset/factory/textures/rain/held | 10.07 | 10.46 | 10.37 | 9.99 | 1.039 |  |
| preset/factory/textures/rain/chord | 10.12 | 10.54 | 10.43 | 10.13 | 1.036 |  |
| preset/factory/textures/rain/pattern | 10.36 | 10.78 | 10.69 | 10.36 | 1.036 |  |
| preset/factory/textures/rain/idle | 4.17 | 4.17 | 4.18 | 4.18 | 1.001 |  |
| preset/factory/textures/rain/per-voice | 5.95 | 6.37 | 6.25 | 5.96 | 1.060 |  |
| preset/factory/textures/wind/held | 11.73 | 12.14 | 12.02 | 11.59 | 1.036 |  |
| preset/factory/textures/wind/chord | 11.75 | 12.01 | 11.91 | 11.85 | 1.014 |  |
| preset/factory/textures/wind/pattern | 12.08 | 12.24 | 12.20 | 12.06 | 1.012 |  |
| preset/factory/textures/wind/idle | 4.22 | 4.19 | 4.18 | 4.19 | 0.997 |  |
| preset/factory/textures/wind/per-voice | 7.53 | 7.81 | 7.73 | 7.66 | 1.023 |  |
| preset/factory/effects/tracks/wander/held | 10.61 | 9.09 | 9.07 | 10.48 | 0.861 | <10% |
| preset/factory/effects/tracks/wander/chord | 25.13 | 19.21 | 18.73 | 25.63 | 0.747 | <10% |
| preset/factory/effects/tracks/wander/pattern | 16.52 | 13.17 | 12.98 | 16.51 | 0.792 | <10% |
| preset/factory/effects/tracks/low-cut/held | 11.22 | 9.86 | 9.83 | 10.98 | 0.887 | <10% |
| preset/factory/effects/tracks/low-cut/chord | 25.96 | 19.86 | 19.70 | 25.92 | 0.762 | <10% |
| preset/factory/effects/tracks/low-cut/pattern | 17.22 | 14.09 | 14.02 | 17.09 | 0.819 | <10% |
| preset/factory/effects/tracks/widener/held | 10.28 | 8.81 | 8.82 | 10.28 | 0.857 | <10% |
| preset/factory/effects/tracks/widener/chord | 25.83 | 18.79 | 18.68 | 25.15 | 0.735 | <10% |
| preset/factory/effects/tracks/widener/pattern | 16.41 | 12.98 | 12.84 | 16.33 | 0.789 | <10% |
| preset/factory/effects/returns/room/held | 22.23 | 21.08 | 20.84 | 22.11 | 0.945 |  |
| preset/factory/effects/returns/room/chord | 36.71 | 30.63 | 30.67 | 36.77 | 0.834 | <10% |
| preset/factory/effects/returns/room/pattern | 28.20 | 24.97 | 24.91 | 28.10 | 0.886 | <10% |
| preset/factory/effects/returns/hall-low-light/held | 22.28 | 21.09 | 21.02 | 22.22 | 0.946 |  |
| preset/factory/effects/returns/hall-low-light/chord | 36.98 | 30.95 | 30.82 | 36.97 | 0.835 | <10% |
| preset/factory/effects/returns/hall-low-light/pattern | 28.37 | 25.23 | 25.23 | 28.35 | 0.890 | <10% |
| preset/factory/effects/returns/hall-glass-rain/held | 23.21 | 22.48 | 22.23 | 23.16 | 0.964 |  |
| preset/factory/effects/returns/hall-glass-rain/chord | 37.99 | 32.05 | 31.89 | 37.93 | 0.842 | <10% |
| preset/factory/effects/returns/hall-glass-rain/pattern | 29.56 | 26.64 | 26.54 | 29.36 | 0.903 | <10% |
| preset/factory/effects/returns/echo/held | 16.91 | 16.29 | 16.22 | 16.80 | 0.964 |  |
| preset/factory/effects/returns/echo/chord | 32.45 | 26.36 | 26.32 | 31.80 | 0.820 | <10% |
| preset/factory/effects/returns/echo/pattern | 22.89 | 20.56 | 20.38 | 22.88 | 0.894 | <10% |
| preset/factory/effects/master/dj-filter/held | 19.44 | 18.72 | 18.59 | 19.45 | 0.959 |  |
| preset/factory/effects/master/dj-filter/chord | 35.13 | 28.51 | 28.25 | 34.13 | 0.820 | <10% |
| preset/factory/effects/master/dj-filter/pattern | 25.37 | 22.63 | 22.49 | 25.40 | 0.889 | <10% |
| preset/factory/effects/master/haze-and-hush/held | 14.89 | 13.89 | 13.63 | 14.84 | 0.926 |  |
| preset/factory/effects/master/haze-and-hush/chord | 30.48 | 23.75 | 23.48 | 29.69 | 0.785 | <10% |
| preset/factory/effects/master/haze-and-hush/pattern | 20.94 | 17.72 | 17.60 | 20.76 | 0.847 | <10% |
| preset/factory/starters/basic-synth/held | 8.26 | 8.67 | 8.72 | 8.19 | 1.057 |  |
| preset/factory/starters/basic-synth/chord | 18.55 | 19.76 | 19.74 | 18.17 | 1.076 |  |
| preset/factory/starters/basic-synth/pattern | 18.99 | 20.54 | 20.41 | 19.02 | 1.077 |  |
| preset/factory/starters/basic-synth/idle | 4.25 | 4.23 | 4.24 | 4.20 | 1.003 |  |
| preset/factory/starters/basic-synth/per-voice | 3.58 | 3.88 | 3.87 | 3.49 | 1.098 |  |
| preset/factory/starters/fm-bell/held | 10.79 | 9.19 | 9.15 | 10.68 | 0.854 | <10% |
| preset/factory/starters/fm-bell/chord | 29.28 | 22.30 | 22.28 | 28.67 | 0.769 | <10% |
| preset/factory/starters/fm-bell/pattern | 54.56 | 42.22 | 41.58 | 54.85 | 0.766 | <10% |
| preset/factory/starters/fm-bell/idle | 4.55 | 4.63 | 4.54 | 4.57 | 1.006 |  |
| preset/factory/starters/fm-bell/per-voice | 6.18 | 4.42 | 4.44 | 6.02 | 0.725 | <10% |
| preset/factory/starters/noise-sweep/held | 7.95 | 8.11 | 8.08 | 7.92 | 1.021 |  |
| preset/factory/starters/noise-sweep/chord | 17.88 | 18.25 | 18.11 | 17.47 | 1.029 |  |
| preset/factory/starters/noise-sweep/pattern | 15.22 | 15.69 | 15.51 | 15.23 | 1.024 |  |
| preset/factory/starters/noise-sweep/idle | 4.22 | 4.21 | 4.16 | 4.26 | 0.987 |  |
| preset/factory/starters/noise-sweep/per-voice | 3.41 | 3.51 | 3.49 | 3.30 | 1.042 |  |
| preset/factory/starters/sine-sub/held | 9.74 | 8.15 | 8.16 | 9.67 | 0.840 | <10% |
| preset/factory/starters/sine-sub/chord | 24.82 | 18.19 | 18.08 | 24.49 | 0.736 | <10% |
| preset/factory/starters/sine-sub/pattern | 15.65 | 12.35 | 12.28 | 15.66 | 0.787 | <10% |
| preset/factory/starters/sine-sub/idle | 4.04 | 4.07 | 4.05 | 4.06 | 1.003 |  |
| preset/factory/starters/sine-sub/per-voice | 5.20 | 3.53 | 3.51 | 5.11 | 0.683 | <10% |
| preset/factory/starters/expressive-lead/held | 16.42 | 17.54 | 17.00 | 16.38 | 1.053 |  |
| preset/factory/starters/expressive-lead/chord | 46.18 | 47.57 | 46.71 | 43.65 | 1.049 |  |
| preset/factory/starters/expressive-lead/pattern | 46.84 | 49.80 | 49.75 | 46.63 | 1.065 |  |
| preset/factory/starters/expressive-lead/idle | 5.92 | 5.91 | 5.91 | 5.97 | 0.994 |  |
| preset/factory/starters/expressive-lead/per-voice | 10.07 | 10.42 | 10.20 | 9.42 | 1.058 |  |
| preset/factory/starters/synced-delay/held | 14.21 | 13.01 | 12.86 | 14.16 | 0.912 |  |
| preset/factory/starters/synced-delay/chord | 28.96 | 22.98 | 22.94 | 29.00 | 0.792 | <10% |
| preset/factory/starters/synced-delay/pattern | 19.98 | 17.00 | 16.96 | 20.12 | 0.847 | <10% |
| preset/low-light/kick/held | 13.73 | 14.01 | 13.98 | 13.58 | 1.025 |  |
| preset/low-light/kick/chord | 22.31 | 22.81 | 22.87 | 22.31 | 1.024 |  |
| preset/low-light/kick/pattern | 25.03 | 25.52 | 25.46 | 25.02 | 1.019 |  |
| preset/low-light/kick/idle | 4.48 | 4.46 | 4.50 | 4.46 | 1.002 |  |
| preset/low-light/kick/per-voice | 8.91 | 9.17 | 9.19 | 8.92 | 1.029 |  |
| preset/low-light/clap/held | 11.14 | 13.08 | 12.91 | 10.98 | 1.175 | >10% |
| preset/low-light/clap/chord | 30.42 | 38.08 | 38.27 | 30.43 | 1.255 | >10% |
| preset/low-light/clap/pattern | 17.00 | 19.96 | 19.80 | 16.98 | 1.170 | >10% |
| preset/low-light/clap/idle | 4.33 | 4.32 | 4.32 | 4.30 | 1.001 |  |
| preset/low-light/clap/per-voice | 6.52 | 8.44 | 8.49 | 6.53 | 1.297 | >10% |
| preset/low-light/hat/held | 11.04 | 13.06 | 12.93 | 10.95 | 1.182 | >10% |
| preset/low-light/hat/chord | 24.05 | 29.74 | 29.76 | 23.96 | 1.239 | >10% |
| preset/low-light/hat/pattern | 13.32 | 15.36 | 15.27 | 13.26 | 1.152 | >10% |
| preset/low-light/hat/idle | 4.32 | 4.34 | 4.33 | 4.30 | 1.006 |  |
| preset/low-light/hat/per-voice | 6.57 | 8.47 | 8.48 | 6.55 | 1.291 | >10% |
| preset/low-light/open/held | 11.14 | 13.06 | 13.00 | 11.01 | 1.177 | >10% |
| preset/low-light/open/chord | 23.90 | 29.73 | 29.76 | 24.08 | 1.240 | >10% |
| preset/low-light/open/pattern | 19.28 | 22.59 | 22.45 | 19.12 | 1.173 | >10% |
| preset/low-light/open/idle | 4.32 | 4.38 | 4.26 | 4.30 | 1.001 |  |
| preset/low-light/open/per-voice | 6.53 | 8.45 | 8.50 | 6.59 | 1.292 | >10% |
| preset/low-light/shaker/held | 11.20 | 12.98 | 12.95 | 10.92 | 1.172 | >10% |
| preset/low-light/shaker/chord | 24.07 | 29.71 | 29.80 | 24.11 | 1.235 | >10% |
| preset/low-light/shaker/pattern | 13.33 | 15.51 | 15.49 | 13.32 | 1.163 | >10% |
| preset/low-light/shaker/idle | 4.32 | 4.32 | 4.28 | 4.31 | 0.998 |  |
| preset/low-light/shaker/per-voice | 6.58 | 8.46 | 8.51 | 6.60 | 1.287 | >10% |
| preset/low-light/tok/held | 11.17 | 9.76 | 9.49 | 11.03 | 0.867 | <10% |
| preset/low-light/tok/chord | 31.48 | 24.95 | 24.89 | 31.72 | 0.789 | <10% |
| preset/low-light/tok/pattern | 16.85 | 14.15 | 14.18 | 16.82 | 0.842 | <10% |
| preset/low-light/tok/idle | 4.24 | 4.24 | 4.23 | 4.22 | 1.000 |  |
| preset/low-light/tok/per-voice | 6.81 | 5.18 | 5.17 | 6.87 | 0.756 | <10% |
| preset/low-light/bass/held | 16.63 | 16.18 | 16.21 | 16.48 | 0.978 |  |
| preset/low-light/bass/chord | 24.50 | 23.70 | 23.71 | 24.57 | 0.966 |  |
| preset/low-light/bass/pattern | 23.07 | 22.54 | 22.38 | 23.09 | 0.973 |  |
| preset/low-light/bass/idle | 6.64 | 6.56 | 6.61 | 6.58 | 0.996 |  |
| preset/low-light/bass/per-voice | 8.93 | 8.57 | 8.55 | 8.99 | 0.955 |  |
| preset/low-light/stab/held | 112.5 | 92.92 | 91.66 | 106.8 | 0.842 | <10% |
| preset/low-light/stab/chord | 407.8 | 334.4 | 330.6 | 406.2 | 0.817 | <10% |
| preset/low-light/stab/pattern | 184.9 | 152.3 | 151.7 | 183.8 | 0.825 | <10% |
| preset/low-light/stab/idle | 7.40 | 7.37 | 7.39 | 7.35 | 1.000 |  |
| preset/low-light/stab/per-voice | 25.02 | 20.44 | 20.20 | 24.93 | 0.814 | <10% |
| preset/low-light/arp/held | 30.56 | 31.67 | 31.54 | 29.78 | 1.048 |  |
| preset/low-light/arp/chord | 29.94 | 31.54 | 31.73 | 30.06 | 1.055 |  |
| preset/low-light/arp/pattern | 24.93 | 26.25 | 26.08 | 26.15 | 1.025 |  |
| preset/low-light/arp/idle | 7.32 | 7.50 | 7.31 | 7.50 | 0.999 |  |
| preset/low-light/arp/per-voice | 11.31 | 12.02 | 12.21 | 11.28 | 1.073 |  |
| preset/low-light/drone/held | 16.40 | 16.21 | 16.17 | 16.44 | 0.986 |  |
| preset/low-light/drone/chord | 40.51 | 39.88 | 40.08 | 40.34 | 0.989 |  |
| preset/low-light/drone/pattern | 28.01 | 28.05 | 27.46 | 28.00 | 0.991 |  |
| preset/low-light/drone/idle | 7.48 | 7.51 | 7.51 | 7.65 | 0.993 |  |
| preset/low-light/drone/per-voice | 8.26 | 8.09 | 8.14 | 8.17 | 0.988 |  |
| preset/low-light/riser/held | 12.54 | 11.86 | 11.80 | 12.62 | 0.940 |  |
| preset/low-light/riser/chord | 12.61 | 11.80 | 11.77 | 12.42 | 0.942 |  |
| preset/low-light/riser/pattern | 12.21 | 11.64 | 11.44 | 12.20 | 0.945 |  |
| preset/low-light/riser/idle | 4.19 | 4.18 | 4.12 | 4.36 | 0.970 |  |
| preset/low-light/riser/per-voice | 8.41 | 7.62 | 7.65 | 8.06 | 0.927 |  |
| preset/low-light/crash/held | 10.99 | 12.92 | 12.85 | 11.14 | 1.164 | >10% |
| preset/low-light/crash/chord | 17.47 | 21.36 | 21.41 | 17.50 | 1.223 | >10% |
| preset/low-light/crash/pattern | 19.35 | 22.93 | 22.75 | 19.61 | 1.172 | >10% |
| preset/low-light/crash/idle | 4.30 | 4.30 | 4.28 | 4.38 | 0.988 |  |
| preset/low-light/crash/per-voice | 6.58 | 8.53 | 8.56 | 6.56 | 1.301 | >10% |
| preset/low-light/dust/held | 6.93 | 7.19 | 7.11 | 7.02 | 1.025 |  |
| preset/low-light/dust/chord | 9.80 | 10.19 | 10.17 | 9.82 | 1.037 |  |
| preset/low-light/dust/pattern | 8.72 | 8.90 | 8.89 | 8.73 | 1.019 |  |
| preset/low-light/dust/idle | 4.11 | 4.13 | 4.10 | 4.34 | 0.974 |  |
| preset/low-light/dust/per-voice | 2.84 | 3.03 | 3.03 | 2.74 | 1.086 |  |
| preset/glass-rain/pad/held | 15.91 | 17.39 | 17.16 | 16.05 | 1.081 |  |
| preset/glass-rain/pad/chord | 37.46 | 42.11 | 41.81 | 37.39 | 1.121 | >10% |
| preset/glass-rain/pad/pattern | 30.19 | 32.92 | 33.13 | 30.30 | 1.092 |  |
| preset/glass-rain/pad/idle | 7.80 | 7.83 | 7.80 | 7.90 | 0.996 |  |
| preset/glass-rain/pad/per-voice | 7.42 | 8.57 | 8.50 | 7.37 | 1.154 | >10% |
| preset/glass-rain/sub/held | 8.23 | 7.86 | 7.86 | 8.25 | 0.954 |  |
| preset/glass-rain/sub/chord | 8.24 | 7.89 | 7.76 | 8.30 | 0.946 |  |
| preset/glass-rain/sub/pattern | 8.66 | 8.22 | 8.20 | 8.64 | 0.949 |  |
| preset/glass-rain/sub/idle | 4.07 | 4.07 | 4.03 | 4.08 | 0.994 |  |
| preset/glass-rain/sub/per-voice | 4.17 | 3.82 | 3.73 | 4.22 | 0.900 |  |
| preset/glass-rain/heart/held | 8.96 | 9.19 | 9.10 | 9.18 | 1.009 |  |
| preset/glass-rain/heart/chord | 13.63 | 13.95 | 13.88 | 13.64 | 1.021 |  |
| preset/glass-rain/heart/pattern | 16.20 | 16.18 | 16.29 | 16.00 | 1.008 |  |
| preset/glass-rain/heart/idle | 4.21 | 4.22 | 4.18 | 4.18 | 1.002 |  |
| preset/glass-rain/heart/per-voice | 4.71 | 4.87 | 4.85 | 4.73 | 1.030 |  |
| preset/glass-rain/bells/held | 27.63 | 25.22 | 25.28 | 28.04 | 0.907 |  |
| preset/glass-rain/bells/chord | 66.29 | 58.78 | 58.37 | 66.14 | 0.885 | <10% |
| preset/glass-rain/bells/pattern | 53.83 | 47.74 | 48.04 | 54.36 | 0.885 | <10% |
| preset/glass-rain/bells/idle | 7.01 | 7.06 | 6.95 | 7.00 | 1.000 |  |
| preset/glass-rain/bells/per-voice | 19.76 | 17.24 | 17.14 | 19.71 | 0.871 | <10% |
| preset/glass-rain/drops/held | 22.78 | 20.32 | 20.03 | 23.23 | 0.877 | <10% |
| preset/glass-rain/drops/chord | 53.44 | 45.19 | 45.17 | 52.97 | 0.849 | <10% |
| preset/glass-rain/drops/pattern | 32.73 | 28.14 | 28.10 | 33.38 | 0.851 | <10% |
| preset/glass-rain/drops/idle | 6.94 | 6.92 | 6.86 | 6.88 | 0.998 |  |
| preset/glass-rain/drops/per-voice | 15.50 | 12.76 | 12.77 | 15.37 | 0.827 | <10% |
| preset/glass-rain/rain/held | 11.99 | 12.04 | 12.05 | 12.01 | 1.004 |  |
| preset/glass-rain/rain/chord | 12.00 | 12.17 | 12.13 | 11.98 | 1.014 |  |
| preset/glass-rain/rain/pattern | 12.11 | 12.40 | 12.45 | 12.45 | 1.011 |  |
| preset/glass-rain/rain/idle | 5.55 | 5.51 | 5.54 | 5.55 | 0.996 |  |
| preset/glass-rain/rain/per-voice | 6.45 | 6.66 | 6.59 | 6.43 | 1.029 |  |
| preset/glass-rain/wind/held | 12.88 | 12.79 | 12.82 | 12.66 | 1.003 |  |
| preset/glass-rain/wind/chord | 12.52 | 12.70 | 12.68 | 12.59 | 1.011 |  |
| preset/glass-rain/wind/pattern | 12.85 | 12.94 | 13.03 | 12.95 | 1.006 |  |
| preset/glass-rain/wind/idle | 4.99 | 4.98 | 4.97 | 4.99 | 0.997 |  |
| preset/glass-rain/wind/per-voice | 7.53 | 7.73 | 7.71 | 7.60 | 1.020 |  |
| preset/glass-rain/ticks/held | 12.73 | 12.62 | 12.62 | 12.45 | 1.002 |  |
| preset/glass-rain/ticks/chord | 26.01 | 26.57 | 26.65 | 26.11 | 1.021 |  |
| preset/glass-rain/ticks/pattern | 14.92 | 15.20 | 15.11 | 14.96 | 1.014 |  |
| preset/glass-rain/ticks/idle | 5.00 | 4.98 | 4.92 | 5.02 | 0.989 |  |
| preset/glass-rain/ticks/per-voice | 7.01 | 7.19 | 7.24 | 7.03 | 1.029 |  |
| preset/starters/basic-synth/held | 8.43 | 8.67 | 8.65 | 8.30 | 1.035 |  |
| preset/starters/basic-synth/chord | 17.97 | 19.50 | 19.58 | 18.16 | 1.082 |  |
| preset/starters/basic-synth/pattern | 18.75 | 20.27 | 20.16 | 18.91 | 1.074 |  |
| preset/starters/basic-synth/idle | 4.26 | 4.25 | 4.23 | 4.25 | 0.996 |  |
| preset/starters/basic-synth/per-voice | 3.43 | 3.81 | 3.84 | 3.48 | 1.108 |  |
| preset/starters/fm-bell/held | 10.72 | 9.12 | 9.06 | 10.69 | 0.849 | <10% |
| preset/starters/fm-bell/chord | 28.52 | 22.16 | 22.21 | 28.69 | 0.775 | <10% |
| preset/starters/fm-bell/pattern | 54.10 | 41.70 | 41.43 | 54.42 | 0.766 | <10% |
| preset/starters/fm-bell/idle | 4.54 | 4.58 | 4.57 | 4.53 | 1.008 |  |
| preset/starters/fm-bell/per-voice | 5.99 | 4.39 | 4.41 | 6.04 | 0.731 | <10% |
| preset/starters/noise-sweep/held | 8.12 | 8.09 | 8.12 | 7.92 | 1.010 |  |
| preset/starters/noise-sweep/chord | 17.27 | 18.04 | 18.08 | 17.46 | 1.040 |  |
| preset/starters/noise-sweep/pattern | 14.92 | 15.38 | 15.28 | 14.97 | 1.026 |  |
| preset/starters/noise-sweep/idle | 4.19 | 4.21 | 4.15 | 4.19 | 0.997 |  |
| preset/starters/noise-sweep/per-voice | 3.27 | 3.46 | 3.48 | 3.32 | 1.054 |  |
| preset/starters/sine-sub/held | 9.77 | 8.22 | 8.18 | 9.64 | 0.845 | <10% |
| preset/starters/sine-sub/chord | 24.35 | 18.03 | 18.00 | 24.54 | 0.737 | <10% |
| preset/starters/sine-sub/pattern | 15.53 | 12.16 | 12.16 | 15.53 | 0.783 | <10% |
| preset/starters/sine-sub/idle | 4.06 | 4.06 | 4.04 | 4.05 | 0.999 |  |
| preset/starters/sine-sub/per-voice | 5.07 | 3.49 | 3.49 | 5.12 | 0.685 | <10% |
| preset/starters/expressive-lead/held | 16.37 | 17.52 | 17.01 | 16.33 | 1.056 |  |
| preset/starters/expressive-lead/chord | 43.88 | 47.38 | 46.13 | 43.90 | 1.065 |  |
| preset/starters/expressive-lead/pattern | 45.85 | 48.91 | 49.01 | 45.72 | 1.069 |  |
| preset/starters/expressive-lead/idle | 5.91 | 5.93 | 5.79 | 5.85 | 0.996 |  |
| preset/starters/expressive-lead/per-voice | 9.49 | 10.36 | 10.08 | 9.51 | 1.076 |  |
| preset/starters/synced-delay/held | 14.07 | 12.87 | 13.00 | 14.02 | 0.921 |  |
| preset/starters/synced-delay/chord | 28.79 | 22.79 | 22.81 | 28.91 | 0.790 | <10% |
| preset/starters/synced-delay/pattern | 19.89 | 16.80 | 16.96 | 19.90 | 0.848 | <10% |
| preset/starters/low-cut/held | 11.06 | 9.81 | 9.83 | 11.00 | 0.890 | <10% |
| preset/starters/low-cut/chord | 25.67 | 19.69 | 19.56 | 25.96 | 0.760 | <10% |
| preset/starters/low-cut/pattern | 16.86 | 13.80 | 13.86 | 16.94 | 0.819 | <10% |
| preset/starters/widener/held | 10.38 | 8.87 | 8.83 | 10.29 | 0.856 | <10% |
| preset/starters/widener/chord | 24.94 | 18.65 | 18.60 | 25.08 | 0.745 | <10% |
| preset/starters/widener/pattern | 16.19 | 12.84 | 12.83 | 16.23 | 0.792 | <10% |
| preset/reference/flagship/held | 15.95 | 20.51 | 20.35 | 15.98 | 1.280 | >10% |
| preset/reference/flagship/chord | 50.34 | 67.67 | 67.61 | 50.57 | 1.341 | >10% |
| preset/reference/flagship/pattern | 43.68 | 58.03 | 58.22 | 43.69 | 1.331 | >10% |
| preset/reference/flagship/idle | 3.90 | 3.90 | 3.88 | 3.91 | 0.997 |  |
| preset/reference/flagship/per-voice | 11.61 | 15.94 | 15.93 | 11.67 | 1.369 | >10% |
| preset/reference/unison-7/held | 10.54 | 12.30 | 12.24 | 10.48 | 1.168 | >10% |
| preset/reference/unison-7/chord | 28.56 | 35.93 | 35.93 | 28.96 | 1.249 | >10% |
| preset/reference/unison-7/pattern | 27.91 | 35.04 | 35.20 | 27.96 | 1.257 | >10% |
| preset/reference/unison-7/idle | 3.89 | 3.89 | 3.88 | 3.90 | 0.997 |  |
| preset/reference/unison-7/per-voice | 6.17 | 8.01 | 8.01 | 6.27 | 1.289 | >10% |
| preset/reference/flagship-4-lanes/held | 51.15 | 68.29 | 67.90 | 51.35 | 1.329 | >10% |
| preset/reference/flagship-4-lanes/chord | 186.4 | 255.0 | 258.3 | 186.7 | 1.376 | >10% |
| preset/reference/flagship-4-lanes/pattern | 159.5 | 219.7 | 220.1 | 160.5 | 1.374 | >10% |
| preset/reference/flagship-4-lanes/idle | 4.06 | 4.03 | 4.02 | 4.22 | 0.973 |  |
| preset/reference/flagship-4-lanes/per-voice | 45.59 | 62.75 | 63.57 | 45.63 | 1.385 | >10% |
| preset/reference/flagship-8-lanes/held | 96.23 | 130.5 | 130.2 | 96.48 | 1.353 | >10% |
| preset/reference/flagship-8-lanes/chord | 366.0 | 510.6 | 508.9 | 371.6 | 1.382 | >10% |
| preset/reference/flagship-8-lanes/pattern | 311.6 | 433.6 | 431.4 | 316.7 | 1.377 | >10% |
| preset/reference/flagship-8-lanes/idle | 4.07 | 4.04 | 4.04 | 4.12 | 0.986 |  |
| preset/reference/flagship-8-lanes/per-voice | 90.47 | 126.6 | 126.2 | 91.88 | 1.387 | >10% |

## scenes

* 1-A: load 3.9/3.7/3.9 → 3.5/3.6/3.8
* 2-B: load 2.6/3.1/3.5 → 2.6/3.1/3.5
* 3-B: load 2.6/2.9/3.2 → 2.6/2.9/3.2
* 4-A: load 2.2/2.8/3.1 → 2.2/2.8/3.1

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| scene/low-light/1-intro | 0.145 | 0.154 | 0.152 | 0.146 | 1.051 |  |
| scene/low-light/2-groove | 0.152 | 0.151 | 0.151 | 0.145 | 1.016 |  |
| scene/low-light/3-stab | 0.157 | 0.160 | 0.158 | 0.154 | 1.023 |  |
| scene/low-light/4-hook | 0.186 | 0.192 | 0.192 | 0.185 | 1.033 |  |
| scene/low-light/5-break | 0.159 | 0.160 | 0.164 | 0.159 | 1.019 |  |
| scene/low-light/6-build | 0.231 | 0.235 | 0.242 | 0.231 | 1.033 |  |
| scene/low-light/7-drop | 0.195 | 0.218 | 0.199 | 0.206 | 1.040 |  |
| scene/low-light/8-outro | 0.146 | 0.152 | 0.151 | 0.146 | 1.038 |  |
| scene/glass-rain/1-fog | 0.133 | 0.137 | 0.134 | 0.132 | 1.021 |  |
| scene/glass-rain/2-rain | 0.157 | 0.162 | 0.162 | 0.156 | 1.034 |  |
| scene/glass-rain/3-glass | 0.155 | 0.159 | 0.159 | 0.160 | 1.012 |  |
| scene/glass-rain/4-garden | 0.178 | 0.177 | 0.178 | 0.176 | 1.000 |  |
| scene/glass-rain/5-storm | 0.185 | 0.186 | 0.185 | 0.185 | 1.002 |  |
| scene/glass-rain/6-clearing | 0.156 | 0.157 | 0.157 | 0.155 | 1.008 |  |
| scene/demo/1 | 0.026 | 0.029 | 0.029 | 0.027 | 1.100 |  |
| scene/demo/2 | 0.023 | 0.025 | 0.025 | 0.023 | 1.097 |  |
| scene/demo/3 | 0.014 | 0.014 | 0.014 | 0.014 | 1.032 |  |
| scene/demo/4 | 0.009 | 0.009 | 0.009 | 0.009 | 0.999 |  |
| scene/starters/1-start | 0.024 | 0.024 | 0.024 | 0.024 | 0.989 |  |
| scene/arpeggio/1-32nds-and-pads | 0.673 | 0.711 | 0.712 | 0.686 | 1.047 |  |

## modulation

* 1-A: load 3.5/3.6/3.8 → 2.5/3.4/3.7
* 2-B: load 2.8/3.2/3.5 → 3.0/3.2/3.5
* 3-B: load 2.1/3.0/3.3 → 2.1/2.8/3.2
* 4-A: load 2.4/3.0/3.2 → 2.2/2.9/3.1

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| modulation/midiCC/constant | 0.027 | 0.028 | 0.027 | 0.028 | 0.990 |  |
| modulation/midiCC/cc | 0.241 | 0.241 | 0.248 | 0.242 | 1.013 |  |
| modulation/oscillator/constant | 1.15 | 0.279 | 0.279 | 1.14 | 0.244 | <10% |
| modulation/oscillator/pitch | 2.22 | 1.45 | 1.52 | 2.21 | 0.671 | <10% |
| modulation/oscillator/detune | 2.18 | 1.46 | 1.51 | 2.18 | 0.682 | <10% |
| modulation/noise/constant | 0.306 | 0.305 | 0.306 | 0.306 | 0.998 |  |
| modulation/noise/level | 0.508 | 0.507 | 0.507 | 0.507 | 1.000 |  |
| modulation/geiger/constant | 0.840 | 0.868 | 0.847 | 0.841 | 1.020 |  |
| modulation/geiger/rate | 1.64 | 1.76 | 1.64 | 1.64 | 1.033 |  |
| modulation/geiger/decay | 1.01 | 1.03 | 1.01 | 1.01 | 1.007 |  |
| modulation/geiger/spread | 1.61 | 1.71 | 1.61 | 1.63 | 1.023 |  |
| modulation/geiger/gate | 1.69 | 1.78 | 1.72 | 1.69 | 1.035 |  |
| modulation/sampler/constant | 1.61 | 1.63 | 1.62 | 1.61 | 1.007 |  |
| modulation/sampler/pitch | 4.02 | 4.23 | 3.99 | 4.01 | 1.024 |  |
| modulation/sampler/root | 4.18 | 4.49 | 3.99 | 3.99 | 1.039 |  |
| modulation/sampler/start | 3.05 | 3.07 | 3.03 | 3.04 | 1.002 |  |
| modulation/sampler/tune | 4.26 | 4.21 | 4.23 | 4.23 | 0.994 |  |
| modulation/envelope/constant | 0.242 | 0.337 | 0.332 | 0.242 | 1.384 | >10% |
| modulation/envelope/attack | 0.521 | 0.878 | 0.884 | 0.521 | 1.692 | >10% |
| modulation/envelope/decay | 0.520 | 0.883 | 0.882 | 0.520 | 1.697 | >10% |
| modulation/envelope/sustain | 0.521 | 0.882 | 0.881 | 0.522 | 1.690 | >10% |
| modulation/envelope/release | 0.524 | 0.890 | 0.886 | 0.523 | 1.697 | >10% |
| modulation/gain/constant | 0.121 | 0.121 | 0.121 | 0.121 | 1.003 |  |
| modulation/gain/gain | 0.234 | 0.233 | 0.232 | 0.232 | 0.997 |  |
| modulation/filter/constant | 0.479 | 0.609 | 0.606 | 0.480 | 1.268 | >10% |
| modulation/filter/cutoff | 0.725 | 0.949 | 0.950 | 0.727 | 1.308 | >10% |
| modulation/filter/keyTrack | 0.787 | 1.34 | 1.34 | 0.785 | 1.707 | >10% |
| modulation/filter/gain | 0.722 | 0.629 | 0.625 | 0.723 | 0.868 | <10% |
| modulation/comb/constant | 1.07 | 1.08 | 1.07 | 1.07 | 1.002 |  |
| modulation/comb/pitch | 3.77 | 8.23 | 7.85 | 3.77 | 2.133 | >10% |
| modulation/comb/transpose | 3.79 | 8.20 | 7.87 | 3.79 | 2.119 | >10% |
| modulation/comb/feedback | 1.91 | 3.70 | 3.66 | 1.91 | 1.926 | >10% |
| modulation/comb/damping | 1.91 | 4.95 | 4.93 | 1.90 | 2.589 | >10% |
| modulation/comb/mix | 1.91 | 2.17 | 2.16 | 1.90 | 1.138 | >10% |
| modulation/lfo/constant | 2.55 | 2.73 | 2.74 | 2.56 | 1.070 |  |
| modulation/lfo/rate | 2.96 | 3.17 | 3.22 | 2.98 | 1.075 |  |
| modulation/lfo/depth | 3.07 | 3.21 | 3.24 | 3.09 | 1.047 |  |
| modulation/perlin/constant | 2.20 | 2.19 | 2.20 | 2.20 | 1.000 |  |
| modulation/perlin/rate | 4.00 | 4.02 | 4.00 | 4.00 | 1.002 |  |
| modulation/perlin/octaves | 4.02 | 4.10 | 4.02 | 4.02 | 1.011 |  |
| modulation/perlin/persistence | 4.00 | 4.00 | 4.00 | 4.01 | 0.997 |  |
| modulation/perlin/depth | 3.99 | 4.01 | 4.02 | 4.00 | 1.004 |  |
| modulation/perlin/seed | 3.50 | 3.51 | 3.51 | 3.53 | 0.999 |  |
| modulation/random/constant | 0.291 | 0.292 | 0.292 | 0.303 | 0.982 |  |
| modulation/random/min | 0.719 | 0.725 | 0.720 | 0.719 | 1.005 |  |
| modulation/random/max | 0.734 | 0.734 | 0.752 | 0.736 | 1.011 |  |
| modulation/random/step | 0.777 | 0.780 | 0.779 | 0.779 | 1.002 |  |
| modulation/delay/constant | 1.10 | 3.20 | 3.19 | 1.08 | 2.925 | >10% |
| modulation/delay/time | 2.80 | 4.77 | 4.75 | 2.82 | 1.697 | >10% |
| modulation/delay/feedback | 2.08 | 3.93 | 3.90 | 2.07 | 1.886 | >10% |
| modulation/delay/mix | 2.07 | 3.94 | 3.91 | 2.07 | 1.892 | >10% |
| modulation/delay/spread | 2.16 | 4.00 | 3.99 | 2.18 | 1.841 | >10% |
| modulation/reverb/constant | 4.24 | 4.24 | 4.23 | 4.25 | 0.997 |  |
| modulation/reverb/size | 4.74 | 4.75 | 4.72 | 4.76 | 0.997 |  |
| modulation/reverb/damping | 4.73 | 4.78 | 4.71 | 4.75 | 1.000 |  |
| modulation/reverb/predelay | 4.96 | 5.04 | 5.01 | 4.95 | 1.014 |  |
| modulation/reverb/mix | 4.82 | 4.74 | 4.72 | 4.75 | 0.989 |  |
| modulation/compressor/constant | 3.89 | 3.90 | 3.89 | 3.90 | 0.999 |  |
| modulation/compressor/threshold | 6.18 | 6.19 | 6.18 | 6.21 | 0.998 |  |
| modulation/compressor/ratio | 5.93 | 5.93 | 5.92 | 5.95 | 0.997 |  |
| modulation/compressor/attack | 4.08 | 4.07 | 4.07 | 4.09 | 0.997 |  |
| modulation/compressor/release | 4.12 | 4.11 | 4.12 | 4.12 | 0.999 |  |
| modulation/compressor/knee | 6.07 | 6.05 | 6.04 | 6.07 | 0.996 |  |
| modulation/compressor/makeup | 5.89 | 5.89 | 5.89 | 5.92 | 0.997 |  |
| modulation/compressor/mix | 5.95 | 5.95 | 5.93 | 5.96 | 0.998 |  |
| modulation/eq/constant | 0.516 | 0.517 | 0.514 | 0.515 | 1.000 |  |
| modulation/eq/lowFreq | 1.14 | 1.16 | 1.15 | 1.14 | 1.014 |  |
| modulation/eq/lowGain | 1.29 | 1.34 | 1.33 | 1.29 | 1.037 |  |
| modulation/eq/midFreq | 1.14 | 1.21 | 1.15 | 1.15 | 1.032 |  |
| modulation/eq/midGain | 1.24 | 1.32 | 1.32 | 1.24 | 1.066 |  |
| modulation/eq/midQ | 1.14 | 1.16 | 1.15 | 1.15 | 1.008 |  |
| modulation/eq/highFreq | 1.19 | 1.19 | 1.18 | 1.19 | 0.997 |  |
| modulation/eq/highGain | 1.24 | 1.34 | 1.34 | 1.25 | 1.076 |  |
| modulation/pan/constant | 0.144 | 0.144 | 0.144 | 0.144 | 1.000 |  |
| modulation/pan/pan | 0.325 | 0.323 | 0.332 | 0.323 | 1.012 |  |
| modulation/width/constant | 0.178 | 0.177 | 0.178 | 0.178 | 0.997 |  |
| modulation/width/width | 0.305 | 0.304 | 0.304 | 0.305 | 0.997 |  |
| modulation/pingPong/constant | 2.32 | 4.94 | 5.01 | 2.34 | 2.132 | >10% |
| modulation/pingPong/time | 4.79 | 7.12 | 7.05 | 4.78 | 1.480 | >10% |
| modulation/pingPong/feedback | 3.24 | 5.60 | 5.61 | 3.24 | 1.731 | >10% |
| modulation/pingPong/mix | 3.24 | 5.56 | 5.58 | 3.23 | 1.721 | >10% |
| modulation/send/constant | 0.050 | 0.047 | 0.047 | 0.050 | 0.943 |  |
| modulation/send/amount | 0.344 | 0.346 | 0.343 | 0.345 | 1.000 |  |
| modulation/control/constant | 0.072 | 0.072 | 0.072 | 0.073 | 0.995 |  |
| modulation/control/value | 0.805 | 0.807 | 0.818 | 0.807 | 1.008 |  |
| modulation/control/min | 0.806 | 0.804 | 0.808 | 0.808 | 0.999 |  |
| modulation/control/max | 0.809 | 0.813 | 0.805 | 0.805 | 1.002 |  |
| modulation/control/step | 0.937 | 0.941 | 0.920 | 0.929 | 0.998 |  |
| modulation/control/default | 0.804 | 0.802 | 0.802 | 0.803 | 0.998 |  |
| modulation/xyPad/constant | 0.139 | 0.138 | 0.138 | 0.141 | 0.986 |  |
| modulation/xyPad/x | 1.02 | 1.02 | 1.02 | 1.02 | 0.995 |  |
| modulation/xyPad/xMin | 1.03 | 1.02 | 1.02 | 1.02 | 0.993 |  |
| modulation/xyPad/xMax | 1.02 | 1.02 | 1.01 | 1.02 | 1.001 |  |
| modulation/xyPad/xStep | 1.21 | 1.23 | 1.20 | 1.20 | 1.010 |  |
| modulation/xyPad/xDefault | 1.02 | 1.01 | 1.01 | 1.01 | 0.994 |  |
| modulation/xyPad/y | 1.02 | 1.02 | 1.01 | 1.02 | 0.997 |  |
| modulation/xyPad/yMin | 1.02 | 1.02 | 1.01 | 1.02 | 0.998 |  |
| modulation/xyPad/yMax | 1.02 | 1.02 | 1.02 | 1.02 | 1.003 |  |
| modulation/xyPad/yStep | 1.16 | 1.17 | 1.14 | 1.14 | 1.006 |  |
| modulation/xyPad/yDefault | 1.02 | 1.01 | 1.01 | 1.01 | 0.995 |  |
| modulation/switch/constant | 0.047 | 0.047 | 0.047 | 0.047 | 0.992 |  |
| modulation/switch/offValue | 1.30 | 1.30 | 1.30 | 1.30 | 1.001 |  |
| modulation/switch/onValue | 1.30 | 1.31 | 1.31 | 1.30 | 1.003 |  |
| modulation/switch/pulse | 1.31 | 1.31 | 1.31 | 1.31 | 1.000 |  |
| modulation/selector/constant | 0.041 | 0.044 | 0.042 | 0.042 | 1.030 |  |
| modulation/selector/index | 0.762 | 0.765 | 0.769 | 0.771 | 1.000 |  |
| modulation/selector/count | 0.783 | 0.785 | 0.774 | 0.776 | 1.000 |  |
| modulation/led/constant | 0.012 | 0.013 | 0.012 | 0.013 | 0.999 |  |
| modulation/led/threshold | 0.016 | 0.016 | 0.016 | 0.016 | 1.004 |  |
| modulation/led/low | 0.016 | 0.016 | 0.016 | 0.016 | 1.002 |  |
| modulation/led/high | 0.016 | 0.016 | 0.016 | 0.016 | 0.987 |  |
| modulation/display/constant | 0.013 | 0.012 | 0.012 | 0.013 | 0.985 |  |
| modulation/display/decimals | 0.016 | 0.016 | 0.016 | 0.017 | 0.945 |  |
| modulation/bar/constant | 0.013 | 0.012 | 0.013 | 0.013 | 0.995 |  |
| modulation/bar/min | 0.016 | 0.016 | 0.016 | 0.016 | 0.997 |  |
| modulation/bar/max | 0.016 | 0.016 | 0.016 | 0.016 | 0.996 |  |
| modulation/add/constant | 0.359 | 0.357 | 0.355 | 0.364 | 0.986 |  |
| modulation/add/a | 0.464 | 0.462 | 0.464 | 0.465 | 0.998 |  |
| modulation/add/b | 0.464 | 0.464 | 0.466 | 0.466 | 1.000 |  |
| modulation/multiply/constant | 0.357 | 0.356 | 0.357 | 0.356 | 1.000 |  |
| modulation/multiply/a | 0.464 | 0.463 | 0.463 | 0.464 | 0.998 |  |
| modulation/multiply/b | 0.463 | 0.463 | 0.464 | 0.467 | 0.996 |  |
| modulation/invert/constant | 0.275 | 0.275 | 0.276 | 0.275 | 1.001 |  |
| modulation/invert/in | 0.346 | 0.347 | 0.346 | 0.346 | 1.001 |  |
| modulation/min/constant | 0.357 | 0.356 | 0.357 | 0.356 | 0.999 |  |
| modulation/min/a | 0.464 | 0.462 | 0.463 | 0.465 | 0.996 |  |
| modulation/min/b | 0.467 | 0.463 | 0.465 | 0.465 | 0.996 |  |
| modulation/max/constant | 0.357 | 0.361 | 0.357 | 0.357 | 1.006 |  |
| modulation/max/a | 0.465 | 0.462 | 0.465 | 0.465 | 0.997 |  |
| modulation/max/b | 0.464 | 0.463 | 0.464 | 0.466 | 0.997 |  |
| modulation/clamp/constant | 0.285 | 0.286 | 0.287 | 0.286 | 1.004 |  |
| modulation/clamp/in | 0.360 | 0.358 | 0.358 | 0.360 | 0.994 |  |
| modulation/clamp/min | 3.66 | 3.76 | 3.79 | 3.78 | 1.013 |  |
| modulation/clamp/max | 3.78 | 3.86 | 3.93 | 3.90 | 1.015 |  |
| modulation/mapRange/constant | 0.509 | 0.513 | 0.506 | 0.504 | 1.006 |  |
| modulation/mapRange/in | 0.574 | 0.574 | 0.576 | 0.580 | 0.997 |  |
| modulation/mapRange/inMin | 4.16 | 4.09 | 4.13 | 4.22 | 0.981 |  |
| modulation/mapRange/inMax | 4.15 | 4.15 | 4.15 | 4.19 | 0.996 |  |
| modulation/mapRange/outMin | 4.32 | 4.31 | 4.35 | 4.39 | 0.994 |  |
| modulation/mapRange/outMax | 4.45 | 4.46 | 4.51 | 4.56 | 0.996 |  |
| modulation/quantize/constant | 0.501 | 0.501 | 0.447 | 0.504 | 0.942 |  |
| modulation/quantize/in | 0.517 | 0.547 | 0.511 | 0.529 | 1.012 |  |
| modulation/quantize/step | 4.94 | 5.00 | 4.92 | 4.91 | 1.007 |  |
| modulation/quantize/offset | 4.89 | 4.88 | 4.85 | 4.90 | 0.993 |  |
| modulation/smooth/constant | 0.611 | 0.612 | 0.612 | 0.613 | 1.001 |  |
| modulation/smooth/in | 0.685 | 0.685 | 0.686 | 0.685 | 1.000 |  |
| modulation/smooth/time | 0.975 | 0.972 | 0.979 | 0.984 | 0.997 |  |
| modulation/smooth/rate | 5.06 | 5.08 | 5.08 | 5.04 | 1.006 |  |
| modulation/mix/constant | 0.437 | 0.436 | 0.436 | 0.438 | 0.998 |  |
| modulation/mix/a | 0.581 | 0.580 | 0.579 | 0.581 | 0.997 |  |
| modulation/mix/b | 0.581 | 0.579 | 0.580 | 0.581 | 0.998 |  |
| modulation/mix/t | 0.581 | 0.580 | 0.580 | 0.581 | 0.998 |  |
| modulation/compare/constant | 0.711 | 0.710 | 0.711 | 0.710 | 1.000 |  |
| modulation/compare/a | 0.820 | 0.821 | 0.818 | 0.823 | 0.997 |  |
| modulation/compare/b | 0.818 | 0.819 | 0.819 | 0.821 | 0.999 |  |
| modulation/midiToHz/constant | 0.911 | 0.910 | 0.913 | 0.917 | 0.997 |  |
| modulation/midiToHz/note | 0.983 | 0.982 | 0.986 | 0.988 | 0.998 |  |
| modulation/midiToHz/tuning | 4.77 | 4.79 | 4.76 | 4.77 | 1.001 |  |
| modulation/hzToMidi/constant | 1.02 | 1.02 | 1.02 | 1.02 | 0.998 |  |
| modulation/hzToMidi/hz | 1.08 | 1.08 | 1.08 | 1.08 | 1.000 |  |
| modulation/hzToMidi/tuning | 6.29 | 6.35 | 6.26 | 6.23 | 1.006 |  |
| modulation/subtract/constant | 0.356 | 0.356 | 0.356 | 0.357 | 0.998 |  |
| modulation/subtract/a | 0.466 | 0.464 | 0.463 | 0.466 | 0.995 |  |
| modulation/subtract/b | 0.465 | 0.463 | 0.463 | 0.467 | 0.994 |  |
| modulation/divide/constant | 0.441 | 0.440 | 0.439 | 0.441 | 0.996 |  |
| modulation/divide/a | 0.549 | 0.550 | 0.548 | 0.550 | 1.000 |  |
| modulation/divide/b | 0.550 | 0.548 | 0.548 | 0.552 | 0.996 |  |
| modulation/abs/constant | 0.275 | 0.275 | 0.276 | 0.275 | 1.002 |  |
| modulation/abs/in | 0.348 | 0.346 | 0.348 | 0.348 | 0.997 |  |
| modulation/constant/constant | 0.051 | 0.051 | 0.053 | 0.051 | 1.015 |  |
| modulation/constant/value | 3.40 | 3.36 | 3.39 | 3.40 | 0.993 |  |
| modulation/semitonesToRatio/constant | 1.46 | 1.47 | 1.46 | 1.46 | 1.006 |  |
| modulation/semitonesToRatio/st | 1.53 | 1.54 | 1.53 | 1.53 | 1.003 |  |
| modulation/ratioToSemitones/constant | 0.954 | 0.952 | 0.951 | 0.953 | 0.998 |  |
| modulation/ratioToSemitones/ratio | 1.02 | 1.02 | 1.02 | 1.03 | 0.997 |  |
| modulation/dbToGain/constant | 1.71 | 1.71 | 1.73 | 1.71 | 1.005 |  |
| modulation/dbToGain/db | 1.79 | 1.77 | 1.80 | 1.78 | 1.004 |  |
| modulation/gainToDb/constant | 1.55 | 1.55 | 1.55 | 1.55 | 1.001 |  |
| modulation/gainToDb/gain | 1.61 | 1.62 | 1.62 | 1.62 | 1.000 |  |
| modulation/hzToMs/constant | 0.482 | 0.489 | 0.488 | 0.514 | 0.981 |  |
| modulation/hzToMs/hz | 0.554 | 0.558 | 0.547 | 0.581 | 0.974 |  |
| modulation/msToHz/constant | 0.476 | 0.490 | 0.481 | 0.483 | 1.013 |  |
| modulation/msToHz/ms | 0.547 | 0.558 | 0.547 | 0.553 | 1.005 |  |
| modulation/sampleHold/constant | 0.625 | 0.627 | 0.626 | 0.627 | 1.000 |  |
| modulation/sampleHold/in | 0.733 | 0.733 | 0.735 | 0.736 | 0.999 |  |
| modulation/sampleHold/trigger | 0.733 | 0.734 | 0.736 | 0.736 | 1.001 |  |
| modulation/schmitt/constant | 0.903 | 0.917 | 0.905 | 0.908 | 1.006 |  |
| modulation/schmitt/in | 1.01 | 1.01 | 1.02 | 1.02 | 1.002 |  |
| modulation/schmitt/high | 1.00 | 1.01 | 0.994 | 1.01 | 0.998 |  |
| modulation/schmitt/low | 0.991 | 1.05 | 0.993 | 1.00 | 1.028 |  |
| modulation/edge/constant | 0.453 | 0.453 | 0.453 | 0.453 | 1.001 |  |
| modulation/edge/in | 0.521 | 0.522 | 0.522 | 0.526 | 0.997 |  |
| modulation/edge/pulse | 4.14 | 4.16 | 4.14 | 4.20 | 0.995 |  |
| modulation/flipFlop/constant | 0.838 | 0.839 | 0.837 | 0.838 | 1.000 |  |
| modulation/flipFlop/trigger | 0.947 | 0.947 | 0.948 | 0.949 | 1.000 |  |
| modulation/flipFlop/reset | 0.946 | 0.947 | 0.947 | 0.948 | 1.000 |  |
| modulation/counter/constant | 0.818 | 0.818 | 0.820 | 0.819 | 1.001 |  |
| modulation/counter/trigger | 0.947 | 0.929 | 0.929 | 0.935 | 0.987 |  |
| modulation/counter/reset | 0.945 | 0.929 | 0.930 | 0.931 | 0.991 |  |
| modulation/counter/limit | 4.07 | 4.03 | 4.00 | 4.01 | 0.994 |  |
| modulation/clock/constant | 0.476 | 0.477 | 0.473 | 0.474 | 1.000 |  |
| modulation/clock/reset | 0.549 | 0.551 | 0.547 | 0.547 | 1.002 |  |
| modulation/clock/rate | 4.10 | 4.06 | 4.09 | 4.09 | 0.996 |  |
| modulation/clock/width | 4.33 | 4.29 | 4.30 | 4.32 | 0.993 |  |
| modulation/divider/constant | 0.832 | 0.842 | 0.831 | 0.832 | 1.006 |  |
| modulation/divider/in | 0.938 | 0.943 | 0.938 | 0.940 | 1.002 |  |
| modulation/divider/reset | 0.937 | 0.942 | 0.940 | 0.939 | 1.003 |  |
| modulation/divider/by | 3.99 | 3.99 | 3.97 | 3.98 | 0.999 |  |
| modulation/controlDelay/constant | 0.878 | 0.879 | 0.878 | 0.886 | 0.996 |  |
| modulation/controlDelay/in | 0.952 | 0.953 | 0.952 | 0.960 | 0.996 |  |
| modulation/controlDelay/time | 4.74 | 4.73 | 4.76 | 4.80 | 0.994 |  |
| modulation/follower/constant | 0.530 | 0.531 | 0.531 | 0.533 | 0.999 |  |
| modulation/follower/attack | 0.810 | 0.811 | 0.811 | 0.813 | 0.999 |  |
| modulation/follower/release | 0.845 | 0.846 | 0.843 | 0.845 | 0.999 |  |
| modulation/level/constant | 1.78 | 1.78 | 1.78 | 1.79 | 1.000 |  |
| modulation/level/time | 1.97 | 1.98 | 1.98 | 2.02 | 0.994 |  |
| modulation/pitch/constant | 11.32 | 11.32 | 11.33 | 11.32 | 1.001 |  |
| modulation/pitch/low | 11.02 | 11.01 | 10.99 | 11.01 | 0.999 |  |
| modulation/pitch/high | 11.91 | 11.91 | 11.93 | 11.92 | 1.000 |  |
| modulation/pitch/threshold | 11.89 | 11.92 | 11.92 | 11.92 | 1.001 |  |
| modulation/audioSelector/constant | 0.109 | 0.107 | 0.109 | 0.108 | 0.997 |  |
| modulation/audioSelector/index | 0.116 | 0.116 | 0.115 | 0.116 | 0.993 |  |
| modulation/audioSelector/fade | 0.110 | 0.110 | 0.111 | 0.110 | 1.002 |  |
| modulation/audioRouter/constant | 0.098 | 0.099 | 0.099 | 0.098 | 1.005 |  |
| modulation/audioRouter/index | 0.107 | 0.106 | 0.107 | 0.107 | 0.996 |  |
| modulation/audioRouter/fade | 0.102 | 0.101 | 0.102 | 0.101 | 1.002 |  |
| modulation/crossfader/constant | 0.128 | 0.128 | 0.129 | 0.128 | 0.999 |  |
| modulation/crossfader/position | 0.925 | 0.921 | 0.925 | 0.927 | 0.997 |  |
| modulation/audioSwitch/constant | 0.097 | 0.098 | 0.098 | 0.098 | 1.002 |  |
| modulation/audioSwitch/on | 0.101 | 0.101 | 0.101 | 0.100 | 1.000 |  |
| modulation/audioSwitch/fade | 0.099 | 0.099 | 0.100 | 0.100 | 1.003 |  |
| modulation/add/unwired | 0.051 | 0.051 | 0.051 | 0.051 | 0.998 |  |
| modulation/add/a/unwired | 0.537 | 0.535 | 0.537 | 0.546 | 0.990 |  |
| modulation/add/b/unwired | 0.538 | 0.538 | 0.537 | 0.538 | 0.999 |  |
| modulation/multiply/unwired | 0.050 | 0.051 | 0.051 | 0.050 | 1.008 |  |
| modulation/multiply/a/unwired | 0.536 | 0.536 | 0.537 | 0.541 | 0.996 |  |
| modulation/multiply/b/unwired | 0.537 | 0.536 | 0.537 | 0.538 | 0.998 |  |
| modulation/invert/unwired | 0.070 | 0.070 | 0.070 | 0.071 | 0.996 |  |
| modulation/invert/in/unwired | 0.442 | 0.441 | 0.442 | 0.444 | 0.996 |  |
| modulation/min/unwired | 0.051 | 0.052 | 0.051 | 0.051 | 1.016 |  |
| modulation/min/a/unwired | 0.545 | 0.534 | 0.535 | 0.537 | 0.989 |  |
| modulation/min/b/unwired | 0.535 | 0.535 | 0.535 | 0.538 | 0.998 |  |
| modulation/max/unwired | 0.051 | 0.051 | 0.052 | 0.051 | 1.012 |  |
| modulation/max/a/unwired | 0.533 | 0.534 | 0.534 | 0.535 | 1.000 |  |
| modulation/max/b/unwired | 0.535 | 0.539 | 0.536 | 0.536 | 1.003 |  |
| modulation/clamp/unwired | 0.060 | 0.059 | 0.061 | 0.060 | 1.002 |  |
| modulation/clamp/in/unwired | 0.451 | 0.451 | 0.452 | 0.453 | 0.999 |  |
| modulation/mapRange/unwired | 0.075 | 0.081 | 0.079 | 0.078 | 1.041 |  |
| modulation/mapRange/in/unwired | 0.676 | 0.672 | 0.674 | 0.675 | 0.996 |  |
| modulation/quantize/unwired | 0.064 | 0.064 | 0.065 | 0.065 | 1.001 |  |
| modulation/quantize/in/unwired | 0.502 | 0.502 | 0.503 | 0.504 | 0.999 |  |
| modulation/smooth/unwired | 0.588 | 0.588 | 0.588 | 0.589 | 1.000 |  |
| modulation/smooth/in/unwired | 0.781 | 0.781 | 0.781 | 0.781 | 1.000 |  |
| modulation/mix/unwired | 0.079 | 0.079 | 0.079 | 0.080 | 0.992 |  |
| modulation/mix/a/unwired | 0.631 | 0.630 | 0.631 | 0.635 | 0.996 |  |
| modulation/mix/b/unwired | 0.632 | 0.632 | 0.632 | 0.633 | 0.999 |  |
| modulation/mix/t/unwired | 0.631 | 0.631 | 0.630 | 0.631 | 0.998 |  |
| modulation/compare/unwired | 0.051 | 0.051 | 0.051 | 0.051 | 0.997 |  |
| modulation/compare/a/unwired | 0.552 | 0.553 | 0.552 | 0.554 | 1.000 |  |
| modulation/compare/b/unwired | 0.554 | 0.554 | 0.554 | 0.555 | 0.999 |  |
| modulation/midiToHz/unwired | 0.058 | 0.060 | 0.060 | 0.058 | 1.031 |  |
| modulation/midiToHz/note/unwired | 1.00 | 0.999 | 1.00 | 1.00 | 0.997 |  |
| modulation/hzToMidi/unwired | 0.061 | 0.062 | 0.058 | 0.062 | 0.990 |  |
| modulation/hzToMidi/hz/unwired | 1.19 | 1.19 | 1.19 | 1.20 | 0.998 |  |
| modulation/subtract/unwired | 0.051 | 0.051 | 0.051 | 0.051 | 1.013 |  |
| modulation/subtract/a/unwired | 0.538 | 0.537 | 0.540 | 0.538 | 1.001 |  |
| modulation/subtract/b/unwired | 0.539 | 0.538 | 0.538 | 0.539 | 0.998 |  |
| modulation/divide/unwired | 0.054 | 0.054 | 0.054 | 0.056 | 0.993 |  |
| modulation/divide/a/unwired | 0.622 | 0.621 | 0.621 | 0.628 | 0.994 |  |
| modulation/divide/b/unwired | 0.622 | 0.622 | 0.623 | 0.626 | 0.997 |  |
| modulation/abs/unwired | 0.047 | 0.047 | 0.047 | 0.047 | 0.996 |  |
| modulation/abs/in/unwired | 0.442 | 0.442 | 0.442 | 0.443 | 0.999 |  |
| modulation/semitonesToRatio/unwired | 0.054 | 0.054 | 0.053 | 0.054 | 0.990 |  |
| modulation/semitonesToRatio/st/unwired | 0.973 | 0.974 | 0.974 | 0.982 | 0.997 |  |
| modulation/ratioToSemitones/unwired | 0.052 | 0.052 | 0.052 | 0.052 | 0.996 |  |
| modulation/ratioToSemitones/ratio/unwired | 1.08 | 1.08 | 1.08 | 1.09 | 0.999 |  |
| modulation/dbToGain/unwired | 0.052 | 0.053 | 0.052 | 0.054 | 0.990 |  |
| modulation/dbToGain/db/unwired | 1.38 | 1.40 | 1.38 | 1.38 | 1.006 |  |
| modulation/gainToDb/unwired | 0.052 | 0.052 | 0.052 | 0.052 | 1.004 |  |
| modulation/gainToDb/gain/unwired | 1.39 | 1.40 | 1.40 | 1.40 | 1.001 |  |
| modulation/hzToMs/unwired | 0.052 | 0.051 | 0.051 | 0.051 | 0.980 |  |
| modulation/hzToMs/hz/unwired | 0.463 | 0.464 | 0.464 | 0.465 | 1.001 |  |
| modulation/msToHz/unwired | 0.052 | 0.052 | 0.051 | 0.051 | 0.996 |  |
| modulation/msToHz/ms/unwired | 0.464 | 0.464 | 0.466 | 0.466 | 1.000 |  |
| modulation/sampleHold/unwired | 0.548 | 0.549 | 0.547 | 0.548 | 1.000 |  |
| modulation/sampleHold/in/unwired | 0.773 | 0.775 | 0.775 | 0.775 | 1.001 |  |
| modulation/sampleHold/trigger/unwired | 0.805 | 0.806 | 0.804 | 0.804 | 1.000 |  |
| modulation/schmitt/unwired | 0.441 | 0.440 | 0.440 | 0.442 | 0.997 |  |
| modulation/schmitt/in/unwired | 0.699 | 0.700 | 0.699 | 0.700 | 1.000 |  |
| modulation/schmitt/high/unwired | 0.698 | 0.702 | 0.698 | 0.699 | 1.002 |  |
| modulation/schmitt/low/unwired | 0.699 | 0.698 | 0.700 | 0.698 | 1.001 |  |
| modulation/edge/unwired | 0.431 | 0.431 | 0.431 | 0.432 | 1.000 |  |
| modulation/edge/in/unwired | 0.618 | 0.618 | 0.617 | 0.620 | 0.997 |  |
| modulation/flipFlop/unwired | 0.719 | 0.720 | 0.719 | 0.720 | 1.000 |  |
| modulation/flipFlop/trigger/unwired | 0.986 | 0.987 | 0.988 | 0.987 | 1.001 |  |
| modulation/flipFlop/reset/unwired | 0.976 | 0.979 | 0.977 | 0.974 | 1.003 |  |
| modulation/counter/unwired | 0.708 | 0.712 | 0.708 | 0.708 | 1.003 |  |
| modulation/counter/trigger/unwired | 0.971 | 0.971 | 0.970 | 0.971 | 1.000 |  |
| modulation/counter/reset/unwired | 0.966 | 0.970 | 0.966 | 0.966 | 1.002 |  |
| modulation/clock/unwired | 0.418 | 0.428 | 0.418 | 0.419 | 1.011 |  |
| modulation/clock/reset/unwired | 0.642 | 0.645 | 0.643 | 0.645 | 1.001 |  |
| modulation/divider/unwired | 0.690 | 0.705 | 0.690 | 0.694 | 1.008 |  |
| modulation/divider/in/unwired | 0.978 | 0.979 | 0.977 | 0.985 | 0.997 |  |
| modulation/divider/reset/unwired | 0.946 | 0.950 | 0.947 | 0.949 | 1.001 |  |
| modulation/controlDelay/unwired | 0.861 | 0.854 | 0.853 | 0.856 | 0.994 |  |
| modulation/controlDelay/in/unwired | 1.05 | 1.05 | 1.05 | 1.05 | 0.999 |  |
| automation/empty-graph | 0.829 | 0.832 | 0.826 | 0.833 | 0.998 |  |
| automation/gain/constant | 0.958 | 0.960 | 0.959 | 0.960 | 1.000 |  |
| automation/gain/automated | 1.20 | 1.21 | 1.21 | 1.21 | 1.006 |  |
| automation/filter/constant | 1.33 | 1.46 | 1.45 | 1.33 | 1.094 |  |
| automation/filter/automated | 1.75 | 1.91 | 1.92 | 1.75 | 1.096 |  |
| automation/oscillator/constant | 1.97 | 1.09 | 1.09 | 1.99 | 0.550 | <10% |
| automation/oscillator/automated | 3.20 | 2.42 | 2.43 | 3.24 | 0.752 | <10% |
| automation/lfo/constant | 3.24 | 3.40 | 3.40 | 3.24 | 1.049 |  |
| automation/lfo/automated | 3.90 | 4.08 | 4.08 | 3.94 | 1.040 |  |
| route/gain/gain/constant | 1.14 | 1.13 | 1.13 | 1.14 | 0.993 |  |
| route/gain/gain | 3.91 | 4.06 | 4.05 | 3.89 | 1.038 |  |
| route/filter/cutoff/constant | 1.54 | 1.67 | 1.67 | 1.54 | 1.080 |  |
| route/filter/cutoff | 4.72 | 5.03 | 5.03 | 4.68 | 1.070 |  |
| route/oscillator/pitch/constant | 2.13 | 1.26 | 1.25 | 2.12 | 0.590 | <10% |
| route/oscillator/pitch | 5.89 | 5.24 | 5.24 | 5.86 | 0.893 | <10% |
| route/oscillator/detune/constant | 2.13 | 1.26 | 1.25 | 2.12 | 0.591 | <10% |
| route/oscillator/detune | 5.85 | 5.26 | 5.25 | 5.82 | 0.900 | <10% |
| route/sampler/pitch/constant | 2.69 | 2.72 | 2.72 | 2.72 | 1.006 |  |
| route/sampler/pitch | 7.99 | 7.94 | 8.20 | 8.12 | 1.002 |  |
| route/comb/pitch/constant | 2.06 | 2.10 | 2.11 | 2.08 | 1.017 |  |
| route/comb/pitch | 7.43 | 11.75 | 11.68 | 7.42 | 1.577 | >10% |

Only in A (1):

| row | 1-A | 4-A |
|---|---:|---:|
| modulation/filter/resonance | 0.723 | 0.726 |

Only in B (15):

| row | 2-B | 3-B |
|---|---:|---:|
| modulation/oscillator/width | 0.927 | 0.924 |
| modulation/oscillator/phase | 0.867 | 0.866 |
| modulation/envelope/delay | 0.934 | 0.934 |
| modulation/envelope/hold | 0.980 | 0.978 |
| modulation/envelope/attackCurve | 0.865 | 0.868 |
| modulation/envelope/decayCurve | 0.925 | 0.912 |
| modulation/envelope/releaseCurve | 0.907 | 0.909 |
| modulation/envelope/velocity | 1.03 | 1.03 |
| modulation/filter/res | 1.78 | 1.80 |
| modulation/filter/drive | 6.11 | 6.06 |
| modulation/comb/position | 5.16 | 5.19 |
| modulation/lfo/phase | 3.22 | 3.24 |
| modulation/lfo/fade | 3.44 | 3.49 |
| route/oscillator/width/constant | 1.57 | 1.56 |
| route/oscillator/width | 5.80 | 5.80 |

## alloc

* 1-A: load 3.6/4.1/4.1 → 3.3/4.0/4.1
* 2-B: load 2.4/3.3/3.7 → 3.4/3.4/3.7
* 3-B: load 2.7/3.1/3.5 → 3.7/3.4/3.5
* 4-A: load 2.5/2.9/3.2 → 2.9/3.0/3.2

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| alloc/scene/low-light/7-drop | 0.661 | 4.74 | 0.594 | 0.661 | 4.032 |  |
| alloc/scene/steal | 0.837 | 1.10 | 0.837 | 0.837 | 1.159 |  |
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
| alloc/scene/arrangement | 2.29 | 1.58 | 2.34 | 2.29 | 0.853 |  |
| alloc/scene/session-audio | 1.15 | 0.000 | 0.000 | 1.15 | 0.000 | <10% |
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
| alloc/scene/sets | 0.000 | 4.27 | 4.27 | 0.000 | inf | >10% |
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
| alloc/scene/live-arp-held | 0.000 | 0.000 | 0.896 | 0.000 | inf |  |
| alloc/scene/switch | 1.49 | 0.000 | 0.000 | 1.49 | 0.000 | <10% |
| alloc/scene/switch-bypass | 0.000 | 0.000 | 1.06 | 0.000 | inf |  |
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
| alloc/scene/power | 1.64 | 1.79 | 1.79 | 1.64 | 1.088 |  |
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
