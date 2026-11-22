# Engine PI, I4a step 5: the renders that changed

**Question.** Which of the 61 reference renders sound different after I4a's whole blocks (step 5: every track renders a block once;
an instrument splits only its own global and voice stages, at its own notes; a glide's pitch follows its line) than they did after
I3b, by how much, and why? The owner listens to those before the references are retaken
([ADR-0012](../../decisions/adr/0012-determinism.md) rule 8; the plan's [step 5](../../archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md),
decision 14: "accepted by the owner's listening check, the references retaken, as at I3b's step 5"). Steps 1 to 4 left every render
exact against [I3b's references](../engine-pi-i3b/references.json).

**Method.** The reference set (`referenceRenders()` in `tests/harness/references.ts`) rendered at `bf740c2` with step 5's
uncommitted tree (`render-references.ts --allow-dirty`; the manifest and fingerprints it writes into the I3b campaign folder were put
back from git at once), and compared render by render with I3b's WAVs: the golden harness's exact comparison (`compareAudio`), its
settled or stochastic check (`compare-render-sets.ts`), the level and the peak. `npm run golden` against I3b's references: exact mode
fails 11 renders (the 8 Low Light scenes and Glass Rain's 3 to 5; Glass Rain's 1, 2 and 6 and the Factory's *wander* moved by under
1e-6); with `GOLDEN_EXACT=0` (settled and stochastic mode against I3b's fingerprints) 1 of 61 fails, `low-light/scene-4-hook`, by its
length (below). Machine: Apple M3 Pro, Node v24.22.1, 48 kHz, 128-frame blocks.

**The rest is neutral.** A scratch copy of step 5's tree (not committed) whose engine, after collecting a block's events as step 5
does, mixes the block as before step 5 (every track, its insert graph, its strip, the boards and the master split at every note event
of any track, each track's instrument rendered once per piece, the curves handed over per piece) reproduces I3b's 61 renders bit for
bit: `render-references.ts --verify` there matches 61 of 61 sha256 hashes of I3b's manifest. So everything in the step but the
splitting (the per-track lists, the instrument's segment loop with its offsets and the global outputs put back together, the curves
filled across a block's horizons, the audio tracks' playback, a hand-back in a target's first block) leaves the set as it was, and
every change below comes from no longer splitting a track at another track's notes (decision 14). No render in the set glides: with
the glide's change (decision 15) taken out, `npm run golden` fails the same 11 renders by the same amounts.

**Why they changed.** Before step 5 every note event of any track cut every track's render there; now only the instrument whose
event it is cuts its global and voice stages, and everything else renders the whole block. Three things were restarted at those
cuts and now run whole (found by taking parts out of both trees, the scratch copy and step 5's, in one process):

* **Where a released voice is freed** (Low Light's scenes 1 to 4 and 6 to 8: peaks 0.42 to 0.63 apart, residual −35 to −42 dB, the
  level within 0.02 dB). A released voice is found silent, and freed, at the end of one of its instrument's renders (ADR-0007's 50 ms
  of silence). A freed voice is not rendered, so its oscillators' phases and its noise generator stop where they are, and the next
  note it plays starts them from there. With fewer cuts a voice renders up to 127 more silent frames before it is freed, so that next
  note starts its noise and its phases elsewhere: the same sound, other samples. No voice is stolen in these scenes, and every note
  takes the slot it took before. In *2-groove* it is the kick's voices and the clap's noise: the largest difference, 0.630 at
  frame 253485, is the kick's (the kick and the shaker alone give it there); with the kick's notes out the clap's moves the scene
  by 0.507 at 5.322 s, and only while the shaker plays (the shaker's 16ths, off the block grid, cut the clap's renders before);
  with the kick's notes out and the shaker's or the clap's too, the scene differs by 2e-3. With every voice that starts from free reset first, in both trees, the eight scenes differ by at most 0.05 (residual −58 to
  −64 dB) and *4-hook*'s lengths agree. The clap's sound no longer depends on another track's notes.
* **The kick's voice stage** (the same scenes, most of what remains: with its notes taken out as well, at most 1.6e-2, residual −80
  dB or less, *1-intro* within 6.7e-7). Its dive is a route on a resonant ring filter's cutoff, which the filter redesigns every 16
  frames from the start of each render (ADR-0005 rule 3), and its block-rate parameters ramp to each render's target: the other
  tracks' notes no longer move those points in the kick's voices.
* **Block-rate ramps and the 16-frame cadence in the shared stages, insert graphs, returns and the master** (Glass Rain's scenes,
  Low Light's *5-break*, the Factory's *wander*: 1.5e-8 to 1.6e-4, residual −120 dB or less). A parameter a wire moves at block
  rate, a set's ramp, and a modulated filter's or EQ's redesign in those stages restarted at every note of any track; they now run a
  whole block.

**Beyond *settled*.** One render: `low-light/scene-4-hook` is 515 frames (10.7 ms) shorter, 536508 against 537023, and the
stochastic check holds a render to its length within a block. A bounce ends at the last sample above −80 dBFS after the tail
(`bounce.ts`), and the tail of this scene's last notes is a different draw of the same sound (the first reason above), so its last
sample over the line comes earlier; with every voice that starts from free reset first in both trees the lengths agree (536796). The
render's spectrum is within 0.3 dB of I3b's in every band and its level within 0.01 dB.

**How to listen.** For each render the two WAVs are, from the repository root, I3b's at
`renders/79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty/<id>.wav` and step 5's at
`renders/bf740c2f796c948219ea5cb642117cf60b68282a-dirty/<id>.wav` (`<id>` is the first column, for instance
`renders/79a1490b7cb5a238193ecdb94d9db7aa7fa80bab-dirty/low-light/scene-2-groove.wav` against
`renders/bf740c2f796c948219ea5cb642117cf60b68282a-dirty/low-light/scene-2-groove.wav`). The folders are gitignored: they exist in
this checkout only. Listen to the clap and the kick in Low Light's scenes 1 to 4 and 6 to 8, and to *4-hook*'s last second.

**The retake.** The owner passed the listening check on 2026-11-21, the freed voices' changes among them. The set was then rendered
from step 5's clean commit `4cc0377` (`render-references.ts`) into the manifest and fingerprints beside this file; its WAVs are in
`renders/4cc03775139bad43f5afb75b96285bb263b29869/`, byte-identical to the renders of the listening check (61 of 61). 61 renders
(the empty `demo/scene-4` left out, as before); `render-references.ts --verify` reproduces 61 of 61 hashes, `npm run golden` passes
123 of 123. I3b's set stays in git in `docs/measurements/engine-pi-i3b/`.

**Result.** "Largest difference" is the sample that moved most (channel, time, frame), against I3b; "residual" the level of the rms
of the difference over the worse channel, in dBFS, as the golden message prints it; "level" the whole render's rms against I3b's,
in dB; "peak" I3b's then step 5's, in dBFS; "frames" where the lengths differ; "check" the golden harness's settled or stochastic
mode against I3b's render, the largest band difference (every example scene has seeded random sources, so is stochastic). The 46
renders marked identical are byte-identical (sha256). Why: *voices*, where a released voice is freed; *kick*, the kick's voice
stage; *whole*, block-rate ramps and the 16-frame cadence in shared stages, insert graphs and the master.

| Render | Largest difference | Residual | Level | Peak | Frames | Check | Why |
|---|---|---|---|---|---|---|---|
| `low-light/scene-1-intro` | 6.16e-01, channel 1, 5.281 s (frame 253479) | -41.75 dB | +0.02 | -2.95 → -2.93 |  | stochastic: 0.7 dB | voices (the kick's), kick |
| `low-light/scene-2-groove` | 6.30e-01, channel 0, 5.281 s (frame 253485) | -34.76 dB | -0.00 | -2.83 → -2.83 |  | stochastic: 0.5 dB | voices (the clap's and the kick's), kick |
| `low-light/scene-3-stab` | 5.30e-01, channel 1, 4.801 s (frame 230449) | -35.47 dB | +0.01 | -2.59 → -2.60 |  | stochastic: 0.3 dB | voices, kick |
| `low-light/scene-4-hook` | 5.48e-01, channel 0, 4.801 s (frame 230434) | -34.59 dB | +0.00 | -2.70 → -2.70 | 537023 → 536508 | stochastic: 0.3 dB; fails by its length | voices, kick; a shorter tail |
| `low-light/scene-5-break` | 1.59e-04, channel 0, 6.242 s (frame 299624) | -120.71 dB | -0.00 | -5.91 → -5.91 |  | stochastic: 0.0 dB | whole |
| `low-light/scene-6-build` | 5.59e-01, channel 0, 4.321 s (frame 207399) | -36.56 dB | +0.01 | -2.70 → -2.71 |  | stochastic: 0.2 dB | voices, kick |
| `low-light/scene-7-drop` | 4.21e-01, channel 1, 7.248 s (frame 347911) | -37.54 dB | +0.01 | -2.39 → -2.36 |  | stochastic: 0.1 dB | voices, kick |
| `low-light/scene-8-outro` | 5.99e-01, channel 0, 5.761 s (frame 276524) | -42.21 dB | +0.01 | -2.57 → -2.56 |  | stochastic: 0.3 dB | voices (the kick's), kick |
| `glass-rain/scene-1-fog` | 1.49e-08, channel 0, 10.480 s (frame 503059) | -187.28 dB | -0.00 | -11.72 → -11.72 |  | stochastic: 0.0 dB | whole |
| `glass-rain/scene-2-rain` | 2.98e-08, channel 0, 10.593 s (frame 508473) | -189.58 dB | -0.00 | -7.09 → -7.09 |  | stochastic: 0.0 dB | whole |
| `glass-rain/scene-3-glass` | 7.12e-06, channel 1, 1.175 s (frame 56400) | -144.27 dB | -0.00 | -4.26 → -4.26 |  | stochastic: 0.0 dB | whole |
| `glass-rain/scene-4-garden` | 1.01e-04, channel 1, 1.304 s (frame 62615) | -125.72 dB | +0.00 | -2.68 → -2.68 |  | stochastic: 0.0 dB | whole |
| `glass-rain/scene-5-storm` | 1.43e-04, channel 1, 1.304 s (frame 62615) | -122.77 dB | +0.00 | -1.88 → -1.88 |  | stochastic: 0.0 dB | whole |
| `glass-rain/scene-6-clearing` | 9.98e-07, channel 0, 10.109 s (frame 485234) | -166.07 dB | -0.00 | -9.31 → -9.31 |  | stochastic: 0.0 dB | whole |
| `demo/scene-1` | identical | | | | | settled: passes |  |
| `demo/scene-2` | identical | | | | | settled: passes |  |
| `demo/scene-3` | identical | | | | | settled: passes |  |
| `starters/basic-synth` | identical | | | | | settled: passes |  |
| `starters/fm-bell` | identical | | | | | settled: passes |  |
| `starters/noise-sweep` | identical | | | | | stochastic: passes |  |
| `starters/sine-sub` | identical | | | | | settled: passes |  |
| `starters/expressive-lead` | identical | | | | | settled: passes |  |
| `starters/synced-delay` | identical | | | | | settled: passes |  |
| `starters/low-cut` | identical | | | | | settled: passes |  |
| `starters/widener` | identical | | | | | settled: passes |  |
| `factory/drums/kick` | identical | | | | | stochastic: passes |  |
| `factory/drums/clap` | identical | | | | | stochastic: passes |  |
| `factory/drums/hat` | identical | | | | | stochastic: passes |  |
| `factory/drums/open-hat` | identical | | | | | stochastic: passes |  |
| `factory/drums/shaker` | identical | | | | | stochastic: passes |  |
| `factory/drums/knocks` | identical | | | | | settled: passes |  |
| `factory/drums/crash` | identical | | | | | stochastic: passes |  |
| `factory/drums/heart` | identical | | | | | settled: passes |  |
| `factory/bass/bass` | identical | | | | | settled: passes |  |
| `factory/bass/sub` | identical | | | | | settled: passes |  |
| `factory/keys-and-synths/organ-stab` | identical | | | | | stochastic: passes |  |
| `factory/keys-and-synths/pluck` | identical | | | | | stochastic: passes |  |
| `factory/keys-and-synths/pad` | identical | | | | | settled: passes |  |
| `factory/generative/bells` | identical | | | | | stochastic: passes |  |
| `factory/generative/drops` | identical | | | | | stochastic: passes |  |
| `factory/generative/ticks` | identical | | | | | stochastic: passes |  |
| `factory/textures/drone` | identical | | | | | stochastic: passes |  |
| `factory/textures/riser` | identical | | | | | stochastic: passes |  |
| `factory/textures/dust` | identical | | | | | stochastic: passes |  |
| `factory/textures/rain` | identical | | | | | stochastic: passes |  |
| `factory/textures/wind` | identical | | | | | stochastic: passes |  |
| `factory/effects/tracks/wander` | 2.98e-08, channel 0, 8.475 s (frame 406794) | -190.07 dB | +0.00 | -0.64 → -0.64 |  | stochastic: 0.0 dB | whole |
| `factory/effects/tracks/low-cut` | identical | | | | | settled: passes |  |
| `factory/effects/tracks/widener` | identical | | | | | settled: passes |  |
| `factory/effects/returns/room` | identical | | | | | settled: passes |  |
| `factory/effects/returns/hall-low-light` | identical | | | | | settled: passes |  |
| `factory/effects/returns/hall-glass-rain` | identical | | | | | settled: passes |  |
| `factory/effects/returns/echo` | identical | | | | | settled: passes |  |
| `factory/effects/master/dj-filter` | identical | | | | | settled: passes |  |
| `factory/effects/master/haze-and-hush` | identical | | | | | settled: passes |  |
| `factory/starters/basic-synth` | identical | | | | | settled: passes |  |
| `factory/starters/fm-bell` | identical | | | | | settled: passes |  |
| `factory/starters/noise-sweep` | identical | | | | | stochastic: passes |  |
| `factory/starters/sine-sub` | identical | | | | | settled: passes |  |
| `factory/starters/expressive-lead` | identical | | | | | settled: passes |  |
| `factory/starters/synced-delay` | identical | | | | | settled: passes |  |
