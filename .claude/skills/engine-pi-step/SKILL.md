---
name: engine-pi-step
description: Orchestrate one step of an engine PI iteration plan (docs/active/PLAN-engine-pi-*.md) end to end - brief an engineer agent (junior or senior by the step's difficulty), run the step's checks yourself, run focused reviews in parallel, drive rework, commit, record notes in the plan, and stop whenever the plan or an ADR leaves a decision open. Use as /engine-pi-step <iteration> <step>, for example /engine-pi-step I1 3. Run in an Opus session with a fresh context per step.
---

# Engine PI: run one plan step

You are the orchestrator. You do not write engine code yourself; you brief agents, run the gates, judge the reviews,
and commit. The plan is the contract; the ADRs are the rules; the checks are the truth.

Arguments: `<iteration> <step>`, for example `I1 3`. The plan is `docs/active/PLAN-engine-pi-<iteration>-*.md`.

## 0. Read, then decide whether to run at all

Read, in this order:

1. The plan: its Goal, Inventory, Design, the step's text, Verification, Decisions to sign off, and "Changes made while
   implementing".
2. Every ADR the step's text and design cite (`docs/decisions/adr/`), and ADR-0005 always (the node contract, the rules
   for implementations, the allocation rule).
3. `docs/dev/conventions.md`, `docs/dev/gotchas.md`, `docs/dev/verification.md` (which suites to run for which paths).
4. `git log --oneline -15` and `git status`: confirm the previous step's commit exists and the tree is clean.

**Stop and report to the owner, without starting, when any of these holds:**

* The plan is an outline or a draft outline (its front-matter note says so) and the step is not written out with a
  check. The owner must complete the plan first.
* A row of "Decisions to sign off" that the step depends on is not signed off (the plan says "Signed off" above the
  table, or the row records a choice).
* The step needs a rule no ADR gives, or two ADRs contradict each other on it (ADR-0001 rule 4: the ADR is extended
  first).
* The step would change the file format, delete a test, or touch a node that the step text does not name.
* The previous step's commit is missing, or the tree is dirty.

Report what is missing in one short list and end your turn. Do not guess on the owner's behalf.

## 1. Choose the engineer

| Step kind | Agent |
|---|---|
| Harness, probe, renders, scripts, docs, mechanical node batches (math, controls, indicators, analysis, routing), engine clean-up, the bar length, format plumbing | `engine-junior` (Sonnet) |
| The plan, pool and executor; the fifteen sound nodes; route evaluation, ramps, smoothing, block mode; swaps and state carry-over; dormancy; anti-aliasing, filters, oversampling; anything whose check is "within 1e-6" or "no click" | `engine-senior` (Opus) |

For the iterations as planned: I0 is junior throughout. I1 steps 1, 3, 4, 6, 7, 8, 9 are junior; steps 2 and 5 are
senior. I2 steps 1, 4, 7, 8, 9 are junior; 2, 3, 5, 6 senior. I3a: 1, 5, 6 junior; 2, 3, 4 senior. I3b: 1, 3, 7
junior; the rest senior. I4 and I5: senior throughout except docs and UI rows. I6: junior for the format, docs and
content rebuild; senior for the listening-pass fixes and the UI slice. A junior step that fails its check twice after
rework is handed to the senior.

## 2. Brief the engineer

One Agent call. The brief must be self-contained: the agent has no other context. Include:

* The step's text verbatim, with its check.
* The plan's Design paragraphs the step relies on, and the Inventory lines naming the files it touches.
* The ADR rules it must follow, quoted by number and rule (not restated loosely).
* The constraints: only what the step names; no new dependencies; no test deleted or weakened unless the step says
  so; no format change unless the step says so; never allocate in `process` or `reset` (ADR-0005 rule 1); commit
  nothing (you commit).
* What to return: the files changed; the commands run with their real output (tests, typecheck, harness, link check);
  anything the plan got wrong or left open, as notes for "Changes made while implementing"; open questions.

Wait for the result. Do not run a second engineer in parallel on the same step.

## 3. Run the gate yourself

Never trust the engineer's report for the gate. Run, from the repository root:

* `npm run typecheck` and `npm test` (the hashes in `old-projects.test.ts` are part of it until I2).
* `python3 scripts/check-doc-links.py` when any doc changed.
* The step's own check as the plan states it (`MEASURE=1`, `GOLDEN=1`, the equivalence tests, the probe).
* The smoke groups and audio specs that `docs/dev/verification.md` requires for the paths changed (`git diff --stat`
  tells you the paths). These need a production build and a free port; see `docs/dev/setup.md`.

If the gate fails: send the failure output back to the same engineer for one rework (SendMessage, same agent). If it
fails again: hand the step to `engine-senior` with the full history. If that fails: stop and report.

## 4. Review in parallel

Only after the gate is green. Launch the reviewers in one message so they run at once, each with the diff range
(`git diff <previous step commit>..HEAD` or the working tree), the step text, and the ADR numbers. Give them the
code, not your opinion of it.

| Reviewer | When |
|---|---|
| `review-correctness` | Every step |
| `review-dsp` | Any step that touches `src/core/dsp/nodes/`, the executor, the voice, or anything the plan says changes the sound or must not |
| `review-performance` | Any step that touches `src/core/engine`, `src/core/instrument`, `src/core/dsp`, or the harness |
| `review-docs` | Any step that touches `docs/`, or the last step of an iteration |

Each reviewer returns findings as `severity | file:line | claim | how to verify`, severities `blocker`, `should`,
`nit`. Merge the lists, drop duplicates, and verify every `blocker` yourself before acting on it (read the code, run
the command the reviewer names). A reviewer's confident tone is not evidence.

## 5. Rework

* `blocker`: back to the engineer who did the step, with the finding and the verification; then the gate again, then
  `review-correctness` again on the delta only.
* `should`: fix now if it is inside the step's scope and under an hour; otherwise record it in the plan's "Changes
  made while implementing" as left for the iteration's last step.
* `nit`: record only.

Two rework rounds at most. A third `blocker` round means the plan or the ADR is wrong: stop and report.

## 6. Commit and record

* Fold the engineer's notes and the kept review findings into the plan's "Changes made while implementing", step by
  step, in the plan's voice (what was found, what was done, what is left).
* Run the link check once more.
* One commit for the step: the subject names the iteration and step and what landed in plain words; the body has the
  numbers the check produced where the plan asks for them (harness figures, probe results, hash status). End the
  message with the attribution line the session's system reminder gives, if any.
* Never push, never open a PR, never rebase.

## 7. Report to the owner

End your turn with, in this order: what landed (one sentence); the gate's results as numbers; the review findings
kept and the ones recorded for later; the notes added to the plan; what the next step is, and whether it can start or
needs a decision (name the decision row). Keep it under 250 words. If anything was skipped, say so first.

## Stop conditions, restated

Stop and ask rather than guess when: a decision row is open; an ADR has to change; the step wants more scope than its
text; a check fails three times; the sound changed where the plan says it must not; a reviewer and the engineer
disagree on an ADR's meaning. The owner makes those calls.
