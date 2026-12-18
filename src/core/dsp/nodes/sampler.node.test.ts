import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { requireNodeDefinition } from '../registry'
import { probeOf } from '../probe'
import { voiceFacts } from '../voice-facts'

const SAMPLE_RATE = 48000
const RAMP_LENGTH = 1000

/** A ramp 0, 0.001, 0.002, … so the output reveals exactly which source positions were read. */
const bankWithRamp = (sampleRate = SAMPLE_RATE) => {
  const bank = new SampleBank()
  bank.set({
    id: 'ramp',
    sampleRate,
    channels: [Float32Array.from({ length: RAMP_LENGTH }, (_, i) => i / RAMP_LENGTH)],
  })
  return bank
}

/** A stereo sample of 777 frames at 44.1 kHz, its channels told apart, under the id the ramp has. */
const stereoRamp = () => {
  const bank = new SampleBank()
  bank.set({ id: 'ramp', sampleRate: 44100, channels: [Float32Array.from({ length: 777 }, (_, i) => Math.sin(i / 9)), Float32Array.from({ length: 777 }, (_, i) => Math.cos(i / 13) * 0.3)] })
  return bank
}

const setup = (params: Record<string, number> = {}, bank = bankWithRamp()) => {
  const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
  node.setSample?.('ramp')
  for (const [id, value] of Object.entries(params)) node.set(id, value)

  /** Renders `frames` at a constant Pitch (a note number, as `Note.pitch` hands it) and a gate pattern: (index) => boolean. */
  const run = (frames: number, gate: (index: number) => boolean, pitch = 60) => {
    const out = new Float32Array(frames)
    node.set('pitch', pitch)
    node.process(
      { frames, sampleRate: SAMPLE_RATE, voice: voiceFacts({ pitch, velocity: 1, gate: true, trigger: 0 }), samples: bank },
      [Float32Array.from({ length: frames }, (_, i) => (gate(i) ? 1 : 0))],
      [out],
    )
    return out
  }
  return { node, run }
}

describe('sampler node', () => {
  it('plays the sample at original speed on its root note, then stops (one-shot)', () => {
    const { run } = setup({ root: 60 })
    const out = run(1200, (i) => i >= 10)

    expect(out[9]).toBe(0)
    expect(out[10]).toBeCloseTo(0, 6)
    expect(out[10 + 500]).toBeCloseTo(0.5, 2)
    expect(out[10 + 999]).toBeCloseTo(0.999, 2)
    expect(out[10 + 1100]).toBe(0)
  })

  it('plays twice as fast an octave up and half as fast an octave down', () => {
    const up = setup({ root: 60 }).run(600, () => true, 72)
    expect(up[250]).toBeCloseTo(0.5, 2) // 250 samples * 2 = 500 source samples

    const down = setup({ root: 60 }).run(600, () => true, 48)
    expect(down[500]).toBeCloseTo(0.25, 2) // 500 * 0.5 = 250
  })

  it('unwired, plays at its stored Pitch: 60 by default, the original speed while Root is 60', () => {
    const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
    node.setSample('ramp')
    const out = new Float32Array(600)
    node.process({ frames: 600, sampleRate: SAMPLE_RATE, samples: bankWithRamp() }, [new Float32Array(600).fill(1)], [out])
    expect(out[500]).toBe(Math.fround(500 / RAMP_LENGTH))
    expect(requireNodeDefinition('sampler').params.find((spec) => spec.id === 'pitch')).toMatchObject({ default: 60, rate: 'audio', format: 'midiNote' })
  })

  it('compensates for a sample recorded at a different rate', () => {
    // 24 kHz material in a 48 kHz context should run at half speed at the root note.
    const { run } = setup({ root: 60 }, bankWithRamp(24000))
    expect(run(600, () => true)[500]).toBeCloseTo(0.25, 2)
  })

  it('one-shot ignores the gate falling; hold stops shortly after it', () => {
    const oneShot = setup({ mode: 0 }).run(800, (i) => i < 100)
    expect(oneShot[700]).toBeGreaterThan(0.5)

    const hold = setup({ mode: 1 }).run(2000, (i) => i < 100)
    expect(hold[99]).toBeGreaterThan(0)
    expect(hold[1500]).toBe(0) // faded out within ~10 ms (480 frames)
  })

  it('loop repeats the sample while the gate is held', () => {
    const { run } = setup({ mode: 2 })
    const out = run(2500, () => true)

    expect(out[2200]).toBeGreaterThan(0.1) // still sounding after the sample length (1000)
    expect(out[1500]).toBeCloseTo(0.5, 1) // second pass through the ramp
  })

  it('starts from the Start offset', () => {
    const out = setup({ start: 0.5 }).run(10, () => true)
    expect(out[0]).toBeCloseTo(0.5, 2)
  })

  it('retriggers from the start on each new gate', () => {
    const { run } = setup()
    const out = run(1500, (i) => i < 10 || i >= 600)

    expect(out[600]).toBeCloseTo(0, 2)
    expect(out[699]).toBeGreaterThan(0.05)
  })

  it('is silent with no sample, an unknown sample, or no gate connected', () => {
    const none = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
    const out = new Float32Array(64).fill(1)
    const context = {
      frames: 64,
      sampleRate: SAMPLE_RATE,
      voice: voiceFacts({ pitch: 69, velocity: 1, gate: true, trigger: 0 }),
      samples: bankWithRamp(),
    }
    none.process(context, [new Float32Array(64).fill(1)], [out])
    expect(out.every((v) => v === 0)).toBe(true)

    none.setSample?.('does-not-exist')
    none.process(context, [new Float32Array(64).fill(1)], [out])
    expect(out.every((v) => v === 0)).toBe(true)

    none.setSample?.('ramp')
    none.process(context, [null], [out])
    expect(out.every((v) => v === 0)).toBe(true)
  })
})

