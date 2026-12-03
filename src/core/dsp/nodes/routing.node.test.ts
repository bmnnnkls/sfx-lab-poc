import { describe, expect, it } from 'vitest'
import { createRng } from '../random'
import { requireNodeDefinition } from '../registry'
import { type DspNode, LIVE_INPUTS, type ParamFrame } from '../types'
import { defaultNodeSetup } from '../warm-creates'
import { GAIN_STEPS, HOLD_SECONDS, QUARTER_SINE, RAISED_COSINE } from './routing'

/*
 * The four routing nodes alone (ADR-0008 rule 11, I4b step 8): a choice taken at frame 0 in a first block and one block late after,
 * the switch fade's raised cosine with gains summing to 1, the 50 ms rule, the masks they report (`DspNode.live`), a choice read in a
 * block's last call only (`ProcessContext.midBlock`), and the crossfader's equal power and its ramp over the engine's block whatever
 * the calls' sizes. What the engine does with the masks is `instrument/routing.test.ts`'s.
 */

const RATE = 48000
const BLOCK = 128
const FADE = Math.round(0.005 * RATE)
const HOLD = Math.round(HOLD_SECONDS * RATE)
const OUT = 1 << LIVE_INPUTS

/** The switch fade's gain at `level` of `total` frames: (1 − cos(π·level/total)) / 2 (`instrument/switch-fade.ts`'s `fadeGain`). */
const fadeGain = (level: number, total: number): number => (level <= 0 ? 0 : level >= total ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * (level / total)))

/** A node of `type` with its parameters at `values` (by id, the rest at their defaults), and its ports as blocks. */
const made = (type: string, values: Record<string, number> = {}) => {
  const definition = requireNodeDefinition(type)
  const node: DspNode = definition.create(defaultNodeSetup(definition, RATE))
  const params = definition.params
  const frame: ParamFrame = {
    values: Float64Array.from(params, (spec) => values[spec.id] ?? spec.default),
    buffers: params.map(() => null),
    latched: new Uint16Array(params.length),
  }
  const outputs = definition.outputs.map(() => [new Float32Array(BLOCK)])
  const set = (id: string, value: number): void => {
    ;(frame.values as Float64Array)[params.findIndex((spec) => spec.id === id)] = value
  }
  /** A parameter's per-frame values for the next call (a wire's), or null for none. */
  const route = (id: string, buffer: Float32Array | null): void => {
    ;(frame.buffers as Array<Float32Array | null>)[params.findIndex((spec) => spec.id === id)] = buffer
  }
  /**
   * One call of `frames` with these inputs (null: unwired): each output's frames, copied. `midBlock`: a segment of a block before its
   * last (`ProcessContext.midBlock`).
   */
  const block = (inputs: ReadonlyArray<Float32Array | null>, frames = BLOCK, midBlock = false): Float32Array[] => {
    node.process({ frames, hop: 1, midBlock, sampleRate: RATE, tempo: 120, samples: { get: () => undefined, loopOf: () => undefined } }, { inputs: inputs.map((input) => (input === null ? null : [input])), outputs, read: new Uint8Array(outputs.length).fill(1) }, frame)
    return outputs.map((views) => (views[0] as Float32Array).slice(0, frames))
  }
  return { node, set, route, block, live: () => node.live as number }
}

const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]|, in dBFS (the click measure, `docs/dev/verification.md`). */
const secondDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 2; i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return 20 * Math.log10(largest)
}

/** The crossfader's ramp at frame `k` of its 128: the raised cosine (1 − cos(π·k/128)) / 2. */
const rampAt = (k: number): number => 0.5 - 0.5 * Math.cos((Math.PI * k) / BLOCK)

/** A block of a constant. */
const flat = (value: number): Float32Array => new Float32Array(BLOCK).fill(value)
/** A block of noise, its own per seed. */
const noise = (seed: number, frames = BLOCK): Float32Array => {
  const rng = createRng(seed)
  return Float32Array.from({ length: frames }, () => rng.next() * 2 - 1)
}

