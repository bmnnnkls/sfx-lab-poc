# Engine PI, I4b step 7: the renders that changed

**Question.** Which of the 61 reference renders differ after I4b step 7 (sleep: an effect whose input is silent stops after
its tail; the plan's [step 7](../../archive/engine-pi/PLAN-engine-pi-i4b-switching-off.md), decision 23: "listed with their largest
difference and accepted by the owner when all are under −80 dBFS") from [I4a's references](../engine-pi-i4a/references.json)?
Steps 1 to 6 left every render exact.

**Answer.** Six, all far under −80 dBFS; the other 55 within 1e-6 (at or under −135 dBFS):

| Render | Largest difference | dBFS |
|---|---|---|
| low-light/scene-2-groove | 6.14e-6 | −104.2 |
| low-light/scene-3-stab | 6.02e-6 | −104.4 |
| glass-rain/scene-2-rain | 3.15e-6 | −110.0 |
| glass-rain/scene-3-glass | 3.29e-6 | −109.6 |
| glass-rain/scene-4-garden | 3.12e-6 | −110.1 |
| glass-rain/scene-5-storm | 3.49e-6 | −109.1 |

**Why.** Effects in returns and insert graphs now sleep once their input has been silent for longer than their declared tail,
and what is left of a tail at that point is cut (the Design's "What sleep cuts"). The figures were confirmed by two DSP reviews
rendering all 61 sample by sample against the I4a WAVs; every render passes the settled check, all lengths are equal.

**Method.** `npm run golden` (exact) against I4a's references at step 7's tree, then `GOLDEN_EXACT=0` (184 passed). The set was
retaken at 3b943a0 with `render-references.ts` into this folder (`references.json`, `fingerprints/`; `MEASUREMENTS_CAMPAIGN`
in `tests/harness/references.ts`); `npm run golden` passes exact against it (184). Machine: Apple M3 Pro, 48 kHz, 128-frame
blocks.
