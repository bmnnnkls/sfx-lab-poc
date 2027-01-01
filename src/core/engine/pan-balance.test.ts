import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES, probeOf, requireNodeDefinition } from '../dsp'
import { SampleBank } from '../sample'
import { ChannelStrip } from './channel-strip'

/*
 * *Pan* on a stereo input is a balance on the strip's curve (ADR-0006 rule 3: one curve, two normalizations; I3a step 5): the
 * node's two channels are what the strip at full volume adds into silent buses, bit for bit, over a sweep of the pan.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

const sine = (frequency: number, scale = 1) => Float32Array.from({ length: FRAMES }, (_, i) => Math.sin((2 * Math.PI * frequency * i) / RATE) * scale)

describe('Pan on a stereo input', () => {
  it('equals the strip\'s balance, bit for bit, over a sweep of the pan', () => {
    const wide = [sine(300), sine(500, 0.7)]
    // The strip adds into silent buses, where a −0 becomes +0.
    const added = (channel: Float32Array) => channel.map((v) => 0 + v)
    for (let k = 0; k <= 200; k++) {
      const pan = -1 + k / 100
      const node = probeOf(requireNodeDefinition('pan'), RATE, 0, 2)
      node.set('pan', pan)
      const out = [new Float32Array(FRAMES), new Float32Array(FRAMES)]
      node.process({ frames: FRAMES, sampleRate: RATE, samples: new SampleBank() }, [wide], [out])
      const strip = new ChannelStrip(1, RATE)
      strip.pan = pan
      const left = new Float32Array(FRAMES), right = new Float32Array(FRAMES)
      strip.mixInto(left, right, 0, FRAMES, wide)
      expect(added(out[0]!), `pan ${pan}`).toEqual(left)
      expect(added(out[1]!), `pan ${pan}`).toEqual(right)
    }
  })
})
