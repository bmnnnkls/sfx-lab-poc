---
status: active
date: 2026-11-07
note: "An idea for after the engine PI, captured while reviewing ADR-0003. Nothing scheduled or verified."
---
# WebPd: Pure Data patches in the worklet

## The idea

WebPd compiles a Pure Data patch to JavaScript or AssemblyScript (then WASM), so it can run in a browser's
AudioWorklet. It matters to us twice:

* **As prior art** for a [message runtime](IDEA-message-runtime.md): how a compiled Pd patch keeps Pd's message order
  and logical time inside a block-based worklet, and how it avoids garbage on the audio thread.
* **As a route to running Pd patches as nodes**: route A in [explorations §10](../archive/EXPLORATIONS-2026-10-14.md#10-pure-data-running-pd-patches-as-nodes),
  which recommends route C (libpd compiled to WASM, as pd4web does) for full fidelity. WebPd is the lighter one: no
  libpd, a subset of vanilla objects.

## What to find out

Nothing below has been checked yet.

* Which vanilla objects WebPd supports, and whether it covers the message objects (`trigger`, `select`, `route`,
  `pack`, lists).
* How it schedules messages against the 128-frame quantum, and whether its output allocates per block.
* Its licence (unconfirmed in the explorations).
* The generated code's size and CPU against a hand-written node, with the engine PI's CPU harness.
* Whether its generated module fits [ADR-0005](../decisions/adr/0005-node-contract.md)'s node contract as a "patch"
  node.

## First step, when it is picked up

Compile one small vanilla patch (an oscillator, a `metro`, a counter, a `select`) with WebPd, load it in a
throwaway worklet beside the engine, and read the generated code for its scheduler and allocations. Half a day.

## Related

[Message runtime idea](IDEA-message-runtime.md), [explorations §10](../archive/EXPLORATIONS-2026-10-14.md#10-pure-data-running-pd-patches-as-nodes),
[ADR-0013](../decisions/adr/0013-runtime-language.md).
