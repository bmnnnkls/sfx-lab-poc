---
status: active
date: 2026-12-18
note: "Iteration 6 of the engine PI (BACKLOG X1): hardening and release. The full plan, written 2026-12-18 on the owner's word to go on, before I5 had landed. Rows 1 to 6 and 14 of its decisions were signed off by the owner the same day, and row 11 is decided in part (High's dry/wet notch fixed before the tag, the call the owner left to the planner); row 15 was added and signed on 2026-12-20 (no demo release is tagged, and the refusal's message and ADR-0002 stop naming one); rows 7, 8 and the rest of row 11 were signed on 2026-12-21, each as recommended; rows 9, 10, 12 and 13 are open. I5 landed on 2026-12-20 and part A is done up to the merge; step 14 needs row 10; step 13 (the showcase project) is an outline until the owner and the planner have specified it."
---
# Plan: engine PI, I6, hardening and release

The last iteration of the engine PI ([report](REPORT-engine-gaps.md), its I6 row). It finishes format v16, makes the
golden renders permanent, rebuilds the shipped content on the new engine, adds a project that shows what the engine
can now do, completes the first slice of the modulation UI, and publishes. Builds
[ADR-0002](../decisions/adr/0002-breaking-engine-changes.md) (files below v16 are refused, the content is rebuilt from
code), [ADR-0004](../decisions/adr/0004-modulation-model.md) (the route list and the rings),
[ADR-0012](../decisions/adr/0012-determinism.md) rule 8 (goldens permanent from the merge) and
[ADR-0015](../decisions/adr/0015-macros-and-presets.md) (the preset gate's structural checks).

## Goal

1. **v16 is one shape.** Every fixture is in the shape the writer writes; the library catalog and the bundle are bumped
   once, with every signature change that waited for it; a visitor who has data from the build on `main` loses nothing
   silently.
2. **The golden renders are permanent**: part of `npm test`, and run in CI.
3. **The shipped content is rebuilt** on routes and the new parameters, and sounds the same or measurably cleaner.
4. **A third example project** shows what the PI added (the owner's addition, 2026-12-18).
5. **The listening pass is measured.** At the owner's request (2026-12-18) a listening check is answered by
   measurement as far as measurement goes ([the measures](../measurements/engine-pi-i5/listening-2-measured.md)); what
   it leaves open is named and goes to the owner.
6. **The modulation UI's first slice is complete**: a route can be added from the property editor, and a knob shows
   how far it is being moved.
7. **The owner tests by hand**, on a local production build, from a written checklist, before anything is published.
8. **Published**: merged to `main`, tagged, with a release note, and the docs in the present tense.

Exit criteria (the report's I6 row): objectives O6 (the content rebuilt and through a listening pass; a file below
v16 refused with a clear message) and O7 (the CPU harness in a form CI can run; the flagship voice at or under 40 µs
a voice a block; the worklet's first callback not worse than 3.265 ms); every smoke group and the audio specs green;
merged to `main`. O7's figures already hold (16.05 µs and 1.272 to 1.427 ms at `91a9bfb`); this plan keeps them.

## Inventory

Read at `515ee6e`.

**Formats.**
* `CURRENT_VERSION = 16` (`src/core/persistence/format.ts`); the refusal and its message in
  `src/core/persistence/project-file.ts` ("…The demo release is the last build that reads it."). No tag exists in the
  repository, so the release the message names does not exist (BACKLOG V9).
* 17 fixtures `src/core/persistence/fixtures/v16-*.sfxlab.json`, read by about 13 test files there and by tests under
  `core/library`, `core/instrument`, `storage` and two smoke specs. None is in the final shape: none holds a route, a
  unison, `res`, a quality, a tuning, a layout or `whenInactive`; seven hold `resonance` and one `stereo`. The readers
  that accept those interim shapes under v16: `src/core/persistence/legacy-*.ts` (`readLegacyChannels`,
  `readLegacyVoices`) and the patch sanitizer.
* `LIBRARY_CATALOG_VERSION = 2` (`src/core/library/types.ts`), `LIBRARY_BUNDLE_VERSION = 2`
  (`src/core/library/bundle.ts`; `src/storage/library-transfer.ts` still accepts v1). The v1 catalog's upgrade is
  `upgradeLibraryCatalog` (`src/core/persistence/signature-migration.ts`); it sets the old catalog aside under
  `catalog/pre-signature-v2` (`src/storage/library-storage.ts`). No code sets a v2 catalog aside.
* The three signature functions: `assetSignature` (`src/core/preset/assets.ts`), `graphShape`
  (`src/core/library/clips.ts`), `canonicalPortableSignature` (`signature-migration.ts`). Each signs `stereo` with
  `channels` beside it only when it is neither absent nor 2, puts `whenInactive === 'bypass'` in the `bypassed` slot, and
  tests an XY pad's type against `'xy'` where the type is `'xyPad'` (BACKLOG L9). Their fixtures:
  `src/core/library/shipped-signatures*.json`.
* The bundle validator requires a preset's `revisionId` to equal its sound's, which is why two library saves still give
  every preset its sound's copy (BACKLOG L10).
* Browser storage: the project in localStorage (`sfxlab:project`, `sfxlab:backup`, `sfxlab:corrupt`,
  `src/storage/project-storage.ts`); the library in IndexedDB database `sfxlab`, version 3, key `catalog/current`.

**Content.** All of it is built from code by `src/core/examples/builder.ts` (`patchOf`, `moduleOf`, a route written as
`"a.out>b.param:x@depth[u|b]"`), `tracks.ts` and `score.ts`, except the demo project.
* *Low Light*, `src/core/examples/tech-house/` (5 files, 1152 lines): 15 tracks, 8 scenes, 3 returns, 4 modules.
* *Glass Rain*, `src/core/examples/generative/` (4 files, 882 lines): 10 tracks, 6 scenes, 2 returns, 3 modules.
* The Starters, `src/core/examples/factory/starters.ts` (331 lines): 8 tracks. The Factory, `factory/content.ts` and
  `index.ts`: 50 items, no presets (BACKLOG L7).
* The demo project, `src/core/project/demo-project.ts` (46 lines), from `createDefaultPatch`: 3 tracks, 4 scenes.
* The old way, counted: 18 routes, every one at unit depth behind a *Multiply* node that does the scaling; 9 *Add*
  nodes that feed a pitch; 2 *Map range* nodes that feed a cutoff; 73 calls of `resOfQ`, which converts an old Q so the
  sound stays; one hand-built *Soft clip* module, used twice (there is no waveshaper node; BACKLOG E1 is not built).
* Tests: structural (`examples.test.ts`, `factory/factory.test.ts`, `shipped-wires.test.ts`, `builder.test.ts`,
  `core/library/shipped-signatures.test.ts`, `core/instrument/shipped-channels.test.ts`, `shipped-dormancy.test.ts`) and
  audio thresholds (`low-light.test.ts`, `glass-rain.test.ts`, `factory.test.ts`, `factory/expressive-lead.test.ts`,
  `tests/harness/bounce-tails.test.ts`).

**Golden renders.** `npm run golden` is `GOLDEN=1 vitest run tests/golden`; the tests gate themselves on that variable,
which is why `npm test` skips them (it would take 27 to 36 s longer). The manifest is
`docs/measurements/engine-pi-i5/references.json`: 61 renders at `699f763`, 33 of them stochastic. The WAVs are outside
git; without them the test compares fingerprints (*settled* and *stochastic*), with them every frame (*exact*). The
fingerprints were made on darwin arm64 and CI runs Linux x64 (BACKLOG T12). I0's set, the sound before the PI, is in
`docs/measurements/engine-pi-i0/`.

**The preset gate.** No test of it exists. `factory.test.ts` checks that every item inserts, saves and reopens, and
that each instrument is finite, audible and under 0.97; `tests/harness/cpu-presets.ts` plays 26 instruments and 10
effects for `npm run measure`, which asserts no silent case. Nothing asserts the 40 µs, two alike renders of an item,
or a render after save and reload.

**The modulation UI.** The route list exists since I2: under each parameter the property editor lists its wires
(`src/ui/patcher/route-rows.ts`, `ParamRow.tsx`, `PropertyEditor.tsx`), each with a Route toggle, a depth in the
parameter's unit, a polarity, notes and Remove. A route is made by drawing a wire; the editor cannot add one.
`src/ui/controls/Knob.tsx` (75 lines) shows no modulation. The engine's effective values (`engine/watchParams`,
`src/core/engine/effective-report.ts`) are shown as the text "Modulated: …" only (`src/ui/controls/EffectiveValue.tsx`).
What the route rows leave open is BACKLOG X16.

**The merge.** `main` has one commit this branch lacks, a merge whose content is here; a trial merge gives this
branch's tree. `.github/workflows/deploy-pages.yml` deploys on every push to `main`, so a merge publishes.

**Docs.** `docs/architecture/` has round names, "today" and two PI references left (the list is in the ledger's first
entry when step 15 starts). STATUS still says `feat/ui-themes-1` is not merged. In `docs/active/`: the I5 and I6 plans
and five PI reports. No hand-check list exists; hand checks are BACKLOG items V1 to V19.

## Design

**Two parts, and publishing apart from merging** (decision 1). Part A (steps 1 to 6) is what `main` needs to carry
the new engine: the format, the bump, the goldens, the gate, CI. It ends with the merge. Part B (steps 7 to 17) is the
content, the showcase, the UI, the owner's testing and the release, on `main` in short branches with CI on each.
For that the deploy has to stop following every push: `deploy-pages.yml` deploys on a tag `v*` or by hand, and a push
to `main` only tests. The site keeps the build of today until the tag. If the owner keeps one merge at the end, part
A's last step moves behind step 16 and nothing else changes.

**v16 is strict** (decision 2). No released build ever wrote the interim shapes, so the readers for them go: the
fixtures are rewritten by reading each with today's reader and writing it with today's writer, one new fixture holds
everything the 17 lack, and then `legacy-*.ts` and the sanitizer's interim branches are removed with their tests. A
fixture then round-trips byte for byte, which the interim ones cannot. (Found in step 2: the premise holds for
project files only. The library catalog and bundle at version 2, which the build on `main` writes, hold `stereo` and
a plain-number `voices`, so `legacy-channels.ts` and `legacy-voices.ts` stay until step 3 sets that version aside.)

**One bump** (decisions 3 and 4). Catalog and bundle go to 3 together. With it: `channels` and `whenInactive` are
signed under their own keys; the XY pad's type is tested as `'xyPad'`; `voices` stays as it is (decision row 350); the
bundle validator lets a preset name a revision of its own, and the two library saves give it one where its voice
settings or depths differ (L10). A v2 catalog is set aside under `catalog/pre-v3` as the v1 one was, and the Factory is
installed fresh. A v1 or v2 bundle is refused on import with a message that names its version. The v1 upgrade code
goes.

**A visitor of the old site** (decision 5). After the publish, a browser that holds a v15 project and a v2 catalog
opens the new build. The project is refused with the message and kept under `sfxlab:corrupt`, where the app has always put an autosave
it cannot read (the plan first named `sfxlab:backup`, wrongly; no offer of a file: decision 5);
the catalog is set aside; the app opens the default project. The message names the file's version and no release
(decision 15: no demo release is tagged; as first written, the message named the release that reads the file, and
`main` was to be tagged for it).

**Goldens permanent** (decisions 6 and 16). The golden test runs in `npm test` on fingerprints (*settled*,
*stochastic*) and on each render's bytes against the manifest's sha256 (decision 16); *exact* stays `npm run golden`,
where the WAVs are. CI runs the same `npm test`. Whether Linux x64 reproduces the fingerprints within their
tolerances was not known when this was written, so the step's first act was a CI run that prints every render's
distance: Linux gives the manifest's bytes for 61 of 61 renders, which is what made the byte check possible.
ADR-0012 rule 8's "accepted by listening" becomes "accepted by the measured comparison, and by listening
where it leaves a render open".

**The preset gate** is a test per Factory item: finite and audible, the peak under 0.97, two renders
alike, a render after save and reload like the one before. The 40 µs is asserted in `npm run measure`, where timing
is steady. (Corrected in step 5 against ADR-0015, which the plan had loosely: the gate is a suite of its own, run in
CI and before Factory changes and not in `npm test`; the peak's bound is today's, measured as `factory.test.ts`
measures it; CI does not print the 40 µs, about 35 s of job time.)

**The rebuild is "the same, cleaner"** (decisions 7 and 8). A unit route behind a *Multiply* becomes a route with
that depth; an *Add* into a pitch becomes a route in semitones; a *Map range* into a cutoff becomes a route with a
depth and a polarity; `resOfQ(q)` becomes the number it returns. An envelope multiplied by itself becomes a curve,
and a gain scaled by velocity the envelope's `velocity`, only where the measured difference is inaudible under the
model; otherwise the old structure stays and the ledger says so. No new sound design in the two examples, the
Starters or the Factory: what is new goes into the showcase. Each project is one step, and a step's check is
structural tests, fewer nodes, the scenes' CPU no higher, and every moved render compared by the measures.

**The showcase** (step 13, an outline). A third example beside *Low Light* and *Glass Rain*, built with the same
builder, with its own tests and its renders in the reference set. Its scenes, its length and what each shows are
specified with the owner before the step starts.

**The modulation UI.** *Add route* on a parameter row opens a list of the patch's outputs that may feed it and makes
a route at the drawn depth (`DRAWN_ROUTE_DEPTH`), through the edit function a drawn wire uses. A knob bound to a
modulated parameter draws an arc from its set value to its effective value, from the telemetry the text uses today.
The rows' gaps in X16 are closed where they are a missing row or a missing word, and listed for the UI review where
they are a design question.

**By hand, then publish.** A checklist in `docs/dev/` gathers the hand checks the backlog holds and the five things
the review before I5's landing said a by-hand pass would have found (chords, mute, solo, every knob swept, a sample
pitched). The owner runs it on `npm run build` and `npm run preview`. Findings are fixed or go to the backlog by the
owner's word. Then the tag, the release note and the deploy.

## Steps

Part A, on `feat/engine-pi`.

1. **The deploy by tag.** `deploy-pages.yml` deploys on a tag `v*` and on `workflow_dispatch`; a push to `main` and a
   pull request test only. No tag is made and nothing is released in this step: the owner's word on 2026-12-20 (as
   written first, the step also tagged `main` at `534bcfa` as the demo release; decision 15 holds what follows from
   leaving that out). *Check:* the workflow's deploy job is skipped on a pull request's run (read from a run) and its
   conditions read as a tag or a run by hand only; `docs/STATUS.md` and BACKLOG V9 say that no demo release is
   tagged. *Junior.*
