# Engine PI, I5: the owner's second listening check

Each row is also answered by measurement, as far as measurement goes, in [listening-2-measured.md](listening-2-measured.md).

**What this is.** The plan's second listening check ([plan](../../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md), "Goldens, and listening";
decision 26), before the landing: everything I5 changed, with the envelope, the LFO and the comb, which came after the
[first check](listening-1.md), and the five faults [the review before the landing](../../active/REPORT-pi-review-2026-12.md) found,
fixed in step 13. It takes about half an hour: 51 rows, most of them a pair to play one after the other. Write what you hear in the
Notes column, one line a row, or "fine".

**Where the files are.** `renders/listening-i5-2/` in the repository (git-ignored; open it in Finder). Each row names its files by
number: `NN-<name>-before.wav` and `NN-<name>-after.wav`. In rows 1 to 20 "before" is the sound before I5 (the set of commit
`3b943a0`) and "after" the sound at I5's last step; in the demos (rows 21 to 45) "before" is the comparison the row names. In row 33
and rows 46 to 51 "before" is the sound before step 13 (the code of commit `e479fac`) and "after" the same thing with step 13's code.
A row with one file has only an `-after`. All are 48 kHz WAVs; none is normalised. The folder is made by
`scripts/engine-harness/render-listening-2.ts` (the commands are in its header and below); the demos are short renders of one node, an
instrument or a small engine that the reference set does not have.

**Before it can be played.** The folder has to be made once, at the commit of I5's last step, from the main checkout:

```sh
# 1. Does the last step's code still render the working set (manifest retaken at 699f763, step 13)? Writes nothing.
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
# 2. Lay out the pairs and render the demos (about a second; it copies 40 reference WAVs). Skips row 33 and rows 46 to 51.
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts 3b943a0ba36cf74bfade6701e4f829305197cd7c 23d4746d3cc21779f4541cd323942c82ac93a474
```

Step 13's rows take one file from each side of the step. The script renders them with the code of the checkout it runs in, so it runs
once in a checkout of `e479fac` (a worktree, `git worktree add <path> e479fac`, with the script copied in, uncommitted) and once at
step 13's commit; each writes its seven files and nothing else (`--rows 51` after either renders that row alone):

```sh
# 3. In the checkout of e479fac: rows 33 and 46 to 51, the -before files.
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts --step-13 before
# 4. At step 13's commit: the same rows, the -after files.
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts --step-13 after
```

The folder holds 97 files, all but step 13's seven -before files as step 13's code renders them. Rows 1 to 45 but 28 and 33 were
made before step 13, and step 13's code renders them byte for byte. Row 28's after was rendered again at step 13 (`--rows 28` after the command of step 2, its after
copied in): its vibrato's restart now crossfades, as row 33's tremolo does, and differs from the file before by at most −76.7
dBFS, nothing to hear.

