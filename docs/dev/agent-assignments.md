# Which agent takes which plan step

Read by the `implement-plans` skill (`.claude/skills/implement-plans/SKILL.md`) before it briefs an engineer. The agents are in
`.claude/agents/`: `junior-engineer` (Sonnet), `senior-engineer` (Opus), and the reviewers `review-correctness`
(Opus), `review-dsp` (Opus), `review-performance` (Sonnet), `review-docs` (Sonnet).

## The rule

* **Junior**: a step whose text says exactly what to build and whose check is mechanical (tests green, a number
  recorded, a file exists): harnesses, probes, scripts, plumbing, mechanical node batches, format fields and
  sanitizing, docs, UI rows that follow an existing pattern.
* **Senior**: a step that leaves design judgment to the implementer, or whose check is "within 1e-6", "bit for bit",
  "0 allocations", "no click", "matches by listening": executors and compilers, the sound nodes, parameter
  evaluation, swaps with state carry-over, dormancy, DSP (anti-aliasing, filters, oversampling), anything the plan's
  risk table names.
* A junior step that fails its check twice after rework goes to the senior with the full history. A senior step that
  fails three times stops the run: the plan or an ADR is wrong.

## Models

The owner's rule (2026-11-29): Fable is for planning sessions and for analysis or guidance where Opus struggles, not
for implementing or testing.

* The coordinator (`implement-plans`) runs in an Opus session, as the skill says.
* Engineers and reviewers run on the model their definition names (`.claude/agents/*.md`). The coordinator never
  passes `model: "fable"` to an engineer or a reviewer.
* Fable is passed only for: writing or completing a plan, the analysis of a mechanism whose rework keeps producing
  blockers (`REPORT-i4b-module-boundaries`, `REPORT-i4b-dormancy`), and guidance the owner asks for. Its output is a
  report; an Opus senior builds from it.

## Context

* One engineer per step part. Resume it for the step's rework while its context is under about 300k tokens (the
  `subagent_tokens` of its last notification); past that, after a usage-limit stop, or when the step is done, spawn a
  fresh one with a handover (the diff, the last report condensed, the open items). A fresh engineer per step by
  default. (Step 7: two resumed engineers reached 965k and 560k; their fresh replacements finished at 275k and 297k.)
* A report to the coordinator stays under about 800 words plus its tables of numbers: what changed, the real output,
  the open questions. Long traces, logs and per-cell lists go to a file in the scratchpad, named in the report. The
  reports are what fills the coordinator's context.
* The coordinator starts a fresh session after each committed step once its own context is past half (the skill's
  rule); the ledger resumes it.
* A brief quotes the step, the Design paragraphs and the ADR rules it needs, and names the ledger entries to read. It
  does not say "read the plan in full": the ledger is the coordinator's record, not the engineer's reading.

## Who runs which checks

Each check runs once, by the role that owns it. The final standard does not change; only who runs a check and how often.

| Role | While working | Once, before reporting |
|---|---|---|
| Engineer | `npm run typecheck`; the test files it touches (`npx vitest run <files>`) | `npm test`; `npm run golden`; the step's own check; a measurement only where the step's check names one, one run (the probe for the rows the step touches; a CPU pair the check names), no A/B batches against HEAD |
| Coordinator (the gate) | — | `npm run typecheck`, `npm test`, the link check, the step's check as written; smoke and audio specs by `verification.md`'s map, once per step after the last rework, not per round |
| `review-performance` | — | the harness A/B against the commit before and the allocation probe: the only role that times scenes and presets |
| Other reviewers | focused renders and the test files that hold their claims | no full suites |
| Rework round | the delta's tests | `npm test` once; the reviewers on the delta only |

## Reviewers by what the step touched

| Paths changed | Reviewers |
|---|---|
| Anything | `review-correctness` |
| `src/core/dsp`, `src/core/instrument`, `src/core/engine`, `src/audio`, or a step the plan says changes the sound or must not | `review-dsp` |
| `src/core/dsp`, `src/core/instrument`, `src/core/engine`, `src/audio`, `tests/harness`, `tests/measure` | `review-performance` |
| `docs/`, or the last step of a plan | `review-docs` |

A UI step (`src/ui`, `src/state`, `src/app`) gets `review-correctness` and `review-docs`; the smoke groups in the gate
are its behavioural check.

## Assignments per plan

Step numbers follow each plan's Steps section. Outline plans are assigned when they are completed.

| Plan | Junior | Senior |
|---|---|---|
| [I0, the safety net](../archive/engine-pi/PLAN-engine-pi-i0-safety-net.md) | 1–8 | — |
| [I1, the node contract](../archive/engine-pi/PLAN-engine-pi-i1-node-contract.md) | 1, 3, 4, 6, 7, 8, 9 | 2 (pool, plan, executor), 5 (the sound nodes) |
| [I2, modulation](../archive/engine-pi/PLAN-engine-pi-i2-modulation.md) | 1 (v16, the renames), 2 (the wire's fields), 9 (telemetry), 10 (the patcher), 11 (goldens, docs) | 3 (derives), 4 (tables, ramps), 5 (audio rate), 6 (smoothing), 7 (block mode), 8 (the newest voice) |
| [I3a, channels](../archive/engine-pi/PLAN-engine-pi-i3a-channels.md) | 1 (the layout module), 6 (layouts at the ends), 7 (UI, docs, references) | 2 (channels per wire), 3 (the override), 4 (instruments at N), 5 (the nodes) |
| [I3b, voices, pitch, tuning](../archive/engine-pi/PLAN-engine-pi-i3b-voices-pitch-tuning.md) | 1 (settings through the model), 7 (tuning), 8 (UI, docs, baselines) | 2 (the pool), 3 (the facts), 4 (the sampler, the comb, `fm`), 5 (the oscillator, the filter, the content), 6 (lanes) |
| [I4a, the life cycle](../archive/engine-pi/PLAN-engine-pi-i4a-life-cycle.md) | 7 (docs, baselines, the trace's steady runs) | 1 (plans in the commands), 2 (builds), 3 (the install, the duck), 4 (background voices), 5 (whole blocks), 6 (note events) |
| [I4b, switching parts off](../archive/engine-pi/PLAN-engine-pi-i4b-switching-off.md) | 9 (the patcher), 11 (docs, baselines) | 1 (the model, the compiler's switch, the control targets, the signatures), 2 (switching nodes off and on, the first block), 3 (bypass), 4 (module scopes), 5 (note effects and modules), 6 (dormancy), 7 (sleep, tails), 8 (the routing nodes), 10 (the cost pass) |
| [I5, the DSP kit](../archive/engine-pi/PLAN-engine-pi-i5-dsp-kit.md) | 1 (the measures, the figures before), 4 (the quality setting, model to setup), 11 (the UI rows), 12 (docs, baselines) | 2 (the edges, the sine, the tan), 3 (ADAA, the halfband), 5 (the oscillator), 6 (the filter), 7 (the envelope), 8 (the LFO, the words for a bar), 9 (the comb), 10 (denormals, the cost pass), 13 (the five faults; its docs and listening page a junior's), the measures of the second listening check |
| [I6, release](../active/PLAN-engine-pi-i6-release.md) | 1 (the deploy by tag), 4 (a visitor of the old site), 14's rows, 15 (docs) | 2 (v16 strict), 3 (the bump), 5 (goldens permanent and the gate), 7 to 10 (the content rebuilt), 11 (the engine's leftovers), 12 (the measured listening pass), 14 (the modulation UI's design) |

For UI redesign rounds and other plans not listed, apply the rule above and add a row here when the plan is signed
off.
