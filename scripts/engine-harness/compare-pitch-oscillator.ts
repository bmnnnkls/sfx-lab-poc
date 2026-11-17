/**
 * I3b step 5's comparison with the commit before it, read through `git archive` as step 4's `compare-pitch-nodes.ts` reads its
 * own (I3b decision 205): the oscillator on its `pitch` parameter, the filter's key tracking from the pitch fact, and each rule of
 * the content's rewire (decision 4), each on a small patch against the old path at <commit>.
 *
 * * The oscillator bound to `Note.pitch` (`note.pitch>osc.param:pitch`) against the oscillator at <commit> on
 *   `note.frequency>osc.freq`, through an instrument each, over the 128 keys: its frequency, read from its phase over one frame
 *   (doubles), within a thousandth of a cent; and a 4 s render of each, the largest difference within what that frequency error
 *   allows the phase (2π times the drift, and float32's rounding of the output).
 * * A bend moving at every render and a glide, through an instrument whose renders are split at 128, 100 and 7 frames: the
 *   oscillator's phase increment at every frame (read from its phase over prefixes of the render, from its own state), against
 *   the frequency of the pitch it was handed, and no step from one frame to the next larger than the pitch ramp's slope and a
 *   float32 step of the pitch, render edges included.
 * * The conversions counted: once per block with `2 **` on a still pitch, per frame through `exp2` on a moving one.
 * * The filter's key tracking against the ratio at <commit> (the frequency fact over 261.6256 Hz), over pitches and amounts.
 * * The rewire, each rule against its old path: a fixed ratio as an *Add* of semitones; a ratio on a knob through *Ratio to
 *   semitones* (the FM bell's modulator) and the Mallet's bend `1 − Bend · fall²` the same way; the organ's vibrato `1 + lfo · d`
 *   as a pitch route of `12 · log2(1 + d)` semitones; a CV into the cutoff input at A octaves as a route at A octaves (the cutoff
 *   the filter designs for, per 16-frame stretch, inside the knob's range and at its ends).
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-pitch-oscillator.ts [<commit>]
 *
 * <commit> is the commit before step 5, `79a1490` when absent. Its `src/core` is extracted once into `$TMPDIR/sfx-pitch-nodes-<commit>/`.
 * Prints a line per check and exits 1 when one fails. Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as newProbe from '../../src/core/dsp/probe.ts'
import * as newRegistry from '../../src/core/dsp/registry.ts'
import * as newFacts from '../../src/core/dsp/voice-facts.ts'
import * as newInstrument from '../../src/core/instrument/instrument.ts'
import * as newSanitize from '../../src/core/instrument/sanitize.ts'
import * as newFx from '../../src/core/instrument/fx-graph.ts'
import * as newMidi from '../../src/core/midi/index.ts'
import * as newPatch from '../../src/core/patch/index.ts'
import * as newSample from '../../src/core/sample/sample-bank.ts'

const commit = process.argv[2] ?? '79a1490'
const RATE = 48000
const BLOCK = 128
const BOUND_CENTS = 1e-3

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
  readonly fx: typeof newFx
  readonly midi: typeof newMidi
  readonly patch: typeof newPatch
  readonly sample: typeof newSample
}
const now: Lib = { probe: newProbe, registry: newRegistry, facts: newFacts, instrument: newInstrument, sanitize: newSanitize, fx: newFx, midi: newMidi, patch: newPatch, sample: newSample }
const before: Lib = {
  probe: await at('dsp/probe.ts'),
  registry: await at('dsp/registry.ts'),
  facts: await at('dsp/voice-facts.ts'),
  instrument: await at('instrument/instrument.ts'),
  sanitize: await at('instrument/sanitize.ts'),
  fx: await at('instrument/fx-graph.ts'),
  midi: await at('midi/index.ts'),
  patch: await at('patch/index.ts'),
  sample: await at('sample/sample-bank.ts'),
}

let failed = 0
const report = (ok: boolean, line: string) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`)
}
const cents = (ratio: number) => 1200 * Math.log2(ratio)
const ulp32 = (value: number): number => 2 ** (Math.floor(Math.log2(Math.max(Math.abs(value), 2 ** -126))) - 23)

// ---- Oscillators through an instrument, each one's node kept as it is made

/** The oscillators each library makes, in order: the registry's definition is the one the engine creates from. */
const made = new Map<Lib, Array<{ phase: number }>>()
for (const lib of [now, before]) {
  const definition = lib.registry.requireNodeDefinition('oscillator') as { create: (setup: unknown) => unknown }
  const create = definition.create
  const list: Array<{ phase: number }> = []
  made.set(lib, list)
  definition.create = (setup: unknown) => {
    const node = create(setup) as { phase: number }
    list.push(node)
    return node
  }
}

