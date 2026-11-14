import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import type { NodeDefinition, PortSpec } from '../../src/core/dsp'
import { compileGraphPlan } from '../../src/core/instrument/plan'
import { type V1Definition, adaptV1 } from './v1-adapter'
import { noteGraphFrom, CONTROL_PORTS } from '../../src/core/patch'
import { CHANGED_UNDER_A_CURVE, I0_COMMIT, STEP1_COMMIT, commitAvailable, keepsCurves, loadDefinitionsAt, loadI0Definitions, referenceOf, patcherShape, v1Metadata, v1PatcherShape } from './equivalence'
import { type EffectsScenario, compareEffects, compareEffectsReset } from './equivalence-effects'

/*
 * Step 5 of the engine PI's I1, part B: the filters and effects against the nodes as I0 had them (`equivalence-effects.ts`
 * says how), and what they declare. The lifted ones are compared in stereo too (one instance per channel); the filter and
 * the comb, which read the voice, with a voice and without one.
 */

const BATCH = ['filter', 'comb', 'delay', 'reverb', 'stereoReverb', 'pingPong', 'compressor', 'eq', 'gain', 'pan', 'width', 'monoSum']

/** The types a v1 node could run lifted in stereo (`stereoCapable`): compared that way too. */
const LIFTED = new Set(['filter', 'comb', 'delay', 'compressor', 'eq', 'gain'])
/** The types that read the voice. */
const VOICED = new Set(['filter', 'comb'])
/** The types that size a line or work a coefficient out from the sample rate: compared at 44.1 kHz too. */
const AT_44100 = new Set(['filter', 'comb', 'delay', 'reverb', 'stereoReverb', 'pingPong', 'compressor', 'eq'])

/** The channel policy each keeps: what the adapter gave its v1 node, so the compiled plan is unchanged (ADR-0006 rule 2). */
const POLICY: Readonly<Record<string, string>> = {
  filter: 'lift', comb: 'lift', delay: 'lift', compressor: 'lift', eq: 'lift', gain: 'lift',
  reverb: 'mono',
  stereoReverb: 'layout', pingPong: 'layout', pan: 'layout', width: 'layout', monoSum: 'layout',
}

/** Ports that declare one channel where the adapted v1 port declared none (the plan gave it one channel either way). */
const DECLARED_MONO: ReadonlyArray<readonly [string, 'inputs' | 'outputs', string]> = [
  ['pan', 'inputs', 'in'],
  ['monoSum', 'outputs', 'out'],
]

const SLOW = 600_000

const available = commitAvailable(I0_COMMIT) && commitAvailable(STEP1_COMMIT)
const reason = `needs the commits ${I0_COMMIT} (I0, the render reference) and ${STEP1_COMMIT} (I1 step 1, the ports' meanings) in the clone (git fetch --unshallow)`
if (!available) console.warn(`equivalence-effects: skipped, ${reason}`)
const i0 = available ? await loadI0Definitions() : undefined
const step1 = available ? await loadDefinitionsAt(STEP1_COMMIT) : undefined

const ported = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))
const candidateOf = (type: string): NodeDefinition => ported.get(type) ?? expect.unreachable(`${type} is not in nodeDefinitions`)

/** The channels the plan gives each port and the instance's setup, as `plan.ts` decides them, for a native or an adapted definition. */
const planShape = (definition: NodeDefinition, stereo: boolean, native: boolean) => {
  const policy = definition.channels ?? 'lift'
  const lifted = stereo && policy === 'lift'
  const wide = lifted || (stereo && policy === 'layout' && native)
  const channels = (port: PortSpec) => (port.kind === 'notes' ? 1 : (port.channels ?? (wide ? 2 : 1)))
  const inputs = definition.inputs.map(channels)
  const outputs = definition.outputs.map(channels)
  const two = !lifted && [...inputs, ...outputs].some((count) => count === 2) && policy === 'layout'
  return { lifted, inputs, outputs, setup: two ? 'stereo' : 'mono' }
}

