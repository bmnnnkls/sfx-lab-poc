/**
 * I5 step 10: some of the node runner's plain rows alone in a process, to tell a row that moves with the code from one that moves
 * with what else ran in the process (the node runner's cases share `process` call sites and, for the math types, one class). The
 * cases are the runner's own (`nodeCases`), picked by id, and measured as `measureNodes` measures them: every case warmed up, the
 * trial's length fixed from a probe, five trials interleaved.
 *
 * Run from a tree's root (it imports that tree's code):
 * node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/nodes-alone.ts <out.json> <row id> ...
 */
import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { TRIALS, TRIAL_BLOCKS, WARM_UP_BLOCKS, nodeCases, trialBlocks } from '../../../../../tests/harness/cpu-nodes.ts'
import { measuredRow, timeInterleaved } from '../../../../../tests/harness/timing.ts'

const [out, ...ids] = process.argv.slice(2)
if (!out || ids.length === 0) throw new Error('usage: nodes-alone.ts <out.json> <row id> ...')
const cases = nodeCases().filter((nodeCase) => ids.includes(nodeCase.id))
if (cases.length !== ids.length) throw new Error(`found ${cases.map((c) => c.id).join(', ')} of ${ids.join(', ')}`)
const loadBefore = loadavg()
for (const nodeCase of cases) nodeCase.run(WARM_UP_BLOCKS)
const blocks = cases.map((nodeCase) => {
  const start = performance.now()
  nodeCase.run(TRIAL_BLOCKS)
  return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
})
const times = timeInterleaved(cases.map((nodeCase, index) => () => nodeCase.run(blocks[index] as number)), TRIALS)
const rows = cases.map((nodeCase, index) => measuredRow(nodeCase.id, 'us/block', times[index] as number[], blocks[index] as number, 1000))
const loadAfter = loadavg()
for (const row of rows) console.log(`${row.id.padEnd(28)} ${row.median.toFixed(3).padStart(8)} us/block`)
console.log(`load ${loadBefore.map((l) => l.toFixed(2)).join(' ')} -> ${loadAfter.map((l) => l.toFixed(2)).join(' ')}  (${process.cwd()})`)
writeFileSync(out, `${JSON.stringify({ folder: process.cwd(), loadBefore, loadAfter, rows }, null, 1)}\n`)
