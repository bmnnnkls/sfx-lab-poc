# Engine PI, I5: the owner's second listening check

**What this is.** The plan's second listening check ([plan](../../active/PLAN-engine-pi-i5-dsp-kit.md), "Goldens, and listening";
decision 26), before the landing: everything I5 changed, with the envelope, the LFO and the comb, which came after the
[first check](listening-1.md). It takes about half an hour: 45 rows, most of them a pair to play one after the other. Write what you
hear in the Notes column, one line a row, or "fine".

**Where the files are.** `renders/listening-i5-2/` in the repository (git-ignored; open it in Finder). Each row names its files by
number: `NN-<name>-before.wav` and `NN-<name>-after.wav`. In rows 1 to 20 "before" is the sound before I5 (the set of commit
`3b943a0`) and "after" the sound at I5's last step; in the demos (rows 21 to 45) "before" is the comparison the row names. A row with
one file has only an `-after`. All are 48 kHz WAVs; none is normalised. The folder is made by
`scripts/engine-harness/render-listening-2.ts` (the command is in its header and below); the demos are short renders of one node
alone that the reference set does not have.

**Before it can be played.** The folder has to be made once, at the commit of I5's last step, from the main checkout:

```sh
# 1. Does the last step's code still render the working set (manifest at 23d4746)? Writes nothing.
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
# 2. Lay out the pairs and render the demos (about a second; it copies 40 reference WAVs).
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts 3b943a0ba36cf74bfade6701e4f829305197cd7c 23d4746d3cc21779f4541cd323942c82ac93a474
```

If step 1 reports every hash equal, the set `renders/23d4746…` is the last step's sound and step 2 uses it as written. If any differs,
render the set at the last step's commit (`render-references.ts` with no flag, on a clean tree; it writes `renders/<commit>/`) and
give that folder's name as the second argument instead. No reference render has moved since the first check: steps 7 to 11 left
every render exact, and the sets of `2fd3a1d` (the first check's "after"), step 10's work set and `23d4746` hold the same 61 hashes.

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

**Reading the rows.** Rows 1 to 20 are the first check's rows 1 to 20 (the same files after, since no render moved): a second listen
with fresh ears, and the place to say whether anything that was fine in isolation tires on a longer hearing. The demo levels in the
rows are the files' as rendered (peak, and RMS where it is the point).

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
| 33 | `33-lfo-fade-retrigger` | A 233 Hz sine through the tremolo of row 27 at 4 Hz, restarted every 0.75 s: before fade 0, after fade 0.3 s | **Tripwire** (the owner's call, 2026-12-07): with a fade, a restart drops the level to 0 at once and fades in. Expect a click at each restart in the after: the wave jumps by up to 0.25 at a peak of 0.5 (the before by 0.007). The question is whether it bothers you | |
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

**The owner's verdict:** (to be filled in)

## The owner's questions

1. **The envelope's curves, delay, hold, loop and velocity (rows 21 to 26):** do they sound as their names say, and is anything clicking?
2. **The LFO (rows 27 to 32):** phase, fade, *smooth*, *one-shot*, seed and voices as their names say?
3. **The fade on a restart (row 33):** it clicks on a plain sine. Keep it, or have a restart under a fade ramp down first?
4. **The comb (rows 34 to 38):** in tune; the position; the glide up and down; the damped 4 kHz pluck acceptable as a click?
5. **The drive (row 39):** does it sound like more than a volume knob?
6. **The tripwires (rows 40 to 44):** hard sync at *Normal*, *High*'s peaks and its dry/wet notch, the swell after a kick, the start from rest: any of them wanting a fix before the landing?
7. **Anything that sounds broken**, in any row: say which and when.

## Not demoed

* The envelope's velocity reads the voice's velocity fact; row 26 renders each note in a voice of its own at a fixed velocity, not a
  played sequence.
* The LFO synced to the tempo (its rate is cycles per beat, as before I5) and the oscillator's `pm` input: no row of their own.
* The quality dialog and the export's checkbox: the sounds are rows 40 to 42; the controls are checked by the smoke specs.
