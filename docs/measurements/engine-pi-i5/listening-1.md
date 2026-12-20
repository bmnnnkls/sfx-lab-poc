# Engine PI, I5: the owner's first listening check

**What this is.** The plan's first listening check ([plan](../../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md), "Goldens, and listening";
decision 26), after step 6: the new oscillator and the new filter together. It takes about half an hour: 33 rows, most of them
a pair to play one after the other. Write what you hear in the Notes column, one line a row, or "fine".

**Where the files are.** `renders/listening-i5-1/` in the repository (git-ignored; open it in Finder). Each row names its
files by number: `NN-<name>-before.wav` is the sound before I5 (the set of commit `3b943a0`), `NN-<name>-after.wav` is the sound
now (commit `2fd3a1d`). A row with one file has only an `-after`. All are 48 kHz WAVs; none is normalised. The folder is made by
`scripts/engine-harness/render-listening.ts` (the command is in its header); the demos (rows 22 to 33) are short renders of one node
alone that the reference set does not have, and each is a pair whose "before" is the comparison the row names.

**What changed, in plain words.**

* **The oscillator** (step 5). The saw, pulse, square and triangle no longer make the harsh false notes the old ones made when they
  played high (the old naive waves; *Lo-fi* still has them, bit for bit). They run two frames (0.04 ms) later, which nothing can hear.
  *High* is a better-filtered 2x path. Every sound with an oscillator moved a little; the lists are in
  [step-5-moved-renders.md](step-5-moved-renders.md).
