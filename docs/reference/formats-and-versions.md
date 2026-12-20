# Formats and versions

Every versioned thing SFX Lab writes, its current version, where the constant lives and what each bump added. When a
version changes, update this table in the same commit. How saving and loading work is in
[architecture/persistence.md](../architecture/persistence.md).

## Current versions

| What | Version | Constant | Where it's kept |
|---|---:|---|---|
| Project file (`.sfxlab.json`, and the project inside a `.sfxlab` package) | **16** | `CURRENT_VERSION` in `core/persistence/format.ts` | `localStorage` `sfxlab:project`, export files |
| Library bundle manifest (`.sfxlib`) | **3** | `LIBRARY_BUNDLE_VERSION` in `core/library/bundle.ts` | export files ([format](library-bundle.md)) |
| Library catalog | **3** | `LIBRARY_CATALOG_VERSION` in `core/library/types.ts` | IndexedDB, and inside bundles |
| Library IndexedDB database | **3** | `LIBRARY_DATABASE_VERSION` in `storage/library-database.ts` | IndexedDB (samples, catalog, edit log) |
| Workbench layout | **2** | `LAYOUT_VERSION` in `ui/layout/layout-storage.ts` | `localStorage` `sfxlab:layout`, `sfxlab:layouts` |
| Keybinding overrides | **1** | in `ui/commands/` | `localStorage` `sfxlab:keybindings` |

Older application builds reject files whose version is newer than theirs. A project file is never written in an older
version. This build reads project files of its own version only (v16), in one shape: a shape written under v16 before
its final one has no reader of its own, and goes as an unknown field or a value of the wrong kind goes. A file below
it is refused with a message naming its version and the demo release, the last build that reads it (ADR-0002). An
autosave below it is moved to `sfxlab:corrupt` and reported, and an import reports the message. The library catalog
and bundle read their own version only (3), and neither is converted: a stored catalog below it is set aside under
`catalog/pre-v3` and the Library starts with the Factory, and a bundle below it is refused on import with "The bundle was
saved by an older version of SFX Lab (bundle format v*n*); this version reads v3 only." (`olderBundleMessage` in
`storage/library-transfer.ts`).

## Project format history

There is no migration chain: v1 to v15 and their fixtures were deleted with the bump to v16 (ADR-0002 rule 3; git
keeps them). The fixtures in `core/persistence/fixtures/` are saved at the current version, named by what they hold
(`v16-presets`, `v16-track-groups`, ..., and `v16-final`, which holds the fields the others lack), in the shape the
writer writes: each reads with no warning and writes back byte for byte (`fixtures.test.ts`).
`scripts/resave-fixtures.ts` saves them again at the current version when what the writer writes changes on purpose;
at a bump the reader refuses the old files, so the fixtures are made again as that bump's plan says (ADR-0002 rule 3).

