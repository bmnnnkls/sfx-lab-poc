---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0001: Record architecture decisions

## Context

* Decisions live as rows in [decisions/README.md](../README.md), each pointing at the spec or plan that holds the
  reasoning. That works for decisions scoped to one round.
* The engine PI and the flagship synth need **rules** that later nodes, modules and presets follow: signal units, the
  modulation model, the node contract. A row can't carry them, and a spec gets archived with its round.
* The engine PI is also where we learn what those rules should be. Fixing them as law before the code exists would
  bind us to guesses.

## Decision

1. Cross-cutting engine, format and convention decisions are recorded as ADRs in `docs/decisions/adr/`, numbered
   `NNNN-kebab-title.md`, using the template in [the ADR index](README.md).
2. **Until the next polished major version, ADRs are guidelines** (status `guideline`). Work follows them, and when it
   finds a better way it amends the ADR in place, with a dated line under `## Changes`. No superseding ADR is needed.
3. **At that version, every guideline is reviewed**: accepted, reworked or dropped. From then on an accepted ADR is
   not rewritten (except for typos and links), a change is a new ADR that supersedes it, and each accepted ADR gets a
   row in the decisions table.
4. A spec or plan cites the ADRs it relies on rather than restating them.
5. `architecture/` describes what the code does. ADRs say why, and what should stay true.

## Options considered

* **Rows only.** These decisions need context and alternatives, and later work needs to cite them.
* **Strict ADRs from the start.** Every lesson from the PI would cost a superseding ADR, before anything has shipped.
* **Guidelines now, strict at the next major version (chosen).**

## Consequences

* The decisions table has one row for this policy; rows per ADR come with the review.
* The doc link check covers the folder like any other.
* [dev/doc-workflow.md](../../dev/doc-workflow.md) gains a line on ADRs at the review.

## Related

[Decisions table](../README.md), [engine gaps report](../../active/REPORT-engine-gaps.md),
[flagship report](../../active/REPORT-flagship-synth.md).
