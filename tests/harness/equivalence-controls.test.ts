import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import type { NodeDefinition, NodeIO, ParamFrame, ProcessContext } from '../../src/core/dsp'
import { CONTROL_PORTS } from '../../src/core/patch'
import { type V1Definition, adaptV1 } from './v1-adapter'
import {
  type CompareOptions,
  type Scenario,
  CHANGED_UNDER_A_CURVE,
  I0_COMMIT,
  STEP1_COMMIT,
  commitAvailable,
  compare,
  compareReset,
  keepsCurves,
  loadDefinitionsAt,
  loadI0Definitions,
  referenceOf,
  patcherShape,
  v1Metadata,
  v1PatcherShape,
} from './equivalence'

/*
 * Batch 2a of the engine PI's I1 (step 4): the controls, the indicators and the analysis nodes, nine types, against the
 * nodes as I0 had them (`equivalence.ts` says how). The controls get the ranges and steps their own settings make
 * interesting, the indicators their `readout()` compared after every block, the analysis nodes tones (a pitch detector
 * hears nothing in noise) and, where v1 and v2 agree on them, NaN and infinite samples.
 */

const BATCH = ['control', 'xyPad', 'selector', 'led', 'display', 'bar', 'follower', 'level', 'pitch']

const SLOW = 120_000

/** Parameters in the order `axisParams` lists them: value, min, max, curve, step, default. */
type Axis = readonly [value: number, min: number, max: number, curve: number, step: number, reset: number]

/** Ranges that mean something: unit, bipolar, a frequency, a MIDI range, min above max, a step wider than the range, a fine one. */
const AXES: readonly Axis[] = [
  [0.5, 0, 1, 0, 0, 0.5],
  [0.3, 0, 1, 1, 0.25, 0.5],
  [-0.4, -1, 1, 2, 0.1, 0],
  [440, 20, 20000, 1, 0, 440],
  [60.6, 0, 127, 0, 1, 60],
  [5, 10, 0, 0, 0, 5],
  [50, 10, 0, 0, 0, 5],
  [1.3, 0.5, 4.5, 0, 1, 1],
  [0.4, 0, 1, 0, 3, 0],
  [-2, 0, 1, 0, 0.3, 0],
  [3.1, 0, 1, 0, 0, 0],
  [7, 7, 7, 0, 0, 7],
  [123456, -100000, 100000, 0, 0.001, 0],
]

const axisScenarios = (type: string, axes: number): Scenario[] => {
  const scenarios: Scenario[] = []
  const slots = (pick: (k: number) => Axis) => Array.from({ length: axes }, (_, a) => [...pick(a)]).flat()
  AXES.forEach((axis, k) => {
    const next = AXES[(k + 1) % AXES.length] as Axis
    const initial = slots((a) => (a === 0 ? axis : (AXES[(k + 3) % AXES.length] as Axis)))
    const changed = slots((a) => (a === 0 ? next : (AXES[(k + 4) % AXES.length] as Axis)))
    scenarios.push({ name: `${type} range ${k} then ${(k + 1) % AXES.length}`, wired: [], initial, changed, curved: [], frames: [128] })
    // A value or a limit sweeping through a range that suits it: the clamp and the step are met mid-block.
    scenarios.push({ name: `${type} range ${k}, curve on the value`, wired: [], initial, changed: initial, curved: [0], frames: [128, 100, 7] })
    scenarios.push({ name: `${type} range ${k}, curve on the limits and the step`, wired: [], initial, changed, curved: [1, 2, 4], frames: [128, 7] })
  })
  return scenarios
}

/** What each node is also run with. */
const OPTIONS: Readonly<Record<string, CompareOptions>> = {
  control: {
    values: { value: [0.3, 0.77, 2, -2, 440, 63.4], min: [0, 0.25, 1, 20, -1], max: [0, 1, 0.5, 2, 127, 20000, -1], step: [0.1, 0.25, 1, 0.3, 7] },
    scenarios: axisScenarios('control', 1),
  },
  xyPad: {
    values: { x: [0.3, 2, -2, 440], xMin: [0, 1], xMax: [0, 1, 127], xStep: [0.25, 1], y: [0.3, 2, -2, 3000], yMin: [0, 100], yMax: [1, 2000, -1], yStep: [0.1, 7] },
    scenarios: axisScenarios('xyPad', 2),
  },
  selector: { values: { index: [1, 2, 3, 7, 14.4, 2.5, 2.6], count: [3, 5, 8, 12] } },
  led: { readout: true, nonFinite: true },
  display: { readout: true, nonFinite: true },
  bar: { readout: true, nonFinite: true },
  follower: { tone: true, nonFinite: true, values: { attack: [1, 20, 200], release: [10, 300, 2000] } },
  level: { tone: true, nonFinite: true, values: { time: [10, 50, 400] } },
  // A non-finite sample is silence in v2; v1 let it into the window, where NaN sat until it scrolled out (checked below).
  pitch: { tone: true, values: { low: [60, 100, 250], high: [400, 1200, 2000], threshold: [0.05, 0.3, 0.9] } },
}

