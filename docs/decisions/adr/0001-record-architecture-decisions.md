---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0001: Record architecture decisions

## Context

* Decisions live as rows in [decisions/README.md](../README.md), each pointing at the spec or plan that holds the
  reasoning. That works for decisions scoped to one round.
* The engine PI and the flagship synth need **rules** that later nodes, modules and presets follow: signal units, the
  modulation model, the node contract. A row can't carry them, and a spec is archived with its round.
* The PI is also where those rules are learned. Fixing them as law before the code exists would bind us to guesses,
  and a change log on each rule buries the rule under its history.

## Decision

1. Cross-cutting engine, format and convention decisions are recorded as ADRs in `docs/decisions/adr/`, numbered
   `NNNN-kebab-title.md`, using the template in [the index](README.md).
2. **During the PI every ADR is a draft**: the current rule, edited in place whenever the work learns better. An ADR
   carries no change log; git holds the history. A contradiction between two ADRs is a bug in one of them, fixed where
   it is found, not recorded.
3. **At the next polished major version every draft is reviewed**: accepted (frozen; a change is then a new ADR that
   supersedes it) or dropped. Each accepted ADR gets a row in the decisions table.
4. A spec or plan cites the ADRs it relies on rather than restating them. Where a plan needs a rule no ADR gives, the
   ADR is extended first, so the next plan finds it there.
5. `architecture/` describes what the code does. ADRs say why, and what must stay true.

## Options considered

* **Rows only.** No room for context, alternatives and rules that later work cites.
* **Strict ADRs with superseding records from the start.** Every lesson of the PI would cost a record before anything
  shipped.
* **Drafts with a dated change log each** (the previous form). The rule became hard to read under its history.
* **Drafts edited in place, frozen at the next major version (chosen).**

## Consequences

* The decisions table has one row for this policy (190); rows per ADR come with the review.
* The doc link check covers the folder like any other.

## Related

[Decisions table](../README.md), [engine gaps report](../../active/REPORT-engine-gaps.md),
[flagship report](../../active/REPORT-flagship-synth.md).
