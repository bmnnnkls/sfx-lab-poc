/**
 * The owner's second listening check of I5 (plan decision 26, before the landing): lays out `renders/listening-i5-2/` as
 * `render-listening.ts` laid out the first, with, per item, `NN-<name>-before.wav` and `NN-<name>-after.wav` (an item with no before
 * has only the after). An item is a pair of reference renders copied from two sets (I4b's, before I5, and the set at the last step's
 * commit) or a short demo this script renders from one node alone, for what the reference set does not have: the envelope, the LFO
 * and the comb (steps 7 to 9, after the first check), and the tripwires the owner's calls left for this check.
 * `docs/measurements/engine-pi-i5/listening-2.md` lists the items in this order; keep them in step.
 *
 * Row 33 and rows 46 to 51 are step 13's (the five faults the review before the landing found): each fix is inside the engine, so
 * the same item renders its "before" with the code before the step (commit e479fac) and its "after" with the step's code. These rows
 * use only what both have (the nodes, the instrument, the engine's commands, the reference set), and the first command skips them.
 *
 * Demos are 32-bit float WAVs at 48 kHz like the reference set, not normalised: levels are as the nodes give them, scaled down where
 * a demo would otherwise reach 0 dBFS (each says so below), and the script stops if a demo reaches 0 dBFS. They are not part of
 * `npm test`.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts <before set> <after set> [<folder>]
 *
 * and, for step 13's rows, once in each checkout (in the before one, a copy of this file, uncommitted; `git worktree add <path> e479fac`
 * makes one):
 *
 *   node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts --step-13 before [<folder>]
 *   node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-listening-2.ts --step-13 after [<folder>]
 *
 * The first writes each row's `-before.wav` with the code of the checkout it runs in, the second its `-after.wav`; neither touches
 * another file. `--rows 51` (or `--rows 33,51`) after any of the three commands renders only those rows. The sets are paths or names under
 * `renders/` (`SFX_RENDERS_DIR`); the folder defaults to `renders/listening-i5-2`. Imports only relative paths: the loader does not
 * resolve the @core aliases.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { MAX_BLOCK_FRAMES, requireNodeDefinition } from '../../src/core/dsp/index.ts'
import { createRng } from '../../src/core/dsp/random.ts'
import { TRIGGER, voiceFacts } from '../../src/core/dsp/voice-facts.ts'
import { Engine } from '../../src/core/engine/engine.ts'
import { instrumentFromPatch } from '../../src/core/instrument/from-patch.ts'
import { createNonFiniteCount } from '../../src/core/instrument/sanitize.ts'
import { noteGraphFrom } from '../../src/core/patch/index.ts'
import { SampleBank } from '../../src/core/sample/index.ts'
import { encodeWavChannels } from '../../src/core/sample/wav.ts'
import { type Drive, SAMPLE_RATE, drive } from '../../tests/harness/quality-drive.ts'
import { referenceRenders, renderReference, rendersDir, wavBytes, writeWav } from '../../tests/harness/references.ts'

const STEP_13 = '--step-13'
const ROWS = '--rows'
const given = process.argv.slice(2)
const rowsAt = given.indexOf(ROWS)
/** With `--rows 51,33`, only those rows are rendered (the others' files are left as they are). */
const onlyRows = rowsAt < 0 ? undefined : new Set((given[rowsAt + 1] ?? '').split(',').map(Number))
const args = rowsAt < 0 ? given : [...given.slice(0, rowsAt), ...given.slice(rowsAt + 2)]
/** With `--step-13`, which side of step 13's rows this checkout renders; else the two sets the other rows are laid out from. */
const step13 = args[0] === STEP_13 ? args[1] : undefined
if (args[0] === STEP_13 ? step13 !== 'before' && step13 !== 'after' : !args[0] || !args[1]) {
  console.error('Usage: render-listening-2.ts <before set> <after set> [<folder>] [--rows <n,...>]\n       render-listening-2.ts --step-13 before|after [<folder>] [--rows <n,...>]')
  process.exit(2)
}
const [beforeArg, afterArg, outArg] = step13 === undefined ? args : [undefined, undefined, args[2]]
const setFolder = (arg: string): string => (isAbsolute(arg) || existsSync(arg) ? arg : join(rendersDir(), arg))
const beforeSet = beforeArg === undefined ? '' : setFolder(beforeArg)
const afterSet = afterArg === undefined ? '' : setFolder(afterArg)
const out = outArg ?? join(rendersDir(), 'listening-i5-2')

