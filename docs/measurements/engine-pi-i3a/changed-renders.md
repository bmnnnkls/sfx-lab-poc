# Engine PI, I3a step 7: the renders that changed

**Question.** Which of the 61 reference renders sound different after I3a than they did after I2, by how much, and why? The
owner listens to those before the references are retaken ([ADR-0012](../../decisions/adr/0012-determinism.md) rule 8; the
plan's [Verification](../../archive/engine-pi/PLAN-engine-pi-i3a-channels.md): "every render exact against I2's references but the listed
ones, and those listened to before the retake").

**Method.** The reference set (`referenceRenders()` in `tests/harness/references.ts`) rendered at `414d33a` with step 7's
uncommitted tree (`render-references.ts --allow-dirty`), and compared sample by sample with I2's WAVs (the same comparison exact
mode makes, `compareAudio` in `tests/harness/golden.ts`), which `npm run golden` did before the retake against
[I2's references](../engine-pi-i2/references.json): 51 renders are byte-identical (sha256), 10 are not, and the 10 are the ones
step 5 listed. With `GOLDEN_EXACT=0` (settled and stochastic mode against I2's fingerprints) 62 of 62 pass. Machine: Apple M3
Pro, Node v24.22.1, 48 kHz, 128-frame blocks.

**Why they changed.** Step 5 replaced *Stereo reverb* by *Reverb* at `spread` 1 (decision 6): the examples' three Hall returns
(Low Light's and Glass Rain's) now run one tank per channel, each hearing its own channel, with channel 1's lines 23 samples
longer at 44.1 kHz, where *Stereo reverb* summed the two inputs into one tank and spread its output. The ten renders are the
scenes whose Hall return is audible: Low Light scenes 1, 5, 6 and 8, and all six of Glass Rain's. With the returns muted they are
bit-identical to I2's (step 5's check).

**How to listen.** For each render the two WAVs are, from the repository root, I2's at
`renders/318c7ed08b29d0b08ae4180a32b85ef3a3559d0f/<id>.wav` and the retake's at
`renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/<id>.wav` (`<id>` is the first column, for instance
`renders/318c7ed08b29d0b08ae4180a32b85ef3a3559d0f/glass-rain/scene-5-storm.wav` against
`renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/glass-rain/scene-5-storm.wav`). The folders are gitignored: they exist
in this checkout only.

**The retake.** The owner passed the listening check on 2026-11-16 (the ten renders accepted by ear: "the owner's calls before
step 7" in the plan's ledger). The set was then rendered from step 7's uncommitted tree, on top of `414d33a`
(`render-references.ts --allow-dirty`), into the manifest and fingerprints beside this file, so the manifest says
`"dirty": true` and its commit is `414d33ace873a54fe7bef709c10154417215a3d0-dirty`; the step's commit holds that tree, and
its WAVs are in `renders/414d33ace873a54fe7bef709c10154417215a3d0-dirty/`. 61 renders (the empty `demo/scene-4` left out, as in
I0's and I2's); `render-references.ts --verify` reproduces 61 of 61 hashes, `npm run golden` passes 62 of 62.

**Result.** All ten are stochastic renders in the manifest, but exact mode compares every render with a WAV, and it fails them
all: no render in settled mode changed beyond what the fingerprints allow. "Largest difference" is the sample that moved most
(channel, time, frame); "residual" is the level of the rms of the difference over the worse channel, in dBFS, as the golden
message prints it. The peak of each render moved by 0.2 dB or less; the most is `low-light/scene-5-break`, -6.08 to -5.89 dBFS.

| Render | Largest difference | Residual |
|---|---|---|
| `low-light/scene-1-intro` | 6.73e-3, channel 0, 5.339 s (frame 256256) | -60.37 dB |
| `low-light/scene-5-break` | 2.28e-2, channel 1, 5.900 s (frame 283204) | -49.42 dB |
| `low-light/scene-6-build` | 1.80e-2, channel 1, 6.415 s (frame 307912) | -52.21 dB |
| `low-light/scene-8-outro` | 6.73e-3, channel 0, 5.339 s (frame 256256) | -60.41 dB |
| `glass-rain/scene-1-fog` | 1.43e-2, channel 1, 10.619 s (frame 509694) | -51.68 dB |
| `glass-rain/scene-2-rain` | 2.30e-2, channel 1, 6.495 s (frame 311760) | -48.85 dB |
| `glass-rain/scene-3-glass` | 2.78e-2, channel 1, 4.614 s (frame 221468) | -48.03 dB |
| `glass-rain/scene-4-garden` | 2.66e-2, channel 0, 5.848 s (frame 280687) | -49.08 dB |
| `glass-rain/scene-5-storm` | 3.45e-2, channel 1, 4.614 s (frame 221468) | -45.80 dB |
| `glass-rain/scene-6-clearing` | 1.73e-2, channel 1, 4.614 s (frame 221469) | -50.99 dB |

The largest of the ten is `glass-rain/scene-5-storm`, 3.45e-2 (29 dB below full scale), and the quietest difference
`low-light/scene-1-intro`, whose residual is -60.4 dB. Every other render (51: Low Light scenes 2, 3, 4 and 7, the demo
project's, the Starters' tracks and the Factory's items) is unchanged, sha256 for sha256.
