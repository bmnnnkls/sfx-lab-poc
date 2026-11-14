import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import type { NodeDefinition } from '../../src/core/dsp'
import { CONTROL_PORTS } from '../../src/core/patch'
import { type V1Definition, adaptV1 } from './v1-adapter'
import { CHANGED_UNDER_A_CURVE, I0_COMMIT, STEP1_COMMIT, commitAvailable, keepsCurves, compare, compareReset, loadDefinitionsAt, loadI0Definitions, referenceOf, patcherShape, v1Metadata, v1PatcherShape } from './equivalence'

/*
 * Batch 1 of the engine PI's I1 (step 3): the math, logic, conversion, sample-and-hold and smooth nodes, 31 types, against
 * the nodes as I0 had them (`equivalence.ts` says how). It sits here and not beside the nodes because it reads the harness,
 * and nothing under `src` imports `tests`.
 */

const BATCH = [
  'add', 'multiply', 'invert', 'min', 'max', 'clamp', 'compare', 'subtract', 'divide', 'abs', 'constant',
  'semitonesToRatio', 'ratioToSemitones', 'dbToGain', 'gainToDb', 'hzToMs', 'msToHz',
  'midiToHz', 'hzToMidi',
  'mapRange', 'quantize', 'mix',
  'schmitt', 'edge', 'flipFlop', 'counter', 'clock', 'divider', 'controlDelay',
  'sampleHold', 'smooth',
]

/** A node's fixture is about a hundred runs of 200 blocks, half a second alone; the suite runs beside many others. */
const SLOW = 60_000

const available = commitAvailable(I0_COMMIT) && commitAvailable(STEP1_COMMIT)
// A skip is visible in the run's summary and says why; CI checks out one commit deep, where these commits are not there.
const reason = `needs the commits ${I0_COMMIT} (I0, the render reference) and ${STEP1_COMMIT} (I1 step 1, the ports' meanings) in the clone (git fetch --unshallow)`
if (!available) console.warn(`equivalence-math: skipped, ${reason}`)
// Renders come from the nodes as I0 had them. What a port means (`carries`) is checked against step 1, which declared it on the v1 ports.
const i0 = available ? await loadI0Definitions() : undefined
const step1 = available ? await loadDefinitionsAt(STEP1_COMMIT) : undefined

const ported = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))
const candidateOf = (type: string) => ported.get(type) ?? expect.unreachable(`${type} is not in nodeDefinitions`)

describe('batch 1 is ported', () => {
  it('has 31 distinct types, all listed as ported and all in the registry', () => {
    expect(BATCH).toHaveLength(31)
    expect(new Set(BATCH).size).toBe(31)
    for (const type of BATCH) {
      expect(ported.has(type), type).toBe(true)
      expect(nodeDefinitions.some((definition) => definition.type === type), type).toBe(true)
    }
  })

  it('lists nothing else as ported but the types later steps port, each with its own equivalence test', () => {
    // Step 4: the switch, the ends and routing, note and midiCC (`equivalence-routing.test.ts`); the controls, indicators
    // and analysis (`equivalence-controls.test.ts`).
    const later = ['switch', 'note', 'midiCC', 'output', 'trackOut', 'returnIn', 'masterIn', 'groupIn', 'send', 'trackAudio', 'trackIn']
    const controls = ['control', 'xyPad', 'selector', 'led', 'display', 'bar', 'follower', 'level', 'pitch']
    // Step 5, part A: the sources and modulators (`equivalence-sources.test.ts`).
    const sources = ['oscillator', 'noise', 'geiger', 'sampler', 'envelope', 'lfo', 'perlin', 'random']
    // Step 5, part B: the filters and effects (`equivalence-effects.test.ts`).
    const effects = ['filter', 'comb', 'delay', 'reverb', 'stereoReverb', 'pingPong', 'compressor', 'eq', 'gain', 'pan', 'width', 'monoSum']
    expect(nodeDefinitions.map((definition) => definition.type).sort()).toEqual([...BATCH, ...later, ...controls, ...sources, ...effects].sort())
  })
})

describe.skipIf(!available)(`batch 1 against the nodes of the I0 commit ${I0_COMMIT} and step 1's ports ${STEP1_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  const before = (type: string): V1Definition => step1?.get(type) ?? expect.unreachable(`${STEP1_COMMIT} has no ${type}`)

  describe.each(BATCH)('%s', (type) => {
    it('renders what the I0 node rendered: bit for bit, and within 1e-6 under a curve', () => {
      const outcome = compare(referenceOf(i0!, type), candidateOf(type))
      // Shown by the verbose reporter: how much was compared, and how many of the curve runs were exact although 1e-6 was allowed.
      console.log(`${type}: ${outcome.cases} runs compared against I0, ${outcome.curves} under a curve (${outcome.curvesExact} bit for bit too), ${outcome.curvesLeftOut} under a changed curve left out`)
      expect(outcome.failures).toEqual([])
      // The fixture is not empty: every node has plain runs, and a node with a parameter outside `CHANGED_UNDER_A_CURVE` has curves.
      expect(outcome.cases).toBeGreaterThan(10)
      expect(outcome.curves > 0).toBe(keepsCurves(candidateOf(type)))
      // A curve on a parameter in `CHANGED_UNDER_A_CURVE` (ADR-0005 rules 3 and 7) is left out; the others are still compared.
      expect(outcome.curvesLeftOut > 0).toBe(CHANGED_UNDER_A_CURVE[type] !== undefined)
    }, SLOW)

    it('after reset() renders what a new node renders, bit for bit', () => {
      const outcome = compareReset(candidateOf(type))
      console.log(`${type}: ${outcome.cases} runs compared after reset()`)
      expect(outcome.failures).toEqual([])
      expect(outcome.cases).toBeGreaterThan(0)
    }, SLOW)

    // The v1 definition the rest of the app reads is what it was before the port, `carries` included: the step 1 commit has the
    // v1 nodes with their meanings declared, and the nodes of this batch were the same as at I0 apart from that.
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