type Audio = Float32Array

/** A side of an item: a reference render's id, or a function that renders the demo. */
type Side = string | (() => Audio)
/** A pair the first command lays out: copied from the two sets, or two demos. */
interface Pair {
  readonly name: string
  readonly before?: Side
  readonly after: Side
}
/**
 * A row of step 13's: one side, which the checkout the script runs in renders (a demo, or a reference render's id rendered as
 * `render-set.ts` renders it), the code before the step for the before and the step's code for the after.
 */
interface ByCheckout {
  readonly name: string
  readonly checkout: Side
}
type Item = Pair | ByCheckout

// ---------------------------------------------------------------------------------------------------------------------------------
// The demos' material (as `render-listening.ts`'s)

const sr = SAMPLE_RATE
const seconds = (s: number): number => Math.round(s * sr)
const dbToGain = (db: number): number => 10 ** (db / 20)
const scaled = (audio: Audio, gain: number): Audio => audio.map((v) => v * gain)
const times = (a: Audio, b: Audio): Audio => a.map((v, i) => v * (b[i] as number))
const noteOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440)
const C6 = 84
const sum = (...parts: Audio[]): Audio => parts[0]?.map((_, i) => parts.reduce((total, part) => total + (part[i] as number), 0)) ?? new Float32Array(0)
const join2 = (...parts: Audio[]): Audio => {
  const whole = new Float32Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}
const sine = (frames: number, hz: number, gain: number): Audio => Float32Array.from({ length: frames }, (_, n) => gain * Math.sin((2 * Math.PI * hz * n) / sr))
const noise = (frames: number, db: number, seed: number): Audio => {
  const rng = createRng(seed)
  return Float32Array.from({ length: frames }, () => dbToGain(db) * (2 * rng.next() - 1))
}
/** 1 from each start for `held` seconds, else 0: a gate signal, one note a start. */
const gates = (frames: number, starts: readonly number[], held: number): Audio => {
  const gate = new Float32Array(frames)
  for (const start of starts) for (let i = seconds(start); i < Math.min(frames, seconds(start + held)); i++) gate[i] = 1
  return gate
}
const every = (step: number, total: number): number[] => Array.from({ length: Math.floor(total / step) }, (_, i) => i * step)

const osc = (frames: number, params: Record<string, number>, extra: Partial<Drive> = {}): Audio => drive({ type: 'oscillator', frames, params, ...extra })
const filter = (input: Audio, params: Record<string, number>, perFrame: Record<string, (frame: number) => number> = {}, trimDb = 0, quality: Drive['quality'] = 'normal'): Audio =>
  scaled(drive({ type: 'filter', frames: input.length, input, params, perFrame, quality }), dbToGain(trimDb))

/**
 * One node alone, as `drive` (`quality-drive.ts`) runs it, with what `drive` does not give: an output other than the first, a voice
 * whose velocity is set and whose note start (`TRIGGER`) moves at given frames, and a voice salt. The parameters are held values.
 */
