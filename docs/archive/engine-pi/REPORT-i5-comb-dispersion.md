---
status: historical
date: 2026-12-09
note: "Analysis of I5 step 9's `dispersion` (the comb's allpass chain) after two review rounds each ended with a blocker in it (Fable 5.2). Analysis only. The owner chose option (d) on 2026-12-09: `dispersion` is cut from I5, `position` stays, a random-signal stability test is added; built in the I5 plan's step 9 and recorded in its ledger. Findings sorted when I5 landed on 2026-12-20."
---
# I5 step 9 (the comb): why `dispersion` makes the ring grow, and what to do

Fable 5.2 analysis, 2026-12-09, of the uncommitted step 9 tree on `feat/engine-pi` at `8650866` (after rework round 1).
Nothing in the repository was changed. The scratch scripts were in the session's scratchpad (`a1` to `a7`, `fuzz.ts`, a
copy of the node with switches for the variants; not kept in the repository; the line numbers below are those of the
uncommitted tree as it then was). The coordinator re-ran the random-signal counts (`a5`) and found them within a few
signals of the table (plain 0 of 150; `dispersion` held and pitch moved 15 of 150; the coefficient constant and pitch
moved 17 of 150; damping alone 2; `dispersion` alone 4; `dispersion` alone at the defaults 2), and checked the copy was the
working tree's node but for its imports. The test that the owner's choice adds keeps the method.

## What led here

* **The build**: two first-order allpasses in the comb's loop, corner 3·f0·u^−0.75 (u the setting), coefficient
  c = 1 − corner; the chain's extra delay taken off the read; switching on primed the chain as two plain frames.
* **Review 1, blocker**: `dispersion` to 0 on a ringing note clicked at about −20 dBFS (the chain dropped in one frame),
  and any change of c with the chain in stepped the loop's delay (−36 dBFS at 440 Hz for 1→0.2).
* **Rework 1**: the stiffness u = c/(1−c) glides on the read's 5 ms cubic; the chain leaves only once c is 0 and the read
  has held two frames. A normalized lattice was tried and grew faster (+72 dB in 6 s); the first build was found to grow
  too (+152 dB at 29 s, pitch and `dispersion` modulated at feedback −0.995).
* **Review 2, blocker**: `dispersion` stepped 0↔1 at 25 Hz on pitch 20, damping 0, after a noise burst: the ring's RMS at
  seconds 0, 1, 3 and 5 read +3.2, +30.6, +85.9 and +141.2 dBFS at feedback 0.995 (per block −4.3 to +123.3; at
  feedback 0.9 −8.0 to +17.0); 0.3↔1 decays. A sine 0.5 ± 0.5 at 60 to 80 Hz grew by up to 300 dB at feedback 0.9 and
  the default damping.

## 1. The root cause

Two properties meet in the loop. Each is harmless alone.

* **A. The moving read makes energy.** When the delay lengthens, the read goes back over frames it has already read. In
  the plain comb this cannot build up: the read, the lowpass and a feedback under 1 only average, so no frame can exceed
  the largest one the line already holds plus the input. (The cubic read's weights can sum to 1.25 in size, so this is an
  argument backed by the count below, not a proof.)
* **B. An allpass keeps energy but not peaks.** It can turn a long quiet stretch into a short loud one. With one in the
  loop the peak bound is gone and only an energy bound is left, which A breaks.

So no measure of the loop's contents shrinks at every part: the read duplicates, the allpass rearranges, and for some
rates one waveform is duplicated more than it is deleted each cycle and grows exponentially. It depends on the rate,
which is why 0.3↔1 decays and 0.1↔1 grows (+120 dBFS at 5 s).

* **C. The build adds a third.** A direct-form allpass holds the energy (x₋₁ + c·y₋₁)² / (1 − c²). The code kept x₋₁
  and y₋₁ while c changed every frame of a glide, so what the chain held was re-priced each frame. At the note this
  makes exactly what the read removes, which is why rework 1 did not click; above the chain's corner it does not balance.

Random signals (square, sine, saw, sample-and-hold) at feedback ±0.995 and damping 0 unless said; "grows" means a later
second 3 dB louder than second 1 after a 0.1 s noise burst, over 8 s:

| Comb | Moved | Grow |
|---|---|---|
| Plain (`dispersion` 0) | pitch, transpose, damping, feedback, position, 2 Hz to 4 kHz | 0 of 600 |
| Chain's coefficient held constant | pitch only, 2 to 400 Hz | 17 of 150 |
| As built, `dispersion` held | pitch only | 17 of 200 |
| As built, `dispersion` held, feedback 0.9, damping 0.2 (the defaults) | pitch only | 4 of 200 |
| As built, `dispersion` and pitch held | damping only | 7 of 200 |
| As built | `dispersion` only | 6 of 200 |
| As built, gentle use (vibrato of a semitone at 4 to 8 Hz, `dispersion` stepped 1 to 3 times a second) | pitch and `dispersion` | 0 of 150 |

The second row settles it: a chain that never changes still grows when the pitch moves.

