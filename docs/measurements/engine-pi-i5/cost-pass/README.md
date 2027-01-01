# Engine PI, I5 step 10: denormals and the cost pass

**Question.** What do the five nodes I5 rebuilt (`oscillator`, `filter`, `envelope`, `lfo`, `comb`) cost against I4b's, and what do
the scenes and presets that hold them cost; does the denormal flush of step 10 (the EQ's state, what the delay and the ping-pong write
into their lines) cost anything; and what of the cost can be had back plainly, bit for bit ([plan](../../../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md),
step 10; decision 27: the scenes' and presets' rises are recorded with their cause, not held to 10%).

**Method.** Two trees, the harness's node, preset, scene, modulated-parameter and allocation runners run in each in turn, A, B, B, A,
in one session (`scripts/run-pairs.sh`), each runner in its own process (`npm run measure -- <file>`, the native runner):

* **A**: commit `cc63c35`, I4b's code (checked file by file against `git archive cc63c35`), in `/tmp/claude-502/t/a`.
* **B**: HEAD `4b9e1df` (I5 step 9) plus step 10's changes as they stood at the campaign (doc comments, the LFO's test and the
  denormals test edited since; no arithmetic), in `/tmp/claude-502/t/b`.

The two folders have paths of the same length (`gotchas.md`, "The folder a tree runs in can move a timing"); both link the same
`node_modules`. Apple M3 Pro, 12 cores, Node v24.22.1 (V8 13.6), 48 kHz, blocks of 128. B also runs `scripts/flagship-quality.ts`,
the flagship at one lane at `normal` and at `high` in one process (A has no quality setting).

**The final campaign** (`final/`) ran on 2026-12-17 from 15:29 to 16:01: run 1 A, 15:29 to 15:37; run 2 B, 15:37 to 15:45; run 3 B,
15:45 to 15:54; run 4 A, 15:54 to 16:01. The one-minute load was 2.9 to 5.9 before and after every timed runner (each JSON records
it; `final/tables.md` lists it per runner), and 2.9 to 6.4 around the allocation probe, which load does not move. `final/runs.txt`
has the load at each run's start and end. Within a tree the runs agree: of the preset rows none differs by more than 10% between runs
1 and 4 or between 2 and 3; of the node rows two (A: `quantize`, `compare`) and one (B: `selector`, 0.048 and 0.042 µs); of the
scene rows five (A) and one (B), the scenes being the noisiest rows (A's *storm* 0.186 and 0.272 ms).

Two campaigns ran before it, kept as tables only:

* `first-pass/` (the first engineer, 13:15 to 13:52, loads 2.2 to 6.3): A, B, B, A (`ab-tables.md`) and HEAD, B, B, HEAD
  (`cb-tables.md`, no probe). **Its B had the delay's first flush, a test per frame in the loop, so its `node/delay`,
  `node/delay/stereo` and `node/pingPong` rows and every row holding a delay are void** (B read 2.5 times A there). Its HEAD-against-B
  tables are what the take-backs are read from (below): the two trees differ only by step 10.
* `second-pass/` (14:10 to 14:42): A, B, B, A with the flush in its final form but before the LFO's seeding was written out (below).
  Run 4's node, preset and scene runners ran at a one-minute load of 5.1 to 6.2, and their rows read up to 19% over run 1 (preset
  `pattern` rows, three scenes), so the campaign was taken again in full as `final/`, after the LFO change.

