/**
 * The owner's first listening check of I5 (plan decision 26): lays out `renders/listening-i5-1/` with, per item,
 * `NN-<name>-before.wav` and `NN-<name>-after.wav`. An item is a pair of reference renders copied from two sets (I4b's, before I5,
 * and the set after steps 5 and 6) or a short demo this script renders from one node alone (`tests/harness/quality-drive.ts`), for a
 * case the reference set does not have. `docs/measurements/engine-pi-i5/listening-1.md` lists the items in this order; keep them in step.
 *
 * Demos are 32-bit float WAVs at 48 kHz like the reference set, not normalised: levels are as the node gives them, scaled down
 * where a demo would otherwise reach 0 dBFS (each says so below), and the script stops if any file reaches 0 dBFS. They are
 * not part of `npm test`.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening.ts <before set> <after set> [<folder>]
 *
 * The sets are paths or names under `renders/`; the folder defaults to `renders/listening-i5-1`. Imports only relative paths: the
 * loader does not resolve the @core aliases.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createRng } from '../../src/core/dsp/random.ts'
import { encodeWavChannels } from '../../src/core/sample/wav.ts'
import { type Drive, SAMPLE_RATE, drive } from '../../tests/harness/quality-drive.ts'
import { rendersDir, writeWav } from '../../tests/harness/references.ts'

const [beforeArg, afterArg, outArg] = process.argv.slice(2)
if (!beforeArg || !afterArg) {
  console.error('Usage: render-listening.ts <before set> <after set> [<folder>]')
  process.exit(2)
}
const setFolder = (arg: string): string => (isAbsolute(arg) || existsSync(arg) ? arg : join(rendersDir(), arg))
const beforeSet = setFolder(beforeArg)
const afterSet = setFolder(afterArg)
const out = outArg ?? join(rendersDir(), 'listening-i5-1')

type Audio = Float32Array

/** A side of an item: a reference render's id, or a function that renders the demo. */
type Side = string | (() => Audio)
interface Item {
  readonly name: string
  readonly before?: Side
  readonly after: Side
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The demos' material

const sr = SAMPLE_RATE
const seconds = (s: number): number => Math.round(s * sr)
const dbToGain = (db: number): number => 10 ** (db / 20)
const scaled = (audio: Audio, gain: number): Audio => audio.map((v) => v * gain)
const noteOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440)
const C6 = 84
const lerp = (from: number, to: number, at: number): number => from + (to - from) * at
/** From `from` to `to` over `frames`, in equal ratios (a sweep in Hz that sounds even). */
const geometric = (from: number, to: number, frames: number) => (n: number): number => from * (to / from) ** Math.min(1, n / frames)

const osc = (frames: number, params: Record<string, number>, extra: Partial<Drive> = {}): Audio => drive({ type: 'oscillator', frames, params, ...extra })
/**
 * A filter's output turned down by `trimDb` after it, the same for both sides of a pair: a resonant filter at `res` 0.95 to 1 makes a
 * peak well over its input's (the 24 dB slope's reaches +18 dBFS from a −12 dBFS saw), and turning the input down instead would change
 * what the filter does, since its bound on a ring reads the input's level.
 */
const filter = (input: Audio, params: Record<string, number>, perFrame: Record<string, (frame: number) => number> = {}, trimDb = 0): Audio =>
  scaled(drive({ type: 'filter', frames: input.length, input, params, perFrame }), dbToGain(trimDb))
const sum = (...parts: Audio[]): Audio => parts[0]?.map((_, i) => parts.reduce((total, part) => total + (part[i] as number), 0)) ?? new Float32Array(0)
const sine = (frames: number, hz: number, gain: number): Audio => Float32Array.from({ length: frames }, (_, n) => gain * Math.sin((2 * Math.PI * hz * n) / sr))

/** Saw or pulse, pitch swept from C5 (72) to C8 (108) over 4 s, at half scale (a band-limited wave overshoots 1 a little). */
const sweepTop = (waveform: number, lofi: number, width = 0.5): Audio => {
  const frames = seconds(4)
  return scaled(osc(frames, { waveform, width, lofi }, { perFrame: { pitch: (n) => lerp(72, 108, n / frames) } }), 0.5)
}

