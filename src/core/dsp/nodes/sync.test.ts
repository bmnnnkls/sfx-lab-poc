import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { requireNodeDefinition } from '../registry'
import { probeOf } from '../probe'
import { voiceFacts } from '../voice-facts'

const SAMPLE_RATE = 48000

/** Runs a node in 128-sample blocks the way the engine does, at a tempo and with the note a voice would give it. */
const render = (
  type: string,
  params: Record<string, number>,
  input: Float32Array,
  { tempo, note = 0 }: { tempo?: number; note?: number } = {},
): Float32Array[] => {
  const definition = requireNodeDefinition(type)
  const node = probeOf(definition, SAMPLE_RATE)
  for (const [id, value] of Object.entries(params)) node.set(id, value)
  const frames = input.length
  const outputs = definition.outputs.map(() => new Float32Array(frames * 2))
  for (let start = 0; start < frames; start += 128) {
    const length = Math.min(128, frames - start)
    const context = {
      frames: length,
      sampleRate: SAMPLE_RATE,
      voice: voiceFacts({ frequency: note, velocity: 1, gate: note > 0, trigger: 0 }),
      samples: new SampleBank(),
      ...(tempo === undefined ? {} : { tempo }),
    }
    node.process(context, [input.subarray(start, start + length)], outputs.map((output) => output.subarray(start, start + length)))
  }
  return outputs
}

const impulse = (frames: number) => {
  const buffer = new Float32Array(frames)
  buffer[0] = 1
  return buffer
}

/** Where the first echo of an impulse lands: the first sample after the dry one that is clearly not silent. */
const firstEcho = (out: Float32Array) => out.findIndex((value, i) => i > 0 && Math.abs(value) > 0.05)

describe('delays in beats', () => {
  it('Sync off keeps Time in seconds, whatever the tempo', () => {
    const [out] = render('delay', { time: 0.25, feedback: 0, mix: 1, sync: 0 }, impulse(SAMPLE_RATE), { tempo: 90 })
    expect(firstEcho(out!)).toBe(0.25 * SAMPLE_RATE)
  })

  it('Sync beat reads Time in beats of the tempo: a dotted eighth at 125 BPM is 0.36 s', () => {
    const [out] = render('delay', { time: 0.75, feedback: 0, mix: 1, sync: 1 }, impulse(SAMPLE_RATE), { tempo: 125 })
    expect(firstEcho(out!)).toBe(Math.round(0.36 * SAMPLE_RATE))
  })

  it('and follows a change of tempo', () => {
    const [slow] = render('delay', { time: 1, feedback: 0, mix: 1, sync: 1 }, impulse(2 * SAMPLE_RATE), { tempo: 60 })
    const [fast] = render('delay', { time: 1, feedback: 0, mix: 1, sync: 1 }, impulse(SAMPLE_RATE), { tempo: 120 })
    expect(firstEcho(slow!)).toBe(SAMPLE_RATE)
    expect(firstEcho(fast!)).toBe(SAMPLE_RATE / 2)
  })

  it('supports legacy numeric beats beyond the old two-second capacity', () => {
    const [out] = render('delay', { time: 2, feedback: 0, mix: 1, sync: 1 }, impulse(5 * SAMPLE_RATE), { tempo: 30 })
    expect(firstEcho(out!)).toBe(4 * SAMPLE_RATE)
  })

  it('the ping-pong syncs the same way', () => {
    const [out] = render('pingPong', { time: 0.5, feedback: 0, mix: 1, sync: 1 }, impulse(SAMPLE_RATE), { tempo: 120 })
    // Stereo out: left then right, each `frames` long; the first echo is on the left.
    expect(firstEcho(out!.subarray(0, SAMPLE_RATE))).toBe(SAMPLE_RATE / 4)
  })
})

const noise = (frames: number) => {
  let seed = 1
  return Float32Array.from({ length: frames }, () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31
    return seed / 2 ** 30 - 1
  })
}
const rms = (buffer: Float32Array) => Math.sqrt(buffer.reduce((sum, value) => sum + value * value, 0) / buffer.length)

describe('filter key tracking', () => {
  const brightness = (note: number, keyTrack: number) =>
    rms(render('filter', { mode: 0, cutoff: 500, resonance: 0.707, keyTrack }, noise(SAMPLE_RATE / 2), { note })[0]!.subarray(0, SAMPLE_RATE / 2))

  it('off, the cutoff is the same for every note', () => {
    expect(brightness(1046.5, 0)).toBeCloseTo(brightness(130.8, 0), 5)
  })

  it('on, a higher note opens the filter', () => {
    expect(brightness(1046.5, 1)).toBeGreaterThan(brightness(130.8, 1) * 1.5)
  })

  it('at middle C it leaves the cutoff where the knob is', () => {
    expect(brightness(261.6256, 1)).toBeCloseTo(brightness(261.6256, 0), 5)
  })

  it('without a note (a shared or insert stage) nothing moves', () => {
    expect(brightness(0, 1)).toBeCloseTo(brightness(0, 0), 5)
  })
})