Side runs, each listed with its trees below: `swaps/` (one node's file of B swapped for its I4b version, the presets and scenes that
rose), `probe-runs.txt` (the allocation probe in further trees, with its site report), `counts.json` (`scripts/count-five.ts`: the
node instances of one voice and of the stages a voice doesn't copy, per preset case).

## Results

| Check (plan, step 10) | Result |
|---|---|
| The renders the flush moves differ by less than −200 dBFS, and are listed | **None moved**: 61 of 61 identical, sha256 equal ([step-10-moved-renders.md](../step-10-moved-renders.md)) |
| A filter, a comb and an EQ fed one impulse, then silence, hold no value under 1e-20 after ten seconds | Held, and the delay and the ping-pong too: `src/core/dsp/nodes/denormals.test.ts` |
| The flagship at one lane at `normal`, at or under 40 µs | **15.95 and 16.06 µs** a voice (the preset runner; A 11.74 and 11.87); 17.15 and 16.18 in `flagship-quality.ts`. The performance review reproduced it: the preset runner read B 16.1 and 17.5 (the 17.5 at load 6.4), `flagship-quality.ts` 16.5 to 17.4 at `normal` and 25.1 to 26.1 at `high` |
| Its figure at `high` | **25.01 and 24.36 µs** a voice (`flagship-quality.ts`, runs 2 and 3) |
| No node row but the five's moves by more than 10% | **Held** in the final campaign: none flagged. `node/delay` 1.33, 1.33 → 1.33, 1.34; `node/delay/stereo` 2.67, 2.75 → 2.71, 2.70; `node/pingPong` 2.21, 2.27 → 2.26, 2.24; `node/eq` 0.518, 0.532 → 0.526, 0.541 µs. Four math rows moved in the second pass with no code changed (below) |
| The scenes' and presets' rises, each with the node that causes it | 15 presets over 10%, every one **the oscillator** (the band-limited edges of step 5), established by swapping it for I4b's; no scene flagged, the demo's two near 10% from the oscillator too (below) |
| The modulated-parameter rows of the five, before and after | Below |
| The probe: every scene at I4b's figure or below, every row only B has at 0 | Every scene at or below A's in both B runs, but for *power* 1.79 in one run (1.64 in the other), and the performance review found *power*, *steal* and *Drop* over A's in the medians from before step 10 (below); all 23 rows only B has at **0**. *sets*, 4.27 B a block at HEAD from step 8's LFO, is at 0 after this step |
| The working set retaken | The coordinator's, after the commit |

"Flagged" is `show-pairs.mjs`'s mark: every B run more than 10% over every A run (or under, for a fall). The ratios are B's mean
over A's.

## The five's node rows, sorted by the rise

µs a block (`engine-nodes`, `final/`), the plain row, the stereo row, the wired inputs, `high`, and the rows only B has (each step's
own cases). The oscillator's rows play its default wave, the sine, which has no edges: no node row times the saw, the pulse or the
triangle, the waves the presets' rises come from (the kit's `kit/blep-saw` times the correction alone).

| Row | A (runs 1, 4) | B (runs 2, 3) | B / A |
|---|---:|---:|---:|
| `node/envelope` | 0.216, 0.222 | 0.344, 0.354 | 1.59 |
| `node/filter` | 0.479, 0.503 | 0.634, 0.628 | 1.28 |
| `node/filter/stereo` | 0.958, 1.01 | 1.25, 1.27 | 1.28 |
| `node/comb/stereo` | 2.14, 2.22 | 2.70, 2.62 | 1.22 |
| `node/comb` | 1.07, 1.08 | 1.14, 1.18 | 1.08 |
| `node/oscillator/fm` | 1.22, 1.25 | 0.950, 0.933 | 0.76 |
| `node/lfo` | 2.55, 2.56 | 1.56, 1.58 | 0.62 |
| `node/oscillator` | 1.16, 1.20 | 0.292, 0.294 | 0.25 |
| `node/oscillator/pm` | none | 1.10, 1.08 | B only |
| `node/oscillator/sync` | none | 1.01, 1.02 | B only |
| `node/oscillator/high` | none | 2.15, 2.08 | B only |
| `node/filter/drive` | none | 4.91, 4.82 | B only |
| `node/filter/res` | none | 2.47, 2.44 | B only |
| `node/filter/high` | none | 2.95, 2.90 | B only |
| `node/envelope/curves=1` | none | 0.351, 0.347 | B only |
| `node/envelope/curves=-1` | none | 0.333, 0.331 | B only |
| `node/envelope/velocity-ramp` | none | 0.917, 0.905 | B only |
| `node/envelope/velocity-ramp/block` | none | 0.276, 0.277 | B only |
| `node/lfo/smooth` | none | 0.786, 0.785 | B only |
| `node/lfo/one-shot` | none | 1.62, 1.60 | B only |
| `node/lfo/fade` | none | 1.60, 1.56 | B only |
| `node/lfo/block` | none | 0.160, 0.157 | B only |
| `node/comb/position` | none | 1.31, 1.31 | B only |
| `node/comb/glide` | none | 4.13, 4.09 | B only |