type Spec = { id: string; type: string; params?: Record<string, number> }
/** An instrument of `nodes` and `wires` (`a.port>b.port`, a route as `@depth`), one voice; the oscillator `o`'s node and the output. */
const instrumentOf = (lib: Lib, nodes: readonly Spec[], wires: readonly string[], expression?: unknown, mono = false) => {
  const graph = lib.patch.noteGraphFrom(nodes as never, [])
  const connections = wires.map((wire, index) => {
    const [ends, depth] = wire.split('@')
    const [from, to] = ends!.split('>')
    const [fromNode, fromPort] = from!.split('.')
    const [toNode, ...toPort] = to!.split('.')
    return { id: `w${index}`, from: { node: fromNode!, port: fromPort! }, to: { node: toNode!, port: toPort.join('.') }, ...(depth === undefined ? {} : { role: 'route' as const, depth: Number(depth) }) }
  })
  const list = made.get(lib)!
  const first = list.length
  const instrument = new lib.instrument.Instrument({ ...graph, connections } as never, RATE, 1, new lib.sample.SampleBank(), undefined, expression as never, lib.sanitize.createNonFiniteCount())
  if (mono) (instrument as unknown as { setVoiceSettings: (s: unknown) => void }).setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'always', time: 0.05, unit: 'seconds' } })
  // Of the voice and its two spares, the first voice's oscillators (by id order of the patch): the first one made is `o`'s.
  return { instrument, osc: () => list[first] as { phase: number } }
}

/** The frequency an oscillator plays now, from its phase over one frame (a frequency under 48 kHz moves it by less than a cycle). */
const frequencyOf = (instrument: { render: (frames: number) => unknown }, osc: () => { phase: number }): number => {
  const from = osc().phase
  instrument.render(1)
  const step = osc().phase - from
  return (step < 0 ? step + 1 : step) * RATE
}

const SAW = 1
{
  let worst = 0
  let worstExact = 0
  let where = 0
  let worstRender = 0
  let renderWhere = 0
  for (let key = 0; key < 128; key++) {
    const playing = (lib: Lib) => {
      const nodes: Spec[] = [{ id: 'o', type: 'oscillator', params: { waveform: 0 } }, { id: 'n', type: 'note' }, { id: 'out', type: 'output' }]
      const wires = [lib === now ? 'n.pitch>o.param:pitch' : 'n.frequency>o.freq', 'o.out>out.in']
      const built = instrumentOf(lib, nodes, wires)
      built.instrument.noteOn(key)
      built.instrument.render(BLOCK)
      return built
    }
    const a = playing(now)
    const b = playing(before)
    const fa = frequencyOf(a.instrument, a.osc)
    const fb = frequencyOf(b.instrument, b.osc)
    const error = Math.abs(cents(fa / fb))
    if (error > worst) {
      worst = error
      where = key
    }
    worstExact = Math.max(worstExact, Math.abs(cents(fa / (440 * 2 ** ((key - 69) / 12)))))
    // A 4 s render of each, from the note's start: the phase drifts by the frequencies' difference.
    const ra = playing(now).instrument
    const rb = playing(before).instrument
    let largest = 0
    let bound = 0
    const drift = Math.abs(fa - fb) / RATE
    for (let block = 1; block < (4 * RATE) / BLOCK; block++) {
      const x = ra.render(BLOCK)[0] as Float32Array
      const y = rb.render(BLOCK)[0] as Float32Array
      for (let i = 0; i < BLOCK; i++) {
        largest = Math.max(largest, Math.abs((x[i] as number) - (y[i] as number)))
        bound = Math.max(bound, 2 * Math.PI * drift * (block * BLOCK + i + 1) + 2 * 2 ** -24)
      }
    }
    const ratio = largest / bound
    if (ratio > worstRender) {
      worstRender = ratio
      renderWhere = key
    }
  }
  report(worst <= BOUND_CENTS, `oscillator, Note.pitch on its pitch against ${commit}'s note.frequency>freq through an instrument, 128 keys: frequency within ${worst.toExponential(3)} cent (worst at key ${where}); against 440 · 2^((key − 69)/12) ${worstExact.toExponential(3)} (${commit}'s Hz was the Note's float32)`)
  report(worstRender <= 1, `oscillator, a 4 s sine of each key against ${commit}'s: the largest difference at most ${worstRender.toFixed(3)} of what the frequency error allows the phase (worst at key ${renderWhere})`)
}

