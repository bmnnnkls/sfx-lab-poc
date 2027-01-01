import { describe, expect, it } from 'vitest'
import { paramSockets } from '../param-sockets'
import { lanePhase } from '../random'
import { requireNodeDefinition } from '../registry'
import type { DspNode, ProcessContext, Quality } from '../types'
import { voiceFacts } from '../voice-facts'

/*
 * The oscillator against the Design of I5 (plan `PLAN-engine-pi-i5-dsp-kit.md`, "The oscillator"; ADR-0003, ADR-0011, ADR-0014):
 * its parameters and ports, the two frames it runs late, its inputs (`fm` a share of the frequency, `pm` in turns, `sync` a rise
 * through 0 placed between two frames), its starts (*note* and *free*, the lanes' time offset), a change of wave, the paths' and
 * the blocks' agreement, and *Lo-fi*, the oscillator before I5 bit for bit against its arithmetic written again here. The
 * aliasing, the harmonics and the pitch are `tests/quality/oscillator.quality.test.ts`'s.
 */

const RATE = 48000
const BLOCK = 128
const definition = requireNodeDefinition('oscillator')
const samples = { get: () => undefined, loopOf: () => undefined }
const indexOf = (id: string): number => definition.params.findIndex((spec) => spec.id === id)
const WAVEFORM = indexOf('waveform')
const PITCH = indexOf('pitch')
const DETUNE = indexOf('detune')
const inputOf = (id: string): number => definition.inputs.findIndex((port) => port.id === id)
/** The frames the band-limited waves run late (the edge correction's, `aa/blep.ts`). */
const LATE = 2

const hzOf = (pitch: number): number => 440 * 2 ** ((pitch - 69) / 12)
const noteOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440)

/** Seeded noise in [lo, hi), the same every run, rounded to float32 as a buffer holds it. */
const noise = (length: number, lo: number, hi: number, seed: number): Float32Array => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return lo + (state / 0x100000000) * (hi - lo)
  })
}

const bits = (signal: Float32Array): number[] => Array.from(new Uint32Array(signal.buffer, signal.byteOffset, signal.length))

interface Osc {
  readonly dsp: DspNode
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
}

/** An oscillator made with `params` (the structural `lofi` read in `create`), at `quality`, in `lane`. */
const make = (params: Record<string, number> = {}, quality: Quality = 'normal', lane = 0, sampleRate = RATE): Osc => {
  const values = Float64Array.from(definition.params, (spec) => params[spec.id] ?? spec.default)
  const dsp = definition.create({ sampleRate, structural: Float64Array.from(values), channels: 1, layout: 'mono', channel: 0, quality, voiceSalt: 0, lane })
  return { dsp, values, buffers: definition.params.map(() => null) }
}

interface Run {
  /** Inputs by id, read from the run's frame `at` on. */
  readonly inputs?: Readonly<Record<string, Float32Array>>
  /** The voice's `TRIGGER` fact for this call; no voice when absent. */
  readonly trigger?: number
  readonly sampleRate?: number
}

/** One `process` of `frames` frames into `out` from `at`, the inputs read from `at` too. */
const run = (osc: Osc, frames: number, out: Float32Array, at = 0, options: Run = {}): void => {
  const inputs = definition.inputs.map((port) => {
    const signal = options.inputs?.[port.id]
    return signal ? [signal.subarray(at)] : null
  })
  const context: ProcessContext = { frames, hop: 1, sampleRate: options.sampleRate ?? RATE, tempo: 120, samples, ...(options.trigger === undefined ? {} : { voice: voiceFacts({ trigger: options.trigger, gate: true }) }) }
  osc.dsp.process(context, { inputs, outputs: [[out.subarray(at)]], read: Uint8Array.of(1) }, { values: osc.values, buffers: osc.buffers, latched: new Uint16Array(osc.values.length) })
}

/** `total` frames in blocks of `block` (the last one shorter), the same inputs and voice throughout. */
const render = (osc: Osc, total: number, block = BLOCK, options: Run = {}): Float32Array => {
  const out = new Float32Array(total)
  for (let at = 0; at < total; at += block) run(osc, Math.min(block, total - at), out, at, options)
  return out
}

/** The phase the frames of a saw (`2 · phase − 1`) read, with no edge near. */
const sawPhase = (value: number): number => (value + 1) / 2

