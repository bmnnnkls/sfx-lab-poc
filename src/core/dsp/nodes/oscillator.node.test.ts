import { describe, expect, it } from 'vitest'
import { lanePhase } from '../random'
import { requireNodeDefinition } from '../registry'
import type { DspNode, ProcessContext } from '../types'

/*
 * The oscillator's two loops: `process` runs the no-buffer loop inline and hands a block under a parameter buffer to
 * `processVarying`. Each buffered block is checked against a second oscillator handed the same values one frame at a time,
 * as blocks of one with no buffer (the inline loop), bit for bit: the parameters taken per frame, the `fm` input frame by frame
 * and the phase carried from block to block. There the buffers on Pitch and Detune hold one value each, so neither path takes
 * `exp2`; a pitch that moves every frame is checked against `2 **` within the conversion's bound below, and `derives.test.ts`
 * checks which conversion made the frequency.
 */

const SAMPLE_RATE = 48000
const FRAMES = 128
const definition = requireNodeDefinition('oscillator')
const setup = { sampleRate: SAMPLE_RATE, structural: new Float64Array(16), channels: 1, layout: 'mono' as const, channel: 0, quality: 'normal' as const, voiceSalt: 0, lane: 0 }
const samples = { get: () => undefined, loopOf: () => undefined }
const contextOf = (frames: number): ProcessContext => ({ frames, hop: 1, sampleRate: SAMPLE_RATE, tempo: 120, samples })
const indexOf = (id: string): number => definition.params.findIndex((spec) => spec.id === id)
const WAVEFORM = indexOf('waveform')
const PITCH = indexOf('pitch')
const DETUNE = indexOf('detune')

/** Seeded noise in [lo, hi), the same every run, rounded to float32 as a buffer holds it. */
const noise = (length: number, lo: number, hi: number, seed: number): Float32Array => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return lo + (state / 0x100000000) * (hi - lo)
  })
}

interface Osc {
  readonly dsp: DspNode
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
}

const oscillator = (waveform: number): Osc => {
  const values = Float64Array.from(definition.params, (spec) => spec.default)
  values[WAVEFORM] = waveform
  values[DETUNE] = 7
  return { dsp: definition.create(setup), values, buffers: definition.params.map(() => null) }
}

const phaseOf = (osc: Osc): number => (osc.dsp as unknown as { phase: number }).phase

/** One `process` of `frames` frames, the `fm` input read from offset `at`. */
const run = (osc: Osc, frames: number, out: Float32Array, at = 0, fm: Float32Array | null = null): void => {
  osc.dsp.process(
    contextOf(frames),
    { inputs: [fm ? [fm.subarray(at)] : null], outputs: [[out.subarray(at)]], read: Uint8Array.of(1) },
    { values: osc.values, buffers: osc.buffers, latched: new Uint16Array(osc.values.length) },
  )
}

/** The reference: the buffers' frames handed to `osc` as values, one frame per block, no buffer. */
const runFrameByFrame = (osc: Osc, frames: number, buffers: ReadonlyArray<Float32Array | null>, out: Float32Array, at = 0, fm: Float32Array | null = null): void => {
  for (let i = 0; i < frames; i++) {
    buffers.forEach((buffer, p) => {
      if (buffer) osc.values[p] = buffer[i] as number
    })
    run(osc, 1, out, at + i, fm)
  }
}

const bits = (samples: Float32Array): number[] => Array.from(new Uint32Array(samples.buffer, samples.byteOffset, samples.length))