// ---- A bend and a glide across render edges: the phase increment frame by frame

{
  type Snapshot = { phase: number; derived: Float64Array; fast: boolean; current: Float64Array; values: Float64Array; buffers: Array<Float32Array | null>; frames: number; increments: number[] }
  for (const piece of [128, 100, 7]) {
    const expression = now.midi.createTrackExpression(2)
    const nodes: Spec[] = [{ id: 'o', type: 'oscillator', params: { waveform: SAW } }, { id: 'n', type: 'note' }, { id: 'out', type: 'output' }]
    const { instrument, osc } = instrumentOf(now, nodes, ['n.pitch>o.param:pitch', 'o.out>out.in'], expression, true)
    instrument.noteOn(60)
    // Every process call of `o`, its state before and what it was handed, then each frame's increment from prefixes of it.
    const calls: Snapshot[] = []
    const node = osc() as unknown as { phase: number; derived: Float64Array; fast: boolean; held: { current: Float64Array }; process: (c: { frames: number; sampleRate: number }, io: unknown, p: { values: Float64Array; buffers: ReadonlyArray<Float32Array | null> }) => void }
    const real = node.process.bind(node)
    const original = (Object.getPrototypeOf(node) as { process: typeof node.process }).process
    node.process = (context, io, params) => {
      calls.push({ phase: node.phase, derived: Float64Array.from(node.derived), fast: node.fast, current: Float64Array.from(node.held.current), values: Float64Array.from(params.values), buffers: params.buffers.map((buffer) => (buffer ? Float32Array.from(buffer.subarray(0, context.frames)) : null)), frames: context.frames, increments: [] })
      real(context, io, params)
    }
    let k = 0
    const renderFor = (frames: number) => {
      for (let done = 0; done < frames; done += piece) {
        expression.bend = 0.3 * Math.sin(0.7 * k++)
        instrument.render(Math.min(piece, frames - done))
      }
    }
    renderFor(1000)
    instrument.noteOn(72)
    renderFor(3500)
    // Each call's increments: a fresh oscillator with the call's state, run over its first f frames, f = 1..frames.
    const definition = now.registry.requireNodeDefinition('oscillator')
    const pitches: number[] = []
    const increments: number[] = []
    const edges = new Set<number>()
    for (const call of calls) {
      if (call.frames === 0) continue
      edges.add(increments.length)
      let last = call.phase
      for (let f = 1; f <= call.frames; f++) {
        const shadow = definition.create({ sampleRate: RATE, structural: new Float64Array(8), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 }) as unknown as typeof node
        shadow.phase = call.phase
        shadow.derived.set(call.derived)
        shadow.fast = call.fast
        shadow.held.current.set(call.current)
        original.call(shadow, { frames: f, sampleRate: RATE } as never, { inputs: [null], outputs: [[new Float32Array(f)]] } as never, { values: call.values, buffers: call.buffers, latched: new Uint16Array(call.values.length) } as never)
        const step = shadow.phase - last
        increments.push(step < 0 ? step + 1 : step)
        last = shadow.phase
        const buffer = call.buffers[1]
        pitches.push(buffer ? (buffer[f - 1] as number) : (call.values[1] as number))
      }
    }
    // Against the pitch each frame was handed (the held value of a frame that is not finite never comes up here).
    let worstConversion = 0
    for (let i = 0; i < increments.length; i++) {
      const exact = (440 * 2 ** (((pitches[i] as number) - 69) / 12)) / RATE
      worstConversion = Math.max(worstConversion, Math.abs((increments[i] as number) / exact - 1))
    }
    // The pitch ramp's slope (its largest frame-to-frame move inside a render) and the increments' steps, at render edges too.
    let slope = 0
    for (let i = 1; i < pitches.length; i++) if (!edges.has(i)) slope = Math.max(slope, Math.abs((pitches[i] as number) - (pitches[i - 1] as number)))
    let worstStep = 0
    let edgeWorst = 0
    for (let i = 1; i < increments.length; i++) {
      const inc = increments[i] as number
      const allowed = ((Math.LN2 / 12) * (slope + ulp32(pitches[i] as number)) + 6e-9) * inc
      const step = Math.abs(inc - (increments[i - 1] as number)) / allowed
      worstStep = Math.max(worstStep, step)
      if (edges.has(i)) edgeWorst = Math.max(edgeWorst, step)
    }
    report(worstConversion <= 3e-9 && worstStep <= 1, `oscillator under a bend moving every render and a mono glide, renders of ${piece} frames (${increments.length} frames): the phase increment within ${worstConversion.toExponential(2)} of the frequency of the pitch handed it; its largest step ${worstStep.toFixed(3)} of the ramp's slope (${slope.toExponential(3)} st a frame) and a float32 step of the pitch, ${edgeWorst.toFixed(3)} at render edges`)
  }
}