describe('sampler node, with the sample\'s loop', () => {
  /** Speed 1 exactly (a pitch equal to the root), so output frame k reads source frame k: the ramp's values come out as they are. */
  const ROOT = 69
  const looped = (loop: { from: number; to: number } | null, params: Record<string, number> = {}) => {
    const bank = bankWithRamp()
    bank.setLoop('ramp', loop)
    return setup({ mode: 2, root: 69, ...params }, bank)
  }
  /** The source frame each output frame read, from the ramp's value. */
  const framesOf = (out: Float32Array) => Array.from(out, (value) => Math.round(value * RAMP_LENGTH))

  it('repeats exactly the loop\'s frames while held, from Start', () => {
    const out = looped({ from: 200, to: 300 }).run(700, () => true, ROOT)
    const expected = Array.from({ length: 700 }, (_, k) => (k < 300 ? k : 200 + ((k - 300) % 100)))
    expect(framesOf(out)).toEqual(expected)
    // Exactly the ramp's values: no interpolation at a whole position.
    expect(out[450]).toBe(Math.fround(250 / RAMP_LENGTH))
  })

  it('interpolates across the wrap, from the loop\'s last frame to its first', () => {
    const out = looped({ from: 200, to: 300 }).run(400, () => true, ROOT + 0.5)
    // Every read is between two frames of the loop, or of the run up to it: never past its end.
    expect(Math.max(...framesOf(out))).toBeLessThanOrEqual(300)
    expect(framesOf(out).slice(320).every((frame) => frame >= 199 && frame <= 300)).toBe(true)
  })

  it('starts past the loop\'s end: plays to the sample\'s end, then wraps to the loop\'s start', () => {
    const out = looped({ from: 200, to: 300 }, { start: 0.5 }).run(700, () => true, ROOT)
    const expected = Array.from({ length: 700 }, (_, k) => (k < 500 ? 500 + k : 200 + ((k - 500) % 100)))
    expect(framesOf(out)).toEqual(expected)
  })

  it('stops looping on release and fades out', () => {
    const out = looped({ from: 200, to: 300 }).run(1400, (i) => i < 450, ROOT)
    // Released at 450 (frame 250 of the loop's second pass): it plays on past the loop's end, fading.
    expect(framesOf(out.map((value, k) => (k < 450 ? value : 0))).slice(0, 450).at(-1)).toBe(249)
    expect(out[460]! / (260 / RAMP_LENGTH)).toBeCloseTo(1 - 10 / (0.01 * SAMPLE_RATE), 3)
    expect(out[460]).toBeGreaterThan(0)
    expect(out[1000]).toBe(0)
  })

  it('is ignored by one-shot and hold', () => {
    for (const mode of [0, 1]) {
      const plain = setup({ mode, root: 69 }).run(1200, (i) => i < 900, ROOT)
      const withLoop = looped({ from: 200, to: 300 }, { mode }).run(1200, (i) => i < 900, ROOT)
      expect(withLoop).toEqual(plain)
    }
  })

  it('keeps a loop that reaches past the audio inside it', () => {
    const out = looped({ from: 900, to: 5000 }).run(1300, () => true, ROOT)
    expect(framesOf(out).slice(1000, 1200)).toEqual(Array.from({ length: 200 }, (_, k) => 900 + (k % 100)))
  })

  /*
   * The hash cases. Until I3b step 4 they played the sampler through its Hz input at its root's frequency and at speeds off the
   * grid, each one hash taken with the sampler at the commit named. Since then a pitch sets the speed, `2^((pitch − root) / 12)`:
   * at a pitch equal to the root it is 1, so each case plays bit for bit as at its original speed, and those hashes were taken
   * with the sampler at `1197fbe` (the commit before step 4) with nothing on its Hz input, where it played at that speed too
   * (`scripts/engine-harness/compare-pitch-nodes.ts` takes them again from that commit's code). Off the root the speed is within
   * a thousandth of a cent of the one its Hz input gave (below); those cases are one hash taken at step 4.
   */

  it('loops from a fractional loop start as it did before step 7 of I1 (`e523abf`), bit for bit, at one channel (a stereo sample\'s mono value), at a pitch equal to its root', () => {
    // `setLoop` stores the loop as given, so the wrap lands on the fraction: that frame reads as 0 (`channel[100.5] ?? 0`
    // was 0) and the read interpolates from it, never NaN. `e523abf`'s hash of these cases, at its root's frequency and two
    // others, was 1629defa…
    const hash = createHash('sha256')
    for (const bank of [bankWithRamp(), stereoRamp()]) {
      for (const loop of [{ from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
        bank.setLoop('ramp', loop)
        const out = setup({ mode: 2, root: 69, tune: 7 }, bank).run(3000, (i) => i < 2500, 69)
        expect(out.every(Number.isFinite)).toBe(true)
        hash.update(new Uint8Array(out.buffer))
      }
    }
    expect(hash.digest('hex')).toBe('437601ae1779d664548c5abbb239aa619d2ceafb5a12cac5f93af1b8f0c9f9d7')
  })

  it('without a loop, plays bit for bit as before loops existed, at one channel (a stereo sample\'s mono value, as before I3a step 5), at a pitch equal to its root', () => {
    // Every mode, Start, release and retrigger, three kinds of sample; `6b6c66b`'s hash of these cases, at four speeds, was 97f89807…
    const hash = createHash('sha256')
    for (const bank of [bankWithRamp(), bankWithRamp(44100), stereoRamp()]) {
      // A loop on another sample changes nothing.
      bank.setLoop('other', { from: 1, to: 5 })
      for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) {
        const out = setup({ mode, start, root: 60, tune: 7 }, bank).run(3000, (i) => (i >= 5 && i < 1700) || i >= 2100, 60)
        hash.update(new Uint8Array(out.buffer))
      }
    }
    expect(hash.digest('hex')).toBe('18c1c009bca71d7153045df703363cdaa2cd6fac1c9bb2e9e2fe446759b5937b')
  })

  it('under a buffer of its pitch at the root, plays bit for bit as with the pitch held: `exp2(0)` is 1', () => {
    const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
    node.setSample('ramp')
    for (const [id, value] of Object.entries({ mode: 2, start: 0.37, root: 64, tune: 7 })) node.set(id, value)
    node.set('pitch', 64)
    const pitchAt = requireNodeDefinition('sampler').params.findIndex((spec) => spec.id === 'pitch')
    ;(node.frame.buffers as Array<Float32Array | null>)[pitchAt] = new Float32Array(3000).fill(64)
    const gate = Float32Array.from({ length: 3000 }, (_, i) => ((i >= 5 && i < 1700) || i >= 2100 ? 1 : 0))
    const buffered = new Float32Array(3000)
    node.process({ frames: 3000, sampleRate: SAMPLE_RATE, samples: bankWithRamp(44100) }, [gate], [buffered])
    expect(buffered).toEqual(setup({ mode: 2, start: 0.37, root: 64, tune: 7 }, bankWithRamp(44100)).run(3000, (i) => (i >= 5 && i < 1700) || i >= 2100, 64))
  })

  it('off its root, every case of the three hashes at the pitches of their old speeds: one hash, taken at I3b step 4', () => {
    // The old frequencies as pitches: 300.1, 523.2511 and 130.8128 Hz, the last two C5 and C3 within a hundredth of a cent.
    const pitches = [300.1, 523.2511, 130.8128].map((hz) => 69 + 12 * Math.log2(hz / 440))
    const hash = createHash('sha256')
    for (const bank of [bankWithRamp(), stereoRamp()]) {
      for (const loop of [{ from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
        bank.setLoop('ramp', loop)
        for (const pitch of pitches) hash.update(new Uint8Array(setup({ mode: 2, root: 69, tune: 7 }, bank).run(3000, (i) => i < 2500, pitch).buffer))
      }
    }
    for (const bank of [bankWithRamp(), bankWithRamp(44100), stereoRamp()]) {
      for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) for (const pitch of pitches) {
        hash.update(new Uint8Array(setup({ mode, start, root: 60, tune: 7 }, bank).run(3000, (i) => (i >= 5 && i < 1700) || i >= 2100, pitch).buffer))
      }
    }
    expect(hash.digest('hex')).toBe('db785032ebfd7b06d2c80c16d4d8695b9ba19878e20e2010c3cfcb16a9120456')
  })
})

describe('sampler node: the speed from the pitch (I3b step 4)', () => {
  /** A ramp whose frames are exact in float32 (k / 2^20): the value read says where the sampler read, within float32's step. */
  const LONG = 2 ** 20
  const longRamp = () => {
    const bank = new SampleBank()
    bank.set({ id: 'ramp', sampleRate: SAMPLE_RATE, channels: [Float32Array.from({ length: LONG }, (_, i) => i / LONG)] })
    return bank
  }
  const bank = longRamp()
  const pitchAt = requireNodeDefinition('sampler').params.findIndex((spec) => spec.id === 'pitch')
  /**
   * The speed at `pitch` (a float32, as `Note.pitch` hands it), held or on a buffer: the distance read from frame `last / 2` to
   * `last`. The buffer starts half a semitone away and is at `pitch` from its second frame, so the speed measured is the one
   * converted per frame (`exp2`), the block's start (`2 **`) having been for another pitch.
   */
  const speedAt = (pitch: number, root: number, buffered: boolean): number => {
    const exact = 2 ** ((pitch - root) / 12)
    const last = Math.min(24000, Math.floor((0.9 * LONG) / exact))
    const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
    node.setSample('ramp')
    node.set('root', root)
    node.set('pitch', buffered ? pitch + 0.5 : pitch)
    if (buffered) {
      const buffer = new Float32Array(last + 1).fill(pitch)
      buffer[0] = pitch + 0.5
      ;(node.frame.buffers as Array<Float32Array | null>)[pitchAt] = buffer
    }
    const out = new Float32Array(last + 1)
    node.process({ frames: last + 1, sampleRate: SAMPLE_RATE, samples: bank }, [new Float32Array(last + 1).fill(1)], [out])
    const half = last >> 1
    return (((out[last] as number) - (out[half] as number)) * LONG) / (last - half)
  }
  const cents = (ratio: number) => Math.abs(1200 * Math.log2(ratio))

  it('over the 128 keys and three roots, held and under a buffer: within a thousandth of a cent of 2^((pitch − root) / 12), and of the speed the Note\'s frequency on its Hz input gave before step 4', () => {
    let worst = 0
    for (const root of [24, 60, 96]) {
      for (let key = 0; key < 128; key++) {
        // Before step 4: the Note's frequency as its float32 buffer held it, over the root's frequency.
        const before = Math.fround(440 * 2 ** ((key - 69) / 12)) / (440 * 2 ** ((root - 69) / 12))
        for (const buffered of [false, true]) {
          const speed = speedAt(key, root, buffered)
          worst = Math.max(worst, cents(speed / 2 ** ((key - root) / 12)), cents(speed / before))
        }
      }
    }
    // The read resolves about 3e-4 cent; the conversion is exact to the double held, `exp2` within 4.4e-6 cent.
    expect(worst).toBeLessThan(1e-3)
  })

  it('converts a moving pitch per frame: a glide of an octave over the block ends an octave up', () => {
    const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE)
    node.setSample('ramp')
    node.set('pitch', 60)
    const frames = 4800
    // Up an octave over the first half, then held there: the second half reads at twice the speed of the start.
    const glide = Float32Array.from({ length: frames }, (_, i) => 60 + 12 * Math.min(1, i / (frames / 2)))
    ;(node.frame.buffers as Array<Float32Array | null>)[pitchAt] = glide
    const out = new Float32Array(frames)
    node.process({ frames, sampleRate: SAMPLE_RATE, samples: bank }, [new Float32Array(frames).fill(1)], [out])
    const read = (from: number, to: number) => (((out[to] as number) - (out[from] as number)) * LONG) / (to - from)
    expect(read(2, 3)).toBeCloseTo(2 ** (((glide[2] as number) - 60) / 12), 5)
    expect(cents(read(3000, 4700) / 2)).toBeLessThan(1e-3)
    // The read moved by the sum of the frames' speeds: 2^(12·i/2400 / 12) summed, through `exp2` within a thousandth of a cent.
    let expected = 0
    for (let i = 0; i < frames - 1; i++) expected += 2 ** (((glide[i] as number) - 60) / 12)
    expect(cents(((out[frames - 1] as number) * LONG) / expected)).toBeLessThan(1e-3)
  })
})

describe('sampler node in stereo (ADR-0006; I3a step 5)', () => {
  /** Speed 1: a pitch equal to the root. */
  const ROOT = 69
  /** A stereo sample whose channels tell themselves apart: a rising ramp on the left, a falling one on the right. */
  const stereoBank = () => {
    const bank = new SampleBank()
    bank.set({ id: 'ramp', sampleRate: SAMPLE_RATE, channels: [Float32Array.from({ length: RAMP_LENGTH }, (_, i) => i / RAMP_LENGTH), Float32Array.from({ length: RAMP_LENGTH }, (_, i) => -i / RAMP_LENGTH)] })
    return bank
  }
  /** Renders `frames` with the sampler made for `channels` (`NodeSetup.channels`, as the plan compiles it); returns every channel. */
  const render = (bank: SampleBank, channels: number, frames: number, params: Record<string, number> = {}, pitch = ROOT, gate: (i: number) => boolean = (i) => i < frames - 100) => {
    const node = probeOf(requireNodeDefinition('sampler'), SAMPLE_RATE, 0, channels)
    node.setSample('ramp')
    for (const [id, value] of Object.entries({ root: 69, pitch, ...params })) node.set(id, value)
    const out = Array.from({ length: channels }, () => new Float32Array(frames))
    node.process(
      { frames, sampleRate: SAMPLE_RATE, voice: voiceFacts({ pitch, velocity: 1, gate: true, trigger: 0 }), samples: bank },
      [Float32Array.from({ length: frames }, (_, i) => (gate(i) ? 1 : 0))],
      [out],
    )
    return out
  }
  const pitchOf = (hz: number) => 69 + 12 * Math.log2(hz / 440)

  it('is a layout source: its output takes the channels it is compiled for, its Gate one', () => {
    const definition = requireNodeDefinition('sampler')
    expect(definition.channels).toBe('layout')
    expect(definition.outputs[0]!.channels).toBeUndefined()
    expect(definition.inputs.map((port) => port.channels)).toEqual([1])
  })

  it('plays a stereo sample\'s two channels at two channels (`channelAt`), and their mono value at one', () => {
    const [left, right] = render(stereoBank(), 2, 600)
    expect(Array.from(left!.subarray(0, 500))).toEqual(Array.from({ length: 500 }, (_, i) => Math.fround(i / RAMP_LENGTH)))
    expect(Array.from(right!.subarray(0, 500))).toEqual(Array.from({ length: 500 }, (_, i) => Math.fround(-i / RAMP_LENGTH)))
    const [mono] = render(stereoBank(), 1, 600)
    expect(mono!.subarray(0, 500).every((v) => v === 0)).toBe(true)
  })

  it('re-pitched, looped and released, each channel is the left or right alone played at one channel, bit for bit', () => {
    const bank = stereoBank()
    bank.setLoop('ramp', { from: 100.25, to: 640.75 })
    const alone = (channel: 0 | 1) => {
      const one = new SampleBank()
      one.set({ id: 'ramp', sampleRate: SAMPLE_RATE, channels: [bank.get('ramp')!.channels[channel]!] })
      one.setLoop('ramp', { from: 100.25, to: 640.75 })
      return one
    }
    for (const params of [{ mode: 0, start: 0.37 }, { mode: 1, tune: 7 }, { mode: 2, tune: -13 }] as Record<string, number>[]) {
      for (const pitch of [ROOT, pitchOf(300.1), pitchOf(523.2511)]) {
        const [left, right] = render(bank, 2, 3000, params, pitch, (i) => i < 2500)
        expect(left).toEqual(render(alone(0), 1, 3000, params, pitch, (i) => i < 2500)[0])
        expect(right).toEqual(render(alone(1), 1, 3000, params, pitch, (i) => i < 2500)[0])
      }
    }
  })

  it('at two channels a mono sample is heard in both, each its one-channel render; past two, a mono sample in every channel and a stereo one silent', () => {
    const [mono] = render(bankWithRamp(), 1, 1200)
    expect(render(bankWithRamp(), 2, 1200)).toEqual([mono, mono])
    expect(render(bankWithRamp(), 4, 1200)).toEqual([mono, mono, mono, mono])
    const [left, right, third, fourth] = render(stereoBank(), 4, 1200)
    expect([left, right]).toEqual(render(stereoBank(), 2, 1200))
    expect(third!.every((v) => v === 0) && fourth!.every((v) => v === 0)).toBe(true)
  })

  it('in stereo, every mode and loop of the two hashes above at a pitch equal to its root: one hash of both channels', () => {
    // I3a step 5's hash of these cases at three speeds was 7842d81b…; this one was taken with the sampler at `1197fbe` with
    // nothing on its Hz input (see the hash cases above).
    const stereo = stereoRamp()
    const hash = createHash('sha256')
    for (const loop of [null, { from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
      stereo.setLoop('ramp', loop)
      for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) {
        const out = render(stereo, 2, 3000, { mode, start, root: 60, tune: 7 }, 60, (i) => (i >= 5 && i < 1700) || i >= 2100)
        expect(out.every((channel) => channel.every(Number.isFinite))).toBe(true)
        for (const channel of out) hash.update(new Uint8Array(channel.buffer))
      }
    }
    expect(hash.digest('hex')).toBe('bb4923dbc7b187c501a4651b2ecd4bb3d999e6e6b7a25e60b8f1cf84f412c20d')
  })

  it('in stereo, the same cases off its root at the pitches of their old speeds: one hash of both channels, taken at I3b step 4', () => {
    const stereo = stereoRamp()
    const hash = createHash('sha256')
    for (const loop of [null, { from: 200.5, to: 300 }, { from: 100.25, to: 640.75 }]) {
      stereo.setLoop('ramp', loop)
      for (const mode of [0, 1, 2]) for (const start of [0, 0.37]) for (const pitch of [pitchOf(300.1), pitchOf(523.2511)]) {
        const out = render(stereo, 2, 3000, { mode, start, root: 60, tune: 7 }, pitch, (i) => (i >= 5 && i < 1700) || i >= 2100)
        expect(out.every((channel) => channel.every(Number.isFinite))).toBe(true)
        for (const channel of out) hash.update(new Uint8Array(channel.buffer))
      }
    }
    expect(hash.digest('hex')).toBe('c28b0e5ba35e5c1fa9d5eb37dee17a616afa74a2f085f4f3a5dd658c8c8d1004')
  })
})