/** The oscillator's arithmetic, written again: the frequency the pitch and the detune make, `fm` added per frame, the phase wrapped both ways. */
const reference = (waveform: number, frequency: number, fm: Float32Array | null, frames: number, from = 0): { out: Float32Array; phase: number } => {
  const out = new Float32Array(frames)
  let phase = from
  for (let i = 0; i < frames; i++) {
    out[i] = waveform === 1 ? 2 * phase - 1 : waveform === 2 ? (phase < 0.5 ? 1 : -1) : waveform === 3 ? 1 - 4 * Math.abs(phase - 0.5) : Math.sin(2 * Math.PI * phase)
    phase += (fm !== null ? frequency + (fm[i] as number) : frequency) / SAMPLE_RATE
    if (phase >= 1) phase -= Math.floor(phase)
    if (phase < 0) phase -= Math.floor(phase)
  }
  return { out, phase }
}

describe('the oscillator’s pitch (ADR-0003): a note number, the frequency 440 · 2^((pitch − 69)/12 + detune/1200)', () => {
  it('is a pitch parameter in place of Freq: 0 to 135, at 57 (220 Hz, Freq’s old default), audio rate, its socket in the main input’s place', () => {
    const spec = definition.params[PITCH]!
    expect([spec.id, spec.min, spec.max, spec.default, spec.format, spec.rate, spec.mainInput]).toEqual(['pitch', 0, 135, 57, 'midiNote', 'audio', true])
    expect(definition.params.map((param) => param.id)).toEqual(['waveform', 'pitch', 'detune', 'active'])
  })

  it('plays it, without a buffer, on every waveform: bit for bit the arithmetic, `2 **` once per block', () => {
    for (const waveform of [0, 1, 2, 3]) {
      for (const [pitch, detune] of [[57, 0], [69, 0], [60.5, 13], [21, -1200], [127, 7]] as const) {
        const osc = oscillator(waveform)
        osc.values[PITCH] = pitch
        osc.values[DETUNE] = detune
        const out = new Float32Array(FRAMES * 3)
        for (let at = 0; at < FRAMES * 3; at += FRAMES) run(osc, FRAMES, out, at)
        const expected = reference(waveform, 440 * 2 ** ((pitch - 69) / 12 + detune / 1200), null, FRAMES * 3)
        expect(bits(out), `waveform ${waveform}, pitch ${pitch}, detune ${detune}`).toEqual(bits(expected.out))
        expect(phaseOf(osc)).toBe(expected.phase)
      }
    }
  })

  it('holds the pitch inside 0 to 135, and a pitch that is not a number keeps the last one', () => {
    /** Two blocks: the first at 60, the second at `pitch`. */
    const play = (pitch: number) => {
      const osc = oscillator(1)
      const out = new Float32Array(FRAMES * 2)
      osc.values[PITCH] = 60
      run(osc, FRAMES, out)
      osc.values[PITCH] = pitch
      run(osc, FRAMES, out, FRAMES)
      return bits(out)
    }
    expect(play(-40)).toEqual(play(0))
    expect(play(400)).toEqual(play(135))
    expect(play(Number.NaN)).toEqual(play(60))
    expect(play(0)).not.toEqual(play(60))
  })

  it('on a pitch that moves every frame (a buffer: `exp2` per frame) is within a thousandth of a cent of `2 **` per frame', () => {
    for (const lo of [0.25, 33.6, 60, 101.3]) {
      const osc = oscillator(1)
      osc.values[DETUNE] = 0
      const pitches = Float32Array.from({ length: FRAMES }, (_, i) => lo + (i * 7.3) / FRAMES)
      osc.buffers[PITCH] = pitches
      const detunes = noise(FRAMES, -40, 40, 3)
      osc.buffers[DETUNE] = detunes
      run(osc, FRAMES, new Float32Array(FRAMES))
      // The phase after the block, summed in doubles from 0, against the frequencies `2 **` makes.
      let exact = 0
      for (let i = 0; i < FRAMES; i++) exact += (440 * 2 ** (((pitches[i] as number) - 69) / 12 + (detunes[i] as number) / 1200)) / SAMPLE_RATE
      const travelled = exact - Math.floor(exact)
      // A thousandth of a cent on every frame's step is at most this much phase over the block.
      expect(Math.abs(phaseOf(osc) - travelled), `from ${lo}`).toBeLessThan(exact * (2 ** (0.001 / 1200) - 1))
      expect(Math.abs(phaseOf(osc) - travelled), `from ${lo}`).toBeGreaterThan(0)
    }
  })
})