const available = commitAvailable(I0_COMMIT) && commitAvailable(STEP1_COMMIT)
// A skip is visible in the run's summary and says why; CI checks out one commit deep, where these commits are not there.
const reason = `needs the commits ${I0_COMMIT} (I0, the render reference) and ${STEP1_COMMIT} (I1 step 1, the ports' meanings) in the clone (git fetch --unshallow)`
if (!available) console.warn(`equivalence-controls: skipped, ${reason}`)
const i0 = available ? await loadI0Definitions() : undefined
const step1 = available ? await loadDefinitionsAt(STEP1_COMMIT) : undefined

const ported = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))
const candidateOf = (type: string) => ported.get(type) ?? expect.unreachable(`${type} is not in nodeDefinitions`)
const optionsOf = (type: string): CompareOptions => OPTIONS[type] ?? {}

describe('batch 2a is ported', () => {
  it('has 9 distinct types, all listed as ported and all in the registry', () => {
    expect(new Set(BATCH).size).toBe(9)
    for (const type of BATCH) {
      expect(ported.has(type), type).toBe(true)
      expect(nodeDefinitions.some((definition) => definition.type === type), type).toBe(true)
    }
  })

  it('declares what the plan says: mono like the adapter, side effects on the indicators, block mode on the controls only (the analysis nodes need every input sample), nothing it does not mean', () => {
    for (const type of BATCH) {
      const definition = candidateOf(type)
      expect(definition.channels, type).toBe('mono')
      expect(definition.sideEffects === true, type).toBe(definition.indicator === true)
      expect(definition.blockMode === true, type).toBe(['control', 'xyPad', 'selector'].includes(type))
      expect(definition.generator, type).toBeUndefined()
      expect(definition.latencySamples, type).toBeUndefined()
      expect(definition.tailSeconds, type).toBeUndefined()
    }
    // A control's own range takes bindings but no routes; its curve is an enum, picked and not ramped.
    for (const prefix of ['', 'x', 'y']) {
      const id = (name: string) => (prefix === '' ? name : `${prefix}${name[0]?.toUpperCase()}${name.slice(1)}`)
      const params = new Map(candidateOf(prefix === '' ? 'control' : 'xyPad').params.map((spec) => [spec.id, spec]))
      if (prefix === '' || params.has(id('min'))) {
        for (const name of ['min', 'max', 'step', 'default']) expect(params.get(id(name))?.bindingsOnly, id(name)).toBe(true)
        expect(params.get(id('curve'))?.smoothMs).toBe(0)
        expect(params.get(prefix === '' ? 'value' : prefix)?.bindingsOnly).toBeUndefined()
      }
    }
    // Every enum is picked, not ramped.
    for (const type of BATCH) for (const spec of candidateOf(type).params) if (spec.options) expect(spec.smoothMs, `${type}.${spec.id}`).toBe(0)
  })

  it('lists no other control, indicator or analysis node as ported', () => {
    const family = nodeDefinitions.filter((definition) => ['Controls', 'Indicators', 'Analysis'].includes(definition.category ?? ''))
    // `switch` is a control too, ported with the parameter latch.
    expect(family.map((definition) => definition.type).filter((type) => type !== 'switch').sort()).toEqual([...BATCH].sort())
  })
})

