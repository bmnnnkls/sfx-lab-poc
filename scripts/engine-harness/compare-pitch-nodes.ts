/**
 * I3b step 4's comparison with the commit before it, read through `git archive` as I1's port read I0's code (I3b decision 205):
 *
 * * the sampler bound to `Note.pitch` (`note.pitch>sampler.param:pitch`) against the sampler at <commit> on
 *   `note.frequency>sampler.freq`, through an instrument each, over the 128 keys and three roots: its speed, read from a ramp's
 *   value (exact in float32), within a thousandth of a cent; and at a pitch equal to its root, bit for bit against the sampler
 *   at <commit> at its original speed (nothing on `freq`), in every mode, from two starts, with a tune;
 * * the hashes `sampler.node.test.ts` holds for its hash cases at a pitch equal to the root, taken here with the sampler at
 *   <commit> at its original speed, and the same cases on the new sampler, the pitch held and on a buffer;
 * * the comb's `pitch` (as `Note.pitch` hands it: a float32) with `transpose`, against the comb at <commit> following the voice's
 *   frequency with `pitch` as the offset: the period it works out, within a thousandth of a cent, over the 128 keys and between
 *   them (a bent note), at five transpositions;
 * * both on a moving pitch (a buffer, converted per frame through `exp2`): the sampler's read after a block of glide against the
 *   sampler at <commit> on the same glide in Hz on `freq` and against `2 **` per frame, and the comb's period at each frame of a
 *   block against the comb at <commit> on the same glide as its offset under a buffer and against `2 **`, each within a
 *   thousandth of a cent;
 * * the oscillator with nothing on `fm` against the oscillator at <commit>, bit for bit: every waveform, with and without its
 *   `freq` and `pitch` inputs, without a buffer and under one on Freq or Detune, 200 blocks of each.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-pitch-nodes.ts [<commit>]
 *
 * <commit> is the commit before step 4, `1197fbe` when absent. Its `src/core` is extracted once into
 * `$TMPDIR/sfx-pitch-nodes-<commit>/`. Prints a line per check and exits 1 when one fails. Imports only relative paths: the
 * loader does not resolve the @core aliases.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as newProbe from '../../src/core/dsp/probe.ts'
import * as newRegistry from '../../src/core/dsp/registry.ts'
import * as newFacts from '../../src/core/dsp/voice-facts.ts'
import * as newInstrument from '../../src/core/instrument/instrument.ts'
import * as newSanitize from '../../src/core/instrument/sanitize.ts'
import * as newEdit from '../../src/core/patch/edit.ts'
import * as newBank from '../../src/core/sample/sample-bank.ts'

const commit = process.argv[2] ?? '1197fbe'
const RATE = 48000
const BLOCK = 128
/** A thousandth of a cent, the bound of the step's check. */
const BOUND_CENTS = 1e-3

// ---- The code at <commit>

const root = join(process.env.TMPDIR ?? tmpdir(), `sfx-pitch-nodes-${commit}`)
if (!existsSync(join(root, 'src/core/index.ts'))) {
  mkdirSync(root, { recursive: true })
  execFileSync('tar', ['-x', '-C', root], { input: execFileSync('git', ['archive', commit, 'src/core'], { maxBuffer: 1 << 30 }) })
}
const at = (path: string) => import(pathToFileURL(join(root, 'src/core', path)).href)

interface Lib {
  readonly probe: typeof newProbe
  readonly registry: typeof newRegistry
  readonly facts: typeof newFacts
  readonly instrument: typeof newInstrument
  readonly sanitize: typeof newSanitize
  readonly edit: typeof newEdit
  readonly bank: typeof newBank
}
const now: Lib = { probe: newProbe, registry: newRegistry, facts: newFacts, instrument: newInstrument, sanitize: newSanitize, edit: newEdit, bank: newBank }
const before: Lib = {
  probe: await at('dsp/probe.ts'),
  registry: await at('dsp/registry.ts'),
  facts: await at('dsp/voice-facts.ts'),
  instrument: await at('instrument/instrument.ts'),
  sanitize: await at('instrument/sanitize.ts'),
  edit: await at('patch/edit.ts'),
  bank: await at('sample/sample-bank.ts'),
}

