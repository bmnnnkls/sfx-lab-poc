import { describe, expect, it } from 'vitest'
import {
  balanceGains, balanceLeft, balanceRight, channelOrder, channelsOf, downmixInto, downmixMatrix, layoutOf, placeGains, placeLeft, placeRight,
  type Layout,
} from './layout'

const H = Math.SQRT1_2
const SPEAKERS = ['mono', 'stereo', 'quad', '5.1', '7.1', '7.1.4'] as const

/** The matrix as rows, one per output channel. */
const rowsOf = (from: Layout, to: Layout): number[][] => {
  const m = downmixMatrix(from, to)
  return Array.from({ length: m.outChannels }, (_, o) => Array.from(m.coefficients.subarray(o * m.inChannels, (o + 1) * m.inChannels)))
}

const near = (actual: number[][], expected: number[][]): void => {
  expect(actual.length).toBe(expected.length)
  actual.forEach((row, o) => row.forEach((value, c) => expect(value, `row ${o} column ${c}`).toBeCloseTo((expected[o] as number[])[c] as number, 12)))
}

// Web Audio, https://www.w3.org/TR/webaudio/ section 4.5 "Down Mixing Speaker Layouts" (columns L R C LFE SL SR for 5.1).
describe('the downmix table against Web Audio', () => {
  it('2 to 1: 0.5 * (L + R)', () => near(rowsOf('stereo', 'mono'), [[0.5, 0.5]]))
  it('4 to 1: 0.25 * (L + R + SL + SR)', () => near(rowsOf('quad', 'mono'), [[0.25, 0.25, 0.25, 0.25]]))
  it('5.1 to 1: sqrt(0.5) * (L + R) + C + 0.5 * (SL + SR)', () => near(rowsOf('5.1', 'mono'), [[H, H, 1, 0, 0.5, 0.5]]))
  it('4 to 2', () => near(rowsOf('quad', 'stereo'), [[0.5, 0, 0.5, 0], [0, 0.5, 0, 0.5]]))
  it('5.1 to 2: L + sqrt(0.5) * (C + SL)', () => near(rowsOf('5.1', 'stereo'), [[1, 0, H, 0, H, 0], [0, 1, H, 0, 0, H]]))
  it('5.1 to 4: L + sqrt(0.5) * C, SL, SR', () =>
    near(rowsOf('5.1', 'quad'), [[1, 0, H, 0, 0, 0], [0, 1, H, 0, 0, 0], [0, 0, 0, 0, 1, 0], [0, 0, 0, 0, 0, 1]]))

  it('7.1 is folded to 5.1 (SBL into SL, SBR into SR at sqrt(0.5)) and then the 5.1 row', () => {
    near(rowsOf('7.1', '5.1'), [
      [1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 0, 0, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 0],
      [0, 0, 0, 0, 1, 0, H, 0], [0, 0, 0, 0, 0, 1, 0, H],
    ])
    near(rowsOf('7.1', 'mono'), [[H, H, 1, 0, 0.5, 0.5, 0.5 * H, 0.5 * H]])
    near(rowsOf('7.1', 'stereo'), [[1, 0, H, 0, H, 0, H * H, 0], [0, 1, H, 0, 0, H, 0, H * H]])
    near(rowsOf('7.1', 'quad'), [[1, 0, H, 0, 0, 0, 0, 0], [0, 1, H, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, H, 0], [0, 0, 0, 0, 0, 1, 0, H]])
  })

  it('7.1.4 to 7.1 is the height fold alone, so a height-only source survives', () => {
    const fold = rowsOf('7.1.4', '7.1')
    expect(fold).toHaveLength(8)
    near(fold, [
      [1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0, 0], [0, 1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0], [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, H, 0], [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, H],
    ])
  })

  it('mono into a wider layout is heard in every channel (ADR-0006 rule 3)', () => {
    near(rowsOf('mono', 'stereo'), [[1], [1]])
    near(rowsOf('mono', '5.1'), [[1], [1], [1], [1], [1], [1]])
    near(rowsOf('mono', { discrete: 3 }), [[1], [1], [1]])
    near(rowsOf('mono', 'mono'), [[1]])
  })

  it('7.1.4 folds each height into its floor pair at sqrt(0.5) and then the 7.1 row', () => {
    near(rowsOf('7.1.4', 'mono'), [[H, H, 1, 0, 0.5, 0.5, 0.5 * H, 0.5 * H, H * H, H * H, 0.5 * H * H, 0.5 * H * H]])
    near(rowsOf('7.1.4', 'stereo'), [
      [1, 0, H, 0, H, 0, H * H, 0, H, 0, H * H * H, 0],
      [0, 1, H, 0, 0, H, 0, H * H, 0, H, 0, H * H * H],
    ])
    near(rowsOf('7.1.4', 'quad'), [
      [1, 0, H, 0, 0, 0, 0, 0, H, 0, 0, 0],
      [0, 1, H, 0, 0, 0, 0, 0, 0, H, 0, 0],
      [0, 0, 0, 0, 1, 0, H, 0, 0, 0, H * H, 0],
      [0, 0, 0, 0, 0, 1, 0, H, 0, 0, 0, H * H],
    ])
    near(rowsOf('7.1.4', '5.1'), [
      [1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0, 0],
      [0, 1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0],
      [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 1, 0, H, 0, 0, 0, H * H, 0],
      [0, 0, 0, 0, 0, 1, 0, H, 0, 0, 0, H * H],
    ])
  })
})

