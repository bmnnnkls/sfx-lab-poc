---
status: active
date: 2026-12-17
note: "A review of the engine PI at ff20af7 (I0 to I5 step 11), made while I5 step 12 was built. Faults 1, 2, 4 and 5 are fixed in I5 step 13; fault 3 the owner left for after the merge (BACKLOG X46); of the four decisions to revisit, the first is I6's decision 1 (merge after part A, signed off by the owner on 2026-12-18), the third was settled in I5 step 13 (the signature left as it is, a preset storing its own copy; the library's two saves are BACKLOG L10), and the second and the fourth are I6's decision 12, open; the rest is undecided."
---
# The engine PI, reviewed before I5 lands

Written at `ff20af7`. Read: the gaps and flagship reports, the I5 plan and its ledger, the I6 outline, the ADRs, the
decisions, the backlog, the limits, the cost pass. Run: the probes a code review of 2026-11-17 left unfinished on
`park/engine-pi-review-tmp` (the voice ones ported to today's API), and a few new ones.

## What holds

* **The voice pool.** 3000 random sessions of notes, mode changes, glides and all-notes-off left no voice stuck; in 2000
  more, mono and legato always sounded the note the priority picks, and poly always sounded the newest.
* **The new settings survive** a save and a load with nothing lost (voices, glide, unison, routes, tunings).
* **The tests catch planted faults.** The review's mutation probes (a wrong note priority, no smoothing, a glide that
  jumps) each fail the suite.
* **The flagship voice costs 16 µs** a block at *Normal* against a budget of 40.

## Five faults

None is in the backlog as a fault. The PI's checks missed them because the shipped content hardly reaches them.

| # | Fault | Evidence | Fix, and its size |
|---|---|---|---|
| 1 | **A chord clicks once the voices run out.** Two spare voices fade two stolen notes; every further one in the same chord is cut at full level (ADR-0007 rule 4, `VoicePool.steal`) | Sine chords, 8 voices (the default), 2 s release, the largest second difference at a chord change: −1.5 dBFS with 4 notes, −6.9 with 3. Objective O2 asks −60. In the 61 reference renders only the Factory's *organ stab* does it (4 cuts, the loudest −23 dBFS) | **Fixed in I5's step 13**: four spares, a chord of up to four notes fades every steal (three notes −46.1 dBFS, four −36.9). The review's estimate: four spares −38.0 and −45.7 dBFS, six or eight the same, the 16 × 8 build 10.4 → 11.5 ms and 8 × 1 unchanged; step 13 measured every shape 6 to 18% slower to build, 8 × 1 +6 to 17%. Small, but it changes an ADR rule, and *organ stab*'s render moves |
| 2 | **Mute and solo click.** An inaudible track adds nothing from the next block on (`ChannelStrip.mixInto`), with no fade; blocked sends too | A sine at 0.8 steps by 0.79 at the mute | **Fixed in I5's step 13**: a 5 ms fade on the strip and its blocked sends (a step of 0.0053). A fade of 5 ms on the strip and its sends, as a switch has. Small; the group bus tests read the level right after a mute |
| 3 | **A sample played above its pitch aliases.** The sampler reads between two frames with a line and has no band limit | A bright 220 Hz saw as a sample: energy off the harmonics −31 dB at +7 semitones, −23.5 at +12, −18 at +24 | Mipmapped samples (a half-rate copy per octave) and a four-point read. Medium: it costs memory, and an audio clip's re-pitch should be looked at with it |
| 4 | **The reverb's predelay crackles while it moves.** It is rounded to whole frames (`reverb.node.ts`) | A sweep from 10 to 50 ms over half a second lifts the energy above 4 kHz by 41 dB | **Fixed in I5's step 13**: the predelay glides in 0.1 s (+0.7 dB above 4 kHz). Read between frames and glide, as the comb does. Small |
| 5 | **A library preset can bring another preset's voice settings.** The signature leaves out mode, priority and glide, so a second preset of the same patch reuses the first one's stored copy (`saveProjectPreset`) | Preset A saved mono with a glide, then B poly without: B inserted from the library is mono with a glide, and has A's route depth | **Fixed in I5's step 13** for a preset saved in a project (a copy of its own when its voice settings differ); saving a sound to the library with its presets, and adding one to a linked sound, still share the sound's copy (BACKLOG L10). See "Voice settings in the signature" below. Small to medium |

