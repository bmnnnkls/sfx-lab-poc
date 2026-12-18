
## nodes

* 1-A: load 3.5/6.4/10.7 → 3.5/6.4/10.7
* 2-B: load 3.7/4.4/7.7 → 3.7/4.4/7.7
* 3-B: load 3.0/3.3/5.7 → 3.0/3.3/5.7
* 4-A: load 6.1/4.0/4.9 → 6.1/4.0/4.9

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| node/note | 0.255 | 0.273 | 0.276 | 0.262 | 1.061 |  |
| node/midiCC | 0.028 | 0.027 | 0.027 | 0.032 | 0.904 |  |
| node/oscillator | 1.21 | 0.289 | 0.289 | 1.23 | 0.237 | <10% |
| node/noise | 0.296 | 0.283 | 0.282 | 0.304 | 0.943 |  |
| node/geiger | 0.630 | 0.616 | 0.614 | 0.651 | 0.961 |  |
| node/sampler | 1.66 | 1.61 | 1.62 | 1.70 | 0.963 |  |
| node/sampler/stereo | 1.52 | 1.47 | 1.47 | 1.55 | 0.959 |  |
| node/tuning | 0.611 | 0.592 | 0.593 | 0.635 | 0.950 |  |
| node/envelope | 0.222 | 0.347 | 0.345 | 0.228 | 1.538 | >10% |
| node/gain | 0.122 | 0.119 | 0.119 | 0.127 | 0.955 |  |
| node/gain/stereo | 0.252 | 0.245 | 0.243 | 0.258 | 0.956 |  |
| node/filter | 0.491 | 0.609 | 0.610 | 0.510 | 1.219 | >10% |
| node/filter/stereo | 0.980 | 1.22 | 1.23 | 1.02 | 1.225 | >10% |
| node/comb | 1.09 | 1.12 | 1.11 | 1.16 | 0.991 |  |
| node/comb/stereo | 2.20 | 2.64 | 2.66 | 2.33 | 1.169 | >10% |
| node/lfo | 2.54 | 1.56 | 1.57 | 2.65 | 0.603 | <10% |
| node/perlin | 2.23 | 2.20 | 2.20 | 2.32 | 0.967 |  |
| node/random | 0.337 | 0.327 | 0.323 | 0.347 | 0.951 |  |
| node/delay | 1.35 | 1.33 | 1.33 | 1.38 | 0.977 |  |
| node/delay/stereo | 2.77 | 2.67 | 2.70 | 2.83 | 0.960 |  |
| node/reverb | 4.10 | 4.02 | 4.00 | 4.24 | 0.962 |  |
| node/reverb/stereo | 8.49 | 8.07 | 8.04 | 8.57 | 0.944 |  |
| node/compressor | 3.79 | 3.61 | 3.62 | 3.84 | 0.948 |  |
| node/compressor/stereo | 4.37 | 4.16 | 4.16 | 4.40 | 0.949 |  |
| node/eq | 0.545 | 0.520 | 0.519 | 0.544 | 0.955 |  |
| node/eq/stereo | 1.08 | 1.04 | 1.04 | 1.09 | 0.958 |  |
| node/output | 0.012 | 0.011 | 0.011 | 0.012 | 0.967 |  |
| node/trackIn | 0.114 | 0.110 | 0.110 | 0.117 | 0.957 |  |
| node/trackIn/stereo | 0.131 | 0.126 | 0.126 | 0.134 | 0.952 |  |
| node/trackOut | 0.012 | 0.011 | 0.011 | 0.012 | 0.958 |  |
| node/pan | 0.135 | 0.130 | 0.129 | 0.140 | 0.942 |  |
| node/width | 0.167 | 0.158 | 0.158 | 0.167 | 0.945 |  |
| node/pingPong | 2.36 | 2.26 | 2.29 | 2.34 | 0.967 |  |
| node/downmix | 0.102 | 0.096 | 0.097 | 0.103 | 0.938 |  |
| node/returnIn | 0.043 | 0.040 | 0.041 | 0.043 | 0.947 |  |
| node/masterIn | 0.043 | 0.040 | 0.041 | 0.043 | 0.939 |  |
| node/groupIn | 0.042 | 0.040 | 0.041 | 0.043 | 0.955 |  |
| node/send | 0.048 | 0.049 | 0.049 | 0.052 | 0.977 |  |
| node/trackAudio | 0.043 | 0.043 | 0.042 | 0.044 | 0.972 |  |
| node/control | 0.076 | 0.073 | 0.073 | 0.077 | 0.953 |  |
| node/xyPad | 0.142 | 0.136 | 0.136 | 0.143 | 0.956 |  |
| node/switch | 0.051 | 0.049 | 0.050 | 0.052 | 0.964 |  |
| node/selector | 0.044 | 0.042 | 0.043 | 0.047 | 0.933 |  |
| node/led | 0.012 | 0.012 | 0.012 | 0.013 | 0.952 |  |
| node/display | 0.012 | 0.012 | 0.012 | 0.012 | 0.963 |  |
| node/bar | 0.012 | 0.012 | 0.012 | 0.012 | 0.966 |  |
| node/add | 0.352 | 0.339 | 0.335 | 0.358 | 0.950 |  |
| node/multiply | 0.350 | 0.334 | 0.336 | 0.355 | 0.951 |  |
| node/invert | 0.285 | 0.271 | 0.272 | 0.287 | 0.949 |  |
| node/min | 0.352 | 0.335 | 0.336 | 0.355 | 0.949 |  |
| node/max | 0.353 | 0.338 | 0.335 | 0.356 | 0.949 |  |
| node/clamp | 0.297 | 0.283 | 0.283 | 0.302 | 0.945 |  |
| node/mapRange | 0.418 | 0.397 | 0.397 | 0.423 | 0.945 |  |
| node/quantize | 0.764 | 0.673 | 0.651 | 0.891 | 0.800 | <10% |
| node/smooth | 0.551 | 0.846 | 0.847 | 0.635 | 1.427 | >10% |
| node/mix | 0.424 | 0.401 | 0.401 | 0.424 | 0.945 |  |
| node/compare | 0.750 | 0.575 | 0.577 | 0.704 | 0.792 | <10% |
| node/midiToHz | 0.964 | 0.905 | 0.906 | 0.956 | 0.943 |  |
| node/hzToMidi | 1.03 | 0.998 | 0.994 | 1.03 | 0.963 |  |
| node/subtract | 0.358 | 0.336 | 0.337 | 0.356 | 0.942 |  |
| node/divide | 0.388 | 0.369 | 0.369 | 0.391 | 0.947 |  |
| node/abs | 0.287 | 0.271 | 0.272 | 0.289 | 0.942 |  |
| node/constant | 0.047 | 0.046 | 0.047 | 0.047 | 0.978 |  |
| node/semitonesToRatio | 1.48 | 1.42 | 1.41 | 1.49 | 0.955 |  |
| node/ratioToSemitones | 0.965 | 0.924 | 0.937 | 0.985 | 0.954 |  |
| node/dbToGain | 1.83 | 1.70 | 1.70 | 1.80 | 0.936 |  |
| node/gainToDb | 1.58 | 1.52 | 1.53 | 1.60 | 0.959 |  |
| node/hzToMs | 0.645 | 0.576 | 0.608 | 0.643 | 0.920 |  |
| node/msToHz | 0.646 | 0.612 | 0.611 | 0.647 | 0.946 |  |
| node/sampleHold | 0.511 | 0.490 | 0.486 | 0.517 | 0.951 |  |
| node/schmitt | 0.972 | 0.931 | 0.915 | 0.965 | 0.953 |  |
| node/edge | 0.451 | 0.434 | 0.434 | 0.460 | 0.953 |  |
| node/flipFlop | 0.595 | 0.576 | 0.567 | 0.600 | 0.956 |  |
| node/counter | 0.640 | 0.612 | 0.612 | 0.648 | 0.951 |  |
| node/clock | 0.421 | 0.403 | 0.403 | 0.428 | 0.949 |  |
| node/divider | 0.581 | 0.557 | 0.557 | 0.597 | 0.946 |  |
| node/controlDelay | 0.645 | 0.809 | 0.805 | 0.641 | 1.255 | >10% |
| node/follower | 0.545 | 0.529 | 0.533 | 0.854 | 0.759 |  |
| node/level | 1.60 | 1.56 | 1.57 | 1.65 | 0.962 |  |
| node/pitch | 11.47 | 10.96 | 11.00 | 11.66 | 0.949 |  |
| node/audioSelector | 0.111 | 0.107 | 0.107 | 0.112 | 0.957 |  |
| node/audioSelector/stereo | 0.220 | 0.216 | 0.216 | 0.229 | 0.961 |  |
| node/audioRouter | 0.102 | 0.096 | 0.098 | 0.103 | 0.945 |  |
| node/audioRouter/stereo | 0.212 | 0.197 | 0.198 | 0.209 | 0.940 |  |
| node/crossfader | 0.140 | 0.126 | 0.126 | 0.133 | 0.922 |  |
| node/crossfader/stereo | 0.273 | 0.258 | 0.256 | 0.271 | 0.944 |  |
| node/audioSwitch | 0.107 | 0.095 | 0.097 | 0.101 | 0.925 |  |
| node/audioSwitch/stereo | 0.215 | 0.195 | 0.195 | 0.207 | 0.926 |  |
| node/oscillator/fm | 1.35 | 0.960 | 0.964 | 1.29 | 0.727 | <10% |
| node/note/reads-pitch-gate-velocity | 0.074 | 0.073 | 0.073 | 0.073 | 0.992 |  |

Only in B (16):

| row | 2-B | 3-B |
|---|---:|---:|
| node/oscillator/pm | 1.15 | 1.15 |
| node/oscillator/sync | 1.04 | 1.05 |
| node/oscillator/high | 2.13 | 2.13 |
| node/filter/drive | 4.89 | 4.94 |
| node/filter/res | 2.44 | 2.44 |
| node/filter/high | 2.89 | 2.89 |
| node/envelope/curves=1 | 0.354 | 0.349 |
| node/envelope/curves=-1 | 0.336 | 0.333 |
| node/envelope/velocity-ramp | 0.904 | 0.911 |
| node/envelope/velocity-ramp/block | 0.276 | 0.278 |
| node/lfo/smooth | 0.779 | 0.781 |
| node/lfo/one-shot | 1.58 | 1.61 |
| node/lfo/fade | 1.56 | 1.57 |
| node/lfo/block | 0.157 | 0.157 |
| node/comb/position | 1.29 | 1.30 |
| node/comb/glide | 4.08 | 4.09 |

## presets