describe('the parameters and the ports (decision 9, ADR-0003, ADR-0014)', () => {
  it('waveform (sine, saw, pulse, triangle), pitch, detune, width, phase, retrigger (free, note) and lofi (off, on), in that order', () => {
    expect(definition.params.map((spec) => spec.id)).toEqual(['waveform', 'pitch', 'detune', 'width', 'phase', 'retrigger', 'lofi', 'active'])
    const spec = (id: string) => definition.params[indexOf(id)]!
    expect(spec('waveform').options).toEqual(['sine', 'saw', 'pulse', 'triangle'])
    expect([spec('pitch').min, spec('pitch').max, spec('pitch').default, spec('pitch').format, spec('pitch').rate, spec('pitch').mainInput]).toEqual([0, 135, 57, 'midiNote', 'audio', true])
    expect([spec('detune').min, spec('detune').max, spec('detune').rate]).toEqual([-1200, 1200, 'audio'])
    expect([spec('width').min, spec('width').max, spec('width').default, spec('width').rate]).toEqual([0.01, 0.99, 0.5, 'audio'])
    expect([spec('phase').min, spec('phase').max, spec('phase').default, spec('phase').smoothMs]).toEqual([0, 1, 0, 0])
    expect([spec('retrigger').options, spec('retrigger').default]).toEqual([['free', 'note'], 0])
    expect([spec('lofi').options, spec('lofi').default, spec('lofi').structural]).toEqual([['off', 'on'], 0, true])
  })

  it('takes `pm` (a phase), `fm` (a value) and `sync` (a trigger) in ADR-0003’s order, and gives `out`', () => {
    expect(definition.inputs.map((port) => [port.id, port.kind, port.carries])).toEqual([['pm', 'audio', 'phase'], ['fm', 'audio', 'value'], ['sync', 'audio', 'trigger']])
    expect(definition.outputs.map((port) => port.id)).toEqual(['out'])
  })

  it('declares oversampling 1, and *Lo-fi* has no socket (structural: read in `create`, ADR-0005)', () => {
    expect(definition.oversampling).toBe(1)
    expect(paramSockets(definition).map((socket) => socket.id)).not.toContain('param:lofi')
    expect(paramSockets(definition).map((socket) => socket.id)).toContain('param:width')
  })
})

describe('the band-limited waves run two frames late, in every wave', () => {
  it('a sine: frame n + 2 is sin(2π · n · f / rate), within the fast sine’s bound and float32’s rounding', () => {
    for (const hz of [55, 440, 3520.5]) {
      const out = render(make({ waveform: 0, pitch: noteOf(hz) }), 4 * BLOCK)
      expect(Array.from(out.subarray(0, LATE)), `${hz} Hz`).toEqual([0, 0])
      let worst = 0
      for (let n = 0; n + LATE < out.length; n++) worst = Math.max(worst, Math.abs((out[n + LATE] as number) - Math.sin((2 * Math.PI * hz * n) / RATE)))
      expect(worst, `${hz} Hz`).toBeLessThan(1e-7)
    }
  })

  it('a saw: frame n + 2 is 2 · phase − 1 of frame n wherever no edge lies within two frames (the correction is local, the top’s taps leave a line as it is)', () => {
    const hz = 210.5
    const inc = hz / RATE
    const out = render(make({ waveform: 1, pitch: noteOf(hz) }), 8 * BLOCK)
    let compared = 0
    for (let n = 0; n + LATE < out.length; n++) {
      const phase = (n * inc) % 1
      const fromEdge = Math.min(phase, 1 - phase) / inc
      if (fromEdge < 3) continue
      expect(Math.abs((out[n + LATE] as number) - (2 * phase - 1)), `frame ${n}`).toBeLessThan(1e-6)
      compared++
    }
    expect(compared).toBeGreaterThan(900)
  })

  it('renders the same whatever the blocks are cut into: 128, 100, 7 and 1 frames, bit for bit, every wave', () => {
    for (const waveform of [0, 1, 2, 3]) {
      const params = { waveform, pitch: noteOf(1000.5), width: 0.3 }
      const whole = render(make(params), 1024)
      for (const block of [100, 7, 1]) expect(bits(render(make(params), 1024, block)), `waveform ${waveform}, blocks of ${block}`).toEqual(bits(whole))
    }
  })

  it('under a buffer that holds its values it renders as without one, within 1e-6 (the varying path’s arithmetic against the constant one’s)', () => {
    for (const waveform of [0, 1, 2, 3]) {
      const plain = make({ waveform, pitch: 64.3, detune: 7, width: 0.37 })
      const held = make({ waveform, pitch: 64.3, detune: 7, width: 0.37 })
      held.buffers[DETUNE] = new Float32Array(BLOCK).fill(7)
      held.buffers[indexOf('width')] = new Float32Array(BLOCK).fill(Math.fround(0.37))
      plain.values[indexOf('width')] = Math.fround(0.37)
      held.values[indexOf('width')] = Math.fround(0.37)
      const a = render(plain, 16 * BLOCK)
      const b = render(held, 16 * BLOCK)
      let worst = 0
      for (let n = 0; n < a.length; n++) worst = Math.max(worst, Math.abs((a[n] as number) - (b[n] as number)))
      expect(worst, `waveform ${waveform}`).toBeLessThan(1e-6)
    }
  })

  it('holds the pitch inside 0 to 135, and a pitch that is not a number keeps the last one', () => {
    const play = (pitch: number) => {
      const osc = make({ waveform: 1, pitch: 60 })
      const out = new Float32Array(BLOCK * 2)
      run(osc, BLOCK, out)
      osc.values[PITCH] = pitch
      run(osc, BLOCK, out, BLOCK)
      return bits(out)
    }
    expect(play(-40)).toEqual(play(0))
    expect(play(400)).toEqual(play(135))
    expect(play(Number.NaN)).toEqual(play(60))
    expect(play(0)).not.toEqual(play(60))
  })
})