Readings. The oscillator's plain row and the LFO's fall (0.25 and 0.62 of A), the envelope's and the filter's rise (1.59 and 1.28),
the comb's plain row is within 10% and its stereo row rises 1.22. The rows only B has are the cases each step added for what it built.
Step 10's take-backs moved none of these rows by more than the spread (below).

## The five's modulated-parameter rows, before and after

µs a block (`engine-modulation`, `final/`): each parameter under a curve, the node's row with none (`/constant`), the executor's
rows (`automation/`), the audio-rate routes (`route/`). Sorted by the rise.

| Row | A (runs 1, 4) | B (runs 2, 3) | B / A |
|---|---:|---:|---:|
| `modulation/comb/damping` | 1.93, 1.93 | 4.94, 4.98 | 2.57 |
| `modulation/comb/pitch` | 3.80, 3.83 | 7.93, 8.06 | 2.10 |
| `modulation/comb/transpose` | 3.80, 3.81 | 7.93, 7.99 | 2.09 |
| `modulation/comb/feedback` | 1.93, 1.92 | 3.69, 3.69 | 1.91 |
| `modulation/envelope/release` | 0.523, 0.524 | 0.881, 0.887 | 1.69 |
| `modulation/envelope/decay` | 0.521, 0.520 | 0.875, 0.878 | 1.68 |
| `modulation/envelope/sustain` | 0.521, 0.523 | 0.875, 0.882 | 1.68 |
| `modulation/envelope/attack` | 0.523, 0.520 | 0.875, 0.879 | 1.68 |
| `modulation/filter/keyTrack` | 0.799, 0.797 | 1.31, 1.31 | 1.64 |
| `route/comb/pitch` | 7.43, 7.43 | 11.74, 11.84 | 1.59 |
| `modulation/envelope/constant` | 0.243, 0.242 | 0.333, 0.337 | 1.38 |
| `modulation/filter/constant` | 0.478, 0.481 | 0.615, 0.609 | 1.28 |
| `modulation/filter/cutoff` | 0.733, 0.728 | 0.919, 0.920 | 1.26 |
| `modulation/comb/mix` | 1.93, 1.96 | 2.18, 2.16 | 1.12 |
| `automation/filter/constant` | 1.35, 1.35 | 1.46, 1.46 | 1.09 |
| `automation/filter/automated` | 1.78, 1.79 | 1.92, 1.93 | 1.08 |
| `modulation/lfo/rate` | 2.96, 2.98 | 3.19, 3.18 | 1.07 |
| `route/filter/cutoff/constant` | 1.56, 1.55 | 1.67, 1.67 | 1.07 |
| `route/filter/cutoff` | 4.71, 4.78 | 5.07, 5.04 | 1.06 |
| `modulation/lfo/constant` | 2.58, 2.59 | 2.75, 2.73 | 1.06 |
| `modulation/lfo/depth` | 3.10, 3.14 | 3.26, 3.24 | 1.04 |
| `automation/lfo/automated` | 3.89, 3.95 | 4.06, 4.07 | 1.04 |
| `automation/lfo/constant` | 3.28, 3.32 | 3.40, 3.40 | 1.03 |
| `route/comb/pitch/constant` | 2.08, 2.07 | 2.11, 2.11 | 1.02 |
| `modulation/comb/constant` | 1.07, 1.09 | 1.08, 1.09 | 1.00 |
| `route/oscillator/detune` | 5.84, 5.82 | 5.24, 5.33 | 0.91 |
| `route/oscillator/pitch` | 5.91, 5.95 | 5.25, 5.29 | 0.89 |
| `modulation/filter/gain` | 0.732, 0.734 | 0.626, 0.629 | 0.86 |
| `automation/oscillator/automated` | 3.28, 3.28 | 2.41, 2.42 | 0.73 |
| `modulation/oscillator/detune` | 2.19, 2.21 | 1.46, 1.48 | 0.67 |
| `modulation/oscillator/pitch` | 2.23, 2.24 | 1.45, 1.45 | 0.65 |
| `route/oscillator/detune/constant` | 2.13, 2.17 | 1.25, 1.26 | 0.58 |
| `route/oscillator/pitch/constant` | 2.12, 2.20 | 1.26, 1.26 | 0.58 |
| `automation/oscillator/constant` | 2.00, 2.02 | 1.09, 1.08 | 0.54 |
| `modulation/oscillator/constant` | 1.13, 1.16 | 0.279, 0.278 | 0.24 |
| `modulation/filter/resonance` | 0.731, 0.729 | none | A only (`res` since I5 step 6) |
| `modulation/oscillator/width` | none | 0.927, 0.935 | B only |
| `modulation/oscillator/phase` | none | 0.867, 0.886 | B only |
| `modulation/envelope/delay` | none | 0.932, 0.931 | B only |
| `modulation/envelope/hold` | none | 0.974, 0.974 | B only |
| `modulation/envelope/attackCurve` | none | 0.857, 0.866 | B only |
| `modulation/envelope/decayCurve` | none | 0.905, 0.915 | B only |
| `modulation/envelope/releaseCurve` | none | 0.897, 0.905 | B only |
| `modulation/envelope/velocity` | none | 1.04, 1.04 | B only |
| `modulation/filter/res` | none | 1.79, 1.79 | B only |
| `modulation/filter/drive` | none | 5.96, 5.93 | B only |
| `modulation/comb/position` | none | 5.04, 5.07 | B only |
| `modulation/lfo/phase` | none | 3.24, 3.25 | B only |
| `modulation/lfo/fade` | none | 3.48, 3.44 | B only |
| `route/oscillator/width/constant` | none | 1.57, 1.56 | B only |
| `route/oscillator/width` | none | 5.79, 5.79 | B only |