2. **v16 strict.** Rewrite the 17 fixtures through today's reader and writer; add `v16-final.sfxlab.json` with a
   route (depth, both polarities), a unison, `res`, a quality, a tuning, a layout and `whenInactive`; remove
   `legacy-*.ts`, the sanitizer's interim branches and their tests (decision 2; as built, the two `legacy-*.ts`
   files stay for step 3, see the Design). *Check:* every fixture reads with no
   repair and writes back byte for byte; a file with `resonance` or a plain-number `voices` is repaired or refused as
   the sanitizer does any unknown field, and the test says which; `npm test`; the persistence smoke group. *Senior.*
3. **The bump.** Catalog and bundle 3; the three signature functions as the Design says; the validator and the two
   library saves (L10); `catalog/pre-v3`; v1 and v2 bundles refused; the v1 upgrade code removed, and with it
   `legacy-channels.ts` and `legacy-voices.ts`, their tests, their exports and their callers (step 2 left them for
   the version-2 catalog and bundle), and ADR-0007 rule 1's clause on a plain number; the shipped
   signatures' fixtures retaken; `reference/formats-and-versions.md`. *Check:* a test per signature change (two
   graphs that differ only in `channels`, only in `whenInactive`, only in an XY pad's range have different
   signatures); L10's case (preset A mono with a glide, B poly without, saved to the library and inserted: each has
   its own); a stored v2 catalog is set aside and the Factory is there; a v2 bundle is refused by name; the library
   smoke group. *Senior.*