* 1-A: load 3.8/6.4/10.6 → 3.7/6.2/10.5
* 2-B: load 3.4/4.4/7.8 → 3.5/4.3/7.7
* 3-B: load 3.3/3.4/5.8 → 3.3/3.4/5.7
* 4-A: load 5.1/3.7/4.8 → 6.0/3.9/4.9

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| preset/factory/drums/kick/held | 14.34 | 14.25 | 13.92 | 14.63 | 0.972 |  |
| preset/factory/drums/kick/chord | 22.12 | 23.55 | 22.76 | 23.01 | 1.026 |  |
| preset/factory/drums/kick/pattern | 25.37 | 26.22 | 26.80 | 28.31 | 0.988 |  |
| preset/factory/drums/kick/idle | 4.49 | 4.47 | 4.63 | 4.75 | 0.985 |  |
| preset/factory/drums/kick/per-voice | 8.81 | 9.54 | 9.07 | 9.13 | 1.037 |  |
| preset/factory/drums/clap/held | 11.55 | 13.42 | 12.85 | 11.71 | 1.129 |  |
| preset/factory/drums/clap/chord | 30.36 | 38.61 | 38.06 | 32.28 | 1.224 | >10% |
| preset/factory/drums/clap/pattern | 17.71 | 19.96 | 20.32 | 18.76 | 1.104 |  |
| preset/factory/drums/clap/idle | 4.31 | 4.33 | 4.36 | 4.55 | 0.981 |  |
| preset/factory/drums/clap/per-voice | 6.51 | 8.57 | 8.42 | 6.93 | 1.264 | >10% |
| preset/factory/drums/hat/held | 11.47 | 13.22 | 12.80 | 11.59 | 1.129 | >10% |
| preset/factory/drums/hat/chord | 24.12 | 30.31 | 30.12 | 25.08 | 1.228 | >10% |
| preset/factory/drums/hat/pattern | 13.51 | 15.51 | 15.44 | 14.44 | 1.107 |  |
| preset/factory/drums/hat/idle | 4.33 | 4.29 | 4.31 | 4.55 | 0.969 |  |
| preset/factory/drums/hat/per-voice | 6.60 | 8.67 | 8.60 | 6.84 | 1.286 | >10% |
| preset/factory/drums/open-hat/held | 11.46 | 12.90 | 12.83 | 11.59 | 1.116 | >10% |
| preset/factory/drums/open-hat/chord | 24.22 | 30.28 | 29.88 | 24.95 | 1.223 | >10% |
| preset/factory/drums/open-hat/pattern | 19.87 | 22.81 | 23.15 | 20.95 | 1.126 |  |
| preset/factory/drums/open-hat/idle | 4.33 | 4.28 | 4.30 | 4.55 | 0.967 |  |
| preset/factory/drums/open-hat/per-voice | 6.63 | 8.67 | 8.53 | 6.80 | 1.280 | >10% |
| preset/factory/drums/shaker/held | 11.49 | 12.94 | 12.83 | 11.66 | 1.113 |  |
| preset/factory/drums/shaker/chord | 24.27 | 30.15 | 29.99 | 25.09 | 1.219 | >10% |
| preset/factory/drums/shaker/pattern | 13.73 | 15.42 | 15.69 | 14.66 | 1.096 |  |
| preset/factory/drums/shaker/idle | 4.33 | 4.32 | 4.29 | 4.55 | 0.969 |  |
| preset/factory/drums/shaker/per-voice | 6.65 | 8.61 | 8.57 | 6.85 | 1.273 | >10% |
| preset/factory/drums/knocks/held | 11.47 | 9.53 | 9.46 | 11.68 | 0.820 | <10% |
| preset/factory/drums/knocks/chord | 31.87 | 25.95 | 25.40 | 33.10 | 0.790 | <10% |
| preset/factory/drums/knocks/pattern | 17.51 | 14.69 | 14.66 | 18.71 | 0.810 | <10% |
| preset/factory/drums/knocks/idle | 4.24 | 4.22 | 4.21 | 4.45 | 0.970 |  |
| preset/factory/drums/knocks/per-voice | 6.91 | 5.43 | 5.30 | 7.16 | 0.763 | <10% |
| preset/factory/drums/crash/held | 11.37 | 12.86 | 12.79 | 11.96 | 1.099 |  |
| preset/factory/drums/crash/chord | 17.66 | 21.56 | 21.59 | 18.22 | 1.203 | >10% |
| preset/factory/drums/crash/pattern | 21.15 | 24.28 | 24.54 | 22.72 | 1.113 |  |
| preset/factory/drums/crash/idle | 4.31 | 4.31 | 4.30 | 4.57 | 0.970 |  |
| preset/factory/drums/crash/per-voice | 6.67 | 8.63 | 8.64 | 6.83 | 1.279 | >10% |
| preset/factory/drums/heart/held | 9.31 | 9.09 | 9.05 | 9.54 | 0.962 |  |
| preset/factory/drums/heart/chord | 13.92 | 14.35 | 14.08 | 14.29 | 1.008 |  |
| preset/factory/drums/heart/pattern | 16.28 | 16.61 | 16.63 | 17.87 | 0.973 |  |
| preset/factory/drums/heart/idle | 4.21 | 4.20 | 4.22 | 4.43 | 0.973 |  |
| preset/factory/drums/heart/per-voice | 4.85 | 5.08 | 4.93 | 4.93 | 1.024 |  |
| preset/factory/bass/bass/held | 14.58 | 13.57 | 13.36 | 14.84 | 0.916 |  |
| preset/factory/bass/bass/chord | 22.41 | 21.72 | 21.46 | 23.30 | 0.945 |  |
| preset/factory/bass/bass/pattern | 20.86 | 20.23 | 20.26 | 22.65 | 0.931 |  |
| preset/factory/bass/bass/idle | 4.55 | 4.56 | 4.62 | 4.88 | 0.973 |  |
| preset/factory/bass/bass/per-voice | 8.93 | 8.58 | 8.42 | 9.21 | 0.938 |  |
| preset/factory/bass/sub/held | 8.69 | 7.96 | 7.92 | 8.72 | 0.913 |  |
| preset/factory/bass/sub/chord | 8.37 | 7.98 | 7.97 | 8.51 | 0.945 |  |
| preset/factory/bass/sub/pattern | 8.72 | 8.42 | 8.28 | 9.41 | 0.921 |  |
| preset/factory/bass/sub/idle | 4.07 | 4.04 | 4.06 | 4.33 | 0.966 |  |
| preset/factory/bass/sub/per-voice | 4.30 | 3.94 | 3.90 | 4.18 | 0.925 |  |
| preset/factory/keys-and-synths/organ-stab/held | 110.8 | 86.92 | 87.46 | 113.8 | 0.776 | <10% |
| preset/factory/keys-and-synths/organ-stab/chord | 404.6 | 335.5 | 329.6 | 430.4 | 0.796 | <10% |
| preset/factory/keys-and-synths/organ-stab/pattern | 182.1 | 150.9 | 150.2 | 216.8 | 0.755 | <10% |
| preset/factory/keys-and-synths/organ-stab/idle | 5.13 | 5.14 | 5.14 | 5.44 | 0.972 |  |
| preset/factory/keys-and-synths/organ-stab/per-voice | 24.97 | 20.65 | 20.28 | 26.56 | 0.794 | <10% |
| preset/factory/keys-and-synths/pluck/held | 14.25 | 14.22 | 14.18 | 14.49 | 0.988 |  |
| preset/factory/keys-and-synths/pluck/chord | 39.06 | 42.43 | 42.17 | 41.86 | 1.045 |  |
| preset/factory/keys-and-synths/pluck/pattern | 26.51 | 28.10 | 28.04 | 28.86 | 1.014 |  |
| preset/factory/keys-and-synths/pluck/idle | 4.80 | 4.83 | 4.83 | 5.09 | 0.977 |  |
| preset/factory/keys-and-synths/pluck/per-voice | 8.57 | 9.40 | 9.33 | 9.19 | 1.055 |  |
| preset/factory/keys-and-synths/pad/held | 13.89 | 13.76 | 13.65 | 13.53 | 0.999 |  |
| preset/factory/keys-and-synths/pad/chord | 35.83 | 39.06 | 38.91 | 36.88 | 1.072 |  |
| preset/factory/keys-and-synths/pad/pattern | 27.23 | 30.14 | 30.19 | 29.66 | 1.061 |  |
| preset/factory/keys-and-synths/pad/idle | 4.58 | 4.58 | 4.68 | 4.89 | 0.977 |  |
| preset/factory/keys-and-synths/pad/per-voice | 7.81 | 8.62 | 8.56 | 8.00 | 1.086 |  |
| preset/factory/generative/bells/held | 28.04 | 24.46 | 24.29 | 28.72 | 0.859 | <10% |
| preset/factory/generative/bells/chord | 66.18 | 58.99 | 58.07 | 70.12 | 0.859 | <10% |
| preset/factory/generative/bells/pattern | 54.36 | 48.52 | 48.14 | 59.66 | 0.848 | <10% |
| preset/factory/generative/bells/idle | 6.06 | 6.04 | 6.07 | 6.39 | 0.972 |  |
| preset/factory/generative/bells/per-voice | 20.04 | 17.65 | 17.33 | 21.24 | 0.847 | <10% |
| preset/factory/generative/drops/held | 22.66 | 19.79 | 19.08 | 23.75 | 0.837 | <10% |
| preset/factory/generative/drops/chord | 52.55 | 45.18 | 46.94 | 56.33 | 0.846 | <10% |
| preset/factory/generative/drops/pattern | 33.04 | 28.32 | 28.08 | 35.91 | 0.818 | <10% |
| preset/factory/generative/drops/idle | 5.94 | 5.82 | 5.84 | 6.22 | 0.959 |  |
| preset/factory/generative/drops/per-voice | 15.54 | 13.12 | 13.70 | 16.71 | 0.832 | <10% |
| preset/factory/generative/ticks/held | 12.04 | 11.78 | 11.63 | 12.18 | 0.967 |  |
| preset/factory/generative/ticks/chord | 26.04 | 26.17 | 27.02 | 27.21 | 0.999 |  |
| preset/factory/generative/ticks/pattern | 14.43 | 14.42 | 14.50 | 15.43 | 0.969 |  |
| preset/factory/generative/ticks/idle | 4.18 | 4.21 | 4.22 | 4.31 | 0.992 |  |
| preset/factory/generative/ticks/per-voice | 7.28 | 7.32 | 7.60 | 7.63 | 1.000 |  |
| preset/factory/textures/drone/held | 13.70 | 13.19 | 13.10 | 14.13 | 0.944 |  |
| preset/factory/textures/drone/chord | 38.34 | 37.49 | 38.03 | 39.29 | 0.973 |  |
| preset/factory/textures/drone/pattern | 25.11 | 24.70 | 24.63 | 26.66 | 0.953 |  |
| preset/factory/textures/drone/idle | 4.16 | 4.16 | 4.16 | 4.24 | 0.991 |  |
| preset/factory/textures/drone/per-voice | 8.54 | 8.33 | 8.47 | 8.76 | 0.971 |  |
| preset/factory/textures/riser/held | 12.90 | 11.98 | 12.12 | 13.57 | 0.910 |  |
| preset/factory/textures/riser/chord | 12.89 | 11.91 | 11.97 | 12.82 | 0.928 |  |
| preset/factory/textures/riser/pattern | 12.36 | 11.74 | 11.60 | 13.28 | 0.911 |  |
| preset/factory/textures/riser/idle | 4.14 | 4.15 | 4.14 | 4.32 | 0.979 |  |
| preset/factory/textures/riser/per-voice | 8.76 | 7.76 | 7.83 | 8.50 | 0.903 |  |
| preset/factory/textures/dust/held | 7.32 | 7.08 | 7.14 | 7.32 | 0.972 |  |
| preset/factory/textures/dust/chord | 10.02 | 10.20 | 10.29 | 10.24 | 1.011 |  |
| preset/factory/textures/dust/pattern | 8.87 | 9.03 | 9.08 | 9.53 | 0.984 |  |
| preset/factory/textures/dust/idle | 4.10 | 4.13 | 4.11 | 4.22 | 0.990 |  |
| preset/factory/textures/dust/per-voice | 2.96 | 3.04 | 3.09 | 3.01 | 1.026 |  |
| preset/factory/textures/rain/held | 10.53 | 10.49 | 10.51 | 10.60 | 0.993 |  |
| preset/factory/textures/rain/chord | 10.22 | 10.50 | 10.58 | 10.44 | 1.021 |  |
| preset/factory/textures/rain/pattern | 10.46 | 10.75 | 10.72 | 11.24 | 0.989 |  |
| preset/factory/textures/rain/idle | 4.20 | 4.20 | 4.22 | 4.35 | 0.985 |  |
| preset/factory/textures/rain/per-voice | 6.02 | 6.30 | 6.36 | 6.09 | 1.046 |  |
| preset/factory/textures/wind/held | 12.31 | 12.03 | 12.08 | 12.28 | 0.980 |  |
| preset/factory/textures/wind/chord | 11.84 | 11.94 | 12.12 | 12.13 | 1.004 |  |
| preset/factory/textures/wind/pattern | 12.20 | 12.27 | 12.24 | 12.88 | 0.977 |  |
| preset/factory/textures/wind/idle | 4.21 | 4.22 | 4.20 | 4.32 | 0.987 |  |
| preset/factory/textures/wind/per-voice | 7.64 | 7.73 | 7.92 | 7.81 | 1.013 |  |
| preset/factory/effects/tracks/wander/held | 11.00 | 9.03 | 9.05 | 11.20 | 0.814 | <10% |
| preset/factory/effects/tracks/wander/chord | 25.84 | 19.02 | 19.24 | 25.90 | 0.740 | <10% |
| preset/factory/effects/tracks/wander/pattern | 16.50 | 13.13 | 13.11 | 17.89 | 0.763 | <10% |
| preset/factory/effects/tracks/low-cut/held | 11.61 | 9.79 | 9.89 | 11.56 | 0.849 | <10% |
| preset/factory/effects/tracks/low-cut/chord | 26.55 | 19.97 | 20.12 | 27.08 | 0.748 | <10% |
| preset/factory/effects/tracks/low-cut/pattern | 17.20 | 13.98 | 14.03 | 18.47 | 0.785 | <10% |
| preset/factory/effects/tracks/widener/held | 10.89 | 8.89 | 8.88 | 11.01 | 0.811 | <10% |
| preset/factory/effects/tracks/widener/chord | 26.31 | 18.95 | 19.13 | 26.22 | 0.725 | <10% |
| preset/factory/effects/tracks/widener/pattern | 16.42 | 13.02 | 13.01 | 17.59 | 0.765 | <10% |
| preset/factory/effects/returns/room/held | 23.34 | 20.89 | 20.97 | 23.81 | 0.888 | <10% |
| preset/factory/effects/returns/room/chord | 36.94 | 30.99 | 31.01 | 38.01 | 0.827 | <10% |
| preset/factory/effects/returns/room/pattern | 28.10 | 24.96 | 25.02 | 30.20 | 0.857 | <10% |
| preset/factory/effects/returns/hall-low-light/held | 23.53 | 20.99 | 21.11 | 23.95 | 0.887 | <10% |
| preset/factory/effects/returns/hall-low-light/chord | 37.74 | 31.12 | 30.74 | 38.61 | 0.810 | <10% |
| preset/factory/effects/returns/hall-low-light/pattern | 28.45 | 25.22 | 25.28 | 30.61 | 0.855 | <10% |
| preset/factory/effects/returns/hall-glass-rain/held | 24.63 | 22.29 | 22.32 | 24.97 | 0.900 | <10% |
| preset/factory/effects/returns/hall-glass-rain/chord | 38.54 | 32.19 | 31.84 | 39.18 | 0.824 | <10% |
| preset/factory/effects/returns/hall-glass-rain/pattern | 29.80 | 26.57 | 26.56 | 31.69 | 0.864 | <10% |
| preset/factory/effects/returns/echo/held | 17.86 | 15.87 | 15.99 | 18.19 | 0.884 | <10% |
| preset/factory/effects/returns/echo/chord | 32.08 | 25.96 | 25.94 | 33.03 | 0.797 | <10% |
| preset/factory/effects/returns/echo/pattern | 22.93 | 20.09 | 20.12 | 24.65 | 0.845 | <10% |
| preset/factory/effects/master/dj-filter/held | 20.65 | 18.59 | 18.54 | 21.10 | 0.889 | <10% |
| preset/factory/effects/master/dj-filter/chord | 34.36 | 28.39 | 28.63 | 35.50 | 0.816 | <10% |
| preset/factory/effects/master/dj-filter/pattern | 25.34 | 22.47 | 22.58 | 27.62 | 0.851 | <10% |
| preset/factory/effects/master/haze-and-hush/held | 15.79 | 13.80 | 13.57 | 16.01 | 0.861 | <10% |
| preset/factory/effects/master/haze-and-hush/chord | 29.95 | 23.59 | 23.57 | 30.49 | 0.780 | <10% |
| preset/factory/effects/master/haze-and-hush/pattern | 20.89 | 17.79 | 17.88 | 22.66 | 0.819 | <10% |
| preset/factory/starters/basic-synth/held | 8.75 | 8.69 | 8.67 | 8.72 | 0.994 |  |
| preset/factory/starters/basic-synth/chord | 18.50 | 19.89 | 19.85 | 19.12 | 1.057 |  |
| preset/factory/starters/basic-synth/pattern | 19.10 | 20.46 | 20.62 | 20.52 | 1.037 |  |
| preset/factory/starters/basic-synth/idle | 4.23 | 4.26 | 4.27 | 4.27 | 1.004 |  |
| preset/factory/starters/basic-synth/per-voice | 3.57 | 3.91 | 3.90 | 3.71 | 1.072 |  |
| preset/factory/starters/fm-bell/held | 11.33 | 9.22 | 9.11 | 11.50 | 0.803 | <10% |
| preset/factory/starters/fm-bell/chord | 28.72 | 22.68 | 22.21 | 30.35 | 0.760 | <10% |
| preset/factory/starters/fm-bell/pattern | 55.05 | 42.15 | 42.42 | 60.08 | 0.734 | <10% |
| preset/factory/starters/fm-bell/idle | 4.62 | 4.53 | 4.59 | 4.78 | 0.970 |  |
| preset/factory/starters/fm-bell/per-voice | 6.03 | 4.54 | 4.41 | 6.39 | 0.720 | <10% |
| preset/factory/starters/noise-sweep/held | 8.47 | 8.24 | 8.13 | 8.42 | 0.970 |  |
| preset/factory/starters/noise-sweep/chord | 17.76 | 18.39 | 18.17 | 18.09 | 1.020 |  |
| preset/factory/starters/noise-sweep/pattern | 15.26 | 15.60 | 15.70 | 16.42 | 0.988 |  |
| preset/factory/starters/noise-sweep/idle | 4.23 | 4.20 | 4.17 | 4.24 | 0.987 |  |
| preset/factory/starters/noise-sweep/per-voice | 3.38 | 3.55 | 3.50 | 3.46 | 1.030 |  |
| preset/factory/starters/sine-sub/held | 10.19 | 8.22 | 8.19 | 10.37 | 0.798 | <10% |
| preset/factory/starters/sine-sub/chord | 24.93 | 18.26 | 18.20 | 25.27 | 0.726 | <10% |
| preset/factory/starters/sine-sub/pattern | 15.77 | 12.43 | 12.45 | 16.96 | 0.760 | <10% |
| preset/factory/starters/sine-sub/idle | 4.04 | 4.03 | 4.05 | 4.09 | 0.993 |  |
| preset/factory/starters/sine-sub/per-voice | 5.22 | 3.56 | 3.54 | 5.30 | 0.675 | <10% |
| preset/factory/starters/expressive-lead/held | 17.78 | 16.97 | 17.00 | 17.53 | 0.962 |  |
| preset/factory/starters/expressive-lead/chord | 44.69 | 47.09 | 46.42 | 46.30 | 1.028 |  |
| preset/factory/starters/expressive-lead/pattern | 46.66 | 49.73 | 49.66 | 52.30 | 1.004 |  |
| preset/factory/starters/expressive-lead/idle | 5.93 | 5.84 | 6.00 | 6.22 | 0.974 |  |
| preset/factory/starters/expressive-lead/per-voice | 9.69 | 10.31 | 10.11 | 10.02 | 1.036 |  |
| preset/factory/starters/synced-delay/held | 15.36 | 12.90 | 12.94 | 15.00 | 0.851 | <10% |
| preset/factory/starters/synced-delay/chord | 29.05 | 23.10 | 23.06 | 30.05 | 0.781 | <10% |
| preset/factory/starters/synced-delay/pattern | 20.18 | 17.06 | 17.21 | 21.71 | 0.818 | <10% |
| preset/low-light/kick/held | 14.58 | 13.97 | 13.96 | 14.59 | 0.957 |  |
| preset/low-light/kick/chord | 22.52 | 23.11 | 22.98 | 23.31 | 1.006 |  |
| preset/low-light/kick/pattern | 25.33 | 25.57 | 25.62 | 27.52 | 0.969 |  |
| preset/low-light/kick/idle | 4.50 | 4.51 | 4.50 | 4.57 | 0.994 |  |
| preset/low-light/kick/per-voice | 9.01 | 9.30 | 9.24 | 9.37 | 1.009 |  |
| preset/low-light/clap/held | 11.97 | 13.02 | 13.06 | 11.61 | 1.106 |  |
| preset/low-light/clap/chord | 30.67 | 38.11 | 38.14 | 31.52 | 1.226 | >10% |
| preset/low-light/clap/pattern | 17.05 | 19.94 | 19.91 | 18.28 | 1.128 |  |
| preset/low-light/clap/idle | 4.63 | 4.33 | 4.32 | 4.34 | 0.964 |  |
| preset/low-light/clap/per-voice | 6.51 | 8.45 | 8.45 | 6.79 | 1.271 | >10% |
| preset/low-light/hat/held | 12.09 | 12.98 | 13.02 | 11.69 | 1.093 |  |
| preset/low-light/hat/chord | 24.07 | 29.77 | 29.77 | 24.88 | 1.216 | >10% |
| preset/low-light/hat/pattern | 13.31 | 15.29 | 15.38 | 14.29 | 1.111 |  |
| preset/low-light/hat/idle | 4.31 | 4.31 | 4.32 | 4.35 | 0.997 |  |
| preset/low-light/hat/per-voice | 6.59 | 8.49 | 8.48 | 6.84 | 1.264 | >10% |
| preset/low-light/open/held | 12.01 | 13.08 | 12.98 | 11.62 | 1.103 |  |
| preset/low-light/open/chord | 24.05 | 29.71 | 29.76 | 24.77 | 1.218 | >10% |
| preset/low-light/open/pattern | 19.04 | 22.54 | 22.67 | 20.55 | 1.142 |  |
| preset/low-light/open/idle | 4.33 | 4.31 | 4.30 | 4.32 | 0.996 |  |
| preset/low-light/open/per-voice | 6.57 | 8.47 | 8.49 | 6.82 | 1.266 | >10% |
| preset/low-light/shaker/held | 12.18 | 13.19 | 13.08 | 11.59 | 1.106 |  |
| preset/low-light/shaker/chord | 24.04 | 29.76 | 29.72 | 24.84 | 1.217 | >10% |
| preset/low-light/shaker/pattern | 13.39 | 15.42 | 15.52 | 14.58 | 1.106 |  |
| preset/low-light/shaker/idle | 4.27 | 4.30 | 4.32 | 4.42 | 0.991 |  |
| preset/low-light/shaker/per-voice | 6.59 | 8.49 | 8.47 | 6.81 | 1.266 | >10% |
| preset/low-light/tok/held | 12.05 | 9.63 | 9.65 | 11.78 | 0.809 | <10% |
| preset/low-light/tok/chord | 31.53 | 25.11 | 25.09 | 32.86 | 0.779 | <10% |
| preset/low-light/tok/pattern | 16.86 | 14.33 | 14.36 | 18.24 | 0.817 | <10% |
| preset/low-light/tok/idle | 4.25 | 4.29 | 4.24 | 4.26 | 1.002 |  |
| preset/low-light/tok/per-voice | 6.82 | 5.20 | 5.21 | 7.15 | 0.745 | <10% |
| preset/low-light/bass/held | 17.60 | 16.36 | 16.28 | 17.93 | 0.919 |  |
| preset/low-light/bass/chord | 24.62 | 23.90 | 23.78 | 25.49 | 0.952 |  |
| preset/low-light/bass/pattern | 23.16 | 22.61 | 22.63 | 25.08 | 0.938 |  |
| preset/low-light/bass/idle | 6.60 | 6.53 | 6.57 | 6.74 | 0.982 |  |
| preset/low-light/bass/per-voice | 9.01 | 8.69 | 8.61 | 9.37 | 0.941 |  |
| preset/low-light/stab/held | 120.4 | 92.82 | 92.95 | 115.3 | 0.788 | <10% |
| preset/low-light/stab/chord | 407.9 | 334.7 | 330.9 | 426.7 | 0.798 | <10% |
| preset/low-light/stab/pattern | 184.4 | 152.4 | 151.6 | 204.5 | 0.782 | <10% |
| preset/low-light/stab/idle | 7.48 | 7.38 | 7.40 | 7.48 | 0.987 |  |
| preset/low-light/stab/per-voice | 25.03 | 20.46 | 20.22 | 26.20 | 0.794 | <10% |
| preset/low-light/arp/held | 32.71 | 31.77 | 31.58 | 32.87 | 0.966 |  |
| preset/low-light/arp/chord | 29.94 | 31.82 | 31.94 | 31.35 | 1.040 |  |
| preset/low-light/arp/pattern | 25.04 | 26.39 | 26.26 | 27.20 | 1.008 |  |
| preset/low-light/arp/idle | 7.56 | 7.26 | 7.23 | 7.47 | 0.964 |  |
| preset/low-light/arp/per-voice | 11.19 | 12.28 | 12.35 | 11.94 | 1.065 |  |
| preset/low-light/drone/held | 17.60 | 16.33 | 16.23 | 17.64 | 0.924 |  |
| preset/low-light/drone/chord | 40.29 | 40.56 | 40.07 | 41.70 | 0.983 |  |
| preset/low-light/drone/pattern | 27.93 | 27.63 | 28.03 | 30.41 | 0.954 |  |
| preset/low-light/drone/idle | 7.46 | 7.39 | 7.38 | 7.60 | 0.981 |  |
| preset/low-light/drone/per-voice | 8.21 | 8.29 | 8.17 | 8.53 | 0.984 |  |
| preset/low-light/riser/held | 12.90 | 11.86 | 11.74 | 13.55 | 0.892 |  |
| preset/low-light/riser/chord | 12.53 | 11.96 | 11.72 | 13.00 | 0.928 |  |
| preset/low-light/riser/pattern | 12.27 | 11.52 | 11.53 | 13.79 | 0.885 |  |
| preset/low-light/riser/idle | 4.15 | 4.15 | 4.15 | 4.20 | 0.995 |  |
| preset/low-light/riser/per-voice | 8.38 | 7.81 | 7.57 | 8.81 | 0.895 |  |
| preset/low-light/crash/held | 11.88 | 12.93 | 12.92 | 11.90 | 1.087 |  |
| preset/low-light/crash/chord | 17.52 | 21.73 | 21.38 | 17.87 | 1.218 | >10% |
| preset/low-light/crash/pattern | 19.62 | 22.87 | 23.11 | 21.58 | 1.116 |  |
| preset/low-light/crash/idle | 4.27 | 4.30 | 4.31 | 4.36 | 0.998 |  |
| preset/low-light/crash/per-voice | 6.62 | 8.71 | 8.53 | 6.76 | 1.289 | >10% |
| preset/low-light/dust/held | 7.32 | 7.11 | 7.17 | 7.50 | 0.964 |  |
| preset/low-light/dust/chord | 9.83 | 10.22 | 10.18 | 10.17 | 1.020 |  |
| preset/low-light/dust/pattern | 8.83 | 8.90 | 9.10 | 9.42 | 0.987 |  |
| preset/low-light/dust/idle | 4.16 | 4.11 | 4.09 | 4.17 | 0.984 |  |
| preset/low-light/dust/per-voice | 2.83 | 3.05 | 3.05 | 3.00 | 1.045 |  |
| preset/glass-rain/pad/held | 17.15 | 17.15 | 17.17 | 17.17 | 1.000 |  |
| preset/glass-rain/pad/chord | 37.34 | 42.28 | 41.99 | 38.76 | 1.107 |  |
| preset/glass-rain/pad/pattern | 30.36 | 33.09 | 33.06 | 32.50 | 1.052 |  |
| preset/glass-rain/pad/idle | 7.77 | 7.71 | 7.79 | 8.26 | 0.967 |  |
| preset/glass-rain/pad/per-voice | 7.39 | 8.64 | 8.55 | 7.63 | 1.145 | >10% |
| preset/glass-rain/sub/held | 8.88 | 7.87 | 7.87 | 8.82 | 0.889 | <10% |
| preset/glass-rain/sub/chord | 8.22 | 8.02 | 7.87 | 8.52 | 0.949 |  |
| preset/glass-rain/sub/pattern | 8.68 | 8.27 | 8.18 | 9.22 | 0.919 |  |
| preset/glass-rain/sub/idle | 4.08 | 4.05 | 4.06 | 4.11 | 0.991 |  |
| preset/glass-rain/sub/per-voice | 4.14 | 3.96 | 3.81 | 4.41 | 0.909 |  |
| preset/glass-rain/heart/held | 9.48 | 9.17 | 9.14 | 9.65 | 0.957 |  |
| preset/glass-rain/heart/chord | 13.67 | 14.16 | 14.03 | 14.34 | 1.007 |  |
| preset/glass-rain/heart/pattern | 16.14 | 16.36 | 16.28 | 17.23 | 0.978 |  |
| preset/glass-rain/heart/idle | 4.22 | 4.19 | 4.21 | 4.23 | 0.994 |  |
| preset/glass-rain/heart/per-voice | 4.73 | 4.99 | 4.91 | 5.05 | 1.012 |  |
| preset/glass-rain/bells/held | 29.09 | 25.36 | 25.49 | 30.06 | 0.860 | <10% |
| preset/glass-rain/bells/chord | 65.85 | 58.55 | 58.59 | 69.73 | 0.864 | <10% |
| preset/glass-rain/bells/pattern | 53.68 | 48.32 | 47.81 | 62.98 | 0.824 | <10% |
| preset/glass-rain/bells/idle | 7.17 | 6.95 | 7.02 | 7.43 | 0.956 |  |
| preset/glass-rain/bells/per-voice | 19.56 | 17.20 | 17.19 | 20.77 | 0.853 | <10% |
| preset/glass-rain/drops/held | 24.45 | 20.28 | 20.20 | 24.38 | 0.829 | <10% |
| preset/glass-rain/drops/chord | 53.08 | 45.46 | 45.29 | 56.12 | 0.831 | <10% |
| preset/glass-rain/drops/pattern | 32.67 | 28.24 | 28.18 | 36.03 | 0.821 | <10% |
| preset/glass-rain/drops/idle | 6.87 | 6.87 | 6.94 | 7.38 | 0.969 |  |
| preset/glass-rain/drops/per-voice | 15.40 | 12.86 | 12.78 | 16.25 | 0.810 | <10% |
| preset/glass-rain/rain/held | 12.50 | 12.20 | 12.10 | 12.72 | 0.964 |  |
| preset/glass-rain/rain/chord | 11.99 | 12.19 | 12.13 | 12.43 | 0.996 |  |
| preset/glass-rain/rain/pattern | 12.27 | 12.50 | 12.46 | 13.18 | 0.980 |  |
| preset/glass-rain/rain/idle | 5.59 | 5.48 | 5.55 | 5.80 | 0.968 |  |
| preset/glass-rain/rain/per-voice | 6.40 | 6.71 | 6.59 | 6.63 | 1.020 |  |
| preset/glass-rain/wind/held | 13.23 | 12.90 | 12.85 | 13.44 | 0.965 |  |
| preset/glass-rain/wind/chord | 12.66 | 12.82 | 12.69 | 13.02 | 0.993 |  |
| preset/glass-rain/wind/pattern | 12.86 | 13.06 | 12.95 | 13.71 | 0.979 |  |
| preset/glass-rain/wind/idle | 4.93 | 4.92 | 4.91 | 5.24 | 0.966 |  |
| preset/glass-rain/wind/per-voice | 7.72 | 7.90 | 7.78 | 7.78 | 1.011 |  |
| preset/glass-rain/ticks/held | 12.98 | 12.61 | 12.59 | 13.33 | 0.958 |  |
| preset/glass-rain/ticks/chord | 26.23 | 26.77 | 26.72 | 27.49 | 0.996 |  |
| preset/glass-rain/ticks/pattern | 15.04 | 15.22 | 15.18 | 16.40 | 0.967 |  |
| preset/glass-rain/ticks/idle | 4.96 | 4.95 | 5.01 | 5.25 | 0.976 |  |
| preset/glass-rain/ticks/per-voice | 7.09 | 7.27 | 7.24 | 7.41 | 1.001 |  |
| preset/starters/basic-synth/held | 8.67 | 8.72 | 8.69 | 8.73 | 1.000 |  |
| preset/starters/basic-synth/chord | 18.29 | 19.59 | 19.55 | 18.67 | 1.059 |  |
| preset/starters/basic-synth/pattern | 18.70 | 20.33 | 20.16 | 20.17 | 1.042 |  |
| preset/starters/basic-synth/idle | 4.21 | 4.21 | 4.24 | 4.47 | 0.973 |  |
| preset/starters/basic-synth/per-voice | 3.52 | 3.85 | 3.83 | 3.55 | 1.085 |  |
| preset/starters/fm-bell/held | 11.19 | 9.18 | 9.15 | 11.26 | 0.816 | <10% |
| preset/starters/fm-bell/chord | 28.60 | 22.35 | 22.11 | 29.90 | 0.760 | <10% |
| preset/starters/fm-bell/pattern | 54.11 | 41.78 | 41.59 | 59.02 | 0.737 | <10% |
| preset/starters/fm-bell/idle | 4.52 | 4.53 | 4.53 | 4.83 | 0.969 |  |
| preset/starters/fm-bell/per-voice | 6.02 | 4.45 | 4.39 | 6.27 | 0.720 | <10% |
| preset/starters/noise-sweep/held | 8.43 | 8.17 | 8.16 | 8.54 | 0.962 |  |
| preset/starters/noise-sweep/chord | 17.56 | 18.21 | 18.00 | 18.41 | 1.007 |  |
| preset/starters/noise-sweep/pattern | 14.99 | 15.60 | 15.46 | 16.05 | 1.001 |  |
| preset/starters/noise-sweep/idle | 4.19 | 4.18 | 4.18 | 4.42 | 0.972 |  |
| preset/starters/noise-sweep/per-voice | 3.34 | 3.51 | 3.45 | 3.50 | 1.018 |  |
| preset/starters/sine-sub/held | 10.20 | 8.19 | 8.23 | 10.34 | 0.799 | <10% |
| preset/starters/sine-sub/chord | 24.44 | 18.10 | 18.02 | 25.32 | 0.726 | <10% |
| preset/starters/sine-sub/pattern | 15.56 | 12.21 | 12.18 | 16.78 | 0.754 | <10% |
| preset/starters/sine-sub/idle | 4.04 | 4.03 | 4.04 | 4.28 | 0.971 |  |
| preset/starters/sine-sub/per-voice | 5.10 | 3.52 | 3.49 | 5.26 | 0.677 | <10% |
| preset/starters/expressive-lead/held | 17.10 | 17.03 | 16.94 | 17.30 | 0.987 |  |
| preset/starters/expressive-lead/chord | 43.95 | 46.49 | 46.30 | 46.10 | 1.030 |  |
| preset/starters/expressive-lead/pattern | 46.57 | 49.04 | 48.95 | 50.95 | 1.005 |  |
| preset/starters/expressive-lead/idle | 5.92 | 5.86 | 5.85 | 6.50 | 0.944 |  |
| preset/starters/expressive-lead/per-voice | 9.51 | 10.16 | 10.11 | 9.90 | 1.044 |  |
| preset/starters/synced-delay/held | 14.95 | 12.91 | 12.88 | 15.02 | 0.861 | <10% |
| preset/starters/synced-delay/chord | 28.98 | 22.84 | 22.81 | 30.19 | 0.772 | <10% |
| preset/starters/synced-delay/pattern | 19.91 | 16.90 | 16.98 | 21.59 | 0.816 | <10% |
| preset/starters/low-cut/held | 11.70 | 9.86 | 9.85 | 11.85 | 0.837 | <10% |
| preset/starters/low-cut/chord | 25.98 | 20.12 | 19.67 | 26.94 | 0.752 | <10% |
| preset/starters/low-cut/pattern | 17.05 | 13.93 | 13.93 | 18.27 | 0.789 | <10% |
| preset/starters/widener/held | 10.84 | 8.80 | 8.82 | 11.03 | 0.805 | <10% |
| preset/starters/widener/chord | 25.07 | 18.84 | 18.59 | 26.39 | 0.727 | <10% |
| preset/starters/widener/pattern | 16.31 | 12.93 | 12.93 | 17.49 | 0.765 | <10% |
| preset/reference/flagship/held | 16.46 | 20.50 | 20.30 | 17.18 | 1.213 | >10% |
| preset/reference/flagship/chord | 50.55 | 68.33 | 67.35 | 52.28 | 1.319 | >10% |
| preset/reference/flagship/pattern | 44.08 | 58.61 | 57.98 | 47.53 | 1.273 | >10% |
| preset/reference/flagship/idle | 3.89 | 3.88 | 3.89 | 4.11 | 0.971 |  |
| preset/reference/flagship/per-voice | 11.67 | 16.11 | 15.87 | 12.04 | 1.349 | >10% |
| preset/reference/unison-7/held | 10.86 | 12.26 | 12.20 | 11.26 | 1.106 |  |
| preset/reference/unison-7/chord | 28.81 | 36.04 | 35.94 | 29.96 | 1.225 | >10% |
| preset/reference/unison-7/pattern | 28.12 | 35.08 | 35.05 | 30.03 | 1.206 | >10% |
| preset/reference/unison-7/idle | 3.88 | 3.89 | 3.89 | 4.11 | 0.975 |  |
| preset/reference/unison-7/per-voice | 6.23 | 8.04 | 8.01 | 6.46 | 1.264 | >10% |
| preset/reference/flagship-4-lanes/held | 53.44 | 68.34 | 67.91 | 54.74 | 1.259 | >10% |
| preset/reference/flagship-4-lanes/chord | 189.0 | 260.0 | 254.7 | 197.1 | 1.333 | >10% |
| preset/reference/flagship-4-lanes/pattern | 160.4 | 220.9 | 219.8 | 176.9 | 1.306 | >10% |
| preset/reference/flagship-4-lanes/idle | 4.02 | 4.03 | 4.02 | 4.26 | 0.972 |  |
| preset/reference/flagship-4-lanes/per-voice | 46.24 | 64.00 | 62.66 | 48.20 | 1.341 | >10% |
| preset/reference/flagship-8-lanes/held | 102.2 | 130.8 | 131.6 | 103.2 | 1.277 | >10% |
| preset/reference/flagship-8-lanes/chord | 372.6 | 510.8 | 514.7 | 388.8 | 1.347 | >10% |
| preset/reference/flagship-8-lanes/pattern | 317.5 | 434.7 | 430.3 | 350.3 | 1.295 | >10% |
| preset/reference/flagship-8-lanes/idle | 4.02 | 4.04 | 4.03 | 4.26 | 0.974 |  |
| preset/reference/flagship-8-lanes/per-voice | 92.14 | 126.7 | 127.7 | 96.13 | 1.351 | >10% |