Readings. Against ADR-0005 rule 3's target of 1.2 times the node's constant row under a varying parameter, B reads the comb's
`damping` at 4.6 times (A 1.8), its `pitch` at 7.4 (A 3.5), its `feedback` at 3.4 (A 1.8); the envelope's four times at 2.6 (A 2.2);
the filter's `keyTrack` at 2.1 (A 1.7) and `cutoff` at 1.5 (A 1.5); the oscillator's `pitch` at 5.2 times its constant row, the sine's 0.28 µs (A 1.9). Most were over the
target before I5 too; recorded, not taken (below).

## The presets that rise over 10%, and the node that causes each

µs a voice a block (the `per-voice` rows, `final/`); every part of these presets (`held`, `chord`, `pattern`) rises with them. 77
preset rows fall by more than 10% (`final/tables.md`); they are falls, not rises. Only *knocks* (two sines) was put through the swaps
below, and it goes back to A's figure with I4b's oscillator, so its fall comes from the oscillator; the other 76 are not attributed.

| Preset | Its voice (`counts.json`) | A (runs 1, 4) | B (runs 2, 3) | B / A | Cause |
|---|---|---:|---:|---:|---|
| Factory *clap*, *hat*, *open-hat*, *shaker*, *crash*; Low Light *clap*, *hat*, *open*, *shaker*, *crash* | 6 square oscillators (MIDI 55.8 to 79.3), a highpass filter, an envelope, a noise | 6.62 to 7.08 | 8.44 to 8.94 | 1.24 to 1.28 | **The oscillator** |
| Glass Rain *pad* | 2 saws and a triangle, a lowpass, an envelope, an LFO | 7.57, 7.64 | 8.58, 8.46 | 1.12 | **The oscillator** |
| The flagship at 1 lane | 2 saws and a pulse (its width under an LFO), a 24 dB lowpass under an envelope and an LFO, 2 envelopes, 2 LFOs | 11.74, 11.87 | 15.95, 16.06 | 1.36 | **The oscillator**, about 70%; the rest the filter, the content, and small parts (below) |
| The flagship at 4 and 8 lanes | the same, 4 or 8 lanes | 46.15, 47.04; 91.31, 95.63 | 62.93, 62.89; 124.6, 127.8 | 1.35 | as at 1 lane |
| *unison-7* | 7 saws, a 24 dB lowpass and a 24 dB highpass, 2 envelopes | 6.25, 6.34 | 8.02, 8.01 | 1.27 | **The oscillator** |

Each holds three of the five (the oscillator, the filter, the envelope; the pad and the flagship an LFO too), so the node rows cannot
tell them apart, and the oscillator's rows time only the sine. **How it was established**: four trees, each B with one node's file
put back to I4b's (`o` the oscillator, `f` the filter, `e` the envelope, `l` the LFO), the presets alone in a process each
(`scripts/presets-some.ts`), in the order A, B, o, f, e, l, l, e, f, o, B, A, at a one-minute load of 4.4 to 4.9 (`swaps/presets/`):

