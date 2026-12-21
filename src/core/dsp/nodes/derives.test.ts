import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, stretchEnd } from '../block'
import { exp2 } from '../fast-math'
import { requireNodeDefinition } from '../registry'
import type { Channels, DspNode, NodeDefinition, ProcessContext, SendSink, VoiceState } from '../types'
import { voiceFacts } from '../voice-facts'

/*
 * What a node does under a parameter buffer since ADR-0005 rule 3 was applied to every node: a costly derive taken once per
 * stretch of `MODULATION_BLOCK` frames at the stretch's last frame (the EQ, pan, a math rule's sampled setting), a direct setting
 * per frame, the filter's coefficient every frame (I5 step 6), the Send's one add, and the conversions that go back to v1's
 * arithmetic after a buffer. Each stretch loop is checked against the same node run without a buffer, one stretch at a time, with
 * each stretch's sampled value, and each per-frame loop against the node handed each frame as a block of one: equal to the bit.
 */

const SAMPLE_RATE = 48000
const setup = { sampleRate: SAMPLE_RATE, structural: new Float64Array(16), channels: 1, layout: 'mono' as const, channel: 0, quality: 'normal' as const, voiceSalt: 0, lane: 0 }
const samples = { get: () => undefined, loopOf: () => undefined }
const contextOf = (frames: number, sends?: SendSink, voice?: VoiceState): ProcessContext => ({ frames, hop: 1, sampleRate: SAMPLE_RATE, tempo: 120, samples, ...(sends ? { sends } : {}), ...(voice ? { voice } : {}) })

/** Seeded noise, the same every run. */
const noise = (length: number, seed = 1): Float32Array => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state / 0x100000000) * 2 - 1
  })
}

interface Node {
  readonly definition: NodeDefinition
  readonly dsp: DspNode
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
}

const nodeOf = (type: string): Node => {
  const definition = requireNodeDefinition(type)
  return { definition, dsp: definition.create(setup), values: Float64Array.from(definition.params, (spec) => spec.default), buffers: definition.params.map(() => null) }
}

const indexOf = (node: Node, id: string): number => node.definition.params.findIndex((spec) => spec.id === id)

/** One `process` of `frames` frames from offset `at` of the inputs into the outputs (each a channel list per port). */
const run = (node: Node, frames: number, inputs: ReadonlyArray<readonly Float32Array[] | null>, outputs: ReadonlyArray<readonly Float32Array[]>, at = 0, sends?: SendSink, voice?: VoiceState): void => {
  const view = (channels: readonly Float32Array[]) => channels.map((channel) => channel.subarray(at))
  node.dsp.process(contextOf(frames, sends, voice), { inputs: inputs.map((port) => (port ? view(port) : null)), outputs: outputs.map(view), read: new Uint8Array(outputs.length).fill(1) }, { values: node.values, buffers: node.buffers, latched: new Uint16Array(node.values.length) })
}

/**
 * A buffer for a block: at each stretch's last frame the next of `targets`, and `junk` at every other frame, so a node that
 * read any frame but a stretch's last would render otherwise. Returns the buffer and the value of each stretch.
 */
const stretchBuffer = (frames: number, targets: readonly number[], junk: number): { buffer: Float32Array; values: number[] } => {
  const buffer = new Float32Array(MAX_BLOCK_FRAMES).fill(junk)
  const values: number[] = []
  for (let start = 0, k = 0; start < frames; start += MODULATION_BLOCK, k++) {
    const value = Math.fround(targets[k % targets.length] as number)
    buffer[stretchEnd(start, frames)] = value
    values.push(value)
  }
  return { buffer, values }
}

const bits = (values: Float32Array): number[] => Array.from(new Uint32Array(Float32Array.from(values).buffer))

/**
 * A node under a buffer on `param` against the same node without, run stretch by stretch with each stretch's value; then a
 * block without a buffer at the value the executor holds (the buffer's last frame) on both. Output 0, channel 0.
 */
