/**
 * Renders the reference set of ADR-0012 rules 6-8 at the current commit (the set itself is `referenceRenders()` in
 * tests/harness/references.ts), and checks a set already rendered.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts [--verify] [--allow-dirty]
 *
 * Without flags it writes, for every render:
 *   * the WAV (32-bit float) to `$SFX_RENDERS_DIR/<commit>/<id>.wav` (default `renders/` in the repository, gitignored), outside git;
 *   * its fingerprint to `MEASUREMENTS_CAMPAIGN`/fingerprints/<id>.json (docs/measurements/engine-pi-i3a/);
 * and the manifest `MEASUREMENTS_CAMPAIGN`/references.json (commit, options, frames, peak, sha256 of the WAV bytes,
 * fingerprint path and `stochastic` per render, and what the set leaves out). It then prints the count, the bytes written,
 * the time and any render that is not finite or not audible; such a render makes the exit code 1, and then the manifest and the
 * fingerprints are not written (the WAVs, outside git, are), so a committed set stays as it was. After a good run, the
 * fingerprint files of ids that are no longer in the set are removed (WAVs of older commits stay).
 *
 * It refuses to run on a dirty tree, so the commit in the manifest is true. Only this script's own outputs do not count:
 * references.json, fingerprints/, the campaign's README and changed-renders.md. `--allow-dirty` is for trying it out: the WAVs go to `<commit>-dirty/`, so a
 * set rendered at the clean commit is not overwritten, and the manifest says `"dirty": true` and records that folder as its commit.
 *
 * `--verify` writes nothing: it renders the whole set again with the code as it is and compares every sha256 with the manifest
 * (and with the WAV in the renders folder, when it is there). Exit code 1 when any differs or the set and the manifest list
 * different renders. At the commit the manifest names, a second render reproduces every hash (ADR-0012 rule 6); at another it
 * says whether the engine's output has changed since.
 *
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { mkdirSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fingerprint, isAudible } from '../../tests/harness/golden.ts'
import { readEnvironment } from '../../tests/harness/environment.ts'
import {
  type Manifest,
  type ManifestEntry,
  MEASUREMENTS_CAMPAIGN,
  MEASUREMENTS_DIR,
  fingerprintPath,
  fingerprintToJson,
  manifestEntry,
  readManifest,
  readWav,
  referenceRenders,
  renderReference,
  rendersDir,
  sha256,
  skippedReferences,
  wavBytes,
  wavPath,
  writeManifest,
  writeWav,
} from '../../tests/harness/references.ts'

const usage = 'usage: render-references.ts [--verify] [--allow-dirty]'
const flags = process.argv.slice(2)
const unknown = flags.filter((flag) => flag !== '--verify' && flag !== '--allow-dirty')
if (unknown.length > 0) {
  console.error(`unknown argument ${unknown.join(' ')}\n${usage}`)
  process.exit(2)
}
const verify = flags.includes('--verify')
const allowDirty = flags.includes('--allow-dirty')

const environment = readEnvironment(48000, 128)
/** What the render writes, and the README and the list of changed renders: not code that could change a render. Anything else under the folder (the other measurements, a rename) counts. */
const campaign = MEASUREMENTS_CAMPAIGN
const ownOutput = (path: string): boolean =>
  path === `${campaign}/references.json` || path === `${campaign}/README.md` || path === `${campaign}/changed-renders.md` || path.startsWith(`${campaign}/fingerprints/`)
const outside = (environment.dirtyFiles ?? []).filter((line) => !ownOutput(line.slice(3)))
const dirty = environment.dirtyFiles === null || outside.length > 0

if (!verify && dirty && !allowDirty) {
  console.error(
    environment.dirtyFiles === null
      ? 'git could not say whether the tree is clean; the commit in the manifest would not be known to be true. Use --allow-dirty to try it out.'
      : `The tree is dirty, so the manifest's commit would not be true:\n${outside.join('\n')}\nCommit first, or use --allow-dirty to try it out.`,
  )
  process.exit(2)
}