interface Play {
  readonly type: string
  readonly frames: number
  readonly params?: Readonly<Record<string, number>>
  readonly inputs?: Readonly<Record<string, ArrayLike<number>>>
  readonly output?: number
  readonly velocity?: number
  /** Frames at which a note starts in the voice (the `TRIGGER` fact counts them), rounded down to a block's start. */
  readonly noteStarts?: readonly number[]
  readonly voiceSalt?: number
}
const play = ({ type, frames, params = {}, inputs = {}, output = 0, velocity = 1, noteStarts = [], voiceSalt = 0 }: Play): Audio => {
  const definition = requireNodeDefinition(type)
  for (const id of Object.keys(params)) if (!definition.params.some((param) => param.id === id)) throw new Error(`${type} has no parameter ${id}`)
  for (const id of Object.keys(inputs)) if (!definition.inputs.some((port) => port.id === id)) throw new Error(`${type} has no input ${id}`)
  const dsp = definition.create({ sampleRate: sr, structural: Float64Array.from(definition.params, (param) => params[param.id] ?? param.default), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt, lane: 0 })
  const values = Float64Array.from(definition.params, (param) => params[param.id] ?? param.default)
  const frame = { values, buffers: definition.params.map(() => null), latched: new Uint16Array(definition.params.length) }
  const voice = voiceFacts({ pitch: 60, velocity, gate: true, trigger: 1 })
  const context = { frames: MAX_BLOCK_FRAMES, sampleRate: sr, hop: 1, tempo: 120, samples: new SampleBank(), voice }
  const slots = definition.inputs.map((port) => (inputs[port.id] === undefined ? null : new Float32Array(MAX_BLOCK_FRAMES)))
  const blocks = definition.outputs.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const read = Uint8Array.from(definition.outputs, () => 1)
  const result = new Float32Array(Math.ceil(frames / MAX_BLOCK_FRAMES) * MAX_BLOCK_FRAMES)
  for (let start = 0; start < result.length; start += MAX_BLOCK_FRAMES) {
    voice[TRIGGER] = 1 + noteStarts.filter((at) => at < start + MAX_BLOCK_FRAMES).length
    definition.inputs.forEach((port, i) => {
      const into = slots[i]
      const from = inputs[port.id]
      if (into && from) for (let k = 0; k < MAX_BLOCK_FRAMES; k++) into[k] = (from[start + k] as number | undefined) ?? 0
    })
    dsp.process(context, { inputs: slots.map((slot) => (slot ? [slot] : null)), outputs: blocks.map((block) => [block]), read }, frame)
    result.set(blocks[output] as Float32Array, start)
  }
  return result.subarray(0, frames)
}

/** A −12 dBFS band-limited saw at `pitch` for `frames`, the carrier the envelope and the LFO demos shape. */
const carrier = (frames: number, pitch = 57): Audio => scaled(osc(frames, { waveform: 1, pitch }), dbToGain(-12))

// The envelope (step 7): its output times the carrier, a VCA.

const ENVELOPE = { attack: 0.005, decay: 0.4, sustain: 0.3, release: 0.5 }
/** Four notes of 0.6 s, 1.2 s apart, through an envelope with `params` over the defaults above. */
const enveloped = (params: Record<string, number>, frames = seconds(5), starts = [0.1, 1.3, 2.5, 3.7], held = 0.6): Audio => {
  const envelope = play({ type: 'envelope', frames, params: { ...ENVELOPE, ...params }, inputs: { gate: gates(frames, starts, held) } })
  return times(carrier(frames), envelope)
}
/** Four notes at velocities 1, 0.7, 0.4 and 0.15, each a fresh voice, at a velocity amount. */
const velocities = (amount: number): Audio =>
  join2(
    ...[1, 0.7, 0.4, 0.15].map((velocity) => {
      const frames = seconds(1.2)
      const envelope = play({ type: 'envelope', frames, params: { ...ENVELOPE, velocity: amount }, inputs: { gate: gates(frames, [0.1], 0.6) }, velocity })
      return times(carrier(frames), envelope)
    }),
  )

// The LFO (step 8).

/** An LFO's output over `frames` frames: `out` (±depth), or `uni` (0 to depth) with `uni` set. */
const lfo = (frames: number, params: Record<string, number>, gate?: Audio, uni = false, voiceSalt = 0): Audio =>
  play({ type: 'lfo', frames, params, ...(gate === undefined ? {} : { inputs: { gate } }), output: uni ? 1 : 0, voiceSalt })
/** A sine at `pitch` whose pitch an LFO moves by `semitones` either way. */
const vibrato = (moves: Audio, pitch: number, semitones: number): Audio =>
  scaled(drive({ type: 'oscillator', frames: moves.length, params: { waveform: 0 }, perFrame: { pitch: (n) => pitch + semitones * ((moves[n] as number | undefined) ?? 0) } }), dbToGain(-12))
