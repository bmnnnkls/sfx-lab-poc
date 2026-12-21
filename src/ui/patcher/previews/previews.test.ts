import { FILTER_MODES, filterResponseDb, probeOf, requireNodeDefinition } from '@core'
import { SampleBank } from '@core'
import { describe, expect, it } from 'vitest'
import { curveFraction, envelopePreview, releaseSeconds } from './envelope'
import { BOTTOM_DB, TOP_DB, filterPreview } from './filter'
import { hasPreview, nodePreview } from './index'
import { lfoPreview } from './lfo'
import { gainPreview, panPreview, widthPreview } from './level'
import { cyclesForFrequency, oscillatorPreview } from './oscillator'
import { audioRouterPreview, audioSelectorPreview, audioSwitchPreview, crossfaderPreview } from './routing'
import { delayPreview, reverbPreview } from './space'
import { type Point, type Preview, PREVIEW_HEIGHT, PREVIEW_WIDTH } from './types'
import { wavePoints } from './waves'

const lines = (preview: Preview, tone: 'main' | 'dim' = 'main') =>
  preview.shapes.flatMap((shape) => (shape.kind === 'line' && shape.tone === tone ? [shape.points] : []))
const main = (preview: Preview): readonly Point[] => lines(preview)[0]!
const inside = (preview: Preview) =>
  preview.shapes.every((shape) => {
    const points: readonly Point[] =
      shape.kind === 'line' || shape.kind === 'area' ? shape.points : shape.kind === 'dot' ? [[shape.x, shape.y]] : [[shape.x, shape.y], [shape.x + shape.width, shape.y + shape.height]]
    return points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && x >= -0.01 && x <= PREVIEW_WIDTH + 0.01 && y >= -0.01 && y <= PREVIEW_HEIGHT + 0.01)
  })
/** How many times a polyline crosses the middle going upward. */
const risingCrossings = (points: readonly Point[]) => points.slice(1).filter((p, i) => points[i]![1] > PREVIEW_HEIGHT / 2 && p[1] <= PREVIEW_HEIGHT / 2).length

describe('the oscillator', () => {
  /** The pitch (a note number) that sounds at `hz`. */
  const pitchOf = (hz: number) => 69 + 12 * Math.log2(hz / 440)

  it('draws more cycles for a higher pitch, between one and eight', () => {
    const cycles = (frequency: number) => risingCrossings(main(oscillatorPreview({ waveform: 0, pitch: pitchOf(frequency) })))
    expect(cycles(20)).toBeLessThanOrEqual(1)
    expect(cycles(220)).toBeGreaterThan(cycles(60))
    expect(cycles(4000)).toBeGreaterThan(cycles(220))
    expect(cyclesForFrequency(20)).toBe(1)
    expect(cyclesForFrequency(1e6)).toBe(8)
  })

  it('follows detune: an octave up (1200 ct) has more cycles than none', () => {
    expect(cyclesForFrequency(220 * 2)).toBeGreaterThan(cyclesForFrequency(220))
    const flat = risingCrossings(main(oscillatorPreview({ pitch: 69, detune: 0 })))
    const sharp = risingCrossings(main(oscillatorPreview({ pitch: 69, detune: 1200 })))
    expect(sharp).toBeGreaterThanOrEqual(flat)
  })

  it('draws each wave: a square only has two heights, a sine has many, a saw ramps', () => {
    const heights = (waveform: number) => new Set(main(oscillatorPreview({ waveform, pitch: 57 })).map(([, y]) => y))
    expect(heights(2).size).toBe(2)
    expect(heights(0).size).toBeGreaterThan(10)
    const saw = main(oscillatorPreview({ waveform: 1, pitch: pitchOf(20) }))
    expect(saw[0]![1]).toBeGreaterThan(saw[Math.floor(saw.length / 2) - 2]![1]) // starts low (large y) and rises
  })

  it('stays inside its box for any value, and survives numbers out of range', () => {
    for (const pitch of [-500, -5, 0, pitchOf(20), 135, 1e9, Number.NaN]) {
      for (const waveform of [-1, 0, 1, 2, 3, 9]) expect(inside(oscillatorPreview({ waveform, pitch })), `${waveform} ${pitch}`).toBe(true)
    }
  })
})