### The 0↔1 case

Pitch 20, a 25 Hz square on `dispersion`, feedback 0.995; RMS in dBFS at seconds 0, 1, 3 and 5:

| Variant | RMS | Reading |
|---|---|---|
| As built | 3.2 / 30.6 / 85.9 / 141.2 | the reviewer's figures |
| Chain never leaves | 3.2 / 30.6 / 85.9 / 141.2 | entry and exit are not a cause |
| Read moves, coefficient held at 0 | −5.0 / −15.7 / −34.4 / −45.9 | the compensation alone decays |
| Direct form moves, read still | −4.5 / −2.3 / 8.2 / 22.4 | C alone is enough |
| Normalized (lossless) allpass moves, read still | −4.7 / −7.6 / −10.8 / −13.6 | the plain comb's own decay |
| Normalized allpass, read moves | −5.1 / −17.0 / −41.1 / −63.5 | decays here, grows elsewhere |

An approximate energy ledger over the as-built run: on each glide in, the allpasses add 75% of the loop's energy and the
read removes 44%; on each glide out the two cancel (−3.4% and +3.5%). The net is +29% per 40 ms, about +28 dB/s against
+27 measured. So this case has one cause, C, on the glide of u up from 0. The normalized form removes C and uncovers A
with B (29 of 200 pitch-only signals grow against 17), which is why rework 1's lattice was worse.

## 2. Is there a design that is stable for any signal?

A guarantee needs every part of the loop to shrink the same measure; with an allpass that measure must be energy, which
means three changes: the allpasses in normalized (rotation) form; a read that pays for lengthening (a gain of
√(1 − growth per frame), never more than one frame per frame); and a lowpass that stays lossless when damping moves.

A prototype of the first two took pitch-only growth from 17 of 200 to 0 of 200, but `dispersion` moved still grew in 4
of 200 and damping in 7. Its cost per frame (about ten multiply-adds, a square root while something moves) is not the
obstacle, and the tuning and the tenth partial are kept. The click check is not: −22.7 dBFS for `dispersion` 1→0 at
30 Hz and −50.7 for an octave down with `dispersion` on, against the step's −60. Smoothing could lower the clicks but not
the level cost, which is the guarantee itself: every downward pitch move with `dispersion` on costs level (an octave down
at 26 Hz would leave the loop silent for 38 ms), and a vibrato makes the note die sooner. A rate limit on c does not help
(the constant-coefficient row grows).

How sure: the root cause, very (the variants, the ledger and the counts agree). That no cheap robust form exists in this
loop, about 85%: an argument and one prototype, not an impossibility proof. A candidate is proved by the random-signal
test: 0 of at least 1000 with pitch, damping and `dispersion` moved at feedback ±0.995 and damping 0, plus the click test.

## 3. The alternatives

| | What you get | Cost | `position` with stretched partials |
|---|---|---|---|
| **(a) Robust design** | A modulatable `dispersion`, bounded if all three changes hold | A third design round with three new parts, none proven; fails the click check as prototyped; downward pitch moves dip whenever `dispersion` is on | Exact only at 0.5; elsewhere approximate, with its own delay to compensate |
| **(b) `dispersion` structural** (a change rebuilds the node) | No growth from its own moves | **Does not fix the blocker**: pitch alone grows in 17 of 200 with `dispersion` held, damping alone in 7; a 10 ms restart on every knob move; ADR-0005's meaning of `structural` stretched | As (a) |
| **(c) Cut from I5** | A comb that is in tune, glides and passed 600 hostile signals | No stiff-string sound until the string or modal work; the chain, its glide, its tests, figures, docs and cost rows taken out; review 2's entry click (−54 dBFS) goes with it | No stretch, so no miss |
| **(d) (c), plus two things** | As (c), with the lesson kept | A random-signal test and a backlog entry | Exact in a modal node: each mode's gain is sin(π·k·position) |

For (d): the random-signal test becomes a permanent quality test of the comb (about 5 s for 150 signals); the backlog
entry puts stiffness in the modal or string node (the flagship report's N10 and N11), where a mode is a small rotation
scaled by a decay under 1, which shrinks whatever its frequency does, so it is stable for any signal; its stretch follows
a real string's B·k² and position is exact there. Both of the reviews' other findings on `dispersion` (the stretch
flattening with the partial number, `position`'s notches missing the stretched partials) go away by construction.

## 4. Recommendation

Choose **(d)**: cut `dispersion` now, keep `position`, add the test.

* **Why.** The comb's loop is safe because every part only averages. An allpass is the one part that does not, and one is
  enough to void the guarantee for pitch and damping too. Two rounds fixed symptoms of that; a third would trade it for
  dips in level.
* **Cost.** I5 ships without the stiff-string sound. One rework round removes the chain; the step's check loses its
  dispersion clause, and decision 23 and ADR-0014's comb row change.
* **Tripwire.** The random-signal test. If the plain comb ever grows in it, stop and escalate; do not patch. When
  stiffness returns in any node, it passes that test before anything is built on it.
