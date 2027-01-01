# Engine PI, I6: hardening and release

What I6 measures ([plan](../../active/PLAN-engine-pi-i6-release.md)). Machine for every timing: Apple M3 Pro (12 cores), 48 kHz,
128-frame blocks.

| Path | What it holds |
|---|---|
| This page | The content rebuild's CPU |
| [steps-7-to-10-moved-renders.md](steps-7-to-10-moved-renders.md) | The renders the content rebuild moved, by the hearing measures, and what was rendered off the references' settings |
| `references.json`, `fingerprints/` | The working set of 61 reference renders, retaken in the commit after the rebuild, which `npm test` and `npm run golden` compare against; its `commit` field names the commit |

## Steps 7 to 10: the scenes' CPU

The old content (`8da7495`) against the rebuilt one on the same engine, `engine-cpu` and `engine-presets` only, one run at a time
and interleaved (`review-performance`, 2027-01-01): the scenes four runs a side, the presets two.

| Rows | Old (ms a block) | New | Change |
|---|---|---|---|
| Low Light, 8 scenes | 0.150 to 0.237 | 0.149 to 0.232 | −0.5 to −4.4% |
| Glass Rain, 6 scenes | 0.138 to 0.187 | 0.131 to 0.176 | −1.6 to −5.9% |
| The demo project, 4 scenes | 0.010 to 0.030 | 0.010 to 0.030 | −0.1 to −1.9% |
| The Starters | 0.025 | 0.024 | −2.6% |
| `scene/arpeggio`, unchanged | 0.731 | 0.679 | −7.1% |

**No row is higher beyond the noise, and the scenes cannot be called cheaper**: a patch that did not change reads 7% lower on
the new side and most unchanged presets 4 to 9%, a bias of the set-up (probably where the old copy lay; not tested). Only
the *DJ filter* falls well past it (18.8 to 15.0 µs held); the *Expressive lead*, *Sine sub* and *Pad* a voice fall 12 to 13%.
Every Factory voice is at most 18.9 µs (*organ stab*), the flagship's 16.2, under the 40 µs budget. The raw runs were not kept.
