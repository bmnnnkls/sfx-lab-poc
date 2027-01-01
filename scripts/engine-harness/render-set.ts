/**
 * Renders the reference set with the code as it is into a folder of WAVs, and nothing else: no manifest, no fingerprints, so a
 * step that moves renders on purpose can list them (`compare-render-sets.ts <before> <folder>`) before the set is retaken at its
 * commit, on a dirty tree too, without touching the committed manifest (`render-references.ts --allow-dirty` rewrites it).
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-set.ts <folder>
 *
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { join } from 'node:path'
import { referenceRenders, renderReference, wavBytes, writeWav } from '../../tests/harness/references.ts'

const out = process.argv[2]
if (!out) {
  console.error('Usage: render-set.ts <folder>')
  process.exit(2)
}
const started = performance.now()
let count = 0
for (const render of referenceRenders()) {
  writeWav(join(out, `${render.id}.wav`), wavBytes(renderReference(render)))
  count++
}
console.log(`${count} renders to ${out} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