## scenes

* 1-A: load 3.0/7.0/11.2 → 2.7/6.8/11.1
* 2-B: load 3.5/4.3/7.7 → 3.9/4.4/7.7
* 3-B: load 3.3/3.4/5.7 → 3.1/3.4/5.7
* 4-A: load 6.2/4.0/4.9 → 6.1/4.0/4.9

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| scene/low-light/1-intro | 0.146 | 0.154 | 0.154 | 0.153 | 1.030 |  |
| scene/low-light/2-groove | 0.143 | 0.150 | 0.149 | 0.147 | 1.033 |  |
| scene/low-light/3-stab | 0.155 | 0.157 | 0.156 | 0.160 | 0.995 |  |
| scene/low-light/4-hook | 0.185 | 0.191 | 0.190 | 0.192 | 1.010 |  |
| scene/low-light/5-break | 0.158 | 0.164 | 0.159 | 0.168 | 0.992 |  |
| scene/low-light/6-build | 0.231 | 0.235 | 0.235 | 0.236 | 1.008 |  |
| scene/low-light/7-drop | 0.193 | 0.200 | 0.201 | 0.215 | 0.983 |  |
| scene/low-light/8-outro | 0.146 | 0.150 | 0.150 | 0.151 | 1.012 |  |
| scene/glass-rain/1-fog | 0.133 | 0.134 | 0.133 | 0.134 | 1.005 |  |
| scene/glass-rain/2-rain | 0.156 | 0.161 | 0.160 | 0.161 | 1.014 |  |
| scene/glass-rain/3-glass | 0.157 | 0.159 | 0.158 | 0.167 | 0.978 |  |
| scene/glass-rain/4-garden | 0.177 | 0.176 | 0.176 | 0.194 | 0.947 |  |
| scene/glass-rain/5-storm | 0.185 | 0.185 | 0.183 | 0.206 | 0.940 |  |
| scene/glass-rain/6-clearing | 0.161 | 0.158 | 0.156 | 0.171 | 0.947 |  |
| scene/demo/1 | 0.027 | 0.029 | 0.029 | 0.028 | 1.061 |  |
| scene/demo/2 | 0.023 | 0.025 | 0.025 | 0.024 | 1.056 |  |
| scene/demo/3 | 0.014 | 0.015 | 0.015 | 0.015 | 1.022 |  |
| scene/demo/4 | 0.010 | 0.009 | 0.009 | 0.010 | 0.969 |  |
| scene/starters/1-start | 0.025 | 0.025 | 0.024 | 0.025 | 0.970 |  |
| scene/arpeggio/1-32nds-and-pads | 0.712 | 0.728 | 0.727 | 0.834 | 0.941 |  |