const seconds = (since: number): string => `${((performance.now() - since) / 1000).toFixed(1)} s`
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`

const specs = referenceRenders()

// ---- --verify

if (verify) {
  const manifest = readManifest()
  if (manifest === null) {
    console.error(`No manifest at ${join(MEASUREMENTS_DIR, 'references.json')}: render the set first.`)
    process.exit(2)
  }
  const started = performance.now()
  const problems: string[] = []
  const entries = new Map<string, ManifestEntry>(manifest.renders.map((entry) => [entry.id, entry]))
  const fresh = new Set(specs.map((render) => render.id))
  for (const id of entries.keys()) if (!fresh.has(id)) problems.push(`${id}: in the manifest, not in the set`)
  let matches = 0
  let wavsChecked = 0
  for (const render of specs) {
    const entry = entries.get(render.id)
    if (!entry) {
      problems.push(`${render.id}: in the set, not in the manifest`)
      continue
    }
    const bytes = wavBytes(renderReference(render))
    const hash = sha256(bytes)
    if (hash === entry.sha256) matches++
    else problems.push(`${render.id}: sha256 ${hash.slice(0, 12)} now, ${entry.sha256.slice(0, 12)} in the manifest (${bytes.length} bytes now)`)
    const stored = readWav(wavPath(manifest.commit, render.id))
    if (stored) {
      wavsChecked++
      if (sha256(stored) !== entry.sha256) problems.push(`${render.id}: the WAV in the renders folder is not the one the manifest records`)
    }
  }
  const head = environment.commit
  console.log(`Verified ${specs.length} renders in ${seconds(started)} against the manifest of ${manifest.commit}${manifest.dirty ? ' (rendered from a dirty tree)' : ''}.`)
  console.log(`HEAD is ${head}${dirty ? ' (tree dirty)' : ''}; ${head === manifest.commit.replace(/-dirty$/, '') ? 'the commit of the manifest' : 'not the commit of the manifest'}.`)
  console.log(`${matches} of ${specs.length} hashes match; ${wavsChecked} WAVs in ${join(rendersDir(), manifest.commit)} also checked.`)
  if (problems.length > 0) {
    console.error(`${problems.length} mismatch${problems.length === 1 ? '' : 'es'}:\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log('0 mismatches.')
  process.exit(0)
}

// ---- Render

const commit = dirty ? `${environment.commit}-dirty` : environment.commit
const started = performance.now()
const entries: ManifestEntry[] = []
const faults: string[] = []
const prints: { id: string; json: string }[] = []
let wavTotal = 0
let printTotal = 0

for (const [index, render] of specs.entries()) {
  const at = performance.now()
  const result = renderReference(render)
  const bytes = wavBytes(result)
  const print = fingerprint([result.left, result.right], result.sampleRate)
  const entry = manifestEntry(render, result, bytes)
  writeWav(wavPath(commit, render.id), bytes)
  const json = fingerprintToJson(print)
  prints.push({ id: render.id, json })
  entries.push(entry)
  wavTotal += bytes.length
  printTotal += Buffer.byteLength(json)
  if (print.nonFinite) faults.push(`${render.id}: not finite (channel ${print.nonFinite.channel}, frame ${print.nonFinite.frame})`)
  else if (!isAudible(print)) faults.push(`${render.id}: silent (peak ${entry.peakDb.toFixed(1)} dBFS, no band above -80 dBFS)`)
  console.log(`${String(index + 1).padStart(2)}/${specs.length} ${render.id} ${entry.frames} frames, peak ${entry.peakDb.toFixed(1)} dBFS${render.stochastic ? ', stochastic' : ''} (${seconds(at)})`)
}

// A set with a fault is not written: the manifest and fingerprints in git stay as they were.
if (faults.length > 0) {
  console.error(`${faults.length} render${faults.length === 1 ? ' is' : 's are'} not finite or not audible; the manifest and the fingerprints were not written:\n${faults.join('\n')}`)
  process.exit(1)
}

const fingerprintsDir = join(MEASUREMENTS_DIR, 'fingerprints')
for (const { id, json } of prints) {
  const file = join(MEASUREMENTS_DIR, fingerprintPath(id))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, json)
}
const manifest: Manifest = { version: 1, commit, ...(dirty ? { dirty: true as const } : {}), renders: entries, skipped: skippedReferences() }
writeManifest(manifest)

// A fingerprint file of a render the set no longer has would sit in git as if it were a reference.
const current = new Set(entries.map((entry) => join(MEASUREMENTS_DIR, entry.fingerprint)))
const removed: string[] = []
const sweep = (dir: string): void => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    if (item.isDirectory()) {
      sweep(path)
      if (readdirSync(path).length === 0) rmdirSync(path)
    } else if (item.name.endsWith('.json') && !current.has(path)) {
      rmSync(path)
      removed.push(relative(MEASUREMENTS_DIR, path))
    }
  }
}
sweep(fingerprintsDir)

console.log('')
console.log(`Rendered ${entries.length} references at ${commit}${dirty ? ' (dirty tree)' : ''} in ${seconds(started)}; ${manifest.skipped.length} left out.`)
console.log(`WAVs: ${megabytes(wavTotal)} (${wavTotal} bytes) in ${join(rendersDir(), commit)}`)
console.log(`Fingerprints: ${megabytes(printTotal)} (${printTotal} bytes) in ${fingerprintsDir}`)
console.log(`Manifest: ${join(MEASUREMENTS_DIR, 'references.json')} (${statSync(join(MEASUREMENTS_DIR, 'references.json')).size} bytes)`)
console.log(removed.length > 0 ? `Removed ${removed.length} stale fingerprint file${removed.length === 1 ? '' : 's'}:\n${removed.join('\n')}` : 'No stale fingerprint files.')
console.log('Every render is finite and audible.')
