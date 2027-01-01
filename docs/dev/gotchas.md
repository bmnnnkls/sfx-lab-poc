# Gotchas

Traps that have cost time before, collected from the plans' "Changes made while implementing" notes. Each entry gives
the rule and where it came from. Add to it when a plan's notes record a surprise that the next person would hit too.

## Environment

* **A native CSS binary fails to load** (Lightning CSS on macOS, 2026-10-17): the installed binary was truncated. Run
  `npm ci`. Don't copy `node_modules` between operating systems; the lockfile already has every platform's records.
* **Only Chromium is installed for Playwright** on the main development machine. The Firefox and WebKit builds
  matching the installed Playwright version are not downloaded, and Firefox isn't installed. So "checked in Firefox
  and Safari" has not happened for any redesign round ([BACKLOG](../BACKLOG.md#verification-debt) V3).
* **Vitest hides a passing file's `console.log` under a coding agent.** It reads `CLAUDECODE` or `AI_AGENT` and then shows
  the console only of tests that fail, so a summary a test prints with `console.log` is missing from an agent's run and there
  in a person's terminal and in CI. A line that must be seen in every run goes to `process.stdout.write`, as the golden
  test's summary does. *(engine PI I6, step 5)*
* **Automated key presses prove nothing about browser shortcuts.** Playwright and DevTools-driven browsers deliver
  every key to the page, even ones the real browser would keep (⌘T, ⇧⌘P in Firefox). Browser-reserved keys must be
  checked by hand. *(round 10)*

## Browser tests

* **Don't place captured audio by `currentFrame`.** Chromium now and then hands an `AudioWorkletProcessor.process` call
  the `currentFrame` of the quantum before (never a later one) while the audio it is given is the right quantum's: 9 of
  24 runs of `tempo.audio.spec.ts` had one such chunk in 3 s, and it read as a missing 128-frame chunk. Count quanta in
  the capture processor and keep the label as a cross-check (`tempo.audio.spec.ts`). And send a command that must
  land in a window from the page itself, off the capture's messages: a Playwright poll is late by whatever the machine
  is busy with. *(engine PI, before I2)*
* **Hidden views stay in the DOM.** The workbench keeps views mounted in `<Activity>`, and flexlayout renders border
  panels before the editor's. A page-wide `getByText(...).first()` can find the hidden copy. Scope locators to a view
  (`viewRoot(page, 'Session')`). *(round 2)*
* **Hidden views don't re-render.** A view kept in `<Activity>` doesn't update until it is shown again, so show it
  before reading what it draws. *(round 7)*
* **`getByLabel` matches part of a label.** The arrangement's ruler, labelled "Bars and beats", made the export dialog's
  `getByLabel('Bars')` find two elements. Pass `exact: true`, or name things so they don't contain another's label.
  *(round 12a)*
* **Moving an automated control right after ▶ authors its base.** A gesture overrides a control only once the status
  reports its lane playing (`playback` readouts), up to 33 ms after ▶; a spec waits for the mixer's *Read:* first.
  *(round 12c)*
* **Touch right after ▶ *Arrangement* authors the base too.** Until the first status of the run reports the
  arrangement playing, no owner has a destination; a spec waits for the mixer's "Touch unavailable: no active
  destination" marks (a dim ○, found by label) to go before it holds a control. *(round 12d)*
* **A focus given from a menu entry is taken back** as the menu closes, unless the action says `takesFocus`; and an
  element in a view revealed in the same update is still hidden when its effect runs, so it tries for a few frames
  (*Show automation on timeline*). *(round 12c)*