/** The node's response at rest for a Q, as the old tests asked it: res = 1 − 0.5 / Q. */
const responseDb = (mode: number, cutoff: number, q: number, hz: number) => filterResponseDb(mode, cutoff, 1 - 0.5 / q, 0, 0, 48000, hz)

describe('the filter', () => {
  it('a lowpass passes the lows and cuts the highs, and is 3 dB down at the cutoff (Q 0.707)', () => {
    expect(responseDb(0, 2000, 0.707, 100)).toBeGreaterThan(-0.5)
    expect(responseDb(0, 2000, 0.707, 16000)).toBeLessThan(-30)
    expect(responseDb(0, 2000, 0.707, 2000)).toBeCloseTo(-3, 0)
  })

  it('a highpass is the other way round, and a bandpass peaks at the cutoff', () => {
    expect(responseDb(1, 2000, 0.707, 100)).toBeLessThan(-30)
    expect(responseDb(1, 2000, 0.707, 16000)).toBeGreaterThan(-0.5)
    expect(responseDb(2, 2000, 5, 2000)).toBeGreaterThan(responseDb(2, 2000, 5, 200))
    expect(responseDb(2, 2000, 5, 2000)).toBeGreaterThan(responseDb(2, 2000, 5, 20000))
  })

  it('resonance makes a peak at the cutoff', () => {
    expect(responseDb(0, 2000, 10, 2000)).toBeGreaterThan(15)
    expect(responseDb(0, 2000, 0.707, 2000)).toBeLessThan(0)
  })

  it('the curve falls where the cutoff says, and moves with it', () => {
    const edge = (cutoff: number) => {
      const points = main(filterPreview({ mode: 0, cutoff, res: 0.3 }))
      const half = (points[0]![1] + points.at(-1)![1]) / 2
      return points.findIndex(([, y]) => y > half)
    }
    expect(edge(200)).toBeLessThan(edge(2000))
    expect(edge(2000)).toBeLessThan(edge(10000))
  })

  it('draws a dim 0 dB line and keeps the curve inside the box, whatever the numbers', () => {
    const preview = filterPreview({ mode: 0, cutoff: 2000, res: 0.975 })
    expect(lines(preview, 'dim')).toHaveLength(1)
    expect(TOP_DB).toBeGreaterThan(0)
    expect(BOTTOM_DB).toBeLessThan(0)
    for (const res of [0, 0.3, 0.99, 1, 20, 1e9, -1, Number.NaN]) for (const mode of [0, 1, 2, 7]) expect(inside(filterPreview({ mode, cutoff: 1e6, res })), `${mode} ${res}`).toBe(true)
  })
})

describe('the envelope', () => {
  const shape = (values: Record<string, number>) => {
    const area = envelopePreview(values).shapes.find((s) => s.kind === 'area')
    return area && area.kind === 'area' ? area.points : []
  }

  it('rises to full, falls to the sustain level, holds, and falls to nothing', () => {
    const [start, peak, decayed, held, end] = shape({ attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3 })
    expect(start![1]).toBeGreaterThan(peak![1]) // y is down: the peak is higher up
    expect(decayed![1]).toBeGreaterThan(peak![1])
    expect(decayed![1]).toBe(held![1])
    expect(end![1]).toBe(start![1])
    const bottom = PREVIEW_HEIGHT - 3
    const top = 3
    expect(peak![1]).toBe(top)
    expect(decayed![1]).toBeCloseTo((top + bottom) / 2, 1)
  })

  it('a longer attack, decay or release takes more width, in that order of segments', () => {
    const width = (values: Record<string, number>, from: number, to: number) => shape(values)[to]![0] - shape(values)[from]![0]
    const base = { attack: 0.01, decay: 0.15, sustain: 0.6, release: 0.25 }
    expect(width({ ...base, attack: 2 }, 0, 1)).toBeGreaterThan(width(base, 0, 1))
    expect(width({ ...base, decay: 2 }, 1, 2)).toBeGreaterThan(width(base, 1, 2))
    expect(width({ ...base, release: 4 }, 3, 4)).toBeGreaterThan(width(base, 3, 4))
  })

  it('sustain 1 is flat at the top and sustain 0 falls to the bottom; the shape spans the picture', () => {
    expect(shape({ sustain: 1 })[2]![1]).toBe(shape({ sustain: 1 })[1]![1])
    expect(shape({ sustain: 0 })[2]![1]).toBe(shape({ sustain: 0 })[0]![1])
    expect(shape({})[0]![0]).toBeLessThan(5)
    expect(shape({}).at(-1)![0]).toBeGreaterThan(PREVIEW_WIDTH - 5)
  })

  it('stays inside its box for extreme times', () => {
    for (const attack of [0, 0.001, 4, 1e9]) expect(inside(envelopePreview({ attack, decay: 4, release: 6, sustain: 2 }))).toBe(true)
  })
})