describe('a change of wave at a block’s start', () => {
  it('is a band-limited jump: the wave before on the frame before, the new one after, no step of the naive wave’s height', () => {
    // A saw at 100 Hz switched to a pulse where the saw is near −1 and the pulse at +1: a naive jump of almost 2.
    for (const [from, to] of [[1, 2], [0, 2], [2, 3], [3, 0]] as const) {
      const osc = make({ waveform: from, pitch: noteOf(100) })
      const out = new Float32Array(8 * BLOCK)
      for (let block = 0; block < 8; block++) {
        if (block === 4) osc.values[WAVEFORM] = to
        run(osc, BLOCK, out, block * BLOCK)
      }
      // The jump is spread over the four frames around it: no frame to frame step is more than about half of it.
      let largest = 0
      for (let n = 4 * BLOCK - 4; n < 4 * BLOCK + 8; n++) largest = Math.max(largest, Math.abs((out[n] as number) - (out[n - 1] as number)))
      const r = (4 * BLOCK * 100) / RATE
      const wave = (shape: number, phase: number) => (shape === 0 ? Math.sin(2 * Math.PI * phase) : shape === 1 ? 2 * phase - 1 : shape === 2 ? (phase < 0.5 ? 1 : -1) : phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase)
      const jump = Math.abs(wave(to, r % 1) - wave(from, r % 1))
      expect(jump, `${from} to ${to}`).toBeGreaterThan(0.4)
      expect(largest, `${from} to ${to}: a jump of ${jump.toFixed(3)}`).toBeLessThan(0.6 * jump)
    }
  })
})

describe('`fm` (decision 10): a share of the frequency the pitch makes, added to it', () => {
  /** The frequency of a sine, from two frames apart far from the start: the phase it moves a frame. */
  const cyclesPerFrame = (out: Float32Array, from: number, frames: number): number => {
    let crossings = 0
    let first = -1
    let last = -1
    for (let n = from + 1; n < from + frames; n++) {
      if ((out[n - 1] as number) < 0 && (out[n] as number) >= 0) {
        const at = n - 1 + (out[n - 1] as number) / ((out[n - 1] as number) - (out[n] as number))
        if (first < 0) first = at
        last = at
        crossings++
      }
    }
    return (crossings - 1) / (last - first)
  }

  it('at 1 doubles the frequency on every note, C0 to C8, with and without a buffer', () => {
    for (const buffered of [false, true]) {
      for (let pitch = 12; pitch <= 108; pitch += 12) {
        const osc = make({ waveform: 0, pitch })
        if (buffered) osc.buffers[DETUNE] = new Float32Array(BLOCK)
        const fm = new Float32Array(64 * BLOCK).fill(1)
        const out = render(osc, 64 * BLOCK, BLOCK, { inputs: { fm } })
        const measured = cyclesPerFrame(out, BLOCK, 63 * BLOCK) * RATE
        expect(Math.abs(1200 * Math.log2(measured / (2 * hzOf(pitch)))), `pitch ${pitch}${buffered ? ', buffered' : ''}`).toBeLessThan(0.05)
      }
    }
  })

  it('a constant `fm` plays the pitch whose frequency is the product: 1 an octave up, 3 two octaves, −0.5 an octave down', () => {
    for (const [fm, pitch] of [[1, 81], [3, 93], [-0.5, 57]] as const) {
      const withFm = render(make({ waveform: 1, pitch: 69 }), 16 * BLOCK, BLOCK, { inputs: { fm: new Float32Array(16 * BLOCK).fill(fm) } })
      const plain = render(make({ waveform: 1, pitch }), 16 * BLOCK)
      let worst = 0
      for (let n = 0; n < plain.length; n++) worst = Math.max(worst, Math.abs((withFm[n] as number) - (plain[n] as number)))
      expect(worst, `fm ${fm}`).toBeLessThan(1e-4)
    }
  })

  it('through 0 runs backwards and stays finite, the sine and *Lo-fi* within ±1 and the corrected waves within their forward peak', () => {
    // The owner's wording (2026-12-05): each corrected wave against its own peak running forwards at the same frequency (the band-limited
    // saw's 1.11 and the start's 1.22 among them), not against ±1; the sine and the naive waves of *Lo-fi* against ±1. For 10 s each.
    for (const [waveform, lofi] of [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [2, 1], [3, 1]] as const) {
      // 220 Hz times (1 − 1.4545…): a net −100 Hz.
      const fm = new Float32Array(BLOCK).fill(-320 / 220)
      const osc = make({ waveform, pitch: 57, lofi })
      const forwards = render(make({ waveform, pitch: noteOf(100) }), 375 * BLOCK)
      const forwardPeak = waveform === 0 || lofi === 1 ? 1 : Math.max(...forwards.map(Math.abs))
      const out = new Float32Array(BLOCK)
      let largest = 0
      let finite = true
      for (let block = 0; block < (10 * RATE) / BLOCK; block++) {
        run(osc, BLOCK, out, 0, { inputs: { fm } })
        for (const value of out) {
          largest = Math.max(largest, Math.abs(value))
          finite &&= Number.isFinite(value)
        }
      }
      expect(finite, `waveform ${waveform}, lofi ${lofi}`).toBe(true)
      expect(largest, `waveform ${waveform}, lofi ${lofi}`).toBeLessThanOrEqual(waveform === 0 || lofi === 1 ? 1 : forwardPeak + 1e-3)
    }
    // The sine backwards is the sine of the negative frequency: −sin of the forward one.
    const back = render(make({ waveform: 0, pitch: 57 }), 8 * BLOCK, BLOCK, { inputs: { fm: new Float32Array(8 * BLOCK).fill(-2) } })
    for (let n = 0; n + LATE < back.length; n++) expect(Math.abs((back[n + LATE] as number) + Math.sin((2 * Math.PI * 220 * n) / RATE)), `frame ${n}`).toBeLessThan(2e-6)
  })
})

