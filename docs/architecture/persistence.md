# Undo, saving and file formats

History, autosave, import and export, and the signature canonicalization behind project v9 and later. Version numbers are listed in [formats and versions](../reference/formats-and-versions.md).

## Undo / redo

* `core/history` is a generic, pure `History<T>` (`past` / `present` / `future`). The project store holds a
  `History<Project>`; `project` is always `history.present`. Snapshots are immutable, so unchanged tracks, clips
  and patches are shared between entries and keeping 200 steps is cheap.
* **Every document edit is undoable**, including replacing the whole project (import / new / demo / restore).
  The startup load is not (`resetProject`), so a fresh session starts with an empty history. Selection, transport
  and the playhead are not part of history. **View fields** are saved but not undone: a group's `collapsed`, a track's
  `hidden`, the pins, the arrangement loop's `enabled` and a timeline lanes entry's `open`. The store writes them with `editView`, and `withViewOf` gives
  a project that undo or redo brings back what shows now.
* **Drags are one step.** Continuous edits pass a merge key (`param:<track>:<node>:<param>`, `move:<track>:<node>`,
  `volume:<track>`, `tempo`, `name`); consecutive edits with the same key within 800 ms collapse into a single
  entry. Discrete actions (add node, connect, toggle note, add track…) pass no key, so each is its own step.
  An undo or redo always ends the merge, so the next edit starts a new step.
* **Nothing else needs to know.** Undo/redo just changes `project`, so `diffProject` updates the engine (param
  changes become `setParam`, structural ones rebuild the voice) and autosave stores the undone state. History
  itself is not saved: it is empty after a reload.