describe('the audio selector', () => {
  it('takes its choice at frame 0 of its first block, at once, and reports that input and its output', () => {
    const selector = made('audioSelector', { index: 2 })
    const inputs = [flat(0.1), flat(0.2), flat(0.3), null, null, null, null, null]
    const [out] = selector.block(inputs)
    expect(Array.from(out as Float32Array).every((value) => value === Math.fround(0.3))).toBe(true)
    expect(selector.live()).toBe((1 << 2) | OUT)
  })

  it('a move is pending in the block it arrives in, every input live (the 50 ms rule); its fade starts a block later on the raised cosine, the gains summing to 1', () => {
    const selector = made('audioSelector', { index: 0 })
    const a = flat(0.25)
    const b = flat(-0.5)
    selector.block([a, b, null, null, null, null, null, null])
    selector.set('index', 1)
    const [arrival] = selector.block([a, b, null, null, null, null, null, null])
    expect(Array.from(arrival as Float32Array).every((value) => value === 0.25)).toBe(true)
    expect(selector.live()).toBe(0xff | OUT)
    const [fade] = selector.block([a, b, null, null, null, null, null, null])
    for (let i = 0; i < BLOCK; i++) {
      const gain = fadeGain(i + 1, FADE)
      expect(Math.abs((fade![i] as number) - (0.25 * (1 - gain) - 0.5 * gain)), `frame ${i}`).toBeLessThan(1e-7)
    }
    // Two copies of one signal pass at constant level through the fade.
    const twice = made('audioSelector', { index: 0 })
    const x = noise(3)
    twice.block([x, x, null, null, null, null, null, null])
    twice.set('index', 1)
    for (let k = 0; k < 4; k++) {
      const [out] = twice.block([x, x, null, null, null, null, null, null])
      for (let i = 0; i < BLOCK; i++) expect(Math.abs((out![i] as number) - (x[i] as number))).toBeLessThan(1e-7)
    }
  })

  it('reports only its choice once it has held for 50 ms; a move during a fade waits for the fade\'s end', () => {
    const selector = made('audioSelector', { index: 0, fade: 20 })
    const inputs = [flat(0.1), flat(0.2), flat(0.3), null, null, null, null, null]
    selector.block(inputs)
    selector.set('index', 1)
    selector.block(inputs)
    // Fading from 0 to 1 (20 ms, 960 frames: 7.5 blocks); 2 arrives in the fade's second block and waits.
    selector.block(inputs)
    selector.set('index', 2)
    let out = selector.block(inputs)[0] as Float32Array
    expect(out[BLOCK - 1]).toBeLessThan(0.2)
    for (let k = 0; k < 6; k++) out = selector.block(inputs)[0] as Float32Array
    // The fade to 1 has ended (its last block heard 1 alone at its end), then the fade to 2 starts.
    out = selector.block(inputs)[0] as Float32Array
    expect(Math.abs((out[0] as number) - 0.2)).toBeLessThan(1e-6)
    for (let k = 0; k < Math.ceil((HOLD + 960) / BLOCK) + 2; k++) out = selector.block(inputs)[0] as Float32Array
    expect(out[BLOCK - 1]).toBe(Math.fround(0.3))
    expect(selector.live()).toBe((1 << 2) | OUT)
  })

  it('a reset takes the next choice at once again; a fade of 0 switches at the next block\'s start', () => {
    const selector = made('audioSelector', { index: 0, fade: 0 })
    const inputs = [flat(0.1), flat(0.2), null, null, null, null, null, null]
    selector.block(inputs)
    selector.set('index', 1)
    expect((selector.block(inputs)[0] as Float32Array)[0]).toBe(Math.fround(0.1))
    expect((selector.block(inputs)[0] as Float32Array)[0]).toBe(Math.fround(0.2))
    selector.node.reset()
    selector.set('index', 0)
    expect((selector.block(inputs)[0] as Float32Array)[0]).toBe(Math.fround(0.1))
    expect(selector.live()).toBe(1 | OUT)
  })
})

describe('the audio router', () => {
  it('writes its input to the chosen output and silence to the others, reporting its input and that output', () => {
    const router = made('audioRouter', { index: 3 })
    const x = noise(1)
    const outs = router.block([x])
    outs.forEach((out, o) => expect(Array.from(out).every((value, i) => value === (o === 3 ? x[i] : 0)), `output ${o}`).toBe(true))
    expect(router.live()).toBe(1 | (1 << (LIVE_INPUTS + 3)))
  })

  it('a move: the old output still whole in the block it arrives in, then a crossfade between the two outputs, the gains summing to 1; the one it left cleared', () => {
    const router = made('audioRouter', { index: 0 })
    const x = flat(0.5)
    router.block([x])
    router.set('index', 1)
    let [o0, o1] = router.block([x]) as [Float32Array, Float32Array]
    expect(o0.every((value) => value === 0.5) && o1.every((value) => value === 0)).toBe(true)
    ;[o0, o1] = router.block([x]) as [Float32Array, Float32Array]
    for (let i = 0; i < BLOCK; i++) {
      const gain = fadeGain(i + 1, FADE)
      expect(Math.abs((o1[i] as number) - 0.5 * gain)).toBeLessThan(1e-7)
      expect(Math.abs((o0[i] as number) + (o1[i] as number) - 0.5)).toBeLessThan(1e-7)
    }
    for (let k = 0; k < 3; k++) [o0, o1] = router.block([x]) as [Float32Array, Float32Array]
    expect(o0.every((value) => value === 0)).toBe(true)
    expect(o1.every((value) => value === 0.5)).toBe(true)
  })
})