describe('part B of step 5 is ported', () => {
  it('has the twelve types in the registry', () => {
    for (const type of BATCH) {
      expect(ported.has(type), type).toBe(true)
      expect(nodeDefinitions.some((definition) => definition.type === type), type).toBe(true)
    }
    expect(nodeDefinitions.filter((definition) => BATCH.includes(definition.type)).map((definition) => definition.type).sort()).toEqual([...BATCH].sort())
  })

  it('declares what the plan says of them (ADR-0005, ADR-0006, ADR-0008)', () => {
    for (const type of BATCH) {
      const { generator, sideEffects, blockMode, latencySamples, channels, params } = candidateOf(type)
      expect({ type, generator, sideEffects, blockMode, latencySamples, channels }).toEqual({
        type,
        generator: type === 'comb' ? true : undefined,
        sideEffects: undefined,
        blockMode: undefined,
        latencySamples: undefined,
        channels: POLICY[type],
      })
      // Nothing structural (no parameter allocates: the delays' lines and the reverbs' are fixed), nothing latched or
      // bindings-only, and an enum is never ramped.
      for (const spec of params) {
        expect([type, spec.id, spec.structural, spec.latch, spec.bindingsOnly]).toEqual([type, spec.id, undefined, undefined, undefined])
        expect([type, spec.id, spec.smoothMs]).toEqual([type, spec.id, spec.options ? 0 : undefined])
      }
    }
  })

  it('declares a tail where something rings on and a gap where a delay line can hold an echo, at the settings, never Infinity', () => {
    const setup = (sampleRate: number) => ({ sampleRate, structural: new Float64Array(0), channels: 1, layout: 'mono' as const, quality: 'normal' as const, voiceSalt: 0 })
    const at = (type: string, pick: 'tailSeconds' | 'gapSeconds', rate: number, value: (spec: NodeDefinition['params'][number]) => number) =>
      candidateOf(type)[pick]?.(setup(rate), Float64Array.from(candidateOf(type).params, value))
    const defaults = (pick: 'tailSeconds' | 'gapSeconds') => Object.fromEntries(BATCH.map((type) => [type, at(type, pick, 48000, (spec) => spec.default)]))
    expect(defaults('tailSeconds')).toEqual({
      filter: expect.closeTo(0.0041, 4),
      comb: expect.closeTo(5.51, 2),
      delay: expect.closeTo(3.48, 2),
      reverb: expect.closeTo(2.87, 2),
      stereoReverb: expect.closeTo(2.93, 2),
      pingPong: expect.closeTo(4.59, 2),
      compressor: undefined,
      eq: expect.closeTo(0.0206, 4),
      gain: undefined,
      pan: undefined,
      width: undefined,
      monoSum: undefined,
    })
    const gaps = defaults('gapSeconds')
    expect(gaps).toEqual({ ...Object.fromEntries(BATCH.map((type) => [type, undefined])), delay: 0.3, pingPong: 0.3 })
    for (const type of BATCH) {
      for (const value of [(spec: NodeDefinition['params'][number]) => spec.max, (spec: NodeDefinition['params'][number]) => spec.min, () => Number.NaN]) {
        for (const pick of ['tailSeconds', 'gapSeconds'] as const) {
          const seconds = at(type, pick, 44100, value)
          if (seconds !== undefined) expect([type, pick, Number.isFinite(seconds) && seconds >= 0 && seconds <= 30]).toEqual([type, pick, true])
        }
      }
    }
  })
})

