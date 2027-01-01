/**
 * I5 step 10: which node types each preset case runs, for the rises in the preset rows. For every case of the preset runner, its
 * `chord` part is built as the runner builds it (`PresetRun`) and rendered for half a second; then the instances in one voice's stage
 * and in the stages a voice doesn't copy (the instrument's global and shared stages, every track's and the master's insert graph) are
 * counted by their class (a node's `runs`, one instance per channel). Untimed: run it on a quiet machine or not, it reads the same.
 *
 * Run from a tree's root (it imports that tree's code):
 * node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/count-five.ts [<out.json>]
 */
import { writeFileSync } from 'node:fs'
import { PresetRun, presetCases } from '../../../../../tests/harness/cpu-presets.ts'

interface StageLike {
  readonly nodes: readonly { readonly runs: readonly object[] }[]
}
interface InstrumentLike {
  readonly global: StageLike
  readonly shared: StageLike
  readonly pool: { readonly voices: readonly { readonly stage: StageLike }[] }
}
interface InsertLike {
  readonly running: { readonly stage: StageLike }
}
interface EngineInternals {
  readonly master: InsertLike
  readonly tracks: ReadonlyMap<string, { readonly fx: InsertLike; readonly instrument?: InstrumentLike | null }>
}

const count = (stages: readonly StageLike[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const stage of stages) for (const node of stage.nodes) for (const run of node.runs) counts[run.constructor.name] = (counts[run.constructor.name] ?? 0) + 1
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

const rows = presetCases().map((preset) => {
  const run = new PresetRun(preset, 'chord')
  run.render(0.5)
  const { master, tracks } = (run as unknown as { engine: EngineInternals }).engine
  const all = [...tracks.values()]
  const instruments = all.flatMap((track) => (track.instrument ? [track.instrument] : []))
  const voice = instruments.flatMap((instrument) => (instrument.pool.voices[0] ? [instrument.pool.voices[0].stage] : []))
  const once = [master.running.stage, ...all.map((track) => track.fx.running.stage), ...instruments.flatMap((instrument) => [instrument.global, instrument.shared])]
  return { id: preset.id, voice: count(voice), once: count(once) }
})
for (const row of rows) console.log(`${row.id.padEnd(56)} voice ${JSON.stringify(row.voice)}  once ${JSON.stringify(row.once)}`)
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(rows, null, 1)}\n`)