describe('the LFO', () => {
  it('is as tall as its depth, around a dim zero line', () => {
    const swing = (depth: number) => {
      const ys = main(lfoPreview({ shape: 0, rate: 2, depth })).map(([, y]) => y)
      return Math.max(...ys) - Math.min(...ys)
    }
    expect(swing(1)).toBeGreaterThan(swing(0.5) * 1.8)
    expect(swing(0)).toBe(0)
    expect(lines(lfoPreview({}), 'dim')).toHaveLength(1)
  })

  it('shows more cycles at a faster rate, and random holds a value per cycle', () => {
    const cycles = (rate: number) => risingCrossings(main(lfoPreview({ shape: 0, rate, depth: 1 })))
    expect(cycles(30)).toBeGreaterThan(cycles(0.05))
    const random = main(lfoPreview({ shape: 4, rate: 2, depth: 1 }))
    expect(new Set(random.map(([, y]) => y)).size).toBeLessThan(10)
  })

  it('stays inside its box', () => {
    for (const shape of [0, 1, 2, 3, 4, 9]) for (const rate of [0, 0.05, 30, 1e6]) expect(inside(lfoPreview({ shape, rate, depth: 7 }))).toBe(true)
  })
})

describe('level, pan and width', () => {
  const rects = (preview: Preview) => preview.shapes.flatMap((shape) => (shape.kind === 'rect' ? [shape] : []))
  const dots = (preview: Preview) => preview.shapes.flatMap((shape) => (shape.kind === 'dot' ? [shape] : []))

  it('gain fills a bar in proportion, half way at unity', () => {
    const fill = (gain: number) => rects(gainPreview({ gain })).find((rect) => rect.filled)!.width
    const track = rects(gainPreview({ gain: 1 })).find((rect) => !rect.filled)!.width
    expect(fill(0)).toBe(0)
    expect(fill(1)).toBeCloseTo(track / 2, 1)
    expect(fill(2)).toBeCloseTo(track, 1)
    expect(fill(99)).toBeCloseTo(track, 1)
  })

  it('pan puts a dot left, centre or right', () => {
    const at = (pan: number) => dots(panPreview({ pan }))[0]!.x
    expect(at(-1)).toBeLessThan(at(0))
    expect(at(0)).toBeLessThan(at(1))
    expect(at(0)).toBeCloseTo(PREVIEW_WIDTH / 2, 1)
  })

  it('width spreads two dots from the centre: none at 0, as far as the picture allows at 2', () => {
    const gap = (width: number) => {
      const [a, b] = dots(widthPreview({ width }))
      return b!.x - a!.x
    }
    expect(gap(0)).toBe(0)
    expect(gap(1)).toBeGreaterThan(0)
    expect(gap(2)).toBeGreaterThan(gap(1))
    for (const preview of [gainPreview({ gain: Number.NaN }), panPreview({ pan: 9 }), widthPreview({ width: -3 })]) expect(inside(preview)).toBe(true)
  })
})

