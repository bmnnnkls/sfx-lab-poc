/**
 * I5 step 10: some of the scene runner's rows alone in a process, for the swap runs (a tree of the step with one node's file swapped for
 * its I4b version): which of the five nodes a scene's rise comes from. Each scene is measured as the scene runner measures it
 * (`measureScene`), then the instances its engine holds are counted by class across every stage (all voice copies included).
 *
 * Run from a tree's root (it imports that tree's code):
 * node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/scenes-some.ts <out.json> <project id>:<scene number from 1> ...
 */
import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { measureScene, sceneProjects } from '../../../../../tests/harness/cpu.ts'

const [out, ...wanted] = process.argv.slice(2)
if (!out || wanted.length === 0) throw new Error('usage: scenes-some.ts <out.json> <project id>:<scene number> ...')
const loadBefore = loadavg()
const rows = wanted.map((pick) => {
  const [projectId, number] = pick.split(':')
  const entry = sceneProjects().find((candidate) => candidate.id === projectId)
  if (!entry || !number) throw new Error(`no project ${projectId}`)
  const row = measureScene(projectId as string, entry.create(), Number(number) - 1)
  return { id: row.id, median: row.median, trials: row.trials, nodeInstances: row.nodeInstances, soundingVoices: row.soundingVoices }
})
const loadAfter = loadavg()
for (const row of rows) console.log(`${row.id.padEnd(32)} ${(row.median * 1000).toFixed(2).padStart(8)} us/block  (${row.nodeInstances} nodes, ${row.soundingVoices} voices)`)
console.log(`load ${loadBefore.map((l) => l.toFixed(2)).join(' ')} -> ${loadAfter.map((l) => l.toFixed(2)).join(' ')}  (${process.cwd()})`)
writeFileSync(out, `${JSON.stringify({ folder: process.cwd(), loadBefore, loadAfter, rows }, null, 1)}\n`)