const againstStretches = (type: string, param: string, targets: readonly number[], junk: number, frames: number, inputs: number, prepare?: (node: Node) => void, voice?: VoiceState) => {
  const buffered = nodeOf(type)
  const reference = nodeOf(type)
  prepare?.(buffered)
  prepare?.(reference)
  const p = indexOf(buffered, param)
  const input = Array.from({ length: inputs }, (_, port) => [noise(2 * MAX_BLOCK_FRAMES, port + 1)])
  const outputsOf = (node: Node) => node.definition.outputs.map(() => [new Float32Array(2 * MAX_BLOCK_FRAMES)])
  const a = outputsOf(buffered)
  const b = outputsOf(reference)
  const { buffer, values } = stretchBuffer(frames, targets, junk)
  buffered.buffers[p] = buffer
  run(buffered, frames, input, a, 0, undefined, voice)
  for (let start = 0, k = 0; start < frames; start += MODULATION_BLOCK, k++) {
    reference.values[p] = values[k] as number
    run(reference, stretchEnd(start, frames) - start + 1, input, b, start, undefined, voice)
  }
  // The next block: no buffer, the value the executor holds after one (its last frame), on both.
  const last = values.at(-1) as number
  buffered.buffers[p] = null
  buffered.values[p] = last
  reference.values[p] = last
  const second = input.map((port) => [port[0]!.subarray(frames)])
  run(buffered, MAX_BLOCK_FRAMES, second, a.map((port) => [port[0]!.subarray(frames)]), 0, undefined, voice)
  run(reference, MAX_BLOCK_FRAMES, second, b.map((port) => [port[0]!.subarray(frames)]), 0, undefined, voice)
  return { buffered, a: a[0]![0]!, b: b[0]![0]!, last }
}

describe('a derive once per stretch, at its last frame', () => {
  it.each([128, 100, 7])('the EQ designs each stretch for its last frame (%i frames)', (frames) => {
    const { a, b } = againstStretches('eq', 'midGain', [6, -12, 3, 0], -18, frames, 1)
    expect(bits(a.subarray(0, frames + MAX_BLOCK_FRAMES))).toEqual(bits(b.subarray(0, frames + MAX_BLOCK_FRAMES)))
  })

  it.each([128, 100, 7])('a math rule’s costly setting (Smooth’s time) is taken at each stretch’s last frame (%i frames)', (frames) => {
    const { a, b } = againstStretches('smooth', 'time', [0.001, 0.02, 0.0005, 0.1], 5, frames, 1)
    expect(bits(a.subarray(0, frames + MAX_BLOCK_FRAMES))).toEqual(bits(b.subarray(0, frames + MAX_BLOCK_FRAMES)))
  })

  it('pan works its law out at each stretch’s last frame and ramps the gains in between, from the value held before', () => {
    const node = nodeOf('pan')
    const p = indexOf(node, 'pan')
    node.values[p] = -0.5
    const frames = 100
    const { buffer, values } = stretchBuffer(frames, [0.6, -0.2, 1, -1, 0.3, 0, 0.9], 0.95)
    node.buffers[p] = buffer
    const left = new Float32Array(MAX_BLOCK_FRAMES)
    const right = new Float32Array(MAX_BLOCK_FRAMES)
    run(node, frames, [[new Float32Array(MAX_BLOCK_FRAMES).fill(1)]], [[left, right]])
    const law = (pan: number) => [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)] as const
    let [fromLeft, fromRight] = law(-0.5)
    for (let start = 0, k = 0; start < frames; start += MODULATION_BLOCK, k++) {
      const end = stretchEnd(start, frames)
      const [toLeft, toRight] = law(values[k] as number)
      // On the law at the stretch's end, exactly (as float32), and on the line between the ends inside it.
      expect([left[end], right[end]]).toEqual([Math.fround(toLeft), Math.fround(toRight)])
      for (let i = start; i < end; i++) {
        const t = (i - start + 1) / (end - start + 1)
        expect(left[i]).toBeCloseTo(fromLeft + (toLeft - fromLeft) * t, 6)
        expect(right[i]).toBeCloseTo(fromRight + (toRight - fromRight) * t, 6)
      }
      fromLeft = toLeft
      fromRight = toRight
    }
  })
})