4. **A visitor of the old site.** A browser test that starts from the storage the build on `main` leaves (a v15
   project in `sfxlab:project`, a v2 catalog in IndexedDB, taken once from that build and kept as a fixture): the app
   opens, shows the refusal and keeps the project under `sfxlab:corrupt` (decision 5: no more than that is needed). With it, decision 15: the refusal's message loses its sentence on the demo release, with its tests, and
   ADR-0002 rule 3 its clause. *Check:* the test, in its smoke group; the message names the file's version and no
   release. *Junior, senior review.*
5. **Goldens permanent and the gate.** First a CI run that prints each render's fingerprint distance on Linux. Then
   the golden test in `npm test` (fingerprints), `npm run golden` for *exact*; the gate's test per Factory item; the 40
   µs asserted in the measure run; ADR-0012 rule 8's wording; `docs/dev/verification.md`. *Check:* `npm test` runs 184
   golden comparisons, and the gate runs beside it (`npm run test:gate`), locally and in CI, green; a render changed on purpose fails the golden test (the
   step's first act measured that the fingerprints alone let a gain of 0.5 dB pass; with decision 16 `npm test`
   also fails on a render's bytes, so 0.5 dB fails it, and the step states what the fingerprints alone catch); the suite's time before and after. If Linux does not reproduce a fingerprint
   within its tolerance, stop: that render's cause is found before anything is loosened. *Senior.*
5a. **The review's six findings** (decision 17; added 2026-12-21, after step 6's docs and before the merge). An
   outside review of pull request 11 found eight faults, each reproduced on `99cab37` by a test of ours; none is
   reached by shipped content or a reference render. Six are fixed here, each with a regression test that fails
   before its fix:
   (1) `projectWithSampleBindings` (`preset/samples.ts`) flattens without `markFlattened`, so a sample binding or a
   preset recall on a graph with a sampler switches every switched-off module use back on;
   (2) BACKLOG X28, which the app's sync can send: after a knob turn, a recall or an edit that changes structure and
   stores the value of the last build keeps the knob's value. `diffPatch` (`sync/diff-project.ts`) sends, after the
   replace, the value changes it would have sent without one, for the parts both graphs hold (no structural
   parameter, no sample whose played channel count changes), and the engine keeps what is set while a build is
   pending;
   (3) two note effects at the same place in two tracks' note graphs give their notes one identity, and a merger
   downstream drops one: the route token (`session/note-path.ts`) takes the owning track's source number as a word;
   (5) a control's range edited under a route with a set polarity leaves the compiled conversion: `structureOf`
   holds the source's range class per route;
   (6) `copyAsset` (`library/copy-asset.ts`) copies a module's declared bypass pairs with the old port ids: both
   ends are remapped, an absent list and an empty one kept apart;
   (8) `noteControlGraph` (`patch/bake.ts`) keeps a note graph's routes, so any notes-domain lane changes a bound
   note parameter: it returns `withoutRoutes`, as `engineNoteGraph` does.
   No saved format and no DSP arithmetic changes (a note's path mixes one more word at an effect); ADR-0010's list of
   structural changes gains fix 5's range case, added by the owner's word on 2026-12-21. *Check:* each regression test
   fails on `99cab37` and passes; `npm test` with the goldens on bytes, 61 of 61 (a fix that moves a render's bytes or
   takes twice its estimate leaves the batch for part B); the gate; the smoke groups and the audio specs. *Senior for 2,
   3, 5 and 8, junior for 1 and 6; `review-correctness`.*
6. **The merge.** The docs the merge needs (STATUS, the decisions table); pull request 11
   out of draft; CI green; merged by the owner. *Check:* `main` holds the branch's tree; CI on `main` is green; the
   site still serves the old build.

Part B, on `main`, a short branch a step.

7. **The Starters and the Factory rebuilt.** *Check (steps 7 to 10 alike):* the structural tests and the gate; the
   counts of the Inventory's old way for the project at 0, or each one left named with its reason; the scenes' CPU no
   higher; every moved render listed with the measures' verdict, none audibly different under the model unless the
   ledger says how and why; the reference set retaken. *Senior; steps 7 to 10 in parallel, each in its own checkout,
   meeting only at `builder.ts` (additive changes).*
8. **Low Light rebuilt.**
9. **Glass Rain rebuilt.**
10. **The demo project rebuilt** with the builder.
11. **The engine's leftovers before the tag** (decision 11), each a small step with its own check and a retake of
    the set where a render moves. First *High*'s dry/wet notch (BACKLOG X35), which I5's measured check found deep
    enough to hear, as [the analysis](REPORT-i6-high-dry-wet.md) recommends: where audio paths that took different
    numbers of halfband round trips meet, the planner puts a round trip, as an ordinary node, on the ones with
    fewer. *Check for X35:* listening row 42's patch at *High* within 1 dB of *Normal* in every third-octave band up
    to 16 kHz, and the same through a *Crossfader*, a *Selector* and a module with a filter inside; every *Normal*
    render exact and every shipped graph's plan at *Normal* unchanged; the allocation probe 0 for the new node. Then
    the true peak of every shipped scene at *High* against *Normal*: if a scene under 0 dBTP at *Normal* goes over at
    *High*, the oscillator's linear-phase decimator is built as the analysis describes, else X35's tripwire stays.
    Then X44, X47 and X46 as decision 11 says. And the review's two larger findings (decision 17): a switched-off
    source under a route with a set polarity leaves the conversion of its zero on the target (−depth or depth/2,
    against ADR-0008 rule 5); the route's term follows the source's fade level, for a switched-off source and not a
    sleeping one. And a clip with a lane on a module use's `active` cannot be saved to the library: the portable lane
    gains a key for the use (bundle 3 is not published, so no bump), with `library-bundle.md`. *Senior, `review-dsp`,
    `review-performance`.*
12. **The measured listening pass.** I0's set against the set after step 11, every render, by the measures; a page
    in the campaign folder with a line a render: the same under the model, different as the PI meant (less energy off
    the harmonics, in tune, no click), or open. *Check:* the page; every open line has the owner's word or a backlog
    item. *Senior, `review-dsp`.*
13. **The showcase project** (an outline: specified with the owner first; decision 9).
14. **The modulation UI.** *Add route* in the property editor; the arc on a knob; X16's missing rows and words; the
    four open points of I5's UI rows as the owner decides them (decision 10). *Check:* a unit test for the edit and
    for the arc's geometry from an effective value; smoke tests that add a route from the editor, change its depth and
    see the arc move while a note plays; the patcher and panel smoke groups. *Senior for the design, junior for rows.*
15. **Docs.** `architecture/` in the present tense (the list of round names and PI references emptied); STATUS cut to
    the present; the backlog's items closed or kept with a tripwire; the decisions table; `reference/baselines.md` with
    the final harness numbers; the hand checklist `docs/dev/hand-checks.md`; the PI's plans and reports archived under
    `archive/engine-pi/`; the license (decision 14): `LICENSE` (AGPL-3.0's text), `LICENSE-content` (CC0 1.0's), the
    notices file made from the lockfile's runtime packages, `license` in `package.json`, a paragraph in the README
    and a line in the app's About. *Check:* the link check; the notices file lists every runtime package of the
    lockfile, by a test or a script that fails when one is missing; a grep for round names and "I1" to "I6" in `architecture/`, `dev/` and
    `reference/` finds none. *Junior, `review-docs`.*
16. **The owner's hand testing**, on a local production build, from the checklist. Findings fixed (each a small step
    with its own check) or sent to the backlog by the owner. *Check:* the checklist with the owner's notes, in the
    campaign folder.
