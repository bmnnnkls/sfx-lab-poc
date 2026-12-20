/**
 * Makes the stored library catalog and the bundle manifest at version 2 that `src/storage` tests read
 * (`src/storage/fixtures/catalog-v2-main.json`, `bundle-v2-main.json`), with the code of the build on `main` at <commit>
 * (default `534bcfa`, the merge of PR #10 and the last on `main` before catalog and bundle 3), read through
 * `git archive`: the default project's instrument with a preset and its master's effects, saved to a folder, and that
 * folder as an export selects it. The bundle is the manifest `exportLibraryBundle` would zip (no samples), so a test
 * zips it.
 *
 * Beside them, `project-v15-main.json`: the text that build's autosave keeps under `sfxlab:project` for the same project,
 * renamed *Main visitor* (`serializeProject` with no spacing, as `ProjectStorage` writes it), with no newline at its end, so
 * a test can store it as it is. The visitor spec seeds a browser with it and the catalog.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/make-v2-library-fixtures.ts [<commit>]
 *
 * Its `src/core` is extracted once into `$TMPDIR/sfx-library-v2-<commit>/`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const commit = process.argv[2] ?? '534bcfa'
const root = join(process.env.TMPDIR ?? tmpdir(), `sfx-library-v2-${commit}`)
if (!existsSync(join(root, 'src/core/index.ts'))) {
  mkdirSync(root, { recursive: true })
  execFileSync('tar', ['-x', '-C', root], { input: execFileSync('git', ['archive', commit, 'src/core'], { maxBuffer: 1 << 30 }) })
}
const core = await import(pathToFileURL(join(root, 'src/core/index.ts')).href)
// The ids `createId` makes come from `Math.random`: a seeded one, so the files are the same on every run.
let state = 0x2545f491
Math.random = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state / 2 ** 32
}
let project = core.createEmptyProject()
const scope = { owner: { kind: 'track', trackId: project.tracks[0].id }, domain: 'patch' }
project = core.saveProjectPreset(project, scope, 'Main preset')
let catalog = core.saveLibraryFolder(core.emptyLibrary(), 'Main', null, 'main-folder')
catalog = core.captureLibraryAsset(catalog, project, scope, 'Main synth', 'main-folder')
catalog = core.captureLibraryAsset(catalog, project, { owner: { kind: 'master' }, domain: 'fx' }, 'Main master', 'main-folder')
const stored = core.serializeProject(core.setProjectName(project, 'Main visitor'))
const manifest = { format: 'sfx-lab-library', version: core.LIBRARY_BUNDLE_VERSION, name: 'Main', partial: false, missing: [], catalog: core.selectLibraryBundle(catalog, { folderIds: ['main-folder'] }) }
if (catalog.version !== 2 || manifest.version !== 2) throw new Error(`${commit} writes catalog ${catalog.version} and bundle ${manifest.version}, not 2`)
const storedVersion = JSON.parse(stored).version
if (storedVersion !== 15 || !core.parseProject(stored).ok) throw new Error(`${commit} writes project v${storedVersion}, not a v15 it reads back`)
const folder = join(process.cwd(), 'src/storage/fixtures')
writeFileSync(join(folder, 'catalog-v2-main.json'), `${JSON.stringify(catalog, null, 1)}\n`)
writeFileSync(join(folder, 'bundle-v2-main.json'), `${core.canonicalRecord(manifest)}\n`)
writeFileSync(join(folder, 'project-v15-main.json'), stored)
console.log(`${commit}: catalog v${catalog.version} (${catalog.revisions.length} revisions, ${catalog.items.length} items), bundle v${manifest.version}, project v${storedVersion} (${stored.length} characters)`)