/** The strongest period of a ringing buffer, by autocorrelation, in samples. */
const period = (buffer: Float32Array, from: number, to: number) => {
  let best = 0
  let bestLag = 0
  for (let lag = from; lag <= to; lag++) {
    let sum = 0
    for (let i = 0; i + lag < buffer.length; i++) sum += buffer[i]! * buffer[i + lag]!
    if (sum > best) {
      best = sum
      bestLag = lag
    }
  }
  return bestLag
}

describe('comb', () => {
  const ring = (params: Record<string, number>, note: number) => {
    const burst = new Float32Array(SAMPLE_RATE / 4)
    burst.set(noise(96))
    return render('comb', { feedback: 0.98, damping: 0.1, mix: 1, ...params }, burst, { note })[0]!.subarray(SAMPLE_RATE / 20, SAMPLE_RATE / 4)
  }

  it('rings at its pitch, as a note number (57, A3, by default)', () => {
    expect(period(ring({}, 0), 50, 400)).toBeCloseTo(SAMPLE_RATE / 220, -1)
    expect(period(ring({ pitch: 57 }, 0), 50, 400)).toBeCloseTo(SAMPLE_RATE / 220, -1)
    expect(period(ring({ pitch: 69 }, 0), 50, 400)).toBeCloseTo(SAMPLE_RATE / 440, -1)
  })

  it('Transpose shifts it: 12 semitones is an octave up', () => {
    expect(period(ring({ pitch: 57, transpose: 12 }, 0), 50, 400)).toBeCloseTo(SAMPLE_RATE / 440, -1)
  })

  it('reads no voice: the note it is played with changes nothing until its pitch is wired to it', () => {
    const fixed = ring({ pitch: 60 }, 0)
    expect(ring({ pitch: 60 }, 440)).toEqual(fixed)
    expect(ring({ pitch: 60 }, 110)).toEqual(fixed)
    expect(period(fixed, 50, 400)).toBeCloseTo(SAMPLE_RATE / 261.6256, -1)
  })

  it('its period over the 128 keys, bent and transposed, held and per frame: within a thousandth of a cent of the note\'s frequency shifted by the transpose, as the comb in *note* mode worked it out before I3b step 4', () => {
    const definition = requireNodeDefinition('comb')
    const pitchAt = definition.params.findIndex((spec) => spec.id === 'pitch')
    const periodOf = (pitch: number, transpose: number, buffered: boolean): number => {
      const node = probeOf(definition, SAMPLE_RATE)
      node.set('transpose', transpose)
      // On a buffer, the block starts at another pitch, so the frames at `pitch` convert it through `exp2`.
      node.set('pitch', buffered ? pitch + 0.5 : pitch)
      if (buffered) (node.frame.buffers as Array<Float32Array | null>)[pitchAt] = Float32Array.from({ length: 128 }, (_, i) => (i === 0 ? pitch + 0.5 : pitch))
      node.process({ frames: 128, sampleRate: SAMPLE_RATE, samples: new SampleBank() }, [new Float32Array(128)], [new Float32Array(128)])
      return (node.node as unknown as { period: number }).period
    }
    let worst = 0
    for (let key = 0; key < 128; key++) {
      for (const pitch of [key, Math.fround(key + 0.37)]) {
        for (const transpose of [-36, -12.5, 0, 7, 24]) {
          // Before step 4: the voice's frequency, then the offset as a ratio, held between 20 Hz and 8 kHz.
          const before = SAMPLE_RATE / Math.min(8000, Math.max(20, 440 * 2 ** ((pitch - 69) / 12) * 2 ** (transpose / 12)))
          for (const buffered of [false, true]) worst = Math.max(worst, Math.abs(1200 * Math.log2(periodOf(pitch, transpose, buffered) / before)))
        }
      }
    }
    expect(worst).toBeLessThan(1e-3)
  })

  it('keeps ringing after the burst, and stays finite at the most feedback', () => {
    const out = ring({ feedback: 0.995, damping: 0 }, 110)
    expect(rms(out.subarray(out.length - 1000))).toBeGreaterThan(0.01)
    expect(out.every(Number.isFinite)).toBe(true)
  })
})