// ---- The conversions counted

{
  // `2 **` is `derive` (wrapped on the instance: a conversion is a frequency it changed); `exp2` is `exp2At`, which writes the
  // exponent's element twice for each conversion (the exponent, then 2 to it), counted through a proxy on the node's `derived`.
  const run = (moving: boolean) => {
    const counts = { slow: 0, exponentWrites: 0 }
    const expression = now.midi.createTrackExpression(2)
    const { instrument, osc } = instrumentOf(now, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, { id: 'out', type: 'output' }], ['n.pitch>o.param:pitch', 'o.out>out.in'], expression)
    const node = osc() as unknown as { derived: Float64Array; derive: () => void }
    const derived = node.derived
    ;(node as { derived: Float64Array }).derived = new Proxy(derived, {
      get: (target, key) => {
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
      set: (target, key, value) => {
        if (key === '3') counts.exponentWrites++
        return Reflect.set(target, key, value)
      },
    })
    const derive = node.derive.bind(node)
    node.derive = () => {
      const hz = derived[0]
      derive()
      if (derived[0] !== hz) counts.slow++
    }
    instrument.noteOn(60)
    // A block for the note's start, then 100 more: the wheel still, or moving every block.
    instrument.render(BLOCK)
    instrument.render(BLOCK)
    counts.slow = 0
    counts.exponentWrites = 0
    for (let block = 0; block < 100; block++) {
      if (moving) expression.bend = 0.5 * Math.sin(block / 3)
      instrument.render(BLOCK)
    }
    return { slow: counts.slow, fast: counts.exponentWrites / 2 }
  }
  const still = run(false)
  const moving = run(true)
  // A moving block converts its first frame with `2 **` (`derive`, at the block's start, as without a buffer) and every frame after
  // it whose pitch moved through `exp2`; a frame whose float32 pitch equals the one before converts nothing.
  report(still.slow + still.fast === 0 && moving.slow <= 100 && moving.slow + moving.fast >= 100 * 120, `the conversions: a still pitch ${still.slow} with 2 ** and ${still.fast} through exp2 over 100 blocks (once, at the note's start, before them); a moving one ${moving.slow} with 2 ** (the blocks' first frames) and ${moving.fast} through exp2 (${(moving.fast / 100).toFixed(1)} a block)`)
}

