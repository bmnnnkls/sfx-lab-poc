# Verification

What the checks cover and how CI and the production build are set up. Commands are in [setup](setup.md).

`npm test` runs unit tests and `tests/architecture.test.ts`; `npm run build` typechecks application and browser-test
code and bundles production assets. Use `npm ci` to reproduce the lockfile on Node 24, or 26 and later (including platform-specific
optional native packages); see [gotchas](gotchas.md#environment) if a native binary fails to load.

The browser tests under `tests/browser/` are Chromium Playwright projects: five smoke groups and the audio specs. `npm run
test:smoke`, `npm run test:audio` and `npm run test:browser` build and serve the production app on port 4173 (`PW_PORT`
picks another, so a second checkout can run at the same time). They use Playwright's managed browser, fresh per-test
storage, no retries, assertions with bounded waits, page/console error checks and retained failure screenshots/traces.
There is one spec file per feature area (`*.smoke.spec.ts` for the UI, `*.audio.spec.ts` for real worklet output);
`tests/browser/support/fixtures.ts` holds the shared helpers and view titles, and `viewRoot(page, title)` scopes a locator
to one view. The audio project uses a sample-window tap derived from the legacy checks (`support/audio-tap.ts`) to
measure real output through the worklet; it rejects an inactive tap. The tap reports peaks over a window, not samples,
so a pitch is read as a level: the Note's `pitch` less 69, scaled (`support/expression-project.ts`). Gate such a level by
the note when a clip loops: a patch without an envelope keeps a released voice sounding until the safety net frees it,
and the passes' levels add up. Legacy scenarios not yet migrated are listed in
[browser-checks](../browser-checks/README.md) ([BACKLOG](../BACKLOG.md) T1).

Each smoke group is a folder and a project (`smoke-<group>`), listed in `tests/browser/groups.ts`;
`tests/architecture.test.ts` fails if a spec sits anywhere else, where no project would run it. Spec files run on two
workers at once, the tests inside a file in order. Audio specs run on one worker, because their output checks are
load-sensitive, and `test:browser` runs them after the smoke groups, so the two never overlap.

| Group | What it covers | Run it for changes in |
|---|---|---|
| `pulse` | Startup, saving and opening projects, commands and keys, graph navigation, drawing routes in the patcher, the Voices popover, pitch units, wire colours, linked selection, tempo, MIDI | Always, before every commit |
| `workbench` | Docking and layout, every view at its minimum size, context menus, pinned panels, drag and drop between views, the tuning dialog | `ui/layout`, `ui/tuning`, `ui/commands`, `ui/file-menu`, `ui/shared`, `ui/controls`, `ui/panel`, `ui/pinned`, any `.css` |
| `timeline` | The arrangement and its marks, automation, the Tracks tree, group buses | `ui/arrangement`, the clip editors, `ui/automation`, `ui/tracks`, `ui/mixer`, `core/automation`, clips and groups in `core/project` |
| `samples` | The wave editor, its marks, panes and spectrogram | `ui/wave-editor`, `ui/samples`, `state/wave-*`, `core/sample`, `core/spectrum`, `audio/spectrum*` |
| `library` | The Library tree, *This project*, the Factory, Sounds and presets, bundles | `ui/library`, `ui/presets`, `core/library`, `core/preset`, `core/examples/factory`, `storage/library-*`, `app/library*`, `app/factory-library.ts` |

When to run what:

* **While working on a feature**: its group (`npm run test:smoke:group -- smoke-samples`) and `npm run test:watch`.
* **Before a commit**: `pulse` and the groups of the paths the commit changes; `npm run test:gate` too when it changes the
  Factory's content or what the Factory is captured from (`core/examples/factory`, `core/examples/tech-house`,
  `core/examples/generative`, `core/examples/builder.ts`, `core/examples/tracks.ts`, `core/library`).
* **At the end of a plan step, and before merging**: every smoke group (`npm run test:smoke`), and the audio specs
  when `core/engine`, `core/dsp`, `core/instrument` or `audio/` changed. Changes to `core/engine`, `core/dsp`,
  `core/persistence`, `storage`, `app`, the project store, `support/`, the configs or the lockfile run every group even
  before a commit.