describe('the audio switch', () => {
  it('off: silence, and once that has held 50 ms it reports nothing; on: its input, both ports; the fade a block after the move', () => {
    const sw = made('audioSwitch', { on: 0 })
    const x = flat(0.5)
    const [off] = sw.block([x])
    expect(off!.every((value) => value === 0)).toBe(true)
    expect(sw.live()).toBe(0)
    sw.set('on', 1)
    expect(sw.block([x])[0]!.every((value) => value === 0)).toBe(true)
    expect(sw.live()).toBe(1 | OUT)
    const [up] = sw.block([x])
    for (let i = 0; i < BLOCK; i++) expect(Math.abs((up![i] as number) - 0.5 * fadeGain(i + 1, FADE))).toBeLessThan(1e-7)
    for (let k = 0; k < Math.ceil(HOLD / BLOCK) + 2; k++) sw.block([x])
    expect(sw.block([x])[0]!.every((value) => value === 0.5)).toBe(true)
    expect(sw.live()).toBe(1 | OUT)
    // Off again: on through the arrival block, down over the fade, then silence, and nothing live after 50 ms.
    sw.set('on', 0)
    expect(sw.block([x])[0]!.every((value) => value === 0.5)).toBe(true)
    for (let k = 0; k < Math.ceil(HOLD / BLOCK) + 2; k++) sw.block([x])
    expect(sw.block([x])[0]!.every((value) => value === 0)).toBe(true)
    expect(sw.live()).toBe(0)
  })
})