describe('delay and reverb', () => {
  const bars = (preview: Preview) => lines(preview).map((points) => ({ x: points[0]![0], height: points[0]![1] - points[1]![1] }))

  it('the delay draws its echoes a time apart, each quieter by the feedback, the first at the mix', () => {
    const echoes = bars(delayPreview({ time: 0.3, feedback: 0.5, mix: 0.8 }))
    expect(echoes.length).toBeGreaterThan(2)
    const gap = echoes[1]!.x - echoes[0]!.x
    expect(echoes[2]!.x - echoes[1]!.x).toBeCloseTo(gap, 1)
    expect(echoes[1]!.height / echoes[2]!.height).toBeCloseTo(2, 1)
    expect(echoes[0]!.height).toBeCloseTo((PREVIEW_HEIGHT - 6) * 0.8, 0)
  })

  it('a longer time spaces them out and shows fewer; more feedback shows more; no mix shows none', () => {
    expect(bars(delayPreview({ time: 1, feedback: 0.5, mix: 1 })).length).toBeLessThan(bars(delayPreview({ time: 0.1, feedback: 0.5, mix: 1 })).length)
    expect(bars(delayPreview({ time: 0.1, feedback: 0.9, mix: 1 })).length).toBeGreaterThan(bars(delayPreview({ time: 0.1, feedback: 0.2, mix: 1 })).length)
    expect(bars(delayPreview({ time: 0.3, feedback: 0.5, mix: 0 }))).toHaveLength(0) // only the dim dry bar is left
    // Synced, Time is in beats: one beat is drawn as half a second (120 BPM).
    expect(bars(delayPreview({ time: 0.6, feedback: 0.5, mix: 1, sync: 1 }))).toEqual(bars(delayPreview({ time: 0.3, feedback: 0.5, mix: 1 })))
  })

  it('the reverb tail is longer for a bigger room, taller for more mix, and starts later with predelay', () => {
    const tail = (values: Record<string, number>) => {
      const area = reverbPreview(values).shapes.find((s) => s.kind === 'area')
      return area && area.kind === 'area' ? area.points : []
    }
    const length = (values: Record<string, number>) => tail(values).at(-1)![0] - tail(values)[0]![0]
    expect(length({ size: 0.95 })).toBeGreaterThan(length({ size: 0.2 }))
    expect(length({ size: 0.6, damping: 1 })).toBeLessThan(length({ size: 0.6, damping: 0 }))
    expect(tail({ mix: 1 })[0]![1]).toBeLessThan(tail({ mix: 0.2 })[0]![1])
    expect(tail({ predelay: 100 })[0]![0]).toBeGreaterThan(tail({ predelay: 0 })[0]![0])
  })

  it('stays inside its box', () => {
    for (const time of [0, 0.001, 2, 99]) expect(inside(delayPreview({ time, feedback: 5, mix: 5 }))).toBe(true)
    for (const size of [-1, 0, 1, 9]) expect(inside(reverbPreview({ size, damping: 9, predelay: 999, mix: 9 }))).toBe(true)
  })
})

describe('the routing nodes (I4b step 8)', () => {
  const dots = (preview: Preview, tone: 'main' | 'dim') => preview.shapes.flatMap((shape) => (shape.kind === 'dot' && shape.tone === tone ? [shape] : []))

  it('the selector joins the input its index chooses to its output, and the router its input to the chosen output', () => {
    const joined = (preview: Preview) => main(preview)
    for (const index of [0, 3, 7]) {
      const selector = audioSelectorPreview({ index })
      // Eight inputs, the chosen one bright; the line from it to the output.
      expect(dots(selector, 'dim')).toHaveLength(7)
      const chosen = dots(selector, 'main').find((dot) => dot.x < PREVIEW_WIDTH / 2)!
      expect(joined(selector)[0]).toEqual([chosen.x, chosen.y])
      const router = audioRouterPreview({ index })
      expect(dots(router, 'dim')).toHaveLength(7)
      expect(joined(router)[0]![0]).toBeGreaterThan(PREVIEW_WIDTH / 2)
    }
    // Lower inputs higher up: index 0 at the top.
    const height = (index: number) => main(audioSelectorPreview({ index }))[0]![1]
    expect(height(0)).toBeLessThan(height(7))
    for (const index of [-3, 0.4, 9, Number.NaN]) {
      expect(inside(audioSelectorPreview({ index })), `${index}`).toBe(true)
      expect(inside(audioRouterPreview({ index })), `${index}`).toBe(true)
    }
  })

  it('the crossfader marks its position on the two equal-power curves, which cross half way', () => {
    const marks = (position: number) => dots(crossfaderPreview({ position }), 'main')
    expect(marks(0.5)[0]!.y).toBeCloseTo(marks(0.5)[1]!.y, 1)
    expect(marks(0)[0]!.x).toBeLessThan(marks(1)[0]!.x)
    // At A's end A's curve is at the top, B's at the bottom.
    expect(marks(0)[0]!.y).toBeLessThan(marks(0)[1]!.y)
    for (const position of [-1, 0, 0.5, 1, 4, Number.NaN]) expect(inside(crossfaderPreview({ position })), `${position}`).toBe(true)
  })

  it('the audio switch is a joined line while on and a broken one while off', () => {
    expect(lines(audioSwitchPreview({ on: 1 }))).toHaveLength(3)
    expect(lines(audioSwitchPreview({ on: 0 }))).toHaveLength(1)
    expect(inside(audioSwitchPreview({ on: Number.NaN }))).toBe(true)
  })
})

