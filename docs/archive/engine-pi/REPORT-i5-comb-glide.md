---
status: historical
date: 2026-12-17
note: "Analysis of I5 step 9's 5 ms glide (the comb's read and its pick position's tap) after three review rounds each found a new case in it (Fable 5.2, with measurements on a scratch copy). The owner chose the rebuild the same day: three one-pole smoothers in a row, after its review 99% of the way in 7.6 ms rather than 5; built in the I5 plan's step 9 and recorded in its ledger. Findings sorted when I5 landed on 2026-12-20."
---
# I5 step 9 (the comb): why the glide kept failing, and what replaces it

Fable 5.2 analysis, 2026-12-17, of the uncommitted step 9 tree on `feat/engine-pi` at `8650866`. The variants were scratch
copies of the node run through the comb's own measures (`tests/quality/figures.ts`); the scripts are not kept.

## What led here

The glide was a cubic over 240 frames (5 ms at 48 kHz) that leaves at the speed the read has and arrives at rest.

* **Round 2**: re-aimed while it moves (a vibrato after a jump), it passed its target. Fix: arrive sooner when the target is
  too near for the speed.
* **Round 3**: a target just ahead of the read then stopped it within 1 to 6 frames, a click of −58.5 dBFS. Fix: a shortest
  arrival that may pass the target, held to a bound.
* **This round**: a target just *behind* a moving read is in neither rule. The plain cubic carries on in the old direction:
  45 to 57, then 190 frames in a note 0.3 frames behind, reaches 210.7 under the octave's 218.2; from 45 to 135 the same
  reaches −8.8 and sits at the shortest read for 77 frames. Random re-aims left the targets' range by up to 54 frames. The
  read is clamped and the line masked, so nothing is read outside it and no ring grows; it is a possible click.
* A re-aim at the target it already has restarts the cubic, so a moving *Position* or *Feedback* stretched a pitch glide
  from 240 to about 506 frames, and what a buffer renders depended on the block size.

## The root cause

A cubic is a plan made once, from a speed, a distance and a time. Every re-aim makes a new plan from a moving start, and no
cubic keeps its speed, its length and its targets' range for every start. So each rule added for one kind of re-aim left
another, and the rules themselves carry state (a bound, an arrival length) that the next re-aim has to get right.

## The replacement

Three one-pole smoothers in a row, each frame: `s1 += α(target − s1)`, `s2 += α(s1 − s2)`, `value += α(s2 − value)`, with
α = 1 − e^(−1/τ). Each step is an average of two values already in the targets' range, so the value cannot leave it, for any
re-aims, by construction. A re-aim is only a new `target`: at the same target it does nothing, and the path does not depend
on where a block starts. Once all three are within a hair (1e-5) of the target they are set to it and the glide is over.

| | Cubic (as it was) | τ 28.6 frames | τ 38 | τ 48 |
|---|---|---|---|---|
| Furthest outside the targets' range, 400 random runs (frames) | 53.7 | 0 | 0 | 0 |
| Octave jump: first echo / from the jump on (dBFS; the check: −60) | −81.5 / −79.7 | −76.1 / −74.2 | −78.9 / −78.0 | −80.2 / −79.4 |
| 99% of the way (frames) | 226 | 240 | 319 | 403 |
| At rest (frames) | 240 | 575 to 710 | 764 to 944 | 965 to 1192 |
| Random signals that grow a ring | 0 of 300 | 0 of 300 | 0 of 300 | 0 of 300 |

*Position* and *Feedback* changes read the same within 0.1 dB but one (*Position* 0 to 0.2 at 30 Hz, −105.4 for −111.0).

τ = 28.6 frames at 48 kHz (0.596 ms) is taken: 99% of the way in 5 ms, the Design's time.

* **Cost**: "over 5 ms" means 99% of the way; the rest arrives by about 15 ms, and while it does the node runs its per-frame
  path. An octave's echo is about 5 dB louder than the cubic's, 16 dB under the check.
* **Tripwire**: if the rebuilt glide's review finds another blocker, the step stops and goes to the owner.

## After the review (2026-12-17)

The rebuilt glide at τ 28.6 frames moves the read 1.52 times faster at its peak than the cubic did (0.27 · distance / τ against
1.5 · distance / 240 frames). On a downward jump the read runs backwards through the line, the ring's harmonics shift up and
the top of its spectrum folds back: a burst of 1 to 2 ms in the high band that comes round each period. The click tests drive a
pure sine, which has no harmonics to shift, so they could not hear it. Largest energy above 8 kHz in 2 ms windows over the 25 ms
after the jump (a band-limited saw, feedback 0.99, Damp 0.2):

| Jump | Held note | Cubic | 99% in 5 ms | 99% in 6.6 ms | 99% in 7.6 ms |
|---|---|---|---|---|---|
| 45 → 33 | −78.1 | −63.9 | −37.9 | −42.8 | −74.2 |
| 69 → 45 | −69.5 | −60.0 | −34.8 | −70.0 | −70.4 |
| 81 → 45 | −68.9 | −58.0 | −19.3 | −66.1 | −66.9 |

At 7.6 ms the peak speed is the cubic's. The owner chose it: a pitch change is at rest by about 23 ms, 1 to 2 cents off at
10 ms. A test with a harmonic-rich drive on downward jumps now holds it. Adding stages does not help: the last one-pole's tail
sets the 99% time.