describe.skipIf(!available)(`part B's ports against the nodes of the I0 commit ${I0_COMMIT} and step 1's ports ${STEP1_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  const before = (type: string): V1Definition => step1?.get(type) ?? expect.unreachable(`${STEP1_COMMIT} has no ${type}`)

  it.each(BATCH)('%s: the plan gives every port and the instance the channels the adapter gave them, in mono and under a stray PatchNode.stereo', (type) => {
    const native = candidateOf(type)
    // The adapter's view of the same node at step 1: its v1 definition, adapted.
    const adapted = adaptV1(before(type))
    for (const stereo of [false, true]) {
      expect([type, stereo, planShape(native, stereo, true)]).toEqual([type, stereo, planShape(adapted, stereo, false)])
      // The real plan of a graph of that one node agrees with the shape.
      const built = noteGraphFrom([{ id: 'n', type }], [])
      const patch = { ...built, nodes: built.nodes.map((node) => (stereo ? { ...node, stereo: true } : node)) }
      const plan = compileGraphPlan(patch, { sampleRate: 48000 })
      const node = plan.stage.nodes[0]
      expect(node?.lifted).toBe(planShape(native, stereo, true).lifted)
      expect(node?.outputs.map((slot) => plan.buffers[slot]?.channels)).toEqual(planShape(native, stereo, true).outputs)
      expect(node?.setups[0]?.layout).toBe(planShape(native, stereo, true).setup)
    }
  })

  describe.each(BATCH)('%s', (type) => {
    const shapes = [
      ...(VOICED.has(type) ? [{ stereo: false, voice: true, sampleRate: 48000 }, { stereo: false, voice: false, sampleRate: 48000 }] : [{ stereo: false, voice: false, sampleRate: 48000 }]),
      ...(LIFTED.has(type) ? [{ stereo: true, voice: VOICED.has(type), sampleRate: 48000 }] : []),
      // At 44.1 kHz, the nodes that size a line or work a coefficient out from the rate: the combinations, the tails and the non-finite runs.
      ...(AT_44100.has(type) ? [{ stereo: false, voice: VOICED.has(type), sampleRate: 44100, only: (scenario: EffectsScenario) => scenario.frames.length > 1 || scenario.tail || scenario.nonFinite }] : []),
    ]

    it.each(shapes)('renders what the I0 node did: bit for bit, and within 1e-6 under a curve (stereo $stereo, voice $voice, $sampleRate Hz)', (options) => {
      const outcome = compareEffects(referenceOf(i0!, type), candidateOf(type), options)
      const skipped = outcome.divergent.reduce((sum, line) => sum + Number(/: (\d+) frames skipped/.exec(line)?.[1] ?? 0), 0)
      console.log(`${type}${options.stereo ? ' in stereo' : ''}${options.voice ? ' with a voice' : ''} at ${options.sampleRate} Hz: ${outcome.cases} runs compared against I0, ${outcome.curves} under a curve (${outcome.curvesExact} bit for bit too), ${outcome.curvesLeftOut} under a changed curve left out; ${outcome.nonFiniteInputs} with frames in that aren't finite; ${outcome.divergent.length} runs with ${skipped} frames skipped where the I0 output isn't finite`)
      expect(outcome.failures).toEqual([])
      // The runs with frames in that aren't finite are there, and compared at every frame the I0 node rendered finite.
      expect(outcome.nonFiniteInputs).toBeGreaterThan(0)
      expect(outcome.cases).toBeGreaterThan(5)
      // Every curve run is compared, or left out when it moves a parameter in `CHANGED_UNDER_A_CURVE` (ADR-0005 rules 3 and 7). The
      // runs at 44.1 kHz are the combinations, which move every parameter at once, so only the full fixture keeps the others.
      expect(outcome.curves + outcome.curvesLeftOut > 0).toBe(candidateOf(type).params.length > 0)
      if (options.only === undefined) expect(outcome.curves > 0).toBe(keepsCurves(candidateOf(type)))
      expect(outcome.curvesLeftOut > 0).toBe(CHANGED_UNDER_A_CURVE[type] !== undefined)
    }, SLOW)

    it.each(shapes)('after reset() renders what a new node renders, bit for bit (stereo $stereo, voice $voice, $sampleRate Hz)', (options) => {
      const outcome = compareEffectsReset(candidateOf(type), options)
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
      const declared = (side: 'inputs' | 'outputs') => (port: PortSpec) => {
        if (!DECLARED_MONO.some(([t, s, id]) => t === type && s === side && id === port.id)) return port
        // Declared mono where the adapter left it to the node, which in a `layout` node it adapted gave one channel anyway.
        expect(port.channels).toBe(1)
        const { channels: _channels, ...rest } = port
        return rest
      }
      expect(native.inputs.map(declared('inputs'))).toStrictEqual(adapted.inputs)
      expect(native.outputs.map(declared('outputs'))).toStrictEqual(adapted.outputs)
      expect(native.channels).toBe(adapted.channels)
      expect(native.params.map((spec) => spec.id)).toEqual(adapted.params.map((spec) => spec.id))
    })
  })
})
