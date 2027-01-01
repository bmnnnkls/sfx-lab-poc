# Engine PI, I3b step 5: the renders that changed

**Question.** Which of the 61 reference renders sound different after I3b's pitch and voices (steps 2 to 5) than they did
after I3a, by how much, and why? The owner listens to those before the references are retaken
([ADR-0012](../../decisions/adr/0012-determinism.md) rule 8; the plan's [step 5](../../archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md):
"every render's before and after listed for the owner's listening check, then the references retaken into
`docs/measurements/engine-pi-i3b/`").

**Method.** The reference set (`referenceRenders()` in `tests/harness/references.ts`) rendered at `79a1490` with step 5's
uncommitted tree (`render-references.ts --allow-dirty`), and compared sample by sample with I3a's WAVs (the same comparison
exact mode makes, `compareAudio` in `tests/harness/golden.ts`), which `npm run golden` did before the retake against
[I3a's references](../engine-pi-i3a/references.json): 1 render is byte-identical (sha256), 60 are not. Each was also compared
with step 2's renders (sha256-identical to steps 3's and 4's), to tell step 5's part from step 2's, by
`scripts/engine-harness/compare-render-sets.ts` (the golden check's settled or stochastic mode between two folders, and the level
of each, per part of the reference phrase for the Starters and the Factory). With `GOLDEN_EXACT=0` (settled and stochastic mode
against I3a's fingerprints) 12 of 61 failed before the retake, listed below. Machine: Apple M3 Pro, Node v24.22.1, 48 kHz,
128-frame blocks.

**Why they changed.**

* **Step 2's steals (26 renders).** A stolen voice fades over 3 ms while the new note starts from silence in a spare voice, and is
  reset, where it was cut and carried its envelope into the new note
  ([step 2's ledger](../../archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md#changes-made-while-implementing)): Low Light's
  *5-break*, Glass Rain's six scenes, the FM bell twice, and the Factory's *kick*, *hat*, *open-hat*, *shaker*, *knocks*, *crash*,
  *heart*, *bass*, *organ-stab*, *bells*, *drops*, *ticks*, *dust*, *sub*, *rain*, *wind* and *riser*. None changed before its
  first steal (`count-steals.ts`). Steps 3 and 4 changed no render.
* **Step 5's changes.**
  * **The cutoff's read point** (Low Light's kick in scenes 1 to 4 and 6 to 8, the Factory's *kick* and *heart*, +0.4 to +0.7
    dB). The kick's and the heart's dive is a route on the ring filter's cutoff now, where it was the filter's cutoff input; a
    routed cutoff reaches the filter as a parameter buffer, which it reads at each 16-frame stretch's last frame, where it read the
    input at the first. The dive runs 0.3 ms earlier, and the ring at a resonance of 7 or 5 sounds about 0.6 dB louder. Read at
    the first frame, the renders were within 7.5e-7 of step 2's: the route's arithmetic is the input's. Accepted by the owner.
  * **The voice settings** (the owner's calls, judged against I3a): the *Sub* mono with the low note's priority (the Factory's
    chord plays its root, −2.5 dB, where two voices sounded), *Rain*, *Wind* and *Riser* legato (their phrase takes up the
    swell where step 2 started it from silence: the pattern −2.2, −2.4 and +1.2 dB against I3a, from −11.6, −8.5 and −7.3),
    Glass Rain's *Pad* at 16 voices (no steal in the scenes any more, within ±0.1 dB of I3a), and Low Light's *Stab* at 16 voices
    at its old level (the Factory's four-key chord sounds all sixteen notes, +5.9 dB, peak −0.21 dBFS; the held note and the
    pattern as I3a's).
  * **The pitch in the last bits** (every other pitched render). The oscillator converts its note number to Hz itself, once,
    where it was handed the Note's frequency as a float32; ratios are semitones added to the pitch, linear FM goes into `fm`
    (whose phase now wraps below 0), and the cutoff and pitch CVs are routes, clamped at their knobs' ends. The level moves by
    0.01 dB or less.
* **Unchanged.** `factory/drums/clap`, byte for byte.

**How to listen.** For each render the two WAVs are, from the repository root, I3a's at
`renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/<id>.wav` and the retake's at
`renders/79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty/<id>.wav` (`<id>` is the first column, for instance
`renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/factory/bass/sub.wav` against
`renders/79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty/factory/bass/sub.wav`). Step 2's, to hear step 5's part alone, are in
`renders/i3b-step2-after/<id>.wav`. The folders are gitignored: they exist in this checkout only.

**The retake.** The owner passed the listening check on 2026-11-17: the 26 steal renders, the kicks and *Heart* at +0.6 dB, the
voice settings above, and the vibrato's own bound (the organ's vibrato as a route in semitones is 0.021 cent sharp of the old
linear one at its trough, `1200 · log2(1 / (1 − d²))`). The set was then rendered from step 5's uncommitted tree, on top of
`79a1490` (`render-references.ts --allow-dirty`), into the manifest and fingerprints beside this file, so the manifest says
`"dirty": true` and its commit is `79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty`; the step's commit is to hold that tree, and its
WAVs are in `renders/79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty/`, sha256-identical to the renders of the listening check
(`renders/i3b-step5-after/`). 61 renders (the empty `demo/scene-4` left out, as before); `render-references.ts --verify`
reproduces 61 of 61 hashes, `npm run golden` passes 62 of 62.

**Result.** "Largest difference" is the sample that moved most (channel, time, frame), against I3a; "residual" the level of the rms
of the difference over the worse channel, in dBFS, as the golden message prints it; "level" the whole render's rms against I3a's,
in dB; "peak" I3a's then the retake's, in dBFS, with the lengths where they differ (a render's tail ends where it falls quiet).
Before the retake, with `GOLDEN_EXACT=0`, these failed settled or stochastic mode against I3a's fingerprints: `starters/fm-bell`,
`factory/starters/fm-bell`, `factory/drums/knocks`, `crash`, `heart`, `factory/bass/bass`, `sub`,
`factory/keys-and-synths/organ-stab`, `factory/generative/drops`, `ticks`, `factory/textures/dust` and `rain` (the last four by
length: a stochastic render is held to its length within a block).

| Render | Largest difference | Residual | Level | Peak | Why |
|---|---|---|---|---|---|
| `low-light/scene-1-intro` | 6.40e-1, channel 0, 4.801 s (frame 230460) | -35.95 dB | +0.64 | -2.98 → -2.95 | step 5: cutoff read point |
| `low-light/scene-2-groove` | 6.27e-1, channel 0, 5.281 s (frame 253498) | -35.81 dB | +0.48 | -2.84 → -2.83 | step 5: cutoff read point |
| `low-light/scene-3-stab` | 6.79e-1, channel 0, 5.761 s (frame 276534) | -35.83 dB | +0.46 | -2.58 → -2.59 | step 5: cutoff read point |
| `low-light/scene-4-hook` | 6.76e-1, channel 1, 3.361 s (frame 161343) | -35.78 dB | +0.46 | -2.70 → -2.70 | step 5: cutoff read point |
| `low-light/scene-5-break` | 2.22e-1, channel 1, 7.358 s (frame 353185) | -30.26 dB | -0.00 | -5.89 → -5.91 | step 2: steal |
| `low-light/scene-6-build` | 7.21e-1, channel 0, 4.801 s (frame 230450) | -37.26 dB | +0.41 | -2.80 → -2.70 | step 5: cutoff read point |
| `low-light/scene-7-drop` | 6.67e-1, channel 0, 1.441 s (frame 69181) | -35.66 dB | +0.40 | -2.21 → -2.39 | step 5: cutoff read point |
| `low-light/scene-8-outro` | 7.79e-1, channel 1, 3.841 s (frame 184373) | -35.89 dB | +0.48 | -2.66 → -2.57 | step 5: cutoff read point |
| `glass-rain/scene-1-fog` | 1.40e-1, channel 0, 10.453 s (frame 501740) | -38.67 dB | -0.06 | -11.73 → -11.72 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `glass-rain/scene-2-rain` | 1.36e-1, channel 0, 10.453 s (frame 501740) | -38.91 dB | -0.04 | -7.09 → -7.09 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `glass-rain/scene-3-glass` | 2.14e-1, channel 0, 10.457 s (frame 501953) | -37.07 dB | +0.05 | -4.69 → -4.26 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `glass-rain/scene-4-garden` | 2.29e-1, channel 0, 10.499 s (frame 503932) | -35.89 dB | +0.08 | -3.03 → -2.68 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `glass-rain/scene-5-storm` | 2.32e-1, channel 0, 10.499 s (frame 503932) | -35.65 dB | +0.10 | -2.20 → -1.88 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `glass-rain/scene-6-clearing` | 2.09e-1, channel 0, 10.457 s (frame 501953) | -37.75 dB | -0.01 | -9.30 → -9.31 | step 2: steal; step 5: Pad 16 voices, Sub mono, Rain and Wind legato |
| `demo/scene-1` | 3.51e-2, channel 0, 8.207 s (frame 393945) | -69.27 dB | -0.00 | -5.69 → -5.69 | step 5: pitch conversion, routes (last bits) |
| `demo/scene-2` | 3.94e-3, channel 0, 5.474 s (frame 262773) | -91.23 dB | -0.00 | -7.12 → -7.12 | step 5: pitch conversion, routes (last bits) |
| `demo/scene-3` | 3.55e-2, channel 0, 7.933 s (frame 380774) | -67.80 dB | +0.00 | -10.87 → -10.87 | step 5: pitch conversion, routes (last bits) |
| `starters/basic-synth` | 2.05e-1, channel 0, 9.392 s (frame 450821) | -53.22 dB | -0.00 | -0.16 → -0.16 | step 5: pitch conversion, routes (last bits) |
| `starters/fm-bell` | 1.62e+0, channel 0, 11.654 s (frame 559388) | -11.28 dB | -0.28 | -0.56 → -0.80 (646788 → 646809 frames) | step 2: steal |
| `starters/noise-sweep` | 2.96e-3, channel 0, 8.029 s (frame 385394) | -78.01 dB | +0.00 | -7.07 → -7.07 | step 5: pitch conversion, routes (last bits) |
| `starters/sine-sub` | 4.13e-4, channel 0, 7.998 s (frame 383919) | -84.30 dB | +0.00 | -0.33 → -0.33 | step 5: pitch conversion, routes (last bits) |
| `starters/expressive-lead` | 1.63e-1, channel 0, 10.561 s (frame 506930) | -53.49 dB | +0.00 | -1.57 → -1.57 | step 5: pitch conversion, routes (last bits) |
| `starters/synced-delay` | 2.93e-4, channel 0, 7.998 s (frame 383914) | -87.44 dB | -0.00 | -1.18 → -1.18 | step 5: pitch conversion, routes (last bits) |
| `starters/low-cut` | 3.52e-4, channel 0, 7.971 s (frame 382609) | -85.33 dB | +0.00 | -0.50 → -0.50 | step 5: pitch conversion, routes (last bits) |
| `starters/widener` | 4.13e-4, channel 0, 7.998 s (frame 383919) | -84.30 dB | +0.00 | -0.33 → -0.33 | step 5: pitch conversion, routes (last bits) |
| `factory/drums/kick` | 1.08e+0, channel 0, 10.501 s (frame 504055) | -29.55 dB | +0.65 | -0.60 → -0.60 (584469 → 584521 frames) | step 2: steal; step 5: cutoff read point |
| `factory/drums/hat` | 7.93e-1, channel 0, 10.503 s (frame 504128) | -28.04 dB | -0.06 | -1.42 → -2.18 | step 2: steal |
| `factory/drums/open-hat` | 7.79e-1, channel 0, 9.002 s (frame 432114) | -23.00 dB | +0.08 | -2.09 → -1.22 (579478 → 579460 frames) | step 2: steal |
| `factory/drums/shaker` | 3.17e-1, channel 0, 9.003 s (frame 432162) | -34.26 dB | -0.04 | -10.27 → -8.90 | step 2: steal |
| `factory/drums/knocks` | 9.86e-1, channel 0, 11.876 s (frame 570051) | -23.09 dB | +0.00 | -0.85 → -1.04 (577124 → 577110 frames) | step 2: steal |
| `factory/drums/crash` | 1.41e+0, channel 0, 9.005 s (frame 432230) | -13.43 dB | +0.11 | -0.84 → -0.76 (612719 → 612669 frames) | step 2: steal |
| `factory/drums/heart` | 1.61e-1, channel 0, 4.006 s (frame 192291) | -37.03 dB | +0.69 | -0.06 → -0.03 (581213 → 581251 frames) | step 2: steal; step 5: cutoff read point |
| `factory/bass/bass` | 1.19e+0, channel 0, 8.002 s (frame 384116) | -9.13 dB | +0.01 | -2.80 → -2.81 (577353 → 577352 frames) | step 2: steal |
| `factory/bass/sub` | 1.00e+0, channel 0, 11.550 s (frame 554414) | -9.97 dB | -1.70 | -3.03 → -7.45 (617690 → 617371 frames) | step 2: steal; step 5: mono, low priority |
| `factory/keys-and-synths/organ-stab` | 1.37e+0, channel 0, 9.757 s (frame 468327) | -14.34 dB | +1.68 | -1.26 → -0.21 (577955 → 577954 frames) | step 2: steal; step 5: 16 voices |
| `factory/keys-and-synths/pluck` | 2.59e-1, channel 0, 9.898 s (frame 475103) | -58.65 dB | +0.00 | -1.26 → -1.25 | step 5: pitch conversion, routes (last bits) |
| `factory/keys-and-synths/pad` | 5.81e-2, channel 0, 6.190 s (frame 297125) | -67.48 dB | +0.00 | -4.98 → -4.98 | step 5: pitch conversion, routes (last bits) |
| `factory/generative/bells` | 6.73e-1, channel 0, 8.006 s (frame 384287) | -20.09 dB | -0.34 | -3.35 → -3.45 (583187 → 583177 frames) | step 2: steal |
| `factory/generative/drops` | 8.11e-1, channel 0, 10.458 s (frame 501962) | -20.60 dB | -0.68 | -3.14 → -4.56 (584300 → 589178 frames) | step 2: steal |
| `factory/generative/ticks` | 1.37e+0, channel 0, 10.252 s (frame 492090) | -25.80 dB | -0.30 | -0.73 → -0.64 (577460 → 576000 frames) | step 2: steal |
| `factory/textures/drone` | 2.13e-2, channel 0, 6.059 s (frame 290826) | -67.29 dB | +0.00 | -1.02 → -1.02 | step 5: pitch conversion, routes (last bits) |
| `factory/textures/riser` | 1.01e+0, channel 0, 8.076 s (frame 387629) | -22.86 dB | -0.63 | -1.36 → -3.40 | step 2: steal; step 5: legato |
| `factory/textures/dust` | 2.70e-1, channel 0, 8.317 s (frame 399197) | -42.83 dB | -0.17 | -11.37 → -11.37 (577760 → 581925 frames) | step 2: steal |
| `factory/textures/rain` | 1.11e+0, channel 0, 10.351 s (frame 496863) | -24.07 dB | -1.60 | -1.36 → -1.36 (638877 → 628780 frames) | step 2: steal; step 5: legato |
| `factory/textures/wind` | 3.45e-2, channel 0, 6.574 s (frame 315573) | -45.28 dB | -2.02 | -26.52 → -28.96 | step 2: steal; step 5: legato |
| `factory/effects/tracks/wander` | 3.29e-4, channel 0, 7.998 s (frame 383918) | -86.05 dB | +0.00 | -0.64 → -0.64 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/tracks/low-cut` | 3.52e-4, channel 0, 7.971 s (frame 382609) | -85.33 dB | +0.00 | -0.50 → -0.50 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/tracks/widener` | 4.13e-4, channel 0, 7.998 s (frame 383919) | -84.30 dB | +0.00 | -0.33 → -0.33 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/returns/room` | 4.26e-4, channel 0, 7.692 s (frame 369225) | -85.03 dB | +0.00 | -0.28 → -0.28 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/returns/hall-low-light` | 6.52e-4, channel 0, 7.707 s (frame 369957) | -81.49 dB | -0.00 | -0.05 → -0.05 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/returns/hall-glass-rain` | 5.44e-4, channel 1, 8.134 s (frame 390427) | -83.06 dB | -0.00 | -0.09 → -0.09 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/returns/echo` | 5.26e-4, channel 0, 7.692 s (frame 369229) | -83.92 dB | +0.00 | -0.31 → -0.31 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/master/dj-filter` | 4.10e-4, channel 0, 7.998 s (frame 383917) | -84.27 dB | +0.00 | -0.28 → -0.28 | step 5: pitch conversion, routes (last bits) |
| `factory/effects/master/haze-and-hush` | 4.13e-4, channel 0, 7.998 s (frame 383920) | -84.30 dB | +0.00 | -0.33 → -0.33 | step 5: pitch conversion, routes (last bits) |
| `factory/starters/basic-synth` | 2.05e-1, channel 0, 9.392 s (frame 450821) | -53.22 dB | -0.00 | -0.16 → -0.16 | step 5: pitch conversion, routes (last bits) |
| `factory/starters/fm-bell` | 1.62e+0, channel 0, 11.654 s (frame 559388) | -11.28 dB | -0.28 | -0.56 → -0.80 (646788 → 646809 frames) | step 2: steal |
| `factory/starters/noise-sweep` | 2.96e-3, channel 0, 8.029 s (frame 385394) | -78.01 dB | +0.00 | -7.07 → -7.07 | step 5: pitch conversion, routes (last bits) |
| `factory/starters/sine-sub` | 4.13e-4, channel 0, 7.998 s (frame 383919) | -84.30 dB | +0.00 | -0.33 → -0.33 | step 5: pitch conversion, routes (last bits) |
| `factory/starters/expressive-lead` | 1.63e-1, channel 0, 10.561 s (frame 506930) | -53.49 dB | +0.00 | -1.57 → -1.57 | step 5: pitch conversion, routes (last bits) |
| `factory/starters/synced-delay` | 2.93e-4, channel 0, 7.998 s (frame 383914) | -87.44 dB | -0.00 | -1.18 → -1.18 | step 5: pitch conversion, routes (last bits) |
