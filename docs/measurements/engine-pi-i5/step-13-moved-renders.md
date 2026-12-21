# Engine PI, I5 step 13: the renders four spare voices moved

**What this is.** Every render of the reference set (61) rendered with step 13's working tree (its part *Four spare voices*:
`SPARE_VOICES` 4, it was 2), compared with the set before the step (the working set then, retaken at `23d4746`), render by render: the largest
frame difference, and the golden harness's own check between the two. The part's check: the renders that move are listed; the review
before the landing ([its fault 1](../../active/REPORT-pi-review-2026-12.md)) expected the Factory's *organ stab* only, the one render
of the 61 whose chords ran out of spares (four cuts).

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts <folder>
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-render-sets.ts renders/23d4746d3cc21779f4541cd323942c82ac93a474 <folder> <out.json>
SFX_RENDERS_DIR=<renders> node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/count-steals.ts <another folder>
```

## Summary

61 renders: **60 identical, 1 moved within the golden check, 0 beyond it.** The one that moved is *organ stab*, as the review expected.

| Render | Verdict | Largest difference | The golden check between the two | Level before → after (dBFS) |
|---|---|---|---|---|
| `factory/keys-and-synths/organ-stab` | stochastic, passes | 1.06e+00, from frame 192000 (4.0 s) | max band difference 0.2 dB, mean 0.08 dB over 34 bands (limit 6 dB) | -15.21 → -15.27 |

By part of the reference phrase: held +0.00 dB, chord +0.00, pattern −0.11, tail +2.50 (−26.69 → −24.19 dBFS).

**Why it moved.** The stab is a five-drawbar organ in which one key plays a minor seventh, four notes, on 8 voices: the phrase's chords
steal. With two spares its chord changes at 4.0 s and 8.0 s stole four voices that had no spare left and were cut at full level; with
four every steal fades. `count-steals.ts` counts the steals of the whole set with four spares: 184 fades, **0 cuts**, 16 cuts of a
victim that never sounded (a chord on too few voices, which no spare count changes); *organ stab* has 8 fades, where the working set's
code made 4 fades and 4 cuts. In the WAVs, the largest second difference (|x[n] − 2x[n−1] + x[n−2]|, the measure of a click) over
the first three frames of each chord change:

| Where | Before (two spares) | After (four) |
|---|---|---|
| 4.000 s, the chord part's first change | −32.4 dBFS | −69.4 dBFS |
| 8.000 s, the pattern's first note | −31.4 dBFS | −54.5 dBFS |

A wider window finds the notes' own corners, the same in both files: −50.4 dBFS 12 frames before the 8.0 s change, about −42 dBFS
at frame +9 of the 4.0 s change (a note's own start, within 3 ms of it), and the render's loudest, −29.8 dBFS at 4.021 s.

**Why it differs after the cuts too.** The frames after 4.0 s differ by up to 1.06, not only around the two changes, because the
patch's oscillators run free (`retrigger` *free*): a note takes over whatever phase its slot's oscillators have, and with four spares
a stealing note starts in a spare's slot where it was restarted in its victim's, so the later notes land in other slots and start
at other phases. That is why the pattern and the tail move a little in level. The *Drift* (a *Perlin* in the voice) is not the
cause: it is set to *same* (`voices` 1), so the voice's slot does not seed it. The review checked it: with the drift's and the
vibrato's depth at 0 the windows from 8.0 to 11.75 s still differ at the signal's level (−5 to +2.3 dBFS); with every oscillator
on `retrigger` *note* every window after 8.0 s falls to −138.5 dB (the order of the sums alone), 4.25 to 7.75 s to −141 dB, and
the 8.00 s window keeps −23.3 dB, the cut against the fade itself. The verdict is the stochastic one because the patch holds a
random source. Nothing moved before the
first steal (frame 192000), and no render without a cut moved: the 15 other renders that steal (fades only, or cuts of victims that
never sounded) are bit for bit the set before the step's, since a steal's first two spares are the same slots with two spares or four.

The render is 4 frames longer (577957 against 577953): the bounce ends a tail after its quiet stretch, and the last notes start at
other phases.

`npm run golden` against the set before the step: 183 of 184 pass; the one failure is *organ stab* in *exact* mode ("channel 0 moved most, by
1.06e+0 at 10.131 s (frame 486280); limit 1e-6; rms -0.06 dB, residual -19.52 dB"), whose stochastic check passes. The working set was then
retaken at `699f763`, step 13's commit: 61 of 61 hashes verified, `npm run golden` 184 exact.