describe('the oscillator under a parameter buffer (`processVarying`) renders as the inline loop handed each frame', () => {
  it('the parameters per frame (a waveform that changes, a pitch and a detune each held in its buffer) and `fm` per frame', () => {
    const buffered = oscillator(1)
    const fm = noise(FRAMES, -150, 150, 3)
    const buffers: Array<Float32Array | null> = definition.params.map(() => null)
    buffers[WAVEFORM] = Float32Array.from({ length: FRAMES }, (_, i) => Math.floor(i / 20) % 4)
    buffers[PITCH] = new Float32Array(FRAMES).fill(64.5)
    buffers[DETUNE] = new Float32Array(FRAMES).fill(-23)
    buffered.buffers.splice(0, buffers.length, ...buffers)
    // Under a buffer a value is the buffer's first frame (ADR-0005 `ParamFrame.values`).
    buffers.forEach((buffer, p) => {
      if (buffer) buffered.values[p] = buffer[0] as number
    })
    const reference = oscillator(1)
    const out = new Float32Array(FRAMES)
    const expected = new Float32Array(FRAMES)
    run(buffered, FRAMES, out, 0, fm)
    runFrameByFrame(reference, FRAMES, buffers, expected, 0, fm)
    expect(bits(out)).toEqual(bits(expected))
    expect(phaseOf(buffered)).toBe(phaseOf(reference))
  })

  it('no buffer, then a buffer, then none: the output and the phase carried across each change of path', () => {
    const lengths = [100, FRAMES, 77]
    const total = lengths.reduce((sum, frames) => sum + frames, 0)
    const fm = noise(total, -90, 90, 19)
    const node = oscillator(1)
    const reference = oscillator(1)
    node.values[PITCH] = 64
    reference.values[PITCH] = 64
    const out = new Float32Array(total)
    const expected = new Float32Array(total)
    let at = 0
    lengths.forEach((frames, block) => {
      const buffers: Array<Float32Array | null> = definition.params.map(() => null)
      // A buffer that holds the pitch the node had, and a waveform that changes inside it.
      if (block === 1) {
        buffers[PITCH] = new Float32Array(FRAMES).fill(64)
        buffers[WAVEFORM] = Float32Array.from({ length: FRAMES }, (_, i) => (i < 64 ? 1 : 3))
      }
      // After the buffer, the values it ended on, as the executor leaves them in `values`.
      if (block === 2) node.values[WAVEFORM] = reference.values[WAVEFORM] as number
      node.buffers.splice(0, buffers.length, ...buffers)
      run(node, frames, out, at, fm)
      if (block === 1) runFrameByFrame(reference, frames, buffers, expected, at, fm)
      else run(reference, frames, expected, at, fm)
      expect(bits(out.subarray(at, at + frames)), `block ${block}`).toEqual(bits(expected.subarray(at, at + frames)))
      expect(phaseOf(node), `phase after block ${block}`).toBe(phaseOf(reference))
      at += frames
    })
  })
})