let failed = 0
const report = (ok: boolean, line: string) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`)
}
const cents = (ratio: number) => 1200 * Math.log2(ratio)
const sameBits = (a: Float32Array, b: Float32Array) => a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0

// ---- The sampler through an instrument

/** A ramp whose every frame is exact in float32 (k / 2^20), so the value read is where the sampler read, within float32's step. */
const RAMP = 2 ** 20
type Wiring = 'freq' | 'unwired' | 'pitch'

const samplerPatch = (lib: Lib, wiring: Wiring, params: Readonly<Record<string, number>>, sampleId: string) => {
  const { addNode, connect, createNode, setNodeParam } = lib.edit
  const note = createNode('note', 0, 0)
  const sampler = { ...createNode('sampler', 0, 0), sampleId }
  const out = createNode('output', 0, 0)
  let patch = [note, sampler, out].reduce(addNode, { nodes: [], connections: [] })
  for (const [id, value] of Object.entries(params)) patch = setNodeParam(patch, sampler.id, id, value)
  const wires: Array<[string, string, string, string]> = [
    [note.id, 'gate', sampler.id, 'gate'],
    [sampler.id, 'out', out.id, 'in'],
    ...(wiring === 'freq' ? [[note.id, 'frequency', sampler.id, 'freq'] as [string, string, string, string]] : []),
    ...(wiring === 'pitch' ? [[note.id, 'pitch', sampler.id, 'param:pitch'] as [string, string, string, string]] : []),
  ]
  for (const [a, p, b, q] of wires) patch = connect(patch, { node: a, port: p }, { node: b, port: q })
  if (patch.connections.length !== wires.length) throw new Error(`a wire was refused (${wiring})`)
  return patch
}

/** One note of `key` on a one-voice instrument, `frames` frames of its first channel. */
const playSampler = (lib: Lib, wiring: Wiring, params: Readonly<Record<string, number>>, bank: unknown, sampleId: string, key: number, frames: number): Float32Array => {
  const instrument = new lib.instrument.Instrument(samplerPatch(lib, wiring, params, sampleId), RATE, 1, bank as never, undefined, undefined, lib.sanitize.createNonFiniteCount())
  instrument.noteOn(key)
  const out = new Float32Array(frames)
  for (let offset = 0; offset < frames; offset += BLOCK) {
    const length = Math.min(BLOCK, frames - offset)
    out.set((instrument.render(length)[0] as Float32Array).subarray(0, length), offset)
  }
  return out
}

const rampBank = (lib: Lib) => {
  const bank = new lib.bank.SampleBank()
  bank.set({ id: 'ramp', sampleRate: RATE, channels: [Float32Array.from({ length: RAMP }, (_, i) => i / RAMP)] })
  return bank
}

const ROOTS = [24, 60, 96]
{
  const banks = { now: rampBank(now), before: rampBank(before) }
  let worstAgainstBefore = 0
  let worstAgainstExact = 0
  let worstBeforeAgainstExact = 0
  let where = ''
  for (const rootKey of ROOTS) {
    for (let key = 0; key < 128; key++) {
      const exact = 2 ** ((key - rootKey) / 12)
      // The last frame read before the ramp's end, a second at most, and the distance read from halfway there (the Note's gate
      // rises at the note's second frame, after its one-frame dip, so the read starts a frame late).
      const last = Math.min(RATE, Math.floor((0.9 * RAMP) / exact))
      const half = last >> 1
      const speedOf = (out: Float32Array) => (((out[last] as number) - (out[half] as number)) * RAMP) / (last - half)
      const after = speedOf(playSampler(now, 'pitch', { root: rootKey }, banks.now, 'ramp', key, last + 1))
      const prior = speedOf(playSampler(before, 'freq', { root: rootKey }, banks.before, 'ramp', key, last + 1))
      const error = Math.abs(cents(after / prior))
      if (error > worstAgainstBefore) {
        worstAgainstBefore = error
        where = `key ${key}, root ${rootKey}`
      }
      worstAgainstExact = Math.max(worstAgainstExact, Math.abs(cents(after / exact)))
      worstBeforeAgainstExact = Math.max(worstBeforeAgainstExact, Math.abs(cents(prior / exact)))
    }
  }
  report(worstAgainstBefore <= BOUND_CENTS, `sampler, Note.pitch against ${commit}'s note.frequency>freq through an instrument, 128 keys x roots ${ROOTS.join(', ')}: speed read from the ramp within ${worstAgainstBefore.toExponential(3)} cent (worst at ${where}); against 2^((key - root)/12) ${worstAgainstExact.toExponential(3)} cent, ${commit}'s ${worstBeforeAgainstExact.toExponential(3)} (a read of two float32 frames resolves about 3e-4 cent)`)
}
{
  // The same speeds without the read's resolution: what each sampler moves by per frame, from its own state after a block. At
  // <commit> `(frequency / rootFrequency) · speed` per frame, `frequency` the Note's as its float32 buffer holds it; now `increment`.
  const state = (lib: Lib, params: Readonly<Record<string, number>>, frequency: number | null) => {
    const definition = lib.registry.requireNodeDefinition('sampler')
    const probe = lib.probe.probeOf(definition, RATE)
    probe.setSample('ramp')
    for (const [id, value] of Object.entries(params)) probe.set(id, value)
    const inputs = definition.inputs.map((port) => (port.id === 'freq' && frequency !== null ? new Float32Array(BLOCK).fill(frequency) : null))
    probe.process({ frames: BLOCK, sampleRate: RATE, samples: rampBank(lib) as never }, inputs, [new Float32Array(BLOCK)])
    return probe.node as unknown as { increment: number; rootFrequency: number; speed: number }
  }
  let worst = 0
  let where = ''
  for (const rootKey of ROOTS) {
    for (let key = 0; key < 128; key++) {
      const frequency = 440 * 2 ** ((key - 69) / 12)
      const old = state(before, { root: rootKey }, frequency)
      const prior = (Math.fround(frequency) / old.rootFrequency) * old.speed
      const after = state(now, { root: rootKey, pitch: Math.fround(key) }, null).increment
      const error = Math.abs(cents(after / prior))
      if (error > worst) {
        worst = error
        where = `key ${key}, root ${rootKey}`
      }
    }
  }
  report(worst <= BOUND_CENTS, `sampler, its increment per frame against ${commit}'s with the Note's frequency on freq, 128 keys x roots ${ROOTS.join(', ')}: within ${worst.toExponential(3)} cent (worst at ${where}; ${commit}'s float32 Hz)`)
}

