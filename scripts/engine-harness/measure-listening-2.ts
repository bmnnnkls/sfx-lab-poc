/**
 * The owner's second listening check of I5 (`docs/measurements/engine-pi-i5/listening-2.md`), answered by measurement as far as
 * measurement goes: each of the 51 rows has the kind of question it asks and one check for each thing it asks, each check a measure
 * from `tests/harness/hearing.ts` (or `quality.ts`, `golden.ts`) with a verdict: `as expected`, `not as expected`, `open: taste`,
 * `open: near the threshold` (within the margin of the threshold, below), or `not measured` (the folder cannot answer it). The kinds:
 *
 *   same            the pair should be inaudibly alike: the audibility model (before as reference) and the loudness difference.
 *   fault gone      the before has a named artefact at known times and the after should not: the artefact's detector on both at
 *                   those times, and the audibility model the other way round (the after as reference), away from those times, for
 *                   anything else that changed.
 *   differs         the row says how the after should differ: the measure of that property on both.
 *   tripwire        a recorded limit and the problem it would become: the problem measured and reported.
 *   question        row 51, the owner's own question (which of two artefacts is worse): both on the same scales, not decided.
 *   taste           pleasant, heavy enough, tiring: said so, the figures given, file health only.
 *
 * Every file gets file health whatever its row. The events' times (note starts, restarts, switches, jumps) are those
 * `render-listening-2.ts` renders the demos with. The thresholds are set before the files were read, each with its reason, below;
 * the model's own (0 dB NMR, the click's 10 dB, and the thresholds of `alike`, which decides "the same") are in `hearing.ts`.
 * One came after the first run, `STEADY_SHARE`, where that run held row 24 to a spacing the row does not state; the measures that
 * changed after it (faults of a measure, not of a threshold) are listed on the results page, `listening-2-measured.md`. Every
 * "inaudible" is the model's, at its assumed playback level (a full-scale sine at 100 dB SPL).
 *
 * "The same" (a row of kind `same`, and "nothing else changed" in a row of kind `fault gone`) is `sameVerdict` of `alike`: the
 * noise-to-mask ratio, the level in each band over time, the pitch of the steady partials, the relation of the channels, the
 * loudness, the clicks only one file has and the dropouts only one file has. The noise-to-mask ratio alone said "the same" for
 * level changes it should not.
 * A noise-to-mask excess in single frames only, none next to another, is left open.
 *
 * Run: SFX_RENDERS_DIR=<renders> node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/measure-listening-2.ts <out.json>
 *
 * Reads `$SFX_RENDERS_DIR/listening-i5-2/` (default `renders/` in the repository), writes every figure to `<out.json>`, prints the
 * results page's table and its summary, and writes nothing into the renders folder. Imports only relative paths: the loader does not
 * resolve the @core aliases.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alignBy, compareFingerprints, findLag, fingerprint } from '../../tests/harness/golden.ts'
import {
  type Alike,
  CLICK_PROMINENCE_DB,
  type ClickScan,
  PLAYBACK_DB_SPL,
  type SameVerdict,
  type Sameness,
  alike,
  type Health,
  type NmrSummary,
  averageSpectrum,
  audibility,
  bandLevelDb,
  bandTrack,
  describeDifference,
  fileHealth,
  loudness,
  offHarmonicAudibility,
  offHarmonicResidual,
  partAudibility,
  pitchTrack,
  quietestInBandDbSpl,
  rmsDb,
  rmsTrack,
  sameVerdict,
  samplePeakDb,
  scanClicks,
  summarise,
  truePeakDb,
  trustedLag,
} from '../../tests/harness/hearing.ts'
import { centsBetween, frequencyOf, harmonicLevels } from '../../tests/harness/quality.ts'
import { decodeWavFloat, readWav, rendersDir } from '../../tests/harness/references.ts'

const outFile = process.argv[2]
if (!outFile) {
  console.error('Usage: measure-listening-2.ts <out.json>')
  process.exit(2)
}
const folder = join(rendersDir(), 'listening-i5-2')
if (!existsSync(folder)) {
  console.error(`${folder} is not there: make it with render-listening-2.ts (listening-2.md says how)`)
  process.exit(2)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The thresholds of the checks (the models' own are in hearing.ts)

/** The audibility model's threshold, dB, and the margin within which a verdict is left open: Johnston's offsets are good to a few dB. */
const NMR_DB = 0
const NMR_MARGIN_DB = 3
/** Two renders meant to be alike may differ in loudness by this, LU: about the smallest level change heard between two broadband sounds. */
const LOUDNESS_LU = 1
const LOUDNESS_MARGIN_LU = 0.5
/** A level the page states (rounded to 0.1 dB, read by its own method) is matched within this, dB. */
const STATED_DB = 0.5
const STATED_MARGIN_DB = 0.25
/** "Not louder" or "not brighter" in a band: the after's level at most the before's, within this margin, dB. */
const LEVEL_MARGIN_DB = 0.5
/** Two levels a listener hears as equal: within 1 dB, about the smallest level difference heard between two notes in a row. */
const EQUAL_DB = 1
const EQUAL_MARGIN_DB = 0.5
/** In tune: within 5 cents, about the smallest mistuning heard between two tones in a row in the middle of the range. */
const CENTS = 5
const CENTS_MARGIN = 2
/** The click detector's prominence margin, dB. */
const CLICK_MARGIN_DB = 3
/** An event's frames, for the model the other way round: a frame centred within this of an event holds it (frames span ±21 ms). */
const EVENT_SECONDS = 0.05
/** An onset on time: within 10 ms, under the 20 ms or so at which two onsets are heard apart. */
const ON_TIME_S = 0.01
const ON_TIME_MARGIN_S = 0.005
/** A glide moves at most this fast, cents a millisecond: a smooth random LFO of ±3 semitones at 4 Hz glides at 3.8 at most; a step is faster. */
const GLIDE_CENTS_PER_MS = 5
/** Two pitch tracks that differ: their RMS difference at least this, cents (a quarter of the ±300 they move by, well over a step heard). */
const DIFFERENT_CENTS = 50
/** Voices that move together correlate at least 0.9; voices that move apart at most 0.5 (independent random steps, 15 of them, read |r| over 0.5 about one time in twenty). */
const TOGETHER_R = 0.9
const APART_R = 0.5
const R_MARGIN = 0.05
/**
 * A pulse heard as steady: no interval between its peaks more than 2.5% from their mean, about the smallest displacement of one
 * beat in an even sequence that is heard at intervals over about 250 ms (Friberg and Sundberg 1995: about 2.5%, 6 ms absolute
 * below). Set after the first run, which held the pulse to a spacing of 0.2 s that the row does not state (the loop's is 0.19 s);
 * tightened from 5% of the spread after the review, as 5% allowed intervals 10% apart.
 */
const STEADY_SHARE = 0.025
/** The depth of an amplitude modulation heard as the same: within 0.1 (of 0 to 1), about the smallest change of depth heard at a few Hz. */
const DEPTH_ALIKE = 0.1
/** A partial gone: 20 dB under its neighbours, where they mask it. */
const PARTIAL_GONE_DB = -20
const PARTIAL_MARGIN_DB = 5

// ---------------------------------------------------------------------------------------------------------------------------------
// Files and verdicts

type Audio = Float32Array[]
interface Files {
  readonly before?: Audio
  readonly after: Audio
  readonly sampleRate: number
}
const read = (file: string): { channels: Audio; sampleRate: number } | null => {
  const bytes = readWav(join(folder, file))
  return bytes === null ? null : decodeWavFloat(bytes)
}

type Verdict = 'as expected' | 'not as expected' | 'open: taste' | 'open: near the threshold' | 'not measured'
const AS: Verdict = 'as expected'
const NOT: Verdict = 'not as expected'
const NEAR: Verdict = 'open: near the threshold'
const TASTE: Verdict = 'open: taste'
const UNMEASURED: Verdict = 'not measured'
/** `value` expected at most `limit`. */
const atMost = (value: number, limit: number, margin: number): Verdict => (value <= limit - margin ? AS : value > limit + margin ? NOT : NEAR)
const atLeast = (value: number, limit: number, margin: number): Verdict => atMost(-value, -limit, margin)
const within = (value: number, target: number, tolerance: number, margin: number): Verdict => atMost(Math.abs(value - target), tolerance, margin)
/** The worst of several: not as expected, then near, then taste, then as expected. */
const worst = (...verdicts: Verdict[]): Verdict => ([NOT, NEAR, UNMEASURED, TASTE, AS] as const).find((v) => verdicts.includes(v)) ?? AS

interface Check {
  /** What the row asks, in its words or near them. */
  readonly asks: string
  /** What was measured, and the figures, in a line. */
  readonly figures: string
  readonly verdict: Verdict
  /** Every figure, for the JSON. */
  readonly data: Record<string, unknown>
}
type Kind = 'same' | 'fault gone' | 'differs' | 'tripwire' | 'question' | 'taste'
interface Row {
  readonly n: number
  readonly name: string
  readonly kind: Kind
  readonly checks: (files: Files) => Check[]
  /** The times (seconds) the row's checks read for clicks, so file health can say which clicks no row asks about. */
  readonly events?: readonly number[]
}

const f1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : v > 0 ? '+∞' : '−∞')
const f2 = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : v > 0 ? '+∞' : '−∞')
const signed = (v: number, digits = 1): string => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}` : f1(v))
const hz = (v: number): string => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${v.toFixed(0)} Hz`)
const nmrText = (s: NmrSummary): string =>
  s.worstDb === -Infinity ? 'no difference the model reads' : `worst NMR ${f1(s.worstDb)} dB at ${s.worstSeconds.toFixed(2)} s, ${hz(s.worstHz)}${s.secondsAbove > 0 ? `; above 0 dB for ${s.secondsAbove.toFixed(2)} s (longest run ${s.longestAboveSeconds.toFixed(2)} s, ${f2(s.firstAboveSeconds ?? 0)} to ${f2(s.lastAboveSeconds ?? 0)} s)` : ''}`