## modulation

* 1-A: load 2.7/6.8/11.1 → 3.5/6.4/10.7
* 2-B: load 4.1/4.6/8.1 → 3.4/4.4/7.8
* 3-B: load 2.4/3.4/5.9 → 3.3/3.4/5.8
* 4-A: load 3.3/3.2/4.7 → 5.1/3.7/4.8

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| modulation/midiCC/constant | 0.028 | 0.027 | 0.027 | 0.027 | 0.993 |  |
| modulation/midiCC/cc | 0.248 | 0.242 | 0.244 | 0.248 | 0.980 |  |
| modulation/oscillator/constant | 1.15 | 0.278 | 0.278 | 1.17 | 0.240 | <10% |
| modulation/oscillator/pitch | 2.27 | 1.47 | 1.48 | 2.27 | 0.648 | <10% |
| modulation/oscillator/detune | 2.24 | 1.47 | 1.48 | 2.24 | 0.657 | <10% |
| modulation/noise/constant | 0.311 | 0.306 | 0.305 | 0.312 | 0.981 |  |
| modulation/noise/level | 0.515 | 0.506 | 0.509 | 0.518 | 0.982 |  |
| modulation/geiger/constant | 0.884 | 0.841 | 0.841 | 0.870 | 0.959 |  |
| modulation/geiger/rate | 1.75 | 1.64 | 1.65 | 1.70 | 0.954 |  |
| modulation/geiger/decay | 1.04 | 1.04 | 1.01 | 1.03 | 0.986 |  |
| modulation/geiger/spread | 1.69 | 1.62 | 1.64 | 1.65 | 0.974 |  |
| modulation/geiger/gate | 1.74 | 1.72 | 1.70 | 1.74 | 0.982 |  |
| modulation/sampler/constant | 1.63 | 1.63 | 1.63 | 1.63 | 0.998 |  |
| modulation/sampler/pitch | 4.07 | 4.24 | 4.08 | 4.09 | 1.019 |  |
| modulation/sampler/root | 4.09 | 4.21 | 3.99 | 4.08 | 1.005 |  |
| modulation/sampler/start | 3.14 | 3.10 | 3.06 | 3.13 | 0.984 |  |
| modulation/sampler/tune | 4.32 | 4.28 | 4.21 | 4.34 | 0.981 |  |
| modulation/envelope/constant | 0.246 | 0.335 | 0.335 | 0.247 | 1.358 | >10% |
| modulation/envelope/attack | 0.531 | 0.883 | 0.880 | 0.538 | 1.650 | >10% |
| modulation/envelope/decay | 0.531 | 0.879 | 0.880 | 0.536 | 1.649 | >10% |
| modulation/envelope/sustain | 0.530 | 0.880 | 0.878 | 0.538 | 1.646 | >10% |
| modulation/envelope/release | 0.529 | 0.884 | 0.883 | 0.543 | 1.648 | >10% |
| modulation/gain/constant | 0.121 | 0.121 | 0.121 | 0.124 | 0.985 |  |
| modulation/gain/gain | 0.236 | 0.232 | 0.232 | 0.241 | 0.973 |  |
| modulation/filter/constant | 0.489 | 0.606 | 0.608 | 0.499 | 1.229 | >10% |
| modulation/filter/cutoff | 0.749 | 0.919 | 0.917 | 0.756 | 1.220 | >10% |
| modulation/filter/keyTrack | 0.800 | 1.31 | 1.32 | 0.825 | 1.613 | >10% |
| modulation/filter/gain | 0.737 | 0.628 | 0.629 | 0.749 | 0.845 | <10% |
| modulation/comb/constant | 1.10 | 1.07 | 1.09 | 1.11 | 0.974 |  |
| modulation/comb/pitch | 3.86 | 7.87 | 8.15 | 3.95 | 2.050 | >10% |
| modulation/comb/transpose | 3.86 | 7.89 | 7.97 | 3.94 | 2.032 | >10% |
| modulation/comb/feedback | 1.96 | 3.67 | 3.68 | 1.99 | 1.860 | >10% |
| modulation/comb/damping | 1.95 | 4.92 | 4.93 | 1.97 | 2.513 | >10% |
| modulation/comb/mix | 1.94 | 2.18 | 2.17 | 1.96 | 1.114 | >10% |
| modulation/lfo/constant | 2.59 | 2.73 | 2.72 | 2.64 | 1.040 |  |
| modulation/lfo/rate | 3.00 | 3.21 | 3.17 | 3.05 | 1.055 |  |
| modulation/lfo/depth | 3.16 | 3.24 | 3.22 | 3.22 | 1.012 |  |
| modulation/perlin/constant | 2.24 | 2.20 | 2.20 | 2.25 | 0.981 |  |
| modulation/perlin/rate | 4.06 | 4.01 | 4.00 | 4.12 | 0.980 |  |
| modulation/perlin/octaves | 4.02 | 4.04 | 4.02 | 4.12 | 0.988 |  |
| modulation/perlin/persistence | 4.02 | 4.02 | 4.00 | 4.10 | 0.987 |  |
| modulation/perlin/depth | 4.03 | 4.01 | 4.02 | 4.09 | 0.988 |  |
| modulation/perlin/seed | 3.52 | 3.55 | 3.50 | 3.59 | 0.992 |  |
| modulation/random/constant | 0.293 | 0.292 | 0.292 | 0.300 | 0.988 |  |
| modulation/random/min | 0.723 | 0.721 | 0.721 | 0.733 | 0.990 |  |
| modulation/random/max | 0.740 | 0.736 | 0.749 | 0.757 | 0.992 |  |
| modulation/random/step | 0.788 | 0.780 | 0.777 | 0.787 | 0.989 |  |
| modulation/delay/constant | 1.10 | 1.12 | 1.12 | 1.12 | 1.013 |  |
| modulation/delay/time | 2.81 | 2.84 | 2.82 | 2.84 | 1.001 |  |
| modulation/delay/feedback | 2.08 | 2.11 | 2.10 | 2.07 | 1.013 |  |
| modulation/delay/mix | 2.09 | 2.09 | 2.10 | 2.14 | 0.991 |  |
| modulation/delay/spread | 2.16 | 2.16 | 2.16 | 2.22 | 0.988 |  |
| modulation/reverb/constant | 4.30 | 4.47 | 4.21 | 4.33 | 1.005 |  |
| modulation/reverb/size | 4.84 | 4.99 | 4.75 | 4.95 | 0.995 |  |
| modulation/reverb/damping | 4.85 | 4.97 | 4.74 | 4.94 | 0.992 |  |
| modulation/reverb/predelay | 5.02 | 5.16 | 4.93 | 5.08 | 0.999 |  |
| modulation/reverb/mix | 4.84 | 5.05 | 4.74 | 4.93 | 1.003 |  |
| modulation/compressor/constant | 3.94 | 3.90 | 3.90 | 3.98 | 0.984 |  |
| modulation/compressor/threshold | 6.27 | 6.21 | 6.23 | 6.28 | 0.991 |  |
| modulation/compressor/ratio | 5.95 | 5.95 | 5.95 | 6.26 | 0.975 |  |
| modulation/compressor/attack | 4.08 | 4.06 | 4.16 | 4.30 | 0.981 |  |
| modulation/compressor/release | 4.13 | 4.11 | 4.27 | 4.31 | 0.993 |  |
| modulation/compressor/knee | 6.12 | 6.04 | 6.06 | 6.38 | 0.969 |  |
| modulation/compressor/makeup | 6.03 | 5.91 | 5.91 | 6.19 | 0.967 |  |
| modulation/compressor/mix | 6.05 | 5.95 | 5.94 | 6.24 | 0.968 |  |
| modulation/eq/constant | 0.527 | 0.518 | 0.519 | 0.540 | 0.972 |  |
| modulation/eq/lowFreq | 1.16 | 1.16 | 1.16 | 1.20 | 0.982 |  |
| modulation/eq/lowGain | 1.31 | 1.33 | 1.33 | 1.35 | 1.003 |  |
| modulation/eq/midFreq | 1.17 | 1.16 | 1.16 | 1.20 | 0.980 |  |
| modulation/eq/midGain | 1.27 | 1.32 | 1.32 | 1.30 | 1.026 |  |
| modulation/eq/midQ | 1.17 | 1.16 | 1.15 | 1.20 | 0.974 |  |
| modulation/eq/highFreq | 1.22 | 1.19 | 1.18 | 1.25 | 0.960 |  |
| modulation/eq/highGain | 1.26 | 1.34 | 1.34 | 1.31 | 1.045 |  |
| modulation/pan/constant | 0.145 | 0.144 | 0.144 | 0.151 | 0.975 |  |
| modulation/pan/pan | 0.328 | 0.321 | 0.325 | 0.336 | 0.973 |  |
| modulation/width/constant | 0.179 | 0.178 | 0.178 | 0.185 | 0.978 |  |
| modulation/width/width | 0.308 | 0.304 | 0.304 | 0.321 | 0.967 |  |
| modulation/pingPong/constant | 2.34 | 2.33 | 2.37 | 2.47 | 0.976 |  |
| modulation/pingPong/time | 4.78 | 4.81 | 4.78 | 5.06 | 0.975 |  |
| modulation/pingPong/feedback | 3.23 | 3.33 | 3.32 | 3.40 | 1.004 |  |
| modulation/pingPong/mix | 3.29 | 3.31 | 3.31 | 3.41 | 0.989 |  |
| modulation/send/constant | 0.050 | 0.046 | 0.049 | 0.054 | 0.919 |  |
| modulation/send/amount | 0.348 | 0.347 | 0.343 | 0.363 | 0.969 |  |
| modulation/control/constant | 0.073 | 0.073 | 0.072 | 0.076 | 0.976 |  |
| modulation/control/value | 0.812 | 0.805 | 0.808 | 0.848 | 0.972 |  |
| modulation/control/min | 0.812 | 0.807 | 0.805 | 0.836 | 0.978 |  |
| modulation/control/max | 0.812 | 0.812 | 0.805 | 0.842 | 0.977 |  |
| modulation/control/step | 0.932 | 0.925 | 0.922 | 1.00 | 0.955 |  |
| modulation/control/default | 0.810 | 0.803 | 0.803 | 0.830 | 0.980 |  |
| modulation/xyPad/constant | 0.139 | 0.139 | 0.139 | 0.145 | 0.978 |  |
| modulation/xyPad/x | 1.02 | 1.02 | 1.02 | 1.06 | 0.978 |  |
| modulation/xyPad/xMin | 1.03 | 1.02 | 1.02 | 1.05 | 0.985 |  |
| modulation/xyPad/xMax | 1.02 | 1.02 | 1.02 | 1.08 | 0.976 |  |
| modulation/xyPad/xStep | 1.20 | 1.21 | 1.21 | 1.27 | 0.976 |  |
| modulation/xyPad/xDefault | 1.02 | 1.02 | 1.01 | 1.09 | 0.966 |  |
| modulation/xyPad/y | 1.03 | 1.02 | 1.02 | 1.09 | 0.962 |  |
| modulation/xyPad/yMin | 1.03 | 1.02 | 1.02 | 1.09 | 0.964 |  |
| modulation/xyPad/yMax | 1.03 | 1.02 | 1.03 | 1.09 | 0.969 |  |
| modulation/xyPad/yStep | 1.15 | 1.16 | 1.14 | 1.22 | 0.973 |  |
| modulation/xyPad/yDefault | 1.04 | 1.02 | 1.02 | 1.09 | 0.958 |  |
| modulation/switch/constant | 0.049 | 0.047 | 0.047 | 0.050 | 0.953 |  |
| modulation/switch/offValue | 1.34 | 1.30 | 1.31 | 1.38 | 0.956 |  |
| modulation/switch/onValue | 1.33 | 1.31 | 1.30 | 1.38 | 0.964 |  |
| modulation/switch/pulse | 1.35 | 1.31 | 1.31 | 1.38 | 0.957 |  |
| modulation/selector/constant | 0.043 | 0.042 | 0.042 | 0.044 | 0.960 |  |
| modulation/selector/index | 0.780 | 0.767 | 0.766 | 0.815 | 0.960 |  |
| modulation/selector/count | 0.814 | 0.783 | 0.776 | 0.830 | 0.948 |  |
| modulation/led/constant | 0.013 | 0.012 | 0.012 | 0.013 | 0.953 |  |
| modulation/led/threshold | 0.016 | 0.016 | 0.016 | 0.017 | 0.947 |  |
| modulation/led/low | 0.016 | 0.016 | 0.016 | 0.017 | 0.961 |  |
| modulation/led/high | 0.016 | 0.016 | 0.016 | 0.017 | 0.970 |  |
| modulation/display/constant | 0.013 | 0.012 | 0.013 | 0.013 | 0.963 |  |
| modulation/display/decimals | 0.016 | 0.016 | 0.016 | 0.017 | 0.948 |  |
| modulation/bar/constant | 0.013 | 0.013 | 0.012 | 0.013 | 0.974 |  |
| modulation/bar/min | 0.016 | 0.016 | 0.016 | 0.016 | 0.977 |  |
| modulation/bar/max | 0.016 | 0.016 | 0.016 | 0.016 | 0.965 |  |
| modulation/add/constant | 0.362 | 0.357 | 0.356 | 0.377 | 0.964 |  |
| modulation/add/a | 0.474 | 0.463 | 0.467 | 0.491 | 0.964 |  |
| modulation/add/b | 0.473 | 0.464 | 0.464 | 0.493 | 0.960 |  |
| modulation/multiply/constant | 0.358 | 0.355 | 0.356 | 0.374 | 0.973 |  |
| modulation/multiply/a | 0.466 | 0.464 | 0.465 | 0.488 | 0.974 |  |
| modulation/multiply/b | 0.468 | 0.464 | 0.465 | 0.490 | 0.970 |  |
| modulation/invert/constant | 0.276 | 0.276 | 0.275 | 0.290 | 0.972 |  |
| modulation/invert/in | 0.353 | 0.347 | 0.346 | 0.368 | 0.961 |  |
| modulation/min/constant | 0.362 | 0.355 | 0.357 | 0.375 | 0.966 |  |
| modulation/min/a | 0.473 | 0.465 | 0.464 | 0.487 | 0.968 |  |
| modulation/min/b | 0.474 | 0.466 | 0.465 | 0.483 | 0.973 |  |
| modulation/max/constant | 0.363 | 0.356 | 0.356 | 0.368 | 0.975 |  |
| modulation/max/a | 0.473 | 0.463 | 0.464 | 0.484 | 0.969 |  |
| modulation/max/b | 0.473 | 0.464 | 0.464 | 0.481 | 0.972 |  |
| modulation/clamp/constant | 0.293 | 0.287 | 0.285 | 0.297 | 0.971 |  |
| modulation/clamp/in | 0.365 | 0.358 | 0.359 | 0.377 | 0.966 |  |
| modulation/clamp/min | 3.85 | 3.74 | 3.72 | 3.93 | 0.959 |  |
| modulation/clamp/max | 4.02 | 3.82 | 3.89 | 4.08 | 0.952 |  |
| modulation/mapRange/constant | 0.515 | 0.504 | 0.506 | 0.533 | 0.963 |  |
| modulation/mapRange/in | 0.588 | 0.574 | 0.574 | 0.605 | 0.962 |  |
| modulation/mapRange/inMin | 4.29 | 4.12 | 4.12 | 4.36 | 0.954 |  |
| modulation/mapRange/inMax | 4.33 | 4.15 | 4.18 | 4.40 | 0.955 |  |
| modulation/mapRange/outMin | 4.48 | 4.35 | 4.37 | 4.63 | 0.957 |  |
| modulation/mapRange/outMax | 4.57 | 4.49 | 4.49 | 4.75 | 0.964 |  |
| modulation/quantize/constant | 0.490 | 0.497 | 0.485 | 0.523 | 0.970 |  |
| modulation/quantize/in | 0.537 | 0.524 | 0.571 | 0.587 | 0.974 |  |
| modulation/quantize/step | 5.00 | 5.06 | 4.91 | 5.17 | 0.980 |  |
| modulation/quantize/offset | 4.98 | 4.94 | 4.89 | 5.15 | 0.971 |  |
| modulation/smooth/constant | 0.862 | 0.612 | 0.613 | 0.643 | 0.814 |  |
| modulation/smooth/in | 0.699 | 0.685 | 0.685 | 0.721 | 0.964 |  |
| modulation/smooth/time | 0.992 | 0.988 | 0.982 | 1.05 | 0.967 |  |
| modulation/smooth/rate | 5.17 | 5.32 | 5.03 | 5.56 | 0.965 |  |
| modulation/mix/constant | 0.444 | 0.435 | 0.436 | 0.463 | 0.959 |  |
| modulation/mix/a | 0.592 | 0.580 | 0.581 | 0.614 | 0.963 |  |
| modulation/mix/b | 0.588 | 0.579 | 0.583 | 0.611 | 0.969 |  |
| modulation/mix/t | 0.590 | 0.583 | 0.581 | 0.613 | 0.967 |  |
| modulation/compare/constant | 0.713 | 0.708 | 0.719 | 0.747 | 0.978 |  |
| modulation/compare/a | 0.831 | 0.818 | 0.821 | 0.847 | 0.977 |  |
| modulation/compare/b | 0.836 | 0.815 | 0.813 | 0.848 | 0.966 |  |
| modulation/midiToHz/constant | 0.927 | 0.910 | 0.909 | 0.955 | 0.966 |  |
| modulation/midiToHz/note | 1.00 | 0.981 | 0.982 | 1.03 | 0.965 |  |
| modulation/midiToHz/tuning | 4.88 | 4.77 | 4.76 | 5.02 | 0.963 |  |
| modulation/hzToMidi/constant | 1.04 | 1.02 | 1.02 | 1.08 | 0.962 |  |
| modulation/hzToMidi/hz | 1.11 | 1.08 | 1.08 | 1.14 | 0.959 |  |
| modulation/hzToMidi/tuning | 6.43 | 6.28 | 6.34 | 6.65 | 0.964 |  |
| modulation/subtract/constant | 0.366 | 0.356 | 0.356 | 0.376 | 0.959 |  |
| modulation/subtract/a | 0.477 | 0.462 | 0.466 | 0.493 | 0.957 |  |
| modulation/subtract/b | 0.481 | 0.464 | 0.464 | 0.489 | 0.957 |  |
| modulation/divide/constant | 0.459 | 0.441 | 0.440 | 0.462 | 0.956 |  |
| modulation/divide/a | 0.572 | 0.548 | 0.549 | 0.577 | 0.955 |  |
| modulation/divide/b | 0.580 | 0.547 | 0.549 | 0.579 | 0.946 |  |
| modulation/abs/constant | 0.287 | 0.276 | 0.275 | 0.290 | 0.954 |  |
| modulation/abs/in | 0.359 | 0.347 | 0.346 | 0.367 | 0.953 |  |
| modulation/constant/constant | 0.052 | 0.051 | 0.051 | 0.054 | 0.958 |  |
| modulation/constant/value | 3.46 | 3.40 | 3.42 | 3.56 | 0.971 |  |
| modulation/semitonesToRatio/constant | 1.49 | 1.46 | 1.46 | 1.53 | 0.965 |  |
| modulation/semitonesToRatio/st | 1.58 | 1.53 | 1.53 | 1.61 | 0.955 |  |
| modulation/ratioToSemitones/constant | 0.964 | 0.947 | 0.951 | 0.997 | 0.968 |  |
| modulation/ratioToSemitones/ratio | 1.03 | 1.02 | 1.02 | 1.07 | 0.970 |  |
| modulation/dbToGain/constant | 1.71 | 1.71 | 1.71 | 1.82 | 0.970 |  |
| modulation/dbToGain/db | 1.79 | 1.79 | 1.78 | 1.89 | 0.971 |  |
| modulation/gainToDb/constant | 1.57 | 1.55 | 1.55 | 1.63 | 0.971 |  |
| modulation/gainToDb/gain | 1.64 | 1.62 | 1.62 | 1.72 | 0.967 |  |
| modulation/hzToMs/constant | 0.485 | 0.475 | 0.501 | 0.519 | 0.973 |  |
| modulation/hzToMs/hz | 0.560 | 0.564 | 0.567 | 0.572 | 0.998 |  |
| modulation/msToHz/constant | 0.491 | 0.491 | 0.494 | 0.545 | 0.952 |  |
| modulation/msToHz/ms | 0.562 | 0.562 | 0.562 | 0.607 | 0.961 |  |
| modulation/sampleHold/constant | 0.627 | 0.626 | 0.627 | 0.664 | 0.970 |  |
| modulation/sampleHold/in | 0.740 | 0.735 | 0.734 | 0.778 | 0.968 |  |
| modulation/sampleHold/trigger | 0.753 | 0.736 | 0.736 | 0.773 | 0.965 |  |
| modulation/schmitt/constant | 0.925 | 0.921 | 0.910 | 0.928 | 0.988 |  |
| modulation/schmitt/in | 1.04 | 1.01 | 1.02 | 1.05 | 0.973 |  |
| modulation/schmitt/high | 1.06 | 1.01 | 1.02 | 1.10 | 0.939 |  |
| modulation/schmitt/low | 1.05 | 1.05 | 1.05 | 1.14 | 0.962 |  |
| modulation/edge/constant | 0.464 | 0.454 | 0.454 | 0.477 | 0.966 |  |
| modulation/edge/in | 0.539 | 0.523 | 0.520 | 0.542 | 0.965 |  |
| modulation/edge/pulse | 4.30 | 4.15 | 4.18 | 4.35 | 0.963 |  |
| modulation/flipFlop/constant | 0.853 | 0.844 | 0.841 | 0.870 | 0.978 |  |
| modulation/flipFlop/trigger | 0.965 | 0.948 | 0.949 | 1.01 | 0.962 |  |
| modulation/flipFlop/reset | 0.969 | 0.949 | 0.948 | 0.988 | 0.969 |  |
| modulation/counter/constant | 0.837 | 0.820 | 0.819 | 0.859 | 0.966 |  |
| modulation/counter/trigger | 0.950 | 0.928 | 0.931 | 0.963 | 0.972 |  |
| modulation/counter/reset | 0.951 | 0.930 | 0.932 | 0.968 | 0.970 |  |
| modulation/counter/limit | 4.06 | 4.00 | 3.99 | 4.12 | 0.978 |  |
| modulation/clock/constant | 0.484 | 0.474 | 0.474 | 0.489 | 0.975 |  |
| modulation/clock/reset | 0.559 | 0.549 | 0.546 | 0.565 | 0.975 |  |
| modulation/clock/rate | 4.15 | 4.15 | 4.15 | 4.23 | 0.991 |  |
| modulation/clock/width | 4.39 | 4.33 | 4.30 | 4.56 | 0.964 |  |
| modulation/divider/constant | 0.848 | 0.832 | 0.842 | 0.873 | 0.972 |  |
| modulation/divider/in | 0.953 | 0.940 | 0.951 | 0.998 | 0.969 |  |
| modulation/divider/reset | 0.950 | 0.940 | 0.950 | 0.993 | 0.973 |  |
| modulation/divider/by | 3.98 | 4.10 | 4.03 | 4.20 | 0.994 |  |
| modulation/controlDelay/constant | 0.888 | 0.887 | 0.885 | 0.929 | 0.975 |  |
| modulation/controlDelay/in | 0.956 | 0.954 | 0.954 | 1.01 | 0.972 |  |
| modulation/controlDelay/time | 4.85 | 4.79 | 4.77 | 5.02 | 0.968 |  |
| modulation/follower/constant | 0.546 | 0.529 | 0.532 | 0.575 | 0.946 |  |
| modulation/follower/attack | 0.828 | 0.825 | 0.804 | 0.867 | 0.962 |  |
| modulation/follower/release | 0.862 | 0.855 | 0.850 | 0.893 | 0.972 |  |
| modulation/level/constant | 1.84 | 1.79 | 1.78 | 1.89 | 0.958 |  |
| modulation/level/time | 2.02 | 1.99 | 1.97 | 2.11 | 0.961 |  |
| modulation/pitch/constant | 11.59 | 11.36 | 11.32 | 12.05 | 0.959 |  |
| modulation/pitch/low | 11.27 | 11.08 | 11.04 | 11.59 | 0.967 |  |
| modulation/pitch/high | 12.27 | 11.96 | 11.92 | 12.60 | 0.960 |  |
| modulation/pitch/threshold | 12.27 | 11.98 | 11.93 | 12.58 | 0.962 |  |
| modulation/audioSelector/constant | 0.111 | 0.108 | 0.109 | 0.114 | 0.966 |  |
| modulation/audioSelector/index | 0.119 | 0.115 | 0.115 | 0.123 | 0.953 |  |
| modulation/audioSelector/fade | 0.113 | 0.110 | 0.110 | 0.116 | 0.961 |  |
| modulation/audioRouter/constant | 0.103 | 0.099 | 0.099 | 0.104 | 0.956 |  |
| modulation/audioRouter/index | 0.111 | 0.107 | 0.107 | 0.112 | 0.960 |  |
| modulation/audioRouter/fade | 0.105 | 0.102 | 0.102 | 0.107 | 0.965 |  |
| modulation/crossfader/constant | 0.132 | 0.127 | 0.128 | 0.135 | 0.958 |  |
| modulation/crossfader/position | 0.926 | 0.923 | 0.929 | 0.972 | 0.976 |  |
| modulation/audioSwitch/constant | 0.101 | 0.098 | 0.098 | 0.102 | 0.968 |  |
| modulation/audioSwitch/on | 0.103 | 0.101 | 0.101 | 0.106 | 0.963 |  |
| modulation/audioSwitch/fade | 0.103 | 0.100 | 0.100 | 0.105 | 0.964 |  |
| modulation/add/unwired | 0.053 | 0.051 | 0.052 | 0.054 | 0.959 |  |
| modulation/add/a/unwired | 0.553 | 0.536 | 0.538 | 0.562 | 0.963 |  |
| modulation/add/b/unwired | 0.538 | 0.539 | 0.538 | 0.567 | 0.974 |  |
| modulation/multiply/unwired | 0.050 | 0.051 | 0.050 | 0.054 | 0.967 |  |
| modulation/multiply/a/unwired | 0.544 | 0.538 | 0.538 | 0.570 | 0.965 |  |
| modulation/multiply/b/unwired | 0.544 | 0.538 | 0.538 | 0.573 | 0.963 |  |
| modulation/invert/unwired | 0.071 | 0.070 | 0.070 | 0.074 | 0.963 |  |
| modulation/invert/in/unwired | 0.451 | 0.442 | 0.442 | 0.467 | 0.963 |  |
| modulation/min/unwired | 0.052 | 0.050 | 0.051 | 0.054 | 0.949 |  |
| modulation/min/a/unwired | 0.547 | 0.535 | 0.534 | 0.567 | 0.961 |  |
| modulation/min/b/unwired | 0.546 | 0.537 | 0.537 | 0.566 | 0.965 |  |
| modulation/max/unwired | 0.051 | 0.050 | 0.051 | 0.055 | 0.955 |  |
| modulation/max/a/unwired | 0.544 | 0.536 | 0.535 | 0.563 | 0.967 |  |
| modulation/max/b/unwired | 0.546 | 0.536 | 0.536 | 0.566 | 0.964 |  |
| modulation/clamp/unwired | 0.061 | 0.060 | 0.059 | 0.063 | 0.955 |  |
| modulation/clamp/in/unwired | 0.461 | 0.452 | 0.452 | 0.479 | 0.961 |  |
| modulation/mapRange/unwired | 0.079 | 0.077 | 0.079 | 0.079 | 0.989 |  |
| modulation/mapRange/in/unwired | 0.689 | 0.674 | 0.674 | 0.711 | 0.963 |  |
| modulation/quantize/unwired | 0.065 | 0.064 | 0.065 | 0.067 | 0.983 |  |
| modulation/quantize/in/unwired | 0.514 | 0.503 | 0.503 | 0.532 | 0.961 |  |
| modulation/smooth/unwired | 0.835 | 0.588 | 0.590 | 0.622 | 0.809 |  |
| modulation/smooth/in/unwired | 1.03 | 0.781 | 0.781 | 0.827 | 0.842 |  |
| modulation/mix/unwired | 0.080 | 0.080 | 0.079 | 0.082 | 0.976 |  |
| modulation/mix/a/unwired | 0.645 | 0.632 | 0.632 | 0.669 | 0.962 |  |
| modulation/mix/b/unwired | 0.646 | 0.631 | 0.633 | 0.678 | 0.955 |  |
| modulation/mix/t/unwired | 0.644 | 0.633 | 0.629 | 0.673 | 0.959 |  |
| modulation/compare/unwired | 0.052 | 0.050 | 0.054 | 0.056 | 0.973 |  |
| modulation/compare/a/unwired | 0.561 | 0.554 | 0.553 | 0.585 | 0.966 |  |
| modulation/compare/b/unwired | 0.564 | 0.553 | 0.554 | 0.588 | 0.961 |  |
| modulation/midiToHz/unwired | 0.059 | 0.057 | 0.059 | 0.065 | 0.931 |  |
| modulation/midiToHz/note/unwired | 1.03 | 1.00 | 1.01 | 1.06 | 0.960 |  |
| modulation/hzToMidi/unwired | 0.064 | 0.058 | 0.060 | 0.067 | 0.895 |  |
| modulation/hzToMidi/hz/unwired | 1.25 | 1.19 | 1.20 | 1.26 | 0.953 |  |
| modulation/subtract/unwired | 0.053 | 0.050 | 0.053 | 0.056 | 0.946 |  |
| modulation/subtract/a/unwired | 0.567 | 0.537 | 0.537 | 0.568 | 0.947 |  |
| modulation/subtract/b/unwired | 0.563 | 0.538 | 0.537 | 0.569 | 0.950 |  |
| modulation/divide/unwired | 0.056 | 0.053 | 0.055 | 0.060 | 0.924 |  |
| modulation/divide/a/unwired | 0.637 | 0.622 | 0.622 | 0.660 | 0.959 |  |
| modulation/divide/b/unwired | 0.636 | 0.621 | 0.622 | 0.659 | 0.960 |  |
| modulation/abs/unwired | 0.049 | 0.047 | 0.047 | 0.052 | 0.939 |  |
| modulation/abs/in/unwired | 0.452 | 0.441 | 0.443 | 0.469 | 0.960 |  |
| modulation/semitonesToRatio/unwired | 0.053 | 0.052 | 0.054 | 0.057 | 0.966 |  |
| modulation/semitonesToRatio/st/unwired | 0.993 | 0.973 | 0.976 | 1.04 | 0.961 |  |
| modulation/ratioToSemitones/unwired | 0.053 | 0.052 | 0.052 | 0.055 | 0.965 |  |
| modulation/ratioToSemitones/ratio/unwired | 1.11 | 1.08 | 1.08 | 1.15 | 0.962 |  |
| modulation/dbToGain/unwired | 0.053 | 0.052 | 0.053 | 0.058 | 0.942 |  |
| modulation/dbToGain/db/unwired | 1.41 | 1.40 | 1.38 | 1.48 | 0.962 |  |
| modulation/gainToDb/unwired | 0.053 | 0.052 | 0.053 | 0.056 | 0.965 |  |
| modulation/gainToDb/gain/unwired | 1.41 | 1.40 | 1.40 | 1.49 | 0.965 |  |
| modulation/hzToMs/unwired | 0.054 | 0.052 | 0.051 | 0.055 | 0.956 |  |
| modulation/hzToMs/hz/unwired | 0.476 | 0.466 | 0.464 | 0.490 | 0.962 |  |
| modulation/msToHz/unwired | 0.053 | 0.051 | 0.051 | 0.055 | 0.946 |  |
| modulation/msToHz/ms/unwired | 0.475 | 0.465 | 0.464 | 0.493 | 0.960 |  |
| modulation/sampleHold/unwired | 0.564 | 0.547 | 0.547 | 0.582 | 0.955 |  |
| modulation/sampleHold/in/unwired | 0.815 | 0.773 | 0.776 | 0.822 | 0.946 |  |
| modulation/sampleHold/trigger/unwired | 0.847 | 0.805 | 0.803 | 0.851 | 0.948 |  |
| modulation/schmitt/unwired | 0.455 | 0.440 | 0.441 | 0.466 | 0.957 |  |
| modulation/schmitt/in/unwired | 0.722 | 0.701 | 0.699 | 0.739 | 0.958 |  |
| modulation/schmitt/high/unwired | 0.719 | 0.703 | 0.699 | 0.739 | 0.962 |  |
| modulation/schmitt/low/unwired | 0.717 | 0.701 | 0.699 | 0.740 | 0.961 |  |
| modulation/edge/unwired | 0.439 | 0.432 | 0.432 | 0.455 | 0.966 |  |
| modulation/edge/in/unwired | 0.634 | 0.619 | 0.617 | 0.654 | 0.960 |  |
| modulation/flipFlop/unwired | 0.728 | 0.724 | 0.720 | 0.763 | 0.968 |  |
| modulation/flipFlop/trigger/unwired | 1.01 | 0.991 | 0.989 | 1.04 | 0.965 |  |
| modulation/flipFlop/reset/unwired | 0.992 | 0.978 | 0.972 | 1.03 | 0.963 |  |
| modulation/counter/unwired | 0.714 | 0.709 | 0.708 | 0.751 | 0.967 |  |
| modulation/counter/trigger/unwired | 0.983 | 0.971 | 0.970 | 1.03 | 0.966 |  |
| modulation/counter/reset/unwired | 0.976 | 0.967 | 0.966 | 1.03 | 0.966 |  |
| modulation/clock/unwired | 0.424 | 0.419 | 0.419 | 0.443 | 0.966 |  |
| modulation/clock/reset/unwired | 0.650 | 0.644 | 0.643 | 0.681 | 0.967 |  |
| modulation/divider/unwired | 0.696 | 0.690 | 0.703 | 0.729 | 0.977 |  |
| modulation/divider/in/unwired | 0.997 | 0.985 | 0.988 | 1.04 | 0.971 |  |
| modulation/divider/reset/unwired | 0.968 | 0.954 | 0.963 | 1.00 | 0.972 |  |
| modulation/controlDelay/unwired | 0.865 | 0.854 | 0.853 | 0.904 | 0.965 |  |
| modulation/controlDelay/in/unwired | 1.06 | 1.05 | 1.05 | 1.11 | 0.968 |  |
| automation/empty-graph | 0.842 | 0.825 | 0.827 | 0.883 | 0.957 |  |
| automation/gain/constant | 0.969 | 0.951 | 0.952 | 1.01 | 0.960 |  |
| automation/gain/automated | 1.23 | 1.21 | 1.21 | 1.28 | 0.964 |  |
| automation/filter/constant | 1.34 | 1.45 | 1.46 | 1.41 | 1.059 |  |
| automation/filter/automated | 1.76 | 1.92 | 1.92 | 1.85 | 1.063 |  |
| automation/oscillator/constant | 2.01 | 1.09 | 1.09 | 2.07 | 0.533 | <10% |
| automation/oscillator/automated | 3.27 | 2.41 | 2.42 | 3.39 | 0.725 | <10% |
| automation/lfo/constant | 3.28 | 3.40 | 3.42 | 3.43 | 1.016 |  |
| automation/lfo/automated | 3.91 | 4.09 | 4.09 | 4.09 | 1.021 |  |
| route/gain/gain/constant | 1.15 | 1.13 | 1.13 | 1.20 | 0.962 |  |
| route/gain/gain | 3.96 | 4.07 | 4.07 | 4.17 | 1.001 |  |
| route/filter/cutoff/constant | 1.55 | 1.67 | 1.67 | 1.64 | 1.045 |  |
| route/filter/cutoff | 4.75 | 5.07 | 5.04 | 5.07 | 1.029 |  |
| route/oscillator/pitch/constant | 2.16 | 1.26 | 1.26 | 2.25 | 0.570 | <10% |
| route/oscillator/pitch | 5.91 | 5.24 | 5.27 | 6.22 | 0.866 | <10% |
| route/oscillator/detune/constant | 2.18 | 1.26 | 1.25 | 2.26 | 0.565 | <10% |
| route/oscillator/detune | 5.94 | 5.26 | 5.24 | 6.18 | 0.866 | <10% |
| route/sampler/pitch/constant | 2.81 | 2.71 | 2.71 | 2.90 | 0.950 |  |
| route/sampler/pitch | 7.92 | 8.61 | 8.03 | 8.55 | 1.010 |  |
| route/comb/pitch/constant | 2.12 | 2.09 | 2.14 | 2.21 | 0.976 |  |
| route/comb/pitch | 7.53 | 11.73 | 11.93 | 8.09 | 1.515 | >10% |