describe('a block split into segments (ADR-0005 "Blocks and events"): the choice is read in the block\'s last call only (I4b decision 2)', () => {
  /** A 110 Hz sine at −20 dBFS from frame `from` (I4a's click signal). */
  const sine = (from: number, frames: number): Float32Array => Float32Array.from({ length: frames }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 110 * (from + i)) / RATE))

  it('the selector and the switch: a move set before a segment that is not the block\'s last is read at the block\'s end, its fade from the next block', () => {
    for (const [type, id, from, to, inputs] of [
      ['audioSelector', 'index', 0, 1, [flat(0.25), flat(-0.5), null, null, null, null, null, null]],
      ['audioSwitch', 'on', 0, 1, [flat(0.5)]],
      ['audioSwitch', 'on', 1, 0, [flat(0.5)]],
    ] as const) {
      const node = made(type, { [id]: from })
      for (let k = 0; k < Math.ceil(HOLD / BLOCK) + 2; k++) node.block(inputs)
      const settled = node.block(inputs)[0] as Float32Array
      const live = node.live()
      node.set(id, to)
      // The block's first segment: nothing read, so nothing moves and the masks are as they were.
      const first = node.block(inputs, 64, true)[0] as Float32Array
      expect(sameBits(first, settled.subarray(0, 64)), `${type} ${from}→${to} first segment`).toBe(true)
      expect(node.live(), `${type} ${from}→${to}`).toBe(live)
      // Its last: still as it was, the move read at its end (pending; every port live by the 50 ms rule).
      const last = node.block(inputs, 64)[0] as Float32Array
      expect(sameBits(last, settled.subarray(64)), `${type} ${from}→${to} last segment`).toBe(true)
      expect(node.live(), `${type} ${from}→${to}`).toBe(type === 'audioSelector' ? 0xff | OUT : 1 | OUT)
      // The next block's first frame starts the fade.
      const fade = node.block(inputs)[0] as Float32Array
      const gain = fadeGain(1, FADE)
      const a = (inputs[0] as Float32Array)[0] as number
      const expected = type === 'audioSelector' ? 0.25 * (1 - gain) - 0.5 * gain : to === 1 ? a * gain : a * (1 - gain)
      expect(Math.abs((fade[0] as number) - expected), `${type} ${from}→${to} fade`).toBeLessThan(1e-7)
    }
  })

  it('the crossfader: a position set before a segment that is not the block\'s last is read at the block\'s end, heard from the next block', () => {
    const fader = made('crossfader', { position: 0 })
    const a = noise(7)
    const b = noise(8)
    fader.block([a, b])
    fader.set('position', 1)
    expect(Array.from(fader.block([a.subarray(0, 64), b.subarray(0, 64)], 64, true)[0]!)).toEqual(Array.from(a.subarray(0, 64)))
    expect(fader.live()).toBe(1 | OUT)
    expect(Array.from(fader.block([a.subarray(64), b.subarray(64)], 64)[0]!)).toEqual(Array.from(a.subarray(64)))
    expect(fader.live()).toBe(1 | 2 | OUT)
    const ramp = fader.block([a, b])[0]!
    const p = rampAt(1)
    expect(Math.abs((ramp[0] as number) - (a[0] as number) * Math.cos((Math.PI / 2) * p) - (b[0] as number) * Math.sin((Math.PI / 2) * p))).toBeLessThan(1e-6)
    expect(ramp[BLOCK - 1]).toBe(b[BLOCK - 1])
  })

  it('the crossfader: a move ramps over the engine\'s block (128 frames) on a raised cosine whatever the calls\' sizes, bit for bit at calls of 128, 37 and 1, under the bound', () => {
    // A square routed into the position, 0 → 1 → 0, its moves read at frames where calls of 128, 37 and 1 all end (4736 = 128 × 37).
    const frames = 4 * 4736
    const position = Float32Array.from({ length: frames }, (_, i) => (i >= 4735 && i < 3 * 4736 - 1 ? 1 : 0))
    const signal = sine(0, frames)
    const render = (call: number): Float32Array => {
      const fader = made('crossfader', { position: 0 })
      const out = new Float32Array(frames)
      for (let at = 0; at < frames; at += call) {
        const n = Math.min(call, frames - at)
        fader.route('position', position.subarray(at, at + n))
        out.set(fader.block([signal.subarray(at, at + n), null], n)[0] as Float32Array, at)
      }
      return out
    }
    const whole = render(BLOCK)
    // The ramp: from the call after the one that read the move, 128 frames of a raised cosine on A's equal-power gain, then B alone
    // (unwired: silence).
    for (const i of [0, 1, 64, 127]) {
      const gain = Math.cos((Math.PI / 2) * rampAt(i + 1))
      expect(Math.abs((whole[4736 + i] as number) - (signal[4736 + i] as number) * gain), `frame ${i} of the ramp`).toBeLessThan(1e-6)
    }
    expect(whole[4736 + BLOCK]).toBe(0)
    expect(whole[4735]).toBe(signal[4735])
    for (const call of [37, 1]) expect(sameBits(render(call), whole), `calls of ${call}`).toBe(true)
    expect(secondDifference(whole)).toBeLessThan(-60)
  })
})

describe('the crossfader: a whole jump has no click, wherever it falls on the signal and however the calls are cut', () => {
  /**
   * The 110 Hz sine at −20 dBFS into A (B unwired) through a crossfader whose position is routed from `position`, in calls of `call`
   * frames: the click measure of the output, in dBFS.
   */
  const clickOf = (position: Float32Array, call: number): number => {
    const definition = requireNodeDefinition('crossfader')
    const node = definition.create(defaultNodeSetup(definition, RATE))
    const frames = position.length
    const buffers: Array<Float32Array | null> = [null]
    const frame: ParamFrame = { values: Float64Array.of(position[0] as number), buffers, latched: new Uint16Array(1) }
    const view = new Float32Array(BLOCK)
    const out = new Float32Array(frames)
    const samples = { get: () => undefined, loopOf: () => undefined }
    for (let at = 0; at < frames; at += call) {
      const n = Math.min(call, frames - at)
      buffers[0] = position.subarray(at, at + n)
      const signal = Float32Array.from({ length: n }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 110 * (at + i)) / RATE))
      node.process({ frames: n, hop: 1, sampleRate: RATE, tempo: 120, samples }, { inputs: [[signal], null], outputs: [[view]], read: Uint8Array.of(1) }, frame)
      out.set(view.subarray(0, n), at)
    }
    return secondDifference(out)
  }
  /** The worst click over jumps at every fifth frame of a period of the sine (436 frames), so the ramp's ends meet every phase. */
  const worst = (from: number, to: number, call: number, back: number | null): number => {
    let largest = -Infinity
    for (let offset = 0; offset < 440; offset += 5) {
      const jump = 640 + offset
      const position = Float32Array.from({ length: 1600 }, (_, i) => (i >= jump && (back === null || i < jump + back) ? to : from))
      largest = Math.max(largest, clickOf(position, call))
    }
    return largest
  }

  it('0 → 1 and 1 → 0 on the 110 Hz sine at −20 dBFS: under the bound at its worst, at calls of 128, 37 and 1', () => {
    for (const call of [BLOCK, 37, 1]) {
      expect(worst(0, 1, call, null), `0 → 1, calls of ${call}`).toBeLessThan(-60)
      expect(worst(1, 0, call, null), `1 → 0, calls of ${call}`).toBeLessThan(-60)
    }
  })

  it('a move read while a ramp runs turns it round from where it is, carrying its slope: under the bound at its worst', () => {
    // Back again 40 or 90 frames later: calls of 37 and 1 read it before the first ramp has ended (calls of 128 may read both in one).
    for (const call of [BLOCK, 37, 1]) {
      for (const back of [40, 90]) {
        expect(worst(0, 1, call, back), `0 → 1 → 0 after ${back}, calls of ${call}`).toBeLessThan(-60)
        expect(worst(1, 0, call, back), `1 → 0 → 1 after ${back}, calls of ${call}`).toBeLessThan(-60)
      }
    }
  })
})