| Preset, µs a voice | A (I4b) | B | B, oscillator I4b | B, filter I4b | B, envelope I4b | B, LFO I4b |
|---|---:|---:|---:|---:|---:|---:|
| factory/drums/clap | 6.20, 6.25 | 8.31, 8.58 | 6.65, 6.64 | 8.44, 8.50 | 8.56, 8.31 | 8.58, 8.56 |
| factory/drums/knocks | 6.64, 6.63 | 5.16, 5.34 | 7.04, 6.68 | 5.35, 5.36 | 5.14, 5.12 | 5.33, 5.34 |
| low-light/crash | 6.36, 6.29 | 8.47, 8.69 | 6.81, 6.57 | 8.52, 8.54 | 8.72, 8.73 | 8.69, 8.65 |
| glass-rain/pad | 7.64, 7.67 | 8.66, 8.73 | 7.96, 7.73 | 8.48, 8.55 | 8.76, 8.74 | 8.69, 8.69 |
| reference/flagship | 11.78, 11.77 | 16.47, 16.50 | 13.45, 13.03 | 15.94, 16.11 | 16.56, 16.39 | 16.36, 16.27 |
| reference/unison-7 | 6.18, 6.21 | 8.17, 8.17 | 6.67, 6.47 | 8.15, 8.03 | 8.18, 8.18 | 8.22, 8.13 |

With I4b's oscillator every rising preset comes back to within 0.2 to 0.45 µs a voice of A (the flagship within about 1.5), and
*knocks* goes up to A's; the filter's, the envelope's and the LFO's swaps move none of them by more than 0.2 µs, but the filter's on the
flagship (about 0.45). The swap trees
keep B's content: so that it builds on I4b's oscillator and filter, those two files have the step's new parameters (`width`, `phase`,
`retrigger`, `lofi`; `res`, `drive`) appended to their lists, values their I4b code never reads, so their indexes are I4b's. The filter
then runs at its default Q 0.707 where the content sets `res` (a biquad costs the same at any Q). The same set at a load of 6 to 7.6
(`swaps/at-load-6-to-8/`) reads the same way.

**The flagship's rest.** With I4b's oscillator it reads 13.45 and 13.03 µs against A's 11.78 and 11.77. Its content changed in I5 step 5:
the second saw became a pulse whose `width` LFO 2 drives, where in I4b the same chain drove that oscillator's `detune` (which LFO 1
drives too), so B evaluates one audio-rate route more. A tree `p`, `o` with I4b's `tests/harness/patches.ts` (its filters' `resonance`
written as `res`, Q 2 as 0.75, so it builds), reads 12.98 and 12.94 against `o`'s 13.75 and 13.30, A's 12.05 and 11.80 and B's 16.97
and 17.25 (`swaps/flagship-content/`, A, B, o, p, p, o, B, A, load 4.8 to 5.0). So of the flagship's rise of about 5.2 µs a voice, the
oscillator is about 3.6, the content about 0.5, the filter about 0.45 (its swap: 15.94 and 16.11 against 16.47 and 16.50), and about
0.5 is left to the other changes together, none of which a swap of one file shows.

## The scenes

