# Engine PI, I2 step 11: the renders that changed

**Question.** Which of the 61 reference renders sound different after I2 than they did under I0, by how much, and why? The
owner listens to those before the references are retaken ([ADR-0012](../../decisions/adr/0012-determinism.md) rule 8; the
plan's [Verification](../../archive/engine-pi/PLAN-engine-pi-i2-modulation.md): "the owner's listening check of the renders that
changed, before the retake").

**Method.** The reference set (`referenceRenders()` in `tests/harness/references.ts`) rendered at `f8dd018` with the step's
plumbing in the tree (`render-references.ts --allow-dirty`), and compared sample by sample with I0's WAVs (`compareAudio`
in `tests/harness/golden.ts`, the same comparison exact mode makes): 49 renders are byte-identical (sha256), 12 are not.
Every other check the golden test makes passes: with `GOLDEN_EXACT=0`, settled and stochastic mode against I0's
fingerprints, 62 of 62. Machine: Apple M3 Pro, Node v24.22.1, 48 kHz, 128-frame blocks.

**How to listen.** For each render the two WAVs are, from the repository root, I0's at
`renders/9521e6f7ba256a24b17af3a3849596827821ebaf/<id>.wav` and the retake's at
`renders/318c7ed08b29d0b08ae4180a32b85ef3a3559d0f/<id>.wav` (`<id>` is the first column, for instance
`renders/9521e6f7ba256a24b17af3a3849596827821ebaf/factory/generative/ticks.wav` against
`renders/318c7ed08b29d0b08ae4180a32b85ef3a3559d0f/factory/generative/ticks.wav`). The folders are gitignored: they
exist in this checkout only. Only three renders can differ audibly on the numbers: Glass Rain *Garden* and *Storm* (the
difference is 59 and 56 dB below full scale) and `factory/generative/ticks` (41 dB below). The other nine move no sample by more than
1.05e-4 of full scale, and the rms of their difference is 94 dB or more below it.

**The retake.** The owner passed the listening check on 2026-11-15 (*Garden*, *Storm* and *ticks*; the other nine need
none at that level). The set was then rendered on a clean tree at `318c7ed` (`render-references.ts`), into the manifest
and fingerprints beside this file: 61 renders (the empty `demo/scene-4` left out, as in I0's), every WAV byte-identical
to the trial's the owner heard (`renders/f8dd0184153b1c1aa2808df04cda00e5a5f43d35-dirty/`), `--verify` 61 of 61, `npm run
golden` 62 of 62.

**Result.** All 12 are stochastic renders (a seeded random source or a Perlin in a patch); no render in settled mode
changed. "Largest difference" is the sample that moved most (channel, time, frame); "residual" is the level of the rms of the
difference over the worse channel, in dBFS, as the golden message prints it.

| Render | Mode | Largest difference | Residual | What changed it |
|---|---|---|---|---|
| `low-light/scene-1-intro` | stochastic | 2.12e-5, channel 0, 7.157 s (frame 343551) | -115.41 dB | A Perlin × knob into pans, now read at the block's last frame and ramped across the block (step 4). The ledger lists this render with the others of that group and does not name its track or node. |
| `low-light/scene-5-break` | stochastic | 3.52e-5, channel 0, 7.224 s (frame 346749) | -107.54 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `low-light/scene-6-build` | stochastic | 3.09e-5, channel 0, 6.037 s (frame 289791) | -110.29 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `low-light/scene-8-outro` | stochastic | 2.12e-5, channel 0, 7.157 s (frame 343551) | -115.48 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `glass-rain/scene-1-fog` | stochastic | 5.83e-5, channel 0, 0.501 s (frame 24063) | -108.93 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger, though the step 4 measurements note says *Fog*'s six insert graphs pan through a Perlin-fed socket). |
| `glass-rain/scene-2-rain` | stochastic | 7.78e-5, channel 0, 0.501 s (frame 24063) | -107.36 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `glass-rain/scene-3-glass` | stochastic | 6.62e-5, channel 0, 0.504 s (frame 24191) | -107.70 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `glass-rain/scene-4-garden` | stochastic | 1.97e-1, channel 0, 4.077 s (frame 195711) | -59.00 dB | `random(clock) > filter.cutoff`: the cutoff was read at the block's end and ramped (step 4), and since the cutoff turned audio rate it follows the random source frame by frame (step 5). The ledger does not name the track. |
| `glass-rain/scene-5-storm` | stochastic | 2.81e-1, channel 0, 4.077 s (frame 195711) | -55.94 dB | The same as `scene-4-garden` (steps 4 and 5; track not named in the ledger). |
| `glass-rain/scene-6-clearing` | stochastic | 4.33e-5, channel 0, 0.504 s (frame 24191) | -110.10 dB | The same as `scene-1-intro` (step 4; track or node not stated in the ledger). |
| `factory/generative/ticks` | stochastic | 8.62e-1, channel 0, 4.876 s (frame 234066) | -40.75 dB | The same `random(clock) > filter.cutoff` as *Garden* (steps 4 and 5); step 4's entry has the difference up to 0.72, and step 5 made it frame by frame. The ledger does not name the node. |
| `factory/effects/tracks/wander` | stochastic | 1.05e-4, channel 1, 4.029 s (frame 193407) | -94.45 dB | A Perlin × knob into pans (step 4; the ledger names this render, not the node). |

**Where the causes come from.** They are the plan's ledger for step 4: "12 renders
out, all explained by review-dsp: Low Light 1, 5, 6 and 8, Glass Rain 1 to 6 and wander (a Perlin × knob into pans, at most
1.05e-4), and Glass Rain 4 and 5 and ticks (`random(clock) > filter.cutoff`, now read at the block's end and ramped, up to
0.72)". Step 5 adds that only *Garden*, *Storm* and *ticks* changed against step 4's HEAD, "their `random → cutoff` is now
followed per frame". The same 12 stayed out of exact mode through steps 6 to 10, and the other 49 stayed identical.

**The flagship reference voice** is not one of the 61 renders (it is a patch of the CPU harness), and step 11 rebuilt it with
routes in place of its six *Map range* and *Add* chains. Its reference phrase (6 bars, 4 s tail, 48 kHz, 32-bit float) was
rendered with both patches by the same engine, for a listening pair outside the set:
`renders/flagship-listening/before-chains.wav` and `renders/flagship-listening/after-routes.wav`. They differ by 0.175 at most
(channel 0, 4.045 s, frame 194183) and the rms of the difference is -46.5 dBFS (the two renders have the same rms): the
routes are set to the old chains' swings (cutoff, level and detune; the arithmetic is in the comment of `flagshipPatch` in
`tests/harness/patches.ts`). The remainder is all in the cutoff (review-correctness, measured with hybrid patches: the
level, pitch and pulse-width routes match the old chains at -160 to -169 dBFS), from two designed differences:

* The route formula clamps the cutoff at the parameter's 20 kHz top, where the old `cutoff` input let it reach about 38 kHz
  (velocity 0.8, the envelope above about 0.69 and both LFOs high, at note onsets) and the biquad limited it only at
  0.45 × fs = 21.6 kHz. The old chains against the old chains with a `min` at 20 kHz differ by -48.4 dBFS rms, peak 0.1758 at
  4.045 s.
* The filter reads its `cutoff` input at a 16-frame stretch's first frame and a parameter buffer at its last
  (`filter.node.ts`), a 15-frame lead felt in the 5 ms envelope attack: the clamped old chains against the routes differ by
  -51.0 dBFS rms, peak 0.12. A filter alone fed a buffer led by 15 frames matches the input's path to -144 dB.

The two WAVs are not renewed by the retake.