| Version | Added |
|---:|---|
| 1 | First versioned format |
| 2 | Per-instance control values |
| 3 | MIDI mappings |
| 4 | Clip automation |
| 5 | Return and master automation slots |
| 6 | Snapshots and presets |
| 7 | Library origins |
| 8 | Optional delay `division` |
| 9 | Locale-independent structural signatures (UTF-16 code-unit order) |
| 10 | Track groups, hidden tracks; later, without a bump: group buses, group mute and solo, pins |
| 11 | A sample's `origin`, `markers` and `regions` (stereo samples, wave editor) |
| 12 | A sample's `loop` (what a sampler in *loop* mode repeats) and `lineage` (the original's facts and each in-place edit's position map, for *Revert to original*) |
| 13 | The arrangement's `arrangementMarkers` and `arrangementLoop` (the loop brace, and whether playback repeats it); later, without a bump: a library origin's `owner` and `link` (node and module maps and a shape hash, bounded by `LINK_LIMITS` in `core/library/types.ts`: 2048 node pairs, 128 module pairs, 16 384 pairs in a file) |
| 14 | The arrangement's `arrangementAutomation`: automation lanes on the timeline, one entry per owner (a track, a return, the master or a group with a bus), in beats from the song's start up to `MAX_TIMELINE_BEATS`, with `open` (the lanes twisty, a view field). A region's own lanes are now checked against its track |
| 15 | Pitch bend, pressure and CC as lane targets (`{ kind: 'expression', owner, control, cc? }`) on an instrument track, in clip, region and timeline lanes; a CC 0 to 119 but not 64. A library clip's portable lanes may hold them too, with the catalog and bundle still at version 2 (a build before v15 refuses such an item) |
| 16 | The engine PI's one bump (ADR-0002). Four outputs are renamed to `out` (ADR-0003 rule 3): `midiCC.value`, `geiger.click`, `xyPad.x` and the pitch detector's `frequency`, so a saved wire from one of the old names is not read. The reader accepts v16 only: a file below it is refused, not migrated, with "The file was saved by an older version of SFX Lab (format v*n*); this version reads v16 only. The demo release is the last build that reads it." The shape of a file is otherwise v15's; later steps of the PI add to it under this version: a wire may carry `role: 'route'`, a `depth` from -1 to 1 and a `polarity` (`unipolar` or `bipolar`), the sanitizer dropping a route that cannot be one (a route into anything but a parameter socket that takes it, a `bindingsOnly` parameter or a note graph) and a wire with any other `role`, like a wire to an unknown port; a binding keeps neither `depth` nor `polarity`; a route with a polarity that is not `unipolar` or `bipolar` loses it, with a warning. A module definition is domain-free and keeps its routes; a note graph reads them as no wire. A library entry with a wire from a renamed output is refused on export and on import (`validateLibraryCatalog` throws "Invalid library record: …: dropped N invalid connection(s)"). Inserting an entry already in the catalog carries the wire verbatim into the track graph and the project's asset revision, and the next load of the project drops it with a warning ("dropped N invalid connection(s)"); catalog 3 sets older catalogs aside. A node may carry `channels`, its channel override, a whole count from 1 to 16 (dropped otherwise, and on a node whose definition fixes every port), in place of `stereo`. A `stereo` key is not read: it is dropped, silently, as any field a node does not have. The library's signatures hold the override under its own key from catalog and bundle 3. A track, a return and a group's bus may carry `layout` (`mono` or `stereo`, the width of its insert graph, its *Track out* and its strip; ADR-0006 rule 5), written only when `mono` (`stereo` is the default), and any other value dropped with a warning; the project's `outputLayout` is sanitized to `stereo`, the only one in the PI, and never written (any other value is dropped with a warning). An instrument track's `voices` is an object, `VoiceSettings` (`count` 1 to 32, `mode`, `priority`, `glide` and `unison`; `core/project/voice-settings.ts`), on the track and in an instrument preset, library item and bundle payload; a field out of range is clamped, one of the wrong kind or missing takes its default, and the count is lowered to keep count times lanes within 128. A `voices` that is not an object, a number among them, takes the default settings, silently. The signature holds the count alone at one lane and `[count, lanes]` otherwise, so the settings that are values never refuse a recall. A project may carry `tunings`, the tuning files it holds (`{ id, name, scl, kbm? }`, at most 64, each text at most 65536 characters, at most 1024 degrees), and `tuning`, its tuning choice, and an instrument track may carry `tuning`, which overrides it: a choice is `{ kind: '12tet', a4 }` with `a4` from 400 to 480 Hz or `{ kind: 'scala', tuningId }` naming one of the project's files. All three are optional and written only when set; absent means 12-TET at 440 Hz for the project and the project's tuning for a track. A file that does not parse, an entry with no usable id, an invalid choice or one naming a file the project does not hold is dropped with a warning (`persistence/sanitize-tunings.ts`). These are read under v16 with no bump: a file without them loads as it did, silently. A project may carry `quality` (`draft`, `normal` or `high`; ADR-0011 rule 3), written only when set, absent meaning `normal`; any other value is dropped with a warning (`persistence/sanitize-quality.ts`), and a file without it loads as it did, silently. Parameters are saved by id, so a node's new parameters read their defaults from a file without them: the oscillator's `width`, `phase`, `retrigger` and `lofi`, the filter's `drive`, the envelope's `delay`, `hold`, three curves, `loop` and `velocity`, the LFO's `phase`, `fade`, `retrigger`, `seed` and `voices`, the comb's `position`, each neutral at its default. Two ids and a unit changed with no migration (ADR-0002): the filter's `resonance` (a Q) is `res` (0 to 1, Q `0.5 / (1 − res)`), so a saved `resonance` is dropped and `res` takes its default, and a wire into `param:resonance` is dropped as one to an unknown port; the oscillator's option 2 of `waveform` is *pulse* where it was *square*, at the same index; and its `fm` input is a share of the frequency the pitch makes, not Hz, so a saved patch that fed it Hz plays another sound. The delay's and the ping-pong's `1 bar`, `2 bars` and `4 bars` read `1/1`, `2/1` and `4/1`, their indices unchanged. A node's or a module use's switch is stored as `params.active` (0 or 1) once it is set and never filled: absent is on, so a file, a library record and a signature from before it stay valid. `whenInactive: 'bypass'` (absent is off) is a field of a node or a use, kept where the shape has a switch; it is structure, signed under its own key from catalog and bundle 3. A node's `bypassed` is no longer read: the sanitizer drops it. A module definition may carry `bypass`, a list of `{ input, output }` pairs of ports of one transport (a pair that is not an input and an output of the module, or repeats one, is dropped; absent means the default pair, if the module has one), and the signatures hold it only where it is present. These are read under v16 with no bump |

