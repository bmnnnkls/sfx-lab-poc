import { afterAll, describe, expect, it } from 'vitest'
import { SLOW } from '../../src/core/examples/test-helpers'
import { BLOCK_FRAMES, alignBy, checkExact, checkSettled, checkStochastic, findLag, fingerprint } from '../harness/golden'
import { type ReportRow, reportLines, reportRow } from '../harness/golden-report'
import { MANIFEST_FILE, decodeWavFloat, readFingerprintFile, readManifest, readWav, referenceRenders, renderReference, rendersDir, sha256, wavBytes, wavPath } from '../harness/references'

/*
 * The golden check of ADR-0012 rules 6-8: every render of the manifest is rendered again now and compared with the reference.
 *   * Settled mode, always: the fresh render's fingerprint against the committed one (`entry.fingerprint`), no band more than 1 dB
 *     apart after averaging and flooring. A render marked `stochastic` in the manifest (its patches hold seeded random sources) gets
 *     a coarse guard instead: its whole-render average spectrum within 6 dB, finite and audible, and its length within a block.
 *     A reseed is met by retaking those goldens after listening (ADR-0012 rule 8).
 *   * Exact mode, when the reference WAV is in the renders folder (`$SFX_RENDERS_DIR/<commit>/`, default `renders/` in the repository, gitignored): the
 *     fresh samples against the WAV, no frame more than 1e-6 apart, and the WAV's sha256 against the manifest. With the WAV the
 *     settled check first lines the fresh render up with it (the global lag within one block, reported); without it (a fresh
 *     checkout) the renders are compared as they come, so their timing must be identical.
 * A failure names the render, channel, time and band that moved most. A difference in length is reported, and fails only exact mode.
 *
 * GOLDEN_EXACT=0 leaves exact mode out (the WAV, when present, still lines a settled render up): for a change that alters the
 * sound on purpose before the references are retaken, whose renders are held to settled and stochastic mode against the
 * committed set's fingerprints: `GOLDEN_EXACT=0 npm run golden`.
 *
 * GOLDEN_REPORT=1 (`npm run golden:report`) is the report mode, I6 step 5's first act: the comparison a fresh checkout makes, on the
 * fingerprints only (no WAV is read, even when one is there, so a Mac with the renders folder reports what CI does), with one line
 * per render (its class, each measure's distance against its tolerance and the ratio, the fingerprint cells that moved, the sha256
 * of the fresh WAV bytes beside the manifest's) and a summary with the platform. It fails on nothing a distance says: a render over
 * its tolerance reads OVER and the run still passes; a render that throws, or a manifest that does not match the set, still fails.
 *
 * Armed by hand with GOLDEN=1 (`npm run golden`): part of the gate for a change to an engine path, not in `npm test` and not in
 * CI (CI runs the report mode only). Without the manifest `docs/measurements/engine-pi-i5/references.json` (`MEASUREMENTS_CAMPAIGN`; I4b's and I0's sets stay beside
 * it, in `engine-pi-i4b/` and `engine-pi-i0/`) there is nothing to check, and the run fails saying so.
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run golden
 */

/** Report mode: every distance printed, none failed on, no WAV read (`GOLDEN_REPORT=1`). */
const report = Boolean(process.env.GOLDEN_REPORT)
const armed = Boolean(process.env.GOLDEN) || report
/** Exact mode against the WAVs, unless `GOLDEN_EXACT=0` or the report. */
const exactMode = !report && process.env.GOLDEN_EXACT !== '0'