// ---- Key tracking

{
  let worst = 0
  for (let pitch = 0; pitch <= 127; pitch += 0.25) {
    for (const amount of [0.01, 0.25, 0.5, 0.77, 1]) {
      const tracked = (lib: Lib) => {
        const probe = lib.probe.probeOf(lib.registry.requireNodeDefinition('filter'), RATE)
        probe.set('keyTrack', amount)
        const voice = lib.facts.voiceFacts({ pitch, gate: true })
        probe.process({ frames: BLOCK, sampleRate: RATE, voice, samples: { get: () => undefined, loopOf: () => undefined } }, [new Float32Array(BLOCK), null], [new Float32Array(BLOCK)])
        return (probe.node as unknown as { tracked: number }).tracked
      }
      worst = Math.max(worst, Math.abs(tracked(now) / tracked(before) - 1))
    }
  }
  report(worst <= 2e-7, `filter key tracking from the pitch fact against ${commit}'s ratio from the frequency fact, pitches 0 to 127 by a quarter, five amounts: within ${worst.toExponential(3)} (261.6256 Hz is 1.3e-7 off C4)`)
}

// ---- The rewire's rules

/** The frequency of `o` after a block of `key`, through an instrument of each library's wiring. */
const ruled = (lib: Lib, nodes: readonly Spec[], wires: readonly string[], key: number): number => {
  const { instrument, osc } = instrumentOf(lib, nodes, wires)
  instrument.noteOn(key)
  instrument.render(BLOCK)
  instrument.render(BLOCK)
  return frequencyOf(instrument, osc)
}
const out = (): Spec => ({ id: 'out', type: 'output' })
{
  // A fixed ratio: the Note's frequency times it into `freq`, against an Add of its semitones to the Note's pitch.
  let worst = 0
  for (const ratio of [0.5, 1.5, 2, 2.76, 3, 4, 8]) {
    // Keys whose shifted pitch stays inside the oscillator's 0 to 135 (the Hz at <commit> was not held to a range).
    for (let key = 12; key + 12 * Math.log2(ratio) <= 135; key += 7) {
      const a = ruled(now, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, { id: 'r', type: 'add', params: { b: 12 * Math.log2(ratio) } }, out()], ['n.pitch>r.a', 'r.out>o.param:pitch', 'o.out>out.in'], key)
      const b = ruled(before, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, { id: 'r', type: 'multiply', params: { b: ratio } }, out()], ['n.frequency>r.a', 'r.out>o.freq', 'o.out>out.in'], key)
      worst = Math.max(worst, Math.abs(cents(a / b)))
    }
  }
  report(worst <= BOUND_CENTS, `rewire, a fixed ratio (0.5 to 8) as an Add of 12 · log2(ratio) to Note.pitch against ${commit}'s note.frequency × ratio into freq, keys from 12 to where the pitch stays at 135 or under: within ${worst.toExponential(3)} cent`)
}
{
  // A ratio on a knob (the FM bell's modulator) through Ratio to semitones, and the Mallet's bend: a ratio below 1.
  let worstKnob = 0
  let worstBend = 0
  for (let key = 24; key < 100; key += 5) {
    for (const ratio of [0.5, 1, 1.37, 3.5, 7.9]) {
      const knob: Spec = { id: 'k', type: 'control', params: { value: ratio, min: 0.5, max: 8, curve: 1 } }
      const a = ruled(now, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, knob, { id: 's', type: 'ratioToSemitones' }, { id: 'r', type: 'add' }, out()], ['k.out>s.ratio', 'n.pitch>r.a', 's.out>r.b', 'r.out>o.param:pitch', 'o.out>out.in'], key)
      const b = ruled(before, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, knob, { id: 'r', type: 'multiply' }, out()], ['n.frequency>r.a', 'k.out>r.b', 'r.out>o.freq', 'o.out>out.in'], key)
      worstKnob = Math.max(worstKnob, Math.abs(cents(a / b)))
    }
    for (const swing of [0, 0.03, 0.09, 0.2]) {
      // 1 − swing, as `start` makes it from Bend · fall², the Mallet's carrier: (1 − swing) times the pitch's Hz at <commit>.
      const start: Spec = { id: 'st', type: 'subtract', params: { a: 1, b: swing } }
      const a = ruled(now, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, start, { id: 's', type: 'ratioToSemitones' }, { id: 'r', type: 'add' }, out()], ['st.out>s.ratio', 'n.pitch>r.a', 's.out>r.b', 'r.out>o.param:pitch', 'o.out>out.in'], key)
      const b = ruled(before, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, start, { id: 'r', type: 'multiply' }, out()], ['st.out>r.a', 'n.frequency>r.b', 'r.out>o.freq', 'o.out>out.in'], key)
      worstBend = Math.max(worstBend, Math.abs(cents(a / b)))
    }
  }
  report(worstKnob <= BOUND_CENTS && worstBend <= BOUND_CENTS, `rewire, a ratio on a knob through Ratio to semitones against ${commit}'s Hz times the knob: within ${worstKnob.toExponential(3)} cent; the Mallet's bend (1 − swing) the same way: ${worstBend.toExponential(3)} cent (float32's rounding of the ratio's semitones, of the old Hz products)`)
}
{
  // The organ's vibrato: the Note's frequency times 1 + lfo · 0.0035 at <commit>, its pitch plus lfo · 12 · log2(1.0035) now.
  const d = 0.0035
  const depth = 12 * Math.log2(1 + d)
  let worst = 0
  let worstAt = 0
  for (let key = 36; key < 96; key += 11) {
    for (let s = -1; s <= 1.0001; s += 0.125) {
      const lfo: Spec = { id: 'l', type: 'control', params: { value: s, min: -1, max: 1 } }
      const a = ruled(now, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, lfo, { id: 'v', type: 'multiply', params: { b: depth } }, { id: 'r', type: 'add' }, out()], ['l.out>v.a', 'n.pitch>r.a', 'v.out>r.b', 'r.out>o.param:pitch', 'o.out>out.in'], key)
      const b = ruled(before, [{ id: 'o', type: 'oscillator' }, { id: 'n', type: 'note' }, lfo, { id: 'v', type: 'multiply', params: { b: d } }, { id: 'p', type: 'add', params: { a: 1 } }, { id: 'r', type: 'multiply' }, out()], ['l.out>v.a', 'v.out>p.b', 'n.frequency>r.a', 'p.out>r.b', 'r.out>o.freq', 'o.out>out.in'], key)
      const error = Math.abs(cents(a / b))
      if (error > worst) {
        worst = error
        worstAt = s
      }
    }
  }
  // The rule's own error, the bound: (1 + d)^s against 1 + d · s is d² · s(s − 1) / 2 in nepers to second order, quadratic in s and
  // worst at s = −1 (d² nepers), so no linear depth cancels it; there it is 1200 · log2(1 / (1 − d²)) cent, 0.0212. With a float32 step of
  // the pitch (the Note's buffer and the Add's output hold it) on top: 100 · 2^-17 cent for a pitch under 128.
  const bound = 1200 * Math.log2(1 / (1 - d * d)) + 100 * 2 ** -17
  report(worst <= bound, `rewire, the organ's vibrato as lfo · 12 · log2(1.0035) semitones on the pitch against ${commit}'s note.frequency × (1 + lfo · 0.0035), the LFO from −1 to 1: within ${worst.toFixed(4)} cent (worst at lfo ${worstAt}), inside the rule's own ${bound.toFixed(4)}: 1200 · log2(1 / (1 − d²)) at the trough, where the exponential vibrato is sharp of the linear one, and a float32 step of the pitch`)
}
{
  // A CV into the cutoff input at A octaves against a route at A octaves: the cutoff the filter designs each 16-frame stretch for.
  let worstInside = 0
  let clamped = 0
  let held = 0
  for (const octaves of [1, 1.6, 2.5, 5, 6]) {
    for (const base of [55, 260, 1300, 9000]) {
      const cv = Float32Array.from({ length: BLOCK }, (_, i) => Math.sin(i / 9) * (i % 3 === 0 ? 1 : 0.7))
      // At <commit>: the filter's own arithmetic on its `cutoff` input, read from its design at each stretch's first frame.
      const old = before.probe.probeOf(before.registry.requireNodeDefinition('filter'), RATE)
      old.set('cutoff', base)
      old.set('cvAmount', octaves)
      const designs: number[] = []
      for (let start = 0; start < BLOCK; start += 16) {
        old.process({ frames: 16, sampleRate: RATE, samples: { get: () => undefined, loopOf: () => undefined } }, [new Float32Array(16), cv.subarray(start, start + 16)], [new Float32Array(16)])
        designs.push((old.node as unknown as { args: Float64Array }).args[0] as number)
      }
      // Now: a route from Track in into the cutoff at octaves / log2(1000), the value the parameter's buffer holds at each frame.
      const patch = {
        nodes: [{ id: 'k', type: 'trackIn', x: 0, y: 0, params: {} }, { id: 'f', type: 'filter', x: 0, y: 0, params: { cutoff: base } }, { id: 'out', type: 'trackOut', x: 0, y: 0, params: {} }],
        connections: [{ id: 'r', from: { node: 'k', port: 'out' }, to: { node: 'f', port: 'param:cutoff' }, role: 'route' as const, depth: octaves / Math.log2(1000) }, { id: 'o', from: { node: 'f', port: 'out' }, to: { node: 'out', port: 'in' } }],
      }
      const graph = new now.fx.FxGraph(patch as never, RATE, new now.sample.SampleBank(), undefined, now.sanitize.createNonFiniteCount())
      // Read the buffer the node is handed: the filter's `held` takes it per stretch; wrap its process to copy the buffer.
      let seen: Float32Array | null = null
      type Run = { process: (c: unknown, io: unknown, p: { buffers: ReadonlyArray<Float32Array | null> }) => void }
      const stage = (graph as unknown as { stage: { byId: Map<string, { runs: Run[] }> } }).stage
      const target = stage.byId.get('f')?.runs[0]
      if (!target) throw new Error('no filter instance found')
      const process = target.process.bind(target)
      target.process = (c, io, p) => {
        seen = p.buffers[1] ? Float32Array.from(p.buffers[1] as Float32Array) : null
        process(c, io, p)
      }
      graph.process([cv], BLOCK)
      if (!seen) throw new Error('the cutoff had no buffer')
      for (let k = 0; k < designs.length; k++) {
        const value = (seen as Float32Array)[k * 16] as number
        const old = designs[k] as number
        if (old >= 20 && old <= 20000) worstInside = Math.max(worstInside, Math.abs(value / old - 1))
        else {
          clamped++
          if (value === (old > 20000 ? 20000 : 20)) held++
        }
      }
    }
  }
  report(worstInside <= 2 ** -24 + 5e-9 && held === clamped && clamped > 0, `rewire, a CV into the cutoff at A octaves (1 to 6) as a route at A over 9.97 octaves, against ${commit}'s design per stretch: inside 20 Hz to 20 kHz within ${worstInside.toExponential(3)} (float32 and exp2), and ${held} of ${clamped} stretches past an end held at it (the CV was not clamped)`)
}

process.exit(failed === 0 ? 0 : 1)
