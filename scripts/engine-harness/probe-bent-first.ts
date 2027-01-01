/**
 * The allocation probe's *bent* scene first in a fresh process, then *bent-still* and *routed*: the order in which the oscillator's
 * per-frame conversion (a moving pitch, `exp2`) is met before the probe's node rows have warmed the code it calls. Each row as
 * the probe measures it (`measureSceneAllocation`), and with `ALLOC_SITES=1` the sites of each window (V8's heap profiler).
 * I3b step 3 read 4994 B a block for *bent* first and 12187 for *routed* after it, where the oscillator's per-frame `exp2` boxed
 * a double a frame when it was not inlined; I3b step 5 converts in place (`exp2At`), and every moving pitch takes that path.
 *
 * Run: node --expose-gc --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/probe-bent-first.ts
 *
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { bentScene, bentStillScene, formatSites, measureSceneAllocation, routedScene, sampleSites } from '../../tests/harness/alloc.ts'

const sites = process.env.ALLOC_SITES === '1'
for (const scene of [bentScene(), bentStillScene(), routedScene()]) {
  const row = await measureSceneAllocation(scene)
  console.log(`${row.id.padEnd(24)} ${row.bytesPerBlock.toFixed(2)} B a block, collections ${row.collections}, off-heap ${row.arrayBufferBytesPerBlock}`)
  if (sites) console.log(formatSites(await sampleSites(scene.id, (blocks) => scene.run(blocks), scene.trialBlocks)))
}