Recommendation: 1, 2, 4 and 5 as one step before the second listening check, so the owner listens once. 3 is its own
step, after the merge. Done on 2026-12-18: 1, 2, 4 and 5 are I5's step 13; 3 is open.

## Decisions to revisit

1. **One merge at the PI's end (I6).** It was settled on 2026-11-07. Since then 250 commits gathered on one machine, with
   no CI run and no copy until 2026-12-17. I6 also holds the content, the modulation UI, a UI review and the docs.
   Recommended: split it. **I6a** finishes the format (the v16 fixture, the catalog and bundle bump), tags the demo
   release, gets CI green and merges. **I6b** does the content and the UI on `main` in short branches. The cost: `main`
   has the new engine under the old content for a while, which the listening checks have already covered.
2. **Objective O1's 1.2×.** In I5's final campaign 184 of 235 measured rows cost more than 1.2 times their constant row
   (175 of 222 on I4b's code). Half of those add under 0.71 µs; the dearest adds 9.6. A ratio punishes a cheap node for
   being cheap. Recommended: judge the flagship voice with its routes against 40 µs, and drop the ratio.
3. **Voice settings in the signature.** I6's outline has its version bump sign them whole. A recall asks for an equal
   signature, so a preset would then be refused after a change of glide or mode, against I3b's decision 11 and its test.
   Recommended: leave the signature as it is, and store a new copy when the content differs.
4. **The design pass (13b) before the flagship.** No shipped sound uses what I5 built, so the PI can't yet be heard.
   Recommended: first a small flagship (the subtractive voice only, a panel, eight to twelve presets), then 13b on
   the UI it shows to be needed.

## Beyond the plan

* **A second machine.** Every figure is from one Apple M3 Pro, where the busiest scene's p99 callback takes about half the
  budget. A slower laptop may not hold it. One afternoon on an Intel or an older machine would answer that, X4 and V19.
* **CI for this branch.** The first run (pull request 11, 2026-12-17) failed: 10 of 8200 tests, so the build and the smoke
  tests never ran there. Nine are timeouts on a slower runner (eight at 5 s, one at 60 s). The tenth is real but not a
  sound fault: `fast-math.test.ts` refits two constants and wants every bit, and Node 22's `Math` gives one of them a
  different last bit (reproduced here on Node 22; Node 24 passes). The shipped constants are literals, so nothing the
  engine plays changes. The owner made Node 24 the project's minimum the same day (`engines`, `.nvmrc`, CI). The nine
  have longer limits by name, no comparison is looser, and all ten pass in the second run. That run failed on memory:
  `dormancy-twin.test.ts` needs about 4 GB of heap, Node's default limit (BACKLOG T18; the workers now get 6 GB). The smoke
  tests have still never run in CI for this branch. The golden renders are not in CI (T12). Since then CI's `npm test` leaves
  out the two heaviest files, the twin and `dormancy-differential.test.ts` (1.9 GB, 55 to 72 s on the runner), and runs the
  other 483; a local `npm test` and the gate still run all 485 (T18).
* **The demo release does not exist.** The message for a file below v16 names it as the last build that reads the file,
  and no tag has been made (V9).
* **The docs' weight.** The backlog has about 130 items, many of them lists of small things nobody will pick up, and
  STATUS says "one page" and has 288 lines. `docs/measurements` is 194 MB (W2). At the landing: close what has no
  tripwire, and cut STATUS to the present.
* **Where effort went.** I4 and I5 chased differences under −90 dBFS while a mute clicked. A short by-hand pass each
  iteration (play chords, mute, solo, sweep every knob, pitch a sample) would have found four of the five.

## What was not checked

The app by hand or in a browser; Firefox and Safari; `ui` and `state` code; the install and dormancy code beyond its own
tests; audio clips' aliasing (read in the sampler only). Fault 2 was measured on the strip, not in a whole engine.