/** `source` (the carrier unless given) through a gain the LFO's `uni` sets (a tremolo), its gate rising every `gateEvery` seconds. */
const tremolo = (params: Record<string, number>, gateEvery: number, source = carrier(seconds(6))): Audio => {
  const gate = gates(source.length, every(gateEvery, source.length / sr), gateEvery / 2)
  return times(source, lfo(source.length, params, gate, true))
}
/** A sine at A#3 (233 Hz): no edge of its own to hide a click, and no whole number of its periods between 0.75 s restarts. */
const plainSine = (): Audio => scaled(osc(seconds(6), { waveform: 0, pitch: 58 }), dbToGain(-6))
/** Notes every 2 s with a 5 Hz vibrato of a semitone, restarted by each note, at a fade. */
const fadeIn = (fade: number): Audio => {
  const frames = seconds(6)
  return vibrato(lfo(frames, { shape: 0, rate: 5, fade, retrigger: 0 }, gates(frames, [0, 2, 4], 1)), 69, 1)
}
/** A saw's cutoff swept by `uni`, 200 Hz to 6.4 kHz, at 0.5 Hz, the gate rising every 3 s, under a retrigger choice. */
const sweep = (retrigger: number): Audio => {
  const frames = seconds(9)
  const moves = lfo(frames, { shape: 2, rate: 0.5, retrigger }, gates(frames, [0, 3, 6], 1), true)
  return filter(carrier(frames, 45), { mode: 0, res: 0.6 }, { cutoff: (n) => 200 * 2 ** (5 * ((moves[n] as number | undefined) ?? 0)) })
}
/** Two sines a third apart, each moved by its own voice's random LFO (±1 semitone, 3 Hz), under `voices` differ (0) or same (1). */
const twoVoices = (voices: number): Audio => {
  const frames = seconds(5)
  const params = { shape: 4, rate: 3, voices }
  return scaled(sum(vibrato(lfo(frames, params, undefined, false, 1), 60, 1), vibrato(lfo(frames, params, undefined, false, 2), 64, 1)), 0.7)
}

// The comb (step 9): a short noise burst (a pluck) through it.

const pluck = (frames: number, at: readonly number[], seed = 3): Audio => {
  const input = new Float32Array(frames)
  const burst = noise(seconds(0.01), -20, seed)
  for (const start of at) input.set(burst, seconds(start))
  return input
}
const comb = (input: Audio, params: Record<string, number>, perBlock: Record<string, (frame: number) => number> = {}): Audio =>
  drive({ type: 'comb', frames: input.length, input, params, perBlock })
/** One note a second, C3 to C7 and 4 kHz: plucks through the comb (after), sines at the same notes (before). */
const COMB_NOTES = [48, 60, 72, 84, 96, noteOf(4000)]
const combNotes = (): Audio => join2(...COMB_NOTES.map((pitch) => scaled(comb(pluck(seconds(1), [0]), { pitch, feedback: 0.99, damping: 0.2 }), 0.5)))
const sineNotes = (): Audio => join2(...COMB_NOTES.map((pitch) => sine(seconds(1), 440 * 2 ** ((pitch - 69) / 12), dbToGain(-18))))
/** A pluck at 220 Hz at a pick position. */
const plucked = (position: number): Audio => comb(pluck(seconds(2), [0]), { pitch: noteOf(220), feedback: 0.995, damping: 0.1, position })
/** A bright ring (feedback 0.99, Damp 0.2) from note 45 that jumps to `to` at 1 s, held 2 s more. */
const jump = (to: number): Audio => comb(pluck(seconds(3), [0]), { feedback: 0.99, damping: 0.2 }, { pitch: (start) => (start < seconds(1) ? 45 : to) })
/** Plucks at 4 kHz, one a second, at a damping. */
const highDamped = (damping: number): Audio => scaled(comb(pluck(seconds(4), [0, 1, 2, 3]), { pitch: noteOf(4000), feedback: 0.995, damping }), 0.5)

// The tripwires the owner's calls left for this check.