* **CI** runs `npm test` and every smoke group on pull requests and `main`, on the Node version `.nvmrc` names (24).
  Its `npm test` leaves out the files in `CI_EXCLUDED_TESTS` (`vite.config.ts`, read when `CI` is set): they need more
  memory or time than the runner (4 cores, 16 GB) has to spare. They are `dormancy-twin.test.ts` and
  `dormancy-differential.test.ts` ([BACKLOG](../BACKLOG.md#testing-infrastructure) T18). A local `npm test` runs every
  file, so the gate still runs them. The golden renders run in it on their fingerprints and bytes
  ([golden renders](#golden-renders)); after it CI runs the preset gate, `npm run test:gate` ([below](#the-preset-gate)).
* **Not at the same time**: two browser-test runs in one checkout, or unit tests beside a smoke run
  ([gotchas](gotchas.md#browser-tests)). A known flaky spec (BACKLOG V6) is rerun alone before it counts as a failure; no
  retries.

A change that must leave a DSP node's output as it was is checked against a hash taken from the old code: render many
cases (every mode, odd speeds, release, retrigger), hash the floats, check the old file out to read the hash, and keep
it in the test (`sampler.node.test.ts`). Browser tests that need a position the UI doesn't print (the cursor's frame)
put a marker there and read the saved project (`wave-marks.smoke.spec.ts`). A measuring script that drives the
stores itself on the dev server's page stubs the app's entry (`page.route` on `/src/main.tsx`, a regex since Vite adds
`?t=`), so the app's own services don't answer the same stores (`scripts/measure-second-pane.cjs`). What a canvas
shows is checked by its pixels, or, where the canvas draws the project's data, by attributes it carries (a timeline
lane's `data-beats` and `data-holds`); `wave-spectrum.smoke.spec.ts` writes a file with a tone in one half, and compares the
brightness of the lane's canvas at the tone's row and at an empty one, in each half. Code that runs in a worker is a
plain function the worker calls (`replyTo`), so unit tests and the main-thread fallback run the same code, and
a service under test takes a fake worker that answers on the next task. Code that must give the same floats from a
slice as from the whole audio (`applyBandEdit`) is compared bit for bit (`Buffer.equals` on the floats' bytes) at
several offsets, the sample's start and end among them.

A measurement that runs in Node (the engine's cost per block, the cost of a compile) is a test that runs only with
`MEASURE=1`, through `npm run measure` (`tests/measure/timeline-automation.measure.test.ts`; [the CPU
harness](#the-cpu-harness) below), and prints JSON through `process.stdout`, since the suite's console output is not
shown.

Sample-accurate timing is tested at a tempo where the edge under test falls between samples (97 BPM at 48 kHz: a
beat is 29690.72 frames), and at several render sizes (1, 97, 128, 4096), so a rounding that happens to be exact at
120 BPM can't hide (`arrangement-loop.test.ts`). A check that a guard matters is run once with the guard taken out: the
test must fail. The arrangement loop's audio spec compares what the worklet plays, captured on the render thread, with
an offline `Engine` given the same commands, after the jump's 5 ms tail (`arrangement-loop.audio.spec.ts`); at 240 BPM
a bar is a second, so the passes start on whole samples at any context rate. A take recorded by hand in a spec is
checked after a reload against the bounce of the saved project, so the gesture's timing doesn't matter
(`touch-arrangement.audio.spec.ts`); that it spanned loop passes is read from the saved lane (its first point on the
brace's start, no guard before it).

Engine rules that hold per frame are checked against a reference that takes the same values another way. A node's
buffered path is compared bit for bit with the same node handed each frame as a block of one, or each 16-frame stretch
as a block (`derives.test.ts`, `oscillator.node.test.ts`), across a change of path in both directions. A depth set by
command renders like a rebuild with it. A block-mode render is compared with the full one at blocks of 128, 100, 7 and
mixed lengths, and the golden set renders both ways (`GOLDEN_BLOCK_MODE=1`). Zipper is measured as the energy at the
multiples of 375 Hz (the block rate) on a slow sweep, below −80 dBFS (`zipper.test.ts`); on the EQ's parameters the
multiples of 3000 Hz are its 16-frame redesign, and the filter's cutoff, worked out every frame, is heard on a tone
beside its sidebands (a constant passes the trapezoidal filter unchanged at any cutoff).

A change that must leave what every shipped graph compiles to as it was is held by a fixture written by the code
before the change: the channel counts of the 115 shipped graphs (`shipped-channels.test.ts`, `WRITE_CHANNELS=1` writes
it again) and the 272 signatures of the shipped content (`shipped-signatures.test.ts`). Capture it at the commit before,
show that it passes against that code and fails when one count or one byte is changed, and when a step moves entries on
purpose, list which and why (the graphs holding a replaced node, say) rather than writing the file again unread. When a
change moves every entry on purpose (a format bump that changes what a signature signs), the test checks instead that the
groups of entries with equal signatures are the same before and after the retake (`shipped-signatures.test.ts` keeps the
files taken at catalog 2 beside `shipped-signatures-v3.json`, and checks that every entry moved and no group split or
joined). A stored file an older version wrote is made by that version's code, not by
hand: `scripts/make-v2-library-fixtures.ts` takes main's code at a named commit (`git archive`), runs it with a seeded
`Math.random`, and writes the catalog and bundle fixtures of `storage/fixtures/` the same byte for byte at every run,
with `project-v15-main.json`, the text main's autosave keeps under `sfxlab:project`; `scripts/capture-main-visit-storage.ts`
builds main at that commit, opens it once in Chromium with its random sources seeded, and writes the localStorage keys
an ordinary visit leaves (`local-storage-main.json`). `old-site-visitor.smoke.spec.ts` (in `pulse`) stores all three as
main's build does, from a page of the app's origin that runs no app, and opens the app on them. Where a
step changes some renders on purpose, the rest of the change is shown neutral by taking the changed part out: with the
reverb returns muted, the ten renders I3a changed were bit-identical to the commit before. A node rewritten on a shared
helper is compared with the old expression by `Object.is` over a sweep that includes 0, −0 and the range's ends
(`layout.test.ts`). Two builds are timed in one window in the order A, B, B, A (the harness's rows of both, then
`compare-runs.ts`), so a drift in the machine's load falls on both.

The harness's own code is tested in `npm test` (`tests/harness/*.test.ts`), including the golden harness's self-checks:
a render against itself passes *exact* and *settled*, a 0.5 dB gain change fails *exact*, a 1.5 dB one fails *settled*, a
1e-7 perturbation passes *exact*. The measurements run only when asked; the golden check over the reference set runs in `npm test` on the fingerprints,
and against the WAVs in `npm run golden`.

Unit tests sit beside the code; `core/examples/route-fixture.ts` holds the shared modulation-route fixtures (exported from `examples/index.ts`) for tests of anything that copies or compares a wire. Two repository-wide tests guard structure: `tests/architecture.test.ts` (the layering
in [overview](../architecture/overview.md#layers) and the package allow-list) and `tests/status-subscriptions.test.ts`
(no `ui` component selects the whole transport status). The sanitizer and the refusal of files below the current format version are tested against the committed fixtures
in `core/persistence/fixtures/` (saved at the current version; there are no migrations): each reads with no warning and writes back byte for byte (`fixtures.test.ts`, over every file there); what the examples sound like is held by the golden renders
([baselines](../reference/baselines.md#bit-for-bit-references)).

`scripts/resave-fixtures.ts` saves every fixture again at the current version, read by the reader and written as an
export writes it: after a change to what the writer writes on purpose, or after adding a fixture built in code.
`--check` writes nothing and exits 1 if a fixture would change; `--allow-warnings` saves a fixture that reads with a
warning, which otherwise stops the run with exit 1. It does not cross a bump, since the reader refuses a file below
the current version:

```bash
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/resave-fixtures.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/resave-fixtures.ts --check
```

The Pages workflow runs unit/architecture, build/typecheck and smoke checks on PRs, on pushes to main, on tags `v*`
and on runs started by hand. PRs get read-only permissions. Only a tag `v*` or a run by hand builds the deployment
with its repository base path and publishes, after checks succeed; a push to main only tests.

Production bundling uses Vite 8's `build.rolldownOptions.output.codeSplitting.groups`: React, React DOM and Scheduler
form a `react` chunk; Radix and Floating UI form `ui-vendor`; flexlayout forms `layout-vendor`; and `src/core`, the
pure model, forms `core`, so neither it nor the state layer passes the warning limit; its test leaves out
`src/core/examples/factory/`, the Factory library's code, which `loadFactoryModule` imports dynamically into a lazy
`factory` chunk. Package-boundary patterns support
both path separators.
These eagerly loaded dependencies have independent content hashes and Vite emits module-preload links; the audio
worklet and the spectrum worker are separate chunks (sizes in [baselines](../reference/baselines.md#bundle)). Total JavaScript transfer is essentially unchanged: the benefit is independent
dependency caching and smaller individual chunks, not lazy loading. The default chunk-size warning limit is unchanged.

## The CPU harness

`npm run measure` is `MEASURE=1 vitest run --config vitest.measure.config.ts`: every file under `tests/measure/` runs,
one at a time and each in its own process, so the cost of one measurement does not leak into the next. Pass a file to run
one (`npm run measure -- tests/measure/engine-nodes.measure.test.ts`). The library is `tests/harness/`; each of the nine
engine runners prints one JSON object (the environment, the load average before and after, whether the run is a
baseline, and its rows), except `engine-dormancy`, which prints four (one for each of its measurements), `engine-build`, three
(`builds`, `build-slices`, `build-garbage`), and `engine-note-on`, two, and `MEASURE_OUT_DIR=<folder>` also writes it to `<folder>/cpu-<section>.json`.
`timeline-automation` prints a JSON object of its own, without those fields, and ignores `MEASURE_OUT_DIR`.

| File | Measures |
|---|---|
| `engine-cpu` | ms per 128-frame block for every scene of both examples, the demo project and the Starters, with the compiled node instances and the sounding voices, and last the arpeggio scene (`scene/arpeggio`, `tests/harness/arpeggio-scene.ts`: 32nd notes on one track beside eight held pads, the case where one track's notes used to split every track; not in the reference set) |
| `engine-nodes` | µs per block for every registered node type alone on seeded inputs (a stereo row for each type that takes a channel override, `hasChannelOverride`), then the inputs those rows leave unconnected, wired (`node/oscillator/fm`, `/pm` and `/sync`), the oscillator at `high` (`node/oscillator/high`), the oscillator's saw and pulse (`node/oscillator/saw`, `/pulse`: its plain row plays the sine, which has no edges), the cases each rebuilt node adds for what its default leaves out (`node/filter/drive`, `/res`, `/high`; `node/envelope/curves=1`, `/curves=-1`, `/velocity-ramp`, `/velocity-ramp/block`; `node/lfo/smooth`, `/one-shot`, `/fade`, `/block`; `node/comb/position`, `/glide`), and the Note node with only the outputs a usual voice reads marked as read (`node/note/reads-pitch-gate-velocity`; its plain row reads all eleven) |
| `engine-presets` | µs per block for the reference phrase (a held note, a chord, a sixteenth pattern, and the idle track) on every Factory item, each instrument track of the examples alone, the Starters, the two reference patches and the flagship voice at 4 and 8 unison lanes (`flagship-4-lanes`, `flagship-8-lanes`, after the two reference patches), and µs per voice per block, a voice with all its lanes (ADR-0015 rule 6): (the chord's cost less the idle cost) divided by the voices sounding at the chord; `BLOCK_MODE=0` runs it with block mode off (ADR-0005), for what block mode saves |
| `engine-alloc` | bytes allocated per block by twenty-seven scenes (twenty-four of them after the nodes), by each node type alone, plain and under a curve, by the lifted types at four channels and three graphs through the channel paths, by the bent-wheel scene and its twin at rest, by the oscillator with its `fm` wired, by the unison scene and its twin with live sets, and, last, by live notes through an arpeggiator and an echo (*live-arp*) and its twin that holds the chord with no command (*live-arp-held*), then by nodes switched, bypassed, put to sleep and woken (*switch*, *switch-bypass*, *switch-use*, *dormancy*, *sleep*, *sleep-knob*), the routing nodes alone and in a scene, the power states read (*power*, *power-unread*), the oscillator with its `pm` and `sync` wired and at `high`, the DSP kit's helpers alone as their cost rows run them (`alloc/kit/<name>`), and the oscillator as a saw and as a pulse (`node/oscillator/saw`, `/pulse`, after the comb's rows), and last a track's mute and its sends' fades on two strips alone (`strip/mute-fade`: muted, unmuted and turned round halfway on a 40-block cycle, into a stereo and a mono destination; the engine's mix state, worked out again at each change, allocates by design and is not in it) ([the allocation probe](#the-allocation-probe)) |
| `engine-build` | ms to build the flagship voice's instrument (`instrumentFromPatch`: the plan compiled, every copy of the voice stage, the pool; a build finishes inside the call, with no budget) and the memory one holds (typed arrays' backing stores and heap, each the growth over four kept between forced collections, process-wide and so steady only in this run; beside them `poolBytes`, the bytes of its buffer pool read off the pool itself, exact on every run and the one memory figure `cpu-build.test.ts` asserts), at 8 voices, 32, the cap's 32 at 4 lanes and 16 at 8, and 32 at 8 for scale (`build/flagship/<count>x<lanes>`, `cpu-build.ts`; the cap of ADR-0007 rule 5); then, as `build-slices`, the builds in slices (ADR-0010 rule 2, `cpu-build-slices.ts`): every instrument and insert graph plan of the example projects, the demo and the Starters built once each at the worklet's budget (`BUILD_UNITS_PER_BLOCK`), in a thread of its own after a new session's preparation, every node type's `create` warmed as `prepareEngine` warms them (`build/slice/real@48`: its `p99Uncollected`, the p99 of the slices no collection fell in, is the figure to hold against the budget's calibration, a p99 of 0.3 ms on the flagship (it reads about 0.19); on the shipped content the p99 is about 0.6 ms, accepted for now (BACKLOG X31); with the p99 of all slices and the slices a collection fell in, `collected`, reported beside it) and cold (`build/slice/real-cold@48`); the flagship at 32 × 4 at that budget, half and twice it, and 40 oscillators at 32 × 4, every slice timed, with the p90, p99 and longest slice, the largest single step, the install and the build's start (`build/slice/...`); a set of every parameter played onto a new instrument (`build/replay/...`); each node type's `create` and its units against a light node's (`build/node/<type>`); and the pool's allocation at the cap's two shapes (`build/pool/...`); then, as `build-garbage`, what one structural edit costs the collector (`cpu-build-garbage.ts`): the 80-node voice at 32 voices edited by identity, the count from 32 to 24 and back and one node of every voice made new (`garbage/voice80/32x1/...`, with `/posted` a copy of the plan per edit, as the worklet gets it), each as two rows: `live`, the heap and the buffers an edit's build leaves held (a generation, over six kept between forced collections), and `allocated`, all the heap and buffers one edit allocates (across an edit with no collection in it), the part that dies within the build included; with `GARBAGE_BREAKDOWN=1` both by the function that allocated them (V8's sampling heap profiler) and the live objects by kind (two heap snapshots) |
| `engine-modulation` | µs per block for every node type with each numeric parameter under a curve against the same node with none, its ratio and the extra µs (ADR-0005 rule 3's 1.2× target), the math types again with no input wired, the four executor rows (`automation/...`), kept from the earlier runner, and the audio-rate parameters under a route (`route/...`: the filter's `cutoff`, the oscillator's `pitch`, `detune` and `width` (on a pulse at 880 Hz), the gain's `gain`, and the sampler's and the comb's `pitch`); the modulated-parameter runner, below |
| `engine-dormancy` | µs per block of a branch that does not run against the same graph without it, the **0 µs pairs** (a branch switched off, dormant because its only reader is off, wired to nothing, or the unselected branch of a selector made of `active` bindings), a return's reverb asleep against the empty return, a voice-stage branch dormant at 8 voices × 4 lanes, and the **walk** on the flagship reference at 32 × 4 (`tests/harness/cpu-dormancy.ts`, [switching parts off](#switching-parts-off)) |
| `engine-note-on` | µs for a note-on and the block its voice starts in, for a voice of four oscillators or four module uses with three switched off (stored, or by a wire from the velocity) against the voice with one and with all four (`tests/harness/cpu-note-on.ts`, [switching parts off](#switching-parts-off)) |
| `engine-kit` | µs per block for each helper of the DSP kit alone, one row each (`tests/harness/cpu-kit.ts`): `kit/blep-saw` (a saw at C7 through the band-limited edges, an edge every 23 frames), `kit/sin-turn` and `kit/tan-pi` (128 calls of the in-place forms a block; `kit-edges.ts`), `kit/adaa-tanh` (the ADAA curve's block form) and `kit/adaa-tanh-at` (its per-frame form in a node-like loop), `kit/halfband-2x` and `kit/halfband-4x` (the oversampler up and down, no core; `kit-shapers.ts`); the allocation probe runs the same cases last, as `alloc/kit/<name>`, each at 0 |
| `timeline-automation` | the engine's ms per block with automation lanes on the timeline and in clips, and the cost of compiling and signing them on an edit ([baselines](../reference/baselines.md#audio-engine)) |

**Why a config of its own.** Vitest's module runner rewrites every import into a property lookup, and the engine's hot
loops pay about 2× for it. `vitest.measure.config.ts` turns the module runner off and loads native Node modules through
`scripts/review-benchmark/loader.mjs`, as the review benchmark's scripts do, so the figures match plain Node.
`npm test` keeps `vite.config.ts`.
Every engine runner's JSON records its `runner`, and a run under the default config is never a baseline.

**A baseline** is a run taken on a quiet machine: the 1-minute load average below half the cores, before and after
(`uptime` shows it), on the native runner. Take two runs back to back and compare them:

```bash
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
```

`compare-runs.ts` lists every row's medians and flags those that differ by more than 10% (|a − b| / min(a, b)), a row
only one file has, or a duplicate id; it exits 1 on any of these, on runs from different runners or with different
inlining, and on no rows. A baseline is two runs with no flagged row. The figures are in
[baselines](../reference/baselines.md#engine-pi-i0) and the campaign's
[README](../measurements/engine-pi-i0/README.md).

**The modulated-parameter runner** (`tests/harness/cpu-modulation.ts`, ADR-0005 rule 3). Each node type with a numeric
parameter runs alone on the node runner's inputs (`cpu-nodes.ts`), once with every parameter at its default and once per
numeric parameter (not an enum, a structural or a latched one) with that parameter under a curve: a buffer per block, as
the executor hands an automation curve, a triangle over a second across a fifth of the knob's travel around the default,
the value after the block the curve's last frame. The fixture wires every input, so the math types run again with no input
wired (`modulation/<type>/unwired`, and `.../<operand>/unwired` with the operand under a curve), where an operand under a
curve is the signal. A row's `ratio` is its median over the constant row's of the same wiring, `extra` the difference in
µs; the target is 1.2×. Seven trials of at least 20 ms each, interleaved. The four executor rows (`automation/...`, an
insert graph with the empty graph as the floor), kept from the earlier runner, include what the executor does per curve.
The audio-rate rows (`route/<type>/<param>`, after every other row) put each `rate: 'audio'` parameter under a route in the
same insert graph: an LFO beside the node (sine, 1 Hz, bipolar) routed into it at depth 0.1, so it swings a fifth of the
knob's travel as the curves do, against the same graph with the route drawn from a bipolar knob at 0 instead (`.../constant`:
the source holds still, so the node gets no buffer); they include the parameter table's per-frame formula. A pitch is converted
once per block on the constant row and per frame on the routed one (ADR-0005 rule 7). The sampler plays the node runner's sample in
*loop* mode, its gate held by a *Constant*. The JSON is `{ environment, loadBefore,
loadAfter, baseline, modulation, unmodulated }`, `unmodulated` naming the types with no numeric parameter; a run takes about
45 s. The step that applied rule 3 to every node has its tables in
[measurements/engine-pi-i2/derives](../measurements/engine-pi-i2/derives/README.md), the step that made the four parameters
audio rate the route rows in [measurements/engine-pi-i2/audio-rate](../measurements/engine-pi-i2/audio-rate/README.md).

**The worklet.** `scripts/review-benchmark/worklet-capacity.ts` traces the production bundle in Chromium, not Node:
`CAPACITY_CAMPAIGN=pi-i0` writes the report to `docs/measurements/engine-pi-i0/worklet-<scenario>-scene-<n>/` with the
gzipped trace beside it (gitignored), and `CAPACITY_SCENE` picks the scene by number or name
([its README](../../scripts/review-benchmark/README.md)). The same README gives the `pi-i4a` campaign and its activities:
`steady` (the scene alone), `swap` (the 80-node voice at 32 voices added to a playing scene and edited every 200 ms, a wire, a
node, the count, with the host's own plans), `held` (the same track and chord with no edit, the control a swap run's callbacks are
read against), and `CAPACITY_SET` for a further set of runs on a scene that has one. A run **passes** when the context counted no
underrun (`playout.underrunEvents`, `AudioContext.playoutStats`); the callbacks over the quantum, the gaps between callback starts
over two quanta and the p99 stand beside it, since a pair of callbacks comes late without an underrun (the output latency is 28 ms),
and each long callback and gap has an attribution (a build's slice, a command, a collection: `trace-attribution.ts`). The first
callback of a `steady` run has a limit, 2.127 ms ([baselines](../reference/baselines.md#engine-pi-i4a)), which the script does not check:
it is read by hand against each report's `callback.first` (`firstCallbackBaselineMs` stays the accepted 3.265 ms). The worklet's scope has no
`performance.now`, so a build's budget is work, not time (a test and a probe in the built worklet hold it).

## The allocation probe

`engine-alloc` says whether a steady-state render allocates, how much, and where. Each case first warms up until two
windows agree (a scene at least 15 000 blocks, a node at least 50 000), after a forced collection; then it reads the
growth of new space, new-large-object space and large-object space (and array buffers) over a window, and counts `gc`
entries through a `PerformanceObserver`. A node's window is 3 750 blocks; a scene's is a whole number of its loop (2 880
blocks for *Drop*, 1 500 for the others). Clean means no growth and no collection. A window that collects is rendered
again in chunks, and the chunks that collect are dropped: a scene on a fork of the engine advanced to the window's first
block, a node on the same runner, over the blocks that follow. The scene rows are the arbiter: a node alone can read clean and still allocate in
an engine, and a row depends on what ran before it in the process, so compare runs of the same set in the same order.
Allocation does not depend on load. The probe runs the startup code first, as the app does before its audible engine
(`warmNodeCreates`, every node type's `create` and its tail declaration, at the probe's sample rate), so its figures are what a
session reads after startup; figures taken without it are not comparable.

The cases, in their order: three scenes (Low Light's *Drop*; *steal*, a pool of four voices that steals on every
note-on; *automation*, a lane on a filter's cutoff), every node type alone, then five late scenes, then every node type
with a numeric parameter again with every numeric parameter under a curve at once (`node/<type>/curve`, the
modulated-parameter runner's curves, so a node's per-frame and sampled paths both run; they must read 0 as the plain node
rows do), then *routed*, *sets*, *newest* and *telemetry* (below), which must read 0. The late
scenes and the curves run after the nodes so that every earlier row stays comparable with runs made before they existed,
and every late scene but the last has no note event in any window: the check that nothing but the note events can allocate. Since
note events are rows of reused lists with numeric identities (a block that schedules notes allocates nothing in the engine's own
code), the scenes with notes read 0 or within a byte or two of it, from code that runs once a note and stays at a lower tier (the
parameter table and the Note node in a block a note splits, `Voice.measurePeak`) and from the commands of the live scenes: the
residues the owner accepted (BACKLOG X24). The four late scenes with no notes must read 0 (*session-audio* read 1.10 in some runs, [probe-startup](../measurements/engine-pi-i4b/probe-startup/README.md)). After *telemetry* come every `lift` type at four channels (`node/<type>/4`, one copy per
channel, each made with its `channel`), a graph through the executor at four channels (`graph/lifted-4`: lifted filter,
delay and gain, then four channels into one and into two through the downmix table's taps), and a graph whose wider outputs
reach narrower inputs (`graph/downmix`: stereo into mono, alone, beside a mono source and into a block-mode reader), and
an instrument whose voice output is stereo (`graph/stereo-voice`: four held voices, a *Pan*'s two channels into a voice
Output and across a `sum` boundary at two channels into a lifted *Delay* and a shared Output, and into a `newest` one downmixed
by the table, the two-channel mix then through the default insert graph compiled for two); two of the three read 0 (`graph/stereo-voice` read 0.134 in the I4a baseline, a flake it shows at the commit before too), and they run after
every scene but *bent* and *bent-still* so that every earlier row keeps its place. After *bent-still*, the inputs the
node rows leave unconnected, wired (`node/oscillator/fm`: the oscillator's linear FM), which must read 0. *Unison* and
*unison-sets* (below), then *live-arp* and *live-arp-held* (below), and after them the switch, sleep, routing and power scenes (below).

* *No-notes* is *Drop* with the scene's clips emptied of notes but launched, lanes added to them (volume, pan, a send, an
  insert-graph parameter, and the arpeggiated track's note-graph `velocity`, at sample cadence), and a live note held on
  every track whose note graph doesn't play by the clock.
* *Arrangement* plays a timeline that changes every 8 beats, with no loop brace (a loop jump releases the timeline's notes,
  a note event): an instrument with empty looping MIDI regions carrying a lane, timeline lanes on its pan, its wheel,
  pressure and a CC, and on a note-graph helper (a control through a smoother, so a `NoteControlGraph` with nodes, set every
  frame), a live note held; an instrument in a group with one-shot MIDI regions carrying an insert-parameter lane, a lane
  on its send, a held chord and a keyboard's wheel, pressure and CC moving every block; a stereo audio track in the group
  with looping audio regions (a stop and a start every period) whose insert graph takes the first instrument's sound
  through a Track audio node; a mono audio track at 44.1 kHz with warp off whose one-shot regions end before their sample
  does; the group's bus with a lane on its send; a return; lanes on the master's volume and a master-graph gain; the
  metronome; a sample preview looping. It warms up for 60 000 blocks (40 periods), since the code that starts and stops a
  region runs four times a period and takes that long to be optimised. Before it is, that path boxes a few doubles, about
  200 bytes a boundary: ADR-0005 rule 1's steady-state caveat (a rarely run path can run unoptimised).
* *Session-audio* plays session clips: a stereo audio track looping in re-pitch mode (lanes on its volume and an insert
  parameter) and a mono one with warp off (a lane on its send), both in a group's bus; the master's automation slot (its
  volume and a master-graph gain); an instrument holding a note, a lane on its wheel, a keyboard's pressure moving every
  block; the metronome; a sample preview looping.
* *Count-in* is a count-in longer than any run: the transport stopped, the clicks, a scene with an audio clip and a lane
  queued, an instrument holding a note.
* *Routed* is an instrument holding a chord whose patch binds the oscillator's pitch to the Note's (still, but
  converted per frame with its routed detune), routes an LFO and a Perlin into a filter's cutoff (with a lane on it in a session clip that has no notes: a curve as
  the base under routes), a gain and an oscillator's detune, and whose insert graph routes and binds LFOs and a Perlin into a
  filter, a gain and a pan: every routed parameter ramps every block, except the cutoffs, gains and detune, which are audio
  rate and evaluated at every frame; the insert graph also
  has each audio-rate path (a gain bound to one LFO, its buffer handed over; a filter bound to an LFO through a Map
  range with a route on top, `log2` per frame; a gain bound to the knob with a route on top), and two nodes in block mode
  (a multiply whose inputs are their last frames, and an Add whose operand an LFO binds, taken at the block's last frame). It runs after every row but *sets*, *newest* and *telemetry*, so every earlier row keeps its place.
* *Sets* sets values from outside every block, each a ramp: an instrument holding a chord (LFOs routed into its filter's cutoff
  and resonance and its oscillator's detune), a knob bound to its gain set every block, the strip's volume and pan, the master
  fader and a master-graph gain every third block, a route's depth in the patch and in the insert graph every fifth, and twice
  in its 15-block cycle a preset recall of every parameter of the patch and of the insert graph (options and stepped counts jump,
  a bound parameter takes nothing, and a parameter the node doesn't have goes the way a structural one would; routed bases ramp
  at block and audio rate); its insert graph's LFO is in
  block mode, and renders the whole block while a recall ramps its parameters. The command objects are made once. It runs
  after *routed*. Send levels are left out: `track/setSends` carries its levels in a record, and reading a double out of it by
  key boxes it (16 bytes a level a command; BACKLOG X10).
* *Newest* reads voices into an instrument's shared stage both ways: a chord held on an instrument whose voice tone
  feeds a shared delay, filter and gain (a sum), and whose voice envelope is bound to the filter's cutoff through a Map range
  (audio rate), routed into its resonance and bound to the delay's mix (block rate), and wired to the gain's CV too (one output
  feeding an input and a socket), so the newest voice is copied into the sockets every block; and a second instrument with the
  same patch and no note, whose sockets hold their last frame. A steal or a release is a note event, so none happens in its
  windows; the newest-voice tests (`instrument/newest.test.ts`) play them. It runs after *sets*.
* *Telemetry* is a chord held on a watched instrument (`engine/watchParams`), whose effective values the engine reads after every
  block, more often than the worklet's 30 a second (`Engine.effective()`, the status's `effective` part): a patch with a voice
  envelope bound to a shared filter's cutoff (audio rate, the newest voice) and routed into its resonance, a knob bound to a shared gain, an
  LFO routed into the oscillator's detune and the envelope into the LFO's rate in the voice stage, the oscillator's pitch bound to the
  Note's, and an insert graph with an LFO routed
  into a filter's cutoff and a knob bound to a gain. It reads the same record every time, so it must read 0; the keys are worked
  out again, once, when the owner or a graph changes (`engine/effective.test.ts`). A whole `status()` allocates its own records (the
  tracks, peaks and readouts) whether anything is watched or not, and about 25 bytes more a report with an owner watched (the
  spread that adds `effective` to the status), however many parameters are reported; the probe doesn't read `status()`. It runs after *newest*.
* *Arp* is a clocked arpeggiator holding a chord: a step every sixteenth, each a note event; it reads a byte or two a block
  (its band depends on the order of the rows, V8's tiering: BACKLOG X24). The same arpeggiator holding nothing is in *no-notes*.
* *Bent* is a held chord and a clip note every beat under a keyboard's wheel, pressure and CC 74 moving every
  block, on a patch that binds a saw's pitch to the Note node's (a moving pitch: `exp2` per frame) and routes its pressure, slide and
  bend into audio-rate parameters; *bent-still* is the same scene with the keyboard at rest. Both read 0 or what a note's own
  paths leave (X24) and the two must read the same. They run after the channel rows, so every earlier row keeps its place.
* *Unison* is the flagship voice at four unison lanes, spread (ADR-0007 rule 3): a held chord and *bent*'s clip notes, so the same note
  events, every lane's stage run with its own facts, each voice summing its lanes into two channels on the balance curve and the
  shared stage widened behind it. It must read *bent-still*'s bytes and nothing beyond. *Unison-sets*, after it,
  is the same scene with the voices set from outside three times every 16 blocks (`track/setVoices`: the detune, the spread and the
  blend, once while the lanes' gains still ramp): a set is rare and runs unoptimised (ADR-0005 rule 1), so it reads what the sets
  box (`VoicePool.configure` among them).
* *Live-arp* is a keyboard's commands on a cycle of 6 beats (a chord pressed, the pedal down, the keys up with the pedal holding
  them, the pedal up, a second chord pressed and released), through an arpeggiator and an echo: the live notes' numbered
  sources and presses, the arpeggiator's held chord and its steps' identities, the echo's repeats waiting in its pending list and
  the keyboard's held keys and pedal, all in a window. It reads 0 or a byte (the commands, which allocate: ADR-0005 allows it).
  *Live-arp-held* holds the first chord from before the start and sends nothing in a window: the same arpeggio and echo with no
  command, which reads 0.
* The **switch scenes** run after the live scenes, each after the one before, so no earlier row moves. *Switch* is a held chord on a
  voice whose filter, whose LFO (bound to a pan's position and routed into the filter's cutoff) and whose insert graph's delay are each switched
  off and on every 20 blocks by `track/setParam`: the reads at a block's end, the fades of the outputs and of a delay's and a filter's inputs,
  the skip of a node that is off, a binding that holds, a route that falls to its base and the wake, in every voice copy and in an insert
  graph. *Switch-bypass* sets the filter, the pan, a compressor, the delay and a test node with 64 frames of latency (`tests/harness/latent-node.ts`)
  to bypass and switches them: the crossfades into and out of bypass, the pairs passed while off, the latency line. *Switch-use* switches module
  uses off, on and bypassed, in a voice and in an insert graph: the boundary's fade in place, the skip of everything inside an off use.
* *Dormancy* has a clip note every beat at velocities that alternate between two layers whose oscillators and filters a compare on the velocity
  switches (a note-on walks, and the other layer's LFO goes dormant), a voice reused after its last note left parts dormant, an unwired LFO (not
  heard), and an insert graph in which a reverb, read only by a gain switched every 25 blocks, stops and wakes reset. *Sleep* plays a pluck every
  two bars on a track whose insert has an echo and a gain, sent to a return with a reverb: between plucks each of them stops by silence, and at the
  next note each wakes at its turn. *Sleep-knob* turns the return's reverb's size every fourth block while it counts its tail, so its tail is worked
  out again after each set: the declaration returns a number, which boxes unless V8 inlines the call (BACKLOG X30).
* *Routing* is the four routing nodes in an insert graph, their choices moved by commands and by an LFO. The routing nodes' own rows (alone, at two
  channels, under a curve, at four channels) are probed after the sleep scenes, so every earlier row keeps its place.
* *Power* is *telemetry*'s read of the parts' power states (`Engine.power()`, the status's `power` part), after every block with the effective values,
  on a watched instrument whose patch has a filter stored off, an LFO only it reads (dormant), an oscillator wired to nothing (not heard) and a module
  use bypassed, and whose insert graph's echo and reverb sleep between its plucks: the voice stage read from every sounding copy, then idle. The record
  and its codes are reused between revisions: it must read what its companion row reads (both 1.64 B a block in the baseline). That row,
  *power-unread*, is the same scene watched and never read: the baseline *power* is read against (what the watch and the scene cost without the read). The two run last of all, *power* first.

A late scene's script (`SceneScript`) says how it starts (a scene launch, the arrangement's play, a count-in), its loop when
its session clips don't, the samples it adds, a command for each block (the keyboard's), always the same objects, and a call after each block's render (the telemetry scene's read).

`ALLOC_SITES=1` samples the twenty-seven scenes and the five worst nodes (plain or under a curve) once more with V8's heap profiler (256-byte interval) and
writes the top twenty stacks and functions to the JSON as `sites`; which function a byte is attributed to depends on
what V8 inlined into it, so `ALLOC_SITES=noinline` repeats the whole run with inlining off (it reads about 60% higher in
*Drop*). `compare-runs.ts` refuses to compare runs that differ in inlining. A run takes about 4 minutes.

## Golden renders

A render of the shipped content, stored as audio, answers "did the sound change?" when no one can listen. The reference set
is 61 renders (both examples' scenes, the demo project's, the Starters' tracks and the Factory's items), described in the
first set's [README](../measurements/engine-pi-i0/README.md#the-reference-set-step-6). The set is retaken after the
renders that changed are compared by the hearing measures ([below](#hearing-measures)), and listened to where those leave
a render open: the manifest, the fingerprints and the list of what changed are in
[measurements/engine-pi-i6](../measurements/engine-pi-i6/README.md) (`references.json`, `fingerprints/`;
`MEASUREMENTS_CAMPAIGN` in `tests/harness/references.ts` names the folder; the set before it stays in
[measurements/engine-pi-i5](../measurements/engine-pi-i5/README.md)). The set the engine work started from stays in
git beside it (`docs/measurements/engine-pi-i0/`), for the listening pass that compares the content's sound with it.
`tests/golden/content.golden.test.ts` renders every entry of `references.json` again and compares it with the reference in
the mode the entry calls for ([ADR-0012](../decisions/adr/0012-determinism.md) rules 6 to 8), and checks that the manifest
lists exactly the set; `note-identity.golden.test.ts` (the note identities, [below](#comparing-with-the-commit-before)) and
`plan-form.golden.test.ts` (the plan form against the patch form, ADR-0010 rule 1) sweep the same renders and read nothing
stored. These 184 tests run in `npm test`, and so in CI; a missing
manifest fails them. What content compares depends on the command:

| Command | Set | Content compares | Fails on |
|---|---|---|---|
| `npm test` (CI too) | nothing (`SFX_RENDERS_DIR` is not read) | the fingerprints, *settled* and *stochastic*, and each render's WAV bytes against the manifest's sha256; no WAV is read | bytes that differ; a band over 1 dB (settled) or 6 dB (stochastic), a stochastic render's length off by more than a block, the list; the note identities; the plan form against the patch form, bit for bit |
| `GOLDEN_BYTES=0 npm test` | `GOLDEN_BYTES=0` | the fingerprints alone | as `npm test`, but not the bytes |
| `npm run golden` | `GOLDEN=1` | all `npm test` compares, each settled render first lined up on the WAV, and *exact* against every WAV in the renders folder | all `npm test` fails on, and a frame over 1e-6 or a WAV whose sha256 is not the manifest's; with no WAV in the folder, exactly what `npm test` holds |
| `GOLDEN_BYTES=0 npm run golden` | `GOLDEN=1 GOLDEN_BYTES=0` | as `npm run golden` | as `npm run golden`, but not the fresh render's bytes (a WAV whose sha256 is not the manifest's still fails) |
| `GOLDEN_EXACT=0 npm run golden` | `GOLDEN=1 GOLDEN_EXACT=0` | the fingerprints, lined up on the WAVs that are there | the fingerprints, not the bytes or the frames |
| `npm run golden:report` | `GOLDEN_REPORT=1`, content only | as `npm test`, with a line per render | no distance; a render that throws or a manifest that does not match the set |

Every run prints content's summary: how many renders are over a tolerance (and, when any are, how many failed on their
bytes alone, by name), the worst ratio of distance to tolerance per
measure, the fingerprint cells that moved, how many renders give the WAV bytes the manifest records (`bits: 61 of 61`), and
the platform. The bytes gate in `npm test` and `npm run golden` beside the fingerprints (ADR-0012 rule 6), since Linux x64 in
CI gives the manifest's bytes for all 61 ([baselines](../reference/baselines.md#engine-pi-i6)): a gain of 0.5 dB on every
render fails all 61, and one bit flipped in one sample fails that render, both measured on the Apple M3 Pro and holding
on Linux because its bytes are the same, which exact mode's 1e-6 lets through. The fingerprints alone (`GOLDEN_BYTES=0`) let more through, measured with
one gain on every render: a settled render fails from 0.91 dB (0.90 passes), a stochastic one from 6.00 dB (5.99 passes).

A red golden in `npm test` names the render, says its bytes differ from the manifest's, and gives its fingerprint distance
and the cells that moved. Many cells moved is a change of sound: if it was meant, retake the set (below); if not, it is a
fault. Every render's bytes moved with 0 cells moved is last-bit noise, most likely a Node update that moved the last bits
of `Math.sin` or `exp`: `GOLDEN_BYTES=0` leaves the fingerprints gating (in CI too, set on the workflow's `npm test` step)
until the set is retaken on the new Node.

| Mode | Passes when | For | Limit |
|---|---|---|---|
| exact | no frame differs by more than 1e-6 (the shorter render padded with zeros) | a change that must leave the sound as it was | needs the WAV; any change of sound fails it |
| settled | no band of the fingerprint differs by more than 1 dB | a sound that is allowed to change a little | passes a +1e-4 cent detune and a 1-sample shift; a small release change can pass |
| stochastic | the whole render's average spectrum per band within 6 dB | the renders with seeded random sources (33 of 61) | coarse: misses a muted bass or hat in a scene; a reseed moves it up to 6 dB |

`GOLDEN_EXACT=0 npm run golden` leaves exact mode out: every render is checked in settled or stochastic mode only, and a
WAV that is present still lines a settled render up. It is for changes that alter the sound on purpose before the
references are retaken. `GOLDEN_BLOCK_MODE=1 npx vitest run tests/golden/block-mode.golden.test.ts` renders every entry with
block mode on and off (`setBlockModeDefault`, ADR-0005) and holds them within 1e-6 of each other; it needs no WAV.
`npm run golden:report` prints `npm test`'s comparison as a table, a line per render (its class, each measure's distance
against its tolerance and the ratio, the fingerprint cells that moved, the sha256 of the fresh render beside the manifest's),
for a person and a script; it is how a platform's distances are read (`golden-report.ts`).

The fingerprint is the energy in 28 third-octave bands from 40 Hz to 20 kHz per STFT frame (4096 Hann, hop 2048), kept
in git (`fingerprints/<id>.json`). *Settled* averages power over 8 frames, floors each cell at max(−80 dBFS, the
group's loudest band less 50 dB), sums the contiguous low bands holding under three FFT bins, and, when the WAV is
there, first aligns the renders on their global lag within one block. A failure names the render, channel, time and
band that moved most.

The WAVs are not in git. They live in `renders/<commit>/<id>.wav` at the repository root (gitignored, so each checkout
and worktree has its own; `SFX_RENDERS_DIR` points elsewhere). With them `npm run golden` runs *exact* as well as the
fingerprints and the bytes; without them (a fresh checkout) it holds what `npm test` holds, the fingerprints and the bytes,
which need nothing outside git.
`scripts/engine-harness/render-references.ts` writes the set, and refuses a dirty tree unless `--allow-dirty`, and a
render that is not finite or not audible; `--verify` renders again and compares every sha256 with the manifest (it writes nothing):

```bash
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
```

At the manifest's commit a second render reproduces every hash; at a later one a mismatch means the engine's output
changed. `npm run golden`, with the WAVs, is part of the gate for a change to an engine path (`core/engine`, `core/dsp`,
`core/instrument`, `audio/`: run it beside the audio specs): where `npm test` says only that a render's bytes moved, exact
mode names the channel and the frame that moved most, and by how much, against the WAV.

The references are retaken on purpose when a change is meant to alter the sound, a reseed included
([ADR-0012](../decisions/adr/0012-determinism.md) rule 8). From the change until the retake, `npm test` and `npm run golden`
fail every render that moved at all, by its bytes (and `npm run golden` by exact mode where it moved by more than 1e-6). `GOLDEN_EXACT=0 npm run golden` shows
that the moves stay within the fingerprints' tolerances where they should; the moved renders are compared with the hearing
measures ([below](#hearing-measures)) and listened to where those leave a render open. Then the change is committed (the
script refuses a dirty tree), the set is rendered at that commit and committed straight after it with a list of the renders
that moved, as the campaign folder's `step-*-moved-renders.md` are; `--verify`, `npm test` and `npm run golden` pass on it.
The change's own commit is red in `npm test` until then, so the two go together into one push.

## The preset gate

`tests/preset-gate.test.ts` is the structural part of [ADR-0015](../decisions/adr/0015-macros-and-presets.md) rule 6, which
the rule's scope holds the Factory to in the PI: a test per Factory item (50), named by its id. As ADR-0015's Consequences
have it, it is a suite of its own, not in `npm test`: `npm run test:gate` (`PRESET_GATE=1`; without it the file collects no
test), run before a Factory change and in CI, after `npm test`, where a failing item fails the job. It takes about 27 s on an
Apple M3 Pro.

Each item plays the reference phrase as `tests/harness/preset-gate.ts` sets it up, rendered as the reference renders are (the
bounce, 6 bars, up to 4 s of tail, 48 kHz): an instrument on a track of its own, and an audio effect over the Starters' sine
playing it, on the track, a return or the master as its input says (both as the CPU harness plays them); a note effect is
the sine's note graph, and a MIDI clip the sine's clip. On that render every item is held to:

* finite, and audible: the peak above 0.001 (`FACTORY_AUDIBLE_PEAK` in `src/core/examples/factory/held-note.ts`);
* a second render the same bit for bit ([ADR-0012](../decisions/adr/0012-determinism.md) rule 1);
* its project saved and reopened (`serializeProject`, `parseProject`) with no warning, and rendering the same bit for bit.

The phrase's peak is printed for every item and named in every failure's label, the held note's failures included; the
phrase's peak has no bound of its own. The level is held where ADR-0015's
scope keeps it, "today's bound": an instrument's held note, as played and after a Randomize roll, under 0.97
(`playHeldNote` and `FACTORY_PEAK_LIMIT`, the render and bound `factory.test.ts` holds too). An effect, a note effect or a clip
has no peak bound. The checks are soft, so a failure lists every check the item failed. Rule 6's 40 µs per voice per
block, a voice with all its lanes, is asserted by `npm run measure` over every Factory instrument's per-voice row
(`engine-presets.measure.test.ts`, `overBudget` in `cpu-presets.ts`), which also fails when a Factory instrument has no
per-voice row (`missingPerVoice`; none has today). CI does not run it (`npm run measure -- tests/measure/engine-presets.measure.test.ts`, that file
alone, 21 s on an Apple M3 Pro; BACKLOG T24). The gate
cannot tell an audio effect that does nothing from one that works, as the sine under it is audible either way (BACKLOG
L13).

## Quality tests

How clean a node sounds, as figures a test holds ([ADR-0011](../decisions/adr/0011-anti-aliasing.md) rule 4; ADR-0005 rule 6). They
are in `tests/quality/`, one file per node (`oscillator`, `filter`, `comb`), and run in `npm test`; every figure is deterministic
(no timing, no randomness but seeded), so a threshold can sit close to it.

* **The measures** (`tests/harness/quality.ts`, pure functions of a rendered signal): the aliasing figure, the strongest component
  off the harmonic grid between 20 Hz and 16 kHz against the fundamental, and the same over the whole band, read from one window
  of 65536 frames after a settle through a Blackman-Harris window, each component by its main lobe's energy; its worst window
  under a sweep of a width or of sync resets (`aliasingUnderSweep`, for a fixed fundamental only: a pitch sweep smears the aliases
  and reads 4 to 8 dB better); the harmonic levels against an ideal wave; a tone's frequency, within 1e-5 cent from C0 to C8; and
  the zipper test's two Goertzels. The figure is blind where the rate divided by the fundamental is whole (a fold lands on a
  harmonic): it reports `hidden`, the loudest fold it cannot see, and the tests' tones avoid such frequencies (2000.5 Hz, 5003 Hz).
  `quality.test.ts` holds the measures against a sine, a naive saw whose folds are worked out from its series, and a saw built from
  its harmonics, within 0.5 dB and 0.1 cent.
* **The driver** (`tests/harness/quality-drive.ts`): one node alone, created as the executor creates one, its parameters at their
  defaults or moved per frame (a buffer) or per block (a value), a signal on its first input, its first output collected, in
  blocks of 128; it also holds the thump probe (two sines through cutoff jumps between 80 Hz and 12 kHz).
* **The thresholds.** A floor where ADR-0011 rule 4 sets one (50 dB at *Normal*, 70 at *High*); each test holds what was measured
  3 dB under it and never under its floor, and a figure with no floor (thin pulses, 44.1 kHz, hard sync) is recorded and held 3 dB
  under. The figures sit in each file's table; `QUALITY_FIGURES=1` prints the comb's. The filter's file holds its response at rest
  against `designBiquadInto`, the lines a moving cutoff leaves at the multiples of 375 and 3000 Hz, the thump, self-oscillation's
  pitch and level, the top of `res` and the drive; the comb's its heard pitch and pole, the first echo after a jump, the burst above
  8 kHz, the pick position, and random modulation of every parameter at feedback ±0.995: 150 seeded signals, each six seconds
  of the loop after a burst of noise, and a ring grows when a later second is 3 dB louder than the first after the burst, a
  second is louder than the burst's own, a second is over +20 dBFS, or a frame is not finite (`combRingGrowth` in
  `figures.ts`). A stiff-string or modal node passes it before anything is built on it (BACKLOG X37).
* **The old nodes' figures** (`tests/quality/before.test.ts`, `figures.ts`), printed with `QUALITY_BEFORE=1` and skipped otherwise:
  the naive oscillator's are reproduced through *Lo-fi*; the filter's are the current filter's, the old one's being only in the record
  ([campaign](../measurements/engine-pi-i5/README.md#step-1-the-figures-before), `before.json`).
* **The kit's helpers** have their own tests beside them (`src/core/dsp/aa/*.test.ts`, `fast-math.test.ts`) and their cost rows in
  `engine-kit` (above). The fits of `sinTurn` and `tanPi` and the halfband's design are reproduced bit for bit in `npm test`
  (`tests/harness/fast-math-fit.ts`, `halfband-design.ts`).
* **Denormals**: `src/core/dsp/nodes/denormals.test.ts` feeds a filter, a comb, an EQ, a delay, a ping-pong and the math node's
  *Smooth* one impulse and ten seconds of silence, and fails if any state is left under 1e-20 (and the delay and the ping-pong under a buffer at blocks of 1, 7,
  100 and 128). Each flush was taken out once and its cases failed; a filter at `res` 1 is checked to ring on, finite, and not grow.

## Hearing measures

Whether two renders sound the same, or how they differ, as figures, when no one listens or before someone does
(`tests/harness/hearing.ts`, tested in `hearing.test.ts`; `scripts/engine-harness/measure-listening-2.ts` runs them over a
listening page's pairs). Pure functions of `Float32Array` channels and a rate, like `quality.ts`; they allocate freely. The file's
header says how each works and which way each errs.

* **Loudness** by ITU-R BS.1770-4 (the K-weighting worked out at any rate, 400 ms blocks every 100 ms, the gates at −70 LKFS and
  10 LU under), the loudest 400 ms window, and a true peak oversampled 4×.
* **"Is it the same sound?"** (`alike`, `sameVerdict`): seven readings, and any one that finds a difference makes the pair
  different; a reading near its threshold is left open.
  * The noise-to-mask ratio of a simplified ITU-R BS.1387 (PEAQ) basic model: frames of 2048 with a hop of 1024, a full-scale sine
    taken as 100 dB SPL (`PLAYBACK_DB_SPL`), quarter-Bark bands from 40 Hz to 18 kHz, the difference of the two magnitude spectra
    as the noise (so a shift by a fraction of a frame is no difference), a tonality-weighted mask; above 0 dB is audible.
  * The level of each band over 85 ms (three frames), counted while the band is within 40 dB of the loudest frame around it; over
    1 dB counts.
  * The pitch of partials steady for 0.2 s, from 30 Hz to 5 kHz; over 5 cents counts.
  * For two channels, the level between them (1 dB) and their coherence, band by band (from 0.04 at a coherence of 1 to 0.35 at 0).
  * The loudness (1 LU).
  * A click only one file has (the second difference's energy in 1 ms windows standing 10 dB over the loudest window of the 20 ms
    around it, and bursts of 5 and 20 ms against their own surroundings), and a dropout only one file has (0.5 to 10 ms, 20 dB or
    more under the other, the two agreeing on both sides).
* **A description** of a pair meant to differ (`describeDifference`: loudness, RMS, peak, third-octave levels, the spectral
  centroid, a band's level, the aliasing figure against a known fundamental), tracks over time (RMS, a band, a tone's frequency),
  and a file's health (`fileHealth`: non-finite samples, true peak over 0 dBTP, DC, clicks anywhere, silence, the channels'
  balance and correlation).

What they cannot see, towards *the same*: a vibrato's depth on a pure sine, a change more than 40 dB under its frame within one
frame, a dip shallower than 20 dB. Towards *different*: two takes of random or interfering material (grains, free-running voices
that land elsewhere), which differ bin by bin and may sound alike, and a click just after a loud sound, since there is no masking in
time beyond a frame. A verdict on such a pair needs the render's nature beside it.

## Comparing with the commit before

A step that rewires how a node plays, and must sound the same where it can, is checked against the commit before it: the old code is
read through `git archive <commit> src/core` into `$TMPDIR` and imported beside the new (ADR decision 205), and each case runs on
both, bit for bit where the arithmetic is the same and within a stated bound in cents where it is not. The scripts in
`scripts/engine-harness/` are the models:

* `compare-pitch-nodes.ts [<commit>]`: the sampler and the comb on `Note.pitch` against their old `freq` and follow paths, over the 128
  keys and several roots, held and on a moving pitch.
* `compare-pitch-oscillator.ts <commit>`: the oscillator, the filter's key tracking and each rule of the content's rewire, with the
  conversions counted.
* `count-steals.ts [<out folder>]`: renders the reference set with the code as it is, counts the steals and the LFOs on a random
  shape in each render, and compares each with its reference WAV: which renders a change of the steal moved.
* `compare-render-sets.ts <before> <after>`: two folders of renders compared render by render, with the levels, for a listening check.
* `compare-hearing.ts <before> <after> [<out.json>] [<id prefix>...]`: two folders of renders compared by the [Hearing measures](#hearing-measures):
  which are the same bytes, and for each that moved the verdict (same, open, different), the readings behind it, the peak and the
  loudness. Prefixes (`low-light/`) keep it to some of the renders. A folder is a path or a name under `renders/`.
* `render-set.ts <folder>`: the reference set rendered with the code as it is into a folder, nothing else (no manifest), so a step that
  moves renders lists them against the set before on a dirty tree without rewriting the committed manifest.
* `pin-route-free-signatures.ts [<commit>]`: the preset signatures of the frozen route-free graphs as the code at a commit signs them
  (the values `wire-signatures.test.ts` pins).
* `probe-bent-first.ts`: the allocation probe's *bent*, *bent-still* and *routed* scenes in a fresh process, the order in which a
  moving pitch's per-frame conversion is met before the node rows have warmed the code.

A change that is meant to move the sound by one cause only is checked by putting the old cause back on a scratch copy of the tree: whole
blocks' step rendered the 61 references again with every track split at every note as before, and all 61 of the previous set's sha256
hashes came back, so nothing but the splitting had moved. Two more techniques belong to note events. A list that grows by doubling is
tested with a case that fills it one past its capacity (`notefx/list-growth.test.ts`, `engine/list-growth.test.ts`); the trap is in
[gotchas](gotchas.md). Note identities are swept over the reference renders by `tests/golden/note-identity.golden.test.ts` (in
`npm test` and `npm run golden`): every note-on of the 61 renders, 3795 of them, and no two notes of different origin share an identity.
It reads the notes that reach an instrument, so it cannot see a note a merger drops because it took it for another: that note never
gets there (BACKLOG T25).

## Swaps: installs, builds and the dip

A graph's install ([graphs and nodes](../architecture/graphs-and-nodes.md#building-and-installing-a-graph), ADR-0010) is held by
the engine's own tests, each against a **twin**, the same engine with the same track and chord that is not edited
(`core/engine/install-by-identity.test.ts`, `background-voices.test.ts`, `sliced-builds.test.ts`, `duck.test.ts`,
`graph-builds.test.ts`):

* **Bit for bit where nothing changed.** A kept node with no changed node upstream renders as its twin's, a held chord under a wire
  added to an unconnected node, a reverb's tail under an edit off its path, a count change's kept copies, a build pending (the
  running graph plays on as without it, a note-on included). The tests compare the bits (`sameBits`) and the instances by
  identity of the objects.
* **The measure for a step into a state.** A row of "no step into a node's state" (rule 3) renders the edit and the twin for two
  seconds, longer than every delay in it, and measures the **difference from the twin** before the master's soft clip
  (`Math.atanh` of the render: near full scale the clip bends the two waveforms differently), so the tone is not in the measure,
  only the dip, the new sound and any step. Its largest third difference reads a linear fade's corner on a tone of peak A as A / T
  for a fade of T frames, two ramps that start or end together twice that, and a step twice its height; the bound is two and
  a half corners plus the difference's own tone, 2.3 dB over two ramps together on a 110 Hz sine, and the rows at −20 dBFS
  also hold −60 dBFS absolute. **Its limits:** it is a high-pass, so it assumes nothing low-passes between the node that keeps
  its state and the output (a step replayed through a two-pole low-pass at 2 kHz passes up to −19.5 dBFS: a row with such a
  node needs another measure); the smallest unfiltered step it lets through is −65.3 dBFS at 48 kHz (−64.5 at 44.1, −71.5 at 96),
  −44.2 at 1 kHz near 0 dBFS, where two reverb rows catch their mutations only at 110 Hz; a row at gain 1 that drives the master's
  `tanh`, or an edit that drops an echo the twin still has, can fail falsely; and every stateful node has one audio input today,
  so a node with two, one of them changed, is not a case yet.
* **Mutations on a scratch copy.** These tests are held by changing the code and watching a test fail: the fades' and the match's
  (the wait for the fades down, a dropped build's inputs, the insert graph's exception, the one-hop rule, the tables, the removed
  wire), the install's freeze, the shared per-plan parts. A mutation is made on a **scratch copy** of the tree (`git archive`
  or a worktree into `$TMPDIR`), never in the working tree, and a test added with a fix is run once without the fix
  ([gotchas](gotchas.md)).
* **The build harness** (`engine-build`, above) measures what a build costs: units per node type, the heaviest `create`, the slices at
  the constant (`BUILD_UNITS_PER_BLOCK`: the p99 of the slices no collection fell in is held against the calibration, a p99 of 0.3 ms on the flagship (it reads about 0.19), the collections reported
  apart; on the shipped content the p99 is about 0.6 ms, accepted for now, BACKLOG X31), the pool's allocation at the cap, the 80-node voice (`tests/harness/patches.ts`, `voice80Patch`) at 32 voices, and
  what an edit leaves the collector (`garbage/...`). The constant is read from these rows and is not changed without them.
* **The worklet trace** (above) runs the same edits in the real worklet: its `swap` activity adds the 80-node voice and edits it every
  200 ms under a playing scene; the check is the device's underruns, read beside its control, `held`.

## Switching parts off

What holds [ADR-0008](../decisions/adr/0008-switching-parts-off.md) ([graphs and nodes](../architecture/graphs-and-nodes.md#switching-parts-off)).
Each check is a test in `core/instrument` unless it says otherwise.

* **Click-free.** A part switched off, on, into and out of bypass, reversed mid-fade and switched every block is held by the largest
  second difference |x[n] − 2x[n−1] + x[n−2]| of a 110 Hz sine at −20 dBFS through it, read from before the first switch: under −60 dBFS
  (`switching.test.ts`, `bypass.test.ts`, `routing.test.ts`, `sleep.test.ts`). A step or a corner of a fade shows there.
* **With every part active nothing changed.** A patch with no part off, no routing node and no switch binding renders bit for bit as it did
  without the feature (the golden set, and the control family of the next check), and its stages check one counter at rest.
* **Module uses against the flat patch** (`use-differential.test.ts`). Each cell renders a patch with a use whose `active` is switched
  against an oracle, the same patch with every use gone and a plain *Gain* after each output of the use, switched on the use's schedule,
  within 1e-6 through the fade and the off period. The cells cross the readers of a use's output (an input, a sum, a binding, a route, a
  switch binding, a pair's input, a sink, a *Send*), inside or outside, nesting 0 to 2, the same stage or a later one, ports sharing an
  output, blocks of 128, 37 and 1, bypass, and an install at each quarter of a fade, but not every combination: cells in a later stage
  go to nesting 1 only, install cells use nesting 0 and no 1-frame blocks, exits are set to bypass only in install cells at nesting 0,
  and no node in the test has latency. `DIFF_REPORT=1` prints every cell's figure. A change
  to the scopes starts here: a failing cell is a defect at the boundary, not in the oracle.
* **The walks against no walks** (`dormancy-differential.test.ts`). The plan compiled with dormancy and with only the unheard nodes skipped,
  the same switches set at the same block edges: bit for bit where every part is stateless, and within a stated bound up to the block in which
  a part that keeps state wakes. A reader that runs never reads a dormant producer's stale frames, and a dormant node does not run.
* **The dormancy twin** (`dormancy-twin.test.ts`, `dormancy-twin-fixtures.ts`, `dormancy-twin-silence.ts`). A second implementation of
  dormancy and sleep that shares no code with the engine. For a cell (a patch, the versions an install adopts, a schedule of sets, curves,
  notes and installs, a block length, and for an insert graph its input) the engine runs as shipped with its walks, and the twin renders the
  same cell with dormancy off, where the test itself skips, resets and fades each node at its own boundary on a schedule the rules give: its own
  backward walk over the patch's wires, and for the stop by silence the buffers' silent states and causes, the entries' levels and each node's
  count against its tail. The engine's `process` counters must equal the schedule exactly, and the two renders agree within 1e-6 in every block.
  The readings the ADR leaves open are listed in the fixtures (`READINGS`), and the twin has mutations of its own (`renderTwin`), each of
  which must move its output or its counters. A change to a rule of ADR-0008 (4 to 9) is made in the twin first: a rule the twin does not
  state is not held.
* **Parts of it alone.** `switching.test.ts` (the switch, the first read, the holds), `bypass.test.ts` (pairs, latency, the fade order),
  `module-scopes.test.ts` and `module-latency.test.ts`, `dormancy.test.ts` and `sleep.test.ts` (the stops and wakes by counters),
  `compressor-rest.test.ts` (a compressor stopped by silence has let go of its gain reduction, against the render that never sleeps),
  `routing.test.ts` and `dsp/nodes/routing.node.test.ts` (the nodes' fades, equal power, masks and the 50 ms rule; two voices on
  different layers each run only their own), `switching-stored.test.ts` (stored values, bound or not, through installs),
  `shipped-dormancy.test.ts` (nothing of the shipped content is switched, so no walk runs, and one node is not heard),
  `notefx/switching.test.ts` and `engine/note-switching.test.ts` (notes released, none hanging, a held key not struck again) and
  `engine/power.test.ts` with `power-scan.test.ts` (the power states).
* **Cost.** `engine-dormancy` times the **0 µs pairs**: a branch (an oscillator, an LFO on a filter's cutoff, a reverb, a gain) switched
  off, dormant because its only reader is off, wired to nothing, or the unselected branch of a selector made of `active` bindings, each against
  the same insert graph without the branch. The two patches are timed interleaved, trial by trial, and the figure is the median of the
  paired differences; a pair is **within the floor** when that median is no more than the spread of the differences above 0 (a patch that
  measures faster counts). The same file times a return's reverb asleep against the empty return, a voice-stage branch dormant at 8 × 4, and the
  **walk** on the flagship reference at 32 voices × 4 lanes: one voice's walk with every part running and with a part off, a block with a
  switch toggled every block and every third block, and a chord's note-ons, walked and with the walks off. `engine-note-on` times the
  **note-on blocks**: a voice of four oscillators (or four uses of a module) with three switched off, stored or by a wire from the velocity,
  against the voice with one and with all four; a row is within the floor when its median is no more than the one-oscillator voice's range of
  trials above that voice's median. A part that is not running does no DSP work; the figures show what its skip check costs. The figures are in [baselines](../reference/baselines.md).
* **The allocation probe** has the switch, sleep, routing and power scenes (above). *Switch*, *switch-use*, *sleep* and *routing* must read 0; *switch* read 0.43 in one run with the startup code, and
  [probe-startup](../measurements/engine-pi-i4b/probe-startup/README.md) has the counts.
  *Sleep-knob* reads the boxed number that `tailSeconds` returns; *switch-bypass* (0, 0.87 or 1.08 B a block by run) and *dormancy* (2.90) are in BACKLOG X30. The routing nodes' rows read 0 but for a fraction of a byte under a
  curve, and *power* must read what *power-unread* reads.