describe('the downmix table keeps a full-scale signal within its documented gain', () => {
  // The worst case of an output channel is the sum of |coefficient|; each row's documented value per output channel.
  const WORST: [Layout, Layout, number[]][] = [
    ['stereo', 'mono', [1]],
    ['quad', 'mono', [1]],
    ['quad', 'stereo', [1, 1]],
    ['5.1', 'mono', [2 * H + 2]],
    ['5.1', 'stereo', [1 + 2 * H, 1 + 2 * H]],
    ['5.1', 'quad', [1 + H, 1 + H, 1, 1]],
    ['7.1', 'mono', [2 * H + 2 + H]],
    ['7.1', 'stereo', [1 + 2 * H + H * H, 1 + 2 * H + H * H]],
    ['7.1', 'quad', [1 + H, 1 + H, 1 + H, 1 + H]],
    ['7.1', '5.1', [1, 1, 1, 1, 1 + H, 1 + H]],
    ['7.1.4', '7.1', [1 + H, 1 + H, 1, 1, 1, 1, 1 + H, 1 + H]],
    ['7.1.4', 'mono', [2 + 3 * H + 3 * H * H]],
    ['7.1.4', 'stereo', [1 + 2 * H + H * H + H + H * H * H, 1 + 2 * H + H * H + H + H * H * H]],
    ['7.1.4', 'quad', [1 + 2 * H, 1 + 2 * H, 1 + H + H * H, 1 + H + H * H]],
    ['7.1.4', '5.1', [1 + H, 1 + H, 1, 1, 1 + H + H * H, 1 + H + H * H]],
  ]
  for (const [from, to, worst] of WORST) {
    it(`${String(from)} to ${String(to)}`, () => {
      const m = downmixMatrix(from, to)
      expect(m.outChannels).toBe(worst.length)
      for (let o = 0; o < m.outChannels; o++) {
        // Every input at 1, signs chosen to add up: the output reaches the documented worst case and no more.
        const inputs = Array.from({ length: m.inChannels }, (_, c) => new Float32Array([(m.coefficients[o * m.inChannels + c] as number) < 0 ? -1 : 1, -1]))
        const outputs = Array.from({ length: m.outChannels }, () => new Float32Array(2))
        downmixInto(m, inputs, outputs, 2)
        const sum = Array.from(m.coefficients.subarray(o * m.inChannels, (o + 1) * m.inChannels)).reduce((a, b) => a + Math.abs(b), 0)
        expect(sum).toBeCloseTo(worst[o] as number, 12)
        expect((outputs[o] as Float32Array)[0]).toBeCloseTo(worst[o] as number, 6)
        expect((outputs[o] as Float32Array)[1]).toBeCloseTo(-(worst[o] as number), 6)
        // No sign pattern goes above it.
        for (let mask = 0; mask < 1 << Math.min(m.inChannels, 12); mask++) {
          let acc = 0
          for (let c = 0; c < m.inChannels; c++) acc += (m.coefficients[o * m.inChannels + c] as number) * (mask >> c & 1 ? -1 : 1)
          expect(Math.abs(acc)).toBeLessThanOrEqual((worst[o] as number) + 1e-12)
        }
      }
    })
  }

  it('the stereo and quad downmixes to mono and stereo never exceed full scale, read from the matrix', () => {
    for (const [from, to] of [['stereo', 'mono'], ['quad', 'mono'], ['quad', 'stereo']] as const) {
      for (const row of rowsOf(from, to)) expect(row.reduce((a, b) => a + Math.abs(b), 0)).toBeLessThanOrEqual(1 + 1e-12)
    }
  })
})

