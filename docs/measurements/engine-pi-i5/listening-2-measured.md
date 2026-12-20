# Engine PI, I5: the second listening check, measured

**What this is.** The 51 rows of the owner's [second listening check](listening-2.md) answered by measurement as far as
measurement goes: for each row the kind of question it asks, one check for each thing it asks, the figures and a verdict. It does not replace
listening where a row asks about taste, and it says where a measure cannot answer.

**Taken at** `515ee6e` over the folder `renders/listening-i5-2/` (97 files, as [listening-2.md](listening-2.md) made them). One
exception: row 49's after was rendered again with the reverb's fix (below; the file's sha1 starts `e5ecac1bd19c`, it was
`4016b7855831`), and row 51's after was rendered again too and is byte for byte the same. The measures are in
`tests/harness/hearing.ts` (tested in `tests/harness/hearing.test.ts`) and the row table in
`scripts/engine-harness/measure-listening-2.ts`. All three were new and uncommitted when this was written. Every figure is
deterministic: two runs, 66.6 s and 67.6 s, gave the same table and the same JSON apart from the run times.

```sh
SFX_RENDERS_DIR=<renders> node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/measure-listening-2.ts <out.json>
```

## In plain words

**What was measured.** Five kinds of measure, each a function from samples to numbers:

* **Loudness** (ITU-R BS.1770-4, the broadcast standard): how loud a file is to an ear, in LUFS. A difference of 1 LU is about the
  smallest change of overall level a listener notices.
* **"Is it the same sound?"** This is answered by seven readings together (`alike` and `sameVerdict` in `hearing.ts`). Any one
  that finds a difference makes the pair "different".
  * The **noise-to-mask ratio** (NMR) of a simplified ITU-R BS.1387 (PEAQ) model. In each 43 ms slice and each narrow band it works
    out how much of the difference the sound around it hides; above 0 dB the model calls the difference audible.
  * The **level in each band over time**: how much louder or quieter each part of the spectrum is, moment by moment. Over 1 dB
    counts, about the smallest level change heard. A band counts while it is within about 40 dB of the loudest moment around it
    (the 85 ms read and 21 ms either side). Whether a part further down is heard at all is the NMR's to judge.
  * The **pitch of steady partials**: over 5 cents counts, held for 0.2 s.
  * The **relation of the two channels**: the level difference between left and right, and how alike the two are (their
    coherence), band by band. These are what place a sound in the stereo image. A change of coherence is heard more finely
    when the channels are alike than when they are not, and the threshold follows that.
  * The **loudness**.
  * **Clicks** one file has and the other has not.
  * **Dropouts** one file has and the other has not: a stretch of 0.5 to 10 ms where one file falls 20 dB or more under the
    other while the two agree on both sides of it.
* **A click detector**: a click is a burst of high-frequency energy that stands out from the time around it. It is read at 1 ms,
  and for bursts of 5 and 20 ms against what is before and after them.
* **A description** of how two files differ: levels in third-octave bands, the spectral centroid (where the "brightness" sits),
  pitch over time, and the aliasing figure of `quality.ts`.
* **File health** for every file, whatever its row asks: samples that are not numbers, peaks between samples above full scale,
  a lasting DC offset, clicks anywhere, silence, and for stereo how far apart the two channels are.

**The assumed playback level.** The model needs to know how loud the files play, because the quietest sound an ear hears is a fixed
loudness in the room. It assumes a full-scale sine plays at **100 dB SPL**, about as loud as a film mixing room at reference level
for a −20 dBFS noise. **Every "inaudible" on this page means: by these readings, at 100 dB SPL for a full-scale sine.** A quieter
playback is not a safe side: it hides differences near the threshold of hearing, but where the music itself sets the mask it raises
the NMR a little. Worst NMR at 100, 90 and 85 dB SPL: row 3 3.8, 4.4 and 4.3 dB; row 8 7.5, 8.1 and 8.4; row 50 16.2, 17.1 and 17.4.

**What the review found, and what changed.** The first version of this page decided "the same" from the NMR and the loudness alone.
The review showed that this says "the same" for real changes:

* hats 3 dB quieter in a pad mix read NMR −6.8 dB, with the loudness within 0.02 LU;
* a third-octave band of noise 6 dB down read −0.2 dB;
* broadband noise 3 dB down read −0.6 dB, and only the loudness caught it;
* a sine at 110 Hz 30 cents sharp read −5.9 dB;
* a stereo pair swapped and 0.6 ms apart read −13.0 dB, and one channel inverted read −∞.

The model's offsets for a noise-like masker put the mask within about 2 dB of the signal, and it does not read the two channels'
relation at all. The readings added above catch each of these cases (they are the tests in `hearing.test.ts`).

A second review found the other direction. The band level counted any band over the threshold in quiet, and so it called
inaudible scraps "different". These are the first milliseconds of an onset caught at a window's edge, 56 to 82 dB under the
frame's main partial (rows 3, 5, 6 and 16). It now holds a band to within 40 dB of the loudest moment around it. The same review
found that a dropout of 1 or 3 ms in a pad was only "open", and the dropout reading was added.

