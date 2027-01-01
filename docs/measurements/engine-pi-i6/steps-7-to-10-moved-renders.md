# Engine PI, I6 steps 7 to 10: the renders the content rebuild moved

**What this is.** The shipped content rebuilt on routes and the new parameters (Low Light, Glass Rain, the Starters, the demo
project; [plan](../../active/PLAN-engine-pi-i6-release.md)), every render of the reference set (61) against the set before
(`699f763`), by the [hearing measures](../../dev/verification.md#hearing-measures). The engine is the same on both sides: only
content changed.

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts <folder>
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-hearing.ts renders/699f7639647f4f33f4019d9d81befdeebfa7ea42 <folder>
```

## Summary

61 renders: **35 identical, 26 moved, all 26 the same by the measures**, 0 open, 0 different. No peak or loudness moved by
0.01 dB, no seed moved and the same notes fall. Against the golden fingerprints none is over a tolerance.

| Render | Random source | Verdict | Worst noise-to-mask ratio (over 0 dB is audible) | Largest change of a band |
|---|---|---|---|---|
| `low-light/scene-1-intro` | yes | same | −80.9 dB | +0.00 dB |
| `low-light/scene-3-stab` | yes | same | −55.3 dB | +0.00 dB |
| `low-light/scene-4-hook` | yes | same | −57.2 dB | −0.00 dB |
| `low-light/scene-5-break` | yes | same | −62.2 dB | −0.00 dB |
| `low-light/scene-6-build` | yes | same | −57.2 dB | −0.00 dB |
| `low-light/scene-7-drop` | yes | same | −54.6 dB | −0.00 dB |
| `low-light/scene-8-outro` | yes | same | −79.4 dB | −0.00 dB |
| `glass-rain/scene-1-fog` | yes | same | −29.4 dB | −0.04 dB |
| `glass-rain/scene-2-rain` | yes | same | −22.2 dB | −0.07 dB |
| `glass-rain/scene-3-glass` | yes | same | −22.3 dB | −0.11 dB |
| `glass-rain/scene-4-garden` | yes | same | −22.6 dB | −0.10 dB |
| `glass-rain/scene-5-storm` | yes | same | −21.9 dB | −0.12 dB |
| `glass-rain/scene-6-clearing` | yes | same | −20.2 dB | −0.08 dB |
| `starters/expressive-lead` | no | same | −81.0 dB | −0.00 dB |
| `starters/fm-bell` | no | same | −36.1 dB | −0.01 dB |
| `factory/effects/tracks/wander` | yes | same | −64.6 dB | +0.00 dB |
| `factory/generative/bells` | yes | same | −18.1 dB | −0.05 dB |
| `factory/generative/drops` | yes | same | −35.9 dB | +0.02 dB |
| `factory/generative/ticks` | yes | same | −97.2 dB | +0.00 dB |
| `factory/keys-and-synths/organ-stab` | yes | same | −35.9 dB | +0.01 dB |
| `factory/keys-and-synths/pad` | no | same | −71.3 dB | −0.00 dB |
| `factory/starters/expressive-lead` | no | same | −81.0 dB | −0.00 dB |
| `factory/starters/fm-bell` | no | same | −36.1 dB | −0.01 dB |
| `factory/textures/drone` | yes | same | −80.0 dB | −0.00 dB |
| `factory/textures/rain` | yes | same | −96.7 dB | −0.00 dB |
| `factory/textures/wind` | yes | same | −97.3 dB | −0.00 dB |

## Off the references' settings

The references play the patches as shipped. `review-dsp` rendered about 1000 more pairs, old content against new on one engine:
every panel knob that feeds a changed structure at both ends and in combination, sweeps and jumps, extreme keys, velocities down to
0, stealing, mono and legato, *High*, 44.1 kHz, Randomize. All the same but these, kept, and *Velocity level* of the *Expressive lead*
under a stepped automation lane, *open* (0.6 dB in a band):

* **The highest keys of two patches.** An octave that was an *Add* before the pitch's clamp at 135 is now the oscillator's
  `detune`, after it. The *Sine sub* on keys 124 to 127 and the Organ on keys 123 to 127 measure *different* (the octave at 21.1 kHz
  and up where it was held at 19.9); the Organ's key 0 is *open* (−0.71 LU at about −66 dBFS). Keys 0 to 123 and 5 to 122 are the same.
* **Two stepped knobs turned live.** *Breath* (Glass Rain's pad) and *Motion* (Low Light's drone) now set the modulator's own `depth`,
  which ramps over a block, where the old product jumped at its start. *Breath* from 0 to 3 in one jump is *different* for 0.02 s
  (−2.72 dB at 4.1 kHz), dragged it is *open* (at most 0.79 dB); *Motion* is at worst *open*. The step in the signal is smaller than before
  (the largest second difference 2.3e-2 to 1.4e-3 on the pad), and two blocks later old and new agree to 2e-5.

Nobody has listened: the verdicts are the measures'.
