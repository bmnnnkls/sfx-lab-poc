# Engine PI, I5 step 10: the renders the flush moved

**What this is.** Every render of the reference set (61) rendered with step 10's working tree, compared with the working set
(`references.json` here, commit `2fd3a1d`), render by render: the largest frame difference, and the golden harness's own check
between the two. Step 10 adds ADR-0005 rule 4's denormal flush to the EQ (its state, at the end of each run of frames) and to the
delay's and the ping-pong's loops (what is written into their lines), and three changes of the cost pass that are bit for bit by
construction (the filter's `tan` once a block while its cutoff holds still, two unreachable sine branches out of the oscillator, and
the LFO's seeding written out: `lfo.node.ts`'s `seedFromParams`, equal to `SeededRng(voiceSeed(...))`, held by the 224-comparison case in
`lfo.node.test.ts`).
The step's check: the renders the flush moves differ by less than −200 dBFS, and are listed.

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts renders/i5-step10
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-render-sets.ts renders/2fd3a1d22ca4ebe29befe762073fe8a37cdb0088 renders/i5-step10 <out.json>
```

## Summary

61 renders: **61 identical, 0 moved.** Every frame of every render is the working set's (largest difference 0), and every WAV's
sha256 is the working set's (`shasum -a 256` over both folders, 61 of 61 equal; the renders are 32-bit float). So no list of moved
renders, and nothing for the −200 dBFS bound to hold.

Why none moved: a value is flushed only once it is under 1e-20 (−400 dBFS), and in the content's renders no EQ state and no value
written into a delay's or a ping-pong's line falls there while the render lasts: their inputs are never digital silence for the
seconds it takes (a delay at its defaults, feedback 0.4 a round of 0.3 s, takes about 15 s to bring an echo from full scale to
1e-20). Where a value does fall that far, a flush changes the node's output by under about −370 dBFS, well
inside a 32-bit float's step at any audible level: a flushed state keeps ringing through the filter and the feedback, so the change is
not the flushed value's own size. As measured by the step's DSP review (HEAD against the working tree, noise decaying 10 dB per 4800
frames): the EQ (lowFreq 20, lowGain +18, midFreq 200, midGain +18, midQ 10, highGain −18) by at most 2.98e-19 (−370.5 dBFS); the
ping-pong at 1 ms, feedback 0.95, 3.77e-20 (−388.5); the delay, same, 2.80e-20 (−391.0). With blocks of 37, 128, 5 and 64 frames the
outputs move by up to 3.2e-19 between block splittings (at HEAD they were identical); ADR-0012 rule 3 allows it, "within float
tolerance where block cuts differ". The cases the flush is for are the node's own test
(`src/core/dsp/nodes/denormals.test.ts`): one impulse, then ten seconds of silence.

`npm run golden`: 184 exact against the working set, so the working set stands as it is; retaking it at the step's commit only
renames its commit.