/** A saw hard-synced at `ratio` times C6, at a quality (row 25 of the first check, again). */
const synced = (ratio: number, quality: 'normal' | 'high'): Audio => {
  const frames = seconds(3)
  const master = (n: number): number => 2 * (((440 * 2 ** ((C6 - 69) / 12) * n) / sr) % 1) - 1
  const sync = Float32Array.from({ length: frames }, (_, n) => master(n))
  return scaled(osc(frames, { waveform: 1, pitch: C6 + 12 * Math.log2(ratio) }, { quality, inputs: { sync } }), 0.5)
}
/** The bright six-saw chord of the first check (row 26), at a quality. */
const chord = (quality: 'normal' | 'high'): Audio => {
  const frames = seconds(3)
  return scaled(sum(...[48, 55, 60, 64, 67, 72].map((pitch) => osc(frames, { waveform: 1, pitch }, { quality }))), 0.08)
}
/** White noise at −14 dBFS, half dry and half through a lowpass at 20 kHz (flat in the band), at a quality (BACKLOG X35's notch). */
const dryWet = (quality: 'normal' | 'high'): Audio => {
  const dry = noise(seconds(4), -14, 11)
  return scaled(sum(dry, filter(dry, { mode: 0, cutoff: 20000, res: 0.29 }, {}, 0, quality)), 0.5)
}
/** A full-scale 110 Hz sine through a lowpass at 2 kHz at a drive (the owner's call: at drive 1 it comes out 33 dB down). */
const fullScaleDrive = (amount: number): Audio => filter(sine(seconds(3), 110, 0.99), { mode: 0, cutoff: 2000, drive: amount })
/** The held pad at `res` 0.98 with one loud kick at 4 s (row 31 of the first check, again). */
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
/** Eight saw notes at C6, 0.2 s each with 0.3 s apart, each a fresh oscillator started from rest (BACKLOG X38), half scale. */
const fromRest = (lofi: number): Audio =>
  join2(...Array.from({ length: 8 }, () => join2(scaled(osc(seconds(0.2), { waveform: 1, pitch: C6, lofi }), 0.5), new Float32Array(seconds(0.3)))))
/** The gap between `retriggered`'s notes: whole blocks (0.259 s), since `play` restarts an oscillator at a block's start. */
const NOTE_GAP = (97 * MAX_BLOCK_FRAMES) / sr
/** A saw at C3 with a 2 ms attack, a note every `NOTE_GAP` for 4 s, under a retrigger choice: *free* runs on, *note* restarts at 0. */
const retriggered = (retrigger: number): Audio => {
  const frames = seconds(4)
  const starts = every(NOTE_GAP, 4)
  const saw = play({ type: 'oscillator', frames, params: { waveform: 1, pitch: 48, retrigger }, noteStarts: starts.map(seconds) })
  const envelope = play({ type: 'envelope', frames, params: { attack: 0.002, decay: 0.1, sustain: 0, release: 0.05 }, inputs: { gate: gates(frames, starts, 0.1) } })
  return scaled(times(saw, envelope), dbToGain(-6))
}

// Step 13: the review's faults, rendered by the checkout the script runs in.

/** The chords of the step's chord test (`steal-chord.test.ts`): seventh chords, a new one every half second, each held 0.4 s. */
const SEVENTHS = [[48, 52, 55, 59], [53, 57, 60, 64], [55, 59, 62, 65], [57, 60, 64, 67], [50, 53, 57, 60], [52, 55, 59, 62]]
const CHORD_EVERY = seconds(0.5)
/** A plain sine voice at full level: an envelope held at 1 with a 2 s release, so the chords before ring on and the 8 voices fill. */
const sineVoice = () =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'env', type: 'envelope', params: { sustain: 1, release: 2 } },
      { id: 'vel', type: 'gain' }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>vel.in', 'note.velocity>vel.cv', 'vel.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )
/**
 * The test's six chords, twice, on 8 such voices (the default): once the pool is full, every note of a chord steals a voice still
 * ringing. An eighth of the level, since eight voices can sound together.
 */
const fullPool = (): Audio => {
  const instrument = instrumentFromPatch(sineVoice(), sr, 8, new SampleBank(), undefined, undefined, createNonFiniteCount())
  const chords = [...SEVENTHS, ...SEVENTHS]
  const audio = new Float32Array(chords.length * CHORD_EVERY + sr)
  let at = 0
  const renderTo = (frame: number): void => {
    while (at < frame) {
      const count = Math.min(MAX_BLOCK_FRAMES, frame - at)
      audio.set((instrument.render(count)[0] as Float32Array).subarray(0, count), at)
      at += count
    }
  }
  chords.forEach((chord, c) => {
    renderTo(c * CHORD_EVERY)
    for (const key of chord) instrument.noteOn(key, 1)
    renderTo(c * CHORD_EVERY + seconds(0.4))
    for (const key of chord) instrument.noteOff(key)
  })
  renderTo(audio.length)
  return scaled(audio, 1 / 8)
}

