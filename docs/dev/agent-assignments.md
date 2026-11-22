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
| [I4b, switching parts off](../active/PLAN-engine-pi-i4b-switching-off.md) | 9 (the patcher), 11 (docs, baselines) | 1 (the model, the compiler's switch, the control targets, the signatures), 2 (switching nodes off and on, the first block), 3 (bypass), 4 (module scopes), 5 (note effects and modules), 6 (dormancy), 7 (sleep, tails), 8 (the routing nodes), 10 (the cost pass) |
| [I5, the DSP kit](../active/PLAN-engine-pi-i5-dsp-kit.md) (draft) | docs and UI rows | everything else |
| [I6, release](../active/PLAN-engine-pi-i6-release.md) (draft) | the format, the docs, the content rebuild | the listening-pass fixes, the UI slice |

For UI redesign rounds and other plans not listed, apply the rule above and add a row here when the plan is signed
off.
