---
status: done
date: 2026-12-20
shipped_in: architecture/graphs-and-nodes.md
note: "Done 2026-12-18 on feat/engine-pi (last commits 7efc660 and 3a0f969; landed 2026-12-20; not merged to main, which happens once at the PI's end). Iteration 5 of the engine PI (BACKLOG X1): the DSP kit (band-limited edges, first-order ADAA, a polyphase halfband for 2x and 4x), the project's sound quality, and the oscillator, filter, envelope, LFO and comb upgraded in place; denormals flushed; what a bar means for synced divisions; step 13's five faults from the review before the landing. Its thirty decisions were signed off on 2026-12-04, row 1 with the owner's addition; one part was cut by the owner (the comb's dispersion). The renders the oscillator, the filter and four spare voices moved were listed, reviewed and retaken; the first listening check found it all fine, the second was answered by measurement at the owner's request. Numbers in reference/baselines.md and measurements/engine-pi-i5/. The two reports beside it, REPORT-i5-comb-dispersion and REPORT-i5-comb-glide, are the analyses of step 9."
---
# Plan: engine PI, I5, the DSP kit and the core upgrades

Builds [ADR-0011](../../decisions/adr/0011-anti-aliasing.md) (the anti-aliasing helpers, oversampling, the project's
quality setting, the quality tests) and the in-place upgrades of
[ADR-0014](../../decisions/adr/0014-node-evolution.md) (`oscillator`, `filter`, `envelope`, `lfo`, `comb`), on
[I4b](PLAN-engine-pi-i4b-switching-off.md)'s engine (EG22, EG26's quality tests, EG25's design).
It also takes what earlier iterations left for it: the filter's cadence lines and its thump (BACKLOG X8), the routed
cutoff's stride (X20), denormals (X4), the lanes' phase (X22), the comb's period jump (X26), a retrigger on the
oscillator (X29's first candidate), and what *bar* means for synced rates (G7). The UI gets a coarse proposal,
refined in the review after the PI.

## Goal

* **The kit**, `src/core/dsp/aa/`, each helper with its own test, a cost row and 0 bytes in the allocation probe:
  the band-limited step and corner corrections (BLEP and BLAMP), first-order ADAA with the safe antiderivatives in
  one module, and a 2× polyphase IIR halfband pair that cascades to 4×. `fast-math.ts` gains the sine of a phase and
  the filter's `tan`. The mipmap builder leaves I5 for the plan of the node that needs it (decision 2).
* **The quality setting**: `quality` (`draft`, `normal`, `high`) on the project, through the plans into
  `NodeSetup`; a change is structural and rebuilds only the nodes that read it; the bounce renders at the project's
  quality, or at `high` when *Export at high quality* is ticked.
* **The five nodes, in place:**
  * `oscillator`: band-limited saw, pulse with a width, triangle and sine; hard sync with the correction at the
    fraction of a frame; `pm`, `fm` and `sync` inputs; a start phase and a retrigger choice; a *Lo-fi* switch;
  * `filter`: a state-variable filter (ZDF, trapezoidal) for all eight modes, read per frame under a moving cutoff,
    with a drive stage and a resonance that reaches self-oscillation in tune;
  * `envelope`: delay, attack, hold, decay, sustain, release, a curve per moving segment, a loop and a velocity amount;
  * `lfo`: a start phase, a fade-in, a smooth random shape, retrigger modes, a seed and a Voices choice;
  * `comb`: a string that is in tune over its range, with a pick position, whose pitch glides (its dispersion cut in step 9).
* **Quality tests** for the oscillator and the filter: aliased energy against a floor in dB, self-oscillation
  tuning in cents, the drive's aliasing; floors in this plan, each test's own threshold a ratchet under what was
  measured.
* **Denormals** flushed in every node with feedback state (ADR-0005 rule 4, X4).
* **What *bar* means** for synced rates: fixed note values, 1/1 being four beats.
* **EG25's design** written down: where a node's tables are made and kept.

Exit criteria (the report's I5 row): O5's measures, as decision 3 defines them: a saw at C7 and a 2000.5 Hz pulse under
a width sweep with aliasing at least 50 dB below the fundamental between 20 Hz and 16 kHz at `normal`; the filter's
self-oscillation within ±5 cents from 100 Hz to 8 kHz; the drive's ADAA test. O1's zipper criterion held at every
multiple of 375 Hz and of 3000 Hz (X8). The flagship reference voice at or under 40 µs per voice per block at
`normal` (O7). Every new and changed node at 0 bytes a block in the probe. The worklet's first callback under
2.127 ms.

Not in I5: the wavetable oscillator, the ladder, FM operators, the modal bank, the waveshaper and the crusher
(the flagship's phases, built on the PI); the mipmap builder (decision 2); a synced LFO locked to the transport's
position; delay compensation; the content's rebuild and its use of the new parameters (I6); the route list and the
rings (I6).

## Inventory

Lines are the tree's at `cc63c35`.

**The five nodes today** (`src/core/dsp/nodes/`).

| Node | Parameters, in order | Ports | µs a block (I4b's final run 1) |
|---|---|---|---|
| `oscillator.node.ts` (206 lines) | `waveform` (sine, saw, square, triangle), `pitch` (audio rate, the main input), `detune` (audio rate) | in `fm` (Hz, `value`); out `out` | 1.17; `fm` 1.31; pitch under a curve ×1.97; `route/oscillator/pitch` 5.87 (×2.77) |
| `filter.node.ts` (285) with `biquad.ts` | `mode` (lowpass, highpass, bandpass, notch, peak, low shelf, high shelf, all-pass), `cutoff` (audio rate), `resonance` (Q 0.1 to 20), `keyTrack`, `gain`, `slope` (12 dB, 24 dB) | `in`, `out`; bypass pair; `tailSeconds` from `designRing` | 0.48 (stereo 0.96); cutoff ×1.51; `route/filter/cutoff` 4.72 (×3.01) |
| `envelope.node.ts` (194) | `attack`, `decay`, `sustain`, `release` | in `gate`; out `out` (`unipolar`); block mode | 0.24; each parameter ×2.15 |
| `lfo.node.ts` (219) | `shape` (sine, triangle, saw, square, random), `rate`, `sync` (off, beat), `depth` | in `gate` (*Retrig*); out `out` (`bipolar`), `uni`; block mode; generator | 2.52; rate ×1.15 |
| `comb.node.ts` (193) | `pitch` (audio rate, the main input), `transpose`, `feedback`, `damping`, `mix` | `in`, `out`; bypass pair; generator; `tailSeconds` | 1.09 (stereo 2.20); pitch ×3.52; `route/comb/pitch` 7.49 |

The oscillator is naive: `waveAt` (line 43) returns the raw shape, and a phase kept across notes starts at
`lanePhase(lane)`, a fraction of a cycle. The filter is a direct-form biquad designed once per 16 frames under a
buffer (`processSampled`, line 204), with key tracking from the voice's `PITCH` fact; it has no denormal flush
("it could change output bits against I0", line 48). The envelope is linear and retriggers from its level. The
LFO's random shape draws from a fixed seed (`RANDOM_SEED`, line 34); its synced rate is cycles per beat. The comb
reads its line with linear interpolation, clamps its frequency to 20 Hz to 8 kHz, and has neither a flush nor a
guard inside its loop. `biquad.ts` is also the EQ's (`eq.node.ts` 3, 28 to 30); four of its exports have no
importer (`designBiquad`, `ringSeconds`, `ringSecondsOf`, `designRingSeconds`).

**What reads the quality.** `NodeSetup.quality` exists (`dsp/types.ts` 216) and no node reads it. The plan writes
`'normal'` (`instrument/plan.ts` 698); so do `engine/tail.ts` 45, `dsp/warm-creates.ts` 27, `dsp/probe.ts` 76,
`tests/harness/cpu-nodes.ts` 295 and `alloc.ts` 1775. `install-match.ts` 65 already compares `setup.quality`, so a
node whose setup's quality changes is rebuilt and every other node is kept. `EngineSettings` is `{ sampleRate }`
(`engine/commands.ts` 18 to 23, "I5 adds the quality"); the host builds it in `app/project-sync.ts` 77 to 80 and the
bounce in `engine/bounce.ts` 177. `diffProject` (`sync/diff-project.ts` 397) compares two projects and never two
settings, so a setting that changes without the project changing sends nothing. No command rebuilds every graph;
a structural difference of a graph sends `track/setPatch`, `track/setFx` or `master/setFx` with its plan
(`diffPatch` 79 to 98).

**The model for a project-wide setting** is the project's tuning: an optional field (`project/types.ts` 222), a
reader and an edit (`project/tuning-settings.ts`, `tuning-edit.ts` 14), a store action that is one undo step
(`state/project-store.ts` 464), a sanitizer that drops an invalid value with a warning
(`persistence/sanitize-tunings.ts` 35), a line in `reference/formats-and-versions.md` (46: read under v16 with no
bump), a command and a dialog (`ui/commands/ui-commands.ts` 91, `dialogs.ts` 9, `CommandHost.tsx` 72,
`ui/tuning/TuningDialog.tsx`), a smoke spec (`tests/browser/workbench/tuning.smoke.spec.ts`). There is no project
settings dialog.

**The bounce and the export.** `BounceOptions` (`bounce.ts` 42 to 57: scope, sample rate, bars, tail, normalize,
bit depth); the export form (`ui/file-menu/export-model.ts` 15 to 24, `optionsOf` 82) and its dialog
(`ExportAudioDialog.tsx`, the *File* fieldset with the sample rate, the bit depth and *Normalize*). Other callers
of the bounce: the library's preview (`app/library.ts` 108) and the golden harness (`tests/harness/references.ts`
187).

**Latency.** `latencySamples` is read by the bypass lines, the scopes and dormancy (`plan.ts` 547, `plan-scopes.ts`
64, `plan-dormancy.ts` 122); no shipped node declares one. An allpass halfband declares 0 (ADR-0011 rule 3).

**The shipped content** (`src/core/examples/`, `project/demo-project.ts`, `patch/default-patch.ts`,
`patch/example-modules.ts`; built with `patchOf`, which throws on an unknown parameter id and on a static value
outside its range, `builder.ts` 183). Oscillators: sine 17, saw 9, square 7, triangle 2 in the examples, 17 more
sines in the quick-add modules. Filters: only lowpass, highpass and bandpass; `gain` never set; `keyTrack` and
`slope` once (`starters.ts` 197); static `resonance` 0.7 to 7, and ten bindings to it from knobs whose ranges run
0.5 to 16 (`drums.ts` 55, 75, 128; `voices.ts` 215; `synths.ts` 57, 117, 182; `starters.ts` 40, 130, 244, 288),
with two module ports on it (`tech-house/modules.ts` 128 to 129). Envelopes: attack from 0.001 s, decay and
release from 0.001 s static and 0.008 s bound. LFOs: four, all sines, two synced, one with its gate wired
(`starters.ts` 220). **No shipped patch has a comb.** `fm` is wired twice, both times fed the modulator times the
note's frequency times an index (`generative/modules.ts` 71 to 87, `starters.ts` 82 to 92).

**What pins these nodes.**

* Their own tests: `oscillator.node.test.ts` (16 tests, bit for bit against a naive reference, the parameter ids at
  88, the inputs at 198), `filter.modes.test.ts` (10, by dB thresholds), `sync.test.ts` (key tracking at 1e-5, the
  comb's period within a thousandth of a cent, reading the private `period`), `derives.test.ts` (the filter, the
  oscillator and the comb bit for bit, reading private fields), `block-mode.test.ts` (the envelope and the LFO
  within 1e-6), `effects-tails.test.ts` (the filter's and the comb's tails, reading `z1` to `z4`),
  `modulation.test.ts` (the LFO's shapes by index), `zipper.test.ts` (a cutoff route below −80 dBFS at the
  multiples of 375 Hz, 143).
* Positions: `audio-rate.test.ts` 55 to 70, `param-table.test.ts`, `executor.test.ts` 65, `plan.test.ts` 132 read
  these nodes' parameters by index; `ui/patcher/property-rows.test.ts` 14 lists the filter's ids;
  `tooltip-text.test.ts` 21 the waveforms.
* Signatures: `assetSignature` (`preset/assets.ts` 57) and `graphShape` (`library/clips.ts` 19) sign each wire's
  port ids, `param:<id>` included, and no value of these nodes. 272 are pinned
  (`library/fixtures/shipped-signatures.json`), with `wire-signatures.test.ts` 131.
* *Randomize*: `patch/fixtures/randomize-seeds.json` holds the exact draws for an oscillator, a filter and an LFO,
  which follow the parameter order, the option counts and the ranges.
* The sanitizer keeps only a definition's own ids, clamps and fills (`persistence/sanitize-patch.ts` 27 to 37): a
  saved `resonance` is dropped and `res` takes its default.
* Docs and pictures: `node-docs.ts` (oscillator 35 to 48, envelope 230 to 242, LFO 243 to 258, filter 261 to 277,
  comb 278 to 291; its test wants an entry per port and parameter); the previews in `ui/patcher/previews/`
  (`oscillator.ts`, `filter.ts` with its own three-mode list and RBJ arithmetic, `envelope.ts`, `lfo.ts`; none for
  the comb).
* The harness: `tests/harness/patches.ts` 39 to 84 (the flagship: three saws, a 24 dB lowpass at `resonance` 2, two
  envelopes, two LFOs, nine routes, one of them `lfo2.uni` on saw 2's detune where a pulse width would be, decision
  196), `references.ts` 60 (`LFO_RANDOM_SHAPE = 4`), `alloc.ts` 505.
* The browser: `pulse/modulation-routes.smoke.spec.ts` binds a knob to `param:resonance`.

**The measuring machinery.** `npm run measure` runs one file at a time by path; no runner filters rows. The node
runner makes a row per registered type (`tests/harness/cpu-nodes.ts` 311 to 381), the modulated-parameter runner a
constant and a moved row per parameter with their ratio (`cpu-modulation.ts`), the presets runner the flagship's
`preset/reference/flagship/per-voice` (11.6 to 11.9 µs in I4b's four runs; 45.8 to 46.6 at four lanes, 91.6 to
93.2 at eight; the baselines' I4b entry does not hold it). The probe takes every registered type, plain and under
a curve, and its extra cases are appended last (`alloc.ts` 2069 to 2161). The golden harness compares in three
modes (`golden.ts`: exact within 1e-6; settled, 28 third-octave bands within 1 dB; stochastic, the average
spectrum within 6 dB, for 33 of the 61 renders); the manifest is `docs/measurements/engine-pi-i4b/references.json`
(`MEASUREMENTS_CAMPAIGN`, `references.ts` 249), retaken by `scripts/engine-harness/render-references.ts`, two sets
compared by `compare-render-sets.ts`. `src/core/spectrum` has an FFT and an STFT with Hann and Blackman-Harris
windows; `analysis/yin.ts` exports `estimatePitch`; the zipper test's Goertzel helpers are local to it
(`zipper.test.ts` 40 to 113), and `secondDifference` is exported only from `use-differential-fixtures.ts` 40.
There is no quality test and no `aa/` folder yet.

**Denormals.** The reverb's tanks flush below 1e-20 (`reverb-tank.ts` 66); the compressor, the follower and the
level meter snap below 1e-300; the Geiger flushes. The filter, the EQ and the comb have none, nor the feedback
filters of the delay and the ping-pong. The machine the PI is measured on is an Apple M3 Pro, where a denormal
costs nothing.

**How hot code must be written** (`dev/gotchas.md`, "Measuring"): a double passed to or returned from a call V8
does not inline is boxed; a helper stops inlining when its caller grows; a buffered branch inside a frame loop
slows every instance; an imported constant read in a loop can stay a heap number. What has held: values in
`Float64Array` elements, the buffered loop in its own method, a helper that fills a caller's array.

## Design

### The kit

Three files under `src/core/dsp/aa/`, and two functions more in `fast-math.ts`. Every helper follows one shape, so
that nothing boxes: it works on a block (it reads and fills typed arrays the caller owns, with a frame count), or
it is a few lines of arithmetic small enough to inline, which the probe then proves; its state is a typed array
the caller made in `create`. None reads a parameter, a context or a node.

* **`blep.ts`**: the correction a band-limited step and a band-limited corner add around a discontinuity at a
  fraction of a frame. A polynomial residual of four points, two frames each side of the edge, so the caller's
  output runs two frames late with the top-end correction (decision 4); the heights and slopes are the caller's, so one helper serves a wrap, a
  pulse's two edges, a sync reset and a triangle's corners, forwards and backwards. A fixed three-tap correction
  for the residual's droop at the top of the band is part of it, so the harmonics stay level; its taps are
  symmetric, so a saw peaks where an ideal band-limited saw does (about 1.11).
* **`adaa.ts`**: first-order antiderivative anti-aliasing for memoryless curves. It holds the antiderivatives
  (`tanh`'s as `log cosh`, written so that it never overflows) and the rule for a difference too small to divide by
  (the curve at the midpoint). I5 builds the one curve the filter's drive needs; a curve is added with its
  antiderivative and its test.
* **`halfband.ts`**: a 2× up and a 2× down, each a pair of allpass chains (polyphase IIR), and an oversampler that
  wraps a core: up, the core at the higher rate, down; two in series for 4×. It rejects at least 70 dB from
  28 kHz at a 48 kHz base rate and holds ±0.1 dB to 20 kHz. Its coefficients come from a design script committed
  under `scripts/engine-harness/`, written out as constants. It reports a latency of 0 and shifts phase near the
  top of the band (ADR-0011 rule 3).
* **`fast-math.ts`** gains `sinTurn` (the sine of a phase in turns; its error under −120 dBFS, so the sine wave
  has no harmonic above that) and `tanPi` (the `tan` the filter's coefficient needs, within a hundredth of a cent
  of cutoff from 20 Hz to 20 kHz at 44.1, 48 and 96 kHz), each with an in-place form as `exp2At` has.

Each helper gets a cost row from a small new runner (`tests/harness/cpu-kit.ts`, rows `kit/<name>`, µs per
128 frames), and is measured there before a node uses it.

### The quality setting

* **In the project**: `quality?: 'draft' | 'normal' | 'high'`, absent meaning `normal`, written only when set, read
  under v16 with no bump, as the tuning is. `setProjectQuality` beside the tuning's edit; a store action, one undo
  step; a sanitizer that drops anything else with a warning.
* **Which nodes read it.** A definition declares `oversampling`, the factor it runs at under `normal` (1 for the
  oscillator and the filter; 2 one day for a ladder). The factor a node runs at: 1 under `draft`, the declared one
  under `normal`, twice it under `high`, at most 4. The compiler writes the project's quality into the setups of
  the definitions that declare it and `'normal'` into every other, so an install after a quality change rebuilds
  only the nodes that read it (`install-match.ts` already compares the field) and keeps the delays, the reverbs
  and their tails.
* **A change** is a difference between two projects, so `diffProject` sees it: it sends a new plan for every graph
  that holds a node declaring `oversampling`, and nothing for the others. The install is I4a's: by identity, in
  slices, under the dip. A rebuilt oscillator restarts its phase and a rebuilt filter its state.
* **The override.** `EngineSettings.quality` is optional and wins over the project's; only the bounce passes it
  (`BounceOptions.quality`, set to `high` by *Export at high quality*). The host passes none. The library's preview
  and the golden harness render at the project's quality.
* **Until a node declares 2**, `draft` and `normal` are the same engine. The model, the file and the engine take
  all three; the dialog offers *Normal* and *High* (decision 6).
* **Oversampled nodes.** The oscillator under `high` runs its core at twice the rate and comes down through the
  halfband; its inputs and its parameter buffers are stepped up by a line between frames. The filter under `high`
  runs its drive and its filter at twice the rate, whatever the drive is set to, so nothing switches path when the
  drive moves.

### The oscillator

| Parameter | Range, default | Notes |
|---|---|---|
| `waveform` | sine, saw, pulse, triangle; sine | Index 2 is relabelled from *square*: a pulse at width 0.5 is the square |
| `pitch`, `detune` | as today | Audio rate |
| `width` | 0.01 to 0.99; 0.5 | Audio rate. The pulse's high part; the other waves ignore it |
| `phase` | 0 to 1; 0 | Where a cycle starts, shown in degrees (I3b's formatter). Read at a start, never ramped |
| `retrigger` | free, note; free | *note*: the phase goes to `phase` at each note start of its voice (the `TRIGGER` fact); outside a voice it is *free* |
| `lofi` | off, on; off | The naive waves, as before I5, at every quality (decision 12) |

Inputs, in ADR-0003's order: `pm` (`phase`: a signal in turns, added to the phase, so 1 is a whole cycle), `fm`
(`value`: a fraction of the frequency the pitch makes, added to it, so 1 doubles it and anything below −1 runs the
wave backwards; decision 10), `sync` (`trigger`: a rise through 0 restarts the cycle, placed between two frames by
a line through them). Output `out`.

* The edges it makes itself are band-limited: the saw's wrap, the pulse's two edges, a sync reset (by the height
  of the jump it makes), the triangle's corners (BLAMP). A frequency below 0 wraps downwards and is corrected the
  same way. The sidebands that `fm` and `pm` make are not band-limited at 1×; `high` is what they have.
* The sine goes through `sinTurn`. A moving pitch converts as today (`exp2At`).
* **Lanes** (X22): a lane starts at `phase` plus its frequency times a time offset of the lane's own (the lane's
  fixed draw times 50 ms, 0 for lane 0), worked out at the first frame it renders after a start, so two
  oscillators of a lane keep their relation at any frequency ratio. `lanePhase` stays the draw.
* The four-point correction makes the output two frames late, in every wave, so a change of wave moves nothing in
  time; *Lo-fi* has no delay. It is not declared as latency: a generator has no input to line up with.
* The constant path and the buffered path stay two methods, as now.

### The filter

| Parameter | Range, default | Notes |
|---|---|---|
| `mode` | the eight, in today's order | Indices kept |
| `cutoff` | 20 Hz to 20 kHz; 2000 | Audio rate, read per frame |
| `res` | 0 to 1; 0.3 | Replaces `resonance`. Q is `0.5 / (1 − res)`: 0.3 is Q 0.71, 0.75 is 2, 0.95 is 10, and 1 self-oscillates |
| `keyTrack`, `gain`, `slope` | as today | |
| `drive` | 0 to 1; 0 | New. 0 is exactly clean; 1 is +36 dB into the curve |

* **One structure for all eight modes**: Simper's trapezoidal state-variable filter with its mixing coefficients
  for the notch, the peak, the shelves and the all-pass; two in a row at 24 dB, on the same coefficients, as now.
  The biquad stays in the EQ only (ADR-0011 rule 5). At rest each mode's response is the biquad's (both are the
  same analog shape through the same transform); the filter step checks it against `designBiquadInto`.
* **Per frame.** Under a buffer on the cutoff, `res`, the gain or the key the coefficient is worked out every
  frame (`tanPi`, one division); without one, once per block. The 16-frame stretch and its lines at 3000 Hz go
  (X8), and the engine's 128-frame table is read whole (X20). A large step of the cutoff no longer thumps: the
  state of this structure is the signal's own level.
* **Self-oscillation.** At `res` 1 the loop's damping is 0 and a saturation inside the loop bounds it, worked out
  from the frame before so that nothing is solved by iteration. Once anything has excited it, it rings on at the
  cutoff, level with the input it had or at about −6 dBFS, whichever is higher; from digital silence it stays
  silent. Its tail then reaches the cap, so it neither sleeps nor goes forward dormant (ADR-0005's `tailSeconds`).
* **Drive.** `tanh(g·x) / g` before the filter, `g` from 0 to 63, so small signals keep their level and `g` near 0
  is the identity; first-order ADAA (ADR-0011 rule 2). At 0 the stage is left out; it joins and leaves over one
  stretch of 16 frames by a crossfade, since ADAA is half a frame late.
* Key tracking reads the voice's pitch as now. The flush of rule 4 is in the state update. `tailSeconds` keeps
  `designRing`, with Q from `res`.
* **The content** is converted in the filter's step, value by value: a static `resonance` Q becomes
  `res = 1 − 0.5 / Q`, and so do the ends of every knob and range bound to it; the ids in wires, module ports and
  knobs follow. The signatures of the graphs that wire it change and are pinned again, with their count in the
  ledger.

### The envelope

Parameters, in this order: `delay` (0 to 4 s; 0), `attack`, `hold` (0 to 4 s; 0), `decay`, `sustain`, `release`
(the four as today), `attackCurve`, `decayCurve`, `releaseCurve` (−1 to 1; 0), `loop` (off, on; off), `velocity`
(0 to 1; 0).

* **A curve per moving segment.** 0 is today's straight line, by today's arithmetic, bit for bit. Above 0 the
  segment moves fast first and slow at its end (the shape of a capacitor), below 0 the other way; at ±1 it has
  covered about 99% of its way after a fifth of its time. A segment still takes its whole time and ends exactly
  on its target, and a retrigger still starts from the level it finds. The step per frame is one multiply and one
  add; the constants of a segment are worked out at the block's start, and under a buffer once per 16 frames
  (ADR-0005 rule 3).
* **Delay and hold** wait at 0 and at 1. **Loop**: while the gate is held, the end of the decay starts the attack
  again from the sustain level (delay left out), so the envelope cycles; the gate's fall releases from wherever it
  is.
* **Velocity**: the output is scaled by `1 − velocity · (1 − v)`, `v` being the voice's velocity fact; outside a
  voice `v` is 1. As key tracking does, it reads a fact where a route would need a wire in every patch.
* Block mode stays bit for bit with the full render. `tailSeconds` is the release, as now.

### The LFO

Parameters, in this order: `shape` (sine, triangle, saw, square, random, **smooth**), `rate`, `sync`, `depth` (as
today), `phase` (0 to 1; 0), `fade` (0 to 10 s; 0), `retrigger` (note, free, one shot; note), `seed` (whole
numbers; 1), `voices` (differ, same; same).

* `retrigger` says what a rise on the `gate` input does: *note* restarts the cycle (today's behaviour, and nothing
  when the gate is unwired); *free* ignores it; *one shot* restarts, runs one cycle and holds its last value. A
  restart goes to `phase` and starts the fade.
* `fade` scales the output from 0 to its depth over its time after a restart, a reset or the node's creation.
* *smooth* draws one value a cycle, as *random* does, and moves between them on a smooth curve.
* `seed` and `voices` are the Random node's (`voicesParam`): with *same* and seed 1 the sequence is today's, in
  every voice; *differ* mixes in the voice's salt (ADR-0012 rule 1).
* A synced rate stays cycles per beat. An LFO is not locked to the transport's position; that goes to the backlog.
* The sine stays `Math.sin`, so every default LFO renders bit for bit as today; block mode stays bit for bit with
  the full render.

### What *bar* means

A synced division is a note value: 1/1 is four beats whatever a project's time signature will be (G7). The
delay's and the ping-pong's `1 bar`, `2 bars` and `4 bars`, with their dotted and triplet forms, are relabelled
`1/1`, `2/1` and `4/1`; no index moves and nothing in the engine changes. The LFO's words say "once in four beats"
where they said "once a bar".

### The comb

Parameters, in this order: `pitch`, `transpose`, `feedback`, `damping`, `mix` (as today), `position` (0 to 1; 0).
(`dispersion`, between `mix` and `position`, was cut in step 9: the owner's call above the decisions table.)

* **In tune.** The line is read with third-order interpolation and the loop's own delay (its lowpass) is taken off
  the period, so the note it rings at is the one asked for, within ±3 cents from 30 Hz to 4 kHz.
* **Position** is where the string is struck: a feed-forward comb on what enters the loop, which thins every partial
  with a node there; at 0 it is out.
* **A pitch change glides** (X26): the period moves to its new value on three one-pole smoothers in a row, 99% of the
  way in 7.6 ms (5 ms until step 9's review), so the read never jumps and never leaves the range of the targets it was given.
* Rule 4's flush and guard are in the loop. `tailSeconds` is today's.

### Denormals

A feedback state that falls below 1e-20 is set to 0, at a block's end where the state lives in locals and in the
loop where it is a line's filter. The filter and the comb get it in their own steps; the EQ, the delay's and the
ping-pong's loop filters in step 10. The cost is measured here, where it should be nothing; the measurement on an
Intel machine, where denormals cost, stays open (decision 24).

### Tables a node owns (EG25)

Written into ADR-0011 by the last step, not built: a node's factory tables are made by its `create` and kept in a
cache of its type, keyed by the sample rate; `warmNodeCreates` fills the cache when the engine starts, so no build
on the audio thread ever makes one; `buildUnits` declares what is left. A user's table comes through the sample
bank, a WAV of N times 2048 frames. The mipmap builder is written with the first node that has a table.

### Goldens, and listening

The sound changes on purpose in three steps: the oscillator's (every render with a saw, a pulse or a triangle),
the filter's (every render with a moved cutoff) and the conversion of the content's FM in the oscillator's step.
The envelope's and the LFO's steps change no render, and the comb is in no shipped patch.

* After each step that moves renders, `compare-render-sets.ts` lists every render against the set before, with its
  largest difference and its settled or stochastic verdict; `review-dsp` reads the list against what the step
  should have changed; then the working set is retaken at the step's commit, so the next step is checked exactly.
  The set lives in `docs/measurements/engine-pi-i5/` from the first retake.
* The owner listens twice (decision 26): after step 6, the oscillator and the filter together, and before the
  landing. Each time a page in the campaign folder lists the pairs to play (I4b's render and the new one, as
  files) and what to listen for: at least the six Starters, the busiest scene of each example and the ten renders
  that moved most. I4b's set stays on disk for it.

### The UI (coarse proposal)

*Sound quality…* in the File menu under *Project tuning…*, a small dialog with *Normal* and *High* and a line on
what each costs; *Export at high quality* as a checkbox in the export dialog's *File* group, off by default. The
new parameters appear as rows by the registry, `phase` in degrees. The oscillator's picture draws the pulse at its
width, the envelope's its delay, hold and curves, the filter's all eight modes from the node's own arithmetic, the
LFO's its phase and the smooth shape. Refined in the review after the PI.

### Risks, and what happens then

| Risk | What the plan does |
|---|---|
| The four-point correction misses 50 dB at C7, or its top end is uneven | The oscillator's step stops with the figures; the owner chooses between a lower floor and an oscillator that runs at 2× under `normal` |
| The filter's bounded self-oscillation is not stable or not in tune after two rework rounds | `res` tops out at Q 50 without self-oscillation, the tuning is measured on the ring, and the owner is told; the step is not patched a third time (the rule for a mechanism that keeps failing: an analysis first) |
| The filter per frame costs far more than 1.2× under a moving cutoff | Recorded, not a gate (decision 17); over 2× the step tries the coefficient at every fourth frame with a line between, and reports both |
| The flagship passes 40 µs | The cost pass of step 10; if it still does, the owner chooses between the budget and what the nodes do |
| A helper boxes or stops inlining inside a node | Each helper is measured alone first, then every node is in the probe plain, under a curve and wired |

## Steps

Each step is a commit; `npm run typecheck`, the unit suite, the link check and `npm run golden` run before each.
Steps 1 to 4 and 7 to 9 leave every reference render exact. Steps 5, 6 and 10 move renders and end with the list
and the retake described under "Goldens, and listening". Each node's step rewrites its `node-docs.ts` entry and
keeps its preview drawing; every ADR sentence a decision row names is edited by the step that builds it. Steps 2
and 3 can run side by side, and so can 7, 8 and 9, each in a worktree: they share no file but the registry's
tests.

Nothing is cut until the owner says so (decision 1), and the work is ordered so that a cut stays cheap. Where 7,
8 and 9 do not run side by side they run in that order, the comb last. Inside step 8 *one shot* and *fade* are
built last, and inside step 9 `dispersion` and `position` are, each after the rest of its step passes its check,
so leaving one out takes nothing else with it. At every stop for the owner the coordinator says where the run
stands (steps done, days taken, rework rounds) and, when it sees one due, recommends a cut.

1. **The measures, and the figures before.** `tests/harness/quality.ts`: the aliasing figure (65536 frames after a
   settle, a Blackman-Harris window, the strongest component off the harmonic grid between 20 Hz and 16 kHz
   against the fundamental, and the same over the whole band), the worst frame of it under a sweep, the harmonic
   levels against the ideal wave's, a tone's frequency in cents, the level at a frequency (the zipper test's
   Goertzel, moved here and imported back). `tests/quality/` with one file per node, in `npm test`. The kit's cost
   runner with no rows yet. The flagship's per-voice figures put into the baselines. Nothing under `src/` changes
   but that import.
   *Check:* the measures agree with a sine, a naive saw and a saw built from its harmonics to within 0.5 dB and
   0.1 cent; today's oscillator and filter measured and written to
   `docs/measurements/engine-pi-i5/README.md` (the naive saw at C7, the pulse, the triangle; the filter's lines at
   the multiples of 375 and 3000 Hz, its thump); golden exact; the zipper test unchanged in what it asserts.
2. **The kit: the band-limited edges, the sine and the tan.** `aa/blep.ts`, `sinTurn`, `tanPi`, as the Design says.
   *Check:* a saw, a pulse and a triangle built in the test from the helper alone: aliasing at C7 at least 50 dB
   down between 20 Hz and 16 kHz, the harmonics of a 110 Hz saw within ±1 dB of 1/k up to 10 kHz and no more than
   3 dB down at 16 kHz; an edge at any fraction of a frame, forwards and backwards, and two edges in one frame;
   `sinTurn` and `tanPi` within their bounds over their whole ranges, each bit for bit its in-place form; rows
   `kit/blep-saw`, `kit/sin-turn`, `kit/tan-pi`; the probe's cases for them at 0 bytes; golden exact.
3. **The kit: ADAA and the halfband.** `aa/adaa.ts` with the `tanh` curve, `aa/halfband.ts` with the pair, the
   oversampler and the design script.
   *Check:* a 5003 Hz sine at +18 dB through the curve: the aliasing figure at least 7 dB better than plain `tanh` at 1×
   and at least 20 dB better through the 2× oversampler (against plain `tanh` at 1×),
   both written down; finite for inputs up to 1e6 and for two equal frames; the halfband's rejection at least
   70 dB from 28 kHz and its passband within ±0.1 dB to 20 kHz, at 44.1 and 48 kHz; a 1 kHz sine up and down
   within 0.01 dB; 4× by two in series; a reset leaves no state; the script reproduces the constants; rows
   `kit/adaa-tanh`, `kit/halfband-2x`, `kit/halfband-4x`; 0 bytes; golden exact.
4. **The quality setting, model to setup.** The project's field, its edit, store action and sanitizer; the format
   line; `NodeDefinition.oversampling` and the factor's rule; the compiler's setups; `diffProject`'s replace of the
   graphs that hold such a node; `EngineSettings.quality` and `BounceOptions.quality`; ADR-0005's table gains
   `oversampling` and ADR-0011 rule 3 the sentence on which nodes are rebuilt. No node declares it yet; a test
   node does. No UI.
   *Check:* a project with and without the field saves and loads as it is, and an invalid value is dropped with a
   warning; with a test node that declares `oversampling`, a quality change sends a plan for its graph and for no
   other, the install rebuilds that node and keeps a delay beside it with its tail (a counter and the tail's
   samples), and a held note sounds on under the dip; the node's setup reads `draft`, `normal` and `high`, and its
   factor 1, 1, 2 for a declared 1 and 1, 2, 4 for a declared 2; every other node's setup reads `normal` at every
   quality; the bounce with `quality: 'high'` renders the test node at 2× from a project stored at `normal`; one
   undo step; the 272 signatures hold; golden exact.
5. **The oscillator.** The Design's parameters, ports and behaviour, 2× under `high`; `oversampling: 1`; the
   lanes' time offset; the two FM patches of the content rewired to the new `fm` (the multiply by the note's
   frequency goes, the index stays); the flagship's saw 2 becomes a pulse with `lfo2.uni` on its width; its tests
   rewritten against the Design (the bit-for-bit reference stays for *Lo-fi*), the positions and lists the
   Inventory names updated, the randomize fixture retaken; ADR-0003's lines on `fm`, `pm` and `sync`, ADR-0014's
   row.
   *Check:* at `normal`, the saw at C7, the pulse at 2000.5 Hz with its width swept from 0.2 to 0.8, the triangle at C7
   and a saw hard-synced at ratios 1.5 and 2.7: aliasing at least 50 dB down between 20 Hz and 16 kHz at 48 kHz, each
   figure and its whole-band twin written down, the widths 0.1 and 0.9 and the rate 44.1 kHz written down and held 3 dB
   under what they measure; at `high` at least 70 dB; the harmonics of a 110 Hz saw within ±1 dB to
   10 kHz; the sine's harmonics under −120 dBFS; the pitch within 0.01 cent from C0 to C8; `fm` at 1 doubles the
   frequency on every note and through 0 runs backwards and stays finite, the sine and *Lo-fi* within ±1 and the
   corrected waves within their forward peak; `pm` of 1 turn is one cycle; a sync at a
   fraction of a frame lands there; *note* restarts at `phase` on a note start and *free* runs on; *Lo-fi* is the
   old oscillator bit for bit; two oscillators of a lane at a 2:1 ratio start in the same relation in every lane;
   the two FM patches within 1 dB of their renders before in every band; `node/oscillator` and its curve, route,
   `pm`, `sync` and `high` rows recorded, the plain row at most 2.5 µs; 0 bytes in the probe, plain, curved,
   wired and at `high`; the list of moved renders, reviewed; the working set retaken.
6. **The filter.** The Design's filter; `oversampling: 1`; the content's `resonance` converted; the signatures
   pinned again; its tests rewritten (the modes' file keeps its thresholds; `derives.test.ts` and
   `effects-tails.test.ts` read no private field of it any more); the smoke spec's `param:res`; ADR-0014's row and
   its rule 2's example, ADR-0011 rule 5.
   *Check:* every mode's response at 31 frequencies within 0.1 dB of the biquad's design at the same cutoff, Q and
   gain (the shelves within 0.5 dB, listed); a cutoff swept ±4 octaves at 0.5 Hz: every multiple of 375 Hz and of
   3000 Hz under −80 dBFS; the random-notes probe of X8: the output's peak at most 1.1 times the input's; an
   audio-rate cutoff (a 5 kHz sine, ±4 octaves, `res` 0.9) stays finite and under +12 dBFS; at `res` 1 after one
   impulse, a tone within ±5 cents of the cutoff at 100 Hz, 440 Hz, 1 kHz, 4 kHz and 8 kHz, between −12 and
   0 dBFS, finite for an input of +24 dBFS, silent from silence; the drive: a 5003 Hz sine at drive 1, the aliasing
   figure written down at `normal` and at least 20 dB better at `high`; drive moved from 0 to 0.2 and back on the
   110 Hz sine at −20 dBFS keeps the largest second difference under −60 dBFS; at drive 0 the output is the
   filter's alone, bit for bit; key tracking as its tests have it; the tail's tests pass, and a filter at `res` 1
   never sleeps; `node/filter` at most 1.0 µs, its cutoff rows and ratios recorded; 0 bytes; the list of moved
   renders, reviewed; the working set retaken. **Then the owner's first listening check.**
7. **The envelope.** The Design's envelope; ADR-0014's row.
   *Check:* with its defaults every reference render is exact, and block mode is bit for bit the full render at
   128, 100, 7 and mixed blocks, curves, delay, hold and loop included; each segment ends on its target at its
   time within one frame, at curves −1, 0 and 1; a retrigger in every stage starts from the level it finds (the
   largest step under −60 dBFS on a 1 kHz carrier); a loop cycles while the gate is held and releases at its fall;
   velocity 1 at a note of velocity 0.5 gives half the level, and outside a voice the level is whole; a curve under
   a buffer within 1e-4 of the same curve set; `node/envelope` at most 0.35 µs; 0 bytes.
8. **The LFO, and the words for a bar.** The Design's LFO; the delay's and the ping-pong's labels; BACKLOG G7's
   paragraph; the transport lock as a backlog item.
   *Check:* with its defaults every reference render is exact and block mode is bit for bit; `LFO_RANDOM_SHAPE`
   still 4; *note*, *free* and *one shot* on a gate; a restart at `phase`; the fade's level at a quarter, a half
   and the whole of its time; *smooth* has no step larger than a sine's at its rate and repeats for a seed; two
   voices differ under *differ* and agree under *same*; a render repeats (ADR-0012); the delay's division indices
   and seconds unchanged, three labels changed; `node/lfo` at most 2.8 µs; 0 bytes.
9. **The comb.** The Design's comb.
   *Check:* the pitch within ±3 cents at 30 Hz, 110 Hz, 440 Hz, 1760 Hz and 4 kHz, at damping 0, 0.5 and 0.9,
   wherever the ring loses under 12 dB a cycle (so not at 4 kHz and 0.9; the owner, 2026-12-17); an octave of pitch
   change leaves the first echo under −60 dBFS (−39.9 before); position at 0.5 takes the even partials down by 20
   dB; a NaN frame leaves a finite loop; random modulation of every parameter at feedback ±0.995 grows no ring; with
   `position` at 0 the tail's tests pass; `node/comb` at most 1.6 µs; 0 bytes; golden exact.
   (The dispersion clauses were cut with `dispersion`, the owner's call of 2026-12-09.)
10. **Denormals, and the cost pass.** The flush in the EQ and in the delay's and the ping-pong's loop filters; the
    harness, the modulated-parameter runner and the probe in full, twice, against I4b's code in the same session;
    what the five nodes cost sorted in the ledger, and what can be had back taken where it is plain.
    *Check:* the renders the flush moves differ by less than −200 dBFS and are listed; a filter, a comb and an EQ
    fed one impulse and then silence hold no value under 1e-20 after ten seconds; the flagship at one lane at or
    under 40 µs at `normal`, its figure at `high` recorded; no node row but the five's moves by more than 10%; the
    scenes' and presets' rises listed with the node that causes each; the modulated-parameter rows of the five
    before and after; the working set retaken.
11. **The UI rows.** The *Sound quality…* command and dialog; the export dialog's checkbox and `optionsOf`; the
    four previews as the proposal says; the tooltips and row tests the Inventory names.
    *Check:* the dialog's choice is stored, undone in one step and kept across a reload; the checkbox reaches the
    bounce as `quality: 'high'`; a preview for each new parameter's ends; the smoke groups *pulse*, *workbench* and
    *timeline*, with a new spec for the dialog.
12. **Docs, baselines, the last listen.** `architecture/` in the present tense for the five nodes, the kit and the
    quality setting; `reference/limits.md` (the oscillators' line goes; what FM at 1×, a self-oscillating filter
    and a quality change give up); `reference/baselines.md` and the campaign's README; `dev/common-changes.md` (a
    new oscillator, filter or shaper has a quality test) and `dev/verification.md` (the quality tests, the kit's
    runner); EG25's paragraph in ADR-0011; ADR-0011's Consequences on the mipmap builder; BACKLOG (X4, X8, X20,
    X22's lanes item, X26 and X29 as they stand; the Intel measurement; the LFO's transport lock; the mipmap
    builder with the wavetable node); STATUS; I6's outline brought up to date (the parameters its rebuild may now
    use); the worklet's `steady` runs. The math node's `smooth` flushes its state under 1e-20; the CPU harness gains
    `node/oscillator/saw` and `node/oscillator/pulse` rows (the owner's calls after step 10).
    *Check:* every suite, every smoke group, the audio specs, the link check; the plan's Verification; **the
    owner's second listening check**, then `render-references.ts --verify` against the last set.
13. **Five faults the review found.** Added by the owner on 2026-12-18 from
    [the review before the landing](../../active/REPORT-pi-review-2026-12.md) (its faults 1, 2, 4 and 5, and listening row 33), so
    that the second listening check hears them fixed. Fault 3 (a pitched sample aliases) is not in this step. Five parts
    that share no code, built side by side:
    * **Four spare voices.** `SPARE_VOICES` is 4 (it was 2), so a chord of up to four notes on a full pool fades every
      voice it steals. ADR-0007 rule 4 says four, and rule 5 and `limits.md` count the spares' copies. *Check:* the
      review's probe as a test: sine chords of three and of four notes, 8 voices, a 2 s release; the largest second
      difference at a chord change is under −35 dBFS for both (the review read −45.7 and −38.0 with four spares, −6.9
      and −1.5 with two). The build of 16 voices × 8 lanes and of 8 × 1 is measured before and after. The reference
      renders that move are listed (`compare-render-sets.ts`; the review expects the Factory's *organ stab* only) and
      the working set is retaken.
    * **Mute and solo fade.** A track that stops or starts being heard (its mute, another track's solo, its group's)
      fades over 5 ms on its strip, and so do its sends to the return tracks it is blocked from, as a switch's
      crossfade does. A project loaded or a render started with a track muted has no fade: the track is silent from
      the first frame. The meter follows the faded signal. *Check:* a sine at 0.8 muted and unmuted in the middle of
      a block: the largest step between two frames is under 0.01 (it is 0.79 today), the track is exactly silent
      from 5 ms after the mute, and the same for a solo on another track and for a send; the group bus tests that
      read the level right after a mute read it after the fade. 0 bytes in the allocation probe's mute row.
    * **The reverb's predelay glides.** A held predelay is read at whole frames as today, so no render moves. A
      moved one glides to the new value and reads between frames on the way, as the comb's period does; it lands on
      the whole frame. *Check:* the review's probe as a test: a 220 Hz sine through the reverb while the predelay goes
      from 10 to 50 ms over half a second; the energy above 4 kHz is within 3 dB of a held predelay's (today 41 dB
      over it). The same render cut into blocks of 1, 16, 128 and uneven sizes agrees within ADR-0012 rule 3's
      tolerance. Golden exact.
    * **A preset stores its own voice settings.** `saveProjectPreset` reuses a stored copy only when everything the
      preset's values do not restore is equal (the voice mode, the priority, the glide, the routes' depths, and what
      else the engineer finds); otherwise it stores a new copy under the same signature. The signature does not
      change, so a preset is still recalled after a change of glide or mode (I3b's decision 11 and its test). No
      format change. *Check:* preset A saved mono with a glide and preset B saved poly without, of the same patch:
      B inserted from the library is poly with no glide and has its own route depths; A is still mono with a glide;
      two presets that differ only in values still share one copy. I6's outline no longer has its version bump sign
      the voice settings.
    * **A restart under a fade does not click.** On an LFO with `fade` above 0, a restart carries the difference
      between the last output and the first new one and takes it to 0 over 5 ms, on `out` and on `uni`, so neither
      steps. With `fade` 0 a restart is as today. This replaces the owner's call of 2026-12-07 (the level drops to 0
      at once). *Check:* listening row 33's render (a 233 Hz sine, a 4 Hz tremolo, a restart every 0.75 s, `fade`
      0.3 s): the largest step at a restart is under 0.01 (0.25 today); the fade still reaches `depth` exactly; a
      block-mode render (`hop` above 1) moves the carry on by the frames it stands for. Golden exact.

    Then the listening page: row 33 becomes a pair (the click, and without it), and rows 46 to 49 are added (a
    four-note chord on a full pool, a mute, a solo, a predelay sweep), each with the file from before this step.
    *Check:* every suite, golden against the retaken set, every smoke group, the audio specs, the allocation probe
    (every row at its figure before, the new rows 0), the link check; then step 12's last line: **the owner's second
    listening check**, and `render-references.ts --verify`.

## Behavior changes

Saws, pulses and triangles no longer alias: a high note is clean where it rang with tones below it, and the very
top of a bright wave is a little softer than the naive one's. *Square* is called *pulse* and has a width. An
oscillator can restart at each note, and has `pm` and `sync` inputs; `fm` is a fraction of the note's frequency,
not Hz, so an FM sound keeps its colour across the keyboard and a patch that fed it Hz must drop its multiply. The
filter follows a fast cutoff smoothly and does not thump on a jump; its resonance is a knob from 0 to 1 that
whistles at the top, and a saved `resonance` falls back to the default; it has a drive. An envelope has a delay, a
hold, curves, a loop and a velocity amount, and sounds as before until they are set. An LFO has a phase, a
fade-in, a smooth random shape, a one-shot mode and a seed. The comb is in tune at high notes, bends to a new
pitch where it clicked, and has a pick position. A project has a sound quality, and an export can be
made at the high one; changing it while playing dips the sound for 10 ms and restarts the oscillators' and the
filters' state. `1 bar` in a delay's list reads `1/1`. Nothing in the shipped content uses a new parameter; I6's
rebuild does.

From step 13: a chord of up to four notes played on a full pool no longer clicks (the Factory's *organ stab* did,
four times); a fifth note stolen in the same chord is still cut. Muting, unmuting and soloing a track fade over
5 ms. Moving the reverb's predelay bends the pitch where it crackled; a jump of it is a swoop of about 0.3 s where it
was one click. A preset saved in a project from a patch that already has one keeps its own voice mode, priority, glide
and route depths; a sound saved to the library with its presets, and a preset added to a linked sound, still give
every preset the sound's (BACKLOG L10, a format decision). An LFO with a fade no longer clicks when a note restarts it.

## Verification

* The exit criteria above, by the quality tests in `npm test`.
* The harness after step 10 against I4b's code in one session: the flagship at or under 40 µs; no node row but the
  five's more than 10% slower; every rise of a scene or a preset named by its node in the ledger; the
  modulated-parameter rows of the five listed.
* The allocation probe: every scene at I4b's figures or below, every new row at 0.
* Golden: exact against the working set of the step before, at every step; the lists of moved renders of steps 5,
  6 and 10 in the campaign folder.
* The two listening checks, each with its page of pairs: the first with the owner's notes, the second answered by
  measurement ([the results](../../measurements/engine-pi-i5/listening-2-measured.md)), with the owner's word on what the
  measures left to a person.
* The worklet trace: five `steady` runs, the first callback under 2.127 ms (read by hand, P7).
* Every smoke group and the audio specs before the last commit.
* Step 13's five checks, each a test in `npm test`, and its list of moved renders in the campaign folder.
* Not verified: denormals on an Intel machine; the worklet on another machine and in Firefox and Safari; the
  sound of `high` against `normal` beyond the tests' figures; the new parameters in a shipped patch (I6).

## Decisions to sign off

Signed off on 2026-12-04, every row as recommended; row 1 with the owner's addition, written into the row.
After step 1's review the owner changed three checks (2026-12-04): the test tones that divide 48 kHz move off it,
since the aliasing figure cannot see a fold that lands on a harmonic (the pulse of decision 3 and step 5 at 2000.5 Hz
in place of 2 kHz, step 3's tone at 5003 Hz in place of 5 kHz, and so step 6's drive tone); and step 6's random-notes
probe holds the output's peak to at most 1.1 times the input's, since a correct trapezoidal filter overshoots by about
3% on it.
After steps 2 and 3's review the owner made four more calls (2026-12-05): first-order ADAA is kept, about 10 dB
better than plain `tanh` at 1× and about 37 dB through 2×, where the plan had asked 20 dB at 1× (second-order ADAA
is BACKLOG X32); a pulse is held to 50 dB at widths 0.2 to 0.8, the thin widths (about −41 dB at 0.1) recorded and
ratcheted (X33); the floors hold at 48 kHz, 44.1 kHz recorded and ratcheted (the saw at C7 reads −49.0 there); and
the edge correction's top-end taps are symmetric, two frames late, so its peaks are the ideal saw's (1.11, against
1.26 for the one-frame taps).
When step 5 stopped at the risk table's first row the owner made two more calls (2026-12-05): hard sync is recorded
and ratcheted (at *Normal* −43.3 dB in band at ratio 2.7 and C7, −49.0 at ratio 1.5 and 2000.5 Hz, the same within
0.3 dB as an exact synced saw built in the test; BACKLOG X34; the tripwire is the listening check after step 6), so
decision 3's 50 dB holds for the saw, the triangle and the pulse at widths 0.2 to 0.8; and the pinned signatures of
the two FM graphs step 5 rewires are retaken, every other one held.
After step 5's review the owner made four more (2026-12-05): the two FM patches are accepted outside 1 dB with
their causes recorded (the *FM bell* 1.2 dB in one band at the strike, its modulator two frames behind its index
envelope; *Drops* 1.3 dB, its `fm` now a share of the bent frequency, decision 10's meaning, so the depth bends with
the pitch); the corrected waves' higher peaks at *High* (a saw 1.42 against 1.11 at *Normal*, the halfband's phase;
the harmonic levels are right) are recorded (BACKLOG X35); step 5's check on `fm` through 0 reads each wave against
its own forward peak, the sine and *Lo-fi* against ±1; and *Randomize* leaves `lofi` alone.
After step 6's review the owner made four more (2026-12-05): at `res` 1 the lowpass, the highpass and the bandpass
self-oscillate (the bandpass at the lowpass's level), while the notch, the peak, the all-pass and the shelves stop at
Q 50 (decision 15 holds for the three; for the other five their response is the input's shape, and a free tone there
read +17 dBFS on a shelf); the drive stays as decision 16 has it, small signals at their level (at drive 1 a full-scale
sine comes out 33 dB down; the listening page carries a drive pair as the tripwire); step 6's drive check holds 20 dB at
step 3's level, a −18 dBFS sine (+18 dB into the curve), and the louder figures are written down and ratcheted (19.3 dB
at −12 dBFS, 16.3 at 0 dBFS); and *Randomize* leaves `drive` alone and draws `res` no higher than 0.95 (Q 10).
After step 6's first rework the owner made three more (2026-12-06): above `res` 0.95 the bandpass rises smoothly
into its self-oscillation, about 4 dB per 0.01 of `res` with no step at 0.95, so the check's 0.1 dB holds the bandpass
up to 0.95 and the rise is recorded; the bound in the loop above 0.95 (its intermodulation on two tones at 0.98, a
24 dB sweep that grows quieter as `res` rises, a scoop in pitch as the ring starts) goes to an analysis first, and the
step's last rework round is built from it (the rule for a mechanism whose fixes keep finding problems); and
*Randomize*'s cap of 0.95 reaches through a knob bound to `res`.
After that analysis (a bound that only takes back what `res` adds over 0.95: over a ceiling of the input's level or
−6 dBFS the loop slides back towards Q 10 and never past it; at `res` 1 a ring under its target grows by a gain on the
loop's state, so its pitch is exact) the owner made three more (2026-12-06): above 0.95 the filter is never quieter
than at 0.95, in place of "pulled down to the input's level" (a loud input with a partial at the cutoff sounds as at
0.95 until it decays; the ring left after the input stops is level with it or about −6 dBFS, as decision 15 says); at
24 dB only the second section is bounded and goes on to self-oscillation, the first staying at Q 10 over 0.95 (two
bounded sections read +14 dBFS); and about −30 dBc of intermodulation on a loud chord at 0.98 is kept as character
(none under about −30 dBFS a tone).
After the first listening check (all fine, no notes) and step 7's review the owner made two more calls (2026-12-07):
*Randomize* leaves the envelope's `delay`, `hold` and `loop` alone and draws its curves and `velocity`; and a curve's
knob maps to its time constants by c·|c|, the strong shapes at the ends of its travel.
After step 8's review the owner made four more (2026-12-07): *Randomize* draws the LFO's `phase` and `seed` and leaves
`fade`, `retrigger` and `voices` alone; a restart with a fade set drops the level to 0 and fades in, as the Design says
(a one-frame drop on a retriggered LFO's `uni` driving a gain is the I6 listening's tripwire); creation and a reset start a
one-shot cycle, the gate wired or not; and the option is spelled `one-shot`, as the sampler's is, where the Design writes
*one shot*.
After step 9's two review rounds the owner made two more calls (2026-12-08 and 2026-12-09): the comb is tuned to where its
ring is heard (its pole), not only to where its loop turns by one cycle, since a damped high note rang 3.54 cents flat at
4 kHz and damping 0.5, so moving `feedback` retunes it too; and, after an analysis
([REPORT-i5-comb-dispersion](REPORT-i5-comb-dispersion.md): any allpass in this loop lets a moving pitch, damping or
dispersion grow the ring without bound, and no cheap form keeps the click check), `dispersion` is cut from I5 (decision 1's
first cut), `position` stays, and a test that drives the comb with random modulation and fails if a ring grows is kept as a
quality test. A stiff string goes to the modal or string node (the flagship report's N10 and N11), which passes that test
first. On 2026-12-17 the owner amended the step's pitch check to rings that lose under 12 dB a cycle: at 4 kHz and damping
0.9 the ring loses 18 to 29 dB a cycle and is gone in two or three, a click with no pitch to hear (the second listening
check is the tripwire).
After step 10 the owner left four calls to the orchestrator (2026-12-17): a saw or pulse started from rest, whose first
edge is not corrected (a first peak of 1.22), goes to the backlog (X38), since fixing it moves renders after the first
listen; the math node's `smooth` gains the flush in step 12, which keeps the Goal's "every node" (the follower already
snaps below 1e-300); ADR-0005 rule 4 now allows a delay line's flush at the end of a block, as step 10 built it; and the
CPU harness gains `node/oscillator/saw` and `node/oscillator/pulse` rows in step 12, so the band-limited edges' cost shows
in the node rows and not only in the presets.
The same day, after a third review round found a third case in the glide's cubic, the owner chose to replace it with three
one-pole smoothers in a row ([REPORT-i5-comb-glide](REPORT-i5-comb-glide.md)); after its review, 99% of the way in 7.6 ms
rather than 5, at rest by about 23, since at 5 ms a downward jump of an octave read the line backwards fast enough to burst in
the high band (−37.9 dBFS above 8 kHz, against −63.9 for the cubic and −74.2 at 7.6 ms).
After step 11 the owner made two more (2026-12-17): a phase is shown in degrees by default, as the Design says (I3b's
default was turns; a browser that chose a unit keeps it); and the library's preview renders at the open project's quality,
reading decision 8's "the project's quality" as the project being worked on, not the preview's own.
After a review of the PI before the landing ([the report](../../active/REPORT-pi-review-2026-12.md)) the owner added step 13
(2026-12-18): four spare voices, which changes ADR-0007 rule 4; a fade on mute and solo; a gliding predelay; a preset
that keeps its own voice settings, the signature left as it is (the report's decision 3); and a restart under an LFO's
fade without a click, which replaces the call of 2026-12-07 on it. The sampler's aliasing waits for the merge.
The same day, from step 13's review, the owner approved an optional `silenced()` on ADR-0005's node interface: the
executor calls it on every node of a voice that starts a note from silence, and the LFO, the only node that has it, then
leaves from nothing; without it a restart's crossfade opened a reused voice's note with a burst.
Also on 2026-12-18 the owner asked that the second listening check be answered by measurement as far as measurement
honestly goes, and ruled on what it left: row 50's later stretch, where the organ's free-running voices beat
differently because its notes land on other voices, is the same sound (and row 8's storm with it, the planner's
reading of that rule: two takes of the same interfering grains); row 42's notch at *High* is fixed before the
release, the call left to the planner ([I6](../../active/PLAN-engine-pi-i6-release.md), step 11).
Rows 9, 10, 11, 14, 18 and 21 fix parameter ids, units and option lists that format v16 ships
with, and row 7 a field of the project file: after the merge they change only by a migration. Each row that
changes a sentence of an ADR names it, and the step that builds it edits it. Written into the Design without a
row: the helpers' block shape; the halfband's figures; inputs stepped up by a line under `high`; the lanes' time
offset of 50 ms; the oscillator's two frames of delay, undeclared; the drive stage joining by a crossfade;
`res`' default of 0.3; the content's conversion in the filter's step; the comb's glide (5 ms, 7.6 ms since step 9's review).

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | What I5 drops, and who says so | Nothing is cut until the owner says so (the owner, 2026-12-04). The work is ordered as if a cut could come (the Steps' second paragraph), and the coordinator reminds the owner to keep to the core and recommends a cut when it sees one due. The order of a cut: the comb's dispersion and pick position (its tuning, glide and flush stay); the LFO's one shot and fade; then the comb's step whole. Never the kit, the quality setting, the oscillator, the filter, the envelope or the quality tests: the flagship's first voice needs all of them | The outline's: the comb and all the LFO's extras together; or the coordinator cutting by the order on its own |
| 2 | The mipmap builder | Out of I5, into the plan of the wavetable oscillator, the first node with a table; ADR-0011 rule 1 keeps its rule and its Consequences say where the builder is written; EG25's design is written down here. No I5 node would use it, so nothing here could show that its shape is right | Built now with tests against an FFT: about a step, and a guess at what the wavetable node will want |
| 3 | How clean an oscillator must be at *Normal* | The strongest component off the harmonic grid between 20 Hz and 16 kHz, at least 50 dB under the fundamental, for the saw and the triangle at C7, the pulse at 2000.5 Hz under a width sweep and hard sync; the whole band measured and written down without a floor (what folds back just under 24 kHz is not heard); 70 dB at *High*; harmonics within ±1 dB to 10 kHz. Each test's threshold is set 3 dB under what was measured and never under the floor. ADR-0011 rule 4 gains the band and the floors | Every component up to Nyquist at 50 dB: no correction at 1× reaches it at C7, so every oscillator would run at 2×, about twice its cost |
| 4 | The edge correction | Four points with a fixed correction for its top end, two frames late (one frame until step 2's review; the owner, 2026-12-05). By its arithmetic it reaches about 55 dB at C7 where two points reach about 41; step 2 measures both | Two points, no delay: cheaper, and under the floor at C7 |
| 5 | What oversamples | The oscillator and the filter declare 1: *Normal* runs them at 1×, *High* at 2× (the filter whole, drive and filter). The envelope, the LFO and the comb declare nothing and never change with the quality. ADR-0011 rule 3 lists them | The filter's drive alone at 2×: a path that switches when the drive leaves 0 |
| 6 | *Draft* | Valid in the file and the engine; the same as *Normal* until a node declares 2 (the ladder); the dialog offers *Normal* and *High* until then | Three choices now, one of which does nothing |
| 7 | Where the quality lives, and what a change rebuilds | `project.quality`, optional, absent is `normal`, no bump; only definitions that declare `oversampling` get it in their setup, so a change rebuilds those nodes and keeps every delay, reverb and tail; `EngineSettings.quality` is the bounce's override. ADR-0005 gains `oversampling`; ADR-0011 rule 3 the sentence | In the engine's settings only: `diffProject` never sees a change. Or in every setup, as now: a change rebuilds every node and cuts every tail |
| 8 | *Export at high quality* | Off by default: the file is what was heard (ADR-0012 rule 3). The library's previews render at the project's quality | On by default: the export differs from what was heard unless the project is at *High* |
| 9 | The oscillator's list | `waveform` (sine, saw, pulse, triangle), `pitch`, `detune`, `width`, `phase`, `retrigger` (free, note), `lofi`; inputs `pm`, `fm`, `sync`. *square* becomes *pulse* at the same index. ADR-0014's row | *square* kept beside *pulse*: two names for one wave |
| 10 | `fm`'s unit | A fraction of the frequency the pitch makes (1 doubles it), so an index means the same on every note; both shipped FM patches lose a multiply. ADR-0003's "Pitch" says so where it says "Hz added" | Hz, as I3b left it: every FM patch multiplies its modulator by the note's frequency by hand, as both do now |
| 11 | `pm`'s unit | Turns: 1 is a whole cycle, ADR-0003's `phase` meaning | Radians: a second unit for a phase |
| 12 | *Lo-fi* | A switch: the naive waves exactly as before I5, at every quality, never oversampled. A sound choice, not a compatibility mode (ADR-0014 rule 3) | A reduced phase resolution or sample rate: a new effect to design, and the crusher's job |
| 13 | The filter's structure | One state-variable filter for all eight modes; the biquad only in the EQ. ADR-0014's row reads "all eight modes" | The peak and the shelves kept on the biquad, as the outline said: two engines in one node, and a mode change that swaps them under a note |
| 14 | `resonance` becomes `res` | 0 to 1, Q `0.5 / (1 − res)`, default 0.3, self-oscillation at 1; the content converted, a saved `resonance` dropped (ADR-0002). ADR-0014 rule 2 names this very change | The id kept with a new range: an old value of 2 would read as 1 and whistle |
| 15 | Self-oscillation | At `res` 1, bounded by a saturation in the loop, in tune within ±5 cents from 100 Hz to 8 kHz, silent from silence; such a filter never sleeps. If it is not stable after two rework rounds, `res` tops out at Q 50 and the owner is told | No self-oscillation: O5's measure has nothing to measure |
| 16 | The drive | `tanh` before the filter with first-order ADAA, 0 exactly clean, up to +36 dB, small signals at their level | After the filter, or inside its loop: another sound, and ADAA inside a loop is open research (the flagship report's last list) |
| 17 | The cutoff per frame, and the 1.2× | The filter works its coefficient out every frame under a buffer; X8's lines and X20's stride go. Its cost under a moving cutoff is recorded against 1.2×, not held to it (decision 210's rule); over 2× the step tries every fourth frame with a line between | Every 16 frames with a line between: cheaper, and a cutoff moved by an audio-rate source folds above 1.5 kHz |
| 18 | The envelope's curve model | A curve per moving segment, −1 to 1, three parameters | One choice of fixed shapes for the whole envelope: fewer rows, and no envelope with a snappy decay and a slow release |
| 19 | The curves' defaults | 0, the straight line: the envelope's step changes no render and can be checked bit for bit; I6's rebuild sets curves by ear | A curved decay and release by default: every note of every render changes length, before the content is rebuilt |
| 20 | Loop and velocity | Loop cycles attack, hold and decay while the gate is held; `velocity` scales the output from the voice's fact, as key tracking reads the pitch | Velocity as a route onto a new `level` parameter: a wire in every patch |
| 21 | The LFO's list | `shape` gains *smooth* last; `phase`, `fade`, `retrigger` (note, free, one shot), `seed`, `voices`. A restart is a rise on the gate input, as today | Restart from the voice's note start with nothing wired: an LFO in a voice could not free-run across notes without a parameter change |
| 22 | What *bar* means | Fixed note values, 1/1 being four beats; three labels change, no index and no engine code; G7 can add a time signature later without touching a synced rate | The project's bar: a 3/4 project's *1 bar* delay is three beats, and every synced rate moves when the signature does |
| 23 | The comb | Third-order interpolation with the loop's delay taken off, `dispersion`, `position`, a 5 ms glide of the period (X26). `dispersion` cut in step 9 (the owner, 2026-12-09); the glide 99% of the way in 7.6 ms on three one-pole smoothers (the owner, 2026-12-17) | Tuning and glide only: row 1's first cut |
| 24 | Denormals without an Intel machine | Flushed by rule in every feedback state; the cost measured here; the Intel measurement an open item in the backlog | Wait for a machine: X4 stays open through the merge |
| 25 | The flagship reference voice | Saw 2 becomes a pulse with the LFO on its width (decision 196), `resonance` 2 becomes `res` 0.75; held to 40 µs at one lane at *Normal*; its rows are a new series from I5 | The patch as it is: the budget would be met without the pulse it was written for |
| 26 | When the owner listens | Twice: after the filter's step, and before the landing; a page of pairs each time, about half an hour. Between them the reviewer reads each list of moved renders | Once at the end: a dislike of the oscillator's top end would be found six steps late |
| 27 | Cost | Gates: the flagship at 40 µs; each node's plain row under the figure in its step; no other node row more than 10% slower; the first callback under 2.127 ms; 0 bytes. The scenes' and presets' rises are recorded with their cause, not held to 10%: three of the five nodes do more than they did | The 10% rule on scenes and presets: every scene with a saw would trip it |
| 28 | Where the quality tests live | `tests/quality/`, in `npm test`, on helpers in `tests/harness/quality.ts`; ADR-0005 rule 6 names the folder | Beside each node: the measures would be copied per file, as `secondDifference` was |
| 29 | The UI | The coarse proposal above; *Sound quality…* its own small dialog | A project settings dialog now, with the tuning moved in: the UI review's call |
| 30 | EG25 | A paragraph in ADR-0011, as the Design says; nothing built | A table cache built now with nothing to put in it |

## Changes made while implementing

Step 1: the measures and the figures before (junior; two rework rounds). `tests/harness/quality.ts` holds the
aliasing figure (the strongest off-grid component in 20 Hz to 16 kHz and over the whole band, against the
fundamental, a 4-term Blackman-Harris window over 65536 frames, each component read by its main lobe), the worst
window under a sweep, the harmonic levels against an ideal wave (`against`) and against the fundamental
(`relative`, where the ideal is 0), `frequencyOf` (a least-squares fit of the tone around the spectrum's peak:
under 1e-5 cent from C0 to C8), and the zipper test's two Goertzels, moved and imported back (`zipper.test.ts`
asserts what it did). `tests/harness/quality-drive.ts` drives one node alone and holds the thump probe;
`tests/quality/` has the oscillator's and the filter's files, in `npm test`; the kit's runner
(`tests/harness/cpu-kit.ts`, `engine-kit.measure.test.ts`) has no rows; the flagship's per-voice figures are in the
baselines' I4b entry (11.64 to 11.87 µs at one lane, 45.78 to 46.56 at four, 91.55 to 93.15 at eight; I4a's beside
them). Today's figures are in [the campaign's README](../../measurements/engine-pi-i5/README.md): the naive saw at C7
−24.1 dB in the band (−21.6 whole), the square at 2000.5 Hz −24.6, the triangle at C7 −49.2; the harmonics of the
110 Hz waves within 0.03 dB of their ideal; the filter's lines at the multiples of 375 Hz under −184 dBFS and at
those of 3000 Hz −77.9 to −80.4; the thump 8 to 27 times the input's peak.

What the reviews found and the rework changed: the node's harmonic test measured a saw built in the test (now the
node's); a pitch sweep smears its aliases, so the sweep figure read 4 to 8 dB better than the same notes held, and
`aliasingUnderSweep` is now for a fixed fundamental only (a width sweep, sync resets), which is all the plan's checks
sweep; the figure is blind where 48000 / f is whole (2000 Hz, 1500 Hz), so it reports `hidden`, the loudest fold of
a 1/k series it cannot see; an alias within about 5 bins (3.7 Hz) of a harmonic is under-read (pinned at 7 bins);
`harmonicLevels` subtracts the fitted fundamental, so a harmonic at −125 dBFS reads within 1 dB from C0 to C8, and
throws below 8 bins of fundamental; the kit's trials last at least `MIN_TRIAL_MS`. The thump probe is new (X8's was
never committed): two sines at 55 and 220 Hz through cutoff jumps between 80 Hz and 12 kHz; a textbook trapezoidal
SVF reads about 1.03 on it. The owner's calls after the review are under "Decisions to sign off": the pulse at
2000.5 Hz, the test tones at 5003 Hz, the thump at most 1.1×.

Left: `secondDifference` stays in `use-differential-fixtures.ts` (moving it would change `src/` beyond an import;
step 6 imports it from there). For step 2: the kit's measure file asserts no row count while it has none, and its
self-test checks an empty list; both want a row check with the first case. Nits kept: two doc comments in
`quality.ts` give "a pulse at 2000 Hz" as `hidden`'s example where the test uses a saw (the figure does not depend
on the wave). Gate: typecheck clean, `npm test` 7738 passed, golden 184 exact, links resolve; `before.json`
reproduced exactly at every round. Commit `d2c4ea7`.

Step 2: the band-limited edges, the sine and the tan (senior, in parallel with step 3; one rework round by a fresh
senior for both). `aa/blep.ts` corrects a step and a corner at a fraction of a frame with a four-point residual of
the cubic B-spline, then a fixed three-tap top-end filter (−c, 1 + 2c, −c), c = 0.22, so the output is two frames
late in every wave: the caller notes each edge as `[frame, fraction, step, slope]` in a `Float64Array` in its loop
and calls `applyEdges` once a block; a sine skips it and delays itself to match. Built first with minimum-phase
taps to stay one frame late; their peaks were 1.26 against the ideal saw's 1.11, and the owner chose the symmetric
taps (decision 4 reads two frames). At C7, 48 kHz, in band: saw −54.6 dB (two-point polyBLEP −41.3, as decision 4
said), pulse 0.5 −61.8, 0.3 −57.4, triangle −86.4; the 110 Hz saw within ±0.16 dB to 10 kHz and −2.17 at 16 kHz;
peaks 1.109 (saw), 1.114 (pulse). The pulse at 2000.5 Hz reads −50.4 at widths 0.2 and 0.8 (a 0.41 dB margin) and
−40.7 at 0.1 and 0.9; at 44.1 kHz the saw at C7 reads −49.0. `sinTurn` (minimax, degree 9: 3.3e-9, the sine's
harmonics under −173 dBFS) and `tanPi` (6.5e-5 cent from 20 Hz to 20 kHz at 44.1, 48 and 96 kHz), each with its
in-place form; their fits committed (`tests/harness/fast-math-fit.ts`, `scripts/engine-harness/fit-fast-math.ts`)
and checked bit for bit in `npm test`. The scalar `sinTurn` called per frame in a node-like loop allocated 790 to
940 B a block in the probe while the in-place forms read 0: a gotcha, and nodes call the in-place forms. The
probe's kit cases run last, after the power scenes; the full probe kept every earlier row at I4b's figures.
`aliasingUnderSweep` now defaults to 65536 frames and reports the worst `hidden` (at 16384 the pulse's fold at
15 992 Hz fell inside the guard and read 11.7 dB optimistic).

Step 3: ADAA and the halfband (senior, in a worktree, merged by hand; one rework round shared with step 2).
`aa/adaa.ts`: `tanh` through first-order ADAA, `log cosh` as |x| + log1p(expm1(−2|x|)/2), the midpoint under a
difference of 1e-5, a block form and an in-place form, the state a `Float64Array(2)`. `aa/halfband.ts`: a 2× up and
down of two allpass chains, six coefficients designed for the 44.1 kHz mirror of 20 kHz (78.2 dB from 24.1 kHz
there and from 28 kHz at 48; the passband flat to 7e-8 dB to 20 kHz), a three-coefficient second stage for 4×
(83.3 dB), an `Oversampler` that wraps a core (`run(core, …)`, the node passing itself), the state flushed under
1e-20 and cleared of NaN at a block's end, latency declared 0: the round trip is an allpass of 2.3 frames at low
frequencies, so a node mixing a dry path with an oversampled one runs the dry path through the same chains. The
design is `tests/harness/halfband-design.ts`, printed by `scripts/engine-harness/design-halfband.ts`, checked in
`npm test`. A 5003 Hz sine at +18 dB, in band: plain `tanh` −19.5 dB, ADAA −29.8 at 1× (10.3 dB better), −56.1
through 2× (36.6 better than plain at 1×, 19.0 better than plain at 2×), −89.5 at 4×. The step asked 20 dB at 1×,
which first-order ADAA cannot reach (a second-order reference measured −44.1); the owner kept first-order
(BACKLOG X32) and the check reads 7 dB at 1× and 20 dB through 2×.

Steps 2 and 3, shared: the owner's four calls of 2026-12-05 are under "Decisions to sign off" (and X32, X33 in the
BACKLOG). The kit's rows, µs a block on this machine: `kit/blep-saw` 0.48, `sin-turn` 0.17, `tan-pi` 0.14,
`adaa-tanh` 2.4 (it wanders 4 to 6% between processes), `adaa-tanh-at` 2.8, `halfband-2x` 0.67, `halfband-4x` 1.89;
all seven at 0 B in the probe. Every figure and its command are in [the campaign's
README](../../measurements/engine-pi-i5/README.md). Recorded for later steps: an `Oversampler` at 4× holds about 12 KB
(size it against voices × nodes in steps 5 and 6); the halfband's flush makes "bit for bit at any block size" hold
only while no state is under 1e-20; *Lo-fi* has no delay while the corrected waves are two frames late, so a switch
of *Lo-fi* on a sounding note jumps two frames (step 5 decides); step 5's sweep measure uses 65536-frame windows;
nodes call `sinTurnAt` and `tanPiAt`, never the scalar forms, in a frame loop. Gate: typecheck clean, `npm test`
7805 passed, golden 184 exact, links resolve. Both steps land in one commit, since they meet in the kit runner and
the probe: commit `0f145cc`.

Step 4: the quality setting, model to setup (junior; one rework round). `Project.quality?` (`draft`, `normal`,
`high`; absent is `normal`, read under v16 with no bump), `core/project/quality-edit.ts` (`readQuality`,
`qualityOf`, `setProjectQuality`, which drops the field for `normal`), `persistence/sanitize-quality.ts` (anything
else dropped with a warning), the store's `setProjectQuality` (one undo step; the setting the project already has
is no edit). `NodeDefinition.oversampling?: 1 | 2 | 4` and `oversamplingFactor(declared, quality)` in
`dsp/types.ts`: 1 under `draft`, the declared factor under `normal`, twice it under `high`, never above 4, and 1 at
every quality for a node that declares none. The compiler (`PlanSettings.quality`) writes the project's quality
into the setups of declaring definitions and `normal` into every other; `install-match.ts` already compared it.
`diffProject` works out the quality before and after (`EngineSettings.quality`, the bounce's override, else the
project's) and, when it changed, replaces every graph that holds a declaring node through `track/setPatch`,
`track/setFx` and `master/setFx` (a voice change in the same edit carries the plan on `track/setVoices`); a graph
without one sends nothing, and a project with none sends `[]`. `BounceOptions.quality` reaches every plan the
bounce compiles. A test-only `registerTestNodeDefinition` in `dsp/registry.ts` adds to the lookup only, never to
`nodeDefinitions`; the test node is `tests/harness/oversampled-node.ts`. ADR-0005's table has `oversampling`,
ADR-0011 rule 3 the factor stated per declared factor and the sentence on which nodes are rebuilt, the format
reference the `quality` line. The check's tests are in `dsp/oversampling.test.ts`, `engine/quality-install.test.ts`
(an instrument's patch and an insert graph: the test node rebuilt by its counter, the delay the same instance and
the output bit for bit the unedited twin's after the 608-frame dip; a held note sounds on through the dip, peak
0.26 where a released note's delay tail reads 1.7e-3), `persistence/quality.test.ts` and the store's test.

What the reviews found and the rework changed: an undeclared node read 2× under `high` (now 1); a test title said
the opposite of its assertion; the held-note check passed on a released note's tail too (now 0.05); the insert
graph's install had no test; ADR-0011's "one step above" and ADR-0005's "twice it" said the factor differently.
Recorded for later: the in-process `PatchForm` (`engine/patch-form.ts`, tests only) compiles at `normal`, so
`plan-form.golden.test.ts` would diverge once a node declares `oversampling` and a compared project stores a
quality; `module-latency.ts` compiles at `normal`, to recheck in step 5 if a node's latency depends on its factor;
the library preview renders its own fresh project, so at `normal` (step 11 says whether it should follow the open
project); a file's explicit `"normal"` is kept as read while the edit removes it; a quality change walks every
track (`readsQuality` per node), one-off main-thread work. The allocation probe: every kit row 0 B and no row moved
(`scene/sleep-knob` 7.947 as in I4b). Gate: typecheck clean, `npm test` 7825 passed, golden 184 exact, links
resolve, every smoke group (283) and the audio specs (37) passed after the rework. Nits kept: the insert test's
bit-for-bit claim rests on the last differing frame falling inside the dip (the comparison after it holds by
construction), and it keeps the live `runs` arrays where the instrument test copies them. Commit `91613eb`.

Step 5: the oscillator (senior; the first stopped at the risk table's first row, a fresh senior finished it, a
third did one rework round). The node as the Design has it: `waveform` (sine, saw, pulse, triangle), `pitch`,
`detune`, `width`, `phase`, `retrigger`, `lofi` (structural: switching it rebuilds the node under the install's
dip, so a sounding note never jumps two frames); inputs `pm`, `fm`, `sync`; `oversampling: 1`. Every wave is two
frames late, the sine included (its corrections are residuals with no taps, `edgeResidualsAt` in `aa/blep.ts`); a
wave change at a block's start, a *note* restart and a sync reset are corrected edges; `waveform` is read once a
block (an enum). Lanes start at `phase` plus the lane's draw times 50 ms times the frequency. Under `high` a 2× core
with inputs stepped up by a line (`pm` across its wrap) and down through the halfband. The two FM patches lose their
multiply; the flagship's saw 2 is a pulse with `lfo2.uni` on its width. *Randomize* skips `lofi` (the owner).
Figures at 48 kHz, in band (whole band): saw at C7 −54.57 (−33.52), triangle at C7 −86.42 (−60.11), pulse at
2000.5 Hz −56.67 at 0.5, −50.41 at 0.2 and 0.8, −50.15 under the sweep (a 0.15 dB margin); recorded and ratcheted:
widths 0.1 and 0.9 −40.65, hard sync at C7 −53.04 (1.5) and −43.33 (2.7), at 2000.5 Hz −49.01 and −45.71, 44.1 kHz
saw at C7 −48.96; *High* −76.1 to −91.3 (the test holds 70 at 44.1 kHz too). 110 Hz saw within ±0.16 dB to 10 kHz;
the sine's harmonics −172 dB; pitch 8e-6 cent from C0 to C8; *Lo-fi* reproduces `before.json` bit for bit. Cost, µs
a block: plain (a sine) 0.27, `fm` 0.75, `pm` 0.81, `sync` 1.40, `high` 1.71, saw 0.43 (0.17 before), pulse 0.54 to
0.69, triangle 0.54; the flagship per voice 11.70 → 15.55 (+33%, the edge correction on three routed oscillators and
the pulse's width), drums +29 to 31%, unison-7 +26%, pad +13%; every probe case 0 B. Renders: of 61, 10 identical,
42 within the golden check, 9 beyond, every moved one two frames late but demo scene 3 (its square's folds gone);
[the list](../../measurements/engine-pi-i5/step-5-moved-renders.md) read by `review-dsp`. Pinned signatures: the 38 of
graphs with a wire into `fm` retaken in an overlay fixture, every other held.

What the reviews found and the rework changed: under `high` a wrapping `pm` stepped up through its midpoint, a
half-cycle glitch at each wrap (now across the wrap); the sine passed the top-end taps with `sync` wired and in a
restart block (+2.4 dB at 10 kHz; now untapped); the start of a voice boxed doubles (*steal* 1.81 → 0.85 B a block,
I4b's figure); `limits.md`, two sentences of `graphs-and-nodes.md` and ADR-0003's `trigger` row were made true. The
owner's six calls are above the decisions table (hard sync X34, the signatures, the FM patches, the peaks at *High*
X35, the check on `fm` through 0, *Randomize*). Left for step 10: a corrected wave's start from rest (0 to −1) is not
band-limited, a first peak of 1.22, which also makes the `fm`-through-0 test's bound loose (a steady backwards wave
peaks 1.103 against 1.096 forwards); the sine branches left in `edgesVarying` and `crossings` are unreachable.
Recorded: dropping a signal wire on an oscillator lands on `pm` (ADR-0003's order); a *High* sine with `sync` peaks
1.16 to 1.24 (X35's halfband phase); `module-latency.ts` still compiles at `normal` and no node's latency depends on
its factor. Gate: typecheck clean, `npm test` 7880 passed, golden 133 exact and the 51 listed renders moved, links
resolve, every smoke group (283) and the audio specs (37) passed after the rework. Commit `e509a4a`; the campaign moved to
`docs/measurements/engine-pi-i5` in `c158333` and the working set retaken there in `2c8dcac` (61 of 61 hashes verified,
golden 184 exact).

Step 6: the filter (senior; one review round with two blockers, a first rework by a fresh senior, an analysis of the
bound, a second rework built from it by a fresh senior, then the reviews' last `should` items by a fresh senior). The
node as the Design has it: Simper's trapezoidal SVF for all eight modes, two in a row at 24 dB; `mode`, `cutoff`,
`res` (Q 0.5/(1 − res), default 0.3), `keyTrack`, `gain`, `slope`, `drive` (last, so every other index holds);
`oversampling: 1`, the drive and the filter at 2× under *High*. The coefficient is worked out every frame under a
buffer on the cutoff, `res` or the key, once a block without one (`processCutoff` fuses a moving cutoff, with or
without key tracking; a gain buffer outside the peak and the shelves counts as none); X8's 16-frame stretch and X20's
stride are gone from it. The drive is `tanh(g·x)/g` through first-order ADAA, g = 2^(6·drive) − 1, joined and left
over a 16-frame crossfade. Above `res` 0.95 the lowpass, the highpass and the bandpass are bounded by the analysis's
design (the owner's calls above the decisions table): over a ceiling of the input's level (or −6 dBFS) plus room for
its passband part the loop slides back towards Q 10 and never past it; at exactly 1 a ring under its target grows by a
gain on the loop's state, so its pitch is exact; at 24 dB only the second section is bounded, its target taken from
the node's input; the bandpass's share rises geometrically from 0.95 into the ring. The notch, the peak, the all-pass
and the shelves stop at Q 50. Frames at or under 0.95 are the linear filter bit for bit. The content's `resonance`
converted value by value (`resOfQ`, `examples/builder.ts`; no Q under 0.5 in it; statics now reach 0.93, knobs 0.969);
the knobs still marked `log` whose minimum became 0 now say `linear`, which they already were (their middles moved,
the basic synth's *Resonance* at 50% from Q 2.24 to 0.95, the kick's *Ring* 5.66 to 3.39); the flagship's `res` 0.75.
*Randomize* leaves `drive` alone and draws `res` to 0.95 at most, through bound knobs and module uses. 76 pinned
signatures retaken in a step-6 overlay, exactly the graphs with a wire or a module port into `param:res`.

Figures at 48 kHz: every mode within 6.1e-4 dB of `designBiquadInto` at 31 frequencies (the shelves 1.3e-3 and
4.9e-4); a cutoff swept ±4 octaves at 0.5 Hz on a 1125 Hz tone, the multiples of 375 Hz at −174.2 dBFS and of 3000 Hz
at −193.9 (a cutoff held per block reads −64.3 and fails; per 16 frames −85.5 would pass −80, so the figures are
ratcheted); the thump probe 1.026 to 1.039 (8 to 27 before); an audio-rate cutoff at `res` 0.9 on sines at worst
+5.31 dBFS (*High* +4.54), on full-scale noise within 3 dB of the still filter (the highpass 13.85 against 11.60); at
`res` 1 after one impulse within 6.6e-5 cent of the cutoff from 100 Hz to 8 kHz, −6.02 to −8.51 dBFS, finite at
+24 dBFS, silent from silence; the drive on a −18 dBFS 5003 Hz sine at drive 1, −29.83 dB at *Normal* and −56.14 at
*High* (26.3 better), the louder figures ratcheted (19.3 dB at −12 dBFS, 16.3 at 0 dBFS); drive 0 to 0.2 and back,
the largest second difference −91.9 dBFS; drive 0 bit for bit the filter alone; above 0.95, two tones at −18 dBFS
each −30.3 dBc at 0.98 (−18.0 in the first rework, −171 under −30 dBFS a tone), never quieter as `res` rises, the
ring's onset within 0.013 cent. Cost, µs a block: `node/filter` 0.61 (gate 1.0; 0.50 at HEAD), stereo 1.22, `drive`
4.99, `res` 2.52, `high` 3.24; under a curve the cutoff ×1.51, key tracking ×2.15 (`exp2At` and `tanPiAt` per
frame), gain ×1.03, `res` ×3.18, the routed cutoff ×2.93 (I4b ×3.01, the executor's route formula); the flagship per
voice 15.36 → 16.05 µs (+4.5%), no preset over +8.4%, no scene or other node row over 10%; every filter case 0 B a
block in the probe. Renders against `c158333`: of 61, 11 identical, 49 within the golden check, 1 beyond (the
Factory's *heart*, 2.9 dB in one band), each moved one with a moving cutoff; the cause is X8's thump going (the kick's
body about 4 dB weaker before its saturator, −1.26 dB in its render); a static filter lands on the same Q;
[the list](../../measurements/engine-pi-i5/step-6-moved-renders.md) read by `review-dsp`.

What the reviews found and the rework changed: the first bound acted at exactly `res` 1 only, so 0.999 read +47.9 dBFS
against −2.4 at 1 (blocker), and at 1 the bandpass was silent and the other modes passed their input (blocker); the
first rework's bound made the bandpass jump at 0.95, intermodulated chords at −18 dBc, made a sweep quieter as `res`
rose and started the ring 56 cents flat, which the analysis's design replaced; the input's level froze outside the
bounded path; a missed conversion in `dormancy-twin-silence.ts`; the sweep check fed a constant this structure passes
at any cutoff (now a tone); full-scale noise was left out of the audio-rate check; `rest()` boxed NaN on a stolen
voice; nothing tested a saved `resonance` dropped; the 24 dB ring after a note sat at +9.8 dBFS (its target now the
node's input); ADR-0005 rule 3's example, `gotchas.md`, `verification.md` and `limits.md` were made true. The owner's
eleven calls are above the decisions table. Recorded for later: under *High* the halfband's phase notches an equal
dry/wet mix near 10 kHz (BACKLOG X35); first-order ADAA takes 2 dB off at 10 kHz as soon as the drive leaves 0; a held
resonant sound at 0.98 to 0.99 swells by 2 to 4 dB for about 600 ms after a loud transient (the remembered level
raises the ceiling; the listening check's tripwire); a block under 0.95 restarts the followers, so a ring held up by a
loud note's level falls to −6 dBFS; a top-level control bound to `drive` is still drawn by *Randomize*;
`describeNode` (`node-shape.ts` 136) never returns on a module that contains a use of itself (found, not this step's);
`before.json`'s filter figures no longer reproduce, the old filter being gone. Left for step 10: `fillCoefficients`
works `tanPiAt` out per frame in `processVarying` while the cutoff holds still. Gate: typecheck clean, `npm test` 7934
passed, golden 151 exact and the 33 listed renders moved, links resolve, every smoke group (283) and the audio specs
(37) passed after the last change. Commit `2fd3a1d`; the working set retaken at it in `f2ab6a9` (61 of 61 hashes
verified, golden 184 exact).

The owner's first listening check: [its page](../../measurements/engine-pi-i5/listening-1.md) of 33 rows and the script
that lays out its pairs and renders its demos in `463e04a`; the owner listened on 2026-12-06 and found it all fine, with
no notes, so X34's and the swell's tripwires did not trip.

Step 7: the envelope (senior; one review round with no blocker, two rework rounds by a fresh senior, the second on tests
only). The node as the
Design has it: `delay`, `attack`, `hold`, `decay`, `sustain`, `release`, `attackCurve`, `decayCurve`, `releaseCurve`,
`loop`, `velocity`, in that order (no reader outside the node takes its parameters by index). A curve c moves its
segment through λ = 23.03·c·|c| time constants (23.03 = 5 ln 100): at +1 it has covered 99% of its way after a fifth of
its time, at −1 it mirrors that (1% at four fifths; the Design's "at ±1" holds at +1 only); the square spreads the
audible shapes over the knob (the owner kept it, 2026-12-07); under |λ| 1e-4 the segment is the straight line. Per frame
one multiply and one add on a distance from an anchor (the target above 0, the start below, so a long segment keeps its
precision), the constants from `expm1` worked out at the block's start when a value changed and every 16 frames under a
buffer; curve 0 is the old arithmetic bit for bit (checked against it over a million frames). A segment entered part
way (a retrigger, the loop's restart from the sustain) goes on along its own shape at its own rate, as the straight line
did. Readings where the Design leaves room: a retrigger during a release lets that release run on through the delay (from
silence the delay waits at 0); hold waits ⌈hold·rate⌉ frames; the loop restarts the attack from the sustain level without
the delay, and switching it on in the sustain starts the cycle there; `velocity` reads the `VELOCITY` fact along its
ramp, the Note node's arithmetic, so a mono retrigger does not step the scale; outside a voice it is 1. The level has no
feedback, so no flush. *Randomize* leaves `delay`, `hold` and `loop` alone and draws the curves and `velocity` (the
owner, 2026-12-07; a top-level control bound to them is still drawn, as for `drive`). `shipped-channels.json` retaken:
34 patch lines grew by 7 mono parameter slots per envelope, nothing else moved; the pinned signatures hold.

Figures at 48 kHz: segment ends at curves −1, 0 and 1 within one frame (attack 480 or 481 of 480, decay 960 or 961,
release 1441 of 1440; the reviewers found the same at 44.1 and 96 kHz and over 6 s); a retrigger in every stage, curves
−1, 0 and 1, loop off and on, the largest step −66.4 dBFS, at mid-level at ±1 −69.5 to −75.9 dBFS (the curve's own
steepness, no step of its own); block mode bit for bit at 128, 100, 7 and mixed blocks with curves, delay, hold, loop and a
ramping velocity; a constant buffer against the same value set 0 apart (the buffered path bit for bit the plain one);
velocity 1 at a note of 0.5 exactly half. Cost, µs a block: `node/envelope` 0.344 (gate 0.35; 0.216 at HEAD, +57%: the
per-block derive and the output scale), the new cases `curves=1` 0.350, `curves=-1` 0.337, `velocity-ramp` 0.913,
`velocity-ramp/block` 0.275; under a buffer 2.60 to 3.09 times the constant row (I4b 2.15; 3.0 to 3.5 before the
rework skipped the derive of a straight segment); no other node row more than 10% slower; every envelope case 0 B a
block in the probe, and no scene moved beyond noise. Golden 184 exact.

What the reviews found and the rework changed: a retrigger test at ±1 hit only where the level was pinned (now mid-level);
the buffered path was held to 1e-4 where it is bit for bit (now exact); the harness ran the envelope only at its defaults
(four cases now: curves ±1, a ramping velocity, block mode); a straight segment re-derived every 16 frames under a buffer
for nothing; the second round added a test that alternates plain and buffered blocks while the curves switch between 0
and curved (bit for bit with a plain-only twin; it fails when the skip writes the cache), and made the `velocity-ramp`
case prove it ramps. Left for step 10: the rest of the cost under a buffer (the per-frame moves tests, `held.lane` for
unbuffered parameters) and the constant row's 0.006 µs of headroom. Recorded: `example-projects.md`'s "the envelope node
is linear" and the preview's ADSR drawing are step 11's and 12's; the `velocity-ramp/block` row is synthetic (the
executor never runs an envelope with a wired gate in block mode, and its one frame reads the ramp's target). Gate:
typecheck clean, `npm test` 7955 passed, golden 184 exact, links resolve, every smoke group (283) and the audio specs (37)
passed after the last change. Commit `44ef350`.

Step 8: the LFO and the words for a bar (senior, paused for the owner part-way and resumed; one review round with no
blocker, one rework round by a fresh senior, then one test more). The node as the Design has it: `shape` (sine, triangle,
saw, square, random, smooth), `rate`, `sync`, `depth`, `phase`, `fade`, `retrigger` (note, free, one-shot), `seed`,
`voices` (the Random node's, `latch: 'set'`; *same* by default). A restart (a gate rise under *note* or *one-shot*, a reset,
the node's creation) goes to `phase` and starts the fade, a straight line from 0 to the depth, under which `uni` rises
from 0 too. *One-shot* runs one cycle and holds the frame its cycle ends on; a switch to it runs a fresh cycle from where
it is. *Smooth* draws one value a cycle, as *random* does, and moves between them on a curve continuous in value and
slope; at a restart it leaves from where it is. A set of `seed` or `voices` under *smooth* draws nothing: the running
curve finishes its cycle and the wrap draws the new seed's first value, so a reseed does not click; under another shape
it draws at once (*random* jumps to the new seed's first value). The start (phase, fade, seed) is taken at the first block
that renders a frame, so a set before it counts as part of the start. Under a buffer only the buffered parameters are
read again per frame, the fade's step only when its value moves. The delay's and the ping-pong's `1 bar`, `2 bars` and
`4 bars` read `1/1`, `2/1` and `4/1`, their indices and seconds unchanged; the LFO's words say "once in four beats";
BACKLOG G7 states decision 22, and X36 is the LFO locked to the transport. ADR-0014's `lfo` row as built. The owner's four
calls are above the decisions table.

Figures at 48 kHz: the defaults bit for bit with the node at `91c5147` (a hash over 1 542 296 frames: every old shape,
synced and not, a wired gate, rate and depth under ramps, blocks of 1 to 128, 44.1 kHz, block mode); block mode bit for
bit at 128, 100, 7 and mixed blocks for every new path, sets included; the fade at 0.25, 0.5 and 1.0 of its depth at a
quarter, a half and the whole of its time; *smooth*'s largest frame step 0.470 of a sine's 2π·rate/sampleRate at 1, 5 and
30 Hz (3/2π in theory), within it under gate rises and at a rate jump, its mean about 0, its extremes ±1, its RMS 0.50
(3 dB under a sine); two voices differ under *differ* and agree under *same*, and a render repeats; `LFO_RANDOM_SHAPE`
still 4, and `isStochasticNode` counts an LFO on shapes 4 and 5 only (its new `seed` would have made every LFO
stochastic). Cost, µs a block: `node/lfo` 2.54 to 2.58 without the new cases in the process against 2.49 at HEAD (+3%;
it reads 1.55 to 1.59 when they run, a tiering effect, so the figure is flattered there), the new cases `smooth` 0.825,
`one-shot` 1.61 to 1.66, `fade` 1.61, `block` 0.168; under a buffer `rate` ×1.16, `depth` ×1.17, `phase` ×1.18 and `fade`
×1.26 of the constant row, which is 5 to 8% above HEAD's (the larger loop); `node/smooth` (the math node, untouched) read
+11% on the review's pair and 0.51 to 0.53 over 18 fresh processes, an outlier near 0.8 with and without the new cases, so
tiering; no other node row moved over 10%. The allocation probe: every LFO case 0 B a block, every scene at HEAD's figure
(`switch-bypass` 1.055 → 0, X30's flake). Golden 184 exact. Retaken on purpose: `randomize-seeds.json` (the LFO's `phase`
and `seed` now drawn, shape 4 became 5 at seeds 7 and 42, the draws after the LFO shifted; the oscillator's, the filter's
and the notes' rows unchanged) and `shipped-channels.json` (four graphs, 5 mono slots each, one LFO apiece).

What the reviews found and the rework changed: a switch one-shot → note → one-shot held at once; a reseed under *smooth*
jumped (worst 1.71); the fade's step was divided per buffered frame; and four tests were missing, each shown by a mutant
that passed (*smooth* leaving from where it is at a restart, the exact frame a one-shot holds, the seed sets, the reading
of only buffered parameters). Doc wording (a round marker in `architecture/`, X36's link, the `voices` text, a gotcha).
Left for step 10: `fade` under a buffer at ×1.26 (worked out every frame; every 16 would change what a curved fade
renders). Recorded: a fade set to 0 mid-fade steps to the full level (no fade is full level); a restart under *smooth*
with `phase` above 0 lands mid-curve, as every shape lands on its phase; a seed set under *smooth* then a switch to
*random* holds the old seed's value until the wrap, and a one-shot holding under *smooth* hears a new seed at its next
restart; the start reads `phase` and `fade` at the block's start, not a buffer's first frame (whether the executor ever
gives a first block such a buffer is unchecked). For steps 11 and 12: the LFO's preview draws neither phase, fade nor
smooth, and `control-nodes-and-panels.md`'s preview line says so; `graphs-and-nodes.md`'s LFO paragraph lists the old
shapes; `limits.md` 140 still says G7 decides a bar for synced rates (now X36's). Gate: typecheck clean, `npm test` 7985
passed (and the last test's file, 24), golden 184 exact, links resolve, every smoke group (283) and the audio specs (37)
passed after the last change. Commit `b75ee9c`.

Step 9: the comb (senior; two sessions. The first: a build, two review rounds each ending with a blocker in
`dispersion`, a Fable analysis and the owner's cut, a rework that cut it and tuned the comb to its pole, a review of
that, and a last pass that an API outage interrupted unreviewed. The second, on 2026-12-17: a review of that pass found
a third case in the glide's cubic, a Fable analysis and the owner's rebuild of the glide by a fresh senior, one review
round, two rework rounds by the same senior and a test fix by a junior). The node as the Design has it: `pitch`,
`transpose`, `feedback`, `damping`, `mix`, `position`, in that order; `dispersion` was built and cut (the owner,
2026-12-09; [REPORT-i5-comb-dispersion](REPORT-i5-comb-dispersion.md), BACKLOG X37). The line is read with four-point
Lagrange interpolation, and the loop's own delay is taken off the period at the ring's pole, not only where the loop
turns by one cycle (the owner, 2026-12-08): the loss per round |feedback| · |lowpass| gives the pole's distance inside
the circle to first order, and the lowpass's phase is taken there with `atan2`; the loss counted is at most 12 dB a
round (`LOSS_MAX`), the pole's radius at least Damp, so the read is never under three quarters of the period (half under
negative feedback), and `feedback` retunes as `damping` does. Position is a feed-forward comb on what enters the loop,
read from a line of its own that always holds what came in, its depth fading in within 0.1 of either end, divided by 1 +
g so the kept partials hold their level. A change of the period glides (X26) on three one-pole smoothers in a row, 99%
of the way in 7.6 ms, at rest by about 23 ms (the owner, 2026-12-17; [REPORT-i5-comb-glide](REPORT-i5-comb-glide.md)):
each step an average, so the read and the tap never leave the range of the targets they were given, a re-aim only sets
the target, and at Damp 0 the path does not depend on the block size; a glide within 1e-5 of its target is set to it. A
period moved inside a stretch marks the seen period stale, so the next `retune` works every target out again. Four
paths: the plain loop (`processPlain`), the position held (`processShaped`), Mix or Feedback at Damp 0 under a buffer
with the read at rest (`processHeld`), and everything else per frame (`processMoving`: the period through `exp2At` each
frame it moved, the tuning and the position once per 16-frame stretch). Rule 4's flush and guard are in the loop.

Figures at 48 kHz (`tests/quality/comb.quality.test.ts`, the measures in `tests/quality/figures.ts`): heard pitch within
0.11 cent from 30 Hz to 4 kHz wherever a ring has one (4 kHz at Damp 0.5 read −3.54 before the pole tuning, −0.03
after); the pole within 2.5 cents at 48 kHz (3.2 at 44.1, recorded and ratcheted) where the ring loses under 12 dB a
cycle, and 1760 Hz at Damp 0.9 −1.67 to −2.13; 4 kHz at Damp 0.9 loses 18 to 29 dB a cycle and its pole sits 51 to 158
cents flat, outside the check as the owner amended it (2026-12-17). An octave's first echo −80.6 dBFS (−39.9 before;
taken from where the glide is 99% there), from the jump on −78.8; a fifth −84.1, a semitone −93.2; a target just ahead
of or behind a moving read −79.9 to −83.3; energy above 8 kHz on a band-limited saw's ring, the worst over eight jump
moments (`combBurstWorst`), 45 → 33 −69.9 and 69 → 45 −68.6 against −80.5 and −74.5 for the new note held (a 5 ms glide
reads −22.7 at worst), and upward, where the shorter loop rings on what the old ring left in the line whatever the
glide's time, 45 → 57 −26.5 and 45 → 69 −20.0 against about −79, each bounded 3 dB over its worst. Position at 0.5 takes
the even partials down by at least 40 dB at 110 and 440 Hz and 25 dB to the 6th at 1760 Hz, the odd within 0.5 dB;
switching it on −110.4 to −71.4 dBFS. Feedback changes, as the engine's 10 ms ramp at Damp 0.9, −63.7 to −94.4 (a raw
gain step reads −11.5 to −42.4 in any comb, the gain's own step coming round each period). Random modulation of every
parameter at feedback ±0.995: 0 of 150 rings grow (a ring grows when a later second is 3 dB over the first after the
burst, any second is over the burst's own, a second is over +20 dBFS, or a frame is not finite); the comb with
`dispersion` read 11 of 150 held at 1, 19 modulated. A NaN frame leaves a finite loop; the tail's tests pass at
`position` 0.

Cost, µs a block (`node/comb` gated at 1.6): `node/comb` 1.11, `/stereo` 2.64, `/position` 1.29, `/glide` 4.14 (the
engineer's last run, load 7.5; moving the plain loop out of `process` into `processPlain` took 0.15 back). Against HEAD
(A,B,B,A, three trees, load 6 to 8, not a baseline), `node/comb/stereo` +16 to 20% (the four-tap read; mono hides it),
and the comb's modulated rows about twice HEAD's (pitch 3.8 → 7.8, feedback 1.9 → 3.7, damping 1.9 → 5.0,
`route/comb/pitch` 7.7 → 11.6; the per-frame glide and the tuning per stretch), recorded, not gated: no shipped patch
has a comb. No other node row moved over 10% (`follower` swings 0.54 to 0.80 within one tree). The allocation probe:
every comb row 0 B a block (`comb`, `/stereo`, `/curve`, `/4`, `/position`, `/glide`); *Drop* and *steal* swing between
runs on HEAD's own code (1.96 or 4.74; 0.77 to 1.30), the same in a fresh process on both trees. Golden 184 exact.

What the reviews found and the rework changed: `dispersion`'s growth (the analysis's report); the 4 kHz ring 3.54 cents
flat (the pole tuning); the glide passing its target under a vibrato, then stopping dead at a target just ahead (−58.5
dBFS), then passing a target just behind out of range (to −8.8 frames, held at the shortest read for 77 frames) and
stretching a pitch glide when a position or feedback moved: the cubic replaced; at 5 ms the new glide burst on downward
jumps, so 7.6 ms; a pitch that moved and came back inside a stretch left the read and the tap on the wrong period until
it moved again (`retune` returned early on a stale seen period); the stability criterion missed a loop already blown up
by its first second; a boxing local in the glide (134 B a block in the probe's curve row); the plain loop's 13% from
`process`'s size (moved into its own method); tests of the held path with moving buffers, α at 44.1 and 96 kHz, a re-aim
at the same target bit for bit, and the burst test, each shown to fail on the code it guards; the burst test's upward
bounds taken over eight jump moments, since one moment read anywhere from −47.5 to −26.5. Left for step 10: the comb's
modulated rows and the stereo row. For step 12: `limits.md` 80 and STATUS 148 still name X26's jump, BACKLOG X26 is now
built, and `graphs-and-nodes.md`'s comb paragraph has neither the tuning, the position nor the glide. Recorded: a
three-octave jump up reads −55.0 dBFS by the sine measure (−58.5 with the cubic), 33 → 21 −41.8 above 8 kHz against
−72.0 held (the cubic −45.1), outside the check; at 96 kHz the longest move is at rest after about 23.5 ms; under a
buffered pitch at Damp above 0 blocks of 1 and 128 leave the read up to 1e-5 frames apart (the tuning's stretches count
from a block's start). Gate: typecheck clean, `npm test` 8036 passed, the comb's quality file 49 passed, golden 184
exact, links resolve, every smoke group (283) and the audio specs (37) passed after the last code change. Commit `4e5a7ac`.

Step 10: denormals and the cost pass (senior; two sessions, the first handing back before the final campaign, a fresh
senior finishing it; one review round with no blocker, its should items reworked by a junior, tests and wording only). The
EQ sets a state under 1e-20, or not finite, to 0 at the end of each run of frames (a block, or a 16-frame stretch under a
buffer). The delay and the ping-pong have no filter in their loops, the loop being the `Float32Array` line, so the flush is on
what the line is given: each frame keeps the smallest magnitude written, and at the block's end, only when it is under
1e-20, `flushTiny` (`guard.ts`) sets what the block wrote under 1e-20 to 0. A test in the frame loop, as the comb has it,
made the delay 2.5 times as slow (1.32 → 3.28 µs, a cause in V8's code generation not found). `denormals.test.ts`: a filter
(Q 10 and 50, 12 and 24 dB, drive, `normal` and `high`), a comb, an EQ, a delay and a ping-pong fed one impulse and ten
seconds of silence hold no state under 1e-20; the delay and the ping-pong also under a buffer on `time` or `feedback` at
blocks of 1, 7, 100 and 128 (114 cases, each flush shown to fail its cases when taken out); at `res` 1 the filter rings
on, finite, at −6.0 dBFS after the first second, and does not grow. The flush moved no render: 61 of 61 sha256 equal to
the working set ([the list](../../measurements/engine-pi-i5/step-10-moved-renders.md)); measured by the review on decaying
noise, the outputs move under about −370 dBFS (the EQ at +18 dB and Q 10), and a block split now moves the three by up to
3.2e-19 (ADR-0012 rule 3's float tolerance). Taken back, bit for bit: the filter works `tanPiAt` out once while the cutoff
and key tracking hold still (`modulation/filter/res` 1.99 → 1.79 µs); the oscillator's unreachable sine branch in
`edgesVarying` (nothing measurable; the one in `crossings` is reachable and stays). Outside the step's named files, kept
because the Verification asks every scene at I4b's figure or below: step 8's LFO allocated 4.27 B a block in the probe's
*sets* (`mix` from `reseed`); `seedFromParams` is written out (`random.ts` exports `VOICE_STRIDE`), held equal to
`SeededRng(voiceSeed(...))` by a 224-comparison test, and *sets* reads 0.

[The cost pass](../../measurements/engine-pi-i5/cost-pass/README.md), A (`cc63c35`) B B A on 2026-12-17, load 2.9 to 5.9:
the flagship at one lane 15.95 and 16.06 µs a voice at `normal` (I4b 11.74, 11.87), 25.01 and 24.36 at `high`; the
review reproduced 16.1 to 17.5 and 25.1 to 26.1. No node row outside the five over 10% (delay 1.33 → 1.33, stereo
2.67 → 2.71, ping-pong 2.21 → 2.26, EQ 0.52 → 0.53). The five's plain rows, B against A, sorted: envelope 1.59, filter and
its stereo 1.28, comb stereo 1.22, comb 1.08, oscillator `fm` 0.76, LFO 0.62 (unexplained, no LFO arithmetic changed in
this step; its modulated rows 1.03 to 1.07), oscillator (a sine) 0.25; the modulated rows A and B are on the page (the
comb's damping 4.6× its constant, pitch 7.4×; the envelope's times 2.6×). Fifteen presets rise over 10% (the ten metal
drums, Glass Rain's pad, the flagship at 1, 4 and 8 lanes, unison-7): the oscillator's band-limited edges, established by
swapping one node file at a time for I4b's (clap 8.31 → 6.65 with I4b's oscillator, A 6.20; the flagship's 5.2 µs about
3.6 the oscillator, 0.5 the content's route onto the width, 0.45 the filter); 77 preset rows fall, not attributed but
*knocks*. No scene over 10% (demo 1 and 2 10.1% and 10.5% on the means, the oscillator by the swaps).

Left for step 12 (the plan's Verification): the probe's scenes are not all at I4b's figures, from before this step. The
review ran it three times on B, twice on A and once on HEAD: *power*'s first window reads 12.7 to 13.3 B a block in B and
HEAD and never in A, so its median reads 1.79 when a stray window lands second (A 1.64); *steal* 1.104 in every B run and
HEAD against 0.84 and 0.85 (step 5 had brought it to 0.85); *Drop* 4.74 against 0.84 and 5.39. No site found. Recorded:
the gate opens on an exact 0, so a delay or a ping-pong fed silence costs 11 to 13% more than A's (0.14 to 0.27 µs an awake
instance; a variant that skips zeros restores it and costs about 3.5% on noise; a delay sleeps after its tail); the EQ's
gain rows under a curve rise 6 to 11% (`highGain` 1.24 → 1.38 in the review's run, +6% in the campaign's); in a block with
a non-finite frame the delay's flush is skipped and the scrub runs; the envelope's per-frame tests, the LFO's per-frame
`fade` and the comb's in-loop flush (about 0.04 µs) kept, each with its reason on the page; ADR-0005 rule 3's 1.2× is far
from the comb's and the envelope's curve rows, as it was at I4b for the comb's damping (1.8×); no node row times a saw, a
pulse or a triangle, so the presets' cause was invisible in the node rows (a row each is proposed). For the owner: the
`smooth` math node (and perhaps `follower`) keeps feedback state without a flush, against the Goal's "every node"; and
whether ADR-0005 rule 4 should say a line may be flushed at the block's end over what it was given. For step 12: BACKLOG
X4 ("No node has one") and the Intel measurement; a gotcha for the per-frame test's cost in the delay; the baselines'
step-10 figures. Gate: typecheck clean, `npm test` 8151 passed, golden 184 exact, links resolve, every smoke group (283)
and the audio specs (37) passed on the step's code (tests and comments changed since). Commit `23d4746`; the working set retaken at it in `0fd7d5e` (61 of 61 hashes verified, golden 184 exact).

Step 11: the UI rows (junior; one review round with no blocker, two rework rounds by the same junior, the second on a
NaN the first brought in). *File → Sound quality…* under *Project tuning…* (`ui/quality/SoundQualityDialog.tsx`,
`quality-model.ts`, command `file.quality`): *Normal* and *High*, each with a line on its cost (*High* about 1.5 times
the CPU, step 10's flagship 16 against 25 µs) and the dip on a change while playing; a file at `draft` shows neither
checked and says so (decision 6); a choice is the store's `setProjectQuality`, one undo step. The export dialog's *File*
group has *Export at high quality*, off by default (decision 8); `optionsOf` adds `quality: 'high'` only when it is
ticked, and `export-audio.ts` hands the options to the `Bounce` as they are (traced by the review, held by
`export-model.test.ts`). The previews: the oscillator draws the pulse at its width and every wave from its `phase`; the
envelope its delay, hold and the three curves by the node's c·|c| arithmetic, and the release as the node runs it, from
the sustain level along the 1-to-0 segment (0.98 s at curve +1, 0.60 at 0 and 0.04 at −1 for a 1 s release from 0.6,
held against the rendered node; before, every release was drawn at its whole time); the filter all eight modes with
gain and slope through `filterResponseDb` (`dsp/nodes/filter-response.ts`, exported from `@core`), the node's trapezoidal
filter evaluated on the frequency axis with copies of its four constants, held to the rendered node within 0.1 dB in
every mode, both slopes, `res` up to 0.995 and gains ±12 (worst 0.0056 dB, the highpass; the review found 0.030 at ±24),
the cutoff and a point 1/24 octave each side sampled so a notch or a peak is drawn whole at any cutoff; the LFO its
`phase` and *smooth* (a stand-in, continuous in value and slope, leaving from 0), its triangle from the top as the node's
is (upside down before this step). `filter.node.ts` is unchanged: exporting its constants was taken back, since its frame
loop reads them (gotchas, "Measuring"). Every parameter I5 added to the four nodes is drawn at its definition's ends,
finite and inside the box, and the drawn ones differ between their ends. Rows: `ParamSpec.format: 'phase'` on the
oscillator's and the LFO's `phase`, so the row, the card and the tooltip show I3b's phase unit, and the row has I3b's
unit select, typed in degrees when they are chosen (no reader of `format` in core changes: `paramMeaning` tests only
`midiNote`). New tests: the dialog's model, the filter response against the node, the previews' ends, the phase row in
both units, `optionsOf`; `sound-quality.smoke.spec.ts` (the choice stored, one undo, kept across a reload; the export's
box unticked, then ticked without *Normalize*). Docs: `workbench.md`, `control-nodes-and-panels.md` (the pictures, the
phase rows), `audio-export.md` (the box, the option, "what you hear" unless ticked), `guide/tour.md`, `IDEAS.md` item 5.

What the reviews found and the rework changed: the release's length; the LFO's triangle; a notch or a peak lost between
samples (a notch at `res` 0.99 drawn anywhere from −36 to −0.2 dB as the cutoff moved); the checkbox and the degrees
field untested; `filterResponseDb` infinite at `res` 1 on the cutoff (now held to 120 dB); *random* and *smooth* at
phase 1 not drawn as at 0; then, from the first rework, NaN points at sustain 0 for 47 of 201 release curves (the curve's
time a hair over 1; now held to 0 to 1, with a sweep over sustain 0 and 1 and every curve), and *smooth*'s
one-point spike at a cycle's edge at two rates in 20,000 (its phase and its draw now from one floor). Recorded for the review after
the PI: the filter's picture is the `normal` response at every quality (at `high`, more than 10 dB apart near 20 kHz for
a cutoff of 15 kHz; `filterResponseDb` at twice the rate matches it within 0.0003 dB, so the fix is to hand the picture
the project's quality); with degrees chosen, the automation editor's point field still reads and takes turns, and the
phase rows' tooltips say "0 to 1 of a cycle" beside "0° to 360°". For the owner: the phase unit's default is still I3b's
turns, where the Design says degrees; and the library's preview still renders its own project at `normal` (step 4's
note). The gate installed Playwright's Chromium on this machine (`setup.md`'s once-only command).
Gate: typecheck clean, `npm test` 8176 passed (the first full run under a load of 34 timed out six tests in files the
step does not touch, which pass alone), golden 184 exact, links resolve, every smoke group (285) after the first rework
and the audio specs (37) on the first build, *pulse* (52) after the second; after the spike's one-line fix `npm test` 8175 passed, two load timeouts again
passing alone (16). Commit `18acc02`. The owner's two calls after it (phase in degrees by default; the library's preview at the open
project's quality, held by a spy on the `Bounce` in `library.test.ts`) are the commit after the ledger's: every smoke group
(285) passed, `npm test` timed out 16 tests under a load of 34, each file passing when run again.

Step 12: docs, baselines, the last listen's page (a senior for the code, a junior for the docs, in parallel, each in its own
checkout; one review round by all four reviewers, one blocker, one rework). **The code**: the math node's *Smooth* sets its
state to 0 under 1e-20 at the end of each run of frames (a block, a 16-frame stretch under a buffered `time`, a frame under
a buffered `mode` or `rate`); *slew* carries the flush without needing it. Old against new at most 1e-20 apart over every
mode, rate, block cut and buffer tried, and both example projects bit-identical (the review); the flush costs about 0.05 µs a
block (0.62 against 0.57), and the row's slow mode (0.80 to 0.87) is older than it. The harness gains
`node/oscillator/saw` and `/pulse` (0.42 and 0.53 µs beside the sine's 0.29, at 220 Hz), the allocation probe the same two,
both 0. **The docs**: `graphs-and-nodes.md`, `control-nodes-and-panels.md`, `example-projects.md`, `limits.md`,
`formats-and-versions.md`, `baselines.md`, the campaign's README, `common-changes.md`, `verification.md`, gotchas, ADR-0011
(EG25, the mipmap builder in Consequences), STATUS, I6's outline, the two reports. BACKLOG: X8, X20 and X26 are built and
gone, with their ids out of the code's comments; X39 is the mipmap builder; X40 holds what steps 1 to 10 recorded and had
no home. **The worklet**: five `steady` runs of *Drop*, no underrun, the first callback 1.239 to 1.568 ms (limit 2.127).
**The second listening check**: `listening-2.md`, 45 rows, and `render-listening-2.ts`, which makes its folder.

What the reviews found and the rework changed: row 32's two files were swapped (*same* and *differ*; the blocker); row 45's
restarts fell at four points of a block in turn, so its attacks were not alike (now 0.017 apart, 0.54 to 0.97 before); row 33
restarted on its saw's own edge, which hid the click it asks about: on a sine a restart under a `fade` jumps by up to
0.25 at a peak of 0.5, and the page now says so and asks; "every node flushes under 1e-20" was not true of the follower, the
level meter, the compressor (1e-300) and *Geiger* (1e-46). Kept: the probe's *live-arp-held* 0.90 and *switch-bypass* 1.06 in
one run of two (0 in the other, 0 collections; a window or two over 0, as in I4b). Left: the owner's listening check and
`render-references.ts --verify` after it. Gate: typecheck clean, `npm test` 8256 passed, golden 184 exact, links resolve, the
audio specs (37) passed, the smoke groups 284 of 285: one library test failed once and passed in eight reruns, three of them
with its whole group (BACKLOG V6). Node 24 and the nine longer time limits are a commit of their own. Commit `18b97af`.

Step 13: the five faults the review found (three seniors in parallel, each in its own checkout: the spares; the mute fade and
the presets; the predelay and the LFO; a junior for the docs and the listening page; one review round by all four reviewers,
one blocker, one rework of the LFO, then a review of the rework with no blocker and a docs review with two). **Four spares**:
on a full pool of 8, a chord of three and of four notes fades every voice it steals (−46.1 and −36.9 dBFS at the steal; −6.7
and −2.9 with two spares); 16 × 8 is 160 copies (144), and every shape builds 6 to 18% slower (16 × 8 +9 to 18%, 32 × 4 +6 to
12%, 8 × 1 +6 to 17%). **Mute and solo**: `MixFade`, the switch fade's rule (ADR-0008 rule 4), on the strip and on each send
to a return the track is blocked from; the largest step at a mute 0.80 → 0.0053 (a send 0.0059), silent 239 frames after;
the probe's `alloc/strip/mute-fade` 0. **The predelay** glides over 0.1 s (three one-poles, a four-point read); a sweep is
+0.7 dB above 4 kHz over the held value (+50 to +61 before); `modulation/reverb/predelay` costs 20.7% more (5.17 and 5.28 →
6.18 and 6.44 µs). **Presets**: `saveProjectPreset` reuses a stored copy only when everything the preset's values do not
restore is equal too, and drops a copy no preset uses. **The LFO** is not what the step's text says: a first version, the
straight-line carry of the text, overshot the range (up to 1.8 times the depth) and opened a note on a reused voice with a
burst (0.693 where a new voice gives 0.010; the blocker, found by the review and checked again by the orchestrator). The
rework is a 5 ms raised-cosine crossfade from the value last heard into the new cycle, which stays in range, and an optional
`silenced()` on the node interface (ADR-0005's listing, approved by the owner on 2026-12-18), called from `restartStage` on
every node of a voice that starts from silence; a node cannot tell that case from a restart while sounding. With it a reused voice is 2.7e-7 from a new one. Row 33's
steps at its restarts: 0.0063 to 0.0076 (0.066 to 0.249 before), −78.4 dBFS above 1 kHz around a restart (−29.3). The LFO
costs 7 to 14% more in the node runner; the modulation rows are unchanged.

What moved: of the 61 references *organ stab* only (its clicks at 4.0 s −32.4 → −69.4 dBFS, at 8.0 s −31.4 → −54.5;
[the list](../../measurements/engine-pi-i5/step-13-moved-renders.md)); `fade` 0 and every render without a restart are
bit-identical to before the step (240 node runs and two instruments, the review). Three mixer tests now read after the fade.
The listening page has 51 rows (33 rewritten as a pair, 46 to 50 for the step, 51 a tripwire), its folder 97 files, every
*after* byte for byte the step's code.

Left, each in the BACKLOG: the library's two other saves still share the sound's copy, which needs a decision on the bundle
format (L10); a fifth and a sixth stolen note in one chord still cut (−0.8 and +3.2 dBFS, X42); the steal's fade is a
straight line, which holds the four-note chord at −36.9 (X43); a predelay *jump* is now a 0.3 s swoop, 14 to 21 dB louder
than the tick it replaces (X44, row 51 asks the owner); a mute of a sub-bass tone thumps at 5 ms (X45); `silenced()` is not
called at a dormancy wake, and an LFO whose gate rises later than 5 ms into a reused voice's note plays the last note's cycle
until then (0.294 against 0.008, the same before the step; X47); the build test's buffer floor reads the whole process and
failed once in four full runs (5 of about 2,900 readings under load, with the old floor as with the new; T21); the strip has
no CPU row and the probe's new rows are printed, not asserted (T19, T20); wording proposals for ADR-0007 and ADR-0008 (X41).
Row 255's signing at I6 is reversed by row 350. Gate: typecheck clean, `npm test` 8305 passed, links resolve, the smoke groups
(285) and the audio specs (37) passed, golden 183 of 184 before the retake (*organ stab*, as meant) and 184 exact after it.
Commit `699f763`; the working set was retaken at it in the commit after (61 of 61 hashes verified, one fingerprint changed).

The second listening check, by measurement (after step 13; a senior for the measures, one review by `review-dsp` with two
blockers, two rework rounds, a second look with one blocker; a senior for the engine fix it found). **The measures**:
`tests/harness/hearing.ts`, with loudness by BS.1770-4 and seven readings that each can say two renders differ: a
simplified noise-to-mask ratio after BS.1387 (a full-scale sine taken as 100 dB SPL), the level of each band over 85 ms
within 40 dB of the frame, the pitch of steady partials, the level between the channels, their coherence, loudness, and
a click or a dropout that only one file has; and a description of a difference and a file's health. The first version
read the masking ratio alone and called a hi-hat 3 dB quieter in a mix the same (the review's blocker); the second
counted any band over the threshold in quiet and called an onset's scrap 56 to 82 dB under its note different (the
second look's). **The page**: 51 rows, 97 checks: 67 as expected, 15 taste, 10 near a threshold, 2 the folder cannot
answer, 3 not as expected: row 42's notch at *High* (BACKLOG X35's tripwire, fired by measurement: the band from 7.1 to
8.9 kHz 18.7 dB down; fixed in I6's step 11, [the analysis](../../active/REPORT-i6-high-dry-wet.md)), row 50's later stretch and row
8's storm (both two takes of the same interference; the owner's word above). No file has a sample that is not finite,
a true peak over 0 dBTP or a silent channel.

**A fault of step 13 it found**, row 49: a reverb just made or reset, with its predelay under a buffer (a route, an
automation), took the stored value and then glided to the buffer's first frame, a bend of about 4.5 semitones on the
row's tone over the first 0.45 s (−18.9 dBFS of difference on a signal of −16.7). It now takes the buffer's first frame
(`held.frame(0)`, as the gliding loop does); six tests that failed before; the comb does not have the fault (probed bit
for bit); no reference render moved, the reverb's probe rows 0, its modulated row's cost unchanged (5.94 to 6.08 µs).
Row 49's after was rendered again and equals the before over its first 0.5 s exactly.

What the measures cannot see is on the page, in both directions: towards *the same*, a vibrato's depth on a pure sine,
a change more than 40 dB under its frame within one frame, a dip shallower than 20 dB; towards *different*, two takes of
random or interfering material, and no masking in time beyond a frame. Left for I6's pass over the references, which
uses the same measures. Gate: typecheck clean, `npm test` 8348 passed, golden 184 exact, the smoke groups (285) and the
audio specs (37) passed, links resolve, `render-references.ts --verify` 61 of 61 at the commit. Commit `7efc660`.