type Command = Parameters<Engine['apply']>[0]
/** A track of its own playing `tone` from the first frame, as a looped clip of 16 beats (8 s at 120 BPM). */
interface Played {
  readonly id: string
  readonly tone: Audio
}
/** An engine at 48 kHz and 120 BPM playing each tone on an audio track with an empty effect chain, as the step's mute test builds one. */
const playing = (tracks: readonly Played[]): Engine => {
  const engine = new Engine(sr)
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  const plainFx = () => noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
  tracks.forEach(({ id, tone }, i) => {
    const sampleId = String(i).repeat(64)
    engine.apply({ type: 'sample/add', sample: { id: sampleId, sampleRate: sr, channels: [tone] } })
    const clip = { id: 'clip', name: 'clip', sampleId, lengthBeats: 16, loop: true, warp: 'off' as const, gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 }
    engine.apply({ type: 'track/add', kind: 'audio', trackId: id, volume: 1, fx: plainFx(), clips: [clip], sends: {} })
    engine.apply({ type: 'clip/launch', trackId: id, clipId: 'clip' })
  })
  return engine
}
/** The engine's left output over `frames`, each command applied at its frame: the render calls are cut there, so it lands mid-block. */
const heard = (engine: Engine, frames: number, commands: ReadonlyMap<number, Command>): Audio => {
  const audio = new Float32Array(frames)
  const edges = [...commands.keys(), frames].sort((a, b) => a - b)
  for (let at = 0; at < frames; ) {
    const command = commands.get(at)
    if (command !== undefined) engine.apply(command)
    const n = Math.min(MAX_BLOCK_FRAMES, (edges.find((edge) => edge > at) as number) - at)
    const left = new Float32Array(n)
    engine.render(left, new Float32Array(n))
    audio.set(left, at)
    at += n
  }
  return audio
}
/** The frame nearest each whole second from 1 s to 6 s at which a 220 Hz sine peaks: where a switch that cuts steps the most. */
const SWITCHES = [1, 2, 3, 4, 5, 6].map((t) => Math.round(((Math.round(t * 220) + 0.25) * sr) / 220))
/** The commands at the switches: on, off, on, off, on, off. */
const switching = (on: Command, off: Command): Map<number, Command> => new Map(SWITCHES.map((at, i) => [at, i % 2 === 0 ? on : off]))
const MUTE_SECONDS = 7
/** A bright chord: band-limited saws on A3, C#4, E4 and A4, 0.15 each. */
const brightChord = (frames: number): Audio => scaled(sum(...[57, 61, 64, 69].map((pitch) => osc(frames, { waveform: 1, pitch }))), 0.15)
/** A track muted and unmuted three times, a second apart: a 220 Hz sine at 0.8 (the engine's soft clip takes its peak to 0.66), then the chord. */
const muted = (): Audio => {
  const mute = (muted: boolean): Command => ({ type: 'track/setMute', trackId: 'a', muted })
  const frames = seconds(MUTE_SECONDS)
  const tone = (audio: Audio): Audio => heard(playing([{ id: 'a', tone: audio }]), frames, switching(mute(true), mute(false)))
  return join2(tone(sine(seconds(8), 220, 0.8)), tone(brightChord(seconds(8))))
}
/** A 220 Hz sine at 0.5 on one track and a 330 Hz one at 0.3 on another, the second soloed and unsoloed three times a second apart. */
const soloed = (): Audio => {
  const solo = (soloed: boolean): Command => ({ type: 'track/setSolo', trackId: 'b', soloed })
  const tracks = [{ id: 'a', tone: sine(seconds(8), 220, 0.5) }, { id: 'b', tone: sine(seconds(8), 330, 0.3) }]
  return heard(playing(tracks), seconds(MUTE_SECONDS), switching(solo(true), solo(false)))
}
/** The predelay in ms: 10, then up to 50 over 0.5 s, held 0.5 s, back down over 0.5 s, held 0.5 s; three times, then held at 10. */
const predelayAt = (frame: number): number => {
  const t = frame / sr
  const phase = t < 6 ? t % 2 : 0
  return phase < 0.5 ? 10 : phase < 1 ? 10 + 80 * (phase - 0.5) : phase < 1.5 ? 50 : 50 - 80 * (phase - 1.5)
}
/** The review's probe, longer: a 220 Hz sine at 0.5 through the reverb (Mix 0.5), its predelay given frame by frame as a curve does. */
const predelaySweep = (): Audio => drive({ type: 'reverb', frames: seconds(7), input: sine(seconds(7), 220, 0.5), params: { mix: 0.5 }, perFrame: { predelay: predelayAt } })
/** The predelay in ms: 0, then 100 from 1 s, 0 from 2 s, and so on, a jump each second to 6 s, set at a block's start as a preset does. */
const jumpingPredelay = (frame: number): number => (Math.floor(frame / sr) % 2 === 1 ? 100 : 0)
const jumped = (input: Audio): Audio => drive({ type: 'reverb', frames: input.length, input, params: { mix: 0.5 }, perBlock: { predelay: jumpingPredelay } })
/**
 * Through the reverb (Mix 0.5) as its predelay jumps: 7 s of a band-limited saw at A#3 (233 Hz) at 0.3, then 7 s of a sine at B8
 * (7902 Hz) at 0.3. Neither has a whole number of periods in 100 ms, so the line read 100 ms apart is not the same wave and a jump
 * that cuts shows (at A3 and 8 kHz it would not).
 */
