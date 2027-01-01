import { serialize } from 'node:v8'
import { describe, expect, it } from 'vitest'
import { type EngineCommand, diffProject } from '../../src/core'
import { exampleProjects } from '../../src/core/examples'
import { compileInstrumentPlan } from '../../src/core/instrument'
import { flagshipPatch } from '../harness/patches'
import { SAMPLE_RATE } from '../harness/cpu'

/*
 * What a plan costs to post (ADR-0010 rule 1; the I4a plan's step 1): the flagship voice's plan, and Low Light's project as the
 * host first sends it, each as a structured clone. The size is V8's serialization (`v8.serialize`, the format `structuredClone` and
 * `postMessage` write), beside the bytes of the typed arrays in it; the time is `structuredClone` in this process, the median of
 * `RUNS` after `WARM_UP`, with the 10th and 90th percentiles. A clone's cost on the worklet's side is its deserialization, about half
 * of this; it happens on the audio thread, in `port.onmessage`.
 *
 * Run: npm run measure -- tests/measure/plan-clone.measure.test.ts
 * Prints one JSON object { rows }. Skipped in the normal suite. A second or two.
 */

const WARM_UP = 200
const RUNS = 1001

/** The bytes of every typed array reachable from `value`, each counted once. */
const typedBytes = (value: unknown, seen = new Set<unknown>()): number => {
  if (value === null || typeof value !== 'object' || seen.has(value)) return 0
  seen.add(value)
  if (ArrayBuffer.isView(value)) return value.byteLength
  const children = value instanceof Map ? [...value.values()] : Object.values(value)
  return children.reduce((sum: number, child) => sum + typedBytes(child, seen), 0)
}

const percentile = (sorted: readonly number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!

const measure = (id: string, value: unknown) => {
  for (let i = 0; i < WARM_UP; i++) structuredClone(value)
  const times: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now()
    structuredClone(value)
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  return {
    id,
    serializedBytes: serialize(value).byteLength,
    typedArrayBytes: typedBytes(value),
    cloneMs: { median: percentile(times, 0.5), p10: percentile(times, 0.1), p90: percentile(times, 0.9) },
  }
}

describe.runIf(process.env.MEASURE)('plan clone measure', () => {
  it('prints the size and the clone time of the flagship voice’s plan and of a project’s first commands', () => {
    const lowLight = exampleProjects.find((example) => example.id === 'low-light')!.create()
    const commands: EngineCommand[] = diffProject(null, lowLight, true, { sampleRate: SAMPLE_RATE })
    const structural = commands.filter((command) => command.type === 'track/add' || command.type === 'master/setFx')
    const plans = structural.flatMap((command) => (command.type === 'master/setFx' ? [command.plan] : command.kind === 'instrument' ? [command.plan, command.fxPlan] : [command.fxPlan]))
    // The largest of them: what one structural edit of that track posts.
    const largest = plans.reduce((most, plan) => (serialize(plan).byteLength > serialize(most).byteLength ? plan : most))
    const rows = [
      measure('plan/flagship', compileInstrumentPlan(flagshipPatch(), { sampleRate: SAMPLE_RATE })),
      measure('plan/flagship-spread', compileInstrumentPlan(flagshipPatch(), { sampleRate: SAMPLE_RATE, voiceWidth: 2 })),
      measure(`commands/low-light (${structural.length} structural)`, structural),
      // Their plans alone, without the clips, the note graphs and the rest the commands carry.
      measure(`plans/low-light (${plans.length})`, plans),
      measure('plan/low-light-largest', largest),
    ]
    process.stdout.write(`${JSON.stringify({ rows }, null, 2)}\n`)
    expect(rows.every((row) => row.serializedBytes > 0)).toBe(true)
  }, 60_000)
})