/** A sample that is not a ramp: a sine under noise, stereo at 44.1 kHz, so a read anywhere tells. */
const toneBank = (lib: Lib) => {
  const bank = new lib.bank.SampleBank()
  let state = 7
  const noise = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state / 0x100000000) * 2 - 1
  }
  bank.set({ id: 'tone', sampleRate: 44100, channels: [Float32Array.from({ length: 30000 }, (_, i) => Math.sin(i / 9) * 0.5 + noise() * 0.1), Float32Array.from({ length: 30000 }, (_, i) => Math.cos(i / 13) * 0.3)] })
  return bank
}
{
  const banks = { now: toneBank(now), before: toneBank(before) }
  let cases = 0
  let equal = 0
  for (const rootKey of ROOTS) {
    for (const params of [{ mode: 0 }, { mode: 1, start: 0.37 }, { mode: 2, tune: 7 }, { mode: 2, start: 0.5, tune: -13 }]) {
      const after = playSampler(now, 'pitch', { root: rootKey, ...params }, banks.now, 'tone', rootKey, 40000)
      const prior = playSampler(before, 'unwired', { root: rootKey, ...params }, banks.before, 'tone', rootKey, 40000)
      cases++
      if (sameBits(after, prior) && after.some((value) => value !== 0)) equal++
    }
  }
  report(equal === cases, `sampler at a pitch equal to its root, bound to Note.pitch, against ${commit}'s at its original speed: ${equal} of ${cases} renders bit for bit (40000 frames, four settings, roots ${ROOTS.join(', ')})`)
}