No scene row rises by more than 10% in every pair; the largest means are the demo project's first two scenes, 1.101 and 1.105 (A
26.70 and 27.04 µs a block, B 30.01 and 29.14; A 22.72 and 22.72, B 25.40 and 24.80), so they were put through the swaps too. The demo
holds three instruments, each a saw, a pulse or a triangle into a filter, an envelope and a delay. Each scene alone in a process
(`scripts/scenes-some.ts`), A, B, o, f, e, y, y, e, f, o, B, A (`y` is B with I4b's delay, the flush taken out), load 4.8 to 5.1
(`swaps/scenes/`), µs a block:

| Scene | A | B | oscillator I4b | filter I4b | envelope I4b | delay I4b |
|---|---:|---:|---:|---:|---:|---:|
| demo 1 | 30.60, 29.59 | 41.94, 33.39 | 31.67, 30.76 | 32.79, 32.38 | 38.22, 33.86 | 35.09, 34.54 |
| demo 2 | 26.21, 27.10 | 28.98, 27.66 | 27.42, 26.63 | 28.26, 27.66 | 28.56, 27.27 | 34.51, 28.68 |

A scene alone is noisy (B's two runs of demo 1 differ by 26%), but I4b's oscillator is the one swap that brings both back to A's
figures, and I4b's delay brings neither: the oscillator, not the flush.

## The EQ's modulated rows, and a delay fed silence

**The EQ's modulated rows** (µs a block, `engine-modulation`): the campaign's `final/` read them at about +6% over A and none flagged
(`node/eq` 0.518, 0.532 → 0.526, 0.541). The performance review's run (timed runners in the order A, B, B, A, loads at the starts 4.0 to
6.8, `timing/tables.md`) read:

| Row | A (runs 1, 4) | B (runs 2, 3) | B / A |
|---|---:|---:|---:|
| `modulation/eq/constant` | 0.518, 0.520 | 0.545, 0.536 | 1.04 |
| `modulation/eq/lowFreq` | 1.16, 1.21 | 1.21, 1.26 | 1.04 |
| `modulation/eq/lowGain` | 1.29, 1.29 | 1.39, 1.37 | 1.07 |
| `modulation/eq/midFreq` | 1.15, 1.15 | 1.21, 1.22 | 1.06 |
| `modulation/eq/midGain` | 1.24, 1.25 | 1.37, 1.37 | 1.10 |
| `modulation/eq/midQ` | 1.15, 1.15 | 1.21, 1.19 | 1.04 |
| `modulation/eq/highFreq` | 1.19, 1.19 | 1.24, 1.25 | 1.05 |
| `modulation/eq/highGain` | 1.24, 1.24 | 1.39, 1.38 | 1.12, flagged (>10%) |

`node/eq` itself reads 0.98 of A's there. The likely cause is the per-stretch flush (the state's test every 16 frames under a buffer);
not tried without it. Recorded, not taken.

**A delay and a ping-pong fed silence.** The gate `smallest < TINY` opens on an exact 0 (0 is under 1e-20), so silence runs
`flushTiny` over the block every block. Measured by the review (`timing/silence-abc.txt`, A, B, C, C, B, A, A, B, C, C, B, A, load 5.3 to
6.0; C is B with 0 counted as 1): A to B, the delay 1.26 to 1.40, stereo 2.53 to 2.82, `pingPong` 2.10 to 2.37 µs, +11 to 13%. C
restores A on silence (1.27, 2.55, 2.16) and costs about 3.5% on noise. Left as it is: the engine sleeps a delay once its tail has run
out. Recorded.

## Node rows outside the five

None moves by more than 10% in the final campaign. In `second-pass/`, four did, in both pairs: `node/smooth` (0.551, 0.635 → 0.846,
0.847), `node/controlDelay` (0.645, 0.641 → 0.809, 0.805), `node/quantize` (0.764, 0.891 → 0.673, 0.651) and `node/compare` (0.750,
0.704 → 0.575, 0.577). Their code (`src/core/dsp/nodes/math/`, one class for every math type) is the same in A and B, and in the
final campaign they read 0.552, 0.518 → 0.519, 0.565; 0.610, 0.611 → 0.610, 0.606; 0.654, 0.766 → 0.653, 0.666; 0.587, 0.677 →
0.594, 0.603. Alone in a process (`scripts/nodes-alone.ts`, A, B, B, A, `swaps/math-alone/`) they show no order between the trees,
A's own two runs differing by up to 54% (`follower` 0.827 and 0.536). They follow what else ran in the process (B's node runner has
16 cases more), as `node/smooth` did in step 8.

## The allocation probe

Bytes a block, every row not at 0 in some run (`final/`):

| Row | A (runs 1, 4) | B (runs 2, 3) |
|---|---|---|
| *Drop* | 0.769, 0.769 | 0.594, 0.594 |
| *steal* | 0.837, 0.837 | 0.837, 0.837 |
| *arrangement* | 2.29, 2.29 | 1.58, 1.58 |
| *session-audio* | 0, 1.15 | 0, 0 |
| *unison-sets* | 7.01, 7.01 | 7.01, 7.01 |
| *live-arp* | 0.868, 0.868 | 0.668, 0.668 |
| *switch* | 0, 1.92 | 0, 0 |
| *switch-bypass* | 0.455, 0 | 0, 0 |
| *dormancy* | 2.90, 2.90 | 2.90, 2.90 |
| *sleep-knob* | 7.95, 7.95 | 7.90, 7.90 |
| `node/audioSelector/curve`, `node/audioRouter/curve` | 0.085, 0.085 | 0.085, 0.085 |
| *power* | 1.64, 1.64 | 1.64, **1.79** |
| *power-unread* | 1.64, 1.64 | 1.64, 1.64 |

