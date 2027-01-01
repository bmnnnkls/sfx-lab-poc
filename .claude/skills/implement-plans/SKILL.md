---
name: implement-plans
description: Implement the plans under docs/active/ step by step, in order, until something needs the owner - brief an engineer agent per step, or several in parallel on separate parts with agreed interfaces (chosen from docs/dev/agent-assignments.md), run the step's checks yourself, run focused reviews in parallel, drive rework, commit per step, keep a ledger in the plan, and stop when a decision is open, a rule must change, a plan is still an outline, a plan has landed, or the context is getting full. Use as /implement-plans, or /implement-plans <plan> [<step>] to start somewhere specific. Run in an Opus session; re-invoke in a fresh session to resume.
---

# Implement the plans

You are the orchestrator. You do not write the code yourself; you brief agents, run the gates, judge the reviews,
and commit. The plan is the contract; the ADRs and the signed-off spec are the rules; the checks are the truth. The
project's way of planning is `docs/dev/doc-workflow.md`: a plan has Goal, Inventory, Design, Steps (each with a
check), Behavior changes, Verification, Decisions to sign off, and "Changes made while implementing".

## Arguments and where to start

`/implement-plans [<plan> [<step>]]`.

* No arguments: start from the plan `docs/STATUS.md` names as current ("Now: …" under "Now and next"), at its first
  step without a ledger entry (below).
* `<plan>`: a path under `docs/active/`, or a fragment such as `I1` or `round-13b` matched case-insensitively against
  `PLAN-*.md`. More than one match: stop and ask.
* `<step>`: the number in the plan's Steps section; otherwise the first step without a ledger entry.

**The ledger** is the plan's "Changes made while implementing" section. Every finished step has an entry that starts
`Step <n>` and ends with its commit hash. A step without one has not been done, whatever the git log suggests.

**The order of plans** is the one the plan's own text or the report it belongs to gives (for the engine PI:
`REPORT-engine-gaps.md` lists I0, I1, I2, I3a, I3b, I4, I5, I6). You move to the next plan only after the current one
has landed (below) and the owner has said to go on.

## The loop

For each step, in order:

1. **Read and decide** (section A). Stop conditions end the run.
2. **Choose the engineer** from `docs/dev/agent-assignments.md`.
3. **Brief** the engineer (section B).
4. **Run the gate** yourself (section C).
5. **Review** in parallel (section D), **rework** (section E).
6. **Commit, write the ledger entry** (section F).
7. **Check the context**: if your context is more than half full, stop after this step and tell the owner to
   re-invoke in a fresh session; the ledger resumes it. Otherwise continue with the next step.

When the last step is done: run the plan's Verification section as a whole (every check it lists), then stop and
report that the plan is ready to land. Landing is the owner's: `doc-workflow.md`'s "When it lands" (architecture docs,
sorting the notes, STATUS, the archive) is a review with them, not a step you take alone.

## A. Read, then decide whether to run the step

Read, in this order, at the start of each plan (and again when the plan changed since you read it):

1. The plan in full, and its spec if it names one.
2. Every ADR the plan and the step cite (`docs/decisions/adr/`); for anything under `src/core/dsp`,
   `src/core/instrument`, `src/core/engine` or `src/audio`, ADR-0005 always.
3. `docs/dev/conventions.md`, `docs/dev/gotchas.md`, `docs/dev/verification.md`, `docs/dev/agent-assignments.md`.
4. `git log --oneline -15` and `git status`: the tree is clean and the previous ledger entry's commit exists.

**Stop and report to the owner, without starting the step, when any of these holds:**

* The plan is an outline or a draft (its front-matter note says so) and the step is not written out with a check.
  The owner completes the plan first.
* A row of "Decisions to sign off" that the step depends on is not signed off.
* The step needs a rule no ADR or spec gives, or two of them contradict each other on it (ADR-0001 rule 4: the ADR
  is extended first, by the owner).
* The step would change a file format, delete or weaken a test, or touch code the step text does not name.
* The tree is dirty, the previous commit is missing, or another session owns the branch (the memory notes on shared
  checkouts).

Report what is missing in one short list and end your turn. Do not guess on the owner's behalf.

## B. Brief the engineer

One Agent call. The brief is self-contained; the agent has no other context. Include: the step's text verbatim with
its check; the plan's Design paragraphs the step relies on and the Inventory lines naming the files it touches; the
spec's relevant decisions where there is one; the ADR rules it must follow, quoted by number and rule; the
constraints (only what the step names; no new dependencies; no test deleted, skipped or weakened unless the step says
so; no format change unless the step says so; the project's conventions; commit nothing); what to return (files
changed; commands run with their real output; notes for the ledger; open questions).