describe('the `fm` input (I3b decision 12): Hz added to the frequency the pitch and the detune make, frame by frame', () => {
  it('is the only input, in Hz (`value`)', () => {
    expect(definition.inputs.map((port) => [port.id, port.carries])).toEqual([['fm', 'value']])
  })

  it('a constant on `fm` equals the pitch whose frequency is the sum, bit for bit where the sum is exact (440 Hz and ±220, ±440), with and without a buffer', () => {
    for (const waveform of [0, 1, 2, 3]) {
      for (const buffered of [false, true]) {
        for (const [hz, pitch] of [[440, 81], [-220, 57], [1320, 93]] as const) {
          const withFm = oscillator(waveform)
          const plain = oscillator(waveform)
          withFm.values[PITCH] = 69
          plain.values[PITCH] = pitch
          for (const osc of [withFm, plain]) {
            osc.values[DETUNE] = 0
            // A buffer on Detune that holds 0: the block under `processVarying`, the frequency the same as without one.
            if (buffered) osc.buffers[DETUNE] = new Float32Array(FRAMES)
          }
          const a = new Float32Array(FRAMES * 4)
          const b = new Float32Array(FRAMES * 4)
          const fm = new Float32Array(FRAMES * 4).fill(hz)
          for (let at = 0; at < FRAMES * 4; at += FRAMES) {
            run(withFm, FRAMES, a, at, fm)
            run(plain, FRAMES, b, at)
          }
          expect(bits(a), `waveform ${waveform}, ${hz} Hz${buffered ? ', buffered' : ''}`).toEqual(bits(b))
        }
      }
    }
  })

  it('moves per frame: an `fm` that changes inside the block is added to the frequency at each frame, bit for bit the arithmetic', () => {
    for (const buffered of [false, true]) {
      const osc = oscillator(2)
      osc.values[PITCH] = 64
      osc.values[DETUNE] = 0
      if (buffered) osc.buffers[DETUNE] = new Float32Array(FRAMES)
      const fm = noise(FRAMES, -300, 300, 31)
      const out = new Float32Array(FRAMES)
      run(osc, FRAMES, out, 0, fm)
      const expected = reference(2, 440 * 2 ** ((64 - 69) / 12), fm, FRAMES)
      expect(bits(out), buffered ? 'buffered' : 'no buffer').toEqual(bits(expected.out))
      expect(phaseOf(osc)).toBe(expected.phase)
    }
  })

  it('is added after the detune and the pitch, not scaled by them (linear FM)', () => {
    const withFm = oscillator(0)
    const without = oscillator(0)
    withFm.values[DETUNE] = 1200
    without.values[DETUNE] = 1200
    withFm.values[PITCH] = 55
    without.values[PITCH] = 55
    run(withFm, FRAMES, new Float32Array(FRAMES), 0, new Float32Array(FRAMES).fill(48))
    run(without, FRAMES, new Float32Array(FRAMES))
    // 55 is G3 at 196 Hz; an octave up, 392 Hz, then 48 Hz more: the phase after a block is 440 / 48000 of a cycle a frame.
    const g3 = 440 * 2 ** (-14 / 12)
    expect(phaseOf(withFm)).toBeCloseTo(((FRAMES * (2 * g3 + 48)) / SAMPLE_RATE) % 1, 12)
    expect(phaseOf(without)).toBeCloseTo(((FRAMES * 2 * g3) / SAMPLE_RATE) % 1, 12)
  })

  it('through zero: a frequency below 0 runs the wave backwards, its phase wrapped into [0, 1), every waveform within ±1, for 10 s', () => {
    for (const waveform of [0, 1, 2, 3]) {
      for (const buffered of [false, true]) {
        const osc = oscillator(waveform)
        osc.values[PITCH] = 57
        osc.values[DETUNE] = 0
        if (buffered) osc.buffers[DETUNE] = new Float32Array(FRAMES)
        // 220 Hz less 320: a net −100 Hz.
        const fm = new Float32Array(FRAMES).fill(-320)
        const out = new Float32Array(FRAMES)
        const expected = reference(waveform, 220, fm, FRAMES)
        let largest = 0
        for (let block = 0; block < (10 * SAMPLE_RATE) / FRAMES; block++) {
          run(osc, FRAMES, out, 0, fm)
          for (const value of out) largest = Math.max(largest, Math.abs(value))
          const phase = phaseOf(osc)
          expect(phase >= 0 && phase < 1, `waveform ${waveform}, block ${block}: phase ${phase}`).toBe(true)
        }
        expect(largest, `waveform ${waveform}`).toBeLessThanOrEqual(1)
        // The first block, against the arithmetic: the phase from 0 down through 0 and round again.
        const first = oscillator(waveform)
        first.values[PITCH] = 57
        first.values[DETUNE] = 0
        const once = new Float32Array(FRAMES)
        run(first, FRAMES, once, 0, fm)
        expect(bits(once), `waveform ${waveform}`).toEqual(bits(expected.out))
      }
    }
  })
})