describe.skipIf(!available)(`batch 2a against the nodes of the I0 commit ${I0_COMMIT} and step 1's ports ${STEP1_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  const before = (type: string): V1Definition => step1?.get(type) ?? expect.unreachable(`${STEP1_COMMIT} has no ${type}`)

  describe.each(BATCH)('%s', (type) => {
    it('renders what the I0 node rendered: bit for bit, and within 1e-6 under a curve', () => {
      const outcome = compare(referenceOf(i0!, type), candidateOf(type), undefined, optionsOf(type))
      console.log(`${type}: ${outcome.cases} runs compared against I0, ${outcome.curves} under a curve (${outcome.curvesExact} bit for bit too), ${outcome.curvesLeftOut} under a changed curve left out`)
      expect(outcome.failures).toEqual([])
      expect(outcome.cases).toBeGreaterThan(10)
      expect(outcome.curves > 0).toBe(keepsCurves(candidateOf(type)))
      // A curve on a parameter in `CHANGED_UNDER_A_CURVE` (ADR-0005 rules 3 and 7) is left out; the others are still compared.
      expect(outcome.curvesLeftOut > 0).toBe(CHANGED_UNDER_A_CURVE[type] !== undefined)
    }, SLOW)

    // A wire or a route can drive a parameter past its range; v1 held it inside (`Params.set`), so the node must.
    it('holds a curve that swings past both ends of the range inside it, as v1 did', () => {
      const outcome = compare(referenceOf(i0!, type), candidateOf(type), undefined, { ...optionsOf(type), overshoot: true })
      expect(outcome.failures).toEqual([])
      expect(outcome.curves > 0).toBe(keepsCurves(candidateOf(type)))
    }, SLOW)

    it('after reset() renders what a new node renders, bit for bit', () => {
      const outcome = compareReset(candidateOf(type), undefined, optionsOf(type))
      console.log(`${type}: ${outcome.cases} runs compared after reset()`)
      expect(outcome.failures).toEqual([])
      expect(outcome.cases).toBeGreaterThan(0)
    }, SLOW)

    it('shows the rest of the app what the v1 definition showed: its metadata, the patcher’s ports plain and in stereo, and its control ports', () => {
      const current = nodeDefinitions.find((definition) => definition.type === type)
      expect(current).toBeDefined()
      expect(v1Metadata(current as NodeDefinition)).toStrictEqual(v1Metadata(adaptV1(before(type))))
      for (const stereo of [false, true]) expect(patcherShape(type, stereo), `${type} stereo ${stereo}`).toStrictEqual(v1PatcherShape(before(type), stereo))
      const controls = [...before(type).inputs, ...before(type).outputs].filter((port) => port.kind === 'control').map((port) => port.id)
      expect([...(CONTROL_PORTS[type] ?? [])].sort()).toEqual(controls.sort())
    })

    it('has the ports, meanings and channel policy the adapter gave the v1 node, so the compiled plan is unchanged', () => {
      const adapted = adaptV1(before(type))
      const native = candidateOf(type)
      expect(native.inputs).toStrictEqual(adapted.inputs)
      expect(native.outputs).toStrictEqual(adapted.outputs)
      expect(native.channels).toBe(adapted.channels)
      expect(native.params.map((spec) => spec.id)).toEqual(adapted.params.map((spec) => spec.id))
    })
  })

  it('compares the indicators on their readout(), which the I0 node has too', () => {
    for (const type of ['led', 'display', 'bar']) {
      expect(optionsOf(type).readout, type).toBe(true)
      expect(referenceOf(i0!, type).create({ ...setup(candidateOf(type)) }).readout, type).toBeDefined()
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// The v2 behaviour the equivalence cannot see: it needs no git, and drives the nodes through the v2 contract directly.
// ---------------------------------------------------------------------------------------------------------------------

const RATE = 48000

const setup = (definition: NodeDefinition) => ({
  sampleRate: RATE,
  structural: new Float64Array(definition.params.length),
  channels: 1,
  layout: 'mono' as const,
  quality: 'normal' as const,
  voiceSalt: 0,
})

/** The one place this file builds a `ParamFrame` by hand. */
const frameOf = (values: Float64Array, buffers: Array<Float32Array | null>): ParamFrame => ({ values, buffers, latched: new Uint16Array(values.length) })

/** A node of the batch, driven block by block with the values and buffers the caller sets. */
const drive = (type: string) => {
  const definition = candidateOf(type)
  const node = definition.create(setup(definition))
  const values = Float64Array.from(definition.params, (spec) => spec.default)
  const buffers: Array<Float32Array | null> = definition.params.map(() => null)
  const outputs = definition.outputs.map(() => new Float32Array(128))
  const frame = frameOf(values, buffers)
  const set = (id: string, value: number) => {
    values[definition.params.findIndex((spec) => spec.id === id)] = value
  }
  const curve = (id: string, curve: Float32Array | null) => {
    buffers[definition.params.findIndex((spec) => spec.id === id)] = curve
  }
  const context = (frames: number): ProcessContext => ({ frames, hop: 1, sampleRate: RATE, tempo: 120, samples: { get: () => undefined, loopOf: () => undefined } })
  const run = (input: Float32Array | null, frames = 128): Float32Array[] => {
    const io: NodeIO = { inputs: definition.inputs.map(() => (input ? [input] : null)), outputs: outputs.map((buffer) => [buffer]) }
    node.process(context(frames), io, frame)
    return outputs
  }
  return { node, set, curve, run, outputs }
}

describe('control, xyPad and selector natively', () => {
  it('follow a value, a limit or a step that has a buffer, frame by frame, and keep the result inside the range', () => {
    const control = drive('control')
    control.set('min', 0)
    control.set('max', 1)
    control.curve('value', Float32Array.from({ length: 128 }, (_, i) => (i - 64) / 32))
    const [out] = control.run(null)
    expect(out![0]).toBe(0)
    expect(out![64]).toBe(0)
    expect(out![96]).toBe(1)
    expect(out![127]).toBeCloseTo(1, 6)
    control.curve('value', null)
    control.set('value', 0.5)
    control.curve('max', Float32Array.from({ length: 128 }, (_, i) => (i < 64 ? 0.25 : 4)))
    const [limited] = control.run(null)
    expect(limited![0]).toBe(0.25)
    expect(limited![127]).toBe(0.5)
  })

  it('hold the last finite value when handed one that is not, and a value past the range inside it', () => {
    const control = drive('control')
    control.set('value', 0.7)
    expect(control.run(null)[0]![0]).toBeCloseTo(0.7, 6)
    for (const bad of [NaN, Infinity, -Infinity]) {
      control.set('value', bad)
      expect(control.run(null)[0]![0]).toBeCloseTo(0.7, 6)
    }
    control.set('value', 1e9)
    expect(control.run(null)[0]![0]).toBe(1)
    const selector = drive('selector')
    selector.set('index', 2)
    expect(selector.run(null)[0]![0]).toBe(2)
    selector.set('index', NaN)
    expect(selector.run(null)[0]![0]).toBe(2)
    selector.set('index', 1e9)
    expect(selector.run(null)[0]![0]).toBe(3)
    selector.curve('count', Float32Array.from({ length: 128 }, (_, i) => 2 + (i % 8)))
    selector.set('index', 5)
    const [out] = selector.run(null)
    expect(out![0]).toBe(1)
    expect(out![5]).toBe(5)
    expect(out![7]).toBe(5)
  })

  it('give a pad\'s two axes their own ranges, under a buffer too', () => {
    const pad = drive('xyPad')
    pad.set('x', 0.25)
    pad.set('y', 3000)
    pad.set('yMin', 100)
    pad.set('yMax', 2000)
    pad.curve('x', Float32Array.from({ length: 128 }, (_, i) => i / 127))
    const [x, y] = pad.run(null)
    expect(x![0]).toBe(0)
    expect(x![127]).toBeCloseTo(1, 6)
    expect(y!.every((v) => v === 2000)).toBe(true)
  })

  it('go back to their defaults on reset()', () => {
    const control = drive('control')
    control.set('value', 0.9)
    control.run(null)
    control.set('value', NaN)
    control.node.reset()
    expect(control.run(null)[0]![0]).toBe(0.5)
  })
})

describe('the indicators natively', () => {
  it('show the last frame of the block, 0 for a frame that is not a number, and the last value when there is no frame', () => {
    for (const type of ['led', 'display', 'bar']) {
      const indicator = drive(type)
      expect(indicator.node.readout?.()).toBe(0)
      indicator.run(Float32Array.from({ length: 128 }, (_, i) => i))
      expect(indicator.node.readout?.()).toBe(127)
      indicator.run(Float32Array.from({ length: 128 }, (_, i) => i), 100)
      expect(indicator.node.readout?.()).toBe(99)
      indicator.run(null)
      expect(indicator.node.readout?.()).toBe(0)
      indicator.run(Float32Array.from({ length: 128 }, () => 3))
      indicator.run(Float32Array.from({ length: 128 }, () => NaN))
      expect(indicator.node.readout?.()).toBe(0)
      indicator.run(Float32Array.from({ length: 128 }, () => 3))
      indicator.run(Float32Array.from({ length: 128 }, () => 5), 0)
      expect(indicator.node.readout?.()).toBe(3)
      indicator.node.reset()
      expect(indicator.node.readout?.()).toBe(0)
    }
  })

  it('are the only nodes of the batch with a readout', () => {
    for (const type of BATCH) expect(drive(type).node.readout !== undefined, type).toBe(['led', 'display', 'bar'].includes(type))
  })
})

describe('the analysis nodes natively', () => {
  const tone = (frequency: number, at: number) => Float32Array.from({ length: 128 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * frequency * (at * 128 + i)) / RATE))

  it('the follower and the level meter forget on reset() and survive a sample that is not a number', () => {
    for (const type of ['follower', 'level']) {
      const fresh = drive(type)
      const used = drive(type)
      for (let block = 0; block < 20; block++) used.run(tone(220, block))
      used.run(Float32Array.from({ length: 128 }, () => NaN))
      used.run(Float32Array.from({ length: 128 }, () => Infinity))
      expect(used.outputs[0]!.every(Number.isFinite), type).toBe(true)
      used.node.reset()
      for (let block = 0; block < 20; block++) {
        expect([...used.run(tone(330, block))[0]!], type).toEqual([...fresh.run(tone(330, block))[0]!])
      }
    }
  })

  it('the follower\'s state drops to nothing in a long silence instead of sitting at a denormal', () => {
    const follower = drive('follower')
    follower.set('release', 1)
    follower.run(new Float32Array(128).fill(1))
    // 1 ms release: the state falls by e^-1 every 48 samples, so 1e-300 comes after about 33 000 samples.
    for (let block = 0; block < 400; block++) follower.run(null)
    expect(follower.outputs[0]!.every((v) => v === 0)).toBe(true)
    follower.run(new Float32Array(128).fill(0.5))
    expect(follower.outputs[0]![127]).toBeGreaterThan(0.1)
  })

  it('the follower\'s state is not dropped early: it keeps falling, in float32, until it is below a float32', () => {
    const follower = drive('follower')
    follower.set('release', 1)
    follower.run(new Float32Array(128).fill(1))
    // After 30 blocks (3 840 samples) the state is about e^-80 = 1.8e-35, a float32 still; after 60 it is 1e-70, nothing.
    for (let block = 0; block < 30; block++) follower.run(null)
    expect(follower.outputs[0]![0]).toBeGreaterThan(0)
    expect(follower.outputs[0]![0]).toBeLessThan(1e-30)
    for (let block = 0; block < 30; block++) follower.run(null)
    expect(follower.outputs[0]![127]).toBe(0)
  })

  it('the pitch detector finds a tone, forgets it on reset(), and treats samples that are not numbers as silence', () => {
    const pitch = drive('pitch')
    for (let block = 0; block < 400; block++) pitch.run(tone(220, block))
    expect(pitch.outputs[0]![127]).toBeGreaterThan(215)
    expect(pitch.outputs[0]![127]).toBeLessThan(225)
    expect(pitch.outputs[1]![127]).toBeGreaterThan(0.8)
    pitch.node.reset()
    expect(pitch.run(tone(220, 0))[0]!.every((v) => v === 0)).toBe(true)
    const noisy = drive('pitch')
    for (let block = 0; block < 400; block++) {
      const input = tone(220, block)
      if (block % 7 === 0) {
        input[3] = NaN
        input[90] = Infinity
      }
      noisy.run(input)
      expect(noisy.outputs[0]!.every(Number.isFinite) && noisy.outputs[1]!.every(Number.isFinite)).toBe(true)
    }
    expect(noisy.outputs[0]![127]).toBeGreaterThan(200)
  })

  it('the pitch detector under a buffer on its range follows the buffer', () => {
    const pitch = drive('pitch')
    // A window that excludes 220 Hz: lowest 300 Hz. The frequency stays 0, as the confidence threshold or the range decides.
    pitch.set('low', 300)
    pitch.set('high', 3000)
    for (let block = 0; block < 400; block++) pitch.run(tone(220, block))
    expect(pitch.outputs[0]![127]).toBe(0)
    pitch.curve('low', new Float32Array(128).fill(60))
    for (let block = 400; block < 800; block++) pitch.run(tone(220, block))
    expect(pitch.outputs[0]![127]).toBeGreaterThan(215)
  })
})