Only in A (1):

| row | 1-A | 4-A |
|---|---:|---:|
| modulation/filter/resonance | 0.741 | 0.757 |

Only in B (15):

| row | 2-B | 3-B |
|---|---:|---:|
| modulation/oscillator/width | 0.928 | 0.936 |
| modulation/oscillator/phase | 0.866 | 0.870 |
| modulation/envelope/delay | 0.942 | 0.933 |
| modulation/envelope/hold | 0.977 | 0.975 |
| modulation/envelope/attackCurve | 0.861 | 0.863 |
| modulation/envelope/decayCurve | 0.921 | 0.918 |
| modulation/envelope/releaseCurve | 0.900 | 0.899 |
| modulation/envelope/velocity | 1.03 | 1.03 |
| modulation/filter/res | 1.79 | 1.78 |
| modulation/filter/drive | 5.92 | 5.95 |
| modulation/comb/position | 5.07 | 5.15 |
| modulation/lfo/phase | 3.26 | 3.22 |
| modulation/lfo/fade | 3.48 | 3.44 |
| route/oscillator/width/constant | 1.56 | 1.57 |
| route/oscillator/width | 5.82 | 5.80 |

## alloc

* 1-A: load 4.7/12.3/14.5 → 10.7/11.5/13.8
* 2-B: load 3.6/6.2/10.5 → 4.6/5.5/9.6
* 3-B: load 3.6/4.3/7.6 → 5.5/4.5/7.2
* 4-A: load 3.0/3.3/5.6 → 3.2/3.2/5.3

| row | 1-A | 2-B | 3-B | 4-A | B/A | |
|---|---:|---:|---:|---:|---:|---|
| alloc/scene/low-light/7-drop | 0.769 | 4.74 | 0.594 | 0.661 | 3.726 |  |
| alloc/scene/steal | 0.837 | 0.768 | 0.837 | 0.837 | 0.959 |  |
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
| alloc/scene/session-audio | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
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
| alloc/scene/switch | 0.000 | 0.000 | 0.000 | 0.000 | 1.000 |  |
| alloc/scene/switch-bypass | 0.455 | 0.000 | 1.06 | 0.455 | 1.159 |  |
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
