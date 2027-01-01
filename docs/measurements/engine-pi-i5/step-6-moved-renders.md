# Engine PI, I5 step 6: the renders the filter moved

**What this is.** Every render of the reference set (61) rendered with step 6's working tree, compared with step 5's working set
(`references.json` here, commit `c158333`), render by render: the largest frame difference, and the golden harness's own check
between the two (settled: 28 third-octave bands within 1 dB, the renders lined up within a block; stochastic: the average spectrum
within 6 dB, for the renders with seeded random sources). The plan's "Goldens, and listening": every render with a moved cutoff moves
on purpose; the set is retaken at the step's commit, after `review-dsp` has read this list, and the owner listens to the oscillator and
the filter together after this step (decision 26).

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts <folder>
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-render-sets.ts renders/c158333cc945168eed645028752e5403a1b9e0a2 <folder> <out.json>
```

## Summary

61 renders: **11 identical, 49 moved within the golden check, 1 beyond it.**

* **Identical (11)**: the renders with no filter, or none on their path (the FM bell and the sine sub twice, the widener twice, the
  knocks, the sub, the Mallet's bells and drops, the wander).
* **A static filter lands on the same Q** (`res = 1 − 0.5 / Q`, the content converted value by value with `resOfQ`, `builder.ts`):
  the renders whose filters hold still differ by rounding alone, the state-variable filter's arithmetic against the biquad's, at most
  2.9e-7 (the low cut twice, the DJ filter, the haze, the room, both halls, the echo, the synced delay twice, the hats, the clap, the
  shaker, the crash, the rain, the dust: 4.5e-8 to 2.9e-7, every band within 0.0 dB). At rest each mode is the biquad's response
  (the quality test: within 0.0013 dB at 31 frequencies, every mode).
* **A cutoff that moves** (a route from an LFO or an envelope, a bound knob that moves) now gets its coefficient every frame where it
  took one every 16 frames, at the stretch's last frame (BACKLOG X8 and X20, both closed by this step), and the state of the structure is the signal's level, where
  the direct-form biquad's state put energy of its own in as its cutoff moved (X8's thump). Slow sweeps move by 1e-5 to 1e-4 (the
  pad, the drone, the wind, Glass Rain's fog, rain and clearing); swept resonant cutoffs by 1e-3 to 7e-2 at their attacks (the noise
  sweep twice, the ticks, the demo's three scenes, the break, the riser, Glass Rain's glass, garden and storm, the pluck, the organ
  stab, the expressive lead twice, the bass, the basic synth twice), each within 0.6 dB in every band and at its level to 0.05 dB.
* **The kick and what carries it** (within the check, the largest moves): the Factory's kick reads **−1.26 dB** (−12.99 to −14.25
  dBFS; stochastic, 4.1 dB in one band, limit 6), and Low Light's seven scenes with the kick **−0.69 to −1.14 dB** (4.4 dB in one band
  at most); the break, which has no kick, moved 8.5e-3 and kept its level. The kick's ring is a lowpass at Q 7 whose cutoff an
  envelope drops 1.5 octaves (*Punch*) at each hit. The cause is the structure, not the cadence: the same state-variable filter
  given the cutoff once per 16 frames at each stretch's last frame, as before (a diagnostic build, not kept), reads −1.06 dB on the
  kick and −0.96 dB on the intro; the read per frame adds about 0.2 dB of it. What the kick loses is the energy the biquad added as its
  cutoff fell, the thump the random-notes probe measures (8 to 27 times the input's peak on the biquad, 1.03 now).
* **Beyond the check (1)**: the Factory's ***heart*** (settled; level −16.29 to −16.70 dBFS, −0.41 dB) reads **2.9 dB** in one band,
  40 to 100 Hz at 4.096 s near its end, −34.5 to −37.5 dBFS. Its ring is the same kind as the kick's (Glass Rain's heart: a lowpass at 55 Hz, Q 5,
  its cutoff dropped 1.1 octaves by an envelope, *Dive*, at each beat), and so is the cause: the diagnostic build with the old cadence reads 2.6 dB in the same
  band and −0.22 dB of level, so most of it is the biquad's added energy going, a little the read per frame.
* **What did not move a render**: `drive` (0 in all the content: the stage is left out, bit for bit), *High* (no render is at it),
  `res` 1 (none of the content reaches it: the highest static Q is 7, `res` 0.93, and a knob's top Q 16, `res` 0.97).
* **Rework round 1** (the bound over `res` 0.95, the five modes at Q 50, the follower, the gain and key-tracking buffers that move
  nothing taken off the per-frame path, the knobs' curves written as they act): rendered again and compared with `c158333` by the same
  commands, the set reads the same, render by render, to the precision of the table below (every largest difference, band figure and
  level): **no render moved because of the bound**. No render's filter is over 0.95: the statics stop at `res` 0.93 (the kick's Ring,
  Q 7), and the knobs whose top is over 0.95 (the kick's Ring at Q 16, 0.969; the noise sweep's and the pluck's Resonance at Q 12, 0.958)
  sit at their stored values in the set; turned to their top they reach the bound, where a ring is held under its ceiling. The knobs bound to `res` that
  said `log` over a range from 0 were linear already (a log curve needs a minimum above 0), so writing `linear` moves nothing.
* **Rework round 2** (the bound rebuilt from the analysis: the fall-back towards Q 10 over a ceiling of the input's level plus its level
  now, the growth at 1 by a gain on the state, at 24 dB the second section alone; *Randomize*'s cap reaching through a bound knob):
  rendered again and compared with `c158333` by the same commands, **61 renders: 11 identical, 49 moved within the golden check, 1
  beyond it**, the table below unchanged; and against the step's first renders (taken before round 1), all 61 bit for bit the same.
  **No render moved because of this round**: no frame of the content's filters is over 0.95 (the statics stop at 0.93; the knobs that
  reach 0.969 sit at their stored values in the set).

## Every render

| Render | Verdict | Largest difference | The golden check between the two | Level before → after (dBFS) |
|---|---|---|---|---|
| `low-light/scene-1-intro` | stochastic, passes | 6.40e-01 | max band difference 4.4 dB, mean 0.42 dB over 48 bands (limit 6 dB) | -18.99 → -20.13 |
| `low-light/scene-2-groove` | stochastic, passes | 6.09e-01 | max band difference 2.2 dB, mean 0.30 dB over 48 bands (limit 6 dB) | -17.91 → -18.76 |
| `low-light/scene-3-stab` | stochastic, passes | 6.25e-01 | max band difference 1.2 dB, mean 0.24 dB over 48 bands (limit 6 dB) | -17.82 → -18.66 |
| `low-light/scene-4-hook` | stochastic, passes | 6.18e-01 | max band difference 1.2 dB, mean 0.22 dB over 48 bands (limit 6 dB) | -17.78 → -18.61 |
| `low-light/scene-5-break` | stochastic, passes | 8.47e-03 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -21.39 → -21.39 |
| `low-light/scene-6-build` | stochastic, passes | 6.48e-01 | max band difference 1.4 dB, mean 0.14 dB over 48 bands (limit 6 dB) | -18.61 → -19.34 |
| `low-light/scene-7-drop` | stochastic, passes | 6.17e-01 | max band difference 1.0 dB, mean 0.18 dB over 48 bands (limit 6 dB) | -17.18 → -17.87 |
| `low-light/scene-8-outro` | stochastic, passes | 6.30e-01 | max band difference 2.1 dB, mean 0.28 dB over 48 bands (limit 6 dB) | -18.02 → -18.85 |
| `glass-rain/scene-1-fog` | stochastic, passes | 2.62e-05 | max band difference 0.0 dB, mean 0.00 dB over 40 bands (limit 6 dB) | -27.27 → -27.27 |
| `glass-rain/scene-2-rain` | stochastic, passes | 2.54e-05 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -26.00 → -26.00 |
| `glass-rain/scene-3-glass` | stochastic, passes | 1.93e-02 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -19.93 → -19.95 |
| `glass-rain/scene-4-garden` | stochastic, passes | 2.70e-02 | max band difference 0.1 dB, mean 0.01 dB over 48 bands (limit 6 dB) | -19.34 → -19.38 |
| `glass-rain/scene-5-storm` | stochastic, passes | 3.12e-02 | max band difference 0.1 dB, mean 0.01 dB over 48 bands (limit 6 dB) | -18.77 → -18.82 |
| `glass-rain/scene-6-clearing` | stochastic, passes | 2.32e-05 | max band difference 0.0 dB, mean 0.00 dB over 38 bands (limit 6 dB) | -20.69 → -20.69 |
| `demo/scene-1` | settled, passes | 3.31e-03 | max band difference 0.1 dB, mean 0.04 dB over 1212 bands, aligned by 0 frames (limit 1 dB) | -18.01 → -18.00 |
| `demo/scene-2` | settled, passes | 2.23e-03 | max band difference 0.1 dB, mean 0.04 dB over 974 bands, aligned by 0 frames (limit 1 dB) | -20.89 → -20.89 |
| `demo/scene-3` | settled, passes | 2.11e-03 | max band difference 0.1 dB, mean 0.04 dB over 862 bands, aligned by 0 frames (limit 1 dB) | -21.25 → -21.23 |
| `starters/basic-synth` | settled, passes | 6.99e-02 | max band difference 0.1 dB, mean 0.01 dB over 1366 bands, aligned by 0 frames (limit 1 dB) | -11.93 → -11.93 |
| `starters/fm-bell` | identical | 0 |  | -12.46 → -12.46 |
| `starters/noise-sweep` | stochastic, passes | 1.36e-03 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -24.95 → -24.95 |
| `starters/sine-sub` | identical | 0 |  | -8.49 → -8.49 |
| `starters/expressive-lead` | settled, passes | 4.96e-02 | max band difference 0.6 dB, mean 0.01 dB over 1530 bands, aligned by 0 frames (limit 1 dB) | -16.20 → -16.20 |
| `starters/synced-delay` | settled, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 876 bands, aligned by 0 frames (limit 1 dB) | -11.58 → -11.58 |
| `starters/low-cut` | settled, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 730 bands, aligned by 0 frames (limit 1 dB) | -9.96 → -9.96 |
| `starters/widener` | identical | 0 |  | -8.49 → -8.49 |
| `factory/drums/kick` | stochastic, passes | 2.46e-01 | max band difference 4.1 dB, mean 0.78 dB over 48 bands (limit 6 dB) | -12.99 → -14.25 |
| `factory/drums/clap` | stochastic, passes | 8.94e-08 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -28.18 → -28.18 |
| `factory/drums/hat` | stochastic, passes | 8.94e-08 | max band difference 0.0 dB, mean 0.00 dB over 34 bands (limit 6 dB) | -30.76 → -30.76 |
| `factory/drums/open-hat` | stochastic, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 38 bands (limit 6 dB) | -25.69 → -25.69 |
| `factory/drums/shaker` | stochastic, passes | 4.47e-08 | max band difference 0.0 dB, mean 0.00 dB over 38 bands (limit 6 dB) | -36.90 → -36.90 |
| `factory/drums/knocks` | identical | 0 |  | -20.64 → -20.64 |
| `factory/drums/crash` | stochastic, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -15.83 → -15.83 |
| `factory/drums/heart` | settled, **beyond** | 7.44e-02 | max band difference 2.9 dB, mean 0.24 dB over 328 bands, aligned by -1 frames (limit 1 dB); channel 0 moved most, at 4.096 s in band 40–100 Hz, -34.5 to -37.5 dBFS (reference to new) | -16.29 → -16.70 |
| `factory/bass/bass` | settled, passes | 6.07e-02 | max band difference 0.6 dB, mean 0.02 dB over 862 bands, aligned by 0 frames (limit 1 dB) | -10.60 → -10.60 |
| `factory/bass/sub` | identical | 0 |  | -12.77 → -12.77 |
| `factory/keys-and-synths/organ-stab` | stochastic, passes | 3.70e-02 | max band difference 0.2 dB, mean 0.03 dB over 34 bands (limit 6 dB) | -15.21 → -15.21 |
| `factory/keys-and-synths/pluck` | stochastic, passes | 2.87e-02 | max band difference 0.2 dB, mean 0.01 dB over 48 bands (limit 6 dB) | -23.61 → -23.61 |
| `factory/keys-and-synths/pad` | settled, passes | 8.50e-05 | max band difference 0.0 dB, mean 0.00 dB over 1316 bands, aligned by 0 frames (limit 1 dB) | -19.30 → -19.30 |
| `factory/generative/bells` | identical | 0 |  | -18.36 → -18.36 |
| `factory/generative/drops` | identical | 0 |  | -20.54 → -20.54 |
| `factory/generative/ticks` | stochastic, passes | 1.74e-03 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -25.38 → -25.38 |
| `factory/textures/drone` | stochastic, passes | 1.73e-05 | max band difference 0.0 dB, mean 0.00 dB over 30 bands (limit 6 dB) | -14.01 → -14.01 |
| `factory/textures/riser` | stochastic, passes | 9.84e-03 | max band difference 0.0 dB, mean 0.00 dB over 42 bands (limit 6 dB) | -16.52 → -16.52 |
| `factory/textures/dust` | stochastic, passes | 2.98e-08 | max band difference 0.0 dB, mean 0.00 dB over 26 bands (limit 6 dB) | -42.54 → -42.54 |
| `factory/textures/rain` | stochastic, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -24.49 → -24.49 |
| `factory/textures/wind` | stochastic, passes | 1.40e-05 | max band difference 0.0 dB, mean 0.00 dB over 34 bands (limit 6 dB) | -43.06 → -43.06 |
| `factory/effects/tracks/wander` | identical | 0 |  | -10.97 → -10.97 |
| `factory/effects/tracks/low-cut` | settled, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 730 bands, aligned by 0 frames (limit 1 dB) | -9.96 → -9.96 |
| `factory/effects/tracks/widener` | identical | 0 |  | -8.49 → -8.49 |
| `factory/effects/returns/room` | settled, passes | 1.94e-07 | max band difference 0.0 dB, mean 0.00 dB over 769 bands, aligned by 0 frames (limit 1 dB) | -8.94 → -8.94 |
| `factory/effects/returns/hall-low-light` | settled, passes | 1.79e-07 | max band difference 0.0 dB, mean 0.00 dB over 1004 bands, aligned by 0 frames (limit 1 dB) | -6.97 → -6.97 |
| `factory/effects/returns/hall-glass-rain` | settled, passes | 2.87e-07 | max band difference 0.0 dB, mean 0.00 dB over 1008 bands, aligned by 0 frames (limit 1 dB) | -8.24 → -8.24 |
| `factory/effects/returns/echo` | settled, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 945 bands, aligned by 0 frames (limit 1 dB) | -9.10 → -9.10 |
| `factory/effects/master/dj-filter` | settled, passes | 5.96e-08 | max band difference 0.0 dB, mean 0.00 dB over 730 bands, aligned by 0 frames (limit 1 dB) | -8.45 → -8.45 |
| `factory/effects/master/haze-and-hush` | settled, passes | 5.96e-08 | max band difference 0.0 dB, mean 0.00 dB over 730 bands, aligned by 0 frames (limit 1 dB) | -8.49 → -8.49 |
| `factory/starters/basic-synth` | settled, passes | 6.99e-02 | max band difference 0.1 dB, mean 0.01 dB over 1366 bands, aligned by 0 frames (limit 1 dB) | -11.93 → -11.93 |
| `factory/starters/fm-bell` | identical | 0 |  | -12.46 → -12.46 |
| `factory/starters/noise-sweep` | stochastic, passes | 1.36e-03 | max band difference 0.0 dB, mean 0.00 dB over 48 bands (limit 6 dB) | -24.95 → -24.95 |
| `factory/starters/sine-sub` | identical | 0 |  | -8.49 → -8.49 |
| `factory/starters/expressive-lead` | settled, passes | 4.96e-02 | max band difference 0.6 dB, mean 0.01 dB over 1530 bands, aligned by 0 frames (limit 1 dB) | -16.20 → -16.20 |
| `factory/starters/synced-delay` | settled, passes | 1.19e-07 | max band difference 0.0 dB, mean 0.00 dB over 876 bands, aligned by 0 frames (limit 1 dB) | -11.58 → -11.58 |