describe('the crossfader under a stepped modulation: a ramp that carries its slope may pass an end', () => {
  /** A sample and hold: a new value in 0 to 1 every 120 frames, from seed 9, for `frames` frames. */
  const steps = (frames: number): Float32Array => {
    const rng = createRng(9)
    const values = Float32Array.from({ length: Math.ceil(frames / 120) }, () => rng.next())
    return Float32Array.from({ length: frames }, (_, i) => values[Math.floor(i / 120)] as number)
  }
  /**
   * A crossfader driven by `position` in calls of `call`, A and B fed `a(i)` and `b(i)`: its output, and the position it heard at each
   * call's last frame (its state, read to know a ramp passed an end).
   */
  const driven = (position: Float32Array, call: number, a: (i: number) => number, b: (i: number) => number): { readonly out: Float32Array; readonly heard: Float64Array } => {
    const definition = requireNodeDefinition('crossfader')
    const node = definition.create(defaultNodeSetup(definition, RATE))
    const state = node as unknown as { readonly at: Float64Array }
    const buffers: Array<Float32Array | null> = [null]
    const frame: ParamFrame = { values: Float64Array.of(position[0] as number), buffers, latched: new Uint16Array(1) }
    const view = new Float32Array(BLOCK)
    const out = new Float32Array(position.length)
    const heard = new Float64Array(Math.ceil(position.length / call))
    const samples = { get: () => undefined, loopOf: () => undefined }
    for (let at = 0, k = 0; at < position.length; at += call, k++) {
      const n = Math.min(call, position.length - at)
      buffers[0] = position.subarray(at, at + n)
      const inA = Float32Array.from({ length: n }, (_, i) => a(at + i))
      const inB = Float32Array.from({ length: n }, (_, i) => b(at + i))
      node.process({ frames: n, hop: 1, sampleRate: RATE, tempo: 120, samples }, { inputs: [[inA], [inB]], outputs: [[view]], read: Uint8Array.of(1) }, frame)
      out.set(view.subarray(0, n), at)
      heard[k] = state.at[0] as number
    }
    return { out, heard }
  }

  it('a sample and hold at calls of 37: a call that ends below 0 is no first block (nothing starts again from the position read); under the bound', () => {
    // Two 110 Hz sines at −20 dBFS in quadrature, so equal power keeps the level wherever the position is: what moves is the gains.
    const w = (2 * Math.PI * 110) / RATE
    const { out, heard } = driven(steps(RATE), 37, (i) => 0.1 * Math.sin(w * i), (i) => 0.1 * Math.cos(w * i))
    // The case is met: some calls end with the position heard below 0.
    expect(heard.some((h) => h < 0)).toBe(true)
    expect(secondDifference(out)).toBeLessThan(-60)
  })

  it('past an end the gains are the same sines, not held at the end: the output is cos and sin of the position heard', () => {
    // Calls of 37, the position heard known at each call's last frame; A alone at 1 gives A's gain there, B alone at 1 gives B's.
    const position = steps(RATE)
    const ga = driven(position, 37, () => 1, () => 0)
    const gb = driven(position, 37, () => 0, () => 1)
    // The case is met: ramps pass both ends.
    expect(ga.heard.some((h) => h < 0) && ga.heard.some((h) => h > 1)).toBe(true)
    let largest = 0
    for (let k = 0; k < ga.heard.length; k++) {
      const i = Math.min(37 * k + 36, position.length - 1)
      const h = ga.heard[k] as number
      largest = Math.max(largest, Math.abs((ga.out[i] as number) - Math.cos((Math.PI / 2) * h)), Math.abs((gb.out[i] as number) - Math.sin((Math.PI / 2) * h)))
    }
    expect(largest).toBeLessThan(1e-6)
  })
})