describe('the set of pictures', () => {
  it('has one for the sound nodes the plan names, and none for the rest', () => {
    for (const type of ['oscillator', 'filter', 'envelope', 'lfo', 'gain', 'pan', 'width', 'delay', 'pingPong', 'reverb', 'audioSelector', 'audioRouter', 'crossfader', 'audioSwitch']) {
      expect(hasPreview(type), type).toBe(true)
      expect(nodePreview(type, {})?.shapes.length, type).toBeGreaterThan(0)
    }
    for (const type of ['note', 'sampler', 'output', 'control', 'add', 'trackIn', 'send', 'unknown']) {
      expect(hasPreview(type), type).toBe(false)
      expect(nodePreview(type, {})).toBeUndefined()
    }
  })

  it('every picture is made of finite numbers with defaults only', () => {
    for (const type of ['oscillator', 'filter', 'envelope', 'lfo', 'gain', 'pan', 'width', 'delay', 'reverb', 'audioSelector', 'audioRouter', 'crossfader', 'audioSwitch']) expect(inside(nodePreview(type, {})!), type).toBe(true)
  })

  it('wavePoints is exactly as wide as the picture', () => {
    const points = wavePoints('sine', 3, 1)
    expect(points[0]![0]).toBe(0)
    expect(points.at(-1)![0]).toBe(PREVIEW_WIDTH)
  })
})

it('delay preview follows actual tempo and dotted/triplet divisions, without drawing long delays early', () => {
  expect(delayPreview({ sync: 1, division: 8, previewTempo: 90 })).toEqual(delayPreview({ time: 0.5 }))
  expect(delayPreview({ sync: 1, division: 12, previewTempo: 120 })).toEqual(delayPreview({ time: 1 / 3 }))
  expect(delayPreview({ sync: 1, division: 24, previewTempo: 40 }).shapes).toHaveLength(1)
})