## Library catalog and bundle history

The catalog (`LIBRARY_CATALOG_VERSION`) and the bundle (`LIBRARY_BUNDLE_VERSION`) change together. Neither has a migration:
a stored catalog below the current version is set aside under a backup key (below) and the Library starts with the Factory;
a bundle below it is refused on import with a message that names its version (ADR-0002 rule 3).

| Version | Added |
|---:|---|
| 1 | First versioned catalog and `.sfxlib` bundle |
| 2 | Locale-independent structural signatures (UTF-16 code-unit order), with project v9 |
| 3 | The engine PI's bump. A node's channel override (`channels`) and its `whenInactive` are signed under their own keys, where they are set, in place of `stereo` and `bypassed`; an XY pad's configuration is signed (its type is `xyPad`), so two graphs that differ only in a channel count, in what a part does when switched off or in a pad's range sign differently; a lane's graph signature holds a node as `[type, channels, whenInactive, config]`. A preset item may name a revision of its own, of its sound's signature, holding the voice settings and depths it was saved with. Below it: a stored catalog is set aside under `catalog/pre-v3`, a bundle refused |

Fields added without a bump (as in v10) are dropped silently by builds that predate them. Use that only when the
file is never worse for losing the field; otherwise bump.

## Backups written during migrations

| Key | Written when | Contains |
|---|---|---|
| `localStorage` `sfxlab:backup` | Replacing the project (import, new, example) | The previous project, for *File → Restore previous* |
| IndexedDB `catalog/pre-v3` | Reading a stored library catalog at version 1 or 2 | The catalog as it was stored |
| IndexedDB `catalog/pre-signature-v2` | Converting a v1 library catalog (builds before catalog 3; left where it is) | The original catalog |