const nmrData = (s: NmrSummary): Record<string, unknown> => ({
  worstDb: s.worstDb,
  worstSeconds: s.worstSeconds,
  worstHz: s.worstHz,
  worstChannel: s.worstChannel,
  secondsAbove: s.secondsAbove,
  longestAboveSeconds: s.longestAboveSeconds,
  firstAboveSeconds: s.firstAboveSeconds,
  lastAboveSeconds: s.lastAboveSeconds,
  meanDb: s.meanDb,
})
/** The model's NMR held to at most 0 dB, a run of one frame over it left open (see the top of the file). */
const nmrAtMost = (s: NmrSummary, hopSeconds: number): Verdict => {
  const verdict = atMost(s.worstDb, NMR_DB, NMR_MARGIN_DB)
  return verdict === NOT && s.longestAboveSeconds < 2 * hopSeconds - 1e-9 ? NEAR : verdict
}
const SAME_VERDICT: Record<Sameness, Verdict> = { same: AS, open: NEAR, different: NOT }
const alikeText = (verdict: SameVerdict): string => verdict.readings.map((r) => `${r.reading}: ${r.figures}${r.verdict === 'same' ? '' : ` [${r.verdict}]`}`).join('; ')
const alikeData = (reading: Alike, verdict: SameVerdict): Record<string, unknown> => ({
  verdict: verdict.verdict,
  readings: verdict.readings,
  lag: reading.lag,
  nmr: nmrData(reading.nmr),
  level: { worstDb: reading.level.worst, worstSeconds: reading.level.worstSeconds, worstHz: reading.level.worstHz, secondsAbove: reading.level.secondsAbove, overQuietDb: reading.level.worstOverQuietDb, underTotalDb: reading.level.worstUnderTotalDb },
  pitch: { heldCents: reading.pitch.heldCents, heldSeconds: reading.pitch.heldSeconds, heldHz: reading.pitch.heldHz, readings: reading.pitch.readings },
  stereo: reading.stereo,
  loudnessLu: reading.loudnessLu,
  freshClicks: reading.freshClicks.map((c) => ({ seconds: c.seconds, prominenceDb: c.prominenceDb, kind: c.kind })),
  dropouts: reading.dropouts,
})
const farFrom =
  (events: readonly number[], reach = EVENT_SECONDS) =>
  (t: number): boolean =>
    events.every((e) => Math.abs(t - e) > reach)
const nearTo =
  (events: readonly number[], reach = EVENT_SECONDS) =>
  (t: number): boolean =>
    events.some((e) => Math.abs(t - e) <= reach)