// ---- The sampler test's hash cases at the root

const ROOT_FREQUENCY = 440
const rampFor = (lib: Lib, sampleRate = RATE) => {
  const bank = new lib.bank.SampleBank()
  bank.set({ id: 'ramp', sampleRate, channels: [Float32Array.from({ length: 1000 }, (_, i) => i / 1000)] })
  return bank
}
const stereoFor = (lib: Lib) => {
  const bank = new lib.bank.SampleBank()
  bank.set({ id: 'ramp', sampleRate: 44100, channels: [Float32Array.from({ length: 777 }, (_, i) => Math.sin(i / 9)), Float32Array.from({ length: 777 }, (_, i) => Math.cos(i / 13) * 0.3)] })
  return bank
}
type Pitched = 'held' | 'buffer' | null
/**
 * The sampler test's `run`: `frames` frames of a probe made for `channels`, the gate as `gate` says. At <commit> nothing on
 * `freq` (`pitched` null); now Pitch at the root, held (`held`) or on a buffer of it (`buffer`).
 */
const runProbe = (lib: Lib, bank: unknown, channels: number, params: Readonly<Record<string, number>>, frames: number, gate: (i: number) => boolean, pitched: Pitched): Float32Array[] => {
  const probe = lib.probe.probeOf(lib.registry.requireNodeDefinition('sampler'), RATE, 0, channels)
  probe.setSample('ramp')
  for (const [id, value] of Object.entries(params)) probe.set(id, value)
  const definition = lib.registry.requireNodeDefinition('sampler')
  const pitchAt = definition.params.findIndex((spec) => spec.id === 'pitch')
  if (pitched !== null) probe.set('pitch', params.root as number)
  if (pitched === 'buffer') (probe.frame.buffers as Array<Float32Array | null>)[pitchAt] = new Float32Array(frames).fill(params.root as number)
  const out = Array.from({ length: channels }, () => new Float32Array(frames))
  const gates = Float32Array.from({ length: frames }, (_, i) => (gate(i) ? 1 : 0))
  const inputs = definition.inputs.map((port) => (port.id === 'gate' ? gates : null))
  probe.process({ frames, sampleRate: RATE, voice: lib.facts.voiceFacts({ frequency: ROOT_FREQUENCY, velocity: 1, gate: true, trigger: 0 }), samples: bank as never }, inputs, [out])
  return out
}
const hashCases = (lib: Lib, pitched: Pitched): Record<string, string> => {
  const loop = createHash('sha256')
  for (const make of [() => rampFor(lib), () => stereoFor(lib)]) {
    const bank = make()
    for (const span of [{ from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
      bank.setLoop('ramp', span)
      const [out] = runProbe(lib, bank, 1, { mode: 2, root: 69, tune: 7 }, 3000, (i) => i < 2500, pitched)
      loop.update(new Uint8Array((out as Float32Array).buffer))
    }
  }
  const plain = createHash('sha256')
  for (const make of [() => rampFor(lib), () => rampFor(lib, 44100), () => stereoFor(lib)]) {
    const bank = make()
    bank.setLoop('other', { from: 1, to: 5 })
    for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) {
      const [out] = runProbe(lib, bank, 1, { mode, start, root: 60, tune: 7 }, 3000, (i) => (i >= 5 && i < 1700) || i >= 2100, pitched)
      plain.update(new Uint8Array((out as Float32Array).buffer))
    }
  }
  const stereo = createHash('sha256')
  const bank = stereoFor(lib)
  for (const span of [null, { from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
    bank.setLoop('ramp', span)
    for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) {
      for (const channel of runProbe(lib, bank, 2, { mode, start, root: 60, tune: 7 }, 3000, (i) => (i >= 5 && i < 1700) || i >= 2100, pitched)) stereo.update(new Uint8Array(channel.buffer))
    }
  }
  return { loop: loop.digest('hex'), plain: plain.digest('hex'), stereo: stereo.digest('hex') }
}
{
  const prior = hashCases(before, null)
  const held = hashCases(now, 'held')
  const buffered = hashCases(now, 'buffer')
  for (const name of ['loop', 'plain', 'stereo']) {
    report(prior[name] === held[name] && prior[name] === buffered[name], `sampler hash case '${name}' at a pitch equal to its root: ${commit} at its original speed ${prior[name]}, now held ${held[name] === prior[name] ? 'the same' : held[name]}, on a buffer ${buffered[name] === prior[name] ? 'the same' : buffered[name]}`)
  }
}

// ---- The comb's period

{
  const combOf = (lib: Lib) => lib.probe.probeOf(lib.registry.requireNodeDefinition('comb'), RATE)
  const periodOf = (lib: Lib, params: Readonly<Record<string, number>>, frequency: number): number => {
    const probe = combOf(lib)
    for (const [id, value] of Object.entries(params)) probe.set(id, value)
    probe.process({ frames: BLOCK, sampleRate: RATE, voice: lib.facts.voiceFacts({ frequency, velocity: 1, gate: true, trigger: 0 }), samples: { get: () => undefined, loopOf: () => undefined } }, [new Float32Array(BLOCK)], [new Float32Array(BLOCK)])
    return (probe.node as unknown as { period: number }).period
  }
  let worst = 0
  let worstWhole = 0
  let where = ''
  let count = 0
  for (let key = 0; key < 128; key++) {
    for (const pitch of [key, key + 0.37]) {
      for (const transpose of [-36, -12.5, 0, 7, 24]) {
        // As the voice hands it: the frequency fact in doubles at <commit>, `Note.pitch` a float32 now.
        const frequency = 440 * 2 ** ((pitch - 69) / 12)
        const prior = periodOf(before, { follow: 0, pitch: transpose }, frequency)
        const after = periodOf(now, { pitch: Math.fround(pitch), transpose }, 0)
        const error = Math.abs(cents(prior / after))
        count++
        if (pitch === key) worstWhole = Math.max(worstWhole, error)
        if (error > worst) {
          worst = error
          where = `pitch ${pitch}, transpose ${transpose}`
        }
      }
    }
  }
  report(worst <= BOUND_CENTS, `comb, pitch and transpose against ${commit}'s note mode: ${count} periods within ${worst.toExponential(3)} cent (worst at ${where}: the pitch's float32, as Note.pitch hands it; ${worstWhole.toExponential(3)} at the whole keys)`)
}

// ---- A moving pitch, converted per frame

{
  // The sampler: a glide of `span` semitones over `frames` frames from `from`, on Pitch now and as the Note's frequency in Hz on
  // `freq` at <commit> (its float32, as the Note's buffer held it). Where the read is after the glide is the sum of the frames' speeds.
  const LONG = 2 ** 22
  const longRamp = (lib: Lib) => {
    const bank = new lib.bank.SampleBank()
    bank.set({ id: 'ramp', sampleRate: RATE, channels: [Float32Array.from({ length: LONG }, (_, i) => i / LONG)] })
    return bank
  }
  const banks = { now: longRamp(now), before: longRamp(before) }
  const glideRead = (lib: Lib, bank: unknown, rootKey: number, pitches: Float32Array): number => {
    const definition = lib.registry.requireNodeDefinition('sampler')
    const probe = lib.probe.probeOf(definition, RATE)
    probe.setSample('ramp')
    probe.set('root', rootKey)
    const frames = pitches.length
    const gate = new Float32Array(frames).fill(1)
    let hz: Float32Array | null = null
    if (lib === now) {
      probe.set('pitch', pitches[0] as number)
      ;(probe.frame.buffers as Array<Float32Array | null>)[definition.params.findIndex((spec) => spec.id === 'pitch')] = pitches
    } else hz = pitches.map((pitch) => 440 * 2 ** ((pitch - 69) / 12))
    const out = new Float32Array(frames)
    const inputs = definition.inputs.map((port) => (port.id === 'gate' ? gate : port.id === 'freq' ? hz : null))
    probe.process({ frames, sampleRate: RATE, samples: bank as never }, inputs, [out])
    return (out[frames - 1] as number) * LONG
  }
  let worstBefore = 0
  let worstExact = 0
  for (const rootKey of ROOTS) {
    // From key 1: Pitch is held inside 0 to 135, and key 0's glide starts below 0.
    for (let key = 1; key < 128; key += 3) {
      const frames = 1024
      // From half a semitone below the key to a third above, every frame another pitch.
      const pitches = Float32Array.from({ length: frames }, (_, i) => key - 0.5 + (0.83 * i) / frames)
      const after = glideRead(now, banks.now, rootKey, pitches)
      const prior = glideRead(before, banks.before, rootKey, pitches)
      let exact = 0
      for (let i = 0; i < frames - 1; i++) exact += 2 ** (((pitches[i] as number) - rootKey) / 12)
      worstBefore = Math.max(worstBefore, Math.abs(cents(after / prior)))
      worstExact = Math.max(worstExact, Math.abs(cents(after / exact)))
    }
  }
  report(Math.max(worstBefore, worstExact) <= BOUND_CENTS, `sampler on a moving pitch (a glide on a buffer, exp2 per frame), keys 1 to 127 by 3 x roots ${ROOTS.join(', ')}: the read after 1024 frames within ${worstBefore.toExponential(3)} cent of ${commit}'s on the glide in Hz, ${worstExact.toExponential(3)} of 2 ** per frame`)
}
{
  // The comb: a glide of its pitch over a block, read each frame. At <commit> the same glide as its offset under a buffer, around
  // the voice's frequency at the key.
  let worstBefore = 0
  let worstExact = 0
  const periods = (lib: Lib, key: number, transpose: number, glide: Float32Array): number[] => {
    const definition = lib.registry.requireNodeDefinition('comb')
    const probe = lib.probe.probeOf(definition, RATE)
    const pitchAt = definition.params.findIndex((spec) => spec.id === 'pitch')
    let frequency = 0
    if (lib === now) {
      probe.set('transpose', transpose)
      probe.set('pitch', key)
      ;(probe.frame.buffers as Array<Float32Array | null>)[pitchAt] = glide.map((offset) => key + offset)
    } else {
      frequency = 440 * 2 ** ((key - 69) / 12)
      probe.set('follow', 0)
      probe.set('pitch', transpose)
      ;(probe.frame.buffers as Array<Float32Array | null>)[pitchAt] = glide.map((offset) => offset + transpose)
    }
    const found: number[] = []
    for (let i = 1; i <= BLOCK; i++) {
      // A block of `i` frames each time, from a fresh node, so its period after the block is the one of frame `i - 1`.
      const fresh = lib.probe.probeOf(definition, RATE)
      for (const id of ['transpose', 'pitch', 'follow']) if (definition.params.some((spec) => spec.id === id)) fresh.set(id, probe.get(id))
      ;(fresh.frame.buffers as Array<Float32Array | null>)[pitchAt] = (probe.frame.buffers as Array<Float32Array | null>)[pitchAt] as Float32Array
      fresh.process({ frames: i, sampleRate: RATE, voice: lib.facts.voiceFacts({ frequency, velocity: 1, gate: true, trigger: 0 }), samples: { get: () => undefined, loopOf: () => undefined } }, [new Float32Array(i)], [new Float32Array(i)])
      found.push((fresh.node as unknown as { period: number }).period)
    }
    return found
  }
  for (let key = 12; key < 128; key += 5) {
    for (const transpose of [-12.5, 0, 7]) {
      // From the key up 0.9 semitones over the block, Math.fround'ed as a buffer holds it: every frame another pitch.
      const glide = Float32Array.from({ length: BLOCK }, (_, i) => (0.9 * (i + 1)) / BLOCK)
      const after = periods(now, key, transpose, glide)
      const prior = periods(before, key, transpose, glide)
      after.forEach((period, i) => {
        const pitch = Math.fround(key + (glide[i] as number))
        const exact = RATE / Math.min(8000, Math.max(20, 440 * 2 ** ((pitch + transpose - 69) / 12)))
        worstBefore = Math.max(worstBefore, Math.abs(cents((prior[i] as number) / period)))
        worstExact = Math.max(worstExact, Math.abs(cents(exact / period)))
      })
    }
  }
  report(Math.max(worstBefore, worstExact) <= BOUND_CENTS, `comb on a moving pitch (a glide on a buffer, exp2 per frame), keys 12 to 127 by 5 x three transpositions, each frame of a block: its period within ${worstBefore.toExponential(3)} cent of ${commit}'s on the glide as its offset, ${worstExact.toExponential(3)} of 2 ** per frame`)
}

// ---- The oscillator with nothing on `fm`

{
  const noise = (length: number, lo: number, hi: number, seed: number) => {
    let state = seed
    return Float32Array.from({ length }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return lo + (state / 0x100000000) * (hi - lo)
    })
  }
  const BLOCKS = 200
  const oscillatorRun = (lib: Lib, waveform: number, freq: boolean, pitch: boolean, buffered: string | null): Float32Array => {
    const definition = lib.registry.requireNodeDefinition('oscillator')
    const probe = lib.probe.probeOf(definition, RATE)
    probe.set('waveform', waveform)
    probe.set('detune', 7)
    const freqIn = noise(BLOCKS * BLOCK, 60, 900, 3)
    const pitchIn = noise(BLOCKS * BLOCK, -1, 1, 5)
    const curve = buffered === 'frequency' ? noise(BLOCKS * BLOCK, 100, 900, 7) : buffered === 'detune' ? noise(BLOCKS * BLOCK, -50, 50, 9) : null
    const index = definition.params.findIndex((spec) => spec.id === buffered)
    const out = new Float32Array(BLOCKS * BLOCK)
    for (let block = 0; block < BLOCKS; block++) {
      const from = block * BLOCK
      const slice = (buffer: Float32Array) => buffer.subarray(from, from + BLOCK)
      // Every other block under the buffer, so the node goes back and forth between its two loops.
      const under = curve !== null && block % 2 === 0
      ;(probe.frame.buffers as Array<Float32Array | null>)[index < 0 ? 0 : index] = under ? slice(curve) : null
      if (curve !== null && !under) probe.set(buffered as string, curve[from + BLOCK - 1] as number)
      const inputs = definition.inputs.map((port) => (port.id === 'freq' && freq ? slice(freqIn) : port.id === 'pitch' && pitch ? slice(pitchIn) : null))
      probe.process({ frames: BLOCK, sampleRate: RATE, samples: { get: () => undefined, loopOf: () => undefined } }, inputs, [out.subarray(from, from + BLOCK)])
    }
    return out
  }
  let cases = 0
  let equal = 0
  for (const waveform of [0, 1, 2, 3]) for (const freq of [false, true]) for (const pitch of [false, true]) for (const buffered of [null, 'frequency', 'detune']) {
    cases++
    if (sameBits(oscillatorRun(now, waveform, freq, pitch, buffered), oscillatorRun(before, waveform, freq, pitch, buffered))) equal++
  }
  report(equal === cases, `oscillator with nothing on fm against ${commit}: ${equal} of ${cases} renders bit for bit (${BLOCKS} blocks; four waveforms, freq and pitch inputs on and off, no buffer or one on Freq or Detune every other block)`)
}

process.exit(failed === 0 ? 0 : 1)