* **Two drags in quick succession can be one undo step.** History merges edits with the same merge key within 800 ms,
  and a spec drags faster than a hand: drawing the loop brace and resizing it at once undid together. A gesture that
  must be its own step uses a key of its own (the mark lane's `arr-loop:<n>`). *(round 12b)*
* **Playwright's `fill` refuses a range input's value off its step** ("Malformed value") when `min` isn't a whole
  number of steps from it. Move the slider with its keys (Home, End, arrows) instead. *(round 12a)*
* **Reading the saved project right after loading** can race the autosave and read `null`. This is the known flake in
  `library.smoke.spec.ts` (V6). Wait for the save. *(round 8)*
* **Audio specs that time edits from the page are load-sensitive.** `tempo.audio.spec.ts`'s ping-pong tail check
  failed while other work was running, and passed alone. Re-run on a quiet machine before suspecting the engine.
  *(round 8)*
* **IndexedDB version races.** Code that opens the library database early (at startup) can upgrade it before a test's
  "older tab" stand-in opens the old version. Background work that touches storage waits (`EDIT_CLEANUP_DELAY_MS`,
  then idle). *(round 11b)*
* **Playwright's single-step mouse moves close Radix submenus.** Pick from submenus with the keyboard in specs.
  *(round 3)*
* **Fixtures**: build the project in code with a throwaway test or script, write it into `core/persistence/fixtures/`,
  run `scripts/resave-fixtures.ts` (it reads and writes every file there), then commit the JSON and delete the
  throwaway. The script works at the current version only: at a bump the reader refuses the old files (no migrations),
  so the fixtures the tests still read are made again as that bump's plan says. *(rounds 8, 9)*
* **A project built in code and the same project read back serialize differently.** The sanitizer rebuilds every object
  in its own key order and fills in the defaults the built project left out, so `serializeProject` of a built project
  is not what the file reads back as, byte for byte. A fixture that must round-trip byte for byte (`fixtures.test.ts`)
  is the writer's output of the project after one read. *(engine PI I6, step 2)*
* **`npx playwright test` serves whatever `dist/` holds.** Its web server is `vite preview`, so a spec run that way
  tests the last build: run `vite build` first (`npm run test:smoke` does). *(round 11c-2)*
* **Two browser-test runs at once collide**: they share port 4173 and `test-results/`, so one can't start its server
  or loses its trace files ("ENOENT … .trace"), which reads like a failed test. Run them one after the other. Two
  checkouts (worktrees) have their own `test-results/`; give one of them another port with `PW_PORT`. The same goes for
  another session's preview server holding 4173. Inside Claude Code's Bash sandbox Chromium also fails to launch
  (`MachPortRendezvousServer: Permission denied`), so Playwright runs and `worklet-capacity.ts` need the sandbox off.
  *(rounds 11c-2, engine PI I0)*
* **A spec outside the group folders doesn't run.** Each Playwright project reads only its own folder, so a spec at
  `tests/browser/` itself or in a new folder runs in no project; `tests/architecture.test.ts` catches it. A new group
  goes in `tests/browser/groups.ts`.
* **The unit tests beside a smoke run fail its timed specs**: `vitest` starts a worker per file, and specs with bounded
  waits (the library's isolated previews, the spectrogram following an edit) time out. Don't run anything heavy while
  the smoke tests run. *(round 11d-2)*
* **Short samples draw the spectrogram `stretched` or `on-demand`, not `levels`**: 2 s in a 1300 px lane is under the
  hop a pixel. Wait for `data-spectrum` to leave `pending`, and check what the spectrogram shows by its pixels (a tone's
  row brighter than an empty one), not by its kind. *(round 11d-1)*
* **A slice sent to the worker must hold every frame its columns' windows read** (`framesRead`), in whole frames:
  `slice` truncates a fraction, which shifts the columns by a frame against the offset. *(round 11d-1)*
* **Layout specs pass on a Mac and fail on CI when the text font isn't bundled.** With `Inter` only named in
  `theme.css`, macOS drew San Francisco and the Ubuntu runner a wider fallback, so the Samples toolbar wrapped one
  more line and pushed ✎ out of the view at 280 × 200. Inter is bundled now; a view that fits at its minimum by a
  pixel or two still has no room for a translation or a zoomed font, so leave some. To check a layout against a wider
  font locally, inject `font-family: Verdana !important` before the page loads.
* **A time readout can match before an edit renders.** `getByText('0:01.000', { exact: false })` after a delete
  matched the selection's own readout ("Selection 0:00.002 – 0:01.000 (…)") until the delete re-rendered, so the
  spec passed or failed by timing (`wave-spectrum.smoke.spec.ts`, about 1 in 6). Anchor the pattern to the element
  that shows the result (`/^0:01\.00\d$/`), and allow the pixel a drag starts in.
* **A spec that imports from another spec runs that spec's tests too.** Put shared helpers in a plain module
  (`marked-sample.ts`, `preset-project.ts`). *(round 11c-3)*
* **`openView(page, 'Instrument')` is ambiguous while Sounds shows**: Sounds has a tab named *Instrument* too, so the
  layout tab's locator finds two. Open the editor from the track's menu (*Open instrument*) and take
  `viewRoot(page, 'Instrument')`. *(library phase 5)*
* **Factory names repeat.** With the Factory open, `treeRow(panel, 'Bass')` finds both its *Bass* folder and the *Bass*
  item inside, and after *Copy to My library* there are two *Kick* rows (My library's first). Match an item by its exact
  name and a folder by its label with the count (`'Bass, 2 items'`). *(library phase 6)*
* **A closed menu takes the focus back a task later.** A Radix menu or dialog hands the focus to its button in a
  `setTimeout(0)` after it closes, so a `focus()` the test makes right after `Escape` can run first and be taken
  back; the next key then goes to the button and does nothing. Wait for the button to have the focus
  (`await expect(button).toBeFocused()`) before focusing something else. A user cannot get there first.

## Browsers and the DOM

* **`AudioContext.currentTime` moves in steps of the output callback** (256 frames, 5.3 ms, in Chromium on macOS), and
  Chromium sometimes renders two callbacks at once. A clock read straight from it placed recorded notes up to a step
  off. `AudioHost.recordingBeat` reads the render clock through `getOutputTimestamp` instead. *(MIDI recording part 1)*
* **Chromium's `outputLatency` flips between estimates 8 ms apart** while it plays, and is 0 for the first tens of ms.
  Read once per event, it moved recorded notes by 8 ms at random; `AudioHost.outputLatency()` is the median of recent
  readings. *(MIDI recording part 1)*
* **A recorder's *Recording* feedback shows from the press, before the transport runs.** A fake MIDI note sent right
  after ▶ has no beat yet and is dropped, so browser tests wait for the take to record (the slot's `data-recording`,
  or the arrangement's red outline) before they play. *(MIDI recording part 3)*

* **A menu in a portal still bubbles its pointer events to the header it sits in.** React events follow the component tree, not the
  DOM: a press on an item of the power control's menu (rendered in a portal from inside a card's draggable header) reached the
  header's `onPointerDown`, which captured the pointer for a drag and took the item's click, so the menu stayed open and did
  nothing. A handler on a draggable element ignores events whose target is outside its own DOM (`NodeView.tsx`'s header). *(I4b step 9)*
* **Wheel and mouse events report whole pixels** in Chromium (pointer events keep the fraction). A canvas at a
  fractional offset zooms up to 1 px off the cursor. `PatchCanvas` zooms at the last pointer position. *(round 2)*
* **Chromium on macOS fires `contextmenu` for the Menu key, not for Shift+F10.** `ContextMenu` handles Shift+F10
  itself. *(round 5)*
* **Element fullscreen hides Radix menus and tooltips**, which render into `document.body`. That is why maximize means
  "maximize inside the window". *(round 3)*
* **⌥ and AltGr turn letters into symbols** (⌥B is "∫"). Match keys by `event.key` for Latin letters and digits, and
  by `event.code` otherwise. *(round 10)*
* **Shift with a bracket is a brace** on most layouts (`event.key` is `{`), so `keyOf` gives `shift+{`. A table that
  means Shift with `[` takes both. *(round 11c-2)*
* **A Mac has two delete keys** (⌫ `delete`, ⌦ `forwarddelete`), and `meta` is the Windows key elsewhere. *(round 10)*
* **`putImageData` ignores the canvas's transform and clip.** On a lane scaled to the device pixel ratio and clipped to
  a part, it lands at device pixels in the corner. Put the image into a scratch canvas and `drawImage` that, which
  honours both. *(round 11d-1)*
* **Sticky headers hide what `scrollIntoView` aligns.** In a scroller with sticky headers, an element scrolled into
  view lands under them (Playwright scrolls drop targets into view too). Give the scroller a `scroll-padding` the size
  of the sticky parts, as the arrangement does. *(round 12a)*
* **A scroll event comes after the frame that scrolled.** Setting `scrollLeft` by hand and a playhead's next frame
  setting it again can both happen before one `scroll` event, which then sees only the last. To tell a program's scroll
  from the user's, compare `scrollLeft` with where the program left it, before scrolling again. *(round 12a)*
* **The project's types are the window's** (`lib: DOM`), so a worker file has no `DedicatedWorkerGlobalScope`. Type
  the part of `self` it uses, as `audio/spectrum-worker.ts` does. *(round 11d-1)*

## Architecture

* **`finishTouch(source)` ends a take where the transport is now; `finishTouch(source, null)` at its last sample.**
  Passing an `undefined` boundary means "now" (the default), not "nowhere". A number is a clip's absolute beat, but a
  timeline take's take time (`beat + lap × brace length`), so pass a position (`touchPositionNow`) from outside the
  store. *(round 12d)*
* **A test status must reconcile before it is set**, as `project-sync` does (`reconcileTouches(status)`, then
  `setStatus`): touch compares the new status with the one in the store to find a launch boundary, and a status whose
  `run` is later than a take's ends it as a seek. *(round 12d)*
* **A selector must not return a new empty list.** `timelineLanesOf` returns one constant for an owner without lanes; a
  fresh `[]` each call makes a store selector loop. *(round 12c)*
* **`core/automation` reaches `core/project` through its index only**, values included (`MAX_TIMELINE_BEATS`): the
  architecture test checks every import. *(round 12c)*
* **`ui` can't import zustand.** A narrower subscription is a hook in `state` (`useProjectSelect`). *(round 9)*
* **Never subscribe a component to the whole transport status or the whole project** when it shows only part of
  it. The status store updates about 30 times a second, and `tests/status-subscriptions.test.ts` fails on a `ui`
  component that selects all of it. The project has no such test: with several panels on screen, a knob turn
  re-rendered all of them until `PanelView` selected only its graph. *(rounds 1b, 5, 9)*
* **An action's id starts with its subject's kind, and a list keeps the group order** (open, edit, clipboard, delete,
  process, view). The action tests check every list, so a plan's `wave.cut` became `sample-selection.cut`. *(round
  11c-1)*
* **A closing menu gives the focus back to its trigger,** taking it from a popover or field its entry just opened.
  Mark such an entry `takesFocus`. *(rounds 5, 11c-1)*
* **A format bump also touches a test outside `core/persistence`**: `storage/project-storage.test.ts` pins the version
  it rewrites an old envelope to. *(round 12b)*
* **An element inside another with the same pointer handlers gets each event twice**, once as it bubbles: the loop
  brace's edges stop their moves and releases there. *(round 12b)*
* **Subjects are compared as JSON** (`sameSubject`), so key order counts: a row's in-place rename shows only for a
  subject built like the one that started it. Build a `sound` subject with `soundSubject(soundId, preset, onto?)`.
  *(library phase 4)*
* **`ActionMenu` draws no menu without a subject.** A trigger whose subject depends on the pointer (the mark lane)
  always needs one, or a right-click there opens nothing. *(round 11c-2)*
* **The lazy library service lists every method by hand** (`app/library-service.ts`). A parameter added to
  `PersonalLibrary` is dropped there silently until the wrapper passes it on: the Library's ■ never turned back into
  ▶, because `preview`'s new `onStop` didn't reach the library. *(library phase 1)*
* **`library.ts` can't import the drops**: `drops.ts` imports it. Library actions that need the drop table (*Paste
  here*) live in `library-clipboard.ts`, and `actions/index.ts` merges them into the lists in group order
  (`merged`). *(library phase 7)*
* **An edit key can mean something else in the Library.** `clip.cut` doesn't apply where the context's `origin` is the
  Library, and `clip.copy` there fills the library clipboard too; `sound.copy` and `sample.copy` apply only there. A
  test of a verb sets `origin` (`fakeContext({ origin: 'library' })`). *(library phase 7)*
* **`runVerb` doesn't wait** for an asynchronous action: a unit test that pastes by the verb waits a tick before it
  reads the catalog, or runs the action with `runAction`, which returns the promise. *(library phase 7)*
* **Menu tests list every entry**: the unit tests' `titles(...)` and `context-menus.smoke.spec.ts`'s `menuEntries`.
  A new action on a subject changes them; that's the menu changing, not a test weakened. *(library phase 7)*
* **A menu built from commands re-renders only on the stores `useCommandEntries` follows** (layout, persistence,
  project, Touch, selection, library). A command whose label, tooltip or state reads another store shows stale text
  while its menu is open until that store is added there. *(library phase 2)*
* **A browser shows no tooltip during a drag.** A drop target's `title` alone is invisible while something is dragged
  over it; draw the reason too (`data-drop-reason`), as the Library's tree rows do. *(library phase 2)*
* **A build chunk group can't make statically imported code lazy.** Leaving `src/core/library` out of the `core`
  group still put it in an eager chunk, since the state layer and the UI import it; only a dynamic `import()` (the
  library service) loads lazily. Measure the chunk list before and after a `codeSplitting` change. *(library phase 5)*
* **A build chunk group captures dynamically imported code too.** Without its exclusion, the `core` group took
  `core/examples/factory` into the eager `core` chunk (about 4.8 kB gzipped) and left a 0.18 kB `factory` stub, though
  only a dynamic `import()` reaches it. A lazy module under a group's path needs a negative lookahead in the group's
  test. *(library phase 6)*
* **A test outside `core/examples` gets the Factory with `await loadFactoryModule()`.** `state`, `ui` and `app` may
  import `@core` only, and `core/examples/factory` isn't in its index (that would make it eager). *(library phase 6)*
* **A session header or Tracks row always carries an `edge`** (`useEdgeTarget`), even when what is dragged isn't a
  track or a group. A drop that checks for no edge never lands on a header; only track and group moves read it.
  *(library phase 3)*
* **Two panes asking for one sample in the same tick decode it twice**, since each pane's `loading` is its own and
  neither holds a copy yet. `openAudio` waits on one decode per sample (`decodeWorking`). *(round 11c-3)*
* **A second pane without a sample of its own follows the first,** so whatever moves the first moves it too. Code
  that must move only the first (an edit with *Edits make copies* from it) sets the second's `sampleId` first.
  *(round 11c-3)*
* **A drag snaps to what it moves.** Snap targets include the dragged mark's own position, a frame behind the pointer,
  so it sticks there. Targets are named and a drag leaves out its own (`snapFrame`'s `ignore`). *(round 11c-2)*
* **flexlayout 0.x minor versions break.** It is pinned and imported only from `ui/layout/`, and the architecture test
  enforces both. Upgrade on purpose. *(round 2)*
* **A curve stands for the frames of a whole planning horizon, the ones no lane wrote too.** Before a lane's first value they
  were the base or the override, and after a lane stopped the value it handed back: a set from outside still ramping when a lane
  started, or a lane's hand-back, was a step in 128-frame renders and a ramp in 1-frame ones (no horizon to fill).
  `Engine.fillCurveTo` now writes there, as the lanes write, what the target would have played without the curve (`peekAt`; a
  hand-back starts the target's ramp at its frame, `handBackAt`, resolved at the next write, so any number fit in a horizon). A
  target's curves carry its ramp only up to the next frame a lane writes on it (`carry`); past that the ramp is over and the value
  follows the curve, or the output depends on where the render is split. A carried ramp puts the stored value back to its end (the
  engine writes a curve's last frame into a strip's `volume` and a send's level, and `automationSends` takes the value handed
  back). Compare 128-frame blocks with calls of 1, 97, 128 and odd splits whenever a curve meets a ramp
  (`engine/smoothing.test.ts`). *(engine PI I2, step 6)*
* **A node whose output nothing reads renders one frame a block.** Block mode (ADR-0005) takes every `blockMode` node whose
  outputs only block-rate readers take, and a node with no reader at all is one: an LFO, a control or a math node alone in a
  test graph writes its frame at index 0 and copies it to the block's last index, and the frames between keep what they held.
  A test that reads every frame of such an output compiles its plan with `blockMode: false` (`curve-edges.test.ts`,
  `latch.test.ts`) or wires the output into something that renders the block. The opposite holds too: a block-mode node with
  no wired input renders the whole block in any block where one of its parameters moves (a set's ramp, a curve, a source
  that moved), so a test that counts one-frame blocks, or times block mode, holds its parameters still. *(engine PI I2, step 7)*
* **An LFO is a voice node.** A shared or insert-graph parameter bound to an LFO in an instrument's patch reads the
  newest voice's LFO, so it holds 0 before the first note and holds its last frame after the last one ends (a node
  can't be asked to run shared yet: BACKLOG X5). *(engine PI I2, step 9)*
* **A rule of block-rate parameters passes by construction on an audio-rate one.** The audio-rate parameters (the
  oscillator's `pitch` and `detune`, the filter's `cutoff`, the gain's `gain`, the sampler's and the comb's `pitch`)
  take no ramp and no first-block line: their sources reach them frame by frame, or not at all while they hold still.
  Tests of ramps, of a voice's first block or of a stolen voice moved onto `gain` kept passing with `restartStage`
  deleted. Test a block-rate rule on a block-rate parameter (pan, `constant.value`), and keep the audio-rate variant
  beside it. *(engine PI I2, step 5; I3b step 4)*
* **The content's sound is held by the golden renders.** An engine change that must leave the shipped content as it was
  passes `npm test` (the fingerprints and the bytes) and `npm run golden` in exact mode; one that changes the sound on purpose
  retakes the references after the renders that changed are compared by the hearing measures, and listened to only where
  those leave a render open ([verification](verification.md#golden-renders)). Only a node alone keeps
  hashes of its own (`sampler.node.test.ts`); the golden set plays no sample. `monoAt` rounds through a `Float32Array`, as the
  mono mix of a stereo sample always has. *(round 11a, engine PI I2)*
* **A golden that is red in `npm test` for its bytes alone.** The failure gives the render's fingerprint distance and the
  cells that moved. Many cells is a change of sound: meant, retake the set at the change's commit
  (`render-references.ts`) and push the two commits together; not meant, a fault. Every render failing with 0 cells moved is
  last-bit noise, most likely a Node update moving the last bits of `Math.sin` or `exp`: `GOLDEN_BYTES=0` keeps the
  fingerprints gating until the set is retaken on that Node ([verification](verification.md#golden-renders)). *(engine PI I6,
  step 5)*
* **A renamed field in a library record needs the catalog's and the bundle's bump.** A bundle import compares each
  revision with its sanitized form, whole, and refuses a difference, and a stored catalog is inserted without sanitizing,
  so a record that holds the old name fails its import, or loses its link, even where the signatures keep their shape
  (`stereo` → `channels` did both). Rename under a bump of `LIBRARY_CATALOG_VERSION` and `LIBRARY_BUNDLE_VERSION`
  together, which sets older catalogs aside and refuses older bundles, and change a signature's shape only there: a
  library link stores the hash of the signature it was inserted with, so any change to what a signature holds turns every
  saved link into a rewired one. *(engine PI I3a, step 3)*
* **`SampleInfo.channels` is the file's count, not what is stored.** The decoder keeps a file of more than two channels
  as one averaged channel (`keepChannels`, `src/audio/decode-audio.ts`), so a rule written as
  `min(SampleInfo.channels, 2)` played that one channel twice. Two channels are stored only for a file of exactly two
  (`keptChannels`; BACKLOG X17). *(engine PI I3a, step 5)*
* **A structural parameter's control commits on release.** Its change rebuilds the graph (`structureOf` carries its
  value), and a slider that sent every move cut a reverb's tail up to a hundred times in a drag (`ReleaseSlider` in
  `ParamRow.tsx`, `NumberField`'s `onRelease`). It is no automation or mapping target either. *(engine PI I3a, steps 5
  and 7)*
* **A downmix inside a sum is rounded to float32 before it is added.** `downmixInto` writes into a `Float32Array`, so a
  sum that adds the double `(L + R) * 0.5` to other terms differs in the last bit from the same downmix done into a
  buffer first. The executor's sums, the board and the strip round the term (`Math.fround`), which is what makes a stereo
  track into a mono bus bit for bit the same track set to mono; each of those tests fails with the rounding taken
  out. *(engine PI I3a, steps 2 and 6)*
* **A `vi.mock` registry of test node definitions is built with `vi.hoisted`.** `core/patch/example-modules` calls
  `findNodeDefinition` while the modules load, before a plain `const` registry in the test file exists; and a test that
  mocks only `requireNodeDefinition` breaks as soon as the compiler looks a definition up another way. *(engine PI I3a,
  step 2)*
* **An instrument renders its global and voice stages once per segment, split at its own track's note events**, and a
  host may render 1-frame blocks. A voice's ramps and a glide are therefore measured at renders of 128, 100, 7 and 1
  frames, and a ramp that restarts at every render shrinks to a step (a mono retrigger at frame 127 of a block read −17.2
  dBFS); the facts' ramps run 128 frames carried across renders. `Note.pitch` is the glided key plus an offset (bend
  times range, plus detune), each on its own ramp: while a glide moves, the key ramps over the frames the glide moves in
  each render, so the pitch is the glide's line whatever the split, and the offset keeps its 128 frames. *(engine PI I3b, step 3; I4a, step 5)*
* **A bound pitch outside a voice plays note 0.** `NO_VOICE` is all zeros, so `Note.pitch` there is MIDI 0 (8.18 Hz)
  where `Note.frequency` was 0 Hz and froze an oscillator or a sampler. No shipped graph plays a Note-bound pitch
  outside a voice (a sweep of 76), but a patch that does is a bug to look for here. *(engine PI I3b, steps 3 and 5)*
* **A routed parameter of the EQ is read at each 16-frame stretch's last frame**, as the filter's cutoff was when it
  redesigned per stretch (it is read every frame now), where the cutoff input it replaced read the stretch's first. A kick's or the
  heart's resonant ring rendered +0.4 to +0.7 dB louder and 0.3 ms earlier, which the owner accepted; with the read patched
  to the first frame the renders matched within 7.5e-7. A rewire that moves a parameter from an input to a route on a node
  that redesigns per stretch moves its renders by this much before anything else. *(engine PI I3b, step 5; I5, step 6)*
* **A test of a branch the usual inputs never take passes without the branch.** The oscillator's phase wrap at 1 was
  tested at 128 frames and a triangle case, and both passed with the branch taken out; a phase that reaches 1 needs 1e30
  Hz or 48 kHz. Every test added with a fix is run once without the fix. *(engine PI I3b, steps 5 and 8)*
* **A new `seed` parameter makes a node stochastic to the golden check.** `isStochasticNode` (`tests/harness/references.ts`)
  counts every definition with a `seed` as drawing random numbers, which would have moved every render with an LFO into the
  coarse *stochastic* mode once the LFO gained its seed; it counts an LFO on its random and smooth shapes only. A seed read by
  some settings only needs the same exception. *(engine PI I5, step 8)*
* **A note processor's output list is refilled at its next call.** `NoteProcessor.processIn` hands back a `NoteEvents` list the
  processor owns and writes again the next time it runs (one list per node, reused every range), so a reader takes what it needs,
  or `toArray()`s it, before the next call. A test that records `events.eventAt(row)` as `apply` runs, or keeps the list itself
  and reads it after another range, sees the later notes. Likewise a column is read after the call that may grow it:
  `x.col[x.add(…)] = v` reads the column before the call, so the write is lost when `add` doubles the storage; take the row
  first (`const row = x.add(…); x.col[row] = v`). *(engine PI I4a, step 6)*
* **A replace command sent by hand after a live set keeps the set.** An install gives a kept node the new plan's value only
  where it differs from the running plan's, and the running plan is the one last built, not what was set since; so a plan
  that stores the last build's value leaves the knob's value in place (`src/core/instrument/switching-stored.test.ts`
  pins the engine's side). Send the value commands after the replace, as `diffPatch` does (`valueCommands`): they arrive
  while the build is pending, and the engine keeps them through the install. *(engine PI I6, step 5a)*
* **A projection that flattens a graph for the engine calls `markFlattened`.** The flat graph has no module uses, so
  without the mark `flattenScopes` finds no scope, and the uses' switches, `whenInactive`, bypass pairs and socket wires
  are lost: a sample binding switched every switched-off use back on. `projectWithSampleBindings` (`preset/samples.ts`)
  and `effective.ts` (`control/`) mark the graph they flatten; a new projection does the same. *(engine PI I6, step 5a)*

## Measuring

* **The aliasing figure is blind where the rate divided by the fundamental is whole.** At 48 kHz a tone of 2000 Hz or 1500 Hz
  folds its harmonics onto its own harmonics, so `aliasing` reads them as the wave and calls a naive wave clean; it reports
  `hidden`, the loudest fold of a 1/k series it cannot see. Test at a tone off that grid (2000.5 Hz, 5003 Hz). An alias within
  about 5 bins (3.7 Hz) of a harmonic is under-read too. *(engine PI I5, step 1)*
* **A pitch sweep smears its aliases.** Under a sweep of the fundamental each alias moves and spreads over many bins, so the
  worst window read 4 to 8 dB better than the same notes held. `aliasingUnderSweep` is for a fixed fundamental (a width
  sweep, sync resets); hold the notes to measure a pitch. *(engine PI I5, step 1)*
* **A node's plain row times its defaults, and they may skip the costly path.** The oscillator's default is a sine, which has no
  edges to correct, so when the band-limited edges made presets 13 to 33% dearer (the flagship voice +33%) no node row showed it; the swaps of one
  node file at a time found the cause. A node that gains a path its default leaves out gets a row for it
  (`node/oscillator/saw`, `/pulse`). *(engine PI I5, step 10)*
* **A flush makes "bit for bit at any block size" hold only while no state is under 1e-20.** A state flushed at a block's end
  is flushed at another frame when the blocks are cut differently, so two block cuts of one render part by up to the flushed
  size (3.2e-19 at most in the EQ, the delay and the ping-pong; the halfband's chains likewise). A test that
  compares block cuts bit for bit keeps its states above the threshold, or holds them within ADR-0012 rule 3's float
  tolerance. *(engine PI I5, steps 3 and 10)*
* **The machine's load moves the numbers.** Profiles have run at load averages of 5 to 9. To compare two builds,
  profile both in the same session, interleaved, rather than comparing with an old record. *(round 11b)*
* **The folder a tree runs in can move a timing by 100 µs.** The same code walked 128 voice copies in about 340 µs (319 to 376)
  from one folder and about 430 µs (412 to 452) from another. The cause is unknown, and no other row was tested. To compare two
  trees, copy both to paths of the same length, or swap the folders between rounds; record the folder with each run.
  *(I4b step 10, [the cost pass](../measurements/engine-pi-i4b/cost-pass/README.md))*
* **Commit the measuring script with the numbers.** Several rounds recorded timings from scripts that were never
  committed (V8).
* **Vitest's module runner makes engine code about 2× slower.** It rewrites every import into a property lookup, and the
  hot loops pay for it: Low Light's *Intro* read 0.52 ms per block under `npm test`'s config against 0.23 native. Measure
  through `npm run measure` (`vitest.measure.config.ts`, native modules), and never compare a figure
  from one runner with the other's: `timeline-automation.measure.test.ts` reads 2 to 4× below its round-12c record, about
  2× of it the runner and the rest likely the load that record was taken at (13 to 25). *(engine PI I0, step 1)*
* **zsh doesn't split a variable that holds flags.** `$LOADER` with `--experimental-transform-types --import …` reaches
  `node` as one argument. Write the flags out in the command, as the commands in these docs do. *(engine PI I0, step 6)*
* **`scripts/` is outside `tsconfig`'s include**, so `npm run typecheck` never checks the scripts under it. Check a new
  script by hand. *(engine PI I0, step 6)*
* **A node's allocation figure depends on what else ran in the process.** A row depends on which cases ran before it
  (the demo project's scenes read 5 to 15% lower after the examples, so the scene order is fixed) and on what V8
  inlined into the code it runs (measured: with inlining off *Drop* reads about 60% higher); `oscillator`
  is clean alone and allocates about 25 000 bytes per block in *Drop*. Compare runs of the same set in the same order,
  and trust the scene rows. *(engine PI I0, step 4)*
* **Doubles box in code that runs every block** (native ESM, as the probe runs it). A double passed to or returned from
  a call V8 doesn't inline is boxed: a shared per-sample `fn(a, b, c)`, a `clamp` or `ratioOf` that inlines in one caller
  and not in another, a draw in a rarely taken branch (`rng.next()`, the LFO's `draw()` called from its loop, written
  out in the loops since), beats passed to a scheduler; in Maglev, `Math.min` and `Math.max` are called out of line
  and box their result. A variable or field boxes on every store when it holds a number or null, or either a computed
  number or an object's field (`??`, a ternary: the arpeggiator's `nextStep`, the clip launcher's cursor); a class field
  declared without an initializer starts
  undefined and keeps its number boxed (`ChannelStrip.volume`); a double field read from objects of many shapes is
  copied (`ParamSpec.step`). So is `x?.field ?? 0` on a double field and `buffer[i] ?? 0` on a typed array (read inside
  a bounds check instead), an imported constant read in a loop or a ternary arm (copy it to a module-local one), a
  double kept in a closure variable, and `fill` with a non-Smi double. A bound read from a record (`{ min: -1, max: 1 }`
  holds small integers) in a ternary with a double boxes on every store too (`expressAt`'s clamp). The fix that held is
  `Float64Array` elements (`SeededRng.nextInto`, lane tables, `AutomationWrite`, the expression ranges); object records
  did not reliably avoid boxing. Whether a helper is inlined depends on what ran before: after the probe's 78 node cases,
  `channelAt` stayed a call inside the sample preview's loop in `Engine.render` (four boxed doubles a frame, *arrangement*
  at 8 509 bytes a block, where the scene alone read 176); reads moved into a small function of their own with a
  typed-array input and output (`readBetween`, `readRegionAt`) held. A site report taken after the debugger toggle can
  miss such a state, since the toggle reoptimises; sample without it to see it. *(engine PI I1, steps 3 to 9)*
* **A node row's figure depends on which cases run in the process.** `node/lfo` read 2.54 to 2.58 µs a block without the LFO's
  new cases in the process and 1.55 to 1.59 with them, the same code: V8 tiers the node's `process` by what it has seen. Compare
  a node's rows with the same cases in the same order, and measure a change both ways. *(engine PI I5, step 8)*
* **The scalar fast-math helpers can box in a frame loop.** `sinTurn`, `tanPi` and `exp2` take and return a double; called per
  frame inside a node-like loop, `out[j] = sinTurn(p)` allocated 790 to 940 bytes a block in steady state (V8 left the call out
  of line, so the double boxed both ways), where the in-place forms read 0. A node calls `sinTurnAt`, `tanPiAt`
  and `exp2At`, which write into a `Float64Array` it owns and pass no double; the scalar forms are for setup and tests. The
  node's own row in the allocation probe is the check, not the helper's kit row. *(engine PI I5, step 2)*
* **Setup code can make a per-frame helper allocate.** A function's feedback is shared by all its callers: when the plan
  compiler called `isLogarithmic` on the specs of every node, the lanes that call it every frame (`fromSliderAt`) saw many
  shapes of spec and boxed a double per frame (2 048 bytes a block per lane, seen in *Drop* only; the scene without the compiler's call read clean).
  Code that runs once over many shapes doesn't share a helper with a hot path; it gets its own copy of the rule, held equal
  by a test (`scaleCurve`). *(engine PI I2, step 4)*
* **A zipper search over the multiples of 375 Hz also finds the 16-frame stretches.** The EQ takes one design per 16 frames
  under a parameter buffer (ADR-0005 rule 3), a rate of 3000 Hz, the eighth multiple of the block rate: a sweep leaves its
  staircase at k = 8, 16, 24, … whether the parameter ramps per block or moves per frame (measured on the filter while it
  did the same, as a per-stretch biquad: −80.4 dBFS at 3000 Hz for ±2 octaves at 0.5 Hz on a lowpass at 1 kHz, −77.9 for ±4). Tell
  the two apart by feeding the node the same sweep per frame directly, as `zipper.test.ts` does. The filter works its
  coefficient out every frame, and a constant passes its trapezoidal structure unchanged at any cutoff, so a sweep of
  it is heard on a tone, beside its sidebands. *(engine PI I2, step 5; I5, step 6)*
* **A linear 0..2 knob hides a mapping applied where it shouldn't be.** The gain's `norm` then `denorm` is exact (a halving and
  a doubling), so a binding's sum sent through the knob's mapping passed a test on the gain inside its range; test a
  parameter rule on a logarithmic knob and past the knob's ends too. *(engine PI I2, step 5)*
* **A set that rebuilds an immutable record on the audio thread allocates a record per set.** `TrackRuntime` kept its patch
  current with `setNodeParam` and `withRouteDepth` on every `track/setParam` and `track/setRouteDepth`, a new patch per command:
  2.8 KB a block in the probe's *sets* scene, where knobs and preset recalls stream. The engine keeps no patch at
  all: a rebuild comes with its plan from the command builder, which compiles it from the project, the values in it.
  *(engine PI I2, step 6; I4a, step 1)*
* **A command's double boxes on its way down, and a record's double boxes when read by a key in a variable.** `command.value`
  passed through `TrackRuntime.setParam`, `Instrument.setParam` and on boxed wherever V8 didn't inline (16 bytes a set, the
  sets moving with what ran before); the set commands write it into a `Float64Array` once and hand that on (`setParamAt`,
  `setRouteDepthAt`, `setVolumeAt`). `sends[id]` in a `for … in` loop goes through a generic field load that makes a new heap
  number, so `track/setSends`, which carries its levels in a record, allocates 16 bytes a level however it is applied (the
  in-place path took the rest away; BACKLOG X10). *(engine PI I2, step 6)*
* **A scene row depends on what its project holds, not only on what ran before.** In the probe's last place a one-instrument
  project with a return track read 48 bytes a block at HEAD with no set at all (sites `renderBlock` and an out-of-line
  `Math.min`), though Drop's returns read 0 and the same project without the return read 0; the *sets* scene has no return. Not
  explained (BACKLOG X11); bisect a new scene's project before blaming the path it is meant to probe. *(engine PI I2, step 6)*
* **Object literals with the same first keys share their field types.** V8 gives literals with the same number of
  properties and the same first keys one map tree in a realm: a `{ from: {…}, to: {…} }` wire literal in the examples'
  builder, made first in the probe's process, turned the engine's `{ from: Number.NaN, to: Number.NaN }` span records'
  fields from double to tagged, and every double stored into a span boxed (up to 12.5 KB a block in the probe's scenes;
  `--trace-generalization` reads `from: v->d` before and `h{Class}->t{Any}` after). A record the audio thread writes doubles into is a class
  (`BeatSpanRecord`), whose map hangs off its constructor. *(engine PI I2, between steps 3 and 4)*
* **A buffered branch inside a node's frame loop slows the constant path of every instance in the process.** Once any
  instance runs under a parameter buffer, V8 compiles `process` with the branch live, and the loop's values turn
  loop-variant for every instance: with I2's flagship in the process the oscillator's `process` ran 45% slower on
  presets with no buffer, and a preset's figure moved with which presets shared the process. Branch once before the loop:
  the no-buffer loop inline in `process` (a call there measured 10% slower in the filter), the buffered loop in a method
  of its own (the filter's and the oscillator's `processVarying`; the LFO's and Perlin's `renderFrames` split
  off block mode for the same reason and still carry the in-loop branch).
  Two inlined copies of the same hot loop in one `process` cost more than the branch they save. Other nodes still have
  the in-loop shape (BACKLOG X13). *(engine PI I2, steps 3, 7 and 11)*
* **A per-frame test in a delay's loop made it 2.5 times as slow.** The delay's first denormal flush tested each value it wrote
  into its line (`if (|y| < 1e-20) y = 0`, as the comb does in its loop): `node/delay` went from 1.32 to 3.28 µs a block, the
  stereo row and the ping-pong alike, for a cause in V8's code generation that was not found. The pattern that costs nothing: track
  the smallest magnitude written in the loop (`Math.min` of each `Math.abs`), and at the block's end, only when it is under 1e-20,
  flush what the block wrote (`flushTiny` in `guard.ts`, which takes the line and two integers, so no double crosses the call).
  Where the state lives in locals, flush it as it is written back at the block's end. Measure a flush in each node it goes into.
* **A helper stops being inlined when its caller grows, and then its double boxes.** The strip called scalar
  `balanceLeft` and `balanceRight`, and their results boxed: *no-notes* went from 0 to 48 B a block. The sampler's
  `derive` called `midiToFrequency` and `centsToRatio` until `process` grew by the stereo path, and `node/sampler/curve`
  read 64 B a block. What held: a function that fills a caller-owned `Float64Array` (`placeGains`, `balanceGains`), or
  the arithmetic written out in the loop; `ALLOC_SITES=1` names the site. A walk shared by a node's switch and a use's
  (`track`, called from `scopeGains` too) boxed its doubles from the new caller, 179 B a block in `scene/switch-use`,
  and a copy of its own did too: written out in the caller, it read 0. *(engine PI I3a, steps 1 and 5; I4b, step 4)*
* **A probe row can follow V8's tiering, not the code under test.** The *arp* scene read 140.58, 161.77 or 177.32 B a
  block at one commit by its place in the process, and a row lands on whichever tier ran in the window. The cause then
  was a voice's state as an object: `express` on the note-on path was optimised again after one of its fields
  generalised, and its boxed reads moved. The facts are one typed array, which fixed it. With the note events rows of
  reused lists, the *arp* row reads 0 or 1.71 B a block from run to run at one commit (BACKLOG X24). A helper as
  small as a boolean comparison can do the same to a scene with no note in it: `ScheduledEvents.sort` comparing
  through `goesAfter` took *session-audio* and *telemetry* from 0 to 1.1 and 0.64. Before blaming a step for a moved
  scene row, run the row alone and in another order at the commit before. *(engine PI I3a, step 4; I3b, step 3; I4a,
  step 6)*
* **A double stored in a field or passed to a call boxes unless V8 inlines it.** The oscillator's `private phase`
  without an initializer boxed every store (about 1 µs a voice a block), and its per-frame `exp2` boxed a result a frame
  (4994 B a block in a fresh process with *bent* first, 0 in the probe's order). What held: an initializer on the field,
  and `exp2At(values, at)`, which converts in place so no number crosses the call. Run the probe's scenes in a fresh
  process (`probe-bent-first.ts`) as well as in its own order. *(engine PI I3b, steps 3, 5 and 6)*
* **`Infinity` is a double too, and boxes like one.** A call on the audio thread that took `Infinity` for "no bound"
  boxed it at every call: `pairedPhase` given `Infinity` for "the next block" took the probe's switch scenes to 2.4 B a
  block, and a small integer sentinel (`NEXT_BLOCK`, −1, in `instrument/switch.ts`) took them back to 0. Mark "none" or
  "always" with a small integer, never `Infinity`, `NaN` or −0, on any path that runs every block. *(engine PI I4b, step
  3)*
* **A node's `reset()` runs on the audio thread, so it must not allocate.** The engine calls it at every wake from dormancy and from
  silence, not only on a steal or a voice reset, so a `reset()` that was cold allocates on the audio thread whenever
  a part wakes (a velocity layer, an effect behind a switch, a return after its tail). The reverb tank's did: a `for…of` over its arrays made an iterator each call, and it was
  rewritten with indexed loops. Write `reset()` as `process` is written: indexes, no iterators, no array literals, no closures. *(engine PI I4b, step 6)*
* **An LFO at depth 0 writes −0 on its negative half.** A stillness check that compares bits sees a block holding both
  zeros as moving, so a "constant" route row built from an LFO at depth 0 times the moving path. Route a knob at 0
  instead. *(engine PI I2, step 5)*
* **A function made inside a large constructor keeps that constructor's whole scope alive.** Make it outside, and hand it only
  what it needs. `shared.entryOf` needed one short list, but it was made inside `InstrumentBuild`'s constructor. A dropped 16 × 8
  build then survived V8's young collections: 10.9 MB stayed, against 0.3 MB without the function. Each young collection took 4 to
  7 ms instead of about 1 ms, and the build took about 12 ms instead of about 7. All of that is measured. Not proved: why V8 keeps the build,
  and that a full collection frees it either way. *(engine PI I4b, step 11b)*
* **Other garbage in code that runs every block**: a closure in a hot method that reads its locals or `this`, even on
  a branch not taken (V8 makes the context on every call); `Map` and `Set` `clear` (a new table); `array.length = 0` on
  a list of 16 or more (it frees the storage). A node row can read clean alone while the same node allocates in a
  scene, so the scene rows decide. *(engine PI I1, step 7)*
* **A fresh checkout or worktree has no `renders/`**, so `npm run golden` holds what `npm test` holds (the fingerprints
  and the bytes) and skips the *exact* mode (its summary line says how many renders it checked exactly). Render the set (`render-references.ts`,
  [setup](setup.md)) or point `SFX_RENDERS_DIR` at a folder that has it. *(engine PI I0, step 6)*