describe('the phase wrapped below 0', () => {
  /** One `process` of `fm.length` frames at `rate`, pitch 69 (440 Hz) and no detune, the phase starting at 0. */
  const play = (waveform: number, buffered: boolean, rate: number, fm: Float32Array): { osc: Osc; out: Float32Array } => {
    const osc = oscillator(waveform)
    osc.values[PITCH] = 69
    osc.values[DETUNE] = 0
    if (buffered) osc.buffers[DETUNE] = new Float32Array(fm.length)
    const out = new Float32Array(fm.length)
    osc.dsp.process(
      { ...contextOf(fm.length), sampleRate: rate },
      { inputs: [[fm]], outputs: [[out]], read: Uint8Array.of(1) },
      { values: osc.values, buffers: osc.buffers, latched: new Uint16Array(osc.values.length) },
    )
    return { osc, out }
  }

  it('a phase a hair below 0 comes back as 0, not as 1: the saw does not play its top, the square its high half, the sine its −2.4e-16', () => {
    // `fm` of −440.00003 (a float32 step below −440) takes the phase to about −3e-35 at a rate of 1e30, which `phase -= floor(phase)`
    // turns into exactly 1 in a double: the branch under test puts it back to 0. Without it the phase alternates 1, 0, 1, 0 a frame, so
    // an odd count of frames ends on 1 and an even count on 0.
    const rate = 1e30
    const fm = new Float32Array(127).fill(Math.fround(-440.00003))
    expect(fm[0]).toBeLessThan(-440)
    for (const waveform of [0, 1, 2, 3]) {
      for (const buffered of [false, true]) {
        const { osc, out } = play(waveform, buffered, rate, fm)
        const label = `waveform ${waveform}${buffered ? ', buffered' : ''}`
        expect(phaseOf(osc), label).toBe(0)
        // Every frame plays phase 0. The triangle reads the same at phase 1 as at 0, so only the others tell the branch apart here.
        if (waveform !== 3) expect(Array.from(out).every((value) => value === out[0]), label).toBe(true)
      }
    }
  })

  it('and at 48 kHz, from `fm` frames that are exact in float32 (−440 plus k · 2^-15 Hz, k = 8, −1, −1, −1, −1, −4, 0): the seventh plays phase 0', () => {
    // The six steps take the phase to about −4e-25, then 1 without the branch.
    const fm = Float32Array.from([8, -1, -1, -1, -1, -4, 0], (k) => -440 + k * 2 ** -15)
    for (const waveform of [0, 1, 2]) {
      for (const buffered of [false, true]) {
        const { osc, out } = play(waveform, buffered, SAMPLE_RATE, fm)
        const label = `waveform ${waveform}${buffered ? ', buffered' : ''}`
        expect(out[6], label).toBe(waveform === 0 ? 0 : waveform === 1 ? -1 : 1)
        expect(phaseOf(osc), label).toBe(0)
      }
    }
  })
})

