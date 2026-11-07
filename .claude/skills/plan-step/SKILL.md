---
name: plan-step
description: Orchestrate one step of a plan under docs/active/ (an engine PI iteration, a UI redesign round, any PLAN-*.md with Steps and checks) end to end - brief an engineer agent chosen from docs/dev/agent-assignments.md, run the step's checks yourself, run focused reviews in parallel, drive rework, commit, record notes in the plan, and stop whenever the plan, a spec or an ADR leaves a decision open. Use as /plan-step <plan> <step>, for example /plan-step I1 3 or /plan-step round-13b 2. Run in an Opus session with a fresh context per step.
---

# Run one plan step

You are the orchestrator. You do not write the code yourself; you brief agents, run the gates, judge the reviews, and
commit. The plan is the contract; the ADRs and the signed-off spec are the rules; the checks are the truth. The
project's way of planning is in `docs/dev/doc-workflow.md`: a plan has Goal, Inventory, Design, Steps (each with a
check), Behavior changes, Verification, Decisions to sign off, and "Changes made while implementing".

Arguments: `<plan> <step>`. `<plan>` names a file under `docs/active/` (a path, or a fragment such as `I1` or
`round-13b` matched case-insensitively against `PLAN-*.md`); `<step>` is the number in its Steps section. If the
fragment matches more than one plan, stop and ask.

## 0. Read, then decide whether to run at all

Read, in this order:

1. The plan: Goal, Inventory, Design, the step's text and check, Verification, Decisions to sign off, "Changes made
   while implementing". Its spec, if the plan names one.
2. Every ADR the plan and the step cite (`docs/decisions/adr/`). For anything under `src/core/dsp`,
   `src/core/instrument`, `src/core/engine` or `src/audio`, ADR-0005 always.
3. `docs/dev/conventions.md`, `docs/dev/gotchas.md`, `docs/dev/verification.md` (which suites to run for which paths),
   and `docs/dev/agent-assignments.md`.
4. `git log --oneline -15` and `git status`: the previous step's commit exists and the tree is clean.

**Stop and report to the owner, without starting, when any of these holds:**

* The plan is an outline or a draft (its front-matter note says so) and the step is not written out with a check.
* A row of "Decisions to sign off" that the step depends on is not signed off.
* The step needs a rule no ADR or spec gives, or two of them contradict each other on it.
* The step would change a file format, delete or weaken a test, or touch code the step text does not name.
* The previous step's commit is missing, the tree is dirty, or another session owns the branch (see the memory notes
  on shared checkouts).

Report what is missing in one short list and end your turn. Do not guess on the owner's behalf.

## 1. Choose the engineer

From `docs/dev/agent-assignments.md`: the plan's row if it has one, otherwise its rule. Say in your report which
agent you chose and why.

## 2. Brief the engineer

One Agent call. The brief is self-contained; the agent has no other context. Include:

* The step's text verbatim, with its check.
* The plan's Design paragraphs the step relies on and the Inventory lines naming the files it touches; the spec's
  relevant decisions where there is one.
* The ADR rules it must follow, quoted by number and rule.
* The constraints: only what the step names; no new dependencies; no test deleted, skipped or weakened unless the step
  says so; no format change unless the step says so; the project's conventions; commit nothing.
* What to return: files changed; commands run with their real output; notes for "Changes made while implementing";
  open questions.

Wait for the result. One engineer per step; never two on the same checkout.

## 3. Run the gate yourself

Never trust the engineer's report for the gate. From the repository root:

* `npm run typecheck` and `npm test`.
* `python3 scripts/check-doc-links.py` when any doc changed.
* The step's own check exactly as the plan states it.
* The smoke groups and audio specs `docs/dev/verification.md` requires for the paths changed (`git diff --stat`).
  They need a production build and a free port (`docs/dev/setup.md`), and Chromium outside the sandbox.

If the gate fails: send the failure output to the same engineer for one rework (SendMessage, same agent). If it fails
again: hand the step to `senior-engineer` with the full history, or stop if it already was the senior's third try.

## 4. Review in parallel

Only after the gate is green. Choose the reviewers from `docs/dev/agent-assignments.md` by the paths changed, and
launch them in one message so they run at once. Give each the diff range (`git diff <previous commit>..HEAD`, or the
working tree), the step text and the rule references. Give them the code, not your opinion of it.

Each returns findings as `severity | file:line | claim | how to verify`, with `blocker`, `should`, `nit`. Merge, drop
duplicates, and verify every `blocker` yourself (read the code, run the command the reviewer names) before acting. A
reviewer's confident tone is not evidence.

## 5. Rework

* `blocker`: back to the engineer who did the step, with the finding and its verification; then the gate again, then
  `review-correctness` on the delta only.
* `should`: fix now if inside the step's scope and under an hour; otherwise record it in "Changes made while
  implementing" as left for the plan's last step.
* `nit`: record only.

Two rework rounds at most. A third `blocker` round means the plan, the spec or an ADR is wrong: stop and report.

## 6. Commit and record

* Fold the engineer's notes and the kept findings into the plan's "Changes made while implementing", under the step,
  in the plan's voice: what was found, what was done, what is left.
* Run the link check once more.
* One commit per step: the subject names the plan and step and what landed in plain words; the body carries the
  numbers the check produced where the plan asks for them. End the message with the attribution line the session's
  system reminder gives, if any. Never push, never open a PR, never rebase.

## 7. Report to the owner

In this order: what landed (one sentence); the gate's results as numbers; findings kept and findings recorded for
later; the notes added to the plan; the next step, and whether it can start or needs a decision (name the row). Under
250 words. If anything was skipped, say so first.

## Stop conditions, restated

Stop and ask rather than guess when: a decision row is open; an ADR or the spec has to change; the step wants more
scope than its text; a check fails three times; behaviour changed where the plan says it must not; a reviewer and the
engineer disagree on what a rule means. The owner makes those calls.