Every other row reads 0 in all four runs, *sets* included, and so do **the 23 rows only B has** (`node/oscillator/pm`, `/sync`,
`/high`; `node/filter/drive`, `/res`, `/high`; the seven `kit/` rows; the envelope's four, the LFO's four and the comb's two step
cases), each read in both B runs.

**sets.** At HEAD the probe's *sets* read 4.27 B a block (A 0), and B with step 10's first changes the same; the site report named
`mix` (`random.ts`) called from the LFO's `reseed` (`lfo.node.ts`), 4.0 to 4.9 B a block sampled (`probe-runs.txt`, trees `c` and
`b`): a recall sets every parameter of the patch twice in the scene's 15 blocks, seed and voices among them, and the LFO of step 8
seeds its generator from them through two calls, whose result, a 32-bit state over a small integer's range, boxed. Step 10 writes
`seedState(voiceSeed(...))` out in the LFO's `seedFromParams` (no `Math.max`, which V8's Maglev probably calls out of line; no report here names it): bit for bit (the
arithmetic is the same; a new case of `lfo.node.test.ts` holds it equal to `SeededRng(voiceSeed(...))` for 8 seeds, 7 salts and both
voices settings, at a start and at a set, 224 comparisons, and fails with the stride off by one), and *sets* reads 0 in tree `v`
(`probe-runs.txt`) and in both B runs of the final campaign. The filter's `fillCoefficients` stays a sampled site in *sets* (2.2 B a
block sampled, the row 0), as step 6 recorded.

**power, *steal* and *Drop*: what the performance review found.** (Its raw outputs: `alloc/`, `timing/`; it ran after the campaign, probe runs
A, B, A, B at starts of 16:42, 16:49, 16:57 and 17:03, one-minute load 5.6 to 7.2 at the starts; plus one HEAD run.) The probe takes
three windows a run. A (`cc63c35`) read 1.643 B a block in every window of its 2 runs, and the README's 2 runs the same. B read a first
window of 12.66 B a block in all 3 of its runs (medians 1.787, 1.643, 1.643), and HEAD `4b9e1df` without step 10 the same (13.33,
1.787, 1.643 in the three windows). So the first-window spike is not step 10's: it comes from steps 1 to 9. The 1.787 median is that
spike plus one stray 1.79 window (A has such windows too). *steal* reads 1.104 in all three B runs and in HEAD against A's 0.84 and 0.85,
and *Drop* 4.74 in B, 5.17 in HEAD, against A's 0.84 and 5.39: the same pattern. No site was found (the site report names none, and the
standalone `scripts/probe-power.ts` reads about 16 B a block in A and B alike, skipping the warm-up). So the plan's check "every scene at
I4b's figure or below" does not hold in the medians; the cause lies before step 10 and is left for the plan's last step. The earlier
reading here, that it is V8's tiering and not chased further, is withdrawn. *switch-bypass* (1.06 in some, BACKLOG X30) and
*live-arp-held* (0.896 in one, X24) are the flakes those pages record.

## What was taken back, and what it saved

Each bit for bit by construction, read against HEAD in `first-pass/cb-tables.md` (HEAD, B, B, HEAD, the two trees differing only by
step 10):

* **The filter's `tan` once a block while the cutoff and the key tracking hold still** (`fillCoefficients`: g at slot 0, copied):
  `modulation/filter/res` 1.99, 2.06 → 1.79, 1.79 µs (−11%, flagged); the filter's other rows −3 to −5%, inside the spread
  (`node/filter` 0.613, 0.649 → 0.632, 0.648).
* **The oscillator's unreachable sine branch in `edgesVarying`**: nothing measurable (−2 to −3% on its rows, inside the spread). The
  one in `crossings` is reachable (`sineVarying` → `resetStep`) and stays, with a comment.
* **The LFO's seeding written out** (above): *sets* 4.27 → 0 B a block; no timing row moves (it runs at a start, a reset and a set).

## What was left, and why