const predelayJumps = (): Audio => join2(jumped(scaled(osc(seconds(7), { waveform: 1, pitch: 58 }), 0.3)), jumped(sine(seconds(7), 440 * 2 ** (50 / 12), 0.3)))

// ---------------------------------------------------------------------------------------------------------------------------------
// The items, in the page's order

const ref = (id: string): string => id
const items: readonly Item[] = [
  // The six Starters, the busiest scene of each example and the ten that moved most since I4b: the first check's (no render moved since).
  ...['basic-synth', 'expressive-lead', 'fm-bell', 'noise-sweep', 'sine-sub', 'synced-delay'].map((name) => ({ name: `starter-${name}`, before: ref(`starters/${name}`), after: ref(`starters/${name}`) })),
  { name: 'demo-scene-1', before: ref('demo/scene-1'), after: ref('demo/scene-1') },
  { name: 'glass-rain-storm', before: ref('glass-rain/scene-5-storm'), after: ref('glass-rain/scene-5-storm') },
  { name: 'low-light-drop', before: ref('low-light/scene-7-drop'), after: ref('low-light/scene-7-drop') },
  { name: 'factory-bass', before: ref('factory/bass/bass'), after: ref('factory/bass/bass') },
  ...['demo/scene-3', 'factory/drums/heart', 'factory/keys-and-synths/pad', 'factory/keys-and-synths/pluck', 'low-light/scene-1-intro', 'factory/drums/knocks', 'factory/drums/kick', 'low-light/scene-2-groove', 'low-light/scene-8-outro', 'low-light/scene-6-build'].map(
    (id) => ({ name: `moved-${id.replaceAll('/', '-')}`, before: ref(id), after: ref(id) }),
  ),
  // The envelope.
  { name: 'env-curves', before: () => enveloped({}), after: () => enveloped({ decayCurve: 1, releaseCurve: 1 }) },
  { name: 'env-swell', before: () => enveloped({ attack: 1.5, sustain: 1 }, seconds(5), [0.1], 3), after: () => enveloped({ attack: 1.5, attackCurve: -1, sustain: 1 }, seconds(5), [0.1], 3) },
  { name: 'env-delay-hold', after: () => enveloped({ delay: 0.25, hold: 0.3 }) },
  { name: 'env-loop', after: () => enveloped({ attack: 0.05, decay: 0.15, sustain: 0.2, loop: 1 }, seconds(5), [0.1], 3.5) },
  { name: 'env-retrigger', before: () => enveloped({}, seconds(4), every(0.15, 4), 0.1), after: () => enveloped({ attackCurve: 1, decayCurve: 1, releaseCurve: 1 }, seconds(4), every(0.15, 4), 0.1) },
  { name: 'env-velocity', before: () => velocities(0), after: () => velocities(1) },
  // The LFO.
  { name: 'lfo-phase', before: () => tremolo({ rate: 2, phase: 0 }, 1.5), after: () => tremolo({ rate: 2, phase: 0.5 }, 1.5) },
  { name: 'lfo-fade', before: () => fadeIn(0), after: () => fadeIn(1.5) },
  { name: 'lfo-smooth', before: () => vibrato(lfo(seconds(5), { shape: 4, rate: 4 }), 69, 3), after: () => vibrato(lfo(seconds(5), { shape: 5, rate: 4 }), 69, 3) },
  { name: 'lfo-one-shot', before: () => sweep(0), after: () => sweep(2) },
  { name: 'lfo-seed', before: () => vibrato(lfo(seconds(5), { shape: 4, rate: 4, seed: 1 }), 69, 3), after: () => vibrato(lfo(seconds(5), { shape: 4, rate: 4, seed: 2 }), 69, 3) },
  { name: 'lfo-voices', before: () => twoVoices(1), after: () => twoVoices(0) },
  { name: 'lfo-fade-retrigger', checkout: () => tremolo({ rate: 4, fade: 0.3 }, 0.75, plainSine()) },
  // The comb.
  { name: 'comb-in-tune', before: sineNotes, after: combNotes },
  { name: 'comb-position', before: () => plucked(0), after: () => plucked(0.5) },
  { name: 'comb-jump-down', after: () => jump(33) },
  { name: 'comb-jump-up', after: () => jump(69) },
  { name: 'comb-4k-damped', before: () => highDamped(0.5), after: () => highDamped(0.9) },
  // The tripwires.
  { name: 'drive-full-scale', before: () => fullScaleDrive(0), after: () => fullScaleDrive(1) },
  { name: 'sync-2.7', before: () => synced(2.7, 'normal'), after: () => synced(2.7, 'high') },
  { name: 'high-chord', before: () => chord('normal'), after: () => chord('high') },
  { name: 'high-dry-wet', before: () => dryWet('normal'), after: () => dryWet('high') },
  { name: 'pad-kick', after: padKick },
  { name: 'start-from-rest', before: () => fromRest(1), after: () => fromRest(0) },
  { name: 'osc-retrigger', before: () => retriggered(0), after: () => retriggered(1) },
  // Step 13's faults, before and after the step (`--step-13`).
  { name: 'steal-chord', checkout: fullPool },
  { name: 'mute', checkout: muted },
  { name: 'solo', checkout: soloed },
  { name: 'predelay-sweep', checkout: predelaySweep },
  { name: 'organ-stab', checkout: ref('factory/keys-and-synths/organ-stab') },
  { name: 'predelay-jump', checkout: predelayJumps },
]