describe.runIf(armed)('golden renders', () => {
  // A skipped suite still runs this function to collect its tests: read nothing unless the run is armed.
  if (!armed) return
  const manifest = readManifest()
  if (manifest === null) {
    // An explicit golden run that checks nothing must not look like a pass.
    it('has a manifest to check', () => {
      throw new Error(`No reference manifest at ${MANIFEST_FILE}: render the set first (step 6 of docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md). Nothing was checked.`)
    })
    return
  }

  const specs = new Map(referenceRenders().map((render) => [render.id, render]))
  const root = rendersDir()
  const exactChecked: string[] = []
  const notes: string[] = []
  const rows: ReportRow[] = []
  const started = performance.now()

  afterAll(() => {
    if (report) {
      // Straight to stdout, which every run shows: under a coding agent (`CLAUDECODE`, `AI_AGENT`) vitest hides a passing file's console.log.
      process.stdout.write(`\n${[...reportLines(rows, manifest.commit, (performance.now() - started) / 1000), ...notes].join('\n')}\n`)
      return
    }
    if (manifest.dirty) console.log(`WARNING: the manifest was rendered from a dirty tree (${manifest.commit}): a try-out, not the reference set.`)
    const exact = exactMode ? `exact mode against the WAVs in ${root}/${manifest.commit} for ${exactChecked.length}` : 'exact mode left out (GOLDEN_EXACT=0)'
    console.log(`Golden: ${manifest.renders.length} renders at ${manifest.commit}; ${exact}, settled or stochastic mode for all.`)
    for (const note of notes) console.log(note)
  })

  it('lists exactly the renders of the set', () => {
    expect(manifest.renders.map((entry) => entry.id).sort()).toEqual([...specs.keys()].sort())
  })

  for (const entry of manifest.renders) {
    it(entry.id, { timeout: SLOW }, () => {
      const spec = specs.get(entry.id)
      if (!spec) throw new Error(`${entry.id} is in the manifest but not in the reference set`)
      expect(entry.options, `${entry.id}: the manifest records other settings than the set renders with`).toEqual(spec.options)
      expect(entry.stochastic, `${entry.id}: the manifest says stochastic ${entry.stochastic}, the patches say ${spec.stochastic}`).toBe(spec.stochastic)

      const result = renderReference(spec)
      const fresh = [result.left, result.right]
      const failures: string[] = []
      if (result.left.length !== entry.frames) notes.push(`${entry.id}: ${result.left.length} frames now, ${entry.frames} in the manifest (${result.left.length - entry.frames > 0 ? '+' : ''}${result.left.length - entry.frames})`)

      // The report reads no WAV: it compares what a fresh checkout compares.
      const bytes = report ? null : readWav(wavPath(manifest.commit, entry.id, root))
      const reference = bytes ? decodeWavFloat(bytes).channels : null
      // With the reference audio at hand the renders are lined up first; without it they are compared as they come.
      const lag = reference && !entry.stochastic ? findLag(reference, fresh) : undefined
      const compared = lag === undefined ? fresh : alignBy(fresh, lag)
      const print = fingerprint(compared, result.sampleRate)
      const reading = readFingerprintFile(entry.fingerprint)
      // A stochastic render has no frame-by-frame check, so its length is held to the one-block rule here.
      if (entry.stochastic && Math.abs(result.left.length - entry.frames) > BLOCK_FRAMES) failures.push(`${entry.id}: stochastic: ${result.left.length} frames now, ${entry.frames} in the manifest (more than the ${BLOCK_FRAMES} of a block)`)
      const settled = entry.stochastic ? checkStochastic(entry.id, reading, print) : checkSettled(entry.id, reading, print, undefined, lag)
      if (!settled.pass) failures.push(settled.message)
      if (report) {
        rows.push(reportRow(entry, settled, result.left.length, reading, print, sha256(wavBytes(result)), failures))
        return
      }

      if (exactMode && bytes && reference) {
        exactChecked.push(entry.id)
        if (sha256(bytes) !== entry.sha256) failures.push(`${entry.id}: the WAV in the renders folder is not the one the manifest records (sha256 differs)`)
        const exact = checkExact(entry.id, reference, fresh, result.sampleRate)
        if (!exact.pass) failures.push(exact.message)
      }
      expect(failures).toEqual([])
    })
  }
})
