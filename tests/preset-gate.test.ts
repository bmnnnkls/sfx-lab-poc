import { afterAll, describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from '../src/core'
import { createFactoryCatalog } from '../src/core/examples/factory'
import { FACTORY_AUDIBLE_PEAK, FACTORY_PEAK_LIMIT, playHeldNote } from '../src/core/examples/factory/held-note'
import { SLOW } from '../src/core/examples/test-helpers'
import { firstBitDifference, firstNonFinite, gateCases, gatePeak, renderGate } from './harness/preset-gate'

/*
 * The preset gate (ADR-0015 rule 6, in the PI its structural checks; I6 step 5): a test per Factory item, named by the item.
 * ADR-0015's Consequences make it a suite of its own, run before Factory changes and in CI, not in `npm test`: it runs with
 * PRESET_GATE=1 (`npm run test:gate`), as the golden files once ran with GOLDEN=1; without it the file collects no test.
 *
 * Every item plays the reference phrase as `tests/harness/preset-gate.ts` sets it up (effects over the Starters' sine), and:
 *   * is finite, and audible: the peak above `FACTORY_AUDIBLE_PEAK` (0.001, `held-note.ts`);
 *   * is stable (ADR-0012 rule 1: every random source seeded and stateless across renders): a second render the same bit for bit;
 *   * survives a save and reload (the project file, `serializeProject` then `parseProject`): it opens with no warning and renders
 *     the same bit for bit as before.
 * The phrase's peak is recorded (printed, and in every failure's label), with no bound: ADR-0015's scope keeps "today's bounds".
 * An instrument is held to today's bound where `factory.test.ts` holds it, on its held note as played and after a Randomize roll
 * (`playHeldNote`): the peak under `FACTORY_PEAK_LIMIT` (0.97). An effect, a note effect or a clip has no peak bound, as there.
 * What the gate cannot see: whether an audio effect does anything. It is audible through the sine under it, and an effect that
 * passes the sine on untouched reads the bare sine's peak (Widener and Haze and hush read the sine's 0.9625 exactly). ADR-0015's
 * scope asks the PI for finite and audible only; a check that an effect changes its input is the full gate's (BACKLOG L13, L7).
 * The checks are soft, so a failure lists every check the item failed. The 40 µs of rule 6 is measured, not tested here:
 * `npm run measure` asserts it for every Factory instrument's per-voice row.
 */

/** On only when set and neither empty nor "0", as the golden switches read: `PRESET_GATE=0` leaves the gate off. */
const armed = ((value) => value !== undefined && value !== '' && value !== '0')(process.env.PRESET_GATE)

describe.runIf(armed)('the preset gate: every Factory item', () => {
  if (!armed) return
  const catalog = createFactoryCatalog()
  const peaks: string[] = []
  afterAll(() => {
    // Straight to stdout: under a coding agent vitest hides a passing file's console.log.
    process.stdout.write(`\n${peaks.join('\n')}\n`)
  })

  for (const gate of gateCases(catalog)) {
    it(gate.itemId, { timeout: SLOW }, () => {
      const first = renderGate(gate.project)
      const phrasePeak = gatePeak(first)
      peaks.push(`preset-gate ${gate.itemId.padEnd(48)} ${gate.kind.padEnd(12)} phrase peak ${phrasePeak.toFixed(4)}`)
      const name = `${gate.name} (phrase peak ${phrasePeak.toFixed(4)})`
      expect.soft(firstNonFinite(first), `${name}: a sample that is not finite`).toBeNull()
      expect.soft(phrasePeak, `${name} is audible`).toBeGreaterThan(FACTORY_AUDIBLE_PEAK)

      expect.soft(firstBitDifference(first, renderGate(gate.project)), `${name}: a second render differs`).toBeNull()

      const reopened = parseProject(serializeProject(gate.project))
      if (!reopened.ok) throw new Error(`${name}: the saved project does not open`)
      expect.soft(reopened.warnings, `${name}: warnings on reopening`).toEqual([])
      expect.soft(firstBitDifference(first, renderGate(reopened.project)), `${name}: the render after a save and reload differs`).toBeNull()

      if (gate.kind !== 'instrument') return
      for (const randomize of [false, true]) {
        const held = gatePeak(playHeldNote(catalog, gate.item, randomize))
        expect.soft(held, `${name}: the held note${randomize ? ' after Randomize' : ''} is under ${FACTORY_PEAK_LIMIT}`).toBeLessThan(FACTORY_PEAK_LIMIT)
      }
    })
  }
})