describe('downmixInto', () => {
  it('stereo to mono is (L + R) * 0.5, byte for byte', () => {
    const frames = 4096
    let seed = 12345
    const next = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1
    const left = new Float32Array(frames).map(() => next())
    const right = new Float32Array(frames).map(() => next() * 1e3)
    const expected = new Float32Array(frames)
    for (let i = 0; i < frames; i++) expected[i] = ((left[i] as number) + (right[i] as number)) * 0.5
    const out = new Float32Array(frames)
    downmixInto(downmixMatrix('stereo', 'mono'), [left, right], [out], frames)
    expect(Buffer.from(out.buffer)).toEqual(Buffer.from(expected.buffer))
  })

  it('a channel the table drops never reaches the outputs, even as Infinity or NaN', () => {
    const block = (value: number): Float32Array => new Float32Array([value, value])
    const outs = (): Float32Array[] => [new Float32Array(2), new Float32Array(2)]
    const lfe = outs()
    downmixInto(downmixMatrix('5.1', 'stereo'), [block(0.5), block(0.25), block(0), block(Infinity), block(0), block(0)], lfe, 2)
    expect(Array.from(lfe[0] as Float32Array)).toEqual([0.5, 0.5])
    expect(Array.from(lfe[1] as Float32Array)).toEqual([0.25, 0.25])
    const dropped = outs()
    downmixInto(downmixMatrix({ discrete: 3 }, 'stereo'), [block(1), block(2), block(NaN)], dropped, 2)
    expect(Array.from(dropped[0] as Float32Array)).toEqual([1, 1])
    expect(Array.from(dropped[1] as Float32Array)).toEqual([2, 2])
  })

  it('too few channels is a RangeError before anything is written', () => {
    const out = new Float32Array([7, 7])
    expect(() => downmixInto(downmixMatrix('5.1', 'stereo'), [new Float32Array(2)], [out, new Float32Array(2)], 2)).toThrow(RangeError)
    expect(() => downmixInto(downmixMatrix('stereo', 'mono'), [new Float32Array(2), new Float32Array(2)], [], 2)).toThrow(RangeError)
    expect(Array.from(out)).toEqual([7, 7])
  })

  it('the generic path gives the same bytes for stereo to mono as the average', () => {
    const left = new Float32Array([0.1, -0.7, 1e-8, 3]), right = new Float32Array([0.3, 0.2, 5, -3.3])
    const generic = { ...downmixMatrix('stereo', 'mono'), average: false }
    const a = new Float32Array(4), b = new Float32Array(4)
    downmixInto(generic, [left, right], [a], 4)
    downmixInto(downmixMatrix('stereo', 'mono'), [left, right], [b], 4)
    expect(Buffer.from(a.buffer)).toEqual(Buffer.from(b.buffer))
  })

  it('pairs off the table follow the discrete rule: the first channels copied, the rest dropped or zeroed', () => {
    near(rowsOf('stereo', 'quad'), [[1, 0], [0, 1], [0, 0], [0, 0]])
    near(rowsOf('stereo', 'stereo'), [[1, 0], [0, 1]])
    near(rowsOf('stereo', '5.1'), [[1, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0, 0]])
    near(rowsOf({ discrete: 3 }, 'stereo'), [[1, 0, 0], [0, 1, 0]])
    near(rowsOf({ ambix: 1 }, 'mono'), [[1, 0, 0, 0]])
    const m = downmixMatrix({ discrete: 3 }, 'stereo')
    const out = [new Float32Array(1), new Float32Array(1)]
    downmixInto(m, [new Float32Array([1]), new Float32Array([2]), new Float32Array([3])], out, 1)
    expect([out[0]?.[0], out[1]?.[0]]).toEqual([1, 2])
  })
})