17. **The release.** The plan's Verification as a whole; before the tag, the owner adds a tag rule `v*` to the
    `github-pages` environment's deployment rules ([setup](../dev/setup.md#deploying-to-github-pages)), or the deploy
    is refused; the tag `v16.0.0` (or the owner's name for it); the release note; the deploy. *Check:* the tagged
    run's deploy job succeeds and the site serves the tagged build; step 4's test passes against it.

## Behavior changes

* A project file or a stored project in an interim v16 shape is read as any v16 file is: a field v16 does not have,
  or a value of the wrong kind, is dropped and its place takes the default, with no warning (a saved `stereo: true` gives no channel override, a
  plain-number `voices` the default voice settings, `resonance` the default `res`). None was ever released.
* A project saved on this branch before step 3 shows its library links as rewired ("This sound has changed since
  it came from the library"): a link keeps the hash of the signature at insertion, and the signatures' shape
  changed with the bump. None was ever released.
* The library a visitor built with the old site is set aside, not converted; their stored project is refused and
  kept under `sfxlab:corrupt`, which no part of the UI reads back.
* A bundle exported by the old site is refused on import.
* A preset saved to the library with its sound keeps its own voice settings and depths.
* Two graphs that differ only in channel count, in what a part does when switched off, or in an XY pad's range no
  longer share a signature, so a preset of one is not offered for the other.
* The shipped content has fewer nodes and the same sound within the model's threshold; where a render moved audibly
  the ledger and the release note say how.
* A third example project is in the examples.
* A route can be added without drawing a wire; a knob shows its modulation.
* `npm test` takes about half a minute longer and fails on a moved render.
* A push to `main` no longer publishes; a tag does.
* The repository and the app state their license: AGPL-3.0 for the code, CC0 for the shipped content.

## Verification

* The exit criteria above.
* `npm run typecheck`, `npm test` (with the goldens), the preset gate's own run, `npm run golden` (*exact*), the link check, every
  smoke group and the audio specs, before the merge and before the tag.
* The CPU harness and the allocation probe against I5's final figures; five `steady` worklet runs.
* The measured listening pass's page, and step 4's test against the published build.
* The owner's checklist with notes.
* Not verified unless the owner's testing covers it: another machine, Firefox and Safari, an Intel processor (V19).

## Decisions to sign off

Each row gives the recommendation, its cost, and what would change it. Rows 1 to 6 were signed off by the owner on
2026-12-18, each as recommended; row 5's answer is that nobody but the owner has work in the live site, and none of it is worth keeping. Rows 7 and 8 and the
rest of row 11 were signed off on 2026-12-21, each as recommended; rows 9, 10, 12 and 13 are open; row 14 was added and signed the same day; row 15 was added and signed on 2026-12-20; row 16 was added and signed that day; row 17 was added and
signed on 2026-12-21.

1. **Merge after part A, publish by tag.** Recommended (the review's decision 1): the branch is 260 commits from
   `main` on one machine. Cost: `main` carries the new engine under the old content until the tag, and the deploy
   workflow changes. Otherwise: one merge after step 16.
2. **v16 strict: the interim readers and their tests are removed.** Recommended. Cost: a project saved on this branch
   before I3b or I5 (the owner's own, if any) no longer opens. Otherwise: they stay, and v16 ships readers no
   released file needs. (As built in step 2: such a project opens, with the default voice settings, the default
   `res` and no channel override in place of what it held, silently.)
3. **L10 goes with the bump**: the bundle validator lets a preset name its own revision. Recommended, because the
   bundle format changes once. Cost: step 3 is larger. Otherwise: L10 stays open and needs a second bump later.
4. **Old bundles and catalogs are not converted.** As ADR-0002 settled; named here because it is what a visitor
   meets. Otherwise: a converter for v2 catalogs, about a step.
5. **What a visitor of the old site keeps**: the project under a storage key (as recommended first: also offered
   as a file), the library set aside
   and not shown. Nobody but the owner has work in the live site, and the owner has none worth keeping there (the
   owner, 2026-12-18), so the message and the backup key are enough (as built, the key is `sfxlab:corrupt`: step 4's
   ledger entry): step 4 is its test that the new build opens on
   the old storage, and no offer of a file is built.
6. **Goldens in `npm test` on fingerprints, in CI too; ADR-0012 rule 8 says "measured, and by listening where open".**
   Recommended. Cost: about 30 s a run.
7. **The rebuild adds no new sound design to the two examples, the Starters and the Factory** (signed off by the
   owner, 2026-12-21). Recommended: "the
   same, cleaner" can be checked by measurement, a new sound cannot, and the showcase is where the new parameters are
   heard. Otherwise: a rework of *Low Light* and *Glass Rain* after the release, as a plan of its own with someone's
   ears in it.
8. **Curves and the envelope's velocity replace their workarounds only where the measured difference is inaudible
   under the model** (signed off by the owner, 2026-12-21). Recommended. Replaces I5's decision 19 ("by ear").
9. **The showcase's specification**: its scenes and what each shows; who judges how it sounds; whether it is the
   project a new visitor sees first. Open, with the owner.
10. **I5's four UI points**: the filter's picture follows the project's quality (recommended: yes); the automation
    editor's phase field follows the chosen unit (yes); the phase tooltips name the chosen unit (yes); *Randomize*
    skips a top-level control bound to `drive` or a curve (yes).
11. **Which engine leftovers are fixed before the tag** (step 11): *High*'s dry/wet notch, X35's second half, is
    fixed before the tag (the owner left the call to the planner on 2026-12-18: there is no hurry to release, and
    the measured check reads the notch as audible); besides, as recommended and signed off by the owner on 2026-12-21:
    X44 (the predelay's jump, once row 51 is measured), X47 (an LFO on a reused voice) and X46 (a sample played above
    its pitch aliases, which a showcase with a sample would show); after the release X42, X43 and X45.
    Tests: T21 before the merge (a test that fails once in a few runs; signed off by the owner on 2026-12-20: the
    unit test asserts the instrument's own buffer sizes, the process-wide figure stays for `npm run measure`), T18 to
    T20 after.
12. **The review's other decisions**: O1's 1.2× dropped in favour of the flagship's 40 µs (recommended); the small
    flagship before the design pass (after the release, a plan of its own).
13. **The tag's name and the release note's words.**
14. **The license** (signed off by the owner, 2026-12-18): the code under AGPL-3.0; the shipped content (the example
    projects, the Starters, the Factory, as code and as what they render) also under CC0; a sentence that what a
    person makes with the app is theirs; a file of third-party notices (the runtime dependencies are MIT and 0BSD, the
    Inter font OFL-1.1, the Lucide shapes ISC). No sponsor button and no advertising; the owner decides later.

15. **The demo release that is not tagged** (added 2026-12-20; signed off by the owner the same day, as
    recommended, and with it the short listening pass on `main` of BACKLOG V9 is dropped). The owner's word on step 1: no tag, no release.
    ADR-0002 and the refusal's message name "the demo release, the last build that reads" a v15 file, and step 4's
    check names its tag. Recommended: the message loses that sentence and ADR-0002 its clause, since nobody but the
    owner holds a v15 file (decision 5) and `534bcfa` stays in the history for whoever wants the old build; step 4's
    check then reads "the message names the file's version". Cost: an ADR's wording and one string with its three
    tests. Otherwise: `main` is tagged at `534bcfa` before the merge, as first written (pushing that tag starts no run and
    publishes nothing: the workflow at that commit has no tag trigger). Due before step 4.

16. **Whether CI also fails when a render's bytes differ from the manifest's** (added 2026-12-20; signed off by
    the owner the same day: yes, as recommended). Found in
    step 5: Linux x64 gives the manifest's bytes for all 61 renders, on another Node patch than the Mac's, and the
    fingerprints that gate `npm test` let a gain of 0.5 dB on every render pass (their tolerances are 1 dB for a
    settled render and 6 dB for one with seeded randomness). Recommended: yes, `npm test` fails on a byte mismatch
    too, so CI holds what `npm run golden` holds on the owner's Mac with the WAVs, and a render that changes on
    purpose is retaken in the commit after it and pushed with it, as it is today (the script that retakes refuses a
    tree with changes). Cost: ADR-0012 turned "goldens as hashes" down because a
    harmless float change fails them, so its text changes; a Node update that moves the last bits of `Math.sin` or
    `exp` turns CI red with no change of ours until the set is retaken. What would change it back: the first such
    update. Otherwise: the fingerprints alone gate, as step 5 builds it, and a small change is caught only on the
    Mac. Not due before any step; the merge (step 6) is the natural moment.
17. **The outside review's findings** (added and signed off by the owner on 2026-12-21). A review of pull request
    11 at `99cab37` found eight faults; all eight were reproduced, and three of its proposed fixes were corrected
    (finding 2 is fixed in the sync and not at the install; finding 3 takes the track's number and not node ids;
    finding 4 follows the fade and is no gate). Six (1, 2, 3, 5, 6, 8) are fixed on the branch before the merge,
    step 5a; two (4, which changes the parameter table on the audio thread, and 7, which adds a key to the bundle
    format) before the tag, step 11. Cost: the merge waits about a day. A fix that moves a golden render's bytes or
    takes twice its estimate leaves step 5a for part B.

## What I5 left for I6

By node, what the rebuild and the showcase may use: the oscillator's *pulse* with `width`, `phase`, `retrigger`,
`lofi`, `pm`, `sync`, and `fm` as a share of the frequency; the filter's `res` 0 to 1 with self-oscillation at 1,
`drive`, eight modes, a cutoff that may move at audio rate; the envelope's `delay`, `hold`, three curves, `loop`,
`velocity`; the LFO's *smooth* shape, `phase`, `fade`, `retrigger`, `seed`, `voices`; the comb in tune with `position`;
the project's sound quality and *Export at high quality*. From step 13 of I5: four spare voices, a fade on mute and
solo, a gliding predelay.

## Changes made while implementing

Step 1: the deploy by tag (junior; one review round, no rework of the workflow). The owner's word on 2026-12-20 was
"no tag, no release", so the step as first written (tag `main` at `534bcfa` as the demo release, push the tag) lost
its first half and decision 15 was added for what the refusal's message and ADR-0002 say then; steps 4 and 17 and the
Design's sentence on the tag were brought in line. `deploy-pages.yml` has a `tags: ['v*']` push trigger beside
`main`, and its three Pages steps and the `deploy` job run on `github.event_name == 'workflow_dispatch' ||
startsWith(github.ref, 'refs/tags/v')` only; the tests are the same steps in the same order. Without the tag trigger
a pushed tag would start no run. `README.md`, `dev/setup.md`, `dev/verification.md`, STATUS and BACKLOG V9 say what
deploys; STATUS keeps "deploys on every push" for `main`, which holds until the merge. Left: the check's read of a
pull request's run with the `deploy` job skipped, which needs the branch's next push; the owner's tag rule `v*` in
the `github-pages` environment (step 17 asks for it); whether V9's short listening pass on `main` is dropped with
the tag (the owner's word covers the tag and the release). `actionlint` is not installed; the YAML was read with
PyYAML and the four triggers worked out by hand by the coordinator and by the reviewer. Commit: `b2221ae`.

Step 2: v16 strict (senior; one review round with two blockers in the docs, one rework round, a second look with
none). Found: the Design's premise, that no released build wrote the interim shapes, holds for project files only.
The library catalog and bundle at version 2, which the build on `main` writes, hold `stereo` on nodes and a
plain-number `voices`, and `upgradeLibraryCatalog`, the stored catalog's read and the bundle import call
`readLegacyChannels` and `readLegacyVoices`; so `legacy-channels.ts` and `legacy-voices.ts` stay, with their tests,
until step 3 sets version 2 aside (step 3's text says so now). Done: the project reader's two interim branches are
gone (`readChannels`' reading of a saved `stereo: true` in `sanitize-patch.ts`; the plain-number branch of
`sanitizeVoiceSettings`, with `readLegacyVoices` passing `{ count }` instead); `resonance`, a node's `bypassed` and
the four renamed outputs had no reader left. The 17 fixtures were saved again through the reader and the writer as
an export writes them (two-space JSON, no trailing newline), and `v16-final.sfxlab.json` was built through the
model's edit functions: two routes into a cutoff (−0.25 bipolar, 0.5 unipolar), `res` 0.4, a bypassed delay, 6
voices with a unison of 3, a mono layout, quality `high`, a Scala file, a project tuning at 432 and a track tuning.
`fixtures.test.ts` reads every file in the folder with no warning and writes it back byte for byte (the reviewer's
six mutations were all caught: `resonance` beside `res`, a trailing newline, reordered keys, a missing `glide`, a
number `voices`, `stereo` for `channels`), asserts the final fixture's contents, and holds the step's check: both
interim shapes are **repaired silently**, `resonance` as any unknown parameter (dropped, `res` at its default 0.3)
and a plain-number `voices` as any value of the wrong kind (the default settings: 8 voices, poly, one lane).
`scripts/resave-fixtures.ts` saves the fixtures again at the current version (`--check` exits 1 if one would
change); it does not cross a bump. Two tests were deleted, both wholly about an interim shape (a number read as the
count; `stereo: true` read as a channel override of 2); `v16-pinned-panels` lost its pin on a removed track, which
`pinned-panels.test.ts` still covers inline. A project built in code and the same project read back serialize in a
different key order, so a fixture is the writer's output after one read (gotchas). ADR-0007 rule 1's parenthesis
says a plain number is read as the count only in a library catalog or bundle at version 2 (decision 2's
consequence; step 3 removes it). The writer's bytes for Low Light, Glass Rain, the Starters, the Factory catalog
and the fixtures are unchanged (hashed before and after, and by the reviewer against a copy of HEAD). Left: decision
rows 243 and 255 say a project file reads `stereo: true` as 2 and a plain number as the count; they are marked
reversed when I6's rows are written at the landing. The strict repairs change a branch-saved project's sound with
no warning (the owner's own files only; decision 2's note). Gate: typecheck clean; 8372 unit tests (two deleted, 26
added); golden 184 exact; smoke 285 and the audio specs 37 passed; 191 doc files resolve. Commit: `fa7d28e`.

Step 3: the bump (senior; one review round with three blockers, all in documents the step left untrue, one rework
round, a second look with none). `LIBRARY_CATALOG_VERSION` and `LIBRARY_BUNDLE_VERSION` are 3. Found: the three
signature functions stay three. `canonicalPortableSignature` was not only the v1 upgrade's: the bundle validator
checks every portable lane with it, so it moved to `persistence/portable-signature.ts` and `signature-migration.ts`
is gone. Signatures as built: `assetSignature` signs a node as `{id, type, moduleId?, channels?, whenInactive?,
config?}`, each key absent when not set; `graphShape` as `[type, channels ?? null, whenInactive ?? null, config |
null]`, a slot for a key since a tuple has none; the portable form accepts exactly that. One list,
`CONFIGURED_TYPES`, names the configured types for all three, `xyPad` among them (L9), and
`CONFIGURED_VALUE_PARAMS` the parameters that are values and not signed. `voices` is signed as before (row 350).
L10 as built: a preset is kept the way `saveProjectPreset` keeps one. `restoresAlike` compares what a preset does not
restore (the voice settings whole, every route's depth and polarity, bindings-only parameters, names, panels,
units, module interfaces); `presetRevision` takes the first of the sound's revisions with the same signature that
restores alike and lists the preset's samples, or stores the preset's own copy; `captureLibraryAsset`,
`presetToLibrary` (through the link's reversed maps; `copyAsset` moved to its own file), `insertLibraryAsset` (a
project copy per own revision, or an insert would have collapsed them) and `libraryDependencies` (the own
revisions' samples) follow. The validator lets a preset item name any revision whose signature equals its sound's
revision's: by signature, so another item's revision of the same signature passes, as a duplicated sound's
presets already share revisions (the reviewer ran it against HEAD, which refused it). Ten saves of one differing
preset add one revision; set back, it takes the sound's again. Storage: a stored catalog at version 1 or 2 is put
under `pre-v3` and an empty catalog written, in the read's one transaction; `pre-signature-v2` is left; any other
version but 3 throws as before. A v1 or v2 bundle is refused at staging and at commit, before any write: "The
bundle was saved by an older version of SFX Lab (bundle format v2); this version reads v3 only." Removed:
`upgradeLibraryCatalog`, `legacy-channels.ts`, `legacy-voices.ts`, their tests, exports and callers; sixteen tests
whose whole subject was reading version 1 or 2, their version-3 parts kept. Fixtures: `shipped-signatures-v3.json`
(272 signatures, every one moved, the groups of equal signatures the same as at catalog 2, which a test holds and
the reviewer's split of one group failed); three project fixtures saved again (they hold a revision's signature
text), `v16-library-link`'s link shape retaken; `storage/fixtures/catalog-v2-main.json` and `bundle-v2-main.json`
made from `main`'s code at `a0baaeb` by `scripts/make-v2-library-fixtures.ts`, the same bytes at every run (step 4
can use the catalog). A saved link keeps the hash of the signature at insertion, so a project saved on the branch
before this step shows its links as rewired (Behavior changes). ADR sentences brought in line with what the signed
decisions built, for the owner to see: ADR-0002 rule 3 (a bundle and a catalog below their version 3; the project
file's clause on the demo release is as it was, decision 15), ADR-0006 rule 6 (the signatures sign `channels` under
its own key), ADR-0007 rule 1 (the plain-number clause gone), ADR-0008 rule 2 (`whenInactive` signed under its own
key). `reference/library-bundle.md` is rewritten for version 3. Left: sample cleanup protects only what the current
catalog names, so a set-aside catalog is a record and not a way back (BACKLOG L11, the owner's call; limits and
persistence say so); one library smoke test failed once in three full browser runs, after a Delete, and passed five
times alone: the step does not touch that path, and the suspect, a read that starts before the delete and is stored
after it, is not confirmed (T23); `route-free-graphs.json` holds `res` now, which no signature needed;
`library-bundle.md` and `library-and-presets.md` keep a clause of round history each (step 15). Gate: typecheck
clean; 8383 unit tests; golden 184 exact; smoke 285 and the audio specs 37 passed; 191 doc files resolve.
Commit: `c477b6a`.

Step 5, first act: the report CI prints (senior; not yet reviewed, the review comes with the whole step). Step 4
waits for decision 15, so step 5 started first; the two do not touch each other. `GOLDEN_REPORT=1` on
`tests/golden/content.golden.test.ts` (`npm run golden:report`) sends each of the 61 renders through the test's own
comparison with no WAV read, prints a line a render (class, the band distance and the length against their
tolerances, how many raw fingerprint cells moved and by how much, the sha256 of the rendered WAV bytes beside the
manifest's) and a summary with the platform, and fails on nothing but a render that throws;
`tests/harness/golden-report.ts` formats it. `deploy-pages.yml` runs it after `npm test`. On darwin arm64: 0 over a
tolerance, 0 of 1,017,688 cells moved, 61 of 61 renders give the manifest's bytes; 26 to 27 s. Found, for the second
half: on fingerprints alone a gain of 0.5 dB on every render passes all 61 (a settled render reads 0.500 dB against
1 dB, a stochastic one at most 0.083 of its 6 dB), so the step's check "a gain of 0.5 dB fails the golden test"
holds only in exact mode, which needs the WAVs or the bytes' hash; of the 184 comparisons only content's 61 read
anything stored, the other 123 (note identities, plan form against patch form) compare two renders of one machine.
What the second half gates on in CI waits for the Linux run: if Linux gives the manifest's bytes, the hash is an
exact check with no WAV. Left: reading that run. Gate: typecheck clean; 8383 unit tests; golden 184 exact; 191 doc
files resolve. Commit: `27431dc`.

Step 4: a visitor of the old site (junior; one review round with no blocker, two small rework rounds, the first on
the coordinator's answers). Decisions 15 and the listening pass were signed off on 2026-12-20, so the step took the
message with it: `olderMessage` reads "The file was saved by an older version of SFX Lab (format v15); this version
reads v16 only.", its four tests lost that sentence only, and ADR-0002 rule 3's first sentence is "A project file
below v16 is refused with a message naming its version." BACKLOG V9 is gone. Found: the plan named the wrong key. An
autosave the app cannot read has gone to `sfxlab:corrupt` since the first persistence commit, not to
`sfxlab:backup`; the test asserts what the code does and the plan's sentences are corrected. Fixtures, made by
`main`'s own code at `a0baaeb` and the same bytes at every run: `project-v15-main.json` (the stored autosave, from
`make-v2-library-fixtures.ts`) and `local-storage-main.json` (the four keys an ordinary visit to `main` leaves:
`sfxlab:welcomed`, `sfxlab:layout`, `sfxlab.sockets`, `sfxlab.view.patch`; `capture-main-visit-storage.ts` builds
`main` and opens it once in Chromium with seeded randomness). `old-site-visitor.smoke.spec.ts`, in the pulse group,
seeds storage from a blank page on the app's origin and finds: the app opens with no page error; an error toast
that stays, "Your saved project could not be read (The file was saved by an older version of SFX Lab (format v15);
this version reads v16 only.). A copy was kept; starting with the demo project."; `sfxlab:corrupt` holds the v15
text byte for byte, `sfxlab:backup` and `sfxlab:project` are empty; the project shown is "Demo project"; `pre-v3`
holds the v2 catalog and `current` an empty version-3 one; the Library shows the Factory and nothing of the old
catalog; after a reload "Low Light" opens with no welcome and no refusal, and the kept slots are unchanged. The
reviewer's three mutations and the engineer's two each failed at the expected assertion. What a visitor meets, as
designed and for the owner to know: the toast's doubled brackets and its words "format v15"; "A copy was kept"
points at a key no part of the UI reads back; the project shown changes from the demo to Low Light at the next
reload; the old Library goes without a notice. Decision 5 holds that this is enough. Left: the capture script
builds `main` with this checkout's packages, which holds while the dependencies match. Gate: typecheck clean; 8384
unit tests; golden 184 exact; smoke 286 and the audio specs 37 passed; 191 doc files resolve. Commit: `7ed7014`.

Step 3, afterwards: the library smoke test that failed (senior, in a worktree; no review, a test's two lines). It
failed again in CI at `0c48cf7` (run 50678524919, 284 of 285), so its cause was looked for before step 5 went on.
It is a fault of the test, there since November and not of step 3: the tree before the step fails at the same rate
under load (3 of 30; this tree 11 of 80). The spec closes the *Library actions* menu with Escape and focuses the
clip's row 3 ms later; Radix hands the focus back to the menu's button a task after the menu closes, and on a busy
machine that lands after the test's focus, so *Delete* goes to the button and nothing is trashed. CI's own snapshot
at the failure shows the button with the focus, the clip still selected and the trash empty. The suspect of step
3's entry, a stale read stored after the delete, is ruled out: no delete ran. The spec now waits for the button to
have the focus before it focuses the row (0 failures in 150 repeats under the same load); a user cannot get between
the two. Gotchas has the trap; T23 is gone. Left, not looked at: two specs press Escape on a rename field and focus
at once (`pulse/commands.smoke.spec.ts` about line 101, `library.smoke.spec.ts` about line 236); a rename field is
not a Radix menu. Commit: `28b0d8a`.


Step 5: goldens permanent and the gate (senior; two review rounds and three rework rounds, the first on the
coordinator's reading against ADR-0015, the second on the reviews' findings, the third on ten small ones; no blocker
in the second review). Decision 16 was signed off on 2026-12-20 after the first act's Linux run (61 of 61 renders
give the manifest's bytes), so the step gates on bytes beside the fingerprints. Done: the three golden files run in
`npm test` (184 tests: content's 61 and its list check, 61 note identities, 61 plan form against patch form), with no
WAV read, and CI runs the same; content fails a render over its fingerprint tolerance, and a render whose WAV bytes
differ from the manifest's sha256 (`GOLDEN_BYTES=0` switches that off, for a Node update that moves the last bits).
`npm run golden` adds exact mode against the WAVs, and holds the bytes too: the first review found that one sample
moved by its last bit failed `npm test` and passed `npm run golden`, since exact mode allows 1e-6.
`GOLDEN_EXACT=0 npm run golden` leaves both out, for a change of sound before its retake. `npm run golden:report`
stays, failing on no distance, and is no CI step any more: every golden run prints its summary. The check, on the
Apple M3 Pro: a gain of 0.5 dB on every render fails `npm test` on the bytes of all 61, and `npm run golden`; on
fingerprints alone (`GOLDEN_BYTES=0`) 0.90 dB passes, 0.91 dB fails two settled renders and 6.00 dB fails 48. The
preset gate is `tests/preset-gate.test.ts`, run by `npm run test:gate` and by CI after `npm test`: a test for each
of the 50 Factory items (26 instruments, 10 audio effects, 2 note effects, 12 clips), each finite and audible, two
renders alike, a render after save and reload like the one before, and an instrument's peak at most 0.97 on the held
note `factory.test.ts` plays (the two share `held-note.ts`; `factory.test.ts` asserts what it did). The 40 µs is
asserted in `tests/measure/engine-presets.measure.test.ts` (`overBudget`, and `missingPerVoice`, which fails when a
Factory instrument has no per-voice row): 26 rows, the dearest the organ stab at 20.2 to 21.0 µs. ADR-0012 rules 6
and 8 and its Options say what decisions 6 and 16 decided. Found: the plan had the gate loosely. It put 0.97 on the
six-bar phrase, where 8 of the 50 items are above it (five of them sounds: BACKLOG L12), and the gate into `npm test`;
ADR-0015 has today's bound as `factory.test.ts` measures it and a suite of its own, and the plan's Design is
corrected. The suite's time: `npm test` 61.7 to 62.3 s before, 83 to 86 s after (CPU 597 s to about 750 s); the gate
26 to 27 s; `npm run golden` 38 s. Left: ADR-0015's Consequences run the gate "in CI", and its CPU part runs only in
`npm run measure`, which CI does not run (BACKLOG T24: the ADR's sentence or about 35 s of CI, the owner's call); an
audio effect that does nothing passes the gate, the Starters' sine being audible through it (L13, for L7); the
flagship voice's own row waits for decision 12; rows 200 and 232 of the decisions table still say the golden test
is armed by hand and cite T12, which is gone (step 6); `block-mode.golden.test.ts` reads its switch so that "0" is
on; `golden-report.ts` has no unit test. T21 (`cpu-build.test.ts`'s buffer floor) failed once in ten full runs on
this tree; the owner approved its change on 2026-12-20, a commit of its own after this one. Gate: typecheck clean;
8570 unit tests (8384, the 184 golden and 2 new); the gate 50; golden 184, exact for 61, 61 of 61 on bytes;
smoke 286 passed (the audio specs not run: no engine or app code changed); 191 doc files resolve. Commit: `6841a0c`.

T21, before the merge: the build test's buffer floor (junior; no review, a test's assertion; decision 11, signed off
on 2026-12-20). `cpu-build.test.ts` asserted a floor on `arrayBufferBytes`, the process-wide
`process.memoryUsage().arrayBuffers` after four kept instruments less before them, which reads 0 or less when another
test file in the same worker frees buffers inside the window (once in ten full runs on step 5's tree). The row gains
`poolBytes`, the byte length of the buffer pool of an instrument built for the shape (`poolBytesOf` in
`cpu-build.ts`, from a build held on the test's side, since an instrument keeps only views into its pool): 197632
for the test's two voices of two lanes, the same on every run. The unit test asserts the same floor on it, and that
it is whole blocks of float32; `arrayBufferBytes` is computed as before, for `npm run measure`, and asserted only as
finite. No change under `src/`. `npm run measure` prints the new field in its build rows, at the cost of one untimed
build a shape; no recorded number changed. BACKLOG T21 is gone. Gate: typecheck clean; 8570 unit tests; the harness tests five times under parallel workers, 238 passed each; 191 doc files resolve. Commit: `71ac976`.

Step 6, first half: the docs the merge needs (junior; one review round with no blocker, one rework round on eight
small findings). The merge itself is the owner's and has no entry yet. The decisions table has rows 395 to 406: the
signed decisions that part A carried out (1 to 6, 15, 16, and T21 of 11), decision 14 as decided and not yet written,
and one call made while building (406, the preset gate as ADR-0015 has it); decision 11's notch was row 393 already.
Marked *reversed by* in whole or in part: rows 190, 200, 202, 232, 243, 255, 318 and 350. STATUS is written as it
holds on `main` after the merge: what `main` holds, that it deploys on a tag or a run by hand only, that the site
serves the old build until the release tag, and what the new build does with the old site's storage; part B is next.
Found: rounds 12d and 13a have been on `main` since PR #10 (`534bcfa`, 2026-11-07), which STATUS had as not merged.
And the fixtures of steps 3 and 4 were made from `a0baaeb`, which is the local `main`, 25 commits ahead of
`origin/main` and not the build the site serves (a Starters item and docs more). Remade from `534bcfa`, the four
fixtures are the same bytes, so the two scripts now default to `534bcfa`; the ledger's earlier entries keep the
commit they were made from. A trial merge into `origin/main` gives this branch's tree (`git merge-tree`). CI at
`12bc2a9` (run 50693764180) passed: the unit suite with the goldens (61 of 61 on bytes on Linux x64), the gate, 286
smoke tests, the deploy job skipped; `npm test` there takes 359 s where it took 193 s, and the gate 49 s. Left: the
pull request out of draft, CI on the last commit, the merge by the owner; the local `main` then differs from
`origin/main` by two merge commits whose content is in the branch. Gate: typecheck clean; 191 doc files resolve. Commit: `7aa7481`.

Step 5a: the review's six findings (three engineers in parallel: a senior on the sync, findings 2 and 5, in the main
checkout; a senior on the note path, 3 and 8, and a junior on samples and library copies, 1 and 6, each in a worktree;
one review round, correctness, docs and performance, with no blocker in the code and one small rework round).
Decision 17 was signed off on 2026-12-21. Before the step four validators reproduced all eight findings on `99cab37`,
each by a test of its own; the step's regression tests each fail with their fix reverted (the reviewer reverted
every one). Done: (1) `projectWithSampleBindings` calls `markFlattened`, so a sample binding, a preset recall and a
library sound with a sample keep the module uses' switches, bypass pairs and socket wires; no other projection that
flattens for the engine was found. (2) `diffPatch` sends, after each of its three replaces (structure, quality, the
forced insert replace at a width change), the value commands of the same-wiring path for what both graphs hold:
parameters but the structural ones, depths of wires that were routes already, switches of uses in both, a sample
whose played channel count stays. The engine keeps a set, a depth and a switch made while a build is pending, by
test; an ordinary structural edit still sends one command; a first build sends what it sent. The live engine equals a
fresh build within 1e-6 after a knob and a recall with spread, with a rewire, with a route depth and a use switch.
BACKLOG X28 is gone; a replace made by hand after a set keeps the set (`switching-stored.test.ts`, gotchas). (5)
`structureOf` holds a route's source range class where the route has a set polarity, so a Control's, an XY Pad's or
a Switch's range edited across 0..1 and −1..1 sends a replace and then its value; other range edits stay values. (3)
A note path's route token is four words, the owning track's source number among them (`NoteGraph.owner`, set once in
`TrackRuntime`'s constructor; heard notes keep 0, and tracks number from 1); the two notes of the diamond differ for
certain, a duplicated track's too, and a note by two routes through no effect stays one voice. (6) `copyAsset` maps
both ends of a declared bypass pair by the port's index; an absent list stays absent and an empty one empty; a pair
naming no port of the module is dropped, as the loader drops it. (8) `noteControlGraph` returns `withoutRoutes`, and
`NoteControlGraph` drops routes among the helpers and into a fed parameter, each guard with a test. Found: the step
said no arithmetic on the audio thread changes, and fix 3 mixes one more 32-bit word into a note's path at each
effect it passes, on the audio thread: no allocation and no closure, no row of the allocation probe above its figure
at `99cab37` (Drop 0.594, steal 0.848, arrangement 1.579, arp 0, live-arp 0.868, live-arp-held 0 bytes a block),
about 21 integer operations a note event, estimated under 0.03% of the scenes' block; the step's sentence now says
no DSP arithmetic. ADR-0010's "What is a structural change" calls every value edit a value, and fix 5 makes one range
edit a replace: the owner had the case added to the ADR's list on 2026-12-21, after the step's commit (decisions row
408); `graphs-and-nodes.md` and `limits.md` list the case. The header of `note-path.ts` and decision row 288 claimed a
collision needs about 2⁻⁶⁴ luck; across two graphs it was certain. Left: findings 4 and 7 (step 11); the value commands
reach the running graph before the install, so across a range-class edit the old conversion reads the new range for the
blocks the build takes (not rendered); a range that is bound or automated feeds the class from its stored value (BACKLOG
X48); the golden note-identity test cannot see a note a merger drops (T25); a project saved on the branch before fix 6
with an inserted module that declares pairs loses the list at load, with a warning (v16 is not published);
`TrackRuntime`'s default `NoteSources` gives every runtime made without the engine the number 1, which only tests do.
Decisions row 407; rows 281, 288 and 332 marked. Gate: typecheck clean; 8598 unit tests with the goldens, 61 of 61 on
bytes; the gate 50; golden 184, exact for 61; smoke 286 and the audio specs 37 passed; 191 doc files resolve.
Commit: `81ba238`.

Before the merge, the workflow on Node 24 (the owner's word, 2026-12-21: "make sure everything runs on node >=24";
the coordinator's edit, no review, six version numbers). Found: the project itself was on Node 24 already (`.nvmrc`
24, which CI's `setup-node` reads; `engines` `>=24` with `engine-strict`), but CI warned that `actions/checkout@v4`
and `actions/setup-node@v4` target Node 20, and four more of the workflow's actions did too. Done: all six at the
major that declares `node24`: `checkout` v7, `setup-node` v7, `upload-artifact` v7, `configure-pages` v6,
`upload-pages-artifact` v5 (a composite over `upload-artifact` v7), `deploy-pages` v5. Read in their release notes:
`setup-node` caches by itself only with a `packageManager` field, which `package.json` has not, and `cache: npm`
stays; `upload-pages-artifact` leaves dotfiles out since v4, and the build writes none. Left: `configure-pages`,
`upload-pages-artifact` and `deploy-pages` run only on a tag or a hand run, so no run before the release tries
them; step 17's deploy is their first. No test was run locally, at the owner's word; the pull request's CI run is
the check. Decisions 7 and 8 and the rest of 11 (X44, X47, X46 before the tag) were signed off the same day.
Commit: this entry's.

Step 6, second half: the merge. The owner merged pull request 11 on 2027-01-01 as a merge commit, `accb345`, so the
hashes this ledger names are on `main`. The check, read by the coordinator: `main`'s tree is the branch's at `fb390a8`
(`3ace47e` both); CI on `main` is green at `accb345` (run 53134592975); its deploy job was skipped and the last deployment
is still `534bcfa` of 2026-11-07, so the site serves the old build. Part A is done. Commit: this entry's.

Steps 7 to 10: the content rebuilt (three seniors in parallel, one on the Starters and the demo project in the main checkout, one
each on Low Light and Glass Rain in worktrees; a junior for the fixtures and the review's points; `review-correctness`,
`review-dsp`, `review-performance` and `review-docs`, no blocker). One commit on `feat/i6-content` and one retake, not a
branch a step: the four move the same reference set, and the Factory is taken from three of the projects.

Step 7, the Starters and the Factory: two *Adds* into a pitch and 17 `resOfQ` calls are gone; the constant octave is `detune`, as a
route needs a source; the *Expressive lead*'s velocity went into the envelope and its wheel vibrato into the LFO's `depth`
(31 nodes to 27). Seven unit routes stay, each behind a *Multiply* by a panel knob.

Step 8, Low Light: 2092 node instances over the scenes, 2238 before. The DJ filter is two routes, without *Min*, *Max* and two
*Map range* nodes; four drawbars are `detune`; the drone's two knobs set a modulator's `depth`. Left, named in
`low-light.test.ts`: six routes behind a knob, two *Adds* of more than an octave, the squared envelopes, *Noise hit*'s velocity.
Two pairs of sums merged at the next node's input, which the step did not name.

Step 9, Glass Rain: 282 nodes, 302 before. The Mallet's pitches are routes, the pan wanders and *Breath* a modulator's `depth`,
six velocity *Multiplies* the envelope's `velocity`. Left: the routes of *Punch* and *Gusts*, the squared envelopes, two velocity
*Multiplies*. *Heart*'s *Length* was first built as a curve: the same at the shipped setting, *different* at 0.2 s, so decision 8 put the
square back. Found: the Mallet's `flatten` is a *Multiply* wired to nothing, pinned by name in `shipped-dormancy.test.ts`; left.

Step 10, the demo project: built with the builder in `src/core/examples/demo-project.ts`, bit for bit the same renders, with fixed ids
where each call made new ones. `project` no longer exports it (a re-export made a loop between the two modules, which threw when an
example was imported first); `tests/architecture.test.ts` holds that. Left: its track ids `bass` and `pad` are also the examples',
so the patcher's pan and zoom, kept by track id, may carry over from one project to the next (read in the code, not tried).

Against the check: no old structure is left without a name and a reason (decisions row 409); 26 of 61 renders moved, 26 the same
by the measures, 0 open, 0 different; off the shipped settings the highest keys of two patches and two knobs turned live differ,
kept by the coordinator and told to the owner
([the list](../measurements/engine-pi-i6/steps-7-to-10-moved-renders.md)); no scene costs more
([the CPU](../measurements/engine-pi-i6/README.md)). The step texts did not name two more fixtures the rebuild moves: `shipped-channels.json`
(24 graphs) and the pins of `wire-signatures.test.ts`; `shipped-signatures-v3.json` stays as the bump's proof and the
127 of 272 signatures that moved are in `shipped-signatures-i6-content.json`. New: `compare-hearing.ts`. `resOfQ` is gone.
Gate before the retake: typecheck clean; 8580 unit tests, the 26 moved renders failing on their bytes alone; the preset gate
50; smoke 286; 192 doc files resolve. The audio specs did not run: no engine, DSP, instrument or audio code changed. Commit: `975494b`; the reference set
retaken at it, in the commit after.
