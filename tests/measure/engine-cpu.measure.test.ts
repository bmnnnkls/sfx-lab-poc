import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE, measureScenes } from '../harness/cpu'
import { isBaseline, readEnvironment, readLoad } from '../harness/environment'

/*
 * The engine PI's CPU harness: ms per 128-frame block for every scene of the examples, the demo project and the Starters.
 * Docs: docs/active/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run measure -- tests/measure/engine-cpu.measure.test.ts
 * It must run under vitest.measure.config.ts (the script does): the default config's module runner makes the engine about 2x slower.
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, scenes }; with MEASURE_OUT=<path> it also writes
 * the same JSON there, since vitest's own output shares the console. Later sections (nodes, presets) join the same object.
 * Skipped in the normal suite: timings are not assertions.
 * A run is a baseline only when the load average, before and after, is below half the core count, and the runner is the native one.
 */

describe.runIf(process.env.MEASURE)('engine cpu measure', () => {
  it('prints the cost of every scene', () => {
    const environment = readEnvironment(SAMPLE_RATE, BLOCK_SIZE)
    const loadBefore = readLoad()
    const scenes = measureScenes()
    const loadAfter = readLoad()
    const report = { environment, loadBefore, loadAfter, baseline: isBaseline(loadBefore, loadAfter, environment.cores, environment.runner), scenes }
    const json = `${JSON.stringify(report, null, 2)}\n`
    process.stdout.write(json)
    const out = process.env.MEASURE_OUT
    if (out) {
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, json)
    }
    expect(scenes.length).toBeGreaterThan(0)
  }, 1_800_000)
})