Do not clear site storage to recover from a bad upgrade: it deletes the sample bytes too. Rollback steps are in
[architecture/persistence.md](../architecture/persistence.md#signature-canonicalization-and-the-v9-transition).

## Other `localStorage` keys

These are per-browser preferences, not versioned. Each read must tolerate a missing or malformed value.

`sfxlab:main-view`, `sfxlab:editor-height`, `sfxlab:arrangement-zoom`, `sfxlab:welcomed`, `sfxlab:groove`,
`sfxlab:pitch-unit` and `sfxlab:phase-unit` (how a pitch and a phase parameter are shown), `sfxlab:roll-*` (zoom, velocity, grid, follow, audition), `sfxlab:wave-*` (ruler, ruler-tempo, loop, fade-curve,
crossfade, edit-settings, edit-copies, snap, second-pane, lanes, spectrum), `sfxlab:corrupt` (a project that failed to load, kept for recovery),
`sfxlab:probe` (storage availability check).

## Harness files

Written by the engine harness, not by the app, and read only by it ([verification](../dev/verification.md#golden-renders)).
Neither is migrated: a change of shape bumps the version and the references are rendered again.

| What | Version | Where it's checked | Where it's kept |
|---|---:|---|---|
| Reference manifest (`references.json`) | **1** | `readManifest` in `tests/harness/references.ts` | the folder `MEASUREMENTS_CAMPAIGN` names in `tests/harness/references.ts` (`docs/measurements/engine-pi-i5/`) |
| Fingerprint envelope (`fingerprints/<id>.json`: 28 bands, 4096 window, 2048 hop, base64 Int16 in tenths of a dB) | **1** | `fingerprintFromJson` in `tests/harness/references.ts` | `fingerprints/` beside the manifest |

## Size limits

| Limit | Value | Where |
|---|---|---|
| Imported sample | 120 s / 32 MB | sample import |
| Sample entry in a `.sfxlab` package or `.sfxlib` bundle | 64 MiB | package and bundle readers |
| Bundle file / expanded | 128 MiB / 256 MiB | [library-bundle.md](library-bundle.md#budgets-and-archive-checks) |
| Decoded audio kept for undo | 128 MB on the main thread, 128 MB in the engine | `app/sample-budgets.ts` |
| Tracks, groups, pins, scenes, samples, modules, notes per clip | see `LIMITS` | `core/persistence/format.ts` |
| Arrangement markers / the shortest loop | 256 / 1 beat | `MAX_ARRANGEMENT_MARKERS`, `MIN_LOOP_BEATS` in `core/project/arrangement-marks.ts` |
| Voices a track / copies of its voice stage (voices times lanes) | 32 / 128 | `MAX_VOICES`, `MAX_VOICE_COPIES` in `core/project/voice-settings.ts` |
| A graph build's budget per quantum, in units of a light node's place | 48 (a typical slice about 0.1 ms; calibrated to a p99 of 0.3 ms on the flagship, which reads about 0.19; on the shipped content the p99 is about 0.6 ms, accepted for now, BACKLOG X31) | `BUILD_UNITS_PER_BLOCK` in `core/engine/graph-builds.ts`; a node declares its own through `buildUnits` |
| The install's duck and input fades | 5 ms down, 5 ms up | `INSTALL_FADE_SECONDS` in `core/instrument/stage-build.ts`, `DUCK_SECONDS` in `core/engine/duck.ts` |
| A switch's fade (a raised cosine) | 5 ms; a node may declare 0 to 20 ms (`fadeMs`); the routing nodes' `fade` parameter 0 to 100 ms, 5 by default | `SWITCH_FADE_MS` in `core/instrument/stage-build.ts`; `ROUTING_FADE_MS`, `MAX_ROUTING_FADE_MS` in `core/dsp/nodes/routing.ts` |
| The routing nodes' ports; how long a choice must hold before it stops reporting every wired port live | 8 inputs or outputs; 50 ms | `ROUTING_PORTS`, `HOLD_SECONDS` in `core/dsp/nodes/routing.ts` |
| Sleep: an entry is quiet below; a node stops only if its output is under; no declared tail is longer than | −100 dBFS (1e-5); −80 dBFS (1e-4); 30 s | `QUIET_LEVEL` and `STOP_LEVEL` in `core/instrument/silence.ts`; `TAIL_LEVEL`, `MAX_TAIL_SECONDS` in `core/dsp/nodes/tail.ts` |
| Spare voices a pool keeps for a steal's fade | 4, on top of the count (so up to four steals in one chord fade) | `SPARE_VOICES` in `core/instrument/voice-pool.ts` |
| A stolen voice's fade (a straight line) | 3 ms | `FADE_SECONDS` in `core/instrument/voice.ts` |
| The fade of a track that stops or starts being heard (a mute, a solo, a blocked send), a raised cosine | 5 ms | `MIX_FADE_SECONDS` in `core/engine/mix-fade.ts` (the install's `INSTALL_FADE_SECONDS`) |
| An LFO's restart under a fade: the crossfade from the frame before | 5 ms, a raised cosine | `CARRY_SECONDS` in `core/dsp/nodes/lfo.node.ts` |
| Glides on three one-poles in a row, 99% of the way in | the comb's period 7.6 ms; the reverb's predelay 0.1 s | `GLIDE_SECONDS` in `core/dsp/nodes/comb.node.ts` and `core/dsp/nodes/reverb.node.ts` |
| The factor a node runs at, by the sound quality (`Project.quality`, absent is `normal`) | a declared 1, 2 or 4 (`NodeDefinition.oversampling`); 1 under `draft`, the declared one under `normal`, twice it under `high`, at most 4; 1 at every quality for a node that declares none | `oversamplingFactor` in `core/dsp/types.ts` |
| The filter's `res`: Q, the bound, the top for the other modes | Q `0.5 / (1 − res)`; the loop is bounded over 0.95 (Q 10); the notch, peak, all-pass and shelves stop at 0.99 (Q 50) | `RES_BOUND`, `K_BOUND`, `RES_TOP` in `core/dsp/nodes/filter.node.ts` |
| The filter's drive: the gain into the curve | g = 2^(6·drive) − 1 (+36 dB at 1) | `DRIVE_OCTAVES` in `core/dsp/nodes/filter.node.ts` |
| A feedback state set to 0 under | 1e-20 (the follower, the level meter and the compressor 1e-300, *Geiger* 1e-46) | `TINY` in `core/dsp/nodes/guard.ts` (`flushTiny`), and in each node that flushes its own state; `FLUSH_BELOW` in `core/dsp/nodes/reverb-tank.ts` |
| The edge correction's top-end taps; ADAA's smallest step before the midpoint rule | c = 0.22 in (−c, 1 + 2c, −c); 1e-5 | `TOP_BOOST` in `core/dsp/aa/blep.ts`; `ADAA_EPSILON` in `core/dsp/aa/adaa.ts` |
| The worklet's first callback: a limit read by hand against a report's `callback.first`; the trace's check does not read it (the report carries `firstCallbackBaselineMs`, the accepted 3.265 ms cap) | 2.127 ms | [baselines](baselines.md#engine-pi-i4a) (BACKLOG P7) |
