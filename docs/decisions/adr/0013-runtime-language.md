---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0013: Runtime: TypeScript first, WASM for measured hot kernels

## Context

* The engine is TypeScript in an AudioWorklet. Decision 2 fixed F1 in TypeScript rather than moving to Rust/Wasm. The
  [capacity report](../../archive/2026-10-perf-library/REPORT-browser-audio-capacity-and-rust-engine.md) recommends a
  bounded Rust/Wasm experiment before any migration, and notes that "a guaranteed browser speed multiplier is not
  available".
* Measured on 2026-11-06 in Node: a 3-oscillator, 24 dB filter voice costs about 11 µs per block. 16 voices of a
  7-saw unison through two filters take 12% of the budget. There is headroom for band-limiting and some oversampling.
* WASM SIMD (128-bit, baseline in Chrome, Firefox and Safari 16.4+) would suit unison oscillator banks and filter
  banks. Relaxed SIMD's results are implementation-defined. Chrome's AudioWorklet guidance favours WASM for
  garbage-free DSP.
* The engine runs in more than one host: the worklet, Node (tests and bounces) and, per the
  [packages spec](../../active/SPEC-packages-and-server-audio.md), a server.
* No published audio-specific benchmark of JS against WASM-SIMD was found (flagship report, appendix).
* There is no per-node or per-preset CPU harness, and no allocation probe (EG27). The scripts that exist measure the
  whole engine (`scripts/review-benchmark/bench.mjs`), the real worklet
  (`scripts/review-benchmark/worklet-capacity.ts`) and the UI (`scripts/profile-status.cjs`).

## Decision

1. **The engine and every node stay in TypeScript for this PI.** The node contract (ADR-0005) is designed so that a
   node's core can later be a WASM kernel behind the same interface: flat buffers in one `ArrayBuffer`, indices, no
   objects in the hot loop.
2. **WASM is introduced per kernel, only with a measurement.** A kernel moves to WASM (Rust or AssemblyScript, chosen
   then) when a node's measured cost blocks a preset budget (ADR-0015) and a prototype shows at least 2× on the
   kernel in the real worklet. Candidates: unison wavetable banks, modal banks, the oversampled ladder.
   * A kernel loads in every host the engine runs in. In the worklet the module is compiled on the main thread and
     passed in, since a worklet can't fetch.
   * It replaces the TypeScript version, with no twin left behind (ADR-0014). Before the switch its tests compare it
     with renders of the TypeScript version.
3. **Fixed-width SIMD only.** No relaxed SIMD: its results may differ between machines, which breaks determinism
   (ADR-0012).
4. **The CPU harness is the arbiter.** I0 builds it, and every later claim about cost cites it:
   * **per node**: µs per block per instance in Node, every registered type, default parameters, a signal on its
     inputs;
   * **per preset**: µs per voice per block for a patch (a Factory item, a reference patch, the flagship reference
     voice) playing ADR-0015's reference phrase;
   * **a worklet trace**: engine and callback time per quantum (p50, p99, max) and the first callback, in production
     Chromium, extending `worklet-capacity.ts`;
   * **an allocation probe**: a steady-state render that must allocate nothing (new-space growth and GC events after
     warm-up), with a diagnostic mode that names the allocation sites.

   Its numbers reproduce within 10% on a rerun on a quiet machine, and every report records the commit, machine and
   load average.

## Options considered

* **Rust/Wasm engine now.** A rewrite in the middle of a feature push, with no measured gain. Decision 2 already
  leaned against it.
* **TypeScript only, forever.** It closes the door on dense banks, which may be needed later.
* **TypeScript now, WASM per measured kernel (chosen).**

## Consequences

* No build-step change in this PI.
* The ADR-0005 rules (indices, no allocation, flat buffers in one `ArrayBuffer`) double as WASM readiness.
* This supersedes nothing; it extends decision 2 to the flagship's DSP.

## Related

ADR-0005, ADR-0012, ADR-0015; decision 2; [packages and server audio proposal](../../active/SPEC-packages-and-server-audio.md).