/** A saw at `ratio` times C6, reset by a master at C6: the master's rising ramp is the `sync` input, a rise through 0 each cycle. */
const synced = (ratio: number, quality: 'normal' | 'high'): Audio => {
  const frames = seconds(3)
  const master = (n: number): number => 2 * (((440 * 2 ** ((C6 - 69) / 12) * n) / sr) % 1) - 1
  const sync = Float32Array.from({ length: frames }, (_, n) => master(n))
  return scaled(osc(frames, { waveform: 1, pitch: C6 + 12 * Math.log2(ratio) }, { quality, inputs: { sync } }), 0.5)
}

/** A bright chord: four saws a fifth and octaves apart, summed and scaled so the louder of the two qualities peaks at about 0.93. */
const chord = (quality: 'normal' | 'high'): Audio => {
  const frames = seconds(3)
  const voices = [48, 55, 60, 64, 67, 72].map((pitch) => osc(frames, { waveform: 1, pitch }, { quality }))
  return scaled(sum(...voices), CHORD_GAIN)
}
/** Chosen from the peaks of both qualities (printed by the run): the same gain for both, so the levels compare. */
const CHORD_GAIN = 0.08

/** A −12 dBFS 110 Hz saw, the cutoff swept 150 Hz to 4.5 kHz over 6 s at `res`, 12 or 24 dB a octave. */
const resTop = (res: number, slope: number): Audio => {
  const frames = seconds(6)
  const saw = scaled(osc(frames, { waveform: 1, pitch: noteOf(110) }), dbToGain(-12))
  return filter(saw, { mode: 0, res, slope }, { cutoff: geometric(150, 4500, frames) }, slope === 1 ? -24 : -10)
}

/** The minor third, 440 and 523.25 Hz, each at `level` dBFS, around a lowpass at 470 Hz, `res` 0.98. */
const third = (level: number): Audio => {
  const frames = seconds(5)
  const gain = dbToGain(level)
  return filter(sum(sine(frames, 440, gain), sine(frames, 523.25, gain)), { mode: 0, cutoff: 470, res: 0.98 }, {}, -10)
}

/** One impulse at 0.5 s, a loud 220 Hz saw from 4 to 5.5 s, silence to 10 s, around a lowpass at 800 Hz, `res` 1. */
const pingNoteSilence = (): Audio => {
  const frames = seconds(10)
  const input = new Float32Array(frames)
  input[seconds(0.5)] = 1
  const note = osc(seconds(1.5), { waveform: 1, pitch: noteOf(220) })
  note.forEach((value, i) => {
    input[seconds(4) + i] = 0.5 * value
  })
  return filter(input, { mode: 0, cutoff: 800, res: 1 }, {}, -8)
}

/** A held pad (three saws, A2 E3 A3) around a lowpass at 700 Hz, `res` 0.98, and one loud kick (a sine falling 160 to 45 Hz) at 4 s in the input. */
const padKick = (): Audio => {
  const frames = seconds(8)
  const pad = scaled(sum(...[45, 52, 57].map((pitch) => osc(frames, { waveform: 1, pitch }))), 0.08)
  const kick = new Float32Array(frames)
  let phase = 0
  for (let i = 0; i < seconds(0.6); i++) {
    const t = i / sr
    phase += (45 + 115 * Math.exp(-t / 0.04)) / sr
    kick[seconds(4) + i] = 0.8 * Math.exp(-t / 0.18) * Math.sin(2 * Math.PI * phase)
  }
  return filter(sum(pad, kick), { mode: 0, cutoff: 700, res: 0.98 }, {}, -8)
}

/** White noise at −14 dBFS around a bandpass at 1 kHz, `res` swept 0.9 to 1 over 4 s. */
const bandNoise = (): Audio => {
  const frames = seconds(4)
  const rng = createRng(7)
  const noise = Float32Array.from({ length: frames }, () => dbToGain(-14) * (2 * rng.next() - 1))
  return filter(noise, { mode: 2, cutoff: 1000 }, { res: (n) => lerp(0.9, 1, n / frames) })
}