describe('`pm` (decision 11): in turns, added to the phase', () => {
  it('a ramp of one whole turn is one cycle: after it the wave is the wave without it', () => {
    const frames = 8 * BLOCK
    const ramp = 480
    const pm = Float32Array.from({ length: frames }, (_, n) => Math.min(1, n / ramp))
    for (const waveform of [0, 1, 3]) {
      const moved = render(make({ waveform, pitch: noteOf(150) }), frames, BLOCK, { inputs: { pm } })
      const plain = render(make({ waveform, pitch: noteOf(150) }), frames)
      let worst = 0
      for (let n = ramp + LATE + 4; n < frames; n++) worst = Math.max(worst, Math.abs((moved[n] as number) - (plain[n] as number)))
      expect(worst, `waveform ${waveform}`).toBeLessThan(1e-4)
      // And while it moves it is ahead: a cycle more over the ramp.
      expect(bits(moved.subarray(LATE + 10, ramp))).not.toEqual(bits(plain.subarray(LATE + 10, ramp)))
    }
  })

  it('a phasor on `pm` is a frequency, at `normal` and `high`: a 480 Hz sine with 0.0125 turn a frame on it (600 Hz) plays 1080 Hz, its wraps no glitch', () => {
    // The phasor wraps every 80 frames; at `high` the step up halfway between two frames goes the nearer way round (0.9875 to 0 through
    // 0.99375, not 0.49375). Against a 1080 Hz sine the only difference is `pm`'s one frame of lag: 2 · sin(π · 0.0125) = 0.0785.
    const frames = 64 * BLOCK
    const pm = Float32Array.from({ length: frames }, (_, n) => (n * 0.0125) % 1)
    for (const quality of ['normal', 'high'] as const) {
      const moved = render(make({ waveform: 0, pitch: noteOf(480) }, quality), frames, BLOCK, { inputs: { pm } })
      const plain = render(make({ waveform: 0, pitch: noteOf(1080) }, quality), frames)
      let worst = 0
      for (let n = 2 * BLOCK; n < frames; n++) worst = Math.max(worst, Math.abs((moved[n] as number) - (plain[n] as number)))
      expect(worst, quality).toBeLessThan(0.2)
    }
  })

  it('a constant quarter turn starts the wave a quarter of a cycle on, and holds it there', () => {
    const pm = new Float32Array(4 * BLOCK).fill(0.25)
    const out = render(make({ waveform: 0, pitch: noteOf(200) }), 4 * BLOCK, BLOCK, { inputs: { pm } })
    for (let n = 0; n + LATE < out.length; n++) expect(Math.abs((out[n + LATE] as number) - Math.cos((2 * Math.PI * 200 * n) / RATE)), `frame ${n}`).toBeLessThan(1e-6)
  })
})

describe('`sync`: a rise through 0 restarts the cycle at `phase`, at its fraction of a frame', () => {
  it('lands where the rise is, by a line through the two frames, a frame after it as every input acts, two frames late', () => {
    const hz = 100
    const inc = hz / RATE
    for (const fraction of [0.1, 0.37, 0.5, 0.9]) {
      for (const phase of [0, 0.3]) {
        const frames = 4 * BLOCK
        const rise = 300
        // Below 0 up to frame `rise − 1`, above it from `rise`: the line through them crosses 0 at `fraction` of the way.
        const sync = Float32Array.from({ length: frames }, (_, n) => (n < rise ? -fraction : 1 - fraction))
        const out = render(make({ waveform: 1, pitch: noteOf(hz), phase }), frames, BLOCK, { inputs: { sync } })
        // The reset lies at `rise − 1 + fraction`, acts on the step after the frame it is seen in (one frame), and comes out two late.
        const at = rise - 1 + fraction + 1 + LATE
        for (const after of [6, 20, 60]) {
          const n = Math.ceil(at) + after
          const expected = phase + (n - at) * inc
          expect(Math.abs(sawPhase(out[n] as number) - expected), `fraction ${fraction}, phase ${phase}, ${after} frames after`).toBeLessThan(1e-5)
        }
      }
    }
  })

  it('wired and silent, the sine is the sine: it never passes the top’s taps (within 1e-9, the varying path’s arithmetic, at `normal` and `high`)', () => {
    for (const quality of ['normal', 'high'] as const) {
      for (const hz of [2500, 5000, 7000, 10000]) {
        const frames = 16 * BLOCK
        const silent = render(make({ waveform: 0, pitch: noteOf(hz) }, quality), frames, BLOCK, { inputs: { sync: new Float32Array(frames) } })
        const plain = render(make({ waveform: 0, pitch: noteOf(hz) }, quality), frames)
        let worst = 0
        for (let n = 0; n < frames; n++) worst = Math.max(worst, Math.abs((silent[n] as number) - (plain[n] as number)))
        expect(worst, `${quality}, ${hz} Hz`).toBeLessThan(1e-9)
      }
    }
  })

  it('a rise from below 0 to exactly above it counts, a fall and a level above 0 do not', () => {
    const frames = 4 * BLOCK
    const held = Float32Array.from({ length: frames }, (_, n) => (n < 200 ? 0.5 : -0.5))
    expect(bits(render(make({ waveform: 1, pitch: 60 }), frames, BLOCK, { inputs: { sync: held } }))).toEqual(bits(render(make({ waveform: 1, pitch: 60 }), frames)))
  })
})