// ---------------------------------------------------------------------------------------------------------------------------------

/** The peak of the last demo written, printed with its item. */
let lastPeak = 0
const demo = (render: () => Audio, file: string): void => {
  const audio = render()
  let peak = 0
  for (const v of audio) {
    if (!Number.isFinite(v)) throw new Error(`${file}: not finite`)
    peak = Math.max(peak, Math.abs(v))
  }
  if (peak >= 1) throw new Error(`${file}: reaches 0 dBFS (peak ${peak.toFixed(3)})`)
  writeWav(file, encodeWavChannels([audio], sr, 32))
  lastPeak = Math.max(lastPeak, peak)
}
const side = (set: string, which: Side, file: string): void => {
  if (typeof which === 'function') return demo(which, file)
  const from = join(set, `${which}.wav`)
  if (!existsSync(from)) throw new Error(`${from} is not there`)
  copyFileSync(from, file)
}
/** A side of step 13's rows, rendered by this checkout's code. */
const byCheckout = (which: Side, file: string): void => {
  if (typeof which === 'function') return demo(which, file)
  const render = referenceRenders().find((candidate) => candidate.id === which)
  if (render === undefined) throw new Error(`No reference render ${which}`)
  writeWav(file, wavBytes(renderReference(render)))
}

mkdirSync(out, { recursive: true })
const started = performance.now()
let written = 0
items.forEach((item, i) => {
  const number = String(i + 1).padStart(2, '0')
  lastPeak = 0
  if (onlyRows !== undefined && !onlyRows.has(i + 1)) return
  if ('checkout' in item) {
    if (step13 === undefined) return console.log(`${number} ${item.name}: step 13's, made by ${STEP_13}`)
    byCheckout(item.checkout, join(out, `${number}-${item.name}-${step13}.wav`))
    written++
  } else {
    if (step13 !== undefined) return
    if (item.before !== undefined) side(beforeSet, item.before, join(out, `${number}-${item.name}-before.wav`))
    side(afterSet, item.after, join(out, `${number}-${item.name}-after.wav`))
    written += item.before === undefined ? 1 : 2
  }
  console.log(`${number} ${item.name}${lastPeak > 0 ? ` (demo peak ${(20 * Math.log10(lastPeak)).toFixed(1)} dBFS)` : ''}`)
})
console.log(`${written} files to ${out} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