describe('the parameters I5 added (step 11)', () => {
  /** A node's parameter by id, from its definition: the ends come from there, not from the test. */
  const spec = (type: string, id: string) => {
    const found = requireNodeDefinition(type).params.find((param) => param.id === id)
    if (!found) throw new Error(`${type} has no ${id}`)
    return found
  }
  const ADDED: Readonly<Record<string, readonly string[]>> = {
    oscillator: ['width', 'phase', 'retrigger', 'lofi'],
    filter: ['res', 'drive', 'gain', 'slope'],
    envelope: ['delay', 'hold', 'attackCurve', 'decayCurve', 'releaseCurve', 'loop', 'velocity'],
    lfo: ['phase', 'fade', 'retrigger', 'seed', 'voices', 'shape'],
  }

  it('every picture is finite and inside its box at the lowest and the highest of each', () => {
    for (const [type, ids] of Object.entries(ADDED)) {
      for (const id of ids) {
        for (const end of ['min', 'max'] as const) {
          const preview = nodePreview(type, { [id]: spec(type, id)[end] })
          expect(preview, `${type}.${id} at its ${end}`).toBeDefined()
          expect(inside(preview!), `${type}.${id} at its ${end}`).toBe(true)
        }
      }
    }
  })

  it('every mode of the filter draws, at the ends of gain, res and slope, and the highest shape of the LFO', () => {
    for (const mode of FILTER_MODES.keys()) {
      for (const gain of [spec('filter', 'gain').min, spec('filter', 'gain').max]) {
        for (const slope of [spec('filter', 'slope').min, spec('filter', 'slope').max]) for (const res of [spec('filter', 'res').min, spec('filter', 'res').max]) expect(inside(filterPreview({ mode, gain, slope, res, cutoff: 20 })), `${mode} ${gain} ${slope} ${res}`).toBe(true)
      }
    }
    expect(inside(lfoPreview({ shape: spec('lfo', 'shape').max, phase: 1, rate: 30 }))).toBe(true)
  })

  it('the pulse is high for its width: wider at 0.9 than at 0.1', () => {
    const high = (width: number) => main(oscillatorPreview({ waveform: 2, pitch: pitchAt20, width })).filter(([, y]) => y < PREVIEW_HEIGHT / 2).length
    expect(high(spec('oscillator', 'width').max)).toBeGreaterThan(high(spec('oscillator', 'width').min) * 3)
    // The square the pulse was drawn as is the pulse at 0.5.
    expect(high(0.5)).toBeGreaterThan(high(0.1))
    expect(high(0.5)).toBeLessThan(high(0.9))
  })
  const pitchAt20 = 69 + 12 * Math.log2(20 / 440)

  it('the oscillator starts at its phase: a saw at a half turn begins in the middle', () => {
    const start = (phase: number) => main(oscillatorPreview({ waveform: 1, pitch: pitchAt20, phase }))[0]![1]
    expect(start(0)).toBeGreaterThan(PREVIEW_HEIGHT / 2 + 5)
    expect(start(0.5)).toBeCloseTo(PREVIEW_HEIGHT / 2, 0)
  })

  describe('the envelope', () => {
    const area = (values: Record<string, number>) => {
      const found = envelopePreview(values).shapes.find((shape) => shape.kind === 'area')
      return found && found.kind === 'area' ? found.points : []
    }

    it('a delay waits at zero before the rise, a hold waits at the top after it', () => {
      const plain = area({ attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3 })
      const delayed = area({ attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3, delay: spec('envelope', 'delay').max })
      expect(delayed[1]![1]).toBe(delayed[0]![1]) // still at the bottom after the delay
      expect(delayed[1]![0]).toBeGreaterThan(plain[1]![0] + 20)
      const held = area({ attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3, hold: spec('envelope', 'hold').max })
      expect(held[2]![1]).toBe(held[1]![1]) // still at the top after the hold
      expect(held[2]![0] - held[1]![0]).toBeGreaterThan(20)
    })

    it('a curve of +1 lies above the straight line on an attack, a curve of -1 below it, and 0 is the line', () => {
      const lowest = spec('envelope', 'attackCurve')
      // y is down: above the line is a smaller y. Compare the picture at a third of the way along the attack.
      const at = (curve: number) => {
        const points = area({ attack: 1, decay: 0.5, sustain: 0.5, release: 0.5, attackCurve: curve })
        const first = points[0]!
        const peak = points.find(([, y]) => y === 3)!
        const x = first[0] + (peak[0] - first[0]) / 3
        const after = points.findIndex(([px]) => px >= x)
        const [x0, y0] = points[after - 1]!
        const [x1, y1] = points[after]!
        return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
      }
      expect(at(lowest.max)).toBeLessThan(at(0) - 5)
      expect(at(lowest.min)).toBeGreaterThan(at(0) + 5)
    })

    it('the decay and the release follow their curves too', () => {
      const base = { attack: 0.1, decay: 1, sustain: 0.2, release: 1 }
      expect(area({ ...base, decayCurve: 1 }).length).toBeGreaterThan(area(base).length)
      expect(area({ ...base, releaseCurve: -1 }).length).toBeGreaterThan(area(base).length)
      // Half way along a decay at +1 the level is lower (a larger y) than the straight line's: fast first.
      const middle = (curve: number) => {
        const points = area({ ...base, decayCurve: curve })
        const start = points.findIndex(([, y]) => y === 3)
        const end = points.findIndex(([, y], i) => i > start && Math.abs(y - (33 - 0.2 * 30)) < 0.01)
        const x = (points[start]![0] + points[end]![0]) / 2
        const after = points.findIndex(([px], i) => i > start && px >= x)
        const [x0, y0] = points[after - 1]!
        const [x1, y1] = points[after]!
        return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
      }
      expect(middle(1)).toBeGreaterThan(middle(0) + 3)
      expect(middle(-1)).toBeLessThan(middle(0) - 3)
    })

    it('the release lasts as long as the node\'s does from the sustain level, at curves -1, 0 and +1', () => {
      const RATE = 48000
      const measured = (curve: number): number => {
        const node = probeOf(requireNodeDefinition('envelope'), RATE)
        for (const [id, value] of Object.entries({ attack: 0.1, decay: 0.1, sustain: 0.6, release: 1, releaseCurve: curve })) node.set(id, value)
        const frames = 3 * RATE
        const gate = new Float32Array(frames).fill(0, 0).fill(1, 0, RATE)
        const out = new Float32Array(frames)
        for (let start = 0; start < frames; start += 128) {
          node.process({ frames: 128, sampleRate: RATE, samples: new SampleBank() }, [gate.subarray(start, start + 128)], [out.subarray(start, start + 128)])
        }
        let end = RATE
        while (end < frames && (out[end] as number) > 0) end++
        return (end - RATE) / RATE
      }
      for (const curve of [-1, 0, 1]) expect(releaseSeconds(1, 0.6, curve), `curve ${curve}`).toBeCloseTo(measured(curve), 2)
      expect(releaseSeconds(1, 0.6, 0)).toBeCloseTo(0.6, 6)
      // And the picture draws it so: the release (the points after the sustain's flat end, 12 when curved) is far shorter at -1 than at 0.
      const releaseWidth = (curve: number) => {
        const points = area({ attack: 0.1, decay: 0.1, sustain: 0.6, release: 1, releaseCurve: curve })
        return points.at(-1)![0] - points.at(-1 - (curve === 0 ? 1 : 12))![0]
      }
      expect(releaseWidth(-1)).toBeLessThan(releaseWidth(0) / 2)
      expect(releaseWidth(1)).toBeGreaterThan(releaseWidth(0))
    })

    it('stays finite and inside the box at a sustain of 0 and 1 over every curve from -1 to 1', () => {
      for (const sustain of [0, 1]) {
        for (let step = 0; step <= 200; step++) {
          const curve = -1 + step / 100
          const preview = envelopePreview({ sustain, attackCurve: curve, decayCurve: curve, releaseCurve: curve })
          expect(inside(preview), `sustain ${sustain}, curve ${curve}`).toBe(true)
        }
      }
    })

    it('the curve is the node\'s: 99% of the way after a fifth of the time at +1, the mirror at -1, a line at 0', () => {
      expect(curveFraction(1, 0.2)).toBeCloseTo(0.99, 2)
      expect(curveFraction(-1, 0.8)).toBeCloseTo(0.01, 2)
      expect(curveFraction(0, 0.37)).toBe(0.37)
      expect(curveFraction(1, 0)).toBe(0)
      expect(curveFraction(1, 1)).toBeCloseTo(1, 12)
      expect(curveFraction(-1, 1)).toBeCloseTo(1, 12)
    })
  })

  describe('the filter', () => {
    const dbAt = (values: Record<string, number>, hz: number) => {
      const points = main(filterPreview(values))
      return points[Math.round((Math.log(hz / 20) / Math.log(1000)) * (points.length - 1))]![1]
    }

    it('draws every mode as the node answers: the notch dips at the cutoff, the peak rises, the shelves step, the all-pass is flat', () => {
      const flat = dbAt({ mode: 7, cutoff: 2000, res: 0.3 }, 2000)
      expect(dbAt({ mode: 7, cutoff: 2000, res: 0.3 }, 100)).toBe(flat)
      expect(dbAt({ mode: 3, cutoff: 2000, res: 0.3 }, 2000)).toBeGreaterThan(flat + 10) // y down: a dip
      expect(dbAt({ mode: 4, cutoff: 2000, res: 0.3, gain: 12 }, 2000)).toBeLessThan(flat - 5)
      expect(dbAt({ mode: 5, cutoff: 500, res: 0.3, gain: 12 }, 20)).toBeLessThan(flat - 5)
      expect(dbAt({ mode: 5, cutoff: 500, res: 0.3, gain: 12 }, 20000)).toBe(flat)
      expect(dbAt({ mode: 6, cutoff: 2000, res: 0.3, gain: 12 }, 20000)).toBeLessThan(flat - 5)
      expect(dbAt({ mode: 6, cutoff: 2000, res: 0.3, gain: 12 }, 20)).toBe(flat)
    })

    it('draws a narrow notch to the bottom and a narrow peak to its height, wherever the cutoff falls between the samples', () => {
      const bottom = PREVIEW_HEIGHT - 3
      const dbOf = (y: number) => BOTTOM_DB + ((bottom - y) / (bottom - 3)) * (TOP_DB - BOTTOM_DB)
      for (const cutoff of [37, 1000, 1030, 1050, 1100, 7300, 15000, 20000]) {
        const notch = main(filterPreview({ mode: 3, cutoff, res: 0.95 }))
        expect(Math.max(...notch.map(([, y]) => y)), `notch at ${cutoff}`).toBe(bottom)
        const peak = main(filterPreview({ mode: 4, cutoff, res: 0.95, gain: 12 }))
        expect(dbOf(Math.min(...peak.map(([, y]) => y))), `peak at ${cutoff}`).toBeGreaterThan(11.5)
        expect(dbOf(Math.min(...peak.map(([, y]) => y)))).toBeLessThan(12.5)
        const xs = peak.map(([x]) => x)
        expect(xs, 'in order along the axis').toEqual([...xs].sort((a, b) => a - b))
      }
    })

    it('the 24 dB slope falls twice as far', () => {
      const down = (slope: number) => dbAt({ mode: 0, cutoff: 500, res: 0.3, slope }, 1000) - dbAt({ mode: 0, cutoff: 500, res: 0.3, slope }, 20)
      expect(down(1)).toBeGreaterThan(down(0) * 1.5)
    })
  })

  describe('the LFO', () => {
    it('starts at its phase: a saw at a half turn begins in the middle', () => {
      const start = (phase: number) => main(lfoPreview({ shape: 2, rate: 0.05, depth: 1, phase }))[0]![1]
      expect(start(0)).toBeGreaterThan(PREVIEW_HEIGHT / 2 + 5)
      expect(start(0.5)).toBeCloseTo(PREVIEW_HEIGHT / 2, 0)
    })

    it('a triangle starts at the top, as the LFO\'s does, where the oscillator\'s starts at the bottom', () => {
      expect(main(lfoPreview({ shape: 1, rate: 0.05, depth: 1 }))[0]![1]).toBeLessThan(PREVIEW_HEIGHT / 2 - 5)
      expect(main(oscillatorPreview({ waveform: 3, pitch: pitchAt20 }))[0]![1]).toBeGreaterThan(PREVIEW_HEIGHT / 2 + 5)
    })

    it('draws a phase of 1 as a phase of 0, for the held and the smooth shapes too, and smooth leaves from 0', () => {
      for (const rate of [2, 0.3407339276841777, 0.05, 7.3, 30]) {
        for (const shape of [0, 1, 2, 3, 4, 5]) expect(main(lfoPreview({ shape, rate, depth: 1, phase: 1 })), `shape ${shape} at ${rate}`).toEqual(main(lfoPreview({ shape, rate, depth: 1, phase: 0 })))
      }
      expect(main(lfoPreview({ shape: 5, rate: 2, depth: 1 }))[0]![1]).toBeCloseTo(PREVIEW_HEIGHT / 2, 1)
    })

    it('draws smooth and random with no one-point spike, wherever a sample falls on a cycle edge', () => {
      const spike = (points: readonly Point[]) => {
        let worst = 0
        for (let i = 1; i < points.length - 1; i++) {
          const [before, here, after] = [points[i - 1]![1], points[i]![1], points[i + 1]![1]]
          if ((here - before) * (here - after) > 0) worst = Math.max(worst, Math.min(Math.abs(here - before), Math.abs(here - after)))
        }
        return worst
      }
      const cases = [{ rate: 0.12469491812270764, phase: 0.75 }, { rate: 0.7755436646853536, phase: 0.25 }, { rate: 2, phase: 0.5 }, { rate: 0.05, phase: 0 }]
      for (const { rate, phase } of cases) expect(spike(main(lfoPreview({ shape: 5, rate, depth: 1, phase }))), `smooth at ${rate}, ${phase}`).toBeLessThan(2)
    })

    it('draws smooth as steps with no jump: a value a cycle, joined on a curve', () => {
      const points = main(lfoPreview({ shape: 5, rate: 2, depth: 1 }))
      const random = main(lfoPreview({ shape: 4, rate: 2, depth: 1 }))
      const biggestStep = (line: readonly Point[]) => Math.max(...line.slice(1).map((point, i) => Math.abs(point[1] - line[i]![1])))
      expect(new Set(points.map(([, y]) => y)).size).toBeGreaterThan(20)
      expect(biggestStep(points)).toBeLessThan(biggestStep(random) / 2)
      expect(biggestStep(points)).toBeLessThan(6)
    })
  })
})