describe('the pan curve', () => {
  const sweep: number[] = [-1, 1, 0, -0, 1e-12, -1e-12, 1e-6, -1e-6, 0.5, -0.5]
  for (let i = 0; i <= 2000; i++) sweep.push(-1 + (i * 2) / 2000)

  it('placeGains is the Pan node, bit for bit', () => {
    const out = new Float64Array(2)
    for (const pan of sweep) {
      placeGains(pan, out)
      expect(Object.is(out[0], Math.cos(((pan + 1) * Math.PI) / 4))).toBe(true)
      expect(Object.is(out[1], Math.sin(((pan + 1) * Math.PI) / 4))).toBe(true)
      expect(placeLeft(pan)).toBe(out[0])
      expect(placeRight(pan)).toBe(out[1])
    }
  })

  it('balanceGains is the strip, bit for bit, and exactly 1 at pan 0', () => {
    const out = new Float64Array(2)
    for (const pan of sweep) {
      const angle = ((pan + 1) * Math.PI) / 4
      balanceGains(pan, out)
      expect(Object.is(out[0], pan === 0 ? 1 : Math.SQRT2 * Math.cos(angle))).toBe(true)
      expect(Object.is(out[1], pan === 0 ? 1 : Math.SQRT2 * Math.sin(angle))).toBe(true)
      expect(balanceLeft(pan)).toBe(out[0])
      expect(balanceRight(pan)).toBe(out[1])
    }
    balanceGains(0, out)
    expect([out[0], out[1]]).toEqual([1, 1])
  })

  it('places at constant power, -3 dB per side at centre', () => {
    for (const pan of sweep) expect(placeLeft(pan) ** 2 + placeRight(pan) ** 2).toBeCloseTo(1, 12)
    expect(placeLeft(0)).toBeCloseTo(H, 12)
  })
})

describe('layouts', () => {
  it('channelsOf', () => {
    expect(SPEAKERS.map((l) => channelsOf(l))).toEqual([1, 2, 4, 6, 8, 12])
    expect([0, 1, 2, 3].map((order) => channelsOf({ ambix: order }))).toEqual([1, 4, 9, 16])
    for (let n = 1; n <= 16; n++) expect(channelsOf({ discrete: n })).toBe(n)
  })

  it('nothing above 16 channels (or below 1) is accepted: a RangeError', () => {
    expect(() => channelsOf({ ambix: 4 })).toThrow(RangeError)
    expect(() => channelsOf({ ambix: -1 })).toThrow(RangeError)
    expect(() => channelsOf({ discrete: 17 })).toThrow(RangeError)
    expect(() => channelsOf({ discrete: 0 })).toThrow(RangeError)
    expect(() => channelsOf({ discrete: 2.5 })).toThrow(RangeError)
    expect(() => layoutOf(17)).toThrow(RangeError)
    expect(() => channelsOf('7.2' as Layout)).toThrow(RangeError)
    expect(() => channelOrder('toString' as Layout)).toThrow(RangeError)
  })

  it('channelOrder has channelsOf names and the internal order', () => {
    const all: Layout[] = [...SPEAKERS, ...[0, 1, 2, 3].map((ambix) => ({ ambix })), ...Array.from({ length: 16 }, (_, i) => ({ discrete: i + 1 }))]
    for (const layout of all) expect(channelOrder(layout)).toHaveLength(channelsOf(layout))
    expect(channelOrder('stereo')).toEqual(['L', 'R'])
    expect(channelOrder('quad')).toEqual(['L', 'R', 'SL', 'SR'])
    expect(channelOrder('5.1')).toEqual(['L', 'R', 'C', 'LFE', 'SL', 'SR'])
    expect(channelOrder('7.1')).toEqual(['L', 'R', 'C', 'LFE', 'SL', 'SR', 'SBL', 'SBR'])
    expect(channelOrder('7.1.4').slice(8)).toEqual(['TFL', 'TFR', 'TBL', 'TBR'])
    expect(channelOrder({ ambix: 1 })).toEqual(['ACN0', 'ACN1', 'ACN2', 'ACN3'])
  })

  it('layoutOf: mono, stereo, then discrete (four is not quad)', () => {
    expect(layoutOf(1)).toBe('mono')
    expect(layoutOf(2)).toBe('stereo')
    expect(layoutOf(3)).toEqual({ discrete: 3 })
    expect(layoutOf(4)).toEqual({ discrete: 4 })
    expect(layoutOf(16)).toEqual({ discrete: 16 })
  })
})