describe('the filter works its coefficients out every frame under a buffer (I5 step 6)', () => {
  /**
   * The filter under a buffer on `param` (a value per frame, every frame another) against the same filter handed each frame as a
   * block of one with that frame's value; then a block without a buffer at the value the executor holds (the buffer's last frame)
   * on both. Output 0, channel 0.
   */
  const againstFrames = (param: string, values: (i: number) => number, frames: number, settings: Readonly<Record<string, number>> = {}, voice?: VoiceState) => {
    const buffered = nodeOf('filter')
    const reference = nodeOf('filter')
    for (const node of [buffered, reference]) for (const [id, value] of Object.entries(settings)) node.values[indexOf(node, id)] = value
    const p = indexOf(buffered, param)
    const input = [[noise(2 * MAX_BLOCK_FRAMES, 1)]]
    const a = [[new Float32Array(2 * MAX_BLOCK_FRAMES)]]
    const b = [[new Float32Array(2 * MAX_BLOCK_FRAMES)]]
    const buffer = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => values(i))
    buffered.buffers[p] = buffer
    run(buffered, frames, input, a, 0, undefined, voice)
    for (let i = 0; i < frames; i++) {
      reference.values[p] = buffer[i] as number
      run(reference, 1, input, b, i, undefined, voice)
    }
    const last = buffer[frames - 1] as number
    buffered.buffers[p] = null
    buffered.values[p] = last
    reference.values[p] = last
    const second = input.map((port) => [port[0]!.subarray(frames)])
    run(buffered, MAX_BLOCK_FRAMES, second, a.map((port) => [port[0]!.subarray(frames)]), 0, undefined, voice)
    run(reference, MAX_BLOCK_FRAMES, second, b.map((port) => [port[0]!.subarray(frames)]), 0, undefined, voice)
    return { a: a[0]![0]!, b: b[0]![0]! }
  }
  /** A cutoff that jumps about every frame, 300 Hz to 12 kHz. */
  const jumping = (i: number): number => 300 * 40 ** (((i * 37) % 128) / 127)

  it.each([128, 100, 7])('the cutoff: every frame its own coefficient, bit for bit, and the block after it goes on unchanged (%i frames)', (frames) => {
    for (const settings of [{}, { slope: 1 }, { mode: 5, gain: 9 }, { mode: 6, gain: -7 }, { mode: 4, gain: 12, res: 0.8 }] as ReadonlyArray<Readonly<Record<string, number>>>) {
      const { a, b } = againstFrames('cutoff', jumping, frames, settings)
      expect(bits(a.subarray(0, frames + MAX_BLOCK_FRAMES)), JSON.stringify(settings)).toEqual(bits(b.subarray(0, frames + MAX_BLOCK_FRAMES)))
    }
  })

  it.each([128, 100, 7])('`res` and the gain of a peak or a shelf: every frame its own mix, bit for bit (%i frames)', (frames) => {
    const { a, b } = againstFrames('res', (i) => (i % 9) / 9, frames, { slope: 1 })
    expect(bits(a.subarray(0, frames + MAX_BLOCK_FRAMES))).toEqual(bits(b.subarray(0, frames + MAX_BLOCK_FRAMES)))
    for (const mode of [4, 5, 6]) {
      const gains = againstFrames('gain', (i) => ((i * 7) % 49) - 24, frames, { mode, cutoff: 900, res: 0.6 })
      expect(bits(gains.a.subarray(0, frames + MAX_BLOCK_FRAMES)), `mode ${mode}`).toEqual(bits(gains.b.subarray(0, frames + MAX_BLOCK_FRAMES)))
    }
  })

  it.each([128, 100, 7])('with key tracking in a voice, each frame is the settings at that frame times the voice’s ratio (%i frames)', (frames) => {
    // Key tracking at 0.7 in a voice playing 79.5 moves every frame's cutoff by the same ratio on both paths.
    const voice = voiceFacts({ pitch: 79.5, gate: true })
    const { a, b } = againstFrames('cutoff', jumping, frames, { keyTrack: 0.7 }, voice)
    expect(bits(a.subarray(0, frames + MAX_BLOCK_FRAMES))).toEqual(bits(b.subarray(0, frames + MAX_BLOCK_FRAMES)))
    // And the tracking moved it: the same frames without the voice render otherwise.
    const { a: untracked } = againstFrames('cutoff', jumping, frames, { keyTrack: 0.7 })
    expect(bits(a.subarray(0, frames))).not.toEqual(bits(untracked.subarray(0, frames)))
  })
})

