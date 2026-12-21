---
status: active
date: 2026-11-07
note: "An idea for after the engine PI, captured while reviewing ADR-0003. Nothing scheduled; the PI only keeps the node contract open for it."
---
# A message runtime in the worklet

## The idea

Max and Pd have two worlds: **signals** (audio-rate blocks, which is what our engine is) and **messages** (discrete
events carrying typed values: `bang`, numbers, symbols, lists, passed in a defined order). The message world is where
counters, probability, sequencing, list operations and "when this happens, do that" logic live.

For an SFX lab that is attractive: footsteps that never repeat, rule-based variation, game-style triggers, generative
scenes. We already have a narrow version of it, the `notes` transport of the note graph.

It would be a **third transport** beside `audio`, `control` and `notes` ([ADR-0003](../decisions/adr/0003-signal-conventions.md)),
not a change to them.

## Where it runs: in the AudioWorklet, between blocks

This was settled when the idea was captured (2026-11-07). The alternatives:

| Where | Pros | Cons |
|---|---|---|
| Main thread (like Max's low-priority queue) | Allocates freely; close to the UI | Timing jitter: the main thread is busy enough that MIDI CC writes are throttled to one per frame (decision 127). The bounce would differ from live playback. |
| Worker | Off the UI thread | Not the audio clock; precise hand-off needs `SharedArrayBuffer`, so cross-origin isolation |
| **AudioWorklet, between blocks (Pd's model)** | Same clock as audio, sample-accurate stamps, deterministic; the bounce renders the same | Allocation (below); a message storm can overrun the 2.67 ms quantum |

## The problem to solve: allocation

Messages allocate by nature (lists, symbols), and in JavaScript that means garbage collection on the audio thread.
Two ways out:

* **Disciplined TypeScript.** Symbols interned to integer ids when the patch loads; lists from a preallocated pool with
  a capped length; messages as reused records. Feasible, but every node author has to keep the discipline. The
  allocation probe from the engine PI (EG18, EG27) would check it.
* **Rust or WASM.** Linear memory has no garbage collector, so a pool or arena allocator gives messages without pauses.
  That is the strongest case for WASM in this project, stronger than DSP speed. The costs:
  * a build toolchain and two languages;
  * a JS↔WASM crossing for every message to or from a TypeScript node, expensive if the two mix finely.

  The clean version runs the whole message runtime in WASM and talks to TypeScript nodes through buffers. That would
  be its own ADR, beyond [ADR-0013](../decisions/adr/0013-runtime-language.md)'s "WASM per measured kernel".

## What it takes

A second programming model, not a feature (XL):

* the language: value types, evaluation order, fan-out, hot and cold inputs, timing inside a block;
* nodes for it, its UI in the patcher, a debugger view of messages;
* persistence and the library.

## First steps, when it is picked up

1. Read how WebPd handles Pd's message side ([its idea](IDEA-webpd.md)), and Pd's scheduler (logical time, `vline~`).
2. A spike in TypeScript: interned symbols, pooled lists, a counter, a random and a `select`, driving a sampler; run
   it under the allocation probe and the CPU harness.
3. Decide TypeScript or WASM from that spike.

## Related

[ADR-0003](../decisions/adr/0003-signal-conventions.md), [ADR-0013](../decisions/adr/0013-runtime-language.md),
[WebPd idea](IDEA-webpd.md), [explorations §10](../archive/EXPLORATIONS-2026-10-14.md#10-pure-data-running-pd-patches-as-nodes).
