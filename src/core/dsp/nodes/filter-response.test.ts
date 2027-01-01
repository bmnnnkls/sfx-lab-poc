import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { probeOf } from '../probe'
import { requireNodeDefinition } from '../registry'
import { voiceFacts } from '../voice-facts'
import { FILTER_MODES } from './biquad'
import { filterResponseDb } from './filter-response'

const RATE = 48000
const FRAMES = RATE
const SIZE = 1e-3

/** The node's impulse response for these settings, rendered in blocks of 128 as the engine does. */
const impulseResponse = (params: Record<string, number>): Float32Array => {
  const definition = requireNodeDefinition('filter')
  const node = probeOf(definition, RATE)
  for (const [id, value] of Object.entries(params)) node.set(id, value)
  const input = new Float32Array(FRAMES)
  // Small, so the bounded loop over res 0.95 (which acts on a loud ring) stays out of it: the response is the linear one.
  input[0] = SIZE
  const output = new Float32Array(FRAMES)
  for (let start = 0; start < FRAMES; start += 128) {
    node.process(
      { frames: 128, sampleRate: RATE, voice: voiceFacts({ frequency: 440, velocity: 1, gate: false, trigger: 0 }), samples: new SampleBank() },
      [input.subarray(start, start + 128), null],
      [output.subarray(start, start + 128)],
    )
  }
  return output
}

/** The level of an impulse response at `hz`, in dB. */
const levelDb = (h: Float32Array, hz: number): number => {
  const w = (2 * Math.PI * hz) / RATE
  let re = 0
  let im = 0
  for (let n = 0; n < h.length; n++) {
    re += (h[n] as number) * Math.cos(w * n)
    im -= (h[n] as number) * Math.sin(w * n)
  }
  return 10 * Math.log10(re * re + im * im) - 20 * Math.log10(SIZE)
}

const FREQUENCIES = [20, 63, 200, 630, 1000, 2000, 3200, 6300, 12000, 20000]

describe('the filter response used by the node pictures', () => {
  it('agrees with the node within 0.1 dB wherever the level is above -60 dB, for every mode, both slopes, and a range of res and gain', () => {
    const worst: Record<string, number> = {}
    for (const [mode, name] of FILTER_MODES.entries()) {
      const gains = mode >= 4 && mode <= 6 ? [-12, 9] : [0]
      worst[name] = 0
      for (const cutoff of [500, 3000, 12000]) for (const res of [0, 0.3, 0.75, 0.9, 0.97, 0.995]) for (const gain of gains) for (const slope of [0, 1]) {
        // A tail the second of render cannot hold (a ring of a low cutoff at a high res) would make the transform wrong, not the helper.
        const h = impulseResponse({ mode, cutoff, res, gain, slope })
        for (const hz of FREQUENCIES) {
          const expected = filterResponseDb(mode, cutoff, res, gain, slope, RATE, hz)
          if (expected < -60) continue
          const difference = Math.abs(levelDb(h, hz) - expected)
          worst[name] = Math.max(worst[name] as number, difference)
          expect(difference, `${name}: cutoff ${cutoff}, res ${res}, gain ${gain}, slope ${slope}, at ${hz} Hz`).toBeLessThan(0.1)
        }
      }
    }
    if (process.env.RESPONSE_FIGURES) process.stderr.write(JSON.stringify(worst) + "\n")
  }, 60_000)

  it('reads res above 0.99 as 0.99 for the notch, the peak, the shelves and the all-pass', () => {
    for (const mode of [3, 4, 5, 6, 7]) expect(filterResponseDb(mode, 2000, 1, 6, 0, RATE, 1500)).toBe(filterResponseDb(mode, 2000, 0.99, 6, 0, RATE, 1500))
  })

  it('is finite for any number it is given', () => {
    // No damping at the cutoff itself is a ring: still a number, a large one.
    for (const mode of [0, 1, 2]) expect(Number.isFinite(filterResponseDb(mode, 1000, 1, 0, 0, RATE, 1000))).toBe(true)
    for (const mode of [0, 1, 2, 3, 4, 5, 6, 7]) for (const hz of [0, 20, 24000, 1e9]) {
      for (const res of [0, 1, 7, -3]) expect(Number.isFinite(filterResponseDb(mode, 1e6, res, 24, 1, RATE, hz))).toBe(true)
    }
  })
})
