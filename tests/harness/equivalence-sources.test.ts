import { createNonFiniteCount } from '../../src/core/instrument'
import { describe, expect, it } from 'vitest'
import { nodeDefinitions, paramSockets } from '../../src/core/dsp'
import type { NodeDefinition } from '../../src/core/dsp'
import { Instrument } from '../../src/core/instrument/instrument'
import { type V1Definition, adaptV1 } from './v1-adapter'
import { type Patch, addNode, connect, createNode, setNodeParam, CONTROL_PORTS } from '../../src/core/patch'
import { SampleBank } from '../../src/core/sample'
import { CHANGED_UNDER_A_CURVE, I0_COMMIT, STEP1_COMMIT, commitAvailable, loadDefinitionsAt, loadI0Definitions, referenceOf, patcherShape, v1Metadata, v1PatcherShape } from './equivalence'
import { OTHER_SAMPLE_RATE, compareSources, compareSourcesReset, curveOnLatched, sourceScenariosFor } from './equivalence-sources'
import { TAIL_LEVEL } from '../../src/core/dsp/nodes/tail'

/*
 * Step 5 of the engine PI's I1, part A: the sources and modulators, against the nodes as I0 had them
 * (`equivalence-sources.ts` says how). Noise, geiger and random reseeded inside v1's `setParam` on every set of `seed` and
 * `voices`; they latch both (`'set'`, ADR-0005) and reseed at the next block's start. Perlin reads its seed every block,
 * so it latches nothing.
 */

const PART = ['oscillator', 'noise', 'geiger', 'sampler', 'envelope', 'lfo', 'perlin', 'random']

const SLOW = 300_000

const available = commitAvailable(I0_COMMIT) && commitAvailable(STEP1_COMMIT)
const reason = `needs the commits ${I0_COMMIT} (I0, the render reference) and ${STEP1_COMMIT} (I1 step 1, the ports' meanings) in the clone (git fetch --unshallow)`
if (!available) console.warn(`equivalence-sources: skipped, ${reason}`)
const i0 = available ? await loadI0Definitions() : undefined
const step1 = available ? await loadDefinitionsAt(STEP1_COMMIT) : undefined

const ported = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))
const candidateOf = (type: string) => ported.get(type) ?? expect.unreachable(`${type} is not in nodeDefinitions`)

describe('step 5, part A is ported', () => {
  it('lists the eight types as ported', () => {
    for (const type of PART) {
      expect(ported.has(type), type).toBe(true)
      expect(nodeDefinitions.some((definition) => definition.type === type), type).toBe(true)
    }
  })

  it('declares what the plan says of them (ADR-0005, ADR-0008)', () => {
    const flags = (type: string) => {
      const { generator, sideEffects, blockMode, latencySamples, tailSeconds, channels } = candidateOf(type)
      return { generator: generator === true, sideEffects: sideEffects === true, blockMode: blockMode === true, latency: latencySamples, tail: tailSeconds, channels }
    }
    for (const type of ['oscillator', 'noise', 'geiger', 'sampler']) {
      expect(flags(type), type).toEqual({ generator: true, sideEffects: false, blockMode: false, latency: undefined, tail: undefined, channels: 'mono' })
    }
    // The modulators that make their signal with nothing wired in (they free-run, or hold their value) are generators too.
    for (const type of ['lfo', 'perlin', 'random']) {
      expect(flags(type), type).toEqual({ generator: true, sideEffects: false, blockMode: true, latency: undefined, tail: undefined, channels: 'mono' })
    }
    expect({ ...flags('envelope'), tail: typeof flags('envelope').tail }).toEqual({ generator: false, sideEffects: false, blockMode: true, latency: undefined, tail: 'function', channels: 'mono' })
    const latched = PART.flatMap((type) => candidateOf(type).params.filter((spec) => spec.latch !== undefined).map((spec) => `${type}.${spec.id}:${spec.latch}`))
    expect(latched).toEqual(['noise.seed:set', 'noise.voices:set', 'geiger.seed:set', 'geiger.voices:set', 'random.seed:set', 'random.voices:set'])
    expect(PART.flatMap((type) => candidateOf(type).params.filter((spec) => spec.structural === true).map((spec) => spec.id))).toEqual([])
  })

})