describe('the crossfader: equal power', () => {
  const powerDb = (x: Float32Array): number => 10 * Math.log10(x.reduce((sum, v) => sum + v * v, 0) / x.length)

  it('−3 dB on each input at 0.5, 0 dB at the ends; two uncorrelated inputs keep their power at every position', () => {
    const frames = BLOCK
    const blocks = 64
    /** The output's power against its wired inputs' (their mean, for two), in dB. */
    const level = (position: number, aOn: boolean, bOn: boolean): number => {
      const fader = made('crossfader', { position })
      const out = new Float32Array(frames * blocks)
      const left = new Float32Array(frames * blocks)
      const right = new Float32Array(frames * blocks)
      for (let k = 0; k < blocks; k++) {
        const a = noise(10 + k)
        const b = noise(1000 + k)
        const [o] = fader.block([aOn ? a : null, bOn ? b : null])
        out.set(o as Float32Array, k * frames)
        left.set(a, k * frames)
        right.set(b, k * frames)
      }
      const power = (x: Float32Array): number => 10 ** (powerDb(x) / 10)
      const reference = aOn && bOn ? (power(left) + power(right)) / 2 : power(aOn ? left : right)
      return powerDb(out) - 10 * Math.log10(reference)
    }
    expect(level(0.5, true, false)).toBeCloseTo(-3.0103, 3)
    expect(level(0.5, false, true)).toBeCloseTo(-3.0103, 3)
    expect(level(0, true, false)).toBeCloseTo(0, 6)
    expect(level(1, false, true)).toBeCloseTo(0, 6)
    for (const position of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) expect(Math.abs(level(position, true, true)), `${position}`).toBeLessThan(0.15)
    // The gains themselves: B's sin(π·p/2), A's its mirror, from the table within 1e-7.
    for (const p of [0, 0.2, 0.5, 0.7, 1]) {
      const u = p * GAIN_STEPS
      const j = Math.floor(u)
      const gain = (QUARTER_SINE[j] as number) + ((QUARTER_SINE[Math.min(j + 1, GAIN_STEPS + 1)] as number) - (QUARTER_SINE[j] as number)) * (u - j)
      expect(Math.abs(gain - Math.sin((Math.PI / 2) * p))).toBeLessThan(1e-7)
    }
    expect(RAISED_COSINE[GAIN_STEPS]).toBe(1)
    expect(QUARTER_SINE[GAIN_STEPS / 2]).toBe(Math.sin(Math.PI / 4))
  })

  it('exactly A at 0 and exactly B at 1; a move is heard a block later, ramping from where the last block ended; it reports only what its positions need', () => {
    const fader = made('crossfader', { position: 0 })
    const a = noise(5)
    const b = noise(6)
    expect(Array.from(fader.block([a, b])[0]!)).toEqual(Array.from(a))
    expect(fader.live()).toBe(1 | OUT)
    fader.set('position', 1)
    // The block the move is read in: still A alone; both inputs live.
    expect(Array.from(fader.block([a, b])[0]!)).toEqual(Array.from(a))
    expect(fader.live()).toBe(1 | 2 | OUT)
    // The next ramps from 0 to 1 across the block, ending on B alone.
    const ramp = fader.block([a, b])[0]!
    expect(ramp[BLOCK - 1]).toBe(b[BLOCK - 1])
    const p = rampAt(1)
    expect(Math.abs((ramp[0] as number) - (a[0] as number) * Math.cos((Math.PI / 2) * p) - (b[0] as number) * Math.sin((Math.PI / 2) * p))).toBeLessThan(1e-6)
    for (let k = 0; k < Math.ceil(HOLD / BLOCK) + 2; k++) fader.block([a, b])
    expect(Array.from(fader.block([a, b])[0]!)).toEqual(Array.from(b))
    expect(fader.live()).toBe(2 | OUT)
  })
})