describe('starts: *note* restarts at `phase` at a note start of its voice; *free* runs on', () => {
  const hz = 100
  const inc = hz / RATE

  it('*note*: the phase goes to `phase` at the block of a new `TRIGGER`, at its first frame’s time; *free* and a node outside a voice run on', () => {
    for (const phase of [0, 0.25]) {
      const note = make({ waveform: 1, pitch: noteOf(hz), phase, retrigger: 1 })
      const free = make({ waveform: 1, pitch: noteOf(hz), phase, retrigger: 0 })
      const alone = make({ waveform: 1, pitch: noteOf(hz), phase, retrigger: 1 })
      const outs = [note, free, alone].map(() => new Float32Array(8 * BLOCK))
      for (let block = 0; block < 8; block++) {
        // A note at block 0 (the start) and another at block 5.
        const trigger = block < 5 ? 1 : 2
        run(note, BLOCK, outs[0]!, block * BLOCK, { trigger })
        run(free, BLOCK, outs[1]!, block * BLOCK, { trigger })
        run(alone, BLOCK, outs[2]!, block * BLOCK)
      }
      const start = 5 * BLOCK + LATE
      for (const after of [5, 30, 100]) {
        expect(Math.abs(sawPhase(outs[0]![start + after] as number) - (phase + after * inc)), `phase ${phase}, ${after} after the note`).toBeLessThan(1e-5)
        // Free: where it was going, from the start at block 0.
        const running = (phase + (5 * BLOCK + after) * inc) % 1
        expect(Math.abs(sawPhase(outs[1]![start + after] as number) - running), `free, ${after} after`).toBeLessThan(1e-5)
      }
      expect(bits(outs[2]!)).toEqual(bits(outs[1]!))
      // Up to the note the three are one wave.
      expect(bits(outs[0]!.subarray(0, 5 * BLOCK))).toEqual(bits(outs[1]!.subarray(0, 5 * BLOCK)))
    }
  })

  it('a sine restarted is band-limited too: no step of the naive jump’s height', () => {
    const osc = make({ waveform: 0, pitch: noteOf(hz), phase: 0.75, retrigger: 1 })
    const out = new Float32Array(8 * BLOCK)
    for (let block = 0; block < 8; block++) run(osc, BLOCK, out, block * BLOCK, { trigger: block < 5 ? 1 : 2 })
    const before = Math.sin(2 * Math.PI * ((0.75 + 5 * BLOCK * inc) % 1))
    const jump = Math.abs(-1 - before)
    let largest = 0
    for (let n = 5 * BLOCK; n < 5 * BLOCK + 8; n++) largest = Math.max(largest, Math.abs((out[n] as number) - (out[n - 1] as number)))
    expect(jump).toBeGreaterThan(0.5)
    expect(largest).toBeLessThan(0.6 * jump)
    // And it did restart: at 0.75 from the note's first frame on (the sine never passes the top's taps, so it is the sine itself).
    for (const after of [5, 30, 100]) expect(Math.abs((out[5 * BLOCK + LATE + after] as number) - Math.sin(2 * Math.PI * (0.75 + after * inc))), `${after} after`).toBeLessThan(1e-6)
  })

  it('a sine’s restart block is as loud as its neighbours at 1, 5 and 10 kHz, and the restarted sine itself from its fourth frame', () => {
    const peak = (out: Float32Array, block: number): number => Math.max(...out.subarray(block * BLOCK, (block + 1) * BLOCK).map(Math.abs))
    for (const hz of [1000, 5000, 10000]) {
      const step = hz / RATE
      const osc = make({ waveform: 0, pitch: noteOf(hz), phase: 0.3, retrigger: 1 })
      const out = new Float32Array(8 * BLOCK)
      for (let block = 0; block < 8; block++) run(osc, BLOCK, out, block * BLOCK, { trigger: block < 5 ? 1 : 2 })
      // 24 frames hold 5 cycles of 10 kHz: a block's peak is within 1 − cos(π / 24) = 0.0086 of 1, whatever its phase.
      for (const neighbour of [4, 6]) expect(Math.abs(peak(out, 5) - peak(out, neighbour)), `${hz} Hz against block ${neighbour}`).toBeLessThan(0.01)
      expect(peak(out, 5), `${hz} Hz`).toBeLessThanOrEqual(1)
      // The reset's residuals reach the naive frames −1 to 1 around it, output frames 1 to 3 of the block; from frame 4 on it is the sine.
      let worst = 0
      for (let n = 5 * BLOCK + LATE + 2; n < 6 * BLOCK; n++) worst = Math.max(worst, Math.abs((out[n] as number) - Math.sin(2 * Math.PI * (0.3 + (n - 5 * BLOCK - LATE) * step))))
      expect(worst, `${hz} Hz`).toBeLessThan(1e-6)
    }
  })

  it('a creation and a `reset()` start at `phase`: the same frames from both', () => {
    const osc = make({ waveform: 1, pitch: noteOf(hz), phase: 0.6 })
    const first = render(osc, 2 * BLOCK)
    osc.dsp.reset()
    const again = render(osc, 2 * BLOCK)
    expect(bits(again)).toEqual(bits(first))
    expect(Math.abs(sawPhase(first[LATE + 10] as number) - (0.6 + 10 * inc))).toBeLessThan(1e-5)
  })
})

