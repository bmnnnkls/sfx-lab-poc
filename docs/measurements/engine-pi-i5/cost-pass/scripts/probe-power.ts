/**
 * I5 step 10: the allocation probe's *power* and *power-unread* scenes alone in a fresh process, each as the probe measures it
 * (`measureSceneAllocation`), and with `ALLOC_SITES=1` the sites of each window. For the swap runs: a tree of the step with one node's
 * file swapped for HEAD's, to find which change moved *power* (1.64 B a block at I4b and at HEAD, 1.79 in the step's tree).
 *
 * Run from a tree's root (it imports that tree's code):
 * node --expose-gc --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/probe-power.ts
 */
import { formatSites, measureSceneAllocation, powerScene, sampleSites } from '../../../../../tests/harness/alloc.ts'

const sites = process.env.ALLOC_SITES === '1'
for (const scene of [powerScene(true), powerScene(false)]) {
  const row = await measureSceneAllocation(scene)
  console.log(`${row.id.padEnd(24)} ${row.bytesPerBlock.toFixed(3)} B a block, trials ${row.trials.map((t) => t.toFixed(3)).join(' ')}, collections ${row.collections}  (${process.cwd()})`)
  if (sites) console.log(formatSites(await sampleSites(scene.id, (blocks) => scene.run(blocks), scene.trialBlocks)))
}