If step 1 reports every hash equal, the set `renders/699f763…` is the last step's sound. Step 2 may take it or `renders/23d4746…`
as its second argument: the two differ only in *organ stab*, which step 13 moved and step 2 does not copy (row 50 holds its pair).
If any hash differs, render the set at the last step's commit (`render-references.ts` with no flag, on a clean tree; it writes
`renders/<commit>/`) and give that folder's name as the second argument instead. Since the first check only step 13 has moved a
reference render: steps 7 to 11 left every render exact, so the sets of `2fd3a1d` (the first check's "after"), step 10's work set
and `23d4746` hold the same 61 hashes, and step 13's manifest holds 60 of them, *organ stab* alone differing.

**What changed since the first check, in plain words.**

* **The envelope** (step 7). It has a delay before the attack and a hold at the top, a curve for each of attack, decay and release
  (0 is the old straight line; +1 moves fast first, like a plucked string's decay; −1 slow first, a swell), a loop that cycles
  attack, hold and decay while a key is held, and a velocity amount. At its defaults it sounds as before, bit for bit.
* **The LFO** (step 8). A start phase, a fade-in after each restart, a *smooth* random shape that glides where *random* steps, a
  *one-shot* mode that runs one cycle and holds, and a seed with a choice of the same or a different sequence in each voice. At its
  defaults it sounds as before, bit for bit.
* **The comb** (step 9). In tune at high notes (it was flat), a pick position that takes out the partials with a node there, and a
  pitch change that glides over about 7.6 ms where it jumped. No shipped sound has a comb.
* **Denormals** (step 10). Tiny values in the EQ, the delay and the ping-pong, and in the math node's *Smooth* (step 12), are set to 0: no render moved.
* **The quality setting** (step 11). *File → Sound quality…* chooses *Normal* or *High*; the export can be made at *High*.
  The library's preview plays at the open project's quality.
* **Five fixes** (step 13). A chord of up to four notes on a full pool fades every voice it takes over (four spare voices, it was
  two). Muting, unmuting and soloing a track fade over 5 ms. The reverb's predelay glides to a new value. A preset keeps its own
  voice settings (no row: nothing to hear). An LFO with a fade no longer clicks when a note restarts it. The predelay's glide has a
  price on a jump: row 51 asks whether it is worse than the tick it replaces.

**Reading the rows.** Rows 1 to 20 are the first check's rows 1 to 20 (the same files after, since no render moved): a second listen
with fresh ears, and the place to say whether anything that was fine in isolation tires on a longer hearing. The demo levels in the
rows are the files' as rendered (peak, and RMS where it is the point). In step 13's rows a *step* is the largest jump between two
neighbouring frames, and a *corner* the largest second difference (|x[n] − 2x[n−1] + x[n−2]|, in dBFS): how sharp the wave's
sharpest bend is. A click is a big step or a sharp corner. The figures are read from the files.

| # | Files (`renders/listening-i5-2/`) | What changed | What to listen for | Notes |
|---|---|---|---|---|
| 1 | `01-starter-basic-synth` | The saw is band-limited; the filter's cutoff moves per frame | As at the first check: smoother top, the same patch | |
| 2 | `02-starter-expressive-lead` | A swept lead: the saw and the cutoff | A clean, bright sweep; a problem: thin or hollow | |
| 3 | `03-starter-fm-bell` | The carrier is band-limited (the FM sidebands are not) | The bell rings as before | |
| 4 | `04-starter-noise-sweep` | The swept filter makes no thump | A smooth sweep | |
| 5 | `05-starter-sine-sub` | The sine runs two frames late | Nothing: the same sound | |
| 6 | `06-starter-synced-delay` | The oscillator and the filter under the echo | The same echoes | |
| 7 | `07-demo-scene-1` | The busiest demo scene | Fewer false high notes | |
| 8 | `08-glass-rain-storm` | The busiest Glass Rain scene | The same storm | |
| 9 | `09-low-light-drop` | The busiest Low Light scene; the kick 0.7 dB weaker | Still heavy enough? | |
| 10 | `10-factory-bass` | The Factory's loudest instrument | A bass as before, smoother on top | |
| 11 | `11-moved-demo-scene-3` | Moved most: the lead's square no longer folds | A clean lead, not a dull one | |
| 12 | `12-moved-factory-drums-heart` | The old filter's thump is gone (2.9 dB in the low band) | Still a heartbeat? | |
| 13 | `13-moved-factory-keys-and-synths-pad` | Band-limited saws, smoother sweeps | A pad as before | |
| 14 | `14-moved-factory-keys-and-synths-pluck` | The saw and a resonant sweep at the attack | The attack as strong | |
| 15 | `15-moved-low-light-scene-1-intro` | The kick's body | Acceptable? | |
| 16 | `16-moved-factory-drums-knocks` | The sine two frames late | Nothing | |
| 17 | `17-moved-factory-drums-kick` | 1.3 dB quieter: the ring lost the thump | Still a kick? | |
| 18 | `18-moved-low-light-scene-2-groove` | The same kick | The low end enough? | |
| 19 | `19-moved-low-light-scene-8-outro` | The same kick | As row 18 | |
| 20 | `20-moved-low-light-scene-6-build` | 0.7 dB quieter | The build as before | |
| 21 | `21-env-curves` | Four notes of a −12 dBFS saw through the envelope (decay 0.4 s, sustain 0.3, release 0.5 s): before all curves 0 (the old line), after decay and release at +1 | After: a natural, plucked fall that is quieter on average (RMS −29.4 against −24.6). A problem: a click where a segment ends | |
| 22 | `22-env-swell` | One long note, attack 1.5 s: before curve 0, after attack curve −1 | After: a swell that stays low, then rises late and fast, and arrives on time. A problem: a jump at the top | |
| 23 | `23-env-delay-hold` | Four notes, delay 0.25 s and hold 0.3 s | Each note starts a quarter second after its key and sits at full level before it decays. A problem: a click at either edge | |
| 24 | `24-env-loop` | One note held 3.5 s, loop on (attack 0.05, decay 0.15, sustain 0.2) | A steady pulsing while the key is held, then the release. A problem: a click at each new cycle | |
| 25 | `25-env-retrigger` | A note every 0.15 s, each 0.1 s long, so every stage is retriggered: before curves 0, after all curves +1 | No click on any retrigger in either. A problem: a tick in the after that the before does not have | |
| 26 | `26-env-velocity` | Four notes at velocities 1, 0.7, 0.4 and 0.15: before velocity amount 0, after 1 | Before: four equal notes. After: each quieter than the last, the last very soft | |
| 27 | `27-lfo-phase` | A saw through a tremolo (`uni` on its gain, 2 Hz), restarted every 1.5 s: before phase 0, after 0.5 | Each restart begins at another point of the cycle; the same tremolo. A problem: a jump at a restart | |
| 28 | `28-lfo-fade` | A sine at A4 with a 5 Hz vibrato of a semitone, restarted every 2 s: before fade 0, after 1.5 s | After: each note starts steady and the vibrato grows in. A problem: a pitch jump at the restart | |
| 29 | `29-lfo-smooth` | A sine whose pitch a 4 Hz random LFO moves by up to 3 semitones: before *random*, after *smooth* | Before steps between notes; after glides between the same kind of values. A problem: a kink or a click in the after | |
| 30 | `30-lfo-one-shot` | A saw's cutoff swept up by a 0.5 Hz saw LFO, the key pressed every 3 s: before *note*, after *one-shot* | Before: the sweep repeats. After: one sweep after each key, then it stays bright. A problem: a jump when it holds | |
| 31 | `31-lfo-seed` | The pitch of row 29's *random*: before seed 1, after seed 2 | Two different but equally random tunes; each file is the same every time it is made | |
| 32 | `32-lfo-voices` | Two sines a third apart, each moved by its own voice's random LFO: before *same*, after *differ* | Before: the two move together (parallel). After: they move apart | |
| 33 | `33-lfo-fade-retrigger` | A 233 Hz sine through the tremolo of row 27 at 4 Hz, `fade` 0.3 s, restarted every 0.75 s: before the code before step 13, after step 13's | Fixed in step 13 (it replaces the owner's call of 2026-12-07). Before: a restart drops the level to 0 at once, a click at each restart (a step of 0.07 to 0.25 at a peak of 0.5). After: no click; at each restart the tremolo crossfades over 5 ms from where it was into the new cycle, which fades back in (a step of 0.0063 to 0.0076 from each restart through 10 ms after it, under the sine's own 0.015; above 1 kHz around a restart −78.4 dBFS at the loudest, −29.3 before) | |
| 34 | `34-comb-in-tune` | One note a second, C3, C4, C5, C6, C7 and 4 kHz: before a quiet sine at each note, after a pluck through the comb | The plucks at the sines' pitches, the high ones too. The plucks are quieter (RMS −40 dBFS). A problem: a pluck sharp or flat of its sine | |
| 35 | `35-comb-position` | A pluck at 220 Hz: before position 0 (off), after 0.5 (struck in the middle) | After: hollower, every second partial gone, the same pitch, and about 3 dB quieter because of it | |
| 36 | `36-comb-jump-down` | A bright ring from note 45 that jumps an octave down (to 33) at 1 s | A quick bend down, no click. The highs stay clean (−69.9 dBFS above 8 kHz in the tests) | |
| 37 | `37-comb-jump-up` | The same ring jumping two octaves up (to 69) | A quick bend up; the highs brighten briefly as the shorter loop rings on the old ring (−20 to −27 dBFS above 8 kHz in the tests, recorded). A problem: a harsh burst | |
| 38 | `38-comb-4k-damped` | Plucks at 4 kHz, feedback 0.995: before damping 0.5, after 0.9 | **Tripwire** (the owner's call, 2026-12-17): at 0.9 the ring is gone in two or three periods, a click with no pitch to hear, outside the tuning check. A problem: a pitch you can hear, and it is wrong | |
| 39 | `39-drive-full-scale` | A full-scale 110 Hz sine through a lowpass at 2 kHz: before drive 0, after drive 1 | **Tripwire** (the owner's call, 2026-12-05): at drive 1 a full-scale sine comes out 33 dB down (RMS −36.1 against −3.1), small signals keeping their level. Turn the after up to compare the colour. A problem: drive that only sounds like a volume knob | |
| 40 | `40-sync-2.7` | A saw hard-synced at ratio 2.7 at C6: before *Normal*, after *High* (the first check's row 25) | **Tripwire** (BACKLOG X34): are synced leads harsh at *Normal*? | |
| 41 | `41-high-chord` | The six-saw chord: before *Normal*, after *High* (row 26 of the first check) | **Tripwire** (X35): *High* peaks 0.3 dB higher. A problem: *High* sounds harder or clips | |
| 42 | `42-high-dry-wet` | White noise, half dry and half through a lowpass at 20 kHz (flat in the band): before *Normal*, after *High* | **Tripwire** (X35): at *High* the mix notches near 10 kHz (RMS −22.2 against −19.7). A problem: a dry/wet sound that is audibly duller at *High* | |
| 43 | `43-pad-kick` | The held pad at `res` 0.98 with one loud kick at 4 s (row 31 of the first check) | **Tripwire** (step 6): a swell of 2 to 4 dB for about 0.6 s after the kick. A problem: a longer or bigger swell | |
| 44 | `44-start-from-rest` | Eight saw notes at C6, each a fresh oscillator starting at full level: before *Lo-fi*, after the band-limited saw. Half scale | **Tripwire** (X38): the first edge after a start from rest is not band-limited, a first peak of 1.22. A problem: a click at the note's start in the after that the before has not | |
| 45 | `45-osc-retrigger` | A saw at C3 with a 2 ms attack, a note every 0.26 s: before `retrigger` *free*, after *note* | After: every note starts at the same point of the wave, so the attacks are alike; before, each attack differs a little | |
| 46 | `46-steal-chord` | Seventh chords of four notes, one every half second, each held 0.4 s, twelve of them, on an instrument of 8 plain sine voices that ring 2 s after release: from the third chord on, every note takes over a voice still sounding. An eighth of the full level. Before two spare voices, after four | Before: a click at every chord change (the sharpest corner −20.9 dBFS, −2.8 at full level). After: no click (−55.0, −36.9 at full level; the sines' own corners elsewhere −59.4) | |
| 47 | `47-mute` | A track muted and unmuted three times, a second apart, each at a peak of the tone: 7 s of a 220 Hz sine at 0.8 (the engine's soft clip takes its peak to 0.66), then 7 s of a bright chord of four saws | Before: a click at each mute and unmute (the sine steps by 0.66 in one frame; the chord's level falls from full to nothing in one frame). After: no click; a fade of 5 ms (the sine's largest step at a switch 0.023, its own; the level changes by at most 0.0065 a frame) | |
| 48 | `48-solo` | A 220 Hz sine at 0.5 on one track and a 330 Hz sine at 0.3 on another; the second is soloed and unsoloed three times, a second apart, so the low tone cuts out and comes back | Before: a click on the low tone each time (a step of 0.40 to 0.41). After: no click; the low tone fades out and in over 5 ms (largest step at a switch 0.027, the two tones' own) | |
| 49 | `49-predelay-sweep` | A 220 Hz sine at 0.5 through the reverb (*Mix* 0.5), its predelay moving from 10 to 50 ms over half a second and back, three times | Before: a crackle or buzz while it moves (energy above 4 kHz over the sweeps −59.5 dBFS, with the predelay held −118.0). After: smooth (−115.5), with a slight bend in pitch while it moves, as a tape delay's time knob gives | |
| 50 | `50-organ-stab` | The Factory's *organ stab*, the one reference render step 13 moved: before the render in the set before step 13 (`23d4746`, which the code before step 13 renders byte for byte), after step 13's code (the working set retaken at `699f763` holds the same file) | The clicks at 4.0 s and 8.0 s are gone (the sharpest corner over a change's first three frames −32.4 → −69.4 and −31.4 → −54.5 dBFS). The rest sounds the same, though its frames differ a little: its oscillators run free, so a note starts at the phase its voice's oscillators have, and a note that takes over a voice now plays in another | |
| 51 | `51-predelay-jump` | Through the reverb (*Mix* 0.5) while its predelay jumps between 0 and 100 ms once a second, six times: 7 s of a bright saw at 233 Hz, then 7 s of a high sine at 7.9 kHz. A jump like this comes from a preset change or a stepped automation curve, not from turning the knob by hand (row 49) | **Tripwire**, a question for you: which is worse? Before: a tick at each jump, heard in the reverb, which rings on for about half a second. After: no tick, but the reverb's sound swoops in pitch for about 0.3 s at each jump, and on the high sine it turns harsh for a moment (on a 100 → 0 ms jump the read runs up to 3.3 times as fast, so its highs fold back below 20 kHz; on 0 → 100 ms it runs backwards for 44 ms). Neither shows as a step in the wave: the jump reaches the output through the reverb. Measured as the energy off the tone's own frequencies (−68.8 dBFS for the saw, −92.0 for the sine with the predelay held), averaged over the six jumps: saw, 0 to 85 ms after a jump −37.5 before, −31.8 after; 85 to 171 ms −37.5 and −23.4; 256 to 341 ms −44.4 and −27.0; 0.5 s on −53.7 and −37.8. Sine, the same windows: −39.4 and −27.5; −38.9 and −17.6; −52.2 and −25.6; −67.8 and −40.3 | |

**The owner's verdict:** (to be filled in)

## The owner's questions

1. **The envelope's curves, delay, hold, loop and velocity (rows 21 to 26):** do they sound as their names say, and is anything clicking?
2. **The LFO (rows 27 to 32):** phase, fade, *smooth*, *one-shot*, seed and voices as their names say?
3. **Step 13's fixes (row 33, rows 46 to 50):** is each click gone in the after, and does anything new come with the fix (the
   predelay's bend in pitch, a mute that sounds late)?
4. **The comb (rows 34 to 38):** in tune; the position; the glide up and down; the damped 4 kHz pluck acceptable as a click?
5. **The drive (row 39):** does it sound like more than a volume knob?
6. **The tripwires (rows 40 to 44):** hard sync at *Normal*, *High*'s peaks and its dry/wet notch, the swell after a kick, the start from rest: any of them wanting a fix before the landing?
7. **The predelay on a jump (row 51):** which is worse, the tick in the before or the swoop in the after?
8. **Anything that sounds broken**, in any row: say which and when.

## Not demoed

* The envelope's velocity reads the voice's velocity fact; row 26 renders each note in a voice of its own at a fixed velocity, not a
  played sequence.
* The LFO synced to the tempo (its rate is cycles per beat, as before I5) and the oscillator's `pm` input: no row of their own.
* The quality dialog and the export's checkbox: the sounds are rows 40 to 42; the controls are checked by the smoke specs.
* Step 13's preset fix (nothing to hear) and the fade of a send to a return track under a mute or a solo (the fade of rows 47 and
  48; `mute-fade.test.ts` checks it).
