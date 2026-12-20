import { afterAll, describe, expect, it } from 'vitest'
import { SLOW } from '../../src/core/examples/test-helpers'
import { BLOCK_FRAMES, alignBy, checkExact, checkSettled, checkStochastic, findLag, fingerprint } from '../harness/golden'
import { type ReportRow, bytesMessage, reportRow, reportSummary, reportTable } from '../harness/golden-report'
import { MANIFEST_FILE, decodeWavFloat, readFingerprintFile, readManifest, readWav, referenceRenders, renderReference, rendersDir, sha256, wavBytes, wavPath } from '../harness/references'

/*
 * The golden check of ADR-0012 rules 6-8: every render of the manifest is rendered again now and compared with the reference.
 *   * Settled mode, always: the fresh render's fingerprint against the committed one (`entry.fingerprint`), no band more than 1 dB
 *     apart after averaging and flooring. A render marked `stochastic` in the manifest (its patches hold seeded random sources) gets
 *     a coarse guard instead: its whole-render average spectrum within 6 dB, finite and audible, and its length within a block.
 *     A reseed is met by retaking those goldens (ADR-0012 rule 8).
 *   * Exact mode, in `npm run golden` when the reference WAV is in the renders folder (`$SFX_RENDERS_DIR/<commit>/`, default
 *     `renders/` in the repository, gitignored): the fresh samples against the WAV, no frame more than 1e-6 apart, and the WAV's
 *     sha256 against the manifest. With the WAV the settled check first lines the fresh render up with it (the global lag within one
 *     block, reported); without it the renders are compared as they come, so their timing must be identical.
 * A failure names the render, channel, time and band that moved most. A difference in length is reported, and fails only exact mode.
 *
 * Which mode runs (I6 step 5; docs/dev/verification.md "Golden renders"):
 *   * `npm test`, and so CI: settled and stochastic mode on the committed fingerprints, and the byte gate: each render's WAV
 *     bytes against the manifest's sha256 (ADR-0012 rule 6; `GOLDEN_BYTES=0` turns it off). No WAV is read, whatever
 *     `SFX_RENDERS_DIR` says, so a Mac with the renders folder checks what CI checks.
 *   * `npm run golden` (GOLDEN=1): the same, the byte gate included, and exact mode against the WAVs that are there, which says
 *     where and by how much a render moved; the part of the gate for a change to an engine path. GOLDEN_EXACT=0 leaves exact mode
 *     and the byte gate out (the WAV, when present, still lines a settled render up): for a change that alters the sound on purpose
 *     before the references are retaken: `GOLDEN_EXACT=0 npm run golden`.
 *   * `npm run golden:report` (GOLDEN_REPORT=1): `npm test`'s comparison with a line per render (each measure's distance against
 *     its tolerance, the fingerprint cells that moved, the sha256 of the fresh WAV bytes beside the manifest's), failing on no
 *     distance; a render that throws, or a manifest that does not match the set, still fails.
 * Every run prints the summary of `golden-report.ts`: how many over, how many failed on their bytes alone, the worst ratios, the cells that moved, how many renders give
 * the manifest's bytes, and the platform.
 * Without the manifest `docs/measurements/engine-pi-i5/references.json` (`MEASUREMENTS_CAMPAIGN`; I4b's and I0's sets stay beside
 * it, in `engine-pi-i4b/` and `engine-pi-i0/`) there is nothing to check, and the run fails saying so.
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 */

/** A switch read as on only when set and neither empty nor "0", so `GOLDEN=0` is off and not on. */
const on = (value: string | undefined): boolean => value !== undefined && value !== '' && value !== '0'
/** Report mode: every distance printed, none failed on, no WAV read (`GOLDEN_REPORT=1`). */
const report = on(process.env.GOLDEN_REPORT)
/** The WAVs are read in `npm run golden` only: `npm test` and the report compare what a fresh checkout compares. */
const withWavs = on(process.env.GOLDEN) && !report
/** Exact mode against the WAVs, unless `GOLDEN_EXACT=0`. */
const exactMode = withWavs && process.env.GOLDEN_EXACT !== '0'
/**
 * The byte gate (I6 decision 16; ADR-0012 rule 6): a render whose WAV bytes differ from the manifest's sha256 fails, beside its
 * fingerprint check, in `npm test` and in `npm run golden` alike (exact mode's 1e-6 lets a change of a few bits through, which the
 * hash does not). `GOLDEN_BYTES=0` turns it off and leaves the fingerprints gating, for a Node update that moves the last bits with
 * no change of ours. In `npm run golden` (`GOLDEN` set) `GOLDEN_EXACT=0`, for a change of sound before the retake, leaves it out
 * too; in `npm test` `GOLDEN_EXACT=0` changes nothing and the bytes still gate. The report fails on nothing.
 */
const bytesGate = !report && process.env.GOLDEN_BYTES !== '0' && !(withWavs && !exactMode)

describe('golden renders', () => {
  const manifest = readManifest()
  if (manifest === null) {
    // A golden run that checks nothing must not look like a pass.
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
    const seconds = (performance.now() - started) / 1000
    const how = report
      ? 'compared on fingerprints alone, no WAV read, failing on no distance'
      : exactMode
        ? `compared on fingerprints, and exactly against the WAVs in ${root}/${manifest.commit} for ${exactChecked.length}`
        : withWavs
          ? 'compared on fingerprints, exact mode left out (GOLDEN_EXACT=0)'
          : 'compared on fingerprints alone, no WAV read'
    const bytes = report ? '' : bytesGate ? '; the bytes gating' : '; the bytes not gating'
    const lines = [
      ...(manifest.dirty ? [`WARNING: the manifest was rendered from a dirty tree (${manifest.commit}): a try-out, not the reference set.`] : []),
      ...(report ? reportTable(rows) : []),
      ...reportSummary(rows, manifest.commit, seconds, `${how}${bytes}`),
      ...notes,
    ]
    // Straight to stdout, which every run shows: under a coding agent (`CLAUDECODE`, `AI_AGENT`) vitest hides a passing file's console.log.
    process.stdout.write(`\n${lines.join('\n')}\n`)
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

      const bytes = withWavs ? readWav(wavPath(manifest.commit, entry.id, root)) : null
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

      if (exactMode && bytes && reference) {
        exactChecked.push(entry.id)
        if (sha256(bytes) !== entry.sha256) failures.push(`${entry.id}: the WAV in the renders folder is not the one the manifest records (sha256 differs)`)
        const exact = checkExact(entry.id, reference, fresh, result.sampleRate)
        if (!exact.pass) failures.push(exact.message)
      }
      const shaNow = sha256(wavBytes(result))
      const bytesFailed = bytesGate && shaNow !== entry.sha256
      // The row keeps the comparison's failures apart from the byte gate's, so the summary can say which a render failed.
      const row = reportRow(entry, settled, result.left.length, reading, print, shaNow, [...failures], bytesFailed)
      if (bytesFailed) failures.push(bytesMessage(row))
      rows.push(row)
      if (!report) expect(failures).toEqual([])
    })
  }
})