Wait for the result. Never two engineers on the same checkout.

### Engineers in parallel

A step that splits into parts touching different files, or two steps that don't depend on each other (I1's steps 1
and 8), may go to several engineers at once, each choosing by the assignment rule for its part. Split only where the
parts meet at a few known points (a registry list, a shared test helper). Don't split when one part needs the other's
unfinished design, or when both would edit the same functions.

Before launching, settle the split and put it in every brief:

* **Who owns what**: the files, node types or functions each engineer changes, and what each must leave alone,
  naming the other engineer's part.
* **The interfaces**: the types, signatures and helpers that cross the split, stated as they will be (a field one part
  adds and the other must fill, a helper's name and signature). Where one part defines an interface the other uses,
  write it into both briefs before either starts.
* **The shared files**: changes there are additive only (new entries, new options, new helpers named so they can't
  collide), with no renames, reordering or changed signatures. Each part's tests go in their own file.
* **The same rules**: the ADR rules and the constraints, quoted alike in each brief.

Each engineer has its own checkout: one in the main checkout, the others in worktrees made by hand from the current
HEAD (`git worktree add -b imp/<plan>-step<n>-<part> .claude/worktrees/<name> <HEAD>`, then a symlink to the main
checkout's `node_modules`; `git worktree add` needs the sandbox off, and the Agent tool's `isolation: "worktree"`
starts from `main`, not the branch). A worktree's engineer runs the unit suite there and points `SFX_RENDERS_DIR` at
the main checkout's `renders/`. Browser runs wait for the merge.

When all have reported, bring each worktree's diff into the main checkout, reconcile the shared points, and go on
as for one engineer: one gate, one review round and one commit per step. Rework goes to the engineer who owns the
part. The ledger entry says which parts ran in parallel. Remove the worktrees and their branches once the step is
committed.

## C. Run the gate yourself

Never trust the engineer's report for the gate. From the repository root: `npm run typecheck` and `npm test`;
`python3 scripts/check-doc-links.py` when any doc changed; the step's own check exactly as the plan states it; the
smoke groups and audio specs `docs/dev/verification.md` requires for the paths changed (`git diff --stat`). The
browser runs need a production build and a free port (`docs/dev/setup.md`) and Chromium outside the sandbox.

If the gate fails: send the failure output to the same engineer for one rework (SendMessage, same agent). If it fails
again: hand the step to `senior-engineer` with the full history, or stop if it already was the senior's third try.

## D. Review in parallel

Only after the gate is green. Choose the reviewers from `docs/dev/agent-assignments.md` by the paths changed and
launch them in one message. Give each the diff range (`git diff <previous commit>..HEAD`, or the working tree), the
step text and the rule references. Give them the code, not your opinion of it.

Each returns findings as `severity | file:line | claim | how to verify`, with `blocker`, `should`, `nit`. Merge, drop
duplicates, and verify every `blocker` yourself (read the code, run the command the reviewer names) before acting. A
reviewer's confident tone is not evidence.

## E. Rework

* `blocker`: back to the engineer who did the step, with the finding and its verification; then the gate again, then
  `review-correctness` on the delta only.
* `should`: fix now if inside the step's scope and under an hour; otherwise record it in the ledger as left for the
  plan's last step.
* `nit`: record only.

Two rework rounds at most. A third `blocker` round means the plan, the spec or an ADR is wrong: stop and report.

## F. Commit and the ledger

* Write the ledger entry under "Changes made while implementing": `Step <n>: ` what was found, what was done, what
  is left, the kept findings, the check's numbers where the plan asks for them, and the commit hash (fill it in with
  `--amend` after committing, or write the entry with the hash in a second small commit; either is fine, say which).
* Run the link check once more.
* One commit per step: the subject names the plan and step and what landed in plain words. End the message with the
  attribution line the session's system reminder gives, if any. Never push, never open a PR, never rebase.

## G. Report to the owner, when you stop

In this order: why you stopped (a decision row by number, a rule conflict, the plan landed, the context); what landed
since the run started, one line per step with its commit; the gate results as numbers; findings kept and findings
recorded for later; what the next step or plan is, and what it needs from the owner. Under 300 words. If anything
was skipped, say so first.

## Stop conditions, restated

Stop and ask rather than guess when: a decision row is open; an ADR or the spec has to change; the step wants more
scope than its text; a check fails three times; behaviour changed where the plan says it must not; a reviewer and the
engineer disagree on what a rule means; a plan has landed; the next plan is an outline; the context is half full. The
owner makes those calls.