/** A −12 dBFS 110 Hz saw around a lowpass at 2 kHz at a `drive`. */
const driven = (amount: number): Audio => {
  const frames = seconds(4)
  return filter(scaled(osc(frames, { waveform: 1, pitch: noteOf(110) }), dbToGain(-12)), { mode: 0, cutoff: 2000, drive: amount })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The items, in the page's order

const ref = (id: string): string => id
const items: readonly Item[] = [
  // The six Starters.
  ...['basic-synth', 'expressive-lead', 'fm-bell', 'noise-sweep', 'sine-sub', 'synced-delay'].map((name) => ({ name: `starter-${name}`, before: ref(`starters/${name}`), after: ref(`starters/${name}`) })),
  // The busiest scene of each example: the loudest (RMS) of the demo's, Glass Rain's and Low Light's scenes, and the Factory's loudest instrument.
  { name: 'demo-scene-1', before: ref('demo/scene-1'), after: ref('demo/scene-1') },
  { name: 'glass-rain-storm', before: ref('glass-rain/scene-5-storm'), after: ref('glass-rain/scene-5-storm') },
  { name: 'low-light-drop', before: ref('low-light/scene-7-drop'), after: ref('low-light/scene-7-drop') },
  { name: 'factory-bass', before: ref('factory/bass/bass'), after: ref('factory/bass/bass') },
  // The ten that moved most (the golden check's largest band difference as a share of its limit), those not above.
  ...['demo/scene-3', 'factory/drums/heart', 'factory/keys-and-synths/pad', 'factory/keys-and-synths/pluck', 'low-light/scene-1-intro', 'factory/drums/knocks', 'factory/drums/kick', 'low-light/scene-2-groove', 'low-light/scene-8-outro', 'low-light/scene-6-build'].map(
    (id) => ({ name: `moved-${id.replaceAll('/', '-')}`, before: ref(id), after: ref(id) }),
  ),
  // The other FM patch (the FM bell is a Starter).
  { name: 'fm-drops', before: ref('factory/generative/drops'), after: ref('factory/generative/drops') },
  // The demos. Before is the comparison each is named for.
  { name: 'saw-sweep-top', before: () => sweepTop(1, 1), after: () => sweepTop(1, 0) },
  { name: 'pulse-sweep-top', before: () => sweepTop(2, 1, 0.3), after: () => sweepTop(2, 0, 0.3) },
  { name: 'sync-1.5', before: () => synced(1.5, 'normal'), after: () => synced(1.5, 'high') },
  { name: 'sync-2.7', before: () => synced(2.7, 'normal'), after: () => synced(2.7, 'high') },
  { name: 'high-chord', before: () => chord('normal'), after: () => chord('high') },
  { name: 'res-top-12db', before: () => resTop(0.95, 0), after: () => resTop(1, 0) },
  { name: 'res-top-24db', before: () => resTop(0.95, 1), after: () => resTop(1, 1) },
  { name: 'minor-third', before: () => third(-30), after: () => third(-18) },
  { name: 'ping-note-silence', after: pingNoteSilence },
  { name: 'pad-kick', after: padKick },
  { name: 'bandpass-res-sweep', after: bandNoise },
  { name: 'drive', before: () => driven(0), after: () => driven(1) },
]

// ---------------------------------------------------------------------------------------------------------------------------------

const side = (set: string, which: Side, file: string): void => {
  if (typeof which === 'function') {
    const audio = which()
    for (const v of audio) if (!Number.isFinite(v)) throw new Error(`${file}: not finite`)
    writeWav(file, encodeWavChannels([audio], sr, 32))
    return
  }
  const from = join(set, `${which}.wav`)
  if (!existsSync(from)) throw new Error(`${from} is not there`)
  mkdirSync(out, { recursive: true })
  copyFileSync(from, file)
}

mkdirSync(out, { recursive: true })
const started = performance.now()
items.forEach((item, i) => {
  const number = String(i + 1).padStart(2, '0')
  if (item.before !== undefined) side(beforeSet, item.before, join(out, `${number}-${item.name}-before.wav`))
  side(afterSet, item.after, join(out, `${number}-${item.name}-after.wav`))
  console.log(`${number} ${item.name}`)
})
// The drive's middle step, a third file for the same item.
side(afterSet, () => driven(0.5), join(out, `${String(items.length).padStart(2, '0')}-drive-mid.wav`))
console.log(`${items.length} items to ${out} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