* **The envelope's per-frame tests** (its row 1.59 times A's; its times under a curve 2.6 times its constant row): what step 7 built (delay and hold
  stages, curves, a velocity scale that can move) is tested per frame; taking them out of the loop is a restructuring, not a plain
  change, and the presets' swap shows the envelope adds nothing measurable to any of them.
* **The LFO's per-frame `fade`**: left as it is. Only `node/lfo` falls against A (2.55 to 1.56, 0.62); its modulated rows rise 1.03
  to 1.07 (`modulation/lfo/constant` 1.06, `/rate` 1.07, route and automation rows 1.03 to 1.04). HEAD already read 1.55 for
  `node/lfo` (`first-pass/cb-tables.md:26`) against the 2.54 to 2.58 step 8 recorded; step 10 changed no LFO arithmetic, so the fall
  is not explained by it, and its cause is not established.
* **The comb's in-loop flush** (about 0.04 µs), and its rows under a curve (`damping` 4.6 times its constant row, `pitch` 7.4): step 9's
  glide and pick position; not plain.
* **The oscillator's band-limited edges**, the cause of every preset rise: the step's purpose (step 5), not a cost to take back.

## The delay's flush, its form, and why

The delay's and the ping-pong's loop is the line itself, with no filter in it, so rule 4's flush (ADR-0005) is on what a block writes
into the line. The first form tested each written value per frame (`if (|y| < 1e-20) y = 0`, as the comb does in its loop): the
delay's rows read 2.5 times A's (`node/delay` 1.32 → 3.28 µs, `/stereo` 2.65 → 6.61, `node/pingPong` 2.28 → 4.91, `first-pass/`), for
a reason in V8's code generation that was not found. The form kept: the loop tracks the smallest magnitude it wrote
(`smallest = Math.min(smallest, Math.abs(y))`), and at the block's end, only when it is under 1e-20, `flushTiny` (`guard.ts`) sets every
value the block wrote under 1e-20 to 0, wrapping at the line's end; it takes the line and two small integers, so no double crosses the
call. Its rows read with A's (above), and its probe rows 0. A delay shorter than the block reads such a value once before the flush,
which differs from 0 by less than 1e-20. The EQ's flush is at the end of each run of frames, on its state in locals, written out (a
call with doubles boxes them); its row reads with A's.

## The files

* `final/`: the campaign's raw JSON per run (`<n>-<label>/cpu-<runner>.json`, `flagship-quality.json` in B's), `runs.txt` and
  `tables.md` (`node scripts/show-pairs.mjs final`). The runners' logs (`final/*/measure.log`, `flagship-quality.log`) are ignored by
  `.gitignore` (`*.log`) and are not kept.
* `first-pass/`, `second-pass/`: their tables and run logs only; `first-pass/`'s delay rows are void (above).
* `swaps/`: `presets/` (the confirmed swap set), `at-load-6-to-8/` (the same set, earlier, at that load), `flagship-content/`,
  `scenes/`, `math-alone/`; each a JSON per run and the run's printout.
* `probe-runs.txt`: the probe in trees `b`, `c` (HEAD), `y`, `z`, `w` and `v`, every row not at 0, the site reports of *sets*, and
  *power* alone in a fresh process.
* `counts.json`: per preset case, the node instances of one voice (`voice`) and of the stages a voice doesn't copy (`once`).
* `scripts/`: `run-pairs.sh`, `show-pairs.mjs`, `flagship-quality.ts`, `count-five.ts`, `presets-some.ts`, `scenes-some.ts`,
  `nodes-alone.ts`, `probe-power.ts`.

## To run it again

Copy the two trees to folders of the same path length, each with `node_modules` linked to one checkout's, and the scripts into the
B tree (the scripts import the tree they run in by a relative path, so a copy of `scripts/` must sit at
`docs/measurements/engine-pi-i5/cost-pass/scripts/` in every tree that runs it). Then, with the load under 6:

```sh
sh docs/measurements/engine-pi-i5/cost-pass/scripts/run-pairs.sh <absolute out folder> A=<tree A> B=<tree B> B=<tree B> A=<tree A>
node docs/measurements/engine-pi-i5/cost-pass/scripts/show-pairs.mjs <out folder> > <out folder>/tables.md
```

A swap tree is B with one node's file copied from A; the side scripts run from a tree's root as their headers say.