describe('the seeds, natively through the plan and the executor (the latch, ADR-0005)', () => {
  /** A seeded node into the output, its seed stored, one note held: `level` 1 for noise, a Random's value straight out. */
  const instrumentWith = (type: 'noise' | 'random', seed: number) => {
    const node = createNode(type, 0, 0)
    const out = createNode('output', 0, 0)
    let patch = [node, out].reduce(addNode, { nodes: [], connections: [] } as Patch)
    patch = setNodeParam(patch, node.id, 'seed', seed)
    if (type === 'noise') patch = setNodeParam(patch, node.id, 'level', 1)
    else patch = setNodeParam(patch, node.id, 'max', 1000)
    patch = connect(patch, { node: node.id, port: 'out' }, { node: out.id, port: 'in' })
    const instrument = new Instrument(patch, 48000, 1, new SampleBank(), undefined, undefined, createNonFiniteCount())
    instrument.noteOn(60)
    return { instrument, id: node.id, block: () => Array.from(instrument.render(128).subarray(0, 128)) }
  }

  it.each(['noise', 'random'] as const)('%s: a seed set and set back between two blocks starts the sequence again, as does a set of the seed it has', (type) => {
    const fresh = instrumentWith(type, 7)
    const first = [fresh.block(), fresh.block()]
    const used = instrumentWith(type, 7)
    for (let block = 0; block < 9; block++) used.block()
    used.instrument.setParam(used.id, 'seed', 3)
    used.instrument.setParam(used.id, 'seed', 7)
    expect([used.block(), used.block()]).toEqual(first)
    for (let block = 0; block < 5; block++) used.block()
    used.instrument.setParam(used.id, 'seed', 7)
    expect([used.block(), used.block()]).toEqual(first)
    // And a seed that differs is another sequence.
    const other = instrumentWith(type, 8)
    expect(other.block()).not.toEqual(first[0])
  })

  it('the sampler keeps its sample through reset(), which is a setting, not state', () => {
    const bank = new SampleBank()
    bank.set({ id: 'ramp', sampleRate: 48000, channels: [Float32Array.from({ length: 1000 }, (_, i) => i / 1000)] })
    const definition = candidateOf('sampler')
    const setup = { sampleRate: 48000, structural: new Float64Array(4), channels: 1, layout: 'mono' as const, quality: 'normal' as const, voiceSalt: 0 }
    const render = (reset: boolean) => {
      const node = definition.create(setup)
      node.setSample?.('ramp')
      const gate = new Float32Array(128).fill(1)
      const out = new Float32Array(128)
      const frame = { values: Float64Array.from(definition.params, (spec) => spec.default), buffers: definition.params.map(() => null), latched: new Uint16Array(4) }
      const io = { inputs: [null, [gate]], outputs: [[out]] }
      const ctx = { frames: 128, hop: 1, sampleRate: 48000, tempo: 120, samples: bank }
      if (reset) {
        node.process(ctx, io, frame)
        node.reset()
      }
      node.process(ctx, io, frame)
      return Array.from(out)
    }
    expect(render(true)).toEqual(render(false))
    expect(render(true)[100]).toBeGreaterThan(0)
  })
})