* UI: ↶ ↷ buttons in the transport bar and `Ctrl/⌘+Z`, `Ctrl/⌘+Shift+Z`, `Ctrl/⌘+Y` (ignored inside text fields,
  which keep the browser's own undo).
* **To make a new continuous control undoable as one step**, pass a stable merge key to its store action.
* **Sample bytes are not in history** (round 11b). An edit in place stores a new file before the project names it, and
  files are only added, never changed, so undo needs nothing but the old `SampleInfo`: its bytes are still stored. Two
  caches make undo and redo of an edit (or of *Remove*) instant, each within a budget in `app/sample-budgets.ts`:
  * **the working copies** (`app/working-copies.ts`): recent decoded working copies the Wave editor let go of, least
    recently used out first past `WORKING_COPY_CACHE_BYTES` (128 MB). Opening a sample and an edit's read look there
    before decoding;
  * **engine keep-alive** (`keepAlive` in `app/sample-library.ts`): a sample the present project doesn't use stays in the
    engine while any history entry (`past`, `present`, `future`) names it, so undo plays it at once; the first to leave
    goes first once such audio passes `ENGINE_KEEP_ALIVE_BYTES` (128 MB); one no entry names gets `sample/remove` at
    once. It runs on every history change (a commit can drop the redo future without touching the present's samples)
    and reads only the `samples` arrays, each once, since entries share them. Past the budget, undo reloads the sample
    from storage and its uses are silent for that moment.

## Saving, loading, import/export

* **One format, one gate.** Autosave, export and import all use `core/persistence`. Files are
  `{ "format": "sfx-lab-project", "version": N, "project": … }`. `parseProject(text)` is the *only* way
  untrusted text becomes a `Project`: it checks the envelope, refuses a version other than the current one with a clear
  message (a newer file: this build reads up to v16; an older one: it reads v16 only, and the demo release is the last
  build that reads it, ADR-0002), then **sanitizes** by rebuilding patches through
  the normal edit functions (`addNode`/`connect`). So unknown nodes, bad ports, cycles, out-of-range params and
  oversize inputs are dropped or clamped and reported as warnings, instead of crashing the audio worklet.
  It never throws.
* **To change the saved shape:** bump `CURRENT_VERSION` and record it in
  [formats and versions](../reference/formats-and-versions.md). There is no migration chain (v1 to v15 went with the
  bump to v16; git keeps it), so the fixtures in `persistence/fixtures/` are saved at the current version, in the shape
  the writer writes: each reads with no warning and writes back byte for byte (`fixtures.test.ts`).
  `scripts/resave-fixtures.ts` saves them again at the current version when what the writer writes changes on purpose;
  at a bump the reader refuses the old files, so the fixtures are made again as that bump's plan says (ADR-0002
  rule 3). A version is read in one shape: a shape written before it took its final one has no reader of its own and
  goes as an unknown field or a value of the wrong kind goes.
* **The arrangement's fields**, all optional: `arrangement` (regions, `sanitizeArrangement`), `arrangementMarkers` and
  `arrangementLoop` (v13, `sanitizeArrangementMarks`), `arrangementAutomation` (v14, `sanitizeTimelineAutomation`); see
  [the arrangement](clips-and-arrangement.md#the-arrangement-clips-on-a-timeline) and
  [timeline automation](control-and-automation.md#timeline-automation).
* **Voice settings and tuning**, optional under the current version (a field a file is never worse without needs no
  bump, ADR-0002 rule 2): an instrument track's `voices` is a `VoiceSettings` (`sanitizeVoiceSettings`; anything that
  is not an object, a plain number among them, takes the defaults); `Project.tunings` (at most 64 Scala files: `id`,
  `name`, `scl`, `kbm`), `Project.tuning` and `InstrumentTrack.tuning` (`12tet` at a reference pitch of 400 to 480 Hz,
  or a file the project holds; a track's absent choice is the project's, the project's 12-TET at 440). A choice the
  project can't honour, and a file that doesn't parse, are dropped with a warning (`sanitize-tunings.ts`); the setters
  in `tuning-edit.ts` refuse the same. See [voices](graphs-and-nodes.md#voices-the-pool-the-modes-glide-and-unison)
  and [tuning](graphs-and-nodes.md#tuning).
* **Lane targets:** since v15 a lane may name an instrument track's pitch bend, pressure or a CC
  (`targetOf(raw, { allowExpression: true })`, which MIDI mappings, saved values and presets don't pass); see
  [expression lanes](control-and-automation.md#expression-lanes-pitch-bend-pressure-and-cc).
* **Autosave:** `app/autosave.ts` subscribes to the project store; `storage/autosaver.ts` debounces (500 ms)
  and flushes on tab hide / `pagehide`. The header shows Saved / Saving… / Not saved.
* **Startup:** `app/services.ts` loads the saved project *before* the first render. With nothing saved, a first visit opens on
  the flagship example (`FLAGSHIP_EXAMPLE`) and a welcome toast says how to start; `?starter` in the address keeps the plain
  three-track starter instead (the browser checks in `docs/browser-checks` use it, since they were written against it). Unreadable data is
  copied to `sfxlab:corrupt` (never silently overwritten) and the starter is used, with a toast explaining why.
* **Replacing the project** (import / new / starter / example / restore) goes through one function in `app/project-files.ts`:
  it saves the outgoing project to a **one-slot backup**, stops the transport, resets selection, then swaps.
  *File → Restore previous* swaps back (and the slot then holds what you just left).
* If browser storage is unavailable (private mode), the app keeps working in memory and says so.
* **Files edits wrote are cleaned up** (round 11b, `app/sample-cleanup.ts`). The `sample-edits` store (`sfxlab` database
  version 3, `storage/sample-edit-log.ts`) notes the id and time of each file an in-place edit or a copy wrote. Once per
  start, `EDIT_CLEANUP_DELAY_MS` after it and when the browser is idle, and only with persistent storage and
  `EDIT_CLEANUP_ENABLED`, each noted file older than `EDIT_CLEANUP_AGE_MS` (a day) loses its bytes and its note unless
  something names it: the raw text of any project slot (`ProjectStorage.slotTexts`: current, backup, corrupt;
  a text search for the id, so an unreadable slot still protects its samples), the library's current catalog (not one
  set aside, below), or this tab's history. Imported files are never noted (importing bytes an edit wrote forgets the note), and bytes from
  a project package or a library bundle aren't noted, so neither is ever deleted. A second tab's undo of an edit older
  than a day can find its file gone; the sample then shows *audio missing*.
* Ids are random (`createId`), so ids from saved projects never collide with new ones.

## Signature canonicalization and the v9 transition

Automation planning snapshots entry overrides into reused storage before ticking a horizon. When a target first
acquires a curve later in that horizon, its prefix uses the value effective at entry. A queued launch can therefore
clear an override at its actual boundary without changing earlier samples. Curves remain alive across all audio
subruns. Regression tests cover mixer, graph, send, return/master and partitioned rendering.

AudioHost treats startup/preparation/resume or processor failure as terminal for that page. `start()` settles without
an unhandled rejection and `onFailure` publishes the error. Failed hosts stop queuing commands and close their context.
A persistent workspace alert instructs the user to save/export and reload; editing and persistence remain available.
There is no automatic reload or partial engine reconstruction after transferred sample buffers may have detached.

Structural signatures use explicit UTF-16 code-unit comparison rather than locale collation. Sample choices remain
outside structural identity. This canonicalization came with project envelope **v9** and library catalog and `.sfxlib`
manifest **v2**; catalog and bundle **3** sign a node's channel override and its `whenInactive` under their own keys and an
XY pad's configuration ([library and presets](library-and-presets.md#snapshots-asset-revisions-and-project-presets)).
`.sfxlab` packages contain the same project envelope. Previous application readers reject these newer enclosing versions.

Project v8→v9 retained the existing repair/sanitize contract and recomputed revision signatures from validated payloads.
Its migration, and the backup of the original envelope it made (localStorage `sfxlab:pre-signature-v9`), went with the
chain at v16: a stored project below v16 is refused when it loads and kept under `sfxlab:corrupt`. A project's revision
signatures are recomputed when it loads; a library link's `shape` is not (it is what the graph signed when it was
inserted), so a link saved before catalog 3 reads as rewired.

A library catalog or bundle below version 3 is not converted (ADR-0002 rule 3). A stored catalog at version 1 or 2 is put under
`catalog/pre-v3` and `catalog/current` replaced by an empty catalog in the same readwrite transaction, so the Library
starts with the Factory; failure aborts both writes, and sample bytes are untouched then. A `catalog/pre-signature-v2`,
which the v1 catalog's upgrade wrote, stays where it is. A set-aside catalog is kept as a record, not as a way back: no
reader opens it, and sample cleanup (above) reads only `catalog/current`, so a file an edit wrote that only a set-aside
catalog names loses its bytes at the first start after it is a day old. A bundle below version 3 is refused on import with "The bundle was
saved by an older version of SFX Lab (bundle format v*n*); this version reads v3 only."; one whose catalog is not at its
own version is refused too, and a newer one asks for an update. The strict bundle validator is deliberately not applied to
local catalogs, because local trash and retained dependencies are legal. Portable clip guards have no source graph, so
their bounded tuple structure and lane indexes are validated while retaining node order; they must already be canonical
(`canonicalPortableSignature`) and match the lane's indexed node type. Import never modifies the source file. Revision
IDs are not deduplicated merely because canonical signatures converge.

Recovery requires an original compatible project or library bundle, not just reverting the application. Before
intentionally rolling back, export current work, close other app tabs, and use the previous app with the old project
export or library bundle. A set-aside catalog restored by hand can name samples whose bytes cleanup has deleted, so it
is no substitute for a bundle exported before the update. Do not clear site storage: that deletes sample bytes as well.
No backup in the browser is a substitute for an external export, and browser eviction can remove them all.

The demo accepts the historical first-callback and no-lane overhead limitations recorded in
`docs/measurements/f1-fix`. No new capacity claim or C6 experiment is included in this stabilization.