describe('the lanes (X22): a lane starts at `phase` plus its frequency times its time offset, the lane’s draw times 50 ms', () => {
  /** The phase a sine started at, from its first two frames (`LATE` and `LATE + 1`). */
  const startOf = (out: Float32Array, inc: number): number => {
    const s0 = out[LATE] as number
    const s1 = out[LATE + 1] as number
    const c = (s1 - s0 * Math.cos(2 * Math.PI * inc)) / Math.sin(2 * Math.PI * inc)
    const turns = Math.atan2(s0, c) / (2 * Math.PI)
    return turns - Math.floor(turns)
  }
  const wrapped = (turns: number): number => {
    const r = turns - Math.round(turns)
    return Math.abs(r)
  }

  it('two oscillators of a lane at a 2:1 ratio start in the same relation in every lane, and the lanes differ', () => {
    const hz = 137.5
    const starts: number[] = []
    for (let lane = 0; lane < 8; lane++) {
      const low = startOf(render(make({ waveform: 0, pitch: noteOf(hz) }, 'normal', lane), BLOCK), hz / RATE)
      const high = startOf(render(make({ waveform: 0, pitch: noteOf(2 * hz) }, 'normal', lane), BLOCK), (2 * hz) / RATE)
      expect(wrapped(low - hz * lanePhase(lane) * 0.05), `lane ${lane}`).toBeLessThan(1e-6)
      expect(wrapped(high - 2 * low), `lane ${lane}`).toBeLessThan(1e-6)
      starts.push(low)
    }
    expect(starts[0]).toBeCloseTo(0, 6)
    expect(new Set(starts.map((start) => start.toFixed(4))).size).toBe(8)
  })
})

describe('`high` (decision 5): the core at twice the rate, down through the halfband', () => {
  it('runs finite and at its pitch, unlike `normal` (the halfband shifts its phase), and *Lo-fi* is the same at every quality', () => {
    const normal = render(make({ waveform: 1, pitch: 60 }), 16 * BLOCK)
    const high = render(make({ waveform: 1, pitch: 60 }, 'high'), 16 * BLOCK)
    expect(high.every(Number.isFinite)).toBe(true)
    expect(bits(high)).not.toEqual(bits(normal))
    for (const quality of ['draft', 'high'] as const) expect(bits(render(make({ waveform: 1, pitch: 60, lofi: 1 }, quality), 4 * BLOCK))).toEqual(bits(render(make({ waveform: 1, pitch: 60, lofi: 1 }), 4 * BLOCK)))
  })
})