const need = (files: Files): Audio => {
  if (!files.before) throw new Error('this check needs a before')
  return files.before
}
const range = (from: number, to: number, step: number): number[] => Array.from({ length: Math.floor((to - from) / step + 1e-9) + 1 }, (_, i) => from + i * step)
const every = (step: number, total: number): number[] => Array.from({ length: Math.floor(total / step) }, (_, i) => i * step)
const mean = (values: readonly number[]): number => values.reduce((total, v) => total + v, 0) / Math.max(1, values.length)
const centsTrack = (values: Float64Array, reference: number): number[] => Array.from(values, (v) => centsBetween(v, reference))
const correlation = (a: readonly number[], b: readonly number[]): number => {
  const n = Math.min(a.length, b.length)
  const ma = mean(a.slice(0, n))
  const mb = mean(b.slice(0, n))
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < n; i++) {
    ab += ((a[i] as number) - ma) * ((b[i] as number) - mb)
    aa += ((a[i] as number) - ma) ** 2
    bb += ((b[i] as number) - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}
/** A track's values between two times. */
const between = (track: { seconds: Float64Array; values: Float64Array }, from: number, to: number): number[] => Array.from(track.values).filter((_, i) => (track.seconds[i] as number) >= from && (track.seconds[i] as number) < to)
const toDb = (linear: number): number => 20 * Math.log10(linear)

// ---------------------------------------------------------------------------------------------------------------------------------
// The checks the rows share

const scans = new WeakMap<Float32Array, ClickScan>()
const scanOf = (channel: Float32Array, sampleRate: number): ClickScan => {
  const known = scans.get(channel)
  if (known) return known
  const made = scanClicks(channel, sampleRate)
  scans.set(channel, made)
  return made
}
/** The click detector's reading at each time, the most prominent channel's. */
const readingsAt = (audio: Audio, sampleRate: number, times: readonly number[], radius = 0.01) =>
  times.map((t) => audio.map((channel) => scanOf(channel, sampleRate).at(t, radius)).reduce((most, r) => (r.prominenceDb > most.prominenceDb ? r : most)))
const clickSummary = (audio: Audio, sampleRate: number, times: readonly number[], radius = 0.01) => {
  const readings = readingsAt(audio, sampleRate, times, radius)
  const loudest = readings.reduce((most, r) => (r.prominenceDb > most.prominenceDb ? r : most))
  return { readings, clicks: readings.filter((r) => r.isClick).length, maxProminenceDb: loudest.prominenceDb, at: loudest.seconds, maxStepDbfs: Math.max(...readings.map((r) => r.stepDbfs)), maxCornerDbfs: Math.max(...readings.map((r) => r.cornerDbfs)) }
}
const clickText = (name: string, s: ReturnType<typeof clickSummary>, of: number): string =>
  `${name}: ${s.clicks} of ${of} a click (most prominent ${f1(s.maxProminenceDb)} dB at ${s.at.toFixed(3)} s; largest step ${f1(s.maxStepDbfs)}, corner ${f1(s.maxCornerDbfs)} dBFS)`
/** Every click the detector finds anywhere in a file (each channel's), from `from` to `to` seconds. */
const clicksAnywhere = (audio: Audio, sampleRate: number, from = 0, to = Infinity) => audio.flatMap((channel) => scanOf(channel, sampleRate).clicks(from, to))

/** "The same", by every reading of `alike` (the before as reference), or of the frames `keep` accepts. */
const sameCheck = (files: Files, asks: string, keep?: (seconds: number) => boolean): Check => {
  const reading = alike(need(files), files.after, files.sampleRate, keep ? { keep } : {})
  const verdict = sameVerdict(reading)
  return { asks, figures: `before as reference: ${alikeText(verdict)}`, verdict: SAME_VERDICT[verdict.verdict], data: alikeData(reading, verdict) }
}
const loudnessCheck = (files: Files, asks: string): Check => {
  const a = loudness(need(files), files.sampleRate).integrated
  const b = loudness(files.after, files.sampleRate).integrated
  return { asks, figures: `loudness ${f1(a)} → ${f1(b)} LUFS (${signed(b - a, 2)} LU, alike within ${LOUDNESS_LU})`, verdict: atMost(Math.abs(b - a), LOUDNESS_LU, LOUDNESS_MARGIN_LU), data: { loudness: [a, b] } }
}
/** The after not louder than the before above `fromHz` (aliasing, a fold, a brighter top), and where the model hears the change. */
const topCheck = (files: Files, asks: string, fromHz = 8000): Check => {
  const before = need(files)
  const a = bandLevelDb(averageSpectrum(before, files.sampleRate), fromHz, files.sampleRate / 2)
  const b = bandLevelDb(averageSpectrum(files.after, files.sampleRate), fromHz, files.sampleRate / 2)
  const model = audibility(before, files.after, files.sampleRate)
  const lag = trustedLag(before, files.after)
  const quiet = quietestInBandDbSpl(fromHz, files.sampleRate / 2)
  const unheard = Math.max(a, b) + PLAYBACK_DB_SPL < quiet
  return {
    asks,
    figures: `level above ${hz(fromHz)} ${f1(a)} → ${f1(b)} dB (${signed(b - a)})${unheard ? `, both under the threshold of hearing there (${f1(quiet)} dB SPL at its lowest; ${f1(Math.max(a, b) + PLAYBACK_DB_SPL)} dB SPL)` : ''}; the change by the model (before as reference${lag.trusted ? (lag.used === 0 ? '' : `, after lined up by ${lag.used} frames`) : `; a lag of ${lag.found} frames found and not trusted, not lined up`}): ${nmrText(model)}`,
    verdict: unheard ? AS : atMost(b - a, 0, LEVEL_MARGIN_DB),
    data: { fromHz, levelDb: [a, b], lag: model.lag, ...nmrData(model) },
  }
}
/** A level the page states: whole-file RMS (dBFS) before and after, or their difference. */
const statedRms = (files: Files, asks: string, stated: { before?: number; after?: number; change?: number }): Check => {
  const a = files.before ? rmsDb(files.before) : NaN
  const b = rmsDb(files.after)
  const verdicts: Verdict[] = []
  const parts: string[] = []
  if (stated.before !== undefined) {
    verdicts.push(within(a, stated.before, STATED_DB, STATED_MARGIN_DB))
    parts.push(`before ${f1(a)} (page ${f1(stated.before)})`)
  }
  if (stated.after !== undefined) {
    verdicts.push(within(b, stated.after, STATED_DB, STATED_MARGIN_DB))
    parts.push(`after ${f1(b)} (page ${f1(stated.after)})`)
  }
  if (stated.change !== undefined) {
    verdicts.push(within(b - a, stated.change, STATED_DB, STATED_MARGIN_DB))
    parts.push(`${f2(a)} → ${f2(b)}, ${signed(b - a, 2)} dB (page ${signed(stated.change)})`)
  }
  return { asks, figures: `RMS dBFS: ${parts.join('; ')}`, verdict: worst(...verdicts), data: { rmsDb: [a, b], stated } }
}
const taste = (asks: string, figures: string, data: Record<string, unknown> = {}): Check => ({ asks, figures, verdict: TASTE, data })
/** Figures for a taste row about a kick or a low end: loudness, RMS, the low bands. */
const lowEndFigures = (files: Files): { figures: string; data: Record<string, unknown> } => {
  const before = need(files)
  const d = describeDifference(before, files.after, files.sampleRate)
  const low = (desc: typeof d.before) => bandLevelDb(desc.spectrum, 35.5, 112)
  const body = (desc: typeof d.before) => bandLevelDb(desc.spectrum, 112, 355)
  return {
    figures: `loudness ${signed(d.loudnessLu, 2)} LU, RMS ${signed(d.rmsDb, 2)} dB; 40–100 Hz ${signed(low(d.after) - low(d.before))} dB, 125–315 Hz ${signed(body(d.after) - body(d.before))} dB`,
    data: { loudnessLu: d.loudnessLu, rmsDb: d.rmsDb, lowDb: [low(d.before), low(d.after)], bodyDb: [body(d.before), body(d.after)] },
  }
}
/** No click at the times in a file (or both), by the detector. */
const noClicksAt = (asks: string, sides: { name: string; audio: Audio }[], sampleRate: number, times: readonly number[], radius = 0.01): Check => {
  const read = sides.map((side) => ({ name: side.name, summary: clickSummary(side.audio, sampleRate, times, radius) }))
  return {
    asks,
    figures: read.map((side) => clickText(side.name, side.summary, times.length)).join('; '),
    verdict: worst(...read.map((side) => atMost(side.summary.maxProminenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB))),
    data: Object.fromEntries(read.map((side) => [side.name, { clicks: side.summary.clicks, maxProminenceDb: side.summary.maxProminenceDb, at: side.summary.at, maxStepDbfs: side.summary.maxStepDbfs, maxCornerDbfs: side.summary.maxCornerDbfs, prominences: side.summary.readings.map((r) => r.prominenceDb) }])),
  }
}
/** The fault at its times: clicks in the before, none in the after. */
const faultClicks = (files: Files, asks: string, times: readonly number[], radius = 0.01): Check => {
  const before = clickSummary(need(files), files.sampleRate, times, radius)
  const after = clickSummary(files.after, files.sampleRate, times, radius)
  return {
    asks,
    figures: `${clickText('before', before, times.length)}; ${clickText('after', after, times.length)}`,
    // The before's fault must be there (the page says it is), and the after's gone.
    verdict: worst(atLeast(before.maxProminenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB), atMost(after.maxProminenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB)),
    data: { before: { ...before, readings: before.readings.map((r) => r.prominenceDb) }, after: { ...after, readings: after.readings.map((r) => r.prominenceDb) } },
  }
}
/** The model the other way round: the after as reference, the before as test; away from the events nothing should differ audibly. */
const otherWayRound = (files: Files, asks: string, events: readonly number[], reach = EVENT_SECONDS): Check => {
  const reading = alike(files.after, need(files), files.sampleRate, { keep: farFrom(events, reach) })
  const verdict = sameVerdict(reading)
  // The model's frames hold the whole file; its summary is of the frames kept.
  const at = summarise(reading.nmr, nearTo(events, reach))
  return {
    asks,
    figures: `the after as reference, away from the ${events.length} events (over ${(reach * 1000).toFixed(0)} ms from each): ${alikeText(verdict)}; at the events, the model: ${nmrText(at)}`,
    verdict: SAME_VERDICT[verdict.verdict],
    data: { away: alikeData(reading, verdict), atEvents: nmrData(at) },
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Row-specific measures

/**
 * A level envelope in dB over windows of five periods of the demos' carrier (a saw at A3, 220 Hz: 22.7 ms), every `hopSeconds`: a
 * whole number of periods, so the saw's own power does not ripple in it (over 20 ms, 4.4 periods, it did).
 */
const CARRIER_PERIODS = 5 / 220
const envelope = (audio: Audio, sampleRate: number, hopSeconds = 0.005) => rmsTrack(audio, sampleRate, CARRIER_PERIODS, hopSeconds)
/** The first frame after `from` seconds at which the signal is not silent (above −120 dBFS): where an envelope's segment starts. */
const firstSound = (audio: Audio, sampleRate: number, from: number): number => {
  const signal = audio[0] as Float32Array
  for (let i = Math.round(from * sampleRate); i < signal.length; i++) if (Math.abs(signal[i] as number) > 1e-6) return i / sampleRate
  return Infinity
}
/** The time after `from` at which a rising linear envelope stops rising: its slope under a tenth of its largest over the rise. */
const riseEnd = (track: { seconds: Float64Array; values: Float64Array }, from: number, to: number): number => {
  const t = Array.from(track.seconds)
  const e = Array.from(track.values, (db) => 10 ** (db / 20))
  const slope = e.map((_, i) => (i === 0 || i === e.length - 1 ? 0 : ((e[i + 1] as number) - (e[i - 1] as number)) / ((t[i + 1] as number) - (t[i - 1] as number))))
  let steepest = from
  let most = 0
  slope.forEach((v, i) => {
    if ((t[i] as number) >= from && (t[i] as number) < to && v > most) {
      most = v
      steepest = t[i] as number
    }
  })
  const end = slope.findIndex((v, i) => (t[i] as number) > steepest && v < most / 10)
  return end < 0 ? Infinity : (t[end] as number)
}
/** Clicks are read away from a file's first and last 20 ms: a demo's start and end cut a wave, which file health reports. */
const EDGE_S = 0.02
const interiorClicks = (audio: Audio, sampleRate: number) => clicksAnywhere(audio, sampleRate, EDGE_S, (audio[0] as Float32Array).length / sampleRate - EDGE_S)
/** The first time after `from` the envelope comes within `belowTopDb` of `top`. */
const firstReach = (track: { seconds: Float64Array; values: Float64Array }, from: number, level: number): number => {
  for (let i = 0; i < track.values.length; i++) if ((track.seconds[i] as number) >= from && (track.values[i] as number) >= level) return track.seconds[i] as number
  return Infinity
}
/** The phase (in cycles, 0 to 1) of a modulation at `rate` Hz in a linear envelope over one cycle from `from`. */
const modulationPhase = (track: { seconds: Float64Array; values: Float64Array }, from: number, rate: number): number => {
  let c = 0
  let s = 0
  for (let i = 0; i < track.values.length; i++) {
    const t = (track.seconds[i] as number) - from
    if (t < 0 || t >= 1 / rate) continue
    const e = 10 ** ((track.values[i] as number) / 20)
    c += e * Math.cos(2 * Math.PI * rate * t)
    s += e * Math.sin(2 * Math.PI * rate * t)
  }
  return (((Math.atan2(s, c) / (2 * Math.PI)) % 1) + 1) % 1
}
/** The depth of an amplitude modulation over a span: (max − min) / (max + min) of the linear envelope. */
const modulationDepth = (track: { seconds: Float64Array; values: Float64Array }, from: number, to: number): number => {
  const linear = between(track, from, to).map((db) => 10 ** (db / 20))
  const most = Math.max(...linear)
  const least = Math.min(...linear)
  return (most - least) / (most + least)
}
/** The harmonics' levels against the fundamental (dB), harmonics 1 to `count`. */
const harmonicsOf = (audio: Audio, sampleRate: number, fundamental: number, settle: number, count: number): number[] =>
  harmonicLevels(audio[0] as Float32Array, sampleRate, fundamental, () => 1, { settle, size: 65536, maxHz: fundamental * (count + 0.5) }).map((h) => h.relative)

// ---------------------------------------------------------------------------------------------------------------------------------
// The rows, in the page's order

const ENVELOPE_NOTES = [0.1, 1.3, 2.5, 3.7]
/** Row 47's and 48's switch times: the frame nearest each whole second from 1 s to 6 s at which a 220 Hz sine peaks (as rendered). */
const SWITCHES = [1, 2, 3, 4, 5, 6].map((t) => Math.round(((Math.round(t * 220) + 0.25) * 48000) / 220) / 48000)
const NOTE_GAP = (97 * 128) / 48000
const C6 = 440 * 2 ** ((84 - 69) / 12)
const noteHz = (note: number): number => 440 * 2 ** ((note - 69) / 12)

const rows: Row[] = [
  { n: 1, name: 'starter-basic-synth', kind: 'differs', checks: (f) => [loudnessCheck(f, 'the same patch'), topCheck(f, 'smoother top (no louder above 8 kHz)')] },
  {
    n: 2,
    name: 'starter-expressive-lead',
    kind: 'differs',
    checks: (f) => {
      const d = describeDifference(need(f), f.after, f.sampleRate)
      const mids = d.bandsDb.filter((band) => band.centre >= 100 && band.centre <= 4000)
      const dip = mids.reduce((most, band) => (band.db < most.db ? band : most))
      return [topCheck(f, 'a clean sweep (no louder above 8 kHz)'), taste('thin or hollow?', `centroid ${hz(d.before.centroidHz)} → ${hz(d.after.centroidHz)}; largest drop of a third-octave band 100 Hz–4 kHz ${signed(dip.db)} dB at ${hz(dip.centre)}; loudness ${signed(d.loudnessLu, 2)} LU`, { centroidHz: [d.before.centroidHz, d.after.centroidHz], dip, loudnessLu: d.loudnessLu })]
    },
  },
  { n: 3, name: 'starter-fm-bell', kind: 'same', checks: (f) => [sameCheck(f, 'the bell rings as before')] },
  {
    n: 4,
    name: 'starter-noise-sweep',
    kind: 'differs',
    checks: (f) => {
      const low = (audio: Audio) => Math.max(...bandTrack(audio, f.sampleRate, 35.5, 141, 4096, 1024).values)
      const a = low(need(f))
      const b = low(f.after)
      const clicks = interiorClicks(f.after, f.sampleRate)
      return [
        { asks: 'the swept filter makes no thump (no louder below 140 Hz at its loudest 85 ms)', figures: `loudest 85 ms below 140 Hz ${f1(a)} → ${f1(b)} dB (${signed(b - a)})`, verdict: atMost(b - a, 0, LEVEL_MARGIN_DB), data: { lowPeakDb: [a, b] } },
        { asks: 'a smooth sweep (no click in the after, its first and last 20 ms aside)', figures: `${clicks.length} clicks${clicks.length ? ` (${clicks.slice(0, 3).map((c) => `${c.seconds.toFixed(3)} s ${f1(c.prominenceDb)} dB ${c.kind}`).join(', ')})` : ''}`, verdict: clicks.length === 0 ? AS : NOT, data: { clicks } },
      ]
    },
  },
  { n: 5, name: 'starter-sine-sub', kind: 'same', checks: (f) => [sameCheck(f, 'nothing: the same sound (two frames late)')] },
  { n: 6, name: 'starter-synced-delay', kind: 'same', checks: (f) => [sameCheck(f, 'the same echoes')] },
  { n: 7, name: 'demo-scene-1', kind: 'differs', checks: (f) => [topCheck(f, 'fewer false high notes (no louder above 8 kHz)')] },
  // A storm of random grains: the model compares each frame's spectrum bin by bin, so grains that moved read as a difference even
  // where the storm as a whole sounds the same. The figure is reported as measured.
  { n: 8, name: 'glass-rain-storm', kind: 'same', checks: (f) => [sameCheck(f, 'the same storm')] },
  {
    n: 9,
    name: 'low-light-drop',
    kind: 'differs',
    checks: (f) => {
      const low = lowEndFigures(f)
      return [statedRms(f, 'the kick 0.7 dB weaker (the render 0.7 dB quieter)', { change: -0.7 }), taste('still heavy enough?', low.figures, low.data)]
    },
  },
  { n: 10, name: 'factory-bass', kind: 'differs', checks: (f) => [loudnessCheck(f, 'a bass as before'), topCheck(f, 'smoother on top (no louder above 8 kHz)')] },
  {
    n: 11,
    name: 'moved-demo-scene-3',
    kind: 'differs',
    checks: (f) => {
      const d = describeDifference(need(f), f.after, f.sampleRate)
      return [topCheck(f, 'the lead’s square no longer folds (no louder above 8 kHz)'), taste('a clean lead, not a dull one?', `centroid ${hz(d.before.centroidHz)} → ${hz(d.after.centroidHz)}; loudness ${signed(d.loudnessLu, 2)} LU`, { centroidHz: [d.before.centroidHz, d.after.centroidHz], loudnessLu: d.loudnessLu })]
    },
  },
  {
    n: 12,
    name: 'moved-factory-drums-heart',
    kind: 'differs',
    checks: (f) => {
      // The page's 2.9 dB is golden's settled comparison: its worst cell (a band over 8 columns, 0.34 s), lined up first.
      const before = need(f)
      const lag = findLag(before, f.after)
      const lined = lag === 0 ? f.after : alignBy(f.after, lag)
      const result = compareFingerprints(fingerprint(before, f.sampleRate), fingerprint(lined, f.sampleRate))
      const worstCell = result.worst
      const change = worstCell ? worstCell.bDb - worstCell.aDb : 0
      const low = lowEndFigures(f)
      return [
        {
          asks: 'the old filter’s thump is gone (2.9 dB in the low band)',
          figures: `golden’s settled comparison: worst cell ${worstCell ? `${worstCell.name} at ${worstCell.timeSeconds.toFixed(3)} s, ${f1(worstCell.aDb)} → ${f1(worstCell.bDb)} dBFS (${signed(change)} dB)` : 'none'} (page −2.9 in 40–100 Hz)`,
          verdict: worstCell && worstCell.name.startsWith('40') ? within(change, -2.9, STATED_DB, STATED_MARGIN_DB) : NOT,
          data: { lag, worst: worstCell, maxDb: result.maxDb },
        },
        taste('still a heartbeat?', low.figures, low.data),
      ]
    },
  },
  { n: 13, name: 'moved-factory-keys-and-synths-pad', kind: 'differs', checks: (f) => [loudnessCheck(f, 'a pad as before'), topCheck(f, 'band-limited saws, smoother sweeps (no louder above 8 kHz)')] },
  {
    n: 14,
    name: 'moved-factory-keys-and-synths-pluck',
    kind: 'differs',
    checks: (f) => {
      const before = need(f)
      const pa = loudness(before, f.sampleRate).momentaryMax
      const pb = loudness(f.after, f.sampleRate).momentaryMax
      const ta = truePeakDb(before)
      const tb = truePeakDb(f.after)
      return [{ asks: 'the attack as strong (its loudest 400 ms and its true peak no more than 1 dB down)', figures: `loudest 400 ms ${f1(pa)} → ${f1(pb)} LUFS (${signed(pb - pa, 2)}); true peak ${f1(ta)} → ${f1(tb)} dBTP (${signed(tb - ta, 2)})`, verdict: worst(atLeast(pb - pa, -EQUAL_DB, EQUAL_MARGIN_DB), atLeast(tb - ta, -EQUAL_DB, EQUAL_MARGIN_DB)), data: { momentaryMax: [pa, pb], truePeak: [ta, tb] } }]
    },
  },
  { n: 15, name: 'moved-low-light-scene-1-intro', kind: 'taste', checks: (f) => [((low) => taste('the kick’s body: acceptable?', low.figures, low.data))(lowEndFigures(f))] },
  { n: 16, name: 'moved-factory-drums-knocks', kind: 'same', checks: (f) => [sameCheck(f, 'nothing (the sine two frames late)')] },
  { n: 17, name: 'moved-factory-drums-kick', kind: 'differs', checks: (f) => [statedRms(f, '1.3 dB quieter', { change: -1.3 }), ((low) => taste('still a kick?', low.figures, low.data))(lowEndFigures(f))] },
  { n: 18, name: 'moved-low-light-scene-2-groove', kind: 'taste', checks: (f) => [((low) => taste('the same kick: the low end enough?', low.figures, low.data))(lowEndFigures(f))] },
  { n: 19, name: 'moved-low-light-scene-8-outro', kind: 'taste', checks: (f) => [((low) => taste('the same kick: the low end enough?', low.figures, low.data))(lowEndFigures(f))] },
  { n: 20, name: 'moved-low-light-scene-6-build', kind: 'differs', checks: (f) => [statedRms(f, '0.7 dB quieter', { change: -0.7 }), ((low) => taste('the build as before?', low.figures, low.data))(lowEndFigures(f))] },

  // The envelope.
  {
    n: 21,
    name: 'env-curves',
    kind: 'differs',
    events: ENVELOPE_NOTES.flatMap((t) => [t, t + 0.005, t + 0.6]),
    checks: (f) => [
      statedRms(f, 'a plucked fall, quieter on average (RMS −29.4 against −24.6)', { before: -24.6, after: -29.4 }),
      noClicksAt('no click where a segment ends', [{ name: 'after', audio: f.after }], f.sampleRate, ENVELOPE_NOTES.flatMap((t) => [t, t + 0.005, t + 0.6])),
    ],
  },
  {
    n: 22,
    name: 'env-swell',
    kind: 'differs',
    events: [0.1, 1.6],
    checks: (f) => {
      const at = (audio: Audio) => {
        const track = envelope(audio, f.sampleRate, 0.001)
        const top = Math.max(...between(track, 0.1, 3))
        return { half: firstReach(track, 0.1, top - 6.02), top: riseEnd(track, 0.1, 1.9) }
      }
      const a = at(need(f))
      const b = at(f.after)
      return [
        { asks: 'a swell that stays low, then rises late (half its level later than the straight line’s)', figures: `half level (−6 dB) at ${a.half.toFixed(3)} → ${b.half.toFixed(3)} s (${signed((b.half - a.half) * 1000, 0)} ms)`, verdict: atLeast(b.half - a.half, 0.1, 0.05), data: { halfSeconds: [a.half, b.half] } },
        { asks: 'and arrives on time (stops rising when the straight line does, within 25 ms)', figures: `stops rising (its slope under a tenth of its steepest) at ${a.top.toFixed(3)} → ${b.top.toFixed(3)} s (${signed((b.top - a.top) * 1000, 0)} ms)`, verdict: within(b.top, a.top, 0.025, 0.01), data: { topSeconds: [a.top, b.top] } },
        noClicksAt('no jump at the top', [{ name: 'after', audio: f.after }], f.sampleRate, [1.6], 0.05),
      ]
    },
  },
  {
    n: 23,
    name: 'env-delay-hold',
    kind: 'differs',
    events: ENVELOPE_NOTES.flatMap((t) => [t + 0.25, t + 0.555, t + 0.6]),
    checks: (f) => {
      const track = envelope(f.after, f.sampleRate)
      const notes = ENVELOPE_NOTES.map((key) => {
        const top = Math.max(...between(track, key, key + 1))
        const onset = firstSound(f.after, f.sampleRate, key)
        // The hold from the attack's end to the decay's start, the window wholly inside it.
        const hold = between(track, key + 0.255 + CARRIER_PERIODS / 2, key + 0.555 - CARRIER_PERIODS / 2)
        return { key, onsetDelay: onset - key, holdSpreadDb: Math.max(...hold) - Math.min(...hold), holdBelowTopDb: top - Math.min(...hold) }
      })
      const late = notes.map((note) => note.onsetDelay)
      return [
        { asks: 'each note starts a quarter second after its key (its first sound within 10 ms of it)', figures: `first sound after the key ${late.map((d) => `${(d * 1000).toFixed(1)}`).join(', ')} ms`, verdict: worst(...late.map((d) => within(d, 0.25, ON_TIME_S, ON_TIME_MARGIN_S))), data: { notes } },
        { asks: 'and sits at full level before it decays (the hold within 1 dB)', figures: `level over the hold within ${notes.map((note) => f2(note.holdSpreadDb)).join(', ')} dB`, verdict: worst(...notes.map((note) => atMost(note.holdSpreadDb, EQUAL_DB, EQUAL_MARGIN_DB))), data: { notes } },
        noClicksAt('no click at either edge', [{ name: 'after', audio: f.after }], f.sampleRate, ENVELOPE_NOTES.flatMap((t) => [t + 0.25, t + 0.555, t + 0.6])),
      ]
    },
  },
  {
    n: 24,
    name: 'env-loop',
    kind: 'differs',
    events: range(0.1, 3.5, 0.2),
    checks: (f) => {
      const track = envelope(f.after, f.sampleRate, 0.001)
      // The peaks of the pulsing while the key is held: local maxima over ±60 ms.
      const peaks: { t: number; db: number }[] = []
      for (let i = 0; i < track.values.length; i++) {
        const t = track.seconds[i] as number
        if (t < 0.15 || t > 3.55) continue
        const v = track.values[i] as number
        if (between(track, t - 0.06, t + 0.06).every((w) => w <= v)) peaks.push({ t, db: v })
      }
      const gaps = peaks.slice(1).map((p, i) => p.t - (peaks[i] as { t: number }).t)
      const clicks = clicksAnywhere(f.after, f.sampleRate, 0.1, 3.6)
      return [
        { asks: 'a steady pulsing while the key is held (no interval between peaks over 2.5% from their mean, their levels within 1 dB)', figures: `${peaks.length} peaks, ${(Math.min(...gaps) * 1000).toFixed(0)} to ${(Math.max(...gaps) * 1000).toFixed(0)} ms apart (mean ${(mean(gaps) * 1000).toFixed(1)}), at most ${(100 * Math.max(...gaps.map((g) => Math.abs(g - mean(gaps)))) / mean(gaps)).toFixed(2)}% from it, their levels within ${f2(Math.max(...peaks.map((p) => p.db)) - Math.min(...peaks.map((p) => p.db)))} dB`, verdict: worst(atMost(Math.max(...gaps.map((g) => Math.abs(g - mean(gaps)))) / mean(gaps), STEADY_SHARE, STEADY_SHARE / 2.5), atMost(Math.max(...peaks.map((p) => p.db)) - Math.min(...peaks.map((p) => p.db)), EQUAL_DB, EQUAL_MARGIN_DB)), data: { peaks, gaps } },
        { ...noClicksAt('no click at each new cycle', [{ name: 'after', audio: f.after }], f.sampleRate, range(0.1, 3.5, 0.2)), data: { clicksAnywhere: clicks } },
      ]
    },
  },
  {
    n: 25,
    name: 'env-retrigger',
    kind: 'differs',
    events: every(0.15, 4).flatMap((t) => [t, t + 0.1]),
    checks: (f) => {
      const times = every(0.15, 4).flatMap((t) => [t, t + 0.1])
      const before = interiorClicks(need(f), f.sampleRate)
      const after = interiorClicks(f.after, f.sampleRate)
      const fresh = after.filter((c) => before.every((b) => Math.abs(b.seconds - c.seconds) > 0.005))
      return [
        noClicksAt('no click on any retrigger in either', [{ name: 'before', audio: need(f) }, { name: 'after', audio: f.after }], f.sampleRate, times),
        { asks: 'no tick in the after that the before does not have', figures: `clicks anywhere: before ${before.length}, after ${after.length}, in the after alone ${fresh.length}${fresh.length ? ` (${fresh.slice(0, 3).map((c) => `${c.seconds.toFixed(3)} s`).join(', ')})` : ''}`, verdict: fresh.length === 0 ? AS : NOT, data: { before, after, fresh } },
      ]
    },
  },
  {
    n: 26,
    name: 'env-velocity',
    kind: 'differs',
    checks: (f) => {
      const levels = (audio: Audio) => {
        const track = envelope(audio, f.sampleRate)
        return [0, 1, 2, 3].map((k) => Math.max(...between(track, k * 1.2, (k + 1) * 1.2)))
      }
      const a = levels(need(f))
      const b = levels(f.after)
      const drops = b.slice(1).map((v, i) => (b[i] as number) - v)
      return [
        { asks: 'before: four equal notes (within 1 dB)', figures: `note levels ${a.map(f1).join(', ')} dBFS (within ${f2(Math.max(...a) - Math.min(...a))} dB)`, verdict: atMost(Math.max(...a) - Math.min(...a), EQUAL_DB, EQUAL_MARGIN_DB), data: { before: a } },
        { asks: 'after: each quieter than the last (by 1 dB at least), the last very soft', figures: `note levels ${b.map(f1).join(', ')} dBFS (drops ${drops.map(f1).join(', ')} dB; the last ${signed((b[3] as number) - (b[0] as number))} dB from the first)`, verdict: atLeast(Math.min(...drops), EQUAL_DB, EQUAL_MARGIN_DB), data: { after: b, drops } },
      ]
    },
  },

  // The LFO.
  {
    n: 27,
    name: 'lfo-phase',
    kind: 'differs',
    events: [1.5, 3, 4.5],
    checks: (f) => {
      const restarts = [0, 1.5, 3, 4.5]
      const tracks = { before: rmsTrack(need(f), f.sampleRate, 0.01, 0.0025), after: rmsTrack(f.after, f.sampleRate, 0.01, 0.0025) }
      const shift = restarts.map((t) => (((modulationPhase(tracks.after, t, 2) - modulationPhase(tracks.before, t, 2)) % 1) + 1) % 1)
      const depth = { before: modulationDepth(tracks.before, 0.25, 1.25), after: modulationDepth(tracks.after, 0.25, 1.25) }
      return [
        { asks: 'each restart begins at another point of the cycle (half a cycle on, the phase 0.5)', figures: `the tremolo's phase after each restart, after against before: ${shift.map(f2).join(', ')} of a cycle`, verdict: worst(...shift.map((s) => within(s, 0.5, 0.05, 0.025))), data: { shift } },
        { asks: 'the same tremolo (its depth within 0.1)', figures: `depth ${f2(depth.before)} → ${f2(depth.after)}`, verdict: within(depth.after, depth.before, DEPTH_ALIKE, 0.05), data: { depth } },
        noClicksAt('no jump at a restart', [{ name: 'before', audio: need(f) }, { name: 'after', audio: f.after }], f.sampleRate, [1.5, 3, 4.5]),
      ]
    },
  },
  {
    n: 28,
    name: 'lfo-fade',
    kind: 'differs',
    events: [2, 4],
    checks: (f) => {
      const cents = (audio: Audio) => {
        const track = pitchTrack(audio, f.sampleRate, { size: 1024, hopSeconds: 0.005, hint: 440 })
        return { seconds: track.seconds, values: Float64Array.from(centsTrack(track.values, 440)) }
      }
      const a = cents(need(f))
      const b = cents(f.after)
      const depth = (track: typeof a, from: number) => ((values) => (Math.max(...values) - Math.min(...values)) / 2)(between(track, from, from + 0.2))
      const grows = (track: typeof a) => [0, 2, 4].map((t) => depth(track, t + 0.03) / depth(track, t + 1.6))
      const step = (track: typeof a, t: number) => Math.max(...between(track, t - 0.02, t + 0.02).slice(1).map((v, i, list) => Math.abs(v - (i === 0 ? (between(track, t - 0.02, t + 0.02)[0] as number) : (list[i - 1] as number)))))
      const ownSteps = (track: typeof a) => Math.max(...Array.from(track.values).slice(1).map((v, i) => Math.abs(v - (track.values[i] as number))).filter((_, i) => [2, 4].every((t) => Math.abs((track.seconds[i] as number) - t) > 0.05)))
      const jumps = { before: [2, 4].map((t) => step(a, t)), after: [2, 4].map((t) => step(b, t)), ownBefore: ownSteps(a), ownAfter: ownSteps(b) }
      return [
        { asks: 'after: each note starts steady and the vibrato grows in (its first cycle under a quarter of its full depth; the before’s full from the start)', figures: `first cycle's depth against the full: before ${grows(a).map(f2).join(', ')}; after ${grows(b).map(f2).join(', ')} (full depth ${f1(depth(b, 1.6))} cents)`, verdict: worst(...grows(b).map((g) => atMost(g, 0.25, 0.05)), ...grows(a).map((g) => atLeast(g, 0.75, 0.05))), data: { before: grows(a), after: grows(b) } },
        { asks: 'no pitch jump at the restart (no step at 2 s and 4 s larger than the vibrato’s own steps)', figures: `largest step of the pitch track (5 ms apart) at the restarts: before ${jumps.before.map(f1).join(', ')}, after ${jumps.after.map(f1).join(', ')} cents; elsewhere at most ${f1(jumps.ownBefore)} and ${f1(jumps.ownAfter)}`, verdict: worst(...jumps.after.map((j) => atMost(j, jumps.ownAfter, 2))), data: jumps },
      ]
    },
  },
  {
    n: 29,
    name: 'lfo-smooth',
    kind: 'differs',
    checks: (f) => {
      const glide = (audio: Audio) => {
        const track = pitchTrack(audio, f.sampleRate, { size: 1024, hopSeconds: 0.005, hint: 440 })
        const cents = centsTrack(track.values, 440)
        return { fastest: Math.max(...cents.slice(1).map((v, i) => Math.abs(v - (cents[i] as number)) / 5)), low: Math.min(...cents), high: Math.max(...cents) }
      }
      const a = glide(need(f))
      const b = glide(f.after)
      const clicks = interiorClicks(f.after, f.sampleRate)
      return [
        { asks: 'before steps, after glides (faster and slower than 5 cents a ms), between the same kind of values', figures: `fastest pitch change: before ${f1(a.fastest)}, after ${f1(b.fastest)} cents/ms; range before ${f1(a.low)} to ${f1(a.high)}, after ${f1(b.low)} to ${f1(b.high)} cents`, verdict: worst(atLeast(a.fastest, GLIDE_CENTS_PER_MS, 1), atMost(b.fastest, GLIDE_CENTS_PER_MS, 1)), data: { before: a, after: b } },
        { asks: 'no kink or click in the after (a click by the detector; a kink in the pitch is not measured)', figures: `${clicks.length} clicks in the after (its first and last 20 ms aside)`, verdict: clicks.length === 0 ? AS : NOT, data: { clicks } },
      ]
    },
  },
  {
    n: 30,
    name: 'lfo-one-shot',
    kind: 'differs',
    events: [2, 5, 8],
    checks: (f) => {
      const bright = (audio: Audio) => bandTrack(audio, f.sampleRate, 2000, 20000, 2048, 512)
      const a = bright(need(f))
      const b = bright(f.after)
      const keys = [0, 3, 6]
      const held = keys.map((k) => ({ before: mean(between(a, k + 2.2, k + 2.9)), after: mean(between(b, k + 2.2, k + 2.9)), afterPeak: Math.max(...between(b, k, k + 2.1)) }))
      return [
        { asks: 'before the sweep repeats; after one sweep after each key, then it stays bright (above 2 kHz, 2.2 to 2.9 s after each key: within 3 dB of the sweep’s top, and 6 dB over the before’s)', figures: held.map((h, i) => `key ${i + 1}: after ${f1(h.after)} (top ${f1(h.afterPeak)}), before ${f1(h.before)} dB`).join('; '), verdict: worst(...held.flatMap((h) => [atLeast(h.after - h.afterPeak, -3, 1), atLeast(h.after - h.before, 6, 2)])), data: { held } },
        noClicksAt('no jump when it holds', [{ name: 'after', audio: f.after }], f.sampleRate, [2, 5, 8]),
      ]
    },
  },
  {
    n: 31,
    name: 'lfo-seed',
    kind: 'differs',
    checks: (f) => {
      const cents = (audio: Audio) => centsTrack(pitchTrack(audio, f.sampleRate, { size: 1024, hopSeconds: 0.01, hint: 440 }).values, 440)
      const a = cents(need(f))
      const b = cents(f.after)
      const rms = Math.sqrt(mean(a.map((v, i) => (v - (b[i] as number)) ** 2)))
      const spread = (values: number[]) => Math.sqrt(mean(values.map((v) => (v - mean(values)) ** 2)))
      return [
        { asks: 'two different but equally random tunes', figures: `the pitch tracks differ by ${f1(rms)} cents RMS (r ${f2(correlation(a, b))}); each moves by ${f1(spread(a))} and ${f1(spread(b))} cents RMS`, verdict: atLeast(rms, DIFFERENT_CENTS, 10), data: { rmsCents: rms, r: correlation(a, b), spread: [spread(a), spread(b)] } },
        { asks: 'each file is the same every time it is made', figures: 'one render of each in the folder: needs a second render (the golden check holds the renders’ determinism)', verdict: UNMEASURED, data: {} },
      ]
    },
  },
  {
    n: 32,
    name: 'lfo-voices',
    kind: 'differs',
    checks: (f) => {
      const r = (audio: Audio) => {
        const low = centsTrack(pitchTrack(audio, f.sampleRate, { size: 8192, hopSeconds: 0.04, hint: noteHz(60) }).values, noteHz(60))
        const high = centsTrack(pitchTrack(audio, f.sampleRate, { size: 8192, hopSeconds: 0.04, hint: noteHz(64) }).values, noteHz(64))
        return correlation(low, high)
      }
      const a = r(need(f))
      const b = r(f.after)
      return [{ asks: 'before the two move together, after apart (the correlation of their pitches at least 0.9, then at most 0.5)', figures: `correlation of the two tones' pitch tracks: before ${f2(a)}, after ${f2(b)}`, verdict: worst(atLeast(a, TOGETHER_R, R_MARGIN), atMost(b, APART_R, R_MARGIN * 2)), data: { r: [a, b] } }]
    },
  },
  {
    n: 33,
    name: 'lfo-fade-retrigger',
    kind: 'fault gone',
    events: range(0.75, 5.25, 0.75),
    checks: (f) => {
      const times = range(0.75, 5.25, 0.75)
      return [faultClicks(f, 'a click at each restart before, none after', times), otherWayRound(f, 'nothing else changed', times)]
    },
  },

  // The comb.
  {
    n: 34,
    name: 'comb-in-tune',
    kind: 'differs',
    checks: (f) => {
      const notes = [48, 60, 72, 84, 96, 69 + 12 * Math.log2(4000 / 440)]
      const off = notes.map((note, k) => {
        const at = (audio: Audio) => frequencyOf(audio[0] as Float32Array, f.sampleRate, { settle: Math.round((k + 0.02) * f.sampleRate), size: 8192, hint: noteHz(note) })
        return centsBetween(at(f.after), at(need(f)))
      })
      return [
        { asks: 'the plucks at the sines’ pitches, the high ones too (within 5 cents)', figures: `pluck against sine: ${off.map((c) => signed(c, 2)).join(', ')} cents (C3 to C7, 4 kHz)`, verdict: worst(...off.map((c) => atMost(Math.abs(c), CENTS, CENTS_MARGIN))), data: { cents: off } },
        statedRms(f, 'the plucks are quieter (RMS −40 dBFS)', { after: -40 }),
      ]
    },
  },
  {
    n: 35,
    name: 'comb-position',
    kind: 'differs',
    checks: (f) => {
      const evenAgainstOdd = (audio: Audio) => {
        const h = harmonicsOf(audio, f.sampleRate, 220, 2400, 9)
        return mean([2, 4, 6, 8].map((k) => h[k - 1] as number)) - mean([3, 5, 7, 9].map((k) => h[k - 1] as number))
      }
      const a = evenAgainstOdd(need(f))
      const b = evenAgainstOdd(f.after)
      const pitch = (audio: Audio) => frequencyOf(audio[0] as Float32Array, f.sampleRate, { settle: 2400, size: 65536, hint: 220 })
      const cents = centsBetween(pitch(f.after), pitch(need(f)))
      return [
        { asks: 'every second partial gone (the even ones 20 dB under the odd)', figures: `harmonics 2, 4, 6, 8 against 3, 5, 7, 9: before ${signed(a)} dB, after ${signed(b)} dB`, verdict: atMost(b, PARTIAL_GONE_DB, PARTIAL_MARGIN_DB), data: { evenAgainstOddDb: [a, b] } },
        { asks: 'the same pitch', figures: `after against before ${signed(cents, 2)} cents`, verdict: atMost(Math.abs(cents), CENTS, CENTS_MARGIN), data: { cents } },
        { ...statedRms(f, 'about 3 dB quieter', { change: -3 }), verdict: within(rmsDb(f.after) - rmsDb(need(f)), -3, 1, 0.5) },
      ]
    },
  },
  {
    n: 36,
    name: 'comb-jump-down',
    kind: 'differs',
    events: [1],
    checks: (f) => {
      const hf = (from: number, to: number) => bandLevelDb(averageSpectrum(f.after, f.sampleRate, 1024, Math.round(from * f.sampleRate), Math.round(to * f.sampleRate)), 8000, 24000)
      const pre = hf(0.9, 1.0)
      const post = hf(1.0, 1.1)
      // A level under the threshold of hearing at the playback level is not heard, whatever it is against the before.
      const quiet = quietestInBandDbSpl(8000, f.sampleRate / 2)
      const unheard = Math.max(pre, post) + PLAYBACK_DB_SPL < quiet
      const pitch = (from: number, hint: number) => frequencyOf(f.after[0] as Float32Array, f.sampleRate, { settle: Math.round(from * f.sampleRate), size: 16384, hint })
      const a = centsBetween(pitch(0.5, 110), 110)
      const b = centsBetween(pitch(1.2, 55), 55)
      return [
        noClicksAt('a quick bend down, no click', [{ name: 'after', audio: f.after }], f.sampleRate, [1], 0.02),
        { asks: 'the highs stay clean (no more above 8 kHz in the 100 ms after the jump than in the 100 ms before; −69.9 in the tests)', figures: `above 8 kHz ${f1(pre)} before the jump, ${f1(post)} dB after (${signed(post - pre)}; ${f1(-69.9 - post)} dB under the page's −69.9, and at ${PLAYBACK_DB_SPL} dB SPL for full scale about ${f1(post + PLAYBACK_DB_SPL)} dB SPL, ${unheard ? 'under' : 'over'} the threshold of hearing there, ${f1(quiet)} dB SPL at its lowest)`, verdict: unheard ? AS : atMost(post - pre, 0, LEVEL_MARGIN_DB), data: { highDb: [pre, post], quietDbSpl: quiet } },
        { asks: 'an octave down (110 Hz to 55 Hz)', figures: `${signed(a, 2)} cents from 110 Hz before, ${signed(b, 2)} from 55 Hz after`, verdict: worst(atMost(Math.abs(a), CENTS, CENTS_MARGIN), atMost(Math.abs(b), CENTS, CENTS_MARGIN)), data: { cents: [a, b] } },
      ]
    },
  },
  {
    n: 37,
    name: 'comb-jump-up',
    kind: 'differs',
    events: [1],
    checks: (f) => {
      const track = bandTrack(f.after, f.sampleRate, 8000, 24000, 1024, 240)
      const pre = mean(between(track, 0.9, 0.99))
      const burst = Math.max(...between(track, 1.0, 1.2))
      const lasting = between(track, 1.0, 2.0).filter((v) => v > pre + 10).length * (240 / f.sampleRate)
      return [
        noClicksAt('a quick bend up, no click', [{ name: 'after', audio: f.after }], f.sampleRate, [1], 0.02),
        taste('the highs brighten briefly (−20 to −27 dBFS above 8 kHz in the tests): a harsh burst?', `above 8 kHz ${f1(pre)} dB before the jump, ${f1(burst)} at most after it, over 10 dB above the before for ${(lasting * 1000).toFixed(0)} ms`, { preDb: pre, burstDb: burst, secondsAbove: lasting }),
      ]
    },
  },
  {
    n: 38,
    name: 'comb-4k-damped',
    kind: 'tripwire',
    checks: (f) => {
      const ring = (audio: Audio) =>
        [0, 1, 2, 3].map((p) => {
          const signal = audio[0] as Float32Array
          const burst = rmsDb(audio, Math.round(p * f.sampleRate), Math.round((p + 0.01) * f.sampleRate))
          const track = rmsTrack(audio, f.sampleRate, 0.0005, 0.00025)
          const end = between(track, p + 0.01, p + 0.5)
          const gone = end.findIndex((v) => v < burst - 40)
          const pitch = frequencyOf(signal, f.sampleRate, { settle: Math.round(p * f.sampleRate), size: 1024, hint: 4000 })
          return { ringMs: gone < 0 ? Infinity : gone * 0.25, cents: centsBetween(pitch, 4000) }
        })
      const a = ring(need(f))
      const b = ring(f.after)
      const worstCents = Math.max(...b.map((r) => Math.abs(r.cents)))
      return [{ asks: 'at damping 0.9 a click with no pitch; a problem: a pitch you can hear, and it is wrong', figures: `the ring 40 dB down after the burst in ${a.map((r) => f1(r.ringMs)).join(', ')} ms before, ${b.map((r) => f1(r.ringMs)).join(', ')} ms after; the resonance's pitch from 4 kHz before ${a.map((r) => signed(r.cents)).join(', ')}, after ${b.map((r) => signed(r.cents)).join(', ')} cents`, verdict: atMost(worstCents, CENTS, CENTS_MARGIN) === AS ? AS : TASTE, data: { before: a, after: b } }]
    },
  },

  // The tripwires.
  {
    n: 39,
    name: 'drive-full-scale',
    kind: 'tripwire',
    checks: (f) => {
      const before = need(f)
      const gain = 10 ** ((rmsDb(before) - rmsDb(f.after)) / 20)
      const matched = f.after.map((channel) => channel.map((v) => v * gain))
      const model = audibility(before, matched, f.sampleRate)
      const differs = sameVerdict(alike(before, matched, f.sampleRate))
      const thd = (audio: Audio) => 10 * Math.log10(harmonicsOf(audio, f.sampleRate, 110, 4800, 10).slice(1).reduce((total, db) => total + 10 ** (db / 10), 0))
      return [
        statedRms(f, 'a full-scale sine comes out 33 dB down (RMS −36.1 against −3.1)', { before: -3.1, after: -36.1 }),
        { asks: 'a problem: drive that only sounds like a volume knob (level-matched, does it differ audibly?)', figures: `the after raised by ${f1(toDb(gain))} dB to the before's RMS, the model: ${nmrText(model)}; harmonics 2 to 10 against the fundamental ${f1(thd(before))} → ${f1(thd(f.after))} dB; by every reading ${differs.verdict}`, verdict: differs.verdict === 'different' ? AS : differs.verdict === 'open' ? NEAR : NOT, data: { gainDb: toDb(gain), ...nmrData(model), thdDb: [thd(before), thd(f.after)] } },
      ]
    },
  },
  {
    n: 40,
    name: 'sync-2.7',
    kind: 'tripwire',
    checks: (f) => {
      const d = describeDifference(need(f), f.after, f.sampleRate, { fundamental: C6, settle: 4800 })
      const model = audibility(f.after, need(f), f.sampleRate)
      const inaudible = SAME_VERDICT[sameVerdict(alike(f.after, need(f), f.sampleRate)).verdict]
      return [{ asks: 'are synced leads harsh at Normal? (does Normal differ audibly from High)', figures: `aliasing in band (C6): Normal ${f1(d.aliasing?.before.inBand ?? NaN)}, High ${f1(d.aliasing?.after.inBand ?? NaN)} dB; the model, High as reference: ${nmrText(model)}`, verdict: inaudible === AS ? AS : TASTE, data: { aliasing: d.aliasing, ...nmrData(model) } }]
    },
  },
  {
    n: 41,
    name: 'high-chord',
    kind: 'tripwire',
    checks: (f) => {
      const before = need(f)
      const a = samplePeakDb(before)
      const b = samplePeakDb(f.after)
      const tp = truePeakDb(f.after)
      const model = audibility(before, f.after, f.sampleRate)
      return [
        { asks: 'High peaks 0.3 dB higher', figures: `sample peak ${f2(a)} → ${f2(b)} dBFS (${signed(b - a, 2)}; page +0.3)`, verdict: within(b - a, 0.3, STATED_DB, STATED_MARGIN_DB), data: { samplePeak: [a, b] } },
        { asks: 'a problem: High clips (true peak over 0 dBTP)', figures: `High's true peak ${f2(tp)} dBTP (Normal ${f2(truePeakDb(before))})`, verdict: atMost(tp, 0, 0.5), data: { truePeak: tp } },
        ((verdict) => ({ asks: 'a problem: High sounds harder', figures: `Normal as reference: ${alikeText(verdict)}`, verdict: verdict.verdict === 'same' ? AS : TASTE, data: { readings: verdict.readings, ...nmrData(model) } }))(sameVerdict(alike(before, f.after, f.sampleRate))),
      ]
    },
  },
  {
    n: 42,
    name: 'high-dry-wet',
    kind: 'tripwire',
    checks: (f) => {
      const d = describeDifference(need(f), f.after, f.sampleRate)
      const notch = d.bandsDb.filter((band) => band.centre >= 6300 && band.centre <= 16000)
      const reading = alike(need(f), f.after, f.sampleRate)
      const verdict = sameVerdict(reading)
      return [
        statedRms(f, 'at High the mix notches near 10 kHz (RMS −22.2 against −19.7)', { before: -19.7, after: -22.2 }),
        { asks: 'a problem: audibly duller at High (does High differ audibly from Normal)', figures: `third-octave bands 6.3–16 kHz, High against Normal: ${notch.map((band) => `${band.centre / 1000}k ${signed(band.db)}`).join(', ')} dB; Normal as reference: ${alikeText(verdict)}`, verdict: SAME_VERDICT[verdict.verdict], data: { bandsDb: notch, ...alikeData(reading, verdict) } },
      ]
    },
  },
  {
    n: 43,
    name: 'pad-kick',
    kind: 'tripwire',
    checks: (f) => {
      const track = bandTrack(f.after, f.sampleRate, 300, 2000, 2048, 480)
      const baseline = between(track, 3.0, 3.9).sort((x, y) => x - y)[Math.floor(between(track, 3.0, 3.9).length / 2)] as number
      const rise = Math.max(...between(track, 4.05, 5.5)) - baseline
      const own = between(track, 0.5, 3.95)
      const ownPeak = Math.max(...own)
      const ownTrough = Math.min(...own)
      const afterPeak = Math.max(...between(track, 4.05, 5.5))
      // The pad's own level beats (its fifths and octaves are equal-tempered): with no file of the pad alone, a swell cannot be told
      // from the beat it rides on.
      return [{ asks: 'a swell of 2 to 4 dB for about 0.6 s after the kick; a problem: a longer or bigger swell', figures: `300 Hz–2 kHz in 43 ms frames: before the kick the pad's own level moves between ${f1(ownTrough)} and ${f1(ownPeak)} dB (a beat of ${f1(ownPeak - ownTrough)} dB, about 1.5 s apart); after it at most ${f1(afterPeak)} dB, ${signed(afterPeak - ownPeak)} dB over the pad's own peaks. No file of the pad alone, so the swell is not told from the beat`, verdict: UNMEASURED, data: { baselineDb: baseline, riseDb: rise, ownPeakDb: ownPeak, ownTroughDb: ownTrough, afterPeakDb: afterPeak } }]
    },
  },
  {
    n: 44,
    name: 'start-from-rest',
    kind: 'tripwire',
    events: every(0.5, 4),
    checks: (f) => {
      const starts = every(0.5, 4)
      const a = readingsAt(need(f), f.sampleRate, starts)
      const b = readingsAt(f.after, f.sampleRate, starts)
      // The problem is a start that clicks in the after and not in the before.
      const fresh = b.map((r, i) => (r.prominenceDb <= CLICK_PROMINENCE_DB - CLICK_MARGIN_DB ? AS : (a[i] as { isClick: boolean }).isClick ? AS : atMost(r.prominenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB)))
      const first = starts.map((t) => {
        const from = Math.round(t * f.sampleRate)
        let peak = 0
        for (let i = from; i < from + 46; i++) peak = Math.max(peak, Math.abs((f.after[0] as Float32Array)[i] as number))
        return peak / 0.5
      })
      return [
        { asks: 'a problem: a click at the note’s start in the after that the before has not', figures: `prominence at the 8 starts: before ${a.map((r) => f1(r.prominenceDb)).join(', ')}; after ${b.map((r) => f1(r.prominenceDb)).join(', ')} dB (a click from ${CLICK_PROMINENCE_DB})`, verdict: worst(...fresh), data: { before: a.map((r) => r.prominenceDb), after: b.map((r) => r.prominenceDb) } },
        { asks: 'the first edge is not band-limited, a first peak of 1.22', figures: `the after's first period's peak, against its half scale: ${first.map(f2).join(', ')}`, verdict: worst(...first.map((p) => within(p, 1.22, 0.05, 0.025))), data: { firstPeak: first } },
      ]
    },
  },
  {
    n: 45,
    name: 'osc-retrigger',
    kind: 'differs',
    checks: (f) => {
      const starts = every(NOTE_GAP, 4)
      const differences = (audio: Audio) => {
        const signal = audio[0] as Float32Array
        const at = (t: number) => signal.subarray(Math.round(t * f.sampleRate), Math.round(t * f.sampleRate) + 240)
        const first = at(starts[0] as number)
        const level = rmsDb([Float32Array.from(first)])
        return starts.slice(1).map((t) => rmsDb([Float32Array.from(at(t), (v, i) => v - (first[i] as number))]) - level)
      }
      const a = differences(need(f))
      const b = differences(f.after)
      return [{ asks: 'after every attack alike (each note’s first 5 ms 30 dB or more under the first note’s against its difference from it); before, each differs a little', figures: `difference from the first note's attack, against it: before ${f1(Math.min(...a))} to ${f1(Math.max(...a))} dB, after ${f1(Math.min(...b))} to ${f1(Math.max(...b))} dB`, verdict: worst(atMost(Math.max(...b), -30, 3), atLeast(Math.max(...a), Math.max(...b) + 3, 0)), data: { before: a, after: b } }]
    },
  },

  // Step 13's faults.
  {
    n: 46,
    name: 'steal-chord',
    kind: 'fault gone',
    events: range(1, 5.5, 0.5),
    checks: (f) => {
      const changes = range(1, 5.5, 0.5)
      const corner = (audio: Audio) => Math.max(...readingsAt(audio, f.sampleRate, changes).map((r) => r.cornerDbfs))
      return [
        faultClicks(f, 'before a click at every chord change from the third, after none', changes),
        { asks: 'the sharpest corner −20.9 → −55.0 dBFS', figures: `sharpest corner within 10 ms of a change ${f1(corner(need(f)))} → ${f1(corner(f.after))} dBFS`, verdict: worst(within(corner(need(f)), -20.9, STATED_DB, STATED_MARGIN_DB), within(corner(f.after), -55, STATED_DB, STATED_MARGIN_DB)), data: { cornerDbfs: [corner(need(f)), corner(f.after)] } },
        otherWayRound(f, 'nothing else changed', range(0, 5.5, 0.5).flatMap((t) => [t, t + 0.4])),
      ]
    },
  },
  {
    n: 47,
    name: 'mute',
    kind: 'fault gone',
    events: [...SWITCHES, ...SWITCHES.map((t) => t + 7)],
    checks: (f) => {
      const times = [...SWITCHES, ...SWITCHES.map((t) => t + 7)]
      const step = (audio: Audio) => Math.max(...readingsAt(audio, f.sampleRate, SWITCHES, 0.005).map((r) => r.stepDbfs))
      return [
        faultClicks(f, 'before a click at each mute and unmute, after none', times),
        { asks: 'the sine’s step at a switch 0.66 → 0.023', figures: `largest step within 5 ms of a switch of the sine ${f1(step(need(f)))} → ${f1(step(f.after))} dBFS (page ${f1(toDb(0.66))} → ${f1(toDb(0.023))})`, verdict: worst(within(step(need(f)), toDb(0.66), STATED_DB, STATED_MARGIN_DB), within(step(f.after), toDb(0.023), STATED_DB, STATED_MARGIN_DB)), data: { stepDbfs: [step(need(f)), step(f.after)] } },
        otherWayRound(f, 'nothing else changed (a mute that sounds late)', times),
      ]
    },
  },
  {
    n: 48,
    name: 'solo',
    kind: 'fault gone',
    events: SWITCHES,
    checks: (f) => {
      const step = (audio: Audio) => Math.max(...readingsAt(audio, f.sampleRate, SWITCHES, 0.005).map((r) => r.stepDbfs))
      return [
        faultClicks(f, 'before a click on the low tone each time, after none', SWITCHES),
        { asks: 'the step at a switch 0.40–0.41 → 0.027', figures: `largest step within 5 ms of a switch ${f1(step(need(f)))} → ${f1(step(f.after))} dBFS (page ${f1(toDb(0.41))} → ${f1(toDb(0.027))})`, verdict: worst(within(step(need(f)), toDb(0.41), STATED_DB, STATED_MARGIN_DB), within(step(f.after), toDb(0.027), STATED_DB, STATED_MARGIN_DB)), data: { stepDbfs: [step(need(f)), step(f.after)] } },
        otherWayRound(f, 'nothing else changed', SWITCHES),
      ]
    },
  },
  {
    n: 49,
    name: 'predelay-sweep',
    kind: 'fault gone',
    checks: (f) => {
      const moving = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((t) => [t, t + 0.5] as const)
      const inside = (t: number) => moving.some(([from, to]) => t >= from && t < to)
      const crackle = (audio: Audio) => summarise(partAudibility(audio, f.sampleRate, (bin) => bin < 4000), inside)
      const a = crackle(need(f))
      const b = crackle(f.after)
      const energy = (audio: Audio) => mean(moving.map(([from, to]) => bandLevelDb(averageSpectrum(audio, f.sampleRate, 1024, Math.round(from * f.sampleRate), Math.round(to * f.sampleRate)), 4000, 24000)))
      const own = offHarmonicAudibility(f.after, f.sampleRate, () => 220)
      const bend = summarise(own, inside)
      // While the predelay is held: from 0.1 s after a sweep (the after's glide is 0.1 s) to 0.05 s before the next.
      const held = (t: number) => moving.every(([from, to]) => t < from - 0.05 || t > to + 0.1)
      // The before's crackle rings on in the reverb through each hold (above 4 kHz it falls from about −57 to −88 dB over the first),
      // so a before-against-after reading there hears the fault's own tail. What the row asks of the after is read on its own: nothing
      // off the tone's harmonics while held, and the tone's level (150–300 Hz) as the before's.
      const heldSpans = moving.map(([, to], i) => [to + 0.1, (moving[i + 1]?.[0] ?? 7) - 0.05] as const)
      const toneLevel = (audio: Audio) => mean(heldSpans.map(([from, to]) => bandLevelDb(averageSpectrum(audio, f.sampleRate, 4096, Math.round(from * f.sampleRate), Math.round(to * f.sampleRate)), 150, 300)))
      // The holds after the first sweep, the file's last 50 ms aside (it stops on a cut). The first hold, before any sweep, is read
      // against the before, which has no crackle yet; both renders run on the same timeline, so they are not lined up.
      const end = (f.after[0] as Float32Array).length / f.sampleRate - 0.05
      const afterHeld = summarise(own, (t) => held(t) && t > 1 && t < end)
      const firstReading = alike(f.after, need(f), f.sampleRate, { align: false, keep: (t) => t < 0.5 - 0.05 })
      const first = sameVerdict(firstReading)
      const pair = summarise(audibility(f.after, need(f), f.sampleRate, { align: false }), held)
      const tone = [toneLevel(need(f)), toneLevel(f.after)] as const
      return [
        { asks: 'before a crackle while it moves, after smooth (above 4 kHz, under the mask of what is below it)', figures: `the part above 4 kHz while the predelay moves: before ${nmrText(a)}; after ${nmrText(b)}; its level ${f1(energy(need(f)))} → ${f1(energy(f.after))} dB (page −59.5 → −115.5)`, verdict: worst(atLeast(a.worstDb, NMR_DB, NMR_MARGIN_DB), nmrAtMost(b, own.hopSeconds)), data: { before: nmrData(a), after: nmrData(b), energyDb: [energy(need(f)), energy(f.after)] } },
        taste('with a slight bend in pitch while it moves', `the after's energy off 220 Hz while it moves, under the tone's mask: ${nmrText(bend)}`, nmrData(bend)),
        {
          asks: 'nothing else changed (while the predelay is held: the same as the before until the first sweep, then nothing off the tone in the after, the tone as loud)',
          figures: `before the first sweep (0 to 0.45 s), the after as reference, not lined up: ${alikeText(first)}; in the later holds (from 0.1 s after a sweep to 0.05 s before the next) the after's energy off 220 Hz under the tone's mask: ${nmrText(afterHeld)}; the tone (150–300 Hz) over the holds ${f1(tone[0])} → ${f1(tone[1])} dB (${signed(tone[1] - tone[0])}); for the record, the model over all the holds, which hears the before's crackle ringing on in the reverb: ${nmrText(pair)}`,
          // The tone's level is a level: held to the level heard as equal, not to the loudness threshold.
          verdict: worst(SAME_VERDICT[first.verdict], nmrAtMost(afterHeld, own.hopSeconds), atMost(Math.abs(tone[1] - tone[0]), EQUAL_DB, EQUAL_MARGIN_DB)),
          data: { first: alikeData(firstReading, first), afterHeld: nmrData(afterHeld), toneDb: tone, pair: nmrData(pair) },
        },
      ]
    },
  },
  {
    n: 50,
    name: 'organ-stab',
    kind: 'fault gone',
    events: [4, 8],
    checks: (f) => [faultClicks(f, 'the clicks at 4.0 s and 8.0 s are gone', [4, 8], 0.02), otherWayRound(f, 'the rest sounds the same', [4, 8], 0.1)],
  },
  {
    n: 51,
    name: 'predelay-jump',
    kind: 'question',
    events: [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13],
    checks: (f) => {
      const jumps = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13]
      const fundamentalAt = (t: number) => (t < 7 ? noteHz(58) : noteHz(119))
      const side = (audio: Audio) => {
        const model = offHarmonicAudibility(audio, f.sampleRate, fundamentalAt)
        const residual = offHarmonicResidual(audio, f.sampleRate, fundamentalAt)
        const perJump = jumps.map((t) => {
          const s = summarise(model, (u) => u >= t && u < t + 0.6)
          const settled = summarise(model, (u) => u >= t + 0.6 && u < t + 0.95)
          const loud = loudness(residual.map((channel) => channel.subarray(Math.round(t * f.sampleRate), Math.round((t + 0.6) * f.sampleRate))), f.sampleRate).momentaryMax
          return { t, worstDb: s.worstDb, secondsAbove: s.secondsAbove, settledDb: settled.worstDb, residualLufs: loud }
        })
        const clicks = clickSummary(audio, f.sampleRate, jumps, 0.02)
        return { perJump, clicks }
      }
      const a = side(need(f))
      const b = side(f.after)
      const text = (s: ReturnType<typeof side>, of: 'saw' | 'sine') => {
        const part = s.perJump.filter((j) => (of === 'saw' ? j.t < 7 : j.t > 7))
        return `${of}: worst NMR ${f1(Math.max(...part.map((j) => j.worstDb)))} dB (mean of the jumps ${f1(mean(part.map((j) => j.worstDb)))}), above 0 dB ${f2(mean(part.map((j) => j.secondsAbove)))} s a jump, its loudest 400 ms ${f1(Math.max(...part.map((j) => j.residualLufs)))} LUFS`
      }
      return [
        taste('which is worse, the tick (before) or the swoop (after)? Both off the tone’s harmonics, in the 0.6 s after each jump', `before: ${text(a, 'saw')}; ${text(a, 'sine')}. after: ${text(b, 'saw')}; ${text(b, 'sine')}`, { before: a.perJump, after: b.perJump }),
        { asks: 'neither shows as a step in the wave', figures: `${clickText('before', a.clicks, jumps.length)}; ${clickText('after', b.clicks, jumps.length)}`, verdict: worst(atMost(a.clicks.maxProminenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB), atMost(b.clicks.maxProminenceDb, CLICK_PROMINENCE_DB, CLICK_MARGIN_DB)), data: { before: a.clicks.maxProminenceDb, after: b.clicks.maxProminenceDb } },
      ]
    },
  },
]

// ---------------------------------------------------------------------------------------------------------------------------------
// Running them

interface HealthRead {
  readonly file: string
  readonly health: Omit<Health, 'clicks'> & { readonly clickCount: number }
  /** Clicks no check of the row read (over 20 ms from every time it read), and whether the other file of the pair has one there. */
  readonly unasked: { seconds: number; channel: number; prominenceDb: number; kind: string; inOther: boolean }[]
}
interface RowResult {
  readonly n: number
  readonly name: string
  readonly kind: Kind
  readonly checks: readonly Check[]
  readonly health: readonly HealthRead[]
  readonly seconds: number
}

const started = performance.now()
const results: RowResult[] = []
for (const row of rows) {
  const t0 = performance.now()
  const number = String(row.n).padStart(2, '0')
  const beforeFile = `${number}-${row.name}-before.wav`
  const afterFile = `${number}-${row.name}-after.wav`
  const after = read(afterFile)
  if (after === null) throw new Error(`${afterFile} is not there`)
  const before = read(beforeFile)
  const files: Files = { after: after.channels, sampleRate: after.sampleRate, ...(before ? { before: before.channels } : {}) }
  const checks = row.checks(files)
  const sides = [...(before ? [{ file: beforeFile, audio: before.channels, other: after.channels }] : []), { file: afterFile, audio: after.channels, other: before?.channels }]
  const health = sides.map(({ file, audio, other }): HealthRead => {
    const { clicks, ...rest } = fileHealth(audio, files.sampleRate)
    const otherClicks = other ? fileHealth(other, files.sampleRate).clicks : []
    const unasked = clicks
      .filter((click) => (row.events ?? []).every((t) => Math.abs(click.seconds - t) > 0.02))
      .map((click) => ({ seconds: click.seconds, channel: click.channel, prominenceDb: click.prominenceDb, kind: click.kind, inOther: otherClicks.some((o) => Math.abs(o.seconds - click.seconds) <= 0.005) }))
    return { file, health: { ...rest, clickCount: clicks.length }, unasked }
  })
  results.push({ n: row.n, name: row.name, kind: row.kind, checks, health, seconds: (performance.now() - t0) / 1000 })
  console.error(`${number} ${row.name}: ${checks.map((c) => c.verdict).join(', ')} (${((performance.now() - t0) / 1000).toFixed(1)} s)`)
}

const label = ['a', 'b', 'c', 'd']
const cell = (text: string): string => text.replaceAll('|', '\\|')
console.log('| # | Row | Kind | Asks | Measured | Verdict |')
console.log('|---|---|---|---|---|---|')
for (const r of results) {
  const many = r.checks.length > 1
  const tag = (i: number) => (many ? `(${label[i]}) ` : '')
  console.log(`| ${r.n} | \`${r.name}\` | ${r.kind} | ${cell(r.checks.map((c, i) => `${tag(i)}${c.asks}`).join('; '))} | ${cell(r.checks.map((c, i) => `${tag(i)}${c.figures}`).join('; '))} | ${r.checks.map((c, i) => `${tag(i)}${c.verdict}`).join('; ')} |`)
}
const all = results.flatMap((r) => r.checks.map((c) => ({ row: r.n, verdict: c.verdict })))
const count = (v: Verdict) => all.filter((c) => c.verdict === v).length
console.log('')
console.log(`${results.length} rows, ${all.length} checks: ${count(AS)} as expected, ${count(NOT)} not as expected, ${count(TASTE)} open: taste, ${count(NEAR)} open: near the threshold, ${count(UNMEASURED)} not measured.`)
for (const v of [NOT, NEAR, UNMEASURED]) console.log(`${v}: rows ${[...new Set(all.filter((c) => c.verdict === v).map((c) => c.row))].join(', ') || 'none'}`)
console.log('')
console.log('File health:')
for (const r of results) {
  for (const h of r.health) {
    const parts = [...h.health.flags, ...(h.unasked.length ? [`${h.unasked.length} clicks no check reads (${h.unasked.filter((u) => u.inOther).length} also in the other file): ${h.unasked.slice(0, 4).map((u) => `${u.seconds.toFixed(3)} s ${f1(u.prominenceDb)} dB ${u.kind}`).join(', ')}`] : [])]
    if (parts.length) console.log(`  ${h.file}: ${parts.join('; ')}`)
  }
}
const seconds = (performance.now() - started) / 1000
console.log(`\n${results.length} rows in ${seconds.toFixed(1)} s`)
const finite = (_: string, value: unknown) => (typeof value === 'number' && !Number.isFinite(value) ? String(value) : value instanceof Float64Array || value instanceof Float32Array ? undefined : value)
writeFileSync(outFile, `${JSON.stringify({ folder, playbackDbSpl: PLAYBACK_DB_SPL, seconds, results }, finite, 2)}\n`)