describe('rule 4: a NaN frame on an input', () => {
  it('leaves the next block finite: the phase starts it at 0, on every waveform, with and without a buffer', () => {
    for (const waveform of [0, 1, 2, 3]) {
      for (const buffered of [false, true]) {
        const osc = oscillator(waveform)
        if (buffered) osc.buffers[DETUNE] = new Float32Array(FRAMES).fill(7)
        const fm = new Float32Array(FRAMES).fill(10)
        fm[40] = Number.NaN
        run(osc, FRAMES, new Float32Array(FRAMES), 0, fm)
        expect(phaseOf(osc), `waveform ${waveform}${buffered ? ', buffered' : ''}`).toBe(0)
        const next = new Float32Array(FRAMES)
        run(osc, FRAMES, next, 0, new Float32Array(FRAMES).fill(10))
        expect(next.every(Number.isFinite), `waveform ${waveform}${buffered ? ', buffered' : ''}`).toBe(true)
        // From phase 0, as a new oscillator plays the same block.
        const fresh = oscillator(waveform)
        if (buffered) fresh.buffers[DETUNE] = new Float32Array(FRAMES).fill(7)
        const expected = new Float32Array(FRAMES)
        run(fresh, FRAMES, expected, 0, new Float32Array(FRAMES).fill(10))
        expect(bits(next)).toEqual(bits(expected))
      }
    }
  })
})

describe('the oscillator in a unison lane (ADR-0007 rule 3, I3b decision 13)', () => {
  it('starts, and starts again after reset(), at its lane’s phase: 0 for lane 0, its own for each other, the same in two builds', () => {
    const firstFrames = (lane: number): number[] => {
      const values = Float64Array.from(definition.params, (spec) => spec.default)
      values[WAVEFORM] = 1
      const dsp = definition.create({ ...setup, lane })
      const out = new Float32Array(FRAMES)
      const frame = { values, buffers: definition.params.map(() => null), latched: new Uint16Array(values.length) }
      const io = { inputs: [null], outputs: [[out]], read: Uint8Array.of(1) }
      dsp.process(contextOf(FRAMES), io, frame)
      const first = out[0]!
      dsp.reset()
      dsp.process(contextOf(FRAMES), io, frame)
      return [first, out[0]!, (dsp as unknown as { phase: number }).phase]
    }
    for (let lane = 0; lane < 8; lane++) {
      const [created, reset] = firstFrames(lane)
      // A saw's first frame is 2 · phase − 1.
      expect(created, `lane ${lane}`).toBe(Math.fround(2 * lanePhase(lane) - 1))
      expect(reset, `lane ${lane}`).toBe(created)
      expect(firstFrames(lane)).toEqual(firstFrames(lane))
    }
    expect(firstFrames(0)[0]).toBe(-1)
    expect(new Set(Array.from({ length: 8 }, (_, lane) => firstFrames(lane)[0])).size).toBe(8)
  })
})

describe('the parameters under a buffer and the ones held', () => {
  it('any set of them under a buffer: bit for bit as with every other one under a buffer that holds its value', () => {
    const held = [1, 60, 7]
    const blocks = 6
    for (let waveform = 0; waveform < 4; waveform++) {
      held[0] = waveform
      for (let set = 1; set < 8; set++) {
        const some = oscillator(waveform)
        const every = oscillator(waveform)
        const buffered = [0, 1, 2].filter((p) => (set & (1 << p)) !== 0)
        for (let block = 0; block < blocks; block++) {
          const moving = [
            Float32Array.from({ length: FRAMES }, (_, i) => (i >> 4) % 4),
            noise(FRAMES, 40, 80, 11 + block),
            noise(FRAMES, -600, 600, 91 + block),
          ]
          // A frame that is not a number keeps the value before it.
          moving[PITCH]![5] = Number.NaN
          for (const p of [WAVEFORM, PITCH, DETUNE]) {
            const own = buffered.includes(p)
            const value = own ? moving[p]![0]! : held[p]!
            some.values[p] = every.values[p] = value
            some.buffers[p] = own ? moving[p]! : null
            every.buffers[p] = own ? moving[p]! : new Float32Array(FRAMES).fill(value)
          }
          const [a, b] = [new Float32Array(FRAMES), new Float32Array(FRAMES)]
          run(some, FRAMES, a)
          run(every, FRAMES, b)
          expect(bits(a), `waveform ${waveform}, set ${set}, block ${block}`).toEqual(bits(b))
        }
      }
    }
  })
})
