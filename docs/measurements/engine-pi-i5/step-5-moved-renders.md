# Engine PI, I5 step 5: the renders the oscillator moved

**What this is.** Every render of the reference set (61) rendered with step 5's working tree, compared with I4b's set
(`references.json` in [engine-pi-i4b](../engine-pi-i4b/references.json), commit `3b943a0`), render by render: the largest frame
difference, and the golden harness's own check between the two (settled: 28 third-octave bands within 1 dB, the renders lined up
within a block; stochastic: the average spectrum within 6 dB, for the renders with seeded random sources). The plan's "Goldens, and
listening": every render with an oscillator moves on purpose; the set is retaken at the step's commit, after `review-dsp` has read
this list.

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts <folder>
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-render-sets.ts renders/3b943a0ba36cf74bfade6701e4f829305197cd7c <folder> <out.json>
```

## Summary

61 renders: **10 identical, 42 moved within the golden check, 9 beyond it.**

* **Every render with no oscillator is identical** (kick, heart, ticks, dust, rain, wind, the noise sweep twice), and two that hold one
  are too (the clap and the shaker, whose oscillator never sounds in the phrase). No render without an oscillator moved.
* **Every render with an oscillator moved from frame 1**: the band-limited waves and the sine run two frames late (the edge
  correction's delay), and the settled check lines every one of them up by exactly 2 frames. The 42 within the check are the sines,
  the low notes and the stochastic scenes (within 0.0 to 4.4 dB of the 6 dB limit, the Pluck's 4.4 the largest).
* **Beyond the check, on purpose** (the naive waves' folds taken out): `demo/scene-3` (the demo's lead is a square: its 1 kHz band
  at 0.34 s goes from −56.8 to −68.4 dBFS, the fold of the naive square; the check lines it up at −122 frames, and at 2 frames reads
  the same 11.6 dB), the Basic synth (2.2 dB) and the Expressive lead (6.8 dB, each in the 40 to 100 Hz band near the end, at −64 to
  −74 dBFS: what folded down to the bottom of the band), the Bass (1.2 dB at 125 Hz, −57 dBFS), the Pad (1.1 dB, 40 to 100 Hz,
  −57 dBFS); the Starters' three twice, as Starters and as Factory items. Every level is the same to 0.02 dB but the Factory's hats
  and crash (−0.29, −0.30 and −0.10 dB; stochastic, their spectra within 0.4, 1.4 and 1.1 dB), made of pulses whose folds are gone.
* **The two FM patches** (the plan's check: within 1 dB of their renders before in every band), each beyond it with its cause, and
  each accepted by the owner (2026-12-05) with the cause recorded here.
  * The ***FM bell*** reads **1.2 dB** at its first frame (0.000 s, the 250 Hz band, −46.5 to −45.3 dBFS), in one band at the
    strike. The cause is the sine's two frames of delay: the modulator comes two frames after its index envelope, which falls from
    its peak at the attack. The rewire is not the cause: with both of its oscillators on *Lo-fi* (the naive waves, no delay) the
    rewired patch renders the old one to 2.4e-7, since the carrier's frequency is the note's and the index is the same; with the
    carrier alone on *Lo-fi* it reads 1.1 dB, with the modulator alone 0.5 dB.
  * ***Drops*** (the Factory's, the Mallet's patch; stochastic) reads **1.3 dB**, and the cause is neither the noise nor the
    band-limiting: with every oscillator on *Lo-fi* it still reads 1.3 dB, and with *Bend* at 0 it reads 4.4e-7. Its `fm` is now a
    share of the carrier's bent frequency (decision 10's meaning), where before it was the index times the module's pitch in Hz,
    before the bend: the depth now bends with the pitch. The Mallet's other renders (Glass Rain's scenes and the Factory's *Bells*) read 0.2 to 0.6 dB and 0.4 dB.
* **The hats' −0.29 dB** (the Factory's hat, stochastic) is not the folds alone: about 0.12 dB of it is the correction's droop on the
  hats' own harmonics above 16 kHz. The hat's RMS reads −30.47 dBFS on *Lo-fi* (the renders before), −30.64 at *High* and −30.76 at
  *Normal*: *High* has the folds out as *Normal* does, with less of the droop.
* **Rework round 1** (the sine's resets with no taps, `pm`'s step up at *High* the nearer way round, the starts' arithmetic moved
  out of methods that run only at a start): no render moved. The set rendered again reads the same figures in every row (largest
  difference and check, to the digits below), since no shipped patch wires `sync`, sets *note*, or plays at *High*.

## Every render

| Render | Verdict | Largest difference | The golden check between the two | Level before → after (dBFS) |
|---|---|---|---|---|
| `low-light/scene-1-intro` | stochastic, passes | 2.70e-01 | max band difference 0.3 dB, mean 0.05 dB over 48 bands (limit 6 dB) | -18.99 → -18.99 |
| `low-light/scene-2-groove` | stochastic, passes | 2.64e-01 | max band difference 0.4 dB, mean 0.07 dB over 48 bands (limit 6 dB) | -17.91 → -17.91 |
| `low-light/scene-3-stab` | stochastic, passes | 2.72e-01 | max band difference 0.3 dB, mean 0.06 dB over 48 bands (limit 6 dB) | -17.82 → -17.82 |
| `low-light/scene-4-hook` | stochastic, passes | 3.04e-01 | max band difference 0.4 dB, mean 0.09 dB over 48 bands; +1 columns against the reference (limit 6 dB) | -17.78 → -17.78 |
| `low-light/scene-5-break` | stochastic, passes | 2.71e-01 | max band difference 0.6 dB, mean 0.08 dB over 48 bands (limit 6 dB) | -21.39 → -21.39 |
| `low-light/scene-6-build` | stochastic, passes | 2.65e-01 | max band difference 0.5 dB, mean 0.07 dB over 48 bands (limit 6 dB) | -18.61 → -18.61 |
| `low-light/scene-7-drop` | stochastic, passes | 4.62e-01 | max band difference 0.4 dB, mean 0.08 dB over 48 bands (limit 6 dB) | -17.17 → -17.18 |
| `low-light/scene-8-outro` | stochastic, passes | 2.21e-01 | max band difference 0.3 dB, mean 0.04 dB over 48 bands (limit 6 dB) | -18.02 → -18.02 |
| `glass-rain/scene-1-fog` | stochastic, passes | 1.00e-01 | max band difference 0.6 dB, mean 0.14 dB over 41 bands (limit 6 dB) | -27.27 → -27.27 |
| `glass-rain/scene-2-rain` | stochastic, passes | 1.35e-01 | max band difference 0.6 dB, mean 0.08 dB over 48 bands (limit 6 dB) | -26.01 → -26.00 |
| `glass-rain/scene-3-glass` | stochastic, passes | 1.29e-01 | max band difference 0.2 dB, mean 0.04 dB over 48 bands (limit 6 dB) | -19.93 → -19.93 |
| `glass-rain/scene-4-garden` | stochastic, passes | 1.78e-01 | max band difference 0.5 dB, mean 0.08 dB over 48 bands (limit 6 dB) | -19.32 → -19.34 |
| `glass-rain/scene-5-storm` | stochastic, passes | 2.03e-01 | max band difference 0.3 dB, mean 0.04 dB over 48 bands (limit 6 dB) | -18.76 → -18.77 |
| `glass-rain/scene-6-clearing` | stochastic, passes | 9.09e-02 | max band difference 0.3 dB, mean 0.07 dB over 38 bands (limit 6 dB) | -20.69 → -20.69 |
| `demo/scene-1` | settled, passes | 1.26e-01 | max band difference 0.7 dB, mean 0.05 dB over 1212 bands, aligned by 2 frames (limit 1 dB) | -18.01 → -18.01 |
| `demo/scene-2` | settled, passes | 4.57e-02 | max band difference 0.1 dB, mean 0.02 dB over 974 bands, aligned by 2 frames (limit 1 dB) | -20.89 → -20.89 |
| `demo/scene-3` | settled, **beyond** | 3.98e-01 | max band difference 11.6 dB, mean 1.41 dB over 1060 bands, aligned by -122 frames (limit 1 dB); channel 0 moved most, at 0.341 s in band 1 kHz, -56.8 to -68.4 dBFS (reference to new) | -21.24 → -21.25 |
| `starters/basic-synth` | settled, **beyond** | 8.76e-01 | max band difference 2.2 dB, mean 0.06 dB over 1368 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 11.947 s in band 40–100 Hz, -63.9 to -66.1 dBFS (reference to new) | -11.93 → -11.93 |
| `starters/fm-bell` | settled, **beyond** | 2.46e-01 | max band difference 1.2 dB, mean 0.06 dB over 604 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 0.000 s in band 250 Hz, -46.5 to -45.3 dBFS (reference to new) | -12.46 → -12.46 |
| `starters/noise-sweep` | identical | 0 |  | -24.95 → -24.95 |
| `starters/sine-sub` | settled, passes | 1.54e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.49 → -8.49 |
| `starters/expressive-lead` | settled, **beyond** | 8.15e-01 | max band difference 6.8 dB, mean 0.14 dB over 1540 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 11.947 s in band 40–100 Hz, -66.9 to -73.6 dBFS (reference to new) | -16.20 → -16.20 |
| `starters/synced-delay` | settled, passes | 1.09e-01 | max band difference 0.1 dB, mean 0.00 dB over 876 bands, aligned by 2 frames (limit 1 dB) | -11.58 → -11.58 |
| `starters/low-cut` | settled, passes | 1.04e-01 | max band difference 0.1 dB, mean 0.01 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -9.96 → -9.96 |
| `starters/widener` | settled, passes | 1.54e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.49 → -8.49 |
| `factory/drums/kick` | identical | 0 |  | -12.99 → -12.99 |
| `factory/drums/clap` | identical | 0 |  | -28.18 → -28.18 |
| `factory/drums/hat` | stochastic, passes | 8.09e-01 | max band difference 0.4 dB, mean 0.19 dB over 34 bands (limit 6 dB) | -30.47 → -30.76 |
| `factory/drums/open-hat` | stochastic, passes | 1.08e+00 | max band difference 1.4 dB, mean 0.33 dB over 40 bands (limit 6 dB) | -25.39 → -25.69 |
| `factory/drums/shaker` | identical | 0 |  | -36.90 → -36.90 |
| `factory/drums/knocks` | settled, passes | 1.32e-01 | max band difference 0.7 dB, mean 0.10 dB over 410 bands, aligned by 2 frames (limit 1 dB) | -20.64 → -20.64 |
| `factory/drums/crash` | stochastic, passes | 1.35e+00 | max band difference 1.1 dB, mean 0.29 dB over 48 bands (limit 6 dB) | -15.73 → -15.83 |
| `factory/drums/heart` | identical | 0 |  | -16.29 → -16.29 |
| `factory/bass/bass` | settled, **beyond** | 1.08e-01 | max band difference 1.2 dB, mean 0.05 dB over 892 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 6.485 s in band 125 Hz, -56.8 to -58.0 dBFS (reference to new) | -10.60 → -10.60 |
| `factory/bass/sub` | settled, passes | 3.25e-02 | max band difference 0.1 dB, mean 0.00 dB over 738 bands, aligned by 2 frames (limit 1 dB) | -12.77 → -12.77 |
| `factory/keys-and-synths/organ-stab` | stochastic, passes | 5.12e-01 | max band difference 0.1 dB, mean 0.05 dB over 34 bands (limit 6 dB) | -15.22 → -15.21 |
| `factory/keys-and-synths/pluck` | stochastic, passes | 9.64e-01 | max band difference 4.4 dB, mean 0.43 dB over 48 bands (limit 6 dB) | -23.60 → -23.61 |
| `factory/keys-and-synths/pad` | settled, **beyond** | 2.66e-01 | max band difference 1.1 dB, mean 0.06 dB over 1322 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 5.120 s in band 40–100 Hz, -56.9 to -58.0 dBFS (reference to new) | -19.30 → -19.30 |
| `factory/generative/bells` | stochastic, passes | 7.27e-01 | max band difference 0.4 dB, mean 0.12 dB over 40 bands (limit 6 dB) | -18.35 → -18.36 |
| `factory/generative/drops` | stochastic, passes | 5.45e-01 | max band difference 1.3 dB, mean 0.49 dB over 40 bands (limit 6 dB) | -20.54 → -20.54 |
| `factory/generative/ticks` | identical | 0 |  | -25.38 → -25.38 |
| `factory/textures/drone` | stochastic, passes | 1.07e-01 | max band difference 0.0 dB, mean 0.01 dB over 30 bands (limit 6 dB) | -14.01 → -14.01 |
| `factory/textures/riser` | stochastic, passes | 1.65e-02 | max band difference 0.0 dB, mean 0.01 dB over 42 bands (limit 6 dB) | -16.52 → -16.52 |
| `factory/textures/dust` | identical | 0 |  | -42.54 → -42.54 |
| `factory/textures/rain` | identical | 0 |  | -24.49 → -24.49 |
| `factory/textures/wind` | identical | 0 |  | -43.06 → -43.06 |
| `factory/effects/tracks/wander` | stochastic, passes | 1.28e-01 | max band difference 0.0 dB, mean 0.00 dB over 25 bands (limit 6 dB) | -10.97 → -10.97 |
| `factory/effects/tracks/low-cut` | settled, passes | 1.04e-01 | max band difference 0.1 dB, mean 0.01 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -9.96 → -9.96 |
| `factory/effects/tracks/widener` | settled, passes | 1.54e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.49 → -8.49 |
| `factory/effects/returns/room` | settled, passes | 1.64e-01 | max band difference 0.1 dB, mean 0.01 dB over 769 bands, aligned by 2 frames (limit 1 dB) | -8.94 → -8.94 |
| `factory/effects/returns/hall-low-light` | settled, passes | 1.94e-01 | max band difference 0.1 dB, mean 0.01 dB over 1004 bands, aligned by 2 frames (limit 1 dB) | -6.97 → -6.97 |
| `factory/effects/returns/hall-glass-rain` | settled, passes | 1.76e-01 | max band difference 0.1 dB, mean 0.01 dB over 1008 bands, aligned by 2 frames (limit 1 dB) | -8.24 → -8.24 |
| `factory/effects/returns/echo` | settled, passes | 1.55e-01 | max band difference 0.1 dB, mean 0.01 dB over 945 bands, aligned by 2 frames (limit 1 dB) | -9.10 → -9.10 |
| `factory/effects/master/dj-filter` | settled, passes | 1.52e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.45 → -8.45 |
| `factory/effects/master/haze-and-hush` | settled, passes | 1.53e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.49 → -8.49 |
| `factory/starters/basic-synth` | settled, **beyond** | 8.76e-01 | max band difference 2.2 dB, mean 0.06 dB over 1368 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 11.947 s in band 40–100 Hz, -63.9 to -66.1 dBFS (reference to new) | -11.93 → -11.93 |
| `factory/starters/fm-bell` | settled, **beyond** | 2.46e-01 | max band difference 1.2 dB, mean 0.06 dB over 604 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 0.000 s in band 250 Hz, -46.5 to -45.3 dBFS (reference to new) | -12.46 → -12.46 |
| `factory/starters/noise-sweep` | identical | 0 |  | -24.95 → -24.95 |
| `factory/starters/sine-sub` | settled, passes | 1.54e-01 | max band difference 0.1 dB, mean 0.00 dB over 730 bands, aligned by 2 frames (limit 1 dB) | -8.49 → -8.49 |
| `factory/starters/expressive-lead` | settled, **beyond** | 8.15e-01 | max band difference 6.8 dB, mean 0.14 dB over 1540 bands, aligned by 2 frames (limit 1 dB); channel 0 moved most, at 11.947 s in band 40–100 Hz, -66.9 to -73.6 dBFS (reference to new) | -16.20 → -16.20 |
| `factory/starters/synced-delay` | settled, passes | 1.09e-01 | max band difference 0.1 dB, mean 0.00 dB over 876 bands, aligned by 2 frames (limit 1 dB) | -11.58 → -11.58 |
