import { writeFileSync } from 'node:fs'
import { describe, it } from 'vitest'
import { filterFigures, oscillatorFigures } from './figures'

/*
 * Today's figures for docs/measurements/engine-pi-i5/README.md: the oscillator's and the filter's, printed as JSON.
 * Run: QUALITY_BEFORE=1 npx vitest run tests/quality/before.test.ts
 * With QUALITY_BEFORE_OUT=<file> the same JSON is written there too. Skipped in the normal suite; the quality tests of each
 * node run the same figures and hold them to what the step's check needs.
 */

describe.runIf(process.env.QUALITY_BEFORE)('the figures before', () => {
  it('prints the oscillator’s and the filter’s', () => {
    const json = `${JSON.stringify({ sampleRate: 48000, oscillator: oscillatorFigures(), filter: filterFigures() }, null, 2)}\n`
    process.stdout.write(json)
    if (process.env.QUALITY_BEFORE_OUT) writeFileSync(process.env.QUALITY_BEFORE_OUT, json)
  }, 300_000)
})