* **The filter** (step 6). One new filter design for all eight modes. A moving cutoff no longer makes a thump (the old one could
  make a bump 8 to 27 times the input's peak; now 1.03). `res` replaces `resonance` (the same sound at the same setting), and there
  is a new `drive`. At `res` 1 the lowpass, highpass and bandpass whistle by themselves. The lists are in
  [step-6-moved-renders.md](step-6-moved-renders.md); 50 of 61 renders moved, by a moving cutoff.

**Reading the rows.** "Moved" figures are the golden check's: the largest difference in any one band, as a share of its limit.
"Busiest" is the loudest (RMS) scene of an example, and for the Factory its loudest instrument (not an effect and not a Starter).

| # | Files (`renders/listening-i5-1/`) | What changed | What to listen for | Notes |
|---|---|---|---|---|
| 1 | `01-starter-basic-synth` | The saw is band-limited; the filter's cutoff moves per frame | Same patch, same level; the top should be smoother, not duller. A problem: any new buzz or click | |
| 2 | `02-starter-expressive-lead` | Moved 6.8 dB in one band (limit 1): a swept lead, so the saw and the cutoff both moved | The sweep should be cleaner and as bright; a problem: a lead that sounds thin or hollow | |
| 3 | `03-starter-fm-bell` | The oscillator is band-limited (the FM sidebands are not) | The bell should ring as before; a problem: a bell that lost its sparkle | |
| 4 | `04-starter-noise-sweep` | The swept filter makes no thump | A smooth sweep; a problem: a bump or click as it moves | |
| 5 | `05-starter-sine-sub` | The sine runs two frames late | Nothing: the two should be the same sound | |
| 6 | `06-starter-synced-delay` | The oscillator and the filter under the echo | The same echoes; a problem: any change in the repeats | |
| 7 | `07-demo-scene-1` | The busiest demo scene (-18.0 dBFS) | The same scene, with fewer false high notes | |
| 8 | `08-glass-rain-storm` | The busiest Glass Rain scene (-18.8 dBFS) | The same storm; the filters are almost the same | |
| 9 | `09-low-light-drop` | The busiest Low Light scene (-17.9 dBFS); the kick is 0.7 dB weaker | The kick's body a little lighter; is the drop still heavy enough? | |
| 10 | `10-factory-bass` | The Factory's loudest instrument; the saw and the swept filter moved | A bass as before, a little smoother on top | |
| 11 | `11-moved-demo-scene-3` | Moved most (11.6 dB in the 1 kHz band): the demo's lead is a square, its false notes are gone | A clean lead; that the old one sounded grainy up there is the point. A problem: a lead that went dull | |
| 12 | `12-moved-factory-drums-heart` | 2.9 dB lower in the 40 to 100 Hz band: the thump the old filter added is gone | A softer low end on each beat; is it still a heartbeat? | |
| 13 | `13-moved-factory-keys-and-synths-pad` | The saws are band-limited; the slow sweeps are smoother | A pad as before, a little cleaner | |
| 14 | `14-moved-factory-keys-and-synths-pluck` | Moved 4.6 dB in a band (limit 6): the saw and a resonant sweep at the attack | A pluck as before; a problem: a weaker attack | |
| 15 | `15-moved-low-light-scene-1-intro` | 4.4 dB in a band, 1.1 dB quieter: the kick's body | The kick lighter before its saturation; acceptable? | |
| 16 | `16-moved-factory-drums-knocks` | The sine is two frames late | Nothing: the same knocks | |
| 17 | `17-moved-factory-drums-kick` | 1.3 dB quieter (-13.0 to -14.3 dBFS): its ring lost the thump | The body about 4 dB weaker before its saturator, 1.3 dB at the end: still a kick? | |
| 18 | `18-moved-low-light-scene-2-groove` | 0.9 dB quieter: the same kick | The groove still carries; is the low end enough? | |
| 19 | `19-moved-low-light-scene-8-outro` | 0.8 dB quieter: the same kick | As row 18 | |
| 20 | `20-moved-low-light-scene-6-build` | 0.7 dB quieter, 1.4 dB in a band | The build as before | |
| 21 | `21-fm-drops` | The FM patch *Drops*: the oscillator's carrier is band-limited | The drops should chime as before; a problem: new roughness | |
| 22 | `22-saw-sweep-top` | A saw sweeping C5 to C8 over 4 s: before is *Lo-fi* (the old oscillator), after is off. Both at half scale | Before: the high notes are joined by false notes sweeping the other way. After: a clean sweep that fades at the top. Problem: any false note in the after | |
| 23 | `23-pulse-sweep-top` | The same with a pulse of width 0.3 | As row 22 | |
| 24 | `24-sync-1.5` | A saw hard-synced at ratio 1.5 at C6: before is *Normal*, after is *High*. Half scale | The classic sync tone. *High* should be cleaner; problem: harsh false notes at *Normal*, which X34 recorded | |
| 25 | `25-sync-2.7` | The same at ratio 2.7 | As row 24; this one is the worse case in X34 | |
| 26 | `26-high-chord` | A bright six-saw chord: before is *Normal*, after is *High*. Peak -4.6 dBFS (Normal), -4.3 (High); lowered to leave room | The same chord; *High* peaks 0.3 dB higher (X35). A problem: *High* clips or sounds harder | |
| 27 | `27-res-top-12db` | A -12 dBFS 110 Hz saw, cutoff 150 Hz to 4.5 kHz, 12 dB: before is `res` 0.95, after is `res` 1. Both lowered 10 dB after the filter (peaks -9.6 and -6.4) | A growing whistle that rides the sweep. At 1 it is louder and purer; problem: a jump or a squeal | |
| 28 | `28-res-top-24db` | The same at 24 dB, lowered 24 dB after the filter (both peak -5.8) | `res` 1 must not be quieter than 0.95 (RMS -20.4 against -21.3, so it is not). A problem: a drop in level near the top of the sweep | |
| 29 | `29-minor-third` | 440 and 523 Hz around a lowpass at 470 Hz, `res` 0.98: before is each tone at -30 dBFS, after at -18. Both lowered 10 dB | No roughness at -30; a little at -18 is accepted. A problem: roughness at -30 | |
| 30 | `30-ping-note-silence` | One click at `res` 1 (0.5 s), a loud note (4 to 5.5 s), then silence. One file, lowered 8 dB after the filter | A whistle that starts at its pitch with no blip; with the note the ring stays level, then settles near -6 dBFS (about -14 here, after the lowering). A problem: a pitch glide or a jump | |
| 31 | `31-pad-kick` | A held pad at `res` 0.98 with one loud kick at 4 s in the input. One file, lowered 8 dB after the filter | The pad may swell 2 to 4 dB for about 0.6 s after the kick: a recorded tripwire. A problem: a longer or bigger swell | |
| 32 | `32-bandpass-res-sweep` | White noise through a bandpass at 1 kHz, `res` 0.9 to 1 over 4 s. One file | A smooth rise into a whistle in the last second, no jump | |
| 33 | `33-drive` (+ `33-drive-mid.wav`) | A -12 dBFS 110 Hz saw, lowpass at 2 kHz: before is drive 0, mid is 0.5, after is 1 | Quiet signals keep their level and loud ones are squashed, so drive 1 is quieter (-17 against -36 dBFS RMS). A problem: it sounds only like a volume knob | |

**The owner's verdict (2026-12-06):** listened, all fine; no notes on any row or question.

## The owner's questions

1. **Hard sync (X34, rows 24 and 25):** are the synced leads acceptable at *Normal*, or does the harshness want a fix before the landing?
2. **High's peaks (X35, row 26):** is a peak 0.3 dB higher at *High* a worry?
3. **The drive (row 33):** does it sound like a volume knob?
4. **The resonance top (rows 27 to 32):** the whistle at `res` 1, the level at 24 dB, the swell after a kick, and the roughness at -18 dBFS: all acceptable?
5. **The kick's body (rows 9, 15, 17 to 20, and 12):** weaker before its saturator: still heavy enough?
6. **Anything that sounds broken**, in any row: say which and when.