**What these measures can say.** Whether two files differ by more than an ear is likely to notice, where and for how long; whether a
click, a level, a pitch or a timing is what the row says; whether a file is broken.

**What they cannot say.** Several things, and some of them err towards "the same", the dangerous direction:

* Whether something sounds good, heavy enough, harsh or tiring: the rows marked taste.
* A swell riding on a sound that already beats on its own (row 43).
* Whether a file is the same each time it is made, from one render of it (row 31).
* **Towards "the same":**
  * A pitch change of a partial that is not steady (vibrato, a glide, a beating pair) is not read. A vibrato's depth changing on
    a pure sine reads "open", not "different" (the review's figures: 220 Hz, 20 → 40 cents, NMR −2.5 dB, band level +0.57 dB).
    On a saw it reads "different".
  * A change in a band more than 40 dB under the loudest moment around it is left to the NMR. The NMR does find a steady part
    there (a 3.4 kHz part 80 dB under a 258 Hz tone, 4 dB louder, reads +17.7 dB), but not one in a single frame.
  * A dip shallower than 20 dB is not a dropout, and neither is a gap longer than 10 ms; such a gap is left to the NMR and the
    band level.
  * A 10 ms pre-echo 30 dB under each snare reads "the same" (the review's figure: NMR −5.1 dB). It is plausibly hidden by
    backward masking, which no reading models.
  * A detune of more than two bins (about 0.2 semitone at 110 Hz, more higher up) is left to the other readings.
  * Bands of the stereo reading more than 40 dB under the frame's loudest are not read.
  * Timbre changes that keep each band's level, the pitch and the channels' relation (a change of phase within one channel, of
    the fine time structure) are seen only by the NMR, which is the reading that errs towards "the same".
* **Towards "different":**
  * No reading models temporal masking: a quiet sound just after a loud one is hidden for 50 to 200 ms (forward masking), and
    one just before it for about 20 ms (backward masking). The only allowance is the band level's: each moment is read against
    the loudest within a frame (21 ms) on either side.
  * Masking by louder bands: the band level reads it through the spreading of each band's power to its neighbours (a band under
    its masked threshold changes the excitation there by little), and through the 40 dB range. Within the range it has no
    masking offsets, so a part 20 to 40 dB under a louder neighbour can still read a change of about 1 dB that is hidden.
  * The level threshold of 1 dB is that of a moderate level. Near the threshold of hearing the smallest change heard is larger,
    about 1.5 dB at 10 dB over it (Jesteadt, Wier and Green 1977).
  * The coherence of a band is read over 107 ms. Two independent noises read about 0.3 in their worst band and frame rather
    than 0, so the threshold is taken from too high a start and is a little strict.
* Two takes of random material read as different, because their bands differ moment by moment.

The full list is at the top of `tests/harness/hearing.ts`.

## Thresholds

Each is written beside its constant with its reason. They were set before the files were read, apart from the two the list marks.

| Threshold | Value | Margin (left open within it) | Why |
|---|---|---|---|
| Audible difference (NMR) | 0 dB | 3 dB | The model's own; Johnston's masking offsets are good to a few dB |
| NMR over 0 in single frames only | open, not different | | Frames overlap by half, so anything longer than a hop (21 ms) shows in two; one frame alone is shorter, or one window's placement, and the click detector judges short events |
| Level in a band (excitation, 85 ms) | 1 dB | 0.5 | The excitation-pattern account of level discrimination (Zwicker 1956; Florentine and Buus 1981): a change is heard when some critical band's excitation moves about 1 dB. Broadband noise 0.5 to 1 dB (Miller 1947), a tone about 1 dB (Jesteadt et al. 1977) |
| The band level's range | 40 dB under the louder file's loudest frame, the 85 ms read and one frame (21 ms) either side | | Added in the second review round. Both excitations get that floor, as they get the threshold in quiet, so it dilutes a change and never makes one. 40 dB is the dynamic range of the ear's filters, the floor r of the roex(p, r) fits (Patterson, Nimmo-Smith, Weber and Milroy 1982), and the stereo reading's range. A frame either side is the ear's temporal window, over which backward masking reaches about 20 ms (Moore, Glasberg, Plack and Biswas 1988), so a frame that catches only an onset's first milliseconds is judged against the frame that holds the onset |
| Pitch of steady partials, held 0.2 s | 5 cents | 2 | Frequency difference limens, about 0.2 to 0.3% above 500 Hz (Zwicker and Fastl) |
| Level between the channels | 1 dB | 0.5 | Interaural level difference limens of 0.5 to 1 dB (Mills 1960; Yost and Dye 1988) |
| Coherence of the channels (complex under 1.5 kHz) | 0.04 + 0.31 · (1 − \|γ\|), from the higher of the two files' coherences \|γ\| | half the threshold | Was a fixed 0.1. A drop from 1 of 0.04 is heard, a change near 0 of about 0.35 (Pollack and Trittipoe 1959; Gabriel and Colburn 1981): the straight line between them. From 1, 0.04 radian is 13 µs at 500 Hz, about the smallest interaural time change heard (10 to 20 µs) |
| Lining up by a lag | used only if it halves the difference, and not at the search's end (128 frames) | | A steady tone correlates with itself at any period: a lag that does not explain the difference is reported and not used |
| Loudness alike | 1 LU | 0.5 | About the smallest broadband level change heard |
| A level the page states | 0.5 dB | 0.25 | The page rounds to 0.1 dB and reads by its own method |
| Not louder in a band | 0 dB | 0.5 | "No louder" taken literally; **both levels under the threshold of hearing at the playback level count as not heard** (added after the review) |
| Two notes heard equal (also row 49's tone level) | 1 dB | 0.5 | About the smallest level difference between two notes in a row |
| In tune | 5 cents | 2 | As above |
| Click | 10 dB prominence, at 1, 5 and 20 ms | 3 | The detector's own |
| Dropout | one file 20 dB or more under the other for 0.5 to 10 ms, the two agreeing (difference 10 dB under the signal) over 10 ms on both sides | | Added in the second review round. Within the ear's temporal window of about 8 ms (Moore et al. 1988) a dip of 20 dB is all but a gap; gaps of 2 to 3 ms are heard in broadband sounds (Plomp 1964), and a hard cut in a tone also splatters into a click. Read against the other file: a low tone's own waveform dips 20 dB in a millisecond at every zero crossing. Agreeing on both sides keeps a lasting change, a lag not lined up and two takes of random material out |
| Silence | −80 dBFS | | The detector's own |
| On time | 10 ms | 5 ms | Under the 20 ms at which two onsets are heard apart |
| Glide against step | 5 cents a ms | | A smooth random LFO of ±3 semitones at 4 Hz moves 3.8 at most |
| Two pitch tracks differ | 50 cents RMS | | A quarter of the ±300 they move by |
| Move together / apart | r ≥ 0.9 / r ≤ 0.5 | 0.05 / 0.1 | Independent random steps (15 of them) read \|r\| over 0.5 about one time in twenty |
| Modulation depth alike | 0.1 | | About the smallest change of depth heard at a few Hz |
| A partial gone | −20 dB against its neighbours | 5 | Where the neighbours mask it |
| Steady pulse | no interval over 2.5% from the mean | 1% | **Set after the first run** (it held row 24 to a spacing the row does not state), tightened after the review from a spread of 5%: one displaced beat of about 2.5% is heard at intervals over 250 ms (Friberg and Sundberg 1995) |
| File health | true peak 0 dBTP; a lasting DC offset −60 dBFS (the mean nine windows of 100 ms in ten reach); channels 6 dB apart | | A clip, an offset worth a high-pass, a balance a listener hears |

## Summary

51 rows, 97 checks: 67 as expected, 3 not as expected, 15 open: taste, 10 open: near the threshold, 2 not measured.

By row:

* 24 came out as expected in every check.
* 9 more as expected, with a part left to taste: 2, 9, 11, 12, 17, 20, 37, 41, 51.
* 5 are taste only: 15, 18, 19, 38, 40.
* 8 are open near a threshold: 1, 3, 4, 16, 28, 32, 34, 49.
* 2 the folder cannot answer: 31 (it needs a second render) and 43.
* 3 did not come out as expected by measurement. **The owner has called one of them, 50(b), as expected (2026-12-18), which
  leaves 2:**
  * **8, the storm** ("the same storm").
    * NMR +7.5 dB at 3.0 kHz, over 0 for 3.78 s.
    * The level moves +3.92 dB at 4.6 kHz, 24 dB under the frame's whole power, and over 1 dB for 11.2 s.
    * The level between the channels moves 3.2 dB at 4.8 kHz. The coherence moves 0.19 at 1.3 kHz from 0.90, where its threshold
      is 0.07.
    * Loudness −0.05 LU.

    The grains did not move. The residual is −16.2 dB under the signal overall, and −6 and −1 dB in 1.28 to 2.56 and 2.56 to
    5.12 kHz. The long-term bands agree within 0.16 dB and the loudness within 0.06 LU. Overlapping pitched grains interfere
    differently from take to take: real, moment by moment.

    The review's own reading over 2.7 to 4.8 kHz in 100 ms windows says the stereo image did not change. The level between the
    channels is 0.15 ± 0.80 dB against 0.13 ± 0.80 dB, r 0.94 between the takes, largest change 0.8 dB. The coherence is
    0.24 ± 0.20 in both, and the band level r 1.00: the same interference, not a different image. This page's readings are
    moment by moment and take the worst band and frame, so another take of the interference reads as a change. The review
    would call the row open; whether another take is "the same storm" is the owner's call, as it was for row 50.
  * **42(b), High against Normal on half-wet noise** (the tripwire, "audibly duller at High"). The 8 kHz third-octave is 18.6 dB
    down, the 6.3 and 10 kHz ones 8.5 and 7.2. The level reading gives −23.1 dB at 8.1 kHz for the whole 4 s, NMR +4.6 dB, loudness
    −2.69 LU. The notch is real and deep enough on noise to be heard: **the row's tripwire (BACKLOG X35) has fired by measurement**.
    By the planner's call, which the owner left to the planner (2026-12-18), it is fixed before the release, in
    [I6's step 11](../../active/PLAN-engine-pi-i6-release.md#steps) ("The engine's leftovers before the tag"), whose check is this
    row's pair within 1 dB in every third-octave band up to 16 kHz.
  * **50(b), the organ stab** ("the rest the same"). Measured: away from the clicks, NMR +16.2 dB at 572 Hz, over 0 for 3.80 s
    from 8.13 s, and the level +9.9 dB at 194 Hz at 12.05 s. Loudness over 8.13 to 12.0 s −11.27 against −11.43 LUFS, the 50 ms RMS within
    1.58 dB. At 8.96 s the partial near 586 Hz is −4 against −16 dB under the frame's peak: coincident partials of free-running
    voices add in one take and cancel in the other. A different take of the same beating, by design. **The owner's call
    (2026-12-18): that counts as the same sound; the row is as expected.**

Open near the threshold:

* 1(b): the top −0.3 dB (limit 0, margin 0.5).
* 3, the FM bell: two readings, neither over its threshold plus margin.
  * The NMR is over 0 only in single frames (+3.8 dB at 2.2 kHz at 9.75 s, 0.19 s in all).
  * The level moves −0.78 dB at 668 Hz around 4.46 s, more than 0.5 dB for about 0.15 s, 23.5 dB under the frame's whole power.
* 4(a): below 140 Hz +0.0 dB.
* 16, the knocks: two readings, neither over its threshold plus margin.
  * The NMR −1.7 dB at 2.5 kHz at 3.99 s, within 3 dB of 0.
  * The level +0.67 dB at 668 Hz at 11.48 s, in the frames just before a knock's onset, 33.6 dB under the frame's whole power.
* 28(b): the pitch's step at a restart, 15.0 cents against 15.6 elsewhere.
* 32: the after's correlation 0.41 (limit 0.5).
* 34(b): −40.4 dBFS against the page's −40.0.
* 49(a): the after's band above 4 kHz, +2.9 dB in one frame at 0.51 s.
* 49(c): the tone 0.7 dB louder over the holds.
* 50(a): the before's click at 8.0 s stands 9.4 dB out, under the detector's 10.

File health, about what no row asks:

* In all 97 files: no sample that is not a number, no true peak over 0 dBTP, no silent file, no channel far from the other.
* **A lasting DC offset** over −60 dBFS in 6 files:
  * row 40's sync saws, −28.3 dBFS on both sides. A property of hard sync: the ideal 2.7-ratio synced saw has a mean of −0.0389,
    −28.2 dBFS. Not a fault.
  * row 12's *heart*, −48.4 before and −46.0 after.
  * row 17's kick, before only, −55.9.
  * row 35's before, −56.2.

  For the drums the reading cannot tell a lasting offset from the shape of dense hits.
* **Clicks where a demo starts or stops on a cut**, in both files of rows 28, 29, 31, 32, 33, 39, 46, 47, 48 and 49.
* **Clicks in one file of a pair only:**
  * 30-before at 9.000 s, 35-before at 2.000 s and 43-after at 8.000 s (21.7 dB): each is that file's last sample, where the file
    stops on a cut.
  * 34-before at 1, 2 and 3 s (45.0, 32.1, 24.2 dB): the demo's reference sines restarting at phase 0.
  * 34-after: the plucks' noise bursts, now read at 5 and 20 ms.
* Rows 38 (both files, the comb's excitation bursts, which the row expects as "a click") and the drum and scene renders (rows 8, 9,
  12, 15, 16, 18 to 20) hold bursts. In the drums and scenes there are 38 to 418 a file, all but a few in both files of their
  pair: most likely the hits themselves.

## Row by row

The verdict is per check, (a), (b), (c) in the row's order.

* **"The same"** (rows of kind same, and "nothing else changed") is every reading of `alike`. The figures name the readings that
  were not "same"; the JSON has them all.
* **"The model"** is the NMR at 100 dB SPL for a full-scale sine.
* **Lining up.** Renders of rows 1 to 16 are lined up by the lag found when it explains the difference: 2 frames for most, since
  I5's oscillator is two frames later.
* **Rows 49 and 51** are read from after files rendered with the reverb's fix. To update them after another render, run the
  script, replace these two lines and the summary's counts.

| # | Row | Asks | Measured: the figures | Verdict |
|---|---|---|---|---|
| 1 | `starter-basic-synth` | (a) the same patch; (b) smoother top, no louder above 8 kHz | (a) loudness −9.5 → −9.5 LUFS; (b) above 8 kHz −58.4 → −58.7 dB (−0.3); the model hears a change, worst +8.0 dB at 7.3 kHz, 1.54 s over 0 | (a) as expected; (b) open: near the threshold |
| 2 | `starter-expressive-lead` | (a) a clean sweep, no louder above 8 kHz; (b) thin or hollow? | (a) −40.3 → −40.8 dB (−0.5); (b) centroid 740 → 736 Hz, no third-octave band 100 Hz–4 kHz lower by more than 0.0 dB | (a) as expected; (b) open: taste |
| 3 | `starter-fm-bell` | the bell rings as before | NMR +3.8 dB at 2.2 kHz in single frames (open); the level −0.78 dB at 668 Hz at 4.46 s, 23.5 dB under the frame's whole power (open); pitch −0.4 cents; loudness −0.00 LU; the rest the same | open: near the threshold |
| 4 | `starter-noise-sweep` | (a) no thump: no louder below 140 Hz at its loudest 85 ms; (b) no click (the first and last 20 ms aside) | (a) −55.1 → −55.1 dB (+0.0); (b) 0 clicks | (a) open: near the threshold; (b) as expected |
| 5 | `starter-sine-sub` | the same sound, two frames late | every reading the same: NMR −7.0 dB; the level +0.07 dB at most; pitch −0.0 cents; loudness +0.00 LU | as expected |
| 6 | `starter-synced-delay` | the same echoes | every reading the same: NMR −7.5 dB; the level +0.08 dB at most; loudness +0.00 LU | as expected |
| 7 | `demo-scene-1` | fewer false high notes, no louder above 8 kHz | −67.6 → −68.2 dB (−0.6); the model: worst +12.9 dB at 8.4 kHz | as expected |
| 8 | `glass-rain-storm` | the same storm | NMR +7.5 dB at 3.0 kHz, 3.78 s over 0 (longest 0.17 s); the level +3.92 dB at 4.6 kHz, over 1 dB for 11.2 s; between the channels 3.2 dB at 4.8 kHz, and the coherence 0.19 at 1.3 kHz from 0.90 (2.7 times its threshold); loudness −0.05 LU. The review's reading over 2.7 to 4.8 kHz in 100 ms: the same image (above) | not as expected |
| 9 | `low-light-drop` | (a) 0.7 dB quieter; (b) still heavy enough? | (a) RMS −17.17 → −17.87 (−0.70); (b) loudness −0.53 LU, 40–100 Hz −1.0 dB, 125–315 Hz +0.0 | (a) as expected; (b) open: taste |
| 10 | `factory-bass` | (a) a bass as before; (b) smoother on top | (a) loudness +0.00 LU; (b) −91.8 → −92.3 dB above 8 kHz | (a) as expected; (b) as expected |
| 11 | `moved-demo-scene-3` | (a) the lead's square no longer folds; (b) clean, not dull? | (a) −68.2 → −68.8 dB above 8 kHz; a lag of −122 frames found and not trusted, so the model's +23.8 dB is of the pair unaligned; (b) centroid 531 → 533 Hz, loudness +0.01 LU | (a) as expected; (b) open: taste |
| 12 | `moved-factory-drums-heart` | (a) the old filter's thump gone (−2.9 dB in the low band); (b) still a heartbeat? | (a) golden's settled comparison: 40–100 Hz at 4.096 s −34.5 → −37.5 dBFS (−2.9); (b) loudness −0.37 LU, 40–100 Hz −0.5 dB | (a) as expected; (b) open: taste |
| 13 | `moved-factory-keys-and-synths-pad` | (a) a pad as before; (b) smoother sweeps | (a) loudness −0.00 LU; (b) −65.1 → −65.7 dB above 8 kHz | (a) as expected; (b) as expected |
| 14 | `moved-factory-keys-and-synths-pluck` | the attack as strong (within 1 dB) | loudest 400 ms −14.7 → −14.7 LUFS (−0.03); true peak −0.9 → −1.1 dBTP | as expected |
| 15 | `moved-low-light-scene-1-intro` | the kick's body acceptable? | loudness −0.94 LU, 40–100 Hz −1.6 dB | open: taste |
| 16 | `moved-factory-drums-knocks` | nothing (two frames late) | NMR −1.7 dB at 2.5 kHz at 3.99 s (open); the level +0.67 dB at 668 Hz at 11.48 s, just before a knock's onset, 33.6 dB under the frame's whole power (open); loudness +0.00 LU; the rest the same | open: near the threshold |
| 17 | `moved-factory-drums-kick` | (a) 1.3 dB quieter; (b) still a kick? | (a) RMS −12.99 → −14.25 (−1.26); (b) loudness −1.01 LU, 40–100 Hz −1.7 dB | (a) as expected; (b) open: taste |
| 18 | `moved-low-light-scene-2-groove` | the low end enough? | loudness −0.65 LU, 40–100 Hz −1.2 dB | open: taste |
| 19 | `moved-low-light-scene-8-outro` | the low end enough? | loudness −0.70 LU, 40–100 Hz −1.1 dB | open: taste |
| 20 | `moved-low-light-scene-6-build` | (a) 0.7 dB quieter; (b) the build as before? | (a) RMS −18.61 → −19.34 (−0.74); (b) loudness −0.52 LU, 40–100 Hz −1.3 dB | (a) as expected; (b) open: taste |
| 21 | `env-curves` | (a) RMS −24.6 → −29.4; (b) no click where a segment ends | (a) −24.6, −29.4; (b) 0 of 12 | (a) as expected; (b) as expected |
| 22 | `env-swell` | (a) half level later than the line's; (b) stops rising when the line does (within 25 ms); (c) no jump at the top | (a) 0.851 → 1.553 s; (b) 1.595 → 1.595 s; (c) 0 clicks | as expected (all three) |
| 23 | `env-delay-hold` | (a) each note 0.25 s after its key; (b) full level over the hold; (c) no click at either edge | (a) first sound 250.0 ms after each key; (b) within 0.00 dB; (c) 0 of 12 | as expected (all three) |
| 24 | `env-loop` | (a) a steady pulse; (b) no click at a cycle | (a) 18 peaks 190 to 191 ms apart, at most 0.50% from their mean, levels within 0.00 dB; (b) 0 of 18 | (a) as expected; (b) as expected |
| 25 | `env-retrigger` | (a) no click on a retrigger; (b) no tick only the after has | (a) 0 of 52 in each; (b) 0 clicks in either (edges aside) | (a) as expected; (b) as expected |
| 26 | `env-velocity` | (a) before four equal notes; (b) after each quieter, the last very soft | (a) all −17.0 dBFS; (b) −17.0, −20.1, −24.9, −33.5 | (a) as expected; (b) as expected |
| 27 | `lfo-phase` | (a) each restart half a cycle on; (b) the same depth; (c) no jump | (a) 0.49, 0.50, 0.50, 0.50 of a cycle; (b) 1.00 → 1.00; (c) 0 of 3 in each | as expected (all three) |
| 28 | `lfo-fade` | (a) the vibrato grows in; (b) no pitch jump at the restart | (a) first cycle's depth 0.11 of full (before 1.00); (b) step at the restarts 15.0 cents, elsewhere up to 15.6 | (a) as expected; (b) open: near the threshold |
| 29 | `lfo-smooth` | (a) before steps, after glides, the same range; (b) no click | (a) fastest 57.2 → 2.9 cents a ms, range −282 to +267 in both; (b) 0 clicks (edges aside); a kink in the pitch is not measured | (a) as expected; (b) as expected |
| 30 | `lfo-one-shot` | (a) one sweep, then it stays bright; (b) no jump when it holds | (a) above 2 kHz −28.3 dB after each key against −59.1 before; (b) 0 of 3 | (a) as expected; (b) as expected |
| 31 | `lfo-seed` | (a) two different tunes; (b) each the same every time | (a) 304 cents RMS apart (r −0.17); (b) one render of each: needs a second | (a) as expected; (b) not measured |
| 32 | `lfo-voices` | before together, after apart | pitch correlation 1.00 → 0.41 (limit 0.5, margin 0.1) | open: near the threshold |
| 33 | `lfo-fade-retrigger` | (a) a click at each restart before, none after; (b) nothing else | (a) 7 of 7 (up to 48.0 dB) → 0 of 7; (b) away from the restarts every reading the same (NMR −∞, level 0.00 dB) | (a) as expected; (b) as expected |
| 34 | `comb-in-tune` | (a) the plucks in tune; (b) RMS −40 dBFS | (a) −0.00 to −0.02 cents, C3 to 4 kHz; (b) −40.4 | (a) as expected; (b) open: near the threshold |
| 35 | `comb-position` | (a) every second partial gone; (b) the same pitch; (c) 3 dB quieter | (a) even against odd +1.4 → −54.4 dB; (b) +0.00 cents; (c) −3.07 dB | as expected (all three) |
| 36 | `comb-jump-down` | (a) a quick bend, no click; (b) the highs stay clean; (c) an octave down | (a) 0 of 1 (5.9 dB); (b) above 8 kHz −125.4 → −120.8 dBFS (+4.7), at the playback level −20.8 dB SPL, under the threshold of hearing there (2.5 dB SPL at its lowest), 50.9 dB under the page's −69.9; (c) 110 → 55 Hz to 0.00 cents | as expected (all three) |
| 37 | `comb-jump-up` | (a) no click; (b) a brief brightening: harsh? | (a) 0 of 1; (b) above 8 kHz up to −64.3 dBFS, 10 dB over the before for 150 ms | (a) as expected; (b) open: taste |
| 38 | `comb-4k-damped` | a click with no pitch; a pitch heard and wrong would be a problem | the ring 40 dB down in 255 → 382 ms; its pitch −5.8 → −60.9 cents from 4 kHz | open: taste |
| 39 | `drive-full-scale` | (a) RMS −3.1 → −36.1; (b) more than a volume knob? | (a) −3.1, −36.1; (b) level-matched, different by every reading: NMR +78.5 dB, the whole 3 s; harmonics 2 to 10 −177.3 → −7.4 dB | (a) as expected; (b) as expected |
| 40 | `sync-2.7` | harsh at Normal? | aliasing in band Normal −43.2, High −79.5 dB; the model, High as reference: worst +25.8 dB at 16.6 kHz, 2.94 s over 0 | open: taste |
| 41 | `high-chord` | (a) +0.3 dB peak at High; (b) a problem: clipping; (c) a problem: harder | (a) +0.29 dB; (b) true peak −4.34 dBTP; (c) the level +2.79 dB at 17.9 kHz for 3.01 s; NMR +1.8 dB in single frames | (a) as expected; (b) as expected; (c) open: taste |
| 42 | `high-dry-wet` | (a) RMS −19.7 → −22.2; (b) a problem: audibly duller at High | (a) −19.7, −22.2; (b) third-octaves 6.3k −8.5, 8k −18.6, 10k −7.2 dB; the level −23.1 dB at 8.1 kHz for 4 s; NMR +4.6 dB; loudness −2.69 LU. The tripwire (X35) has fired; fixed in I6's step 11 | (a) as expected; (b) not as expected |
| 43 | `pad-kick` | a swell of 2 to 4 dB for 0.6 s; longer or bigger a problem | 300 Hz–2 kHz: the pad alone beats by 7.2 dB (−24.5 to −17.3) every 1.5 s or so; after the kick at most −17.3, at its own peaks; no pad-alone file | not measured |
| 44 | `start-from-rest` | (a) a problem: a click at a start only the after has; (b) a first peak of 1.22 | (a) no start a click in either; (b) 1.23 | (a) as expected; (b) as expected |
| 45 | `osc-retrigger` | after every attack alike | the first 5 ms against the first note's: before −18.3 to +9.2 dB, after −42.3 | as expected |
| 46 | `steal-chord` | (a) clicks at the chord changes gone; (b) corner −20.9 → −55.0; (c) nothing else | (a) 10 of 10 (up to 36.3 dB) → 0 of 10; (b) −20.9 → −55.0 dBFS; (c) away from the changes every reading the same | as expected (all three) |
| 47 | `mute` | (a) clicks at mute and unmute gone; (b) step −3.6 → −32.8; (c) nothing else | (a) 6 of 12 (up to 49.2 dB) → 0; (b) −3.6 → −32.8 dBFS; (c) away from the switches every reading the same | as expected (all three) |
| 48 | `solo` | (a) clicks gone; (b) step −7.7 → −31.4; (c) nothing else | (a) 6 of 6 (up to 42.0 dB) → 0; (b) −7.7 → −31.3 dBFS; (c) away from the switches every reading the same | as expected (all three) |
| 49 | `predelay-sweep` | (a) crackle while moving gone; (b) a slight bend (taste); (c) nothing else | (a) above 4 kHz while moving, the model: before +42.4 dB for 2.99 s; after +2.9 dB in one frame at 0.51 s; level −57.8 → −122.3 dBFS; (b) off 220 Hz while moving +12.8 dB at 1.2 kHz for 0.34 s; (c) before any sweep every reading the same; in the later holds nothing off the tone in the after (−10.8 dB), the tone +0.7 dB. The first run found a reverb fault here (NMR +9.3 dB at 218 Hz before any sweep); the fix is in the same commit | (a) open: near the threshold; (b) open: taste; (c) open: near the threshold |
| 50 | `organ-stab` | (a) the clicks at 4.0 and 8.0 s gone; (b) the rest the same | (a) before 9.4 dB at 8.0 s, under 10, 4.0 s less; after 2.0 dB; (b) away from them NMR +16.2 dB at 572 Hz, over 0 for 3.80 s from 8.13 s; the level +9.9 dB at 194 Hz at 12.05 s, over 1 dB for 3.7 s; pitch −5.2 cents (open); loudness +0.07 LU: a different take of the beating | (a) open: near the threshold; (b) as expected by the owner's call (measured: not as expected) |
| 51 | `predelay-jump` | (a) which is worse, the tick (before) or the swoop (after)? (b) neither a step in the wave | (a) off the harmonics in the 0.6 s after each jump: saw +18.0 → +21.9 dB, sine +44.8 → +77.6 dB; that part's loudest 400 ms −41.3 → −26.8 LUFS (saw), −40.7 → −20.5 (sine): the swoop the louder by 14 to 20 LU; (b) 0 of 12 in each | (a) open: taste; (b) as expected |

## Changes made while measuring

**First pass.** Faults of the measures found on the first run and fixed before the first version of this page. No threshold was
moved to make a row pass.

* `averageSpectrum` read a span cut from a running sound as if it were cut at its edges. It now reads the signal around the span
  at a quarter-frame hop, and a test pins this.
* The envelopes of rows 21 to 26 are now read over five periods of the carrier.
* Row 23's start is the first sound after the key, and row 22's arrival is where the rise's slope falls under a tenth of its
  steepest.
* Row 24 no longer assumes a spacing the row does not state.
* Rows 4, 25 and 29 leave out a file's own first and last 20 ms.
* Row 36(b) uses the level margin. Row 44(a) reads what the row says.
* Row 43 is not measured.
* Row 49(c) reads the first hold against the before and the later holds of the after alone, because the before's crackle rings on
  in the reverb.

**After the first review.** The model changed, and so did some verdicts.

* "The same" now rests on six readings (a seventh came in the second round). Before, it rested on the NMR and the loudness alone.
* A lag is used only when it explains the difference. Row 11's −122 frames is no longer used: its NMR is now of the pair
  unaligned, 23.8 dB as before.
* An NMR excess in single frames only is left open.
* A band level under the threshold of hearing is not heard.
* The click detector reads bursts of 5 and 20 ms. A 5 ms burst at −40 dBFS read 0 clicks into silence before, and 0.8 dB over a
  −50 dBFS pad.
* DC is the lasting offset, read over windows.
* `STEADY_SHARE` is 2.5% of any interval.
* Row 49's tone level is held to the 1 dB of two levels heard as equal, not to the loudness threshold.

Verdicts that moved because the model changed:

| Row | Before | After | Figures |
|---|---|---|---|
| 3 | not as expected (NMR +3.8 dB) | not as expected, by another reading | NMR now open (single frames only); the level +3.56 dB at 4.3 kHz for 1.15 s |
| 5 | as expected (NMR −7.0, loudness +0.00) | not as expected | the level +1.74 dB at 3.4 kHz for 0.17 s |
| 6 | as expected (NMR −7.5) | open: near the threshold | the level −1.23 dB at 3.4 kHz for 0.19 s |
| 16 | open: near the threshold (NMR −1.7) | not as expected | the level −3.80 dB at 2.5 kHz for 1.19 s |
| 36(b) | not as expected (+4.7 dB above 8 kHz) | as expected | both levels under the threshold of hearing (−20.8 against 2.5 dB SPL) |
| 49(c) | not as expected (first hold NMR +9.3 dB, a reverb fault) | open: near the threshold | the fix: the first hold now reads the same by every reading; the tone +0.7 dB over the holds, now held to the 1 dB of equal levels |

Rows 8, 42(b) and 50(b) stayed not as expected by measurement, with more readings behind them. Row 50(b) is as expected by the
owner's call. The file health's DC findings changed with the reading:

* Under the whole-file mean, rows 1, 10, 34, 36, 37 and 38 read −46 to −58 dBFS. Under the lasting reading they are under −60.
* Row 12's *heart* reads −48.4 and −46.0 against −46.5 before.

**After the second review.** The second review confirmed that the readings above catch every failing case of the first. It
found the band level too strict the other way, a coherence threshold that ignored where it starts, and a gap for dropouts.

* The band level holds a band to within 40 dB of the loudest moment around it: both files' excitations get a floor 40 dB under
  the louder file's whole power over the 85 ms read and a frame (21 ms) either side.
  * The first review's cases still read "different": hats −3 dB in a pad −3.02 dB (−2.2 in the tests' brighter pad), a 6 dB
    third-octave cut on noise −5.60, broadband noise −3 dB −3.24.
  * A 3.4 kHz part 80 dB under a −8 dBFS tone, 4 dB louder, reads +0.01 dB. The NMR still hears it, +17.7 dB, as a steady
    part there.
  * An onset from silence one sample later, the oscillator the same, reads "the same".
* The coherence threshold depends on where it starts: 0.04 from 1, 0.35 from 0, the straight line between.
* The dropout reading is new. A 1 ms and a 3 ms dropout in a pad read "different" (before, the 3 ms one was "open"). A note's
  decay, a tremolo at 8 Hz and a gap between two notes are not dropouts.

Verdicts that moved in the second round:

| Row | Before | After | Figures |
|---|---|---|---|
| 3 | not as expected (the level +3.56 dB at 4.3 kHz, 3.97 s, 14 dB over the threshold in quiet) | open: near the threshold | that band is now under the 40 dB range (the review: −81.6 → −78.6 dBFS at an onset, 66 dB under the 117 Hz partial); left: the level −0.78 dB at 668 Hz around 4.46 s, 23.5 dB under the frame, and the NMR's single frames |
| 5 | not as expected (the level +1.74 dB at 3.4 kHz, 9.02 s) | as expected | the band was about 82 dB under the 258 Hz tone at a note event; now +0.07 dB at most |
| 6 | open: near the threshold (the level −1.23 dB at 3.4 kHz, 9.00 s) | as expected | the same kind of band; now +0.08 dB at most |
| 16 | not as expected (the level −3.80 dB at 2.5 kHz, 3.97 s, 23 dB over the threshold in quiet) | open: near the threshold | a one-sample onset offset in a scrap 56 dB under the attack (the review: −70.6 → −73.5 dBFS); left: the NMR −1.7 dB, and the level +0.67 dB at 668 Hz before a knock's onset at 11.48 s |

No other check moved. Row 8 stays not as expected with a different worst band for the coherence (0.19 at 1.3 kHz from 0.90,
before 0.29 at 2.7 kHz). Row 50(b)'s worst band level is now +9.9 dB at 194 Hz at 12.05 s (before −10.5 dB at 4.3 kHz), with
the same verdict.

## Open questions

* **Rows 3 and 16** are left open by changes under 1 dB. Row 3's is −0.78 dB at 668 Hz for about 0.15 s in a bell whose octave
  bands agree within 0.11 dB (the review's figure). Row 16's is +0.67 dB in the frames before a knock's onset.
* **Row 8**: whether another take of the grains' interference is "the same storm", as the owner ruled for row 50.
* **The DC of rows 12 and 17**: a lasting offset or the shape of dense hits; the reading cannot say.