describe('the envelope declares its tail (ADR-0005 `tailSeconds`) at the values it holds', () => {
  const definition = () => candidateOf('envelope')
  const setupAt = (sampleRate: number) => ({ sampleRate, structural: new Float64Array(4), channels: 1, layout: 'mono' as const, quality: 'normal' as const, voiceSalt: 0 })

  /** Renders a gate held for `heldFrames`, then falling; returns the frames after the fall until the output stays under −80 dB. */
  const tailFrames = (values: readonly number[], sampleRate: number, heldFrames: number): number => {
    const node = definition().create(setupAt(sampleRate))
    const gate = new Float32Array(128)
    const out = new Float32Array(128)
    const frame = { values: Float64Array.from(values), buffers: values.map(() => null), latched: new Uint16Array(4) }
    const io = { inputs: [[gate]], outputs: [[out]] }
    const ctx = { frames: 128, hop: 1, sampleRate, tempo: 120, samples: { get: () => undefined, loopOf: () => undefined } }
    let frameIndex = 0
    let lastLoud = -1
    const limit = heldFrames + Math.ceil(8 * sampleRate)
    while (frameIndex < limit) {
      for (let i = 0; i < 128; i++) gate[i] = frameIndex + i < heldFrames ? 1 : 0
      node.process(ctx, io, frame)
      for (let i = 0; i < 128; i++, frameIndex++) if (frameIndex >= heldFrames && Math.abs(out[i] as number) >= TAIL_LEVEL) lastLoud = frameIndex
    }
    return lastLoud + 1 - heldFrames
  }

  // attack, decay, sustain, release; the gate falling in the attack, the decay and the sustain.
  const cases: ReadonlyArray<readonly [readonly number[], number]> = [
    [[0.01, 0.15, 0.6, 0.25], 48000],
    [[0.001, 0.001, 1, 6], 48000],
    [[0.001, 0.5, 1, 0.001], 44100],
    [[4, 4, 0.2, 2.5], 44100],
    [[0.2, 0.05, 0, 1], 48000],
  ]
  it.each(cases)('has fallen under −80 dB by the declared time (%j at %i Hz)', (values, sampleRate) => {
    const declared = definition().tailSeconds?.(setupAt(sampleRate), Float64Array.from(values)) as number
    expect(declared).toBe(values[3])
    for (const heldFrames of [64, Math.round(0.03 * sampleRate), Math.round(1.5 * sampleRate)]) {
      const measured = tailFrames(values, sampleRate, heldFrames)
      expect(measured, `gate held ${heldFrames} frames`).toBeLessThanOrEqual(Math.ceil(declared * sampleRate))
    }
    // Not a worst case: from full level the release takes about all of it.
    if ((values[2] as number) === 1) expect(tailFrames(values, sampleRate, Math.round(1.5 * sampleRate))).toBeGreaterThan(0.99 * declared * sampleRate)
  }, 60_000)

  it('holds the release inside its range, as the node does, and a value that is not a number is the default', () => {
    const tail = (release: number) => definition().tailSeconds?.(setupAt(48000), Float64Array.from([0.01, 0.15, 0.6, release]))
    expect(tail(100)).toBe(6)
    expect(tail(-1)).toBe(0.001)
    expect(tail(Number.NaN)).toBe(0.25)
  })
})

describe('the harness runs at two sample rates', () => {
  it.each(PART)('%s: some scenarios at 44.1 kHz', (type) => {
    expect(sourceScenariosFor(candidateOf(type)).filter((scenario) => scenario.sampleRate === OTHER_SAMPLE_RATE).length).toBeGreaterThan(5)
  })
})

describe.skipIf(!available)(`step 5's sources and modulators against the nodes of the I0 commit ${I0_COMMIT} and step 1's ports ${STEP1_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  const before = (type: string): V1Definition => step1?.get(type) ?? expect.unreachable(`${STEP1_COMMIT} has no ${type}`)

  it('loses no parameter socket to the latch: the latched parameters had none in v1 either', () => {
    // v1 gave a socket to every parameter with a number that did not opt out (`paramSockets` at I0).
    const v1Sockets = (definition: V1Definition) =>
      definition.paramSockets === false ? [] : definition.params.filter((spec) => spec.options === undefined && spec.socket !== false).map((spec) => `param:${spec.id}`)
    for (const type of PART) expect(paramSockets(candidateOf(type)).map((port) => port.id), type).toEqual(v1Sockets(before(type)))
  })

  describe.each(PART)('%s', (type) => {
    it('renders what the I0 node did: bit for bit, and within 1e-6 under a curve', () => {
      const candidate = candidateOf(type)
      const outcome = compareSources(referenceOf(i0!, type), candidate, { skip: curveOnLatched })
      console.log(`${type}: ${outcome.cases} runs compared against I0, ${outcome.curves} under a curve (${outcome.curvesExact} bit for bit too), ${outcome.curvesLeftOut} under a changed curve left out, ${outcome.skipped.length} left out`)
      expect(outcome.failures).toEqual([])
      expect(outcome.cases).toBeGreaterThan(50)
      expect(outcome.curves).toBeGreaterThan(0)
      // A curve on a parameter in `CHANGED_UNDER_A_CURVE` (ADR-0005 rules 3 and 7) is left out; the others are still compared.
      expect(outcome.curvesLeftOut > 0).toBe(CHANGED_UNDER_A_CURVE[type] !== undefined)
      // Only the latched types have runs the ADR makes differ, and most of their curve runs are still compared.
      if (candidate.params.some((spec) => spec.latch !== undefined)) {
        expect(outcome.skipped.length).toBeGreaterThan(0)
        expect(outcome.skipped.length).toBeLessThan(outcome.curves)
      } else expect(outcome.skipped).toEqual([])
    }, SLOW)

    it.each([true, false])('after reset() renders what a new node renders, bit for bit (the new one with the creation latch: %s)', (creationLatch) => {
      const outcome = compareSourcesReset(candidateOf(type), creationLatch)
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
})
