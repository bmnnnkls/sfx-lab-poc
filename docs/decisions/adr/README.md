# Architecture decision records

An ADR records one decision that shapes the engine, the formats or the conventions every node, module and preset
follows: the context, the rule, the options and the consequences. ADRs were introduced for the engine PI
([engine gaps](../../active/REPORT-engine-gaps.md)) and the flagship synth
([report](../../active/REPORT-flagship-synth.md)), per [ADR-0001](0001-record-architecture-decisions.md).

The [decisions table](../README.md) keeps one row per smaller decision. An ADR is for a decision that needs more than a
row, or that later work must follow as a rule.

**During the PI every ADR is a draft**: the current rule, edited in place when the work learns better, with no change
log (git has the history). At the next polished major version each one is reviewed and accepted or dropped.

The set is read as one: ADR-0003 to ADR-0005 are the conventions a node author needs; ADR-0006 to ADR-0010 the
engine's behaviour around nodes; ADR-0011 to ADR-0015 DSP, tooling and content rules.

## Index

| ADR | Title | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | draft |
| [0002](0002-breaking-engine-changes.md) | Breaking changes: no compatibility during the PI | draft |
| [0003](0003-signal-conventions.md) | Signal conventions: transports, meanings, pitch, port order | draft |
| [0004](0004-modulation-model.md) | Modulation model: bindings and additive modulation routes | draft |
| [0005](0005-node-contract.md) | The node contract (Node API v2) and the plan executor | draft |
| [0006](0006-channels-and-layouts.md) | Channels: N channels with a layout, everywhere | draft |
| [0007](0007-voice-architecture.md) | Voice architecture: modes, unison, glide, stealing, per-voice facts | draft |
| [0008](0008-switching-parts-off.md) | Switching parts off: off, bypass, dormancy, routing nodes, sleep | draft |
| [0009](0009-feedback-policy.md) | Feedback: inside primitives, or through an explicit block delay | draft |
| [0010](0010-graph-swaps.md) | Graph swaps: planned off the audio thread, installed without cutting notes | draft |
| [0011](0011-anti-aliasing.md) | Anti-aliasing, oversampling and the project's quality setting | draft |
| [0012](0012-determinism.md) | Determinism: seeded sources, reproducible renders, golden renders | draft |
| [0013](0013-runtime-language.md) | Runtime: TypeScript first, WASM for measured hot kernels | draft |
| [0014](0014-node-evolution.md) | Node evolution: upgrade in place, no legacy twins | draft |
| [0015](0015-macros-and-presets.md) | Macro and Factory preset conventions | draft |

## Statuses

* `draft`: the current rule; edited in place, no change log. Every ADR until the next polished major version.
* `accepted`: frozen after that review. Not rewritten except for typos and links; a change is a new ADR that
  supersedes it (`superseded_by` in the front matter of the old one).
* `dropped`: reviewed and given up; kept for the record.

## Template

```markdown
---
status: draft
date: YYYY-MM-DD
deciders: (who signs off)
---
# ADR-NNNN: Title as a decision

## Context
What forces the decision: facts with links to code and docs, constraints, what goes wrong without it.

## Decision
What we will do, stated as rules. Numbers, names and types where they matter.

## Options considered
Each option in a line, with why it was or wasn't chosen.

## Consequences
What becomes easier, what becomes harder, what to verify.

## Related
Other ADRs, specs, backlog items.
```