describe('a setting that enters the output directly is taken every frame', () => {
  // The input each case is fed: noise in −1..1, or for Hz to MIDI frequencies of 240 to 640 Hz (below note 0's 8 Hz every
  // input clamps to it and the output is 0, whatever the tuning).
  it.each([
    ['clamp', 'min', [-0.5, 0.2, -0.1], 0, 1],
    ['constant', 'value', [0.25, -3, 7], 0, 1],
    ['mapRange', 'outMax', [2, 0.5, 10], 0, 1],
    ['quantize', 'offset', [0.1, 0.33, -0.2], 0, 1],
    ['hzToMidi', 'tuning', [415, 466, 432.5], 440, 200],
  ] as const)(
    '%s.%s: a frame at a time, as a node handed each frame as a block of one renders it',
    (type, param, targets, centre, swing) => {
      const buffered = nodeOf(type)
      const reference = nodeOf(type)
      const p = indexOf(buffered, param)
      const frames = 100
      const buffer = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => targets[i % targets.length] as number)
      const inputs = buffered.definition.inputs.map((_, port) => [noise(MAX_BLOCK_FRAMES, port + 3).map((x) => centre + swing * x)])
      const a = [new Float32Array(MAX_BLOCK_FRAMES)]
      const b = [new Float32Array(MAX_BLOCK_FRAMES)]
      buffered.buffers[p] = buffer
      run(buffered, frames, inputs, [a])
      for (let i = 0; i < frames; i++) {
        reference.values[p] = buffer[i] as number
        run(reference, 1, inputs, [b], i)
      }
      expect(bits(a[0]!.subarray(0, frames))).toEqual(bits(b[0]!.subarray(0, frames)))
    },
  )
})

describe('a costly setting is sampled only when every varying setting is', () => {
  it.each([128, 100, 7])('Smooth with its mode and its time both under a buffer: frame by frame, as a node handed each frame as a block of one (%i frames)', (frames) => {
    const buffered = nodeOf('smooth')
    const reference = nodeOf('smooth')
    const mode = indexOf(buffered, 'mode')
    const time = indexOf(buffered, 'time')
    // Smooth mode and slew in turn, and times that differ from frame to frame, so a stretch would render otherwise.
    const modes = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => (Math.floor(i / 5) % 3 === 0 ? 0.8 : 0.2))
    const times = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => [0.001, 0.0002, 0.004, 0.0005][i % 4] as number)
    buffered.values[indexOf(buffered, 'rate')] = 2000
    reference.values[indexOf(reference, 'rate')] = 2000
    const inputs = [[noise(MAX_BLOCK_FRAMES, 9)]]
    const a = [new Float32Array(MAX_BLOCK_FRAMES)]
    const b = [new Float32Array(MAX_BLOCK_FRAMES)]
    buffered.buffers[mode] = modes
    buffered.buffers[time] = times
    run(buffered, frames, inputs, [a])
    for (let i = 0; i < frames; i++) {
      reference.values[mode] = modes[i] as number
      reference.values[time] = times[i] as number
      run(reference, 1, inputs, [b], i)
    }
    expect(bits(a[0]!.subarray(0, frames))).toEqual(bits(b[0]!.subarray(0, frames)))
  })
})

describe('the Send under a buffer on Amount', () => {
  it('adds once per block, each frame scaled by its own amount (0 adds 0), where it added once without a buffer', () => {
    const calls: Array<{ amount: number; frames: number; left: number[]; right: number[] }> = []
    const sends: SendSink = { add: (_track: string, source: Channels, amount: number, frames: number) => void calls.push({ amount, frames, left: Array.from((source[0] as Float32Array).subarray(0, frames)), right: Array.from((source[1] as Float32Array).subarray(0, frames)) }) }
    const node = nodeOf('send')
    node.dsp.setTrack?.('return')
    const left = noise(MAX_BLOCK_FRAMES, 5)
    const right = noise(MAX_BLOCK_FRAMES, 6)
    run(node, 100, [[left, right]], [], 0, sends)
    expect(calls.map((call) => [call.amount, call.frames])).toEqual([[1, 100]])
    const amount = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => (i % 10 === 0 ? 0 : (i % 7) / 7))
    node.buffers[0] = amount
    run(node, 100, [[left, right]], [], 0, sends)
    expect(calls).toHaveLength(2)
    const call = calls[1]!
    expect([call.amount, call.frames]).toEqual([1, 100])
    expect(call.left).toEqual(Array.from({ length: 100 }, (_, i) => (amount[i] === 0 ? 0 : Math.fround((left[i] as number) * (amount[i] as number)))))
    expect(call.right).toEqual(Array.from({ length: 100 }, (_, i) => (amount[i] === 0 ? 0 : Math.fround((right[i] as number) * (amount[i] as number)))))
  })
})