describe('rule 4: a NaN frame on an input', () => {
  it('leaves the next block finite, on every wave and quality, through each input', () => {
    for (const quality of ['normal', 'high'] as const) {
      for (const waveform of [0, 1, 2, 3]) {
        for (const input of ['pm', 'fm', 'sync']) {
          const osc = make({ waveform }, quality)
          const signal = new Float32Array(BLOCK).fill(0.1)
          signal[40] = Number.NaN
          run(osc, BLOCK, new Float32Array(BLOCK), 0, { inputs: { [input]: signal } })
          let finite = true
          for (let block = 0; block < 4; block++) {
            const next = new Float32Array(BLOCK)
            run(osc, BLOCK, next, 0, { inputs: { [input]: new Float32Array(BLOCK).fill(0.1) } })
            finite &&= next.every(Number.isFinite)
          }
          expect(finite, `${quality}, waveform ${waveform}, ${input}`).toBe(true)
        }
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// *Lo-fi* (decision 12): the oscillator before I5, bit for bit

/** The oscillator before I5's arithmetic, written again: the frequency the pitch and the detune make, `fm` as a share of it (Hz before I5) added per frame, the phase wrapped both ways. */
const reference = (waveform: number, frequency: number, fm: Float32Array | null, frames: number, from = 0): { out: Float32Array; phase: number } => {
  const out = new Float32Array(frames)
  let phase = from
  for (let i = 0; i < frames; i++) {
    out[i] = waveform === 1 ? 2 * phase - 1 : waveform === 2 ? (phase < 0.5 ? 1 : -1) : waveform === 3 ? 1 - 4 * Math.abs(phase - 0.5) : Math.sin(2 * Math.PI * phase)
    phase += (fm !== null ? frequency + frequency * (fm[i] as number) : frequency) / RATE
    if (phase >= 1) phase -= Math.floor(phase)
    if (phase < 0) phase -= Math.floor(phase)
  }
  return { out, phase }
}

const lofi = (waveform: number): Osc => {
  const osc = make({ waveform, detune: 7, lofi: 1 })
  return osc
}

const phaseOf = (osc: Osc): number => (osc.dsp as unknown as { phase: number }).phase

/** The reference for a buffered block: the buffers' frames handed to `osc` as values, one frame per block, no buffer. */
const runFrameByFrame = (osc: Osc, frames: number, buffers: ReadonlyArray<Float32Array | null>, out: Float32Array, at = 0, fm: Float32Array | null = null): void => {
  for (let i = 0; i < frames; i++) {
    buffers.forEach((buffer, p) => {
      if (buffer) osc.values[p] = buffer[i] as number
    })
    run(osc, 1, out, at + i, fm ? { inputs: { fm } } : {})
  }
}

describe('*Lo-fi*: the naive waves of the oscillator before I5, bit for bit, no delay, at every quality', () => {
  it('plays its pitch without a buffer on every waveform: bit for bit the arithmetic, `2 **` once per block', () => {
    for (const waveform of [0, 1, 2, 3]) {
      for (const [pitch, detune] of [[57, 0], [69, 0], [60.5, 13], [21, -1200], [127, 7]] as const) {
        const osc = lofi(waveform)
        osc.values[PITCH] = pitch
        osc.values[DETUNE] = detune
        const out = render(osc, BLOCK * 3)
        const expected = reference(waveform, 440 * 2 ** ((pitch - 69) / 12 + detune / 1200), null, BLOCK * 3)
        expect(bits(out), `waveform ${waveform}, pitch ${pitch}, detune ${detune}`).toEqual(bits(expected.out))
        expect(phaseOf(osc)).toBe(expected.phase)
      }
    }
  })

  it('on a pitch that moves every frame (a buffer: `exp2` per frame) is within a thousandth of a cent of `2 **` per frame', () => {
    for (const lo of [0.25, 33.6, 60, 101.3]) {
      const osc = lofi(1)
      osc.values[DETUNE] = 0
      const pitches = Float32Array.from({ length: BLOCK }, (_, i) => lo + (i * 7.3) / BLOCK)
      osc.buffers[PITCH] = pitches
      const detunes = noise(BLOCK, -40, 40, 3)
      osc.buffers[DETUNE] = detunes
      run(osc, BLOCK, new Float32Array(BLOCK))
      let exact = 0
      for (let i = 0; i < BLOCK; i++) exact += (440 * 2 ** (((pitches[i] as number) - 69) / 12 + (detunes[i] as number) / 1200)) / RATE
      const travelled = exact - Math.floor(exact)
      expect(Math.abs(phaseOf(osc) - travelled), `from ${lo}`).toBeLessThan(exact * (2 ** (0.001 / 1200) - 1))
      expect(Math.abs(phaseOf(osc) - travelled), `from ${lo}`).toBeGreaterThan(0)
    }
  })

  it('under a buffer renders as the inline loop handed each frame: a waveform that changes per frame, a pitch and a detune held in their buffers, `fm` per frame', () => {
    const buffered = lofi(1)
    const fm = noise(BLOCK, -0.5, 0.5, 3)
    const buffers: Array<Float32Array | null> = definition.params.map(() => null)
    buffers[WAVEFORM] = Float32Array.from({ length: BLOCK }, (_, i) => Math.floor(i / 20) % 4)
    buffers[PITCH] = new Float32Array(BLOCK).fill(64.5)
    buffers[DETUNE] = new Float32Array(BLOCK).fill(-23)
    buffered.buffers.splice(0, buffers.length, ...buffers)
    buffers.forEach((buffer, p) => {
      if (buffer) buffered.values[p] = buffer[0] as number
    })
    const frameByFrame = lofi(1)
    const out = new Float32Array(BLOCK)
    const expected = new Float32Array(BLOCK)
    run(buffered, BLOCK, out, 0, { inputs: { fm } })
    runFrameByFrame(frameByFrame, BLOCK, buffers, expected, 0, fm)
    expect(bits(out)).toEqual(bits(expected))
    expect(phaseOf(buffered)).toBe(phaseOf(frameByFrame))
  })

  it('`fm` per frame: a share of the frequency added at each frame, bit for bit the arithmetic, and a constant one the pitch of the product', () => {
    for (const buffered of [false, true]) {
      const osc = lofi(2)
      osc.values[PITCH] = 64
      osc.values[DETUNE] = 0
      if (buffered) osc.buffers[DETUNE] = new Float32Array(BLOCK)
      const fm = noise(BLOCK, -0.7, 0.7, 31)
      const out = new Float32Array(BLOCK)
      run(osc, BLOCK, out, 0, { inputs: { fm } })
      const expected = reference(2, 440 * 2 ** ((64 - 69) / 12), fm, BLOCK)
      expect(bits(out), buffered ? 'buffered' : 'no buffer').toEqual(bits(expected.out))
      expect(phaseOf(osc)).toBe(expected.phase)
    }
    for (const waveform of [0, 1, 2, 3]) {
      for (const [fm, pitch] of [[1, 81], [-0.5, 57], [3, 93]] as const) {
        const withFm = lofi(waveform)
        const plain = lofi(waveform)
        withFm.values[PITCH] = 69
        plain.values[PITCH] = pitch
        withFm.values[DETUNE] = 0
        plain.values[DETUNE] = 0
        const a = render(withFm, BLOCK * 4, BLOCK, { inputs: { fm: new Float32Array(BLOCK * 4).fill(fm) } })
        expect(bits(a), `waveform ${waveform}, fm ${fm}`).toEqual(bits(render(plain, BLOCK * 4)))
      }
    }
  })

  it('through zero: a frequency below 0 runs the wave backwards, its phase wrapped into [0, 1), every waveform within ±1, for 10 s', () => {
    for (const waveform of [0, 1, 2, 3]) {
      const osc = lofi(waveform)
      osc.values[PITCH] = 57
      osc.values[DETUNE] = 0
      const fm = new Float32Array(BLOCK).fill(-320 / 220)
      const out = new Float32Array(BLOCK)
      let largest = 0
      for (let block = 0; block < (10 * RATE) / BLOCK; block++) {
        run(osc, BLOCK, out, 0, { inputs: { fm } })
        for (const value of out) largest = Math.max(largest, Math.abs(value))
        const phase = phaseOf(osc)
        expect(phase >= 0 && phase < 1, `waveform ${waveform}, block ${block}: phase ${phase}`).toBe(true)
      }
      expect(largest, `waveform ${waveform}`).toBeLessThanOrEqual(1)
      const first = lofi(waveform)
      first.values[PITCH] = 57
      first.values[DETUNE] = 0
      const once = new Float32Array(BLOCK)
      run(first, BLOCK, once, 0, { inputs: { fm } })
      expect(bits(once), `waveform ${waveform}`).toEqual(bits(reference(waveform, 220, fm, BLOCK).out))
    }
  })

  it('a phase a hair below 0 comes back as 0, not as 1: the saw does not play its top, the square its high half', () => {
    // `fm` a float32 step below −2 at 440 Hz takes the phase to about −5e-35 at a rate of 1e30, which `phase -= floor(phase)` turns
    // into exactly 1 in a double: the branch under test puts it back to 0.
    const rate = 1e30
    const fm = new Float32Array(127).fill(Math.fround(-2.0000003))
    expect(440 + 440 * (fm[0] as number)).toBeLessThan(-440)
    for (const waveform of [0, 1, 2, 3]) {
      const osc = lofi(waveform)
      osc.values[PITCH] = 69
      osc.values[DETUNE] = 0
      const out = new Float32Array(127)
      run(osc, 127, out, 0, { inputs: { fm }, sampleRate: rate })
      expect(phaseOf(osc), `waveform ${waveform}`).toBe(0)
      if (waveform !== 3) expect(Array.from(out).every((value) => value === out[0]), `waveform ${waveform}`).toBe(true)
    }
  })

  it('a NaN frame on `fm` starts the next block at phase 0, as a new oscillator plays it', () => {
    for (const waveform of [0, 1, 2, 3]) {
      const osc = lofi(waveform)
      const fm = new Float32Array(BLOCK).fill(0.1)
      fm[40] = Number.NaN
      run(osc, BLOCK, new Float32Array(BLOCK), 0, { inputs: { fm } })
      expect(phaseOf(osc), `waveform ${waveform}`).toBe(0)
      const next = new Float32Array(BLOCK)
      run(osc, BLOCK, next, 0, { inputs: { fm: new Float32Array(BLOCK).fill(0.1) } })
      const fresh = new Float32Array(BLOCK)
      run(lofi(waveform), BLOCK, fresh, 0, { inputs: { fm: new Float32Array(BLOCK).fill(0.1) } })
      expect(bits(next), `waveform ${waveform}`).toEqual(bits(fresh))
    }
  })

  it('any set of its parameters under a buffer: bit for bit as with every other one under a buffer that holds its value', () => {
    const held = [1, 60, 7]
    for (let waveform = 0; waveform < 4; waveform++) {
      held[0] = waveform
      for (let set = 1; set < 8; set++) {
        const some = lofi(waveform)
        const every = lofi(waveform)
        const buffered = [0, 1, 2].filter((p) => (set & (1 << p)) !== 0)
        for (let block = 0; block < 6; block++) {
          const moving = [Float32Array.from({ length: BLOCK }, (_, i) => (i >> 4) % 4), noise(BLOCK, 40, 80, 11 + block), noise(BLOCK, -600, 600, 91 + block)]
          moving[PITCH]![5] = Number.NaN
          for (const p of [WAVEFORM, PITCH, DETUNE]) {
            const own = buffered.includes(p)
            const value = own ? moving[p]![0]! : held[p]!
            some.values[p] = every.values[p] = value
            some.buffers[p] = own ? moving[p]! : null
            every.buffers[p] = own ? moving[p]! : new Float32Array(BLOCK).fill(value)
          }
          const [a, b] = [new Float32Array(BLOCK), new Float32Array(BLOCK)]
          run(some, BLOCK, a)
          run(every, BLOCK, b)
          expect(bits(a), `waveform ${waveform}, set ${set}, block ${block}`).toEqual(bits(b))
        }
      }
    }
  })

  it('its pulse at width 0.5 is the old square, and its other widths move the edge', () => {
    const square = render(make({ waveform: 2, pitch: 64, lofi: 1 }), 4 * BLOCK)
    expect(bits(square)).toEqual(bits(reference(2, hzOf(64), null, 4 * BLOCK).out))
    expect(bits(render(make({ waveform: 2, pitch: 64, lofi: 1, width: 0.3 }), 4 * BLOCK))).not.toEqual(bits(square))
  })

  it('starts in lane 0 at phase 0 as before I5, and a lane at its time offset', () => {
    expect(bits(render(make({ waveform: 1, pitch: 60, lofi: 1 }), BLOCK))).toEqual(bits(reference(1, hzOf(60), null, BLOCK).out))
    const lane = 3
    const first = render(make({ waveform: 1, pitch: 60, lofi: 1 }, 'normal', lane), BLOCK)[0] as number
    const turns = hzOf(60) * lanePhase(lane) * 0.05
    expect(sawPhase(first)).toBeCloseTo(turns - Math.floor(turns), 6)
  })
})

describe('the inputs’ ids are where ADR-0003 puts them', () => {
  it('pm 0, fm 1, sync 2', () => {
    expect([inputOf('pm'), inputOf('fm'), inputOf('sync')]).toEqual([0, 1, 2])
  })
})
