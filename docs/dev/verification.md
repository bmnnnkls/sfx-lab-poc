# Verification

What the checks cover and how CI and the production build are set up. Commands are in [setup](setup.md).

`npm test` runs unit tests and `tests/architecture.test.ts`; `npm run build` typechecks application and browser-test
code and bundles production assets. Use `npm ci` to reproduce the lockfile on Node 22.12+ (including platform-specific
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
* **Before a commit**: `pulse` and the groups of the paths the commit changes.
* **At the end of a plan step, and before merging**: every smoke group (`npm run test:smoke`), and the audio specs
  when `core/engine`, `core/dsp`, `core/instrument` or `audio/` changed. Changes to `core/engine`, `core/dsp`,
  `core/persistence`, `storage`, `app`, the project store, `support/`, the configs or the lockfile run every group even
  before a commit.
* **CI** runs every smoke group on pull requests and `main`.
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
multiples of 375 Hz (the block rate) on a slow sweep, below −80 dBFS (`zipper.test.ts`); on the filter's cutoff the
multiples of 3000 Hz are its 16-frame redesign and are measured against the filter fed the same sweep directly.

A change that must leave what every shipped graph compiles to as it was is held by a fixture written by the code
before the change: the channel counts of the 115 shipped graphs (`shipped-channels.test.ts`, `WRITE_CHANNELS=1` writes
it again) and the 272 signatures of the shipped content (`shipped-signatures.test.ts`). Capture it at the commit before,
show that it passes against that code and fails when one count or one byte is changed, and when a step moves entries on
purpose, list which and why (the graphs holding a replaced node, say) rather than writing the file again unread. Where a
step changes some renders on purpose, the rest of the change is shown neutral by taking the changed part out: with the
reverb returns muted, the ten renders I3a changed were bit-identical to the commit before. A node rewritten on a shared
helper is compared with the old expression by `Object.is` over a sweep that includes 0, −0 and the range's ends
(`layout.test.ts`). Two builds are timed in one window in the order A, B, B, A (the harness's rows of both, then
`compare-runs.ts`), so a drift in the machine's load falls on both.

The harness's own code is tested in `npm test` (`tests/harness/*.test.ts`), including the golden harness's self-checks:
a render against itself passes *exact* and *settled*, a 0.5 dB gain change fails *exact*, a 1.5 dB one fails *settled*, a
1e-7 perturbation passes *exact*. The measurements and the golden check over the reference set run only when asked.

Unit tests sit beside the code; `core/examples/route-fixture.ts` holds the shared modulation-route fixtures (exported from `examples/index.ts`) for tests of anything that copies or compares a wire. Two repository-wide tests guard structure: `tests/architecture.test.ts` (the layering
in [overview](../architecture/overview.md#layers) and the package allow-list) and `tests/status-subscriptions.test.ts`
(no `ui` component selects the whole transport status). The sanitizer and the refusal of files below the current format version are tested against the committed fixtures
in `core/persistence/fixtures/` (saved at the current version; there are no migrations); what the examples sound like is held by the golden renders
([baselines](../reference/baselines.md#bit-for-bit-references)).

The Pages workflow runs unit/architecture, build/typecheck and smoke checks on PRs and main. PRs get read-only
permissions. Only main builds the deployment with its repository base path and publishes, after checks succeed.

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
one (`npm run measure -- tests/measure/engine-nodes.measure.test.ts`). The library is `tests/harness/`; each of the six
engine runners prints one JSON object (the environment, the load average before and after, whether the run is a
baseline, and its rows), and `MEASURE_OUT_DIR=<folder>` also writes it to `<folder>/cpu-<section>.json`.
`timeline-automation` prints a JSON object of its own, without those fields, and ignores `MEASURE_OUT_DIR`.

| File | Measures |
|---|---|
| `engine-cpu` | ms per 128-frame block for every scene of both examples, the demo project and the Starters, with the compiled node instances and the sounding voices |
| `engine-nodes` | µs per block for every registered node type alone on seeded inputs (a stereo row for each type that takes a channel override, `hasChannelOverride`), then the inputs those rows leave unconnected, wired (`node/oscillator/fm`) |
| `engine-presets` | µs per block for the reference phrase (a held note, a chord, a sixteenth pattern, and the idle track) on every Factory item, each instrument track of the examples alone, the Starters, the two reference patches and the flagship voice at 4 and 8 unison lanes (`flagship-4-lanes`, `flagship-8-lanes`, after the two reference patches), and µs per voice per block, a voice with all its lanes (ADR-0015 rule 6): (the chord's cost less the idle cost) divided by the voices sounding at the chord; `BLOCK_MODE=0` runs it with block mode off (ADR-0005), for what block mode saves |
| `engine-alloc` | bytes allocated per block by sixteen scenes (thirteen of them after the nodes), by each node type alone, plain and under a curve, by the lifted types at four channels and three graphs through the channel paths, by the bent-wheel scene and its twin at rest, by the oscillator with its `fm` wired, and, last, by the unison scene and its twin with live sets ([the allocation probe](#the-allocation-probe)) |
| `engine-build` | ms to build the flagship voice's instrument (`new Instrument`: the plan, every copy of the voice stage, the pool) and the memory one holds (typed arrays' backing stores and heap, each the growth over four kept between forced collections), at 8 voices, 32, the cap's 32 at 4 lanes and 16 at 8, and 32 at 8 for scale (`build/flagship/<count>x<lanes>`, `cpu-build.ts`; the cap of ADR-0007 rule 5); then, as `build-slices`, the builds in slices (ADR-0010 rule 2, `cpu-build-slices.ts`): every instrument and insert graph plan of the example projects, the demo and the Starters built once each at the worklet's budget (`BUILD_UNITS_PER_BLOCK`), in a thread of its own after a new session's preparation, every node type's `create` warmed as `prepareEngine` warms them (`build/slice/real@48`: its `p99Uncollected`, the p99 of the slices no collection fell in, is the figure to hold against 0.3 ms, with the p99 of all slices and the slices a collection fell in, `collected`, reported beside it) and cold (`build/slice/real-cold@48`); the flagship at 32 × 4 at that budget, half and twice it, and 40 oscillators at 32 × 4, every slice timed, with the p90, p99 and longest slice, the largest single step, the install and the build's start (`build/slice/...`); a set of every parameter played onto a new instrument (`build/replay/...`); each node type's `create` and its units against a light node's (`build/node/<type>`); and the pool's allocation at the cap's two shapes (`build/pool/...`); then, as `build-garbage`, what one structural edit costs the collector (`cpu-build-garbage.ts`): the 80-node voice at 32 voices edited by identity, the count from 32 to 24 and back and one node of every voice made new (`garbage/voice80/32x1/...`, with `/posted` a copy of the plan per edit, as the worklet gets it), each as two rows: `live`, the heap and the buffers an edit's build leaves held (a generation, over six kept between forced collections), and `allocated`, all the heap and buffers one edit allocates (across an edit with no collection in it), the part that dies within the build included; with `GARBAGE_BREAKDOWN=1` both by the function that allocated them (V8's sampling heap profiler) and the live objects by kind (two heap snapshots) |
| `engine-modulation` | µs per block for every node type with each numeric parameter under a curve against the same node with none, its ratio and the extra µs (ADR-0005 rule 3's 1.2× target), the math types again with no input wired, the four executor rows (`automation/...`), kept from the earlier runner, and the audio-rate parameters under a route (`route/...`: the filter's `cutoff`, the oscillator's `pitch` and `detune`, the gain's `gain`, and the sampler's and the comb's `pitch`); the modulated-parameter runner, below |
| `timeline-automation` | the engine's ms per block with automation lanes on the timeline and in clips, and the cost of compiling and signing them on an edit ([baselines](../reference/baselines.md#audio-engine)) |

**Why a config of its own.** Vitest's module runner rewrites every import into a property lookup, and the engine's hot
loops pay about 2× for it. `vitest.measure.config.ts` turns the module runner off and loads native Node modules through
`scripts/review-benchmark/loader.mjs`, as the review benchmark's scripts do, so the figures match plain Node. It needs
Node 22.15 or later (the loader uses `module.registerHooks`); CI's Node 22 qualifies. `npm test` keeps `vite.config.ts`.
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
([its README](../../scripts/review-benchmark/README.md)). The same README gives the `pi-i4a` campaign and its `swap` and `held`
activities, structural edits while a scene plays and their control.

## The allocation probe

`engine-alloc` says whether a steady-state render allocates, how much, and where. Each case first warms up until two
windows agree (a scene at least 15 000 blocks, a node at least 50 000), after a forced collection; then it reads the
growth of new space, new-large-object space and large-object space (and array buffers) over a window, and counts `gc`
entries through a `PerformanceObserver`. A node's window is 3 750 blocks; a scene's is a whole number of its loop (2 880
blocks for *Drop*, 1 500 for the others). Clean means no growth and no collection. A window that collects is rendered
again in chunks, and the chunks that collect are dropped: a scene on a fork of the engine advanced to the window's first
block, a node on the same runner, over the blocks that follow. The scene rows are the arbiter: a node alone can read clean and still allocate in
an engine, and a row depends on what ran before it in the process, so compare runs of the same set in the same order.
Allocation does not depend on load.

The cases, in their order: three scenes (Low Light's *Drop*; *steal*, a pool of four voices that steals on every
note-on; *automation*, a lane on a filter's cutoff), every node type alone, then five late scenes, then every node type
with a numeric parameter again with every numeric parameter under a curve at once (`node/<type>/curve`, the
modulated-parameter runner's curves, so a node's per-frame and sampled paths both run; they must read 0 as the plain node
rows do), then *routed*, *sets*, *newest* and *telemetry* (below), which must read 0. The late
scenes and the curves run after the nodes so that every earlier row stays comparable with runs made before they existed,
and every late scene but the last has no note event in any window: the check that nothing but the note events allocates
(the `NoteEvent` objects, their identities and the arrays that carry them, until pooled events and numeric identities
remove them). Those four must read 0. After *telemetry* come every `lift` type at four channels (`node/<type>/4`, one copy per
channel, each made with its `channel`), a graph through the executor at four channels (`graph/lifted-4`: lifted filter,
delay and gain, then four channels into one and into two through the downmix table's taps), and a graph whose wider outputs
reach narrower inputs (`graph/downmix`: stereo into mono, alone, beside a mono source and into a block-mode reader), and
an instrument whose voice output is stereo (`graph/stereo-voice`: four held voices, a *Pan*'s two channels into a voice
Output and across a `sum` boundary at two channels into a lifted *Delay* and a shared Output, and into a `newest` one downmixed
by the table, the two-channel mix then through the default insert graph compiled for two); all read 0, and they run after
every scene but *bent* and *bent-still* so that every earlier row keeps its place. After *bent-still*, the inputs the
node rows leave unconnected, wired (`node/oscillator/fm`: the oscillator's linear FM), which must read 0. Last of all *unison* and
*unison-sets* (below).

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
* *Arp* is a clocked arpeggiator holding a chord: a step every sixteenth, each a note event, so it does not read 0; its
  sites are the steps. The same arpeggiator holding nothing is in *no-notes*.
* *Bent* is a held chord and a clip note every beat under a keyboard's wheel, pressure and CC 74 moving every
  block, on a patch that binds a saw's pitch to the Note node's (a moving pitch: `exp2` per frame) and routes its pressure, slide and
  bend into audio-rate parameters; *bent-still* is the same scene with the keyboard at rest. The clip's notes are note events, so neither reads 0, and the two must read the same: nothing
  beyond the note events. They run after the channel rows, so every earlier row keeps its place.
* *Unison* is the flagship voice at four unison lanes, spread (ADR-0007 rule 3): a held chord and *bent*'s clip notes, so the same note
  events, every lane's stage run with its own facts, each voice summing its lanes into two channels on the balance curve and the
  shared stage widened behind it. It must read *bent-still*'s bytes, the note events', and nothing beyond. *Unison-sets*, after it,
  is the same scene with the voices set from outside three times every 16 blocks (`track/setVoices`: the detune, the spread and the
  blend, once while the lanes' gains still ramp): a set is rare and runs unoptimised (ADR-0005 rule 1), so it reads the note events
  and what the sets box. The two run last.

A late scene's script (`SceneScript`) says how it starts (a scene launch, the arrangement's play, a count-in), its loop when
its session clips don't, the samples it adds, a command for each block (the keyboard's), always the same objects, and a call after each block's render (the telemetry scene's read).

`ALLOC_SITES=1` samples the sixteen scenes and the five worst nodes (plain or under a curve) once more with V8's heap profiler (256-byte interval) and
writes the top twenty stacks and functions to the JSON as `sites`; which function a byte is attributed to depends on
what V8 inlined into it, so `ALLOC_SITES=noinline` repeats the whole run with inlining off (it reads about 60% higher in
*Drop*). `compare-runs.ts` refuses to compare runs that differ in inlining. A run takes about 4 minutes.

## Golden renders

A render of the shipped content, stored as audio, answers "did the sound change?" when no one can listen. The reference set
is 61 renders (both examples' scenes, the demo project's, the Starters' tracks and the Factory's items), described in the
first set's [README](../measurements/engine-pi-i0/README.md#the-reference-set-step-6). The set is retaken after a
listening check of the renders that changed: the manifest, the fingerprints and the list of what changed are in
[measurements/engine-pi-i3b](../measurements/engine-pi-i3b/changed-renders.md) (`references.json`, `fingerprints/`;
`MEASUREMENTS_CAMPAIGN` in `tests/harness/references.ts` names the folder). The set the engine work started from stays in
git beside it (`docs/measurements/engine-pi-i0/`), for the listening pass that compares the content's sound with it.
`npm run golden` is `GOLDEN=1 vitest run tests/golden`: it renders every entry of `references.json` again and compares it
with the reference in the mode the entry calls for ([ADR-0012](../decisions/adr/0012-determinism.md) rules 6 to 8).
Without `GOLDEN` the test reads nothing; with it, a missing manifest fails. The check takes 27 to 36 s on an Apple M3 Pro.

| Mode | Passes when | For | Limit |
|---|---|---|---|
| exact | no frame differs by more than 1e-6 (the shorter render padded with zeros) | a change that must leave the sound as it was | needs the WAV; any change of sound fails it |
| settled | no band of the fingerprint differs by more than 1 dB | a sound that is allowed to change a little | passes a +1e-4 cent detune and a 1-sample shift; a small release change can pass |
| stochastic | the whole render's average spectrum per band within 6 dB | the renders with seeded random sources (33 of 61) | coarse: misses a muted bass or hat in a scene; a reseed moves it up to 6 dB |

`GOLDEN_EXACT=0 npm run golden` leaves exact mode out: every render is checked in settled or stochastic mode only, and a
WAV that is present still lines a settled render up. It is for changes that alter the sound on purpose before the
references are retaken. `GOLDEN_BLOCK_MODE=1 npx vitest run tests/golden/block-mode.golden.test.ts` renders every entry with
block mode on and off (`setBlockModeDefault`, ADR-0005) and holds them within 1e-6 of each other; it needs no WAV.

The fingerprint is the energy in 28 third-octave bands from 40 Hz to 20 kHz per STFT frame (4096 Hann, hop 2048), kept
in git (`fingerprints/<id>.json`). *Settled* averages power over 8 frames, floors each cell at max(−80 dBFS, the
group's loudest band less 50 dB), sums the contiguous low bands holding under three FFT bins, and, when the WAV is
there, first aligns the renders on their global lag within one block. A failure names the render, channel, time and
band that moved most.

The WAVs are not in git. They live in `renders/<commit>/<id>.wav` at the repository root (gitignored, so each checkout
and worktree has its own; `SFX_RENDERS_DIR` points elsewhere). With them the check runs *exact* as well as the
fingerprint modes; without them (a fresh checkout) only the fingerprints, which need nothing outside git.
`scripts/engine-harness/render-references.ts` writes the set, and refuses a dirty tree unless `--allow-dirty`, and a
render that is not finite or not audible; `--verify` renders again and compares every sha256 with the manifest (it writes nothing):

```bash
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
```

At the manifest's commit a second render reproduces every hash; at a later one a mismatch means the engine's output
changed. The check runs only with `GOLDEN=1`, by hand: it is not in `npm test`, which it would lengthen by 27 to 36 s,
and not in CI. It is part of the gate for a change to an engine path (`core/engine`, `core/dsp`, `core/instrument`,
`audio/`: run `npm run golden` beside the audio specs). The references are retaken on purpose, after a
listening check, when a change is meant to alter the sound ([ADR-0012](../decisions/adr/0012-determinism.md) rule 8); a
reseed moves the *stochastic* renders the same way.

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
* `pin-route-free-signatures.ts [<commit>]`: the preset signatures of the frozen route-free graphs as the code at a commit signs them
  (the values `wire-signatures.test.ts` pins).
* `probe-bent-first.ts`: the allocation probe's *bent*, *bent-still* and *routed* scenes in a fresh process, the order in which a
  moving pitch's per-frame conversion is met before the node rows have warmed the code.