describe('a pitch converted through exp2 under a buffer goes back to v1’s arithmetic after it', () => {
  /** A value whose `exp2` and `2 **` differ in the last bits, so the test can tell which one made the ratio. */
  const pick = (convert: (x: number) => number, candidates: readonly number[]): number => {
    const found = candidates.find((x) => exp2(convert(x)) !== 2 ** convert(x))
    if (found === undefined) throw new Error('no candidate tells exp2 from 2 **')
    return found
  }

  it('the oscillator: the pitch and the detune through exp2 per frame, `2 **` at the next block without a buffer', () => {
    const detune = pick((cents) => (64 - 69) / 12 + cents / 1200, [7, 13, 29, 101, 333, -77, -411])
    const exponent = (64 - 69) / 12 + detune / 1200
    const node = nodeOf('oscillator')
    const pitchAt = indexOf(node, 'pitch')
    const detuneAt = indexOf(node, 'detune')
    const out = [[new Float32Array(MAX_BLOCK_FRAMES)]]
    // The block starts at the default pitch and no detune, so the frames that hold 64 and `detune` move them: through exp2.
    node.values[detuneAt] = 0
    node.buffers[pitchAt] = new Float32Array(MAX_BLOCK_FRAMES).fill(64)
    node.buffers[detuneAt] = new Float32Array(MAX_BLOCK_FRAMES).fill(detune)
    run(node, MAX_BLOCK_FRAMES, [null], out)
    const hz = () => (node.dsp as unknown as { derived: Float64Array }).derived[0]
    expect(hz()).toBe(440 * exp2(exponent))
    node.buffers[pitchAt] = null
    node.buffers[detuneAt] = null
    node.values[pitchAt] = 64
    node.values[detuneAt] = detune
    run(node, MAX_BLOCK_FRAMES, [null], out)
    expect(hz()).toBe(440 * 2 ** exponent)
  })

  it('the sampler: the pitch over the root and the tune through exp2 per frame, `2 **` at the next block without one', () => {
    const tune = pick((cents) => cents / 1200, [7, 13, 29, 101, 333, -77, -411])
    const pitch = pick((note) => (note - 60) / 12, [61, 62, 63, 64, 65, 66, 67, 68])
    const node = nodeOf('sampler')
    const pitchAt = indexOf(node, 'pitch')
    const tuneAt = indexOf(node, 'tune')
    const out = [[new Float32Array(MAX_BLOCK_FRAMES)]]
    node.buffers[pitchAt] = new Float32Array(MAX_BLOCK_FRAMES).fill(pitch)
    node.buffers[tuneAt] = new Float32Array(MAX_BLOCK_FRAMES).fill(tune)
    run(node, MAX_BLOCK_FRAMES, [null], out)
    const state = () => node.dsp as unknown as { pitchRatio: number; tune: number }
    expect([state().pitchRatio, state().tune]).toEqual([exp2((pitch - 60) / 12), exp2(tune / 1200)])
    node.buffers[pitchAt] = null
    node.buffers[tuneAt] = null
    node.values[pitchAt] = pitch
    node.values[tuneAt] = tune
    run(node, MAX_BLOCK_FRAMES, [null], out)
    expect([state().pitchRatio, state().tune]).toEqual([2 ** ((pitch - 60) / 12), 2 ** (tune / 1200)])
  })

  it('the comb: the pitch and the transpose through exp2 per frame, `2 **` at the next block without one', () => {
    const pitch = pick((note) => (note - 69) / 12, [61.5, 62, 63, 64, 65, 66, 67, 68])
    const node = nodeOf('comb')
    const pitchAt = indexOf(node, 'pitch')
    const out = [[new Float32Array(MAX_BLOCK_FRAMES)]]
    // The block starts at the default pitch, so the frames that hold `pitch` move it: each frame's period through exp2.
    node.buffers[pitchAt] = new Float32Array(MAX_BLOCK_FRAMES).fill(pitch)
    run(node, MAX_BLOCK_FRAMES, [[noise(MAX_BLOCK_FRAMES)]], out)
    const period = () => (node.dsp as unknown as { period: number }).period
    expect(period()).toBe(SAMPLE_RATE / (440 * exp2((pitch - 69) / 12)))
    node.buffers[pitchAt] = null
    node.values[pitchAt] = pitch
    run(node, MAX_BLOCK_FRAMES, [[noise(MAX_BLOCK_FRAMES)]], out)
    expect(period()).toBe(SAMPLE_RATE / (440 * 2 ** ((pitch - 69) / 12)))
  })
})
