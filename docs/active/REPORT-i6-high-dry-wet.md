---
status: active
date: 2026-12-18
note: "Analysis for I6's step 11: why a sound mixed with its own filtered copy dulls at High quality (BACKLOG X35's second half), four ways to fix it, and the one recommended. The owner left the call to the planner on 2026-12-18. Nothing here is built; the code was read at 515ee6e."
---
# High quality: a filter beside its own dry signal

## What happens

At *High* the filter runs at twice the sample rate. Its input goes up and its output comes down through the halfband
in `src/core/dsp/aa/halfband.ts`, two chains of first-order allpasses. That halfband adds no whole-frame delay, which is
why ADR-0011 rule 3 chose it, but it turns the phase more the higher the frequency: the round trip is 2.32 frames late
up to a few kHz, 2.98 at 10 kHz and 8.44 at 20 kHz (48 kHz). A signal that took the round trip and a copy that did not
are half a cycle apart near 9.6 kHz, so their sum cancels there. The halfband's own test measures −91.8 dB at 9584 Hz
for an exact half-and-half sum of a sine, and flat when the copy takes the same chains. On noise, I5's measured
listening check reads the band from 7.1 to 8.9 kHz 18.7 dB down, deep enough to hear
([row 42](../measurements/engine-pi-i5/listening-2-measured.md)).

Where the two meet, read from the code:

* a wire the user draws round a filter (a dry path into a sum, a *Crossfader* or a *Selector*): **this is the fault**;
* the 5 ms bypass fade of a filter (`switch-bypass.ts` mixes the node's output with its raw input): there for 5 ms,
  accepted in `filter.node.ts`'s own comment;
* nowhere else today. The oscillator at *High* only comes down, and has no input to be beside. The effects with a
  `mix` (delay, ping-pong, compressor, comb, reverb) are not oversampled, so their dry and wet sides see the same
  phase. The filter has no `mix`.

Nothing in the engine aligns parallel paths. `latencySamples` exists on the node definition, no shipped node declares
one, and the only thing that reads it is the bypass line, which delays a bypassed node's own dry path
(`plan.ts`, `stage-build.ts`, `switch-bypass.ts`). *Normal* is not touched by any of this: nothing is oversampled there.

## Four ways

| | What | Fixes the notch | Cost | Risk |
|---|---|---|---|---|
| A | A linear-phase (FIR) halfband, and every parallel path delayed to match | Yes | About 46 frames (1 ms) of delay for each filter in a path, by a Kaiser estimate for 70 dB and this transition; several times the halfband's 0.67 µs a block; envelopes and LFOs then lead the audio unless they are delayed too | New machinery in the executor for delays on wires, in the code that dormancy, switching and installs made fragile in I4 |
| B | **The parallel path takes the same allpass chains**: where audio paths with different counts of round trips meet, the planner puts a round trip on the ones with fewer | Yes, exactly (the halfband's test) | 0.67 µs a block for each path so treated, a voice; no delay at all | The planner has to count round trips along paths, through modules as it already sums latency; small if the round trip is an ordinary node the planner inserts |
| C | A `mix` on the filter (its dry side through the same chains inside the node), and a note that a drawn dry wire dulls at *High* | Only for patches that use the new parameter | One more pass down | A trap stays in the patcher, and every patch with a drawn dry path keeps the fault |
| D | A linear-phase downsampler for the bounce only (X35's own note) | No: with nothing delayed to match, a 46-frame delay beside a dry path notches every 1 kHz | | Makes an export differ from what was heard |

## Recommended: B, as a node the planner inserts

**The rule.** For each audio buffer the planner knows how many halfband round trips its path has taken (a filter at
*High* adds one; an oscillator none; a module use adds its inner path's, the way `plan-scopes.ts` sums latency). Where
audio inputs with different counts meet (a `PlanSum`, or a node with two or more audio inputs), each input with fewer
gets the difference as round trips. Parameter inputs, routes and control wires are not counted and not treated.

**How it runs.** The round trip is a node like any other (a definition that is not in the palette: up and down through
the halfband with no core, six state values a channel), which the planner places on the wire in the plan, not in
the user's patch. Then voices, lanes, dormancy, tails, installs and the allocation rules apply to it as to a filter,
and the executor gets no new code. Its id comes from the wire it sits on, so an install matches it and keeps its
state.

**What it costs.** Nothing at *Normal*: no count differs, the plan is the same, every golden render exact. At *High*,
0.67 µs a block and voice for each treated path, against 2.9 for the filter itself.

**What it does not do.**
* It does not straighten the phase: at *High* everything that passed a filter is still up to 8 frames (0.17 ms) late
  at 20 kHz. That is far under what is heard on its own; it was audible only as the notch.
* It works inside one graph. The same signal reaching a sum by two *tracks* with different counts (a track that
  reads another track's audio) is not treated. Recorded as a tripwire in the backlog when the step is built.
* The bypass fade's 5 ms stay as they are. The bypass line could take the chains too; decide in the step, on cost.

**The check.** Listening row 42's patch (noise, half dry and half through a lowpass at 20 kHz) at *High*: every
third-octave band up to 16 kHz within 1 dB of *Normal*. A *Crossfader* and a *Selector* between a filter and its
input the same. A module with a filter inside, beside a dry wire, the same. Every *Normal* render exact; the plan of
every shipped graph at *Normal* unchanged. The allocation probe 0 for the new node. `review-dsp`.

## X35's other half: higher peaks at High

The same phase turn raises the peaks of the oscillator's waves at *High* (a saw at 110 Hz 1.42 against 1.11), so an
export at *High* of a mix near 0 dBFS can clip where *Normal* does not. B does nothing for that. A linear-phase
decimator in the oscillator alone would (the oscillator has no input, so its delay of about 23 frames needs nothing
aligned if every oscillator at *High* takes it, *Lo-fi* ones included), at about twice the oscillator's cost at
*High*. Its tripwire has not fired. **Decide by measurement, in the same step:** render every shipped scene at *High*
and at *Normal* and compare true peaks. If any scene that stays under 0 dBTP at *Normal* goes over at *High*, build
the decimator; if none does, the tripwire stays and the export dialog's peak reading is enough.

## For the owner, in software terms

Two copies of a signal took different routes and arrived slightly out of step at high frequencies, so they partly
cancel when added. Option A makes every route equally slow and needs new plumbing to delay the fast ones. Option B
sends the fast copy through the same detour, so both arrive in step, with no added delay and no new plumbing: the
detour is a small ordinary node the compiler adds where needed. It only ever runs at *High*.
