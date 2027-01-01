/**
 * The preset signatures (`assetSignature`, hashed with `stableHash64`) of the frozen route-free graphs in
 * `src/core/library/fixtures/route-free-graphs.json`, worked out by the code at <commit>, read through `git archive`: the values
 * `wire-signatures.test.ts` pins. Taken at `747cd63`, the commit before I2 step 2 (`f75fbd2`) gave a wire its route fields, so the
 * test holds that a graph without routes signs as it did before routes existed.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/pin-route-free-signatures.ts [<commit>]
 *
 * Without <commit>, the code as it is. Its `src/core` is extracted once into `$TMPDIR/sfx-signatures-<commit>/`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const commit = process.argv[2]
const source = (() => {
  if (!commit) return join(process.cwd(), 'src/core')
  const root = join(process.env.TMPDIR ?? tmpdir(), `sfx-signatures-${commit}`)
  if (!existsSync(join(root, 'src/core/index.ts'))) {
    mkdirSync(root, { recursive: true })
    execFileSync('tar', ['-x', '-C', root], { input: execFileSync('git', ['archive', commit, 'src/core'], { maxBuffer: 1 << 30 }) })
  }
  return join(root, 'src/core')
})()
const { assetSignature } = await import(pathToFileURL(join(source, 'preset/assets.ts')).href)
const { stableHash64 } = await import(pathToFileURL(join(source, 'library/link.ts')).href)
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'src/core/library/fixtures/route-free-graphs.json'), 'utf8')) as Record<string, { kind: string; graph: unknown }>
for (const [name, { kind, graph }] of Object.entries(fixture)) {
  console.log(`${name}: ${stableHash64(assetSignature({ kind, graph, modules: [], sampleIds: [] }))}`)
}
