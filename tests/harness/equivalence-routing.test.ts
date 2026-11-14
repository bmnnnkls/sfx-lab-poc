import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import type { NodeDefinition } from '../../src/core/dsp'
import { CONTROL_PORTS } from '../../src/core/patch'
import { type V1Definition, adaptV1 } from './v1-adapter'
import { CHANGED_UNDER_A_CURVE, I0_COMMIT, STEP1_COMMIT, commitAvailable, keepsCurves, loadDefinitionsAt, loadI0Definitions, referenceOf, patcherShape, v1Metadata, v1PatcherShape } from './equivalence'
import { type RoutingScenario, compareRouting, compareRoutingReset } from './equivalence-routing'

/*
 * Step 4 of the engine PI's I1, the part ported here: the Switch (with its latch), the ends and routing nodes and the two
 * sources the sound batch does not list, against the nodes as I0 had them (`equivalence-routing.ts` says how). `trackIn`
 * was lifted in v1, its copies told their channel of the graph's input by `setChannel`; it is a `layout` node now, its
 * output following `PatchNode.stereo` (the owner's call, ADR-0006 rule 4), so it is compared in mono and in stereo, where
 * the reference is the two lifted copies.
 */

const BATCH = ['switch', 'note', 'midiCC', 'output', 'trackOut', 'returnIn', 'masterIn', 'groupIn', 'send', 'trackAudio', 'trackIn']

/** The types whose v1 node could run in stereo (`PatchNode.stereo`): compared that way too. */
const STEREO = new Set(['trackIn'])

const SLOW = 120_000

const available = commitAvailable(I0_COMMIT) && commitAvailable(STEP1_COMMIT)
const reason = `needs the commits ${I0_COMMIT} (I0, the render reference) and ${STEP1_COMMIT} (I1 step 1, the ports' meanings) in the clone (git fetch --unshallow)`
if (!available) console.warn(`equivalence-routing: skipped, ${reason}`)
const i0 = available ? await loadI0Definitions() : undefined
const step1 = available ? await loadDefinitionsAt(STEP1_COMMIT) : undefined

const ported = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))
const candidateOf = (type: string) => ported.get(type) ?? expect.unreachable(`${type} is not in nodeDefinitions`)

const TRIGGER = 2

/**
 * ADR-0005: a curve on a latched parameter latches nothing, where v1 pulsed on each rise inside the curve. That shows
 * only when the switch is a trigger at some point of the run (in another mode a pulse waits, unseen, for the mode to
 * change, in v1 as in v2), so only those runs are left out; the rule itself is tested natively (`latch.test.ts`).
 */
const skipFor = (type: string) =>
  type !== 'switch'
    ? undefined
    : (scenario: RoutingScenario): string | undefined => {
        const curvedOn = scenario.curved.includes(0)
        const triggerSome = scenario.curved.includes(1) || Math.round(scenario.initial[1] as number) >= TRIGGER || Math.round(scenario.changed[1] as number) >= TRIGGER
        return curvedOn && triggerSome ? 'a curve on `on` latches nothing (ADR-0005), where v1 pulsed on its rises' : undefined
      }

describe('step 4 is ported', () => {
  it('lists the eleven types as ported', () => {
    for (const type of BATCH) {
      expect(ported.has(type), type).toBe(true)
      expect(nodeDefinitions.some((definition) => definition.type === type), type).toBe(true)
    }
  })

  it('declares what the plan says of them (ADR-0005, ADR-0008)', () => {
    const flags = (type: string) => {
      const { generator, sideEffects, blockMode, latencySamples, channels } = candidateOf(type)
      return { generator: generator === true, sideEffects: sideEffects === true, blockMode: blockMode === true, latency: latencySamples, channels }
    }
    expect(flags('switch')).toEqual({ generator: false, sideEffects: false, blockMode: true, latency: undefined, channels: 'mono' })
    expect(flags('note')).toEqual({ generator: true, sideEffects: false, blockMode: false, latency: undefined, channels: 'mono' })
    expect(flags('midiCC')).toEqual({ generator: true, sideEffects: false, blockMode: false, latency: undefined, channels: 'mono' })
    expect(flags('output')).toEqual({ generator: false, sideEffects: true, blockMode: false, latency: undefined, channels: 'mono' })
    for (const type of ['trackOut', 'send', 'trackAudio']) {
      expect(flags(type), type).toEqual({ generator: false, sideEffects: true, blockMode: false, latency: undefined, channels: 'layout' })
    }
    for (const type of ['returnIn', 'masterIn', 'groupIn', 'trackIn']) {
      expect(flags(type), type).toEqual({ generator: false, sideEffects: false, blockMode: false, latency: undefined, channels: 'layout' })
    }
    const on = candidateOf('switch').params[0]
    expect([on?.id, on?.latch, on?.socket, on?.smoothMs]).toEqual(['on', 'rise', false, 0])
    expect(nodeDefinitions.flatMap((definition) => definition.params.filter((spec) => spec.latch !== undefined).map((spec) => `${definition.type}.${spec.id}`)).sort()).toEqual([
      'switch.on',
      // Step 5, part A: the seeded sources reseed on every set (`equivalence-sources.test.ts`).
      'noise.seed', 'noise.voices', 'geiger.seed', 'geiger.voices', 'random.seed', 'random.voices',
    ].sort())
  })
})

describe.skipIf(!available)(`step 4's ports against the nodes of the I0 commit ${I0_COMMIT} and step 1's ports ${STEP1_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  const before = (type: string): V1Definition => step1?.get(type) ?? expect.unreachable(`${STEP1_COMMIT} has no ${type}`)

  describe.each(BATCH)('%s', (type) => {
    it.each(STEREO.has(type) ? [false, true] : [false])('renders and sends what the I0 node did: bit for bit, and within 1e-6 under a curve (stereo %s)', (stereo) => {
      const skip = skipFor(type)
      const outcome = compareRouting(referenceOf(i0!, type), candidateOf(type), { stereo, ...(skip === undefined ? {} : { skip }) })
      console.log(`${type}${stereo ? ' in stereo' : ''}: ${outcome.cases} runs compared against I0, ${outcome.curves} under a curve (${outcome.curvesExact} bit for bit too), ${outcome.curvesLeftOut} under a changed curve left out, ${outcome.skipped.length} left out`)
      expect(outcome.failures).toEqual([])
      expect(outcome.cases).toBeGreaterThan(5)
      expect(outcome.curves > 0).toBe(keepsCurves(candidateOf(type)))
      // A curve on a parameter in `CHANGED_UNDER_A_CURVE` (ADR-0005 rules 3 and 7) is left out; the others are still compared.
      expect(outcome.curvesLeftOut > 0).toBe(CHANGED_UNDER_A_CURVE[type] !== undefined)
      // Only the switch has runs the ADR makes differ, and most of its curve runs are still compared.
      if (type === 'switch') {
        expect(outcome.skipped.length).toBeGreaterThan(0)
        expect(outcome.skipped.length).toBeLessThan(outcome.curves)
      } else expect(outcome.skipped).toEqual([])
    }, SLOW)

    it.each(STEREO.has(type) ? [false, true] : [false])('after reset() renders what a new node renders, bit for bit (stereo %s)', (stereo) => {
      const outcome = compareRoutingReset(candidateOf(type), { stereo })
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
      // Track in handles the layout itself now (the owner's call): the plan gives its output the node's channels, as it gave
      // the lifted copies theirs, so only its instance count changes (one instead of two in stereo).
      expect(native.channels).toBe(type === 'trackIn' ? 'layout' : adapted.channels)
      if (type === 'trackIn') expect(adapted.channels).toBe('lift')
      expect(native.params.map((spec) => spec.id)).toEqual(adapted.params.map((spec) => spec.id))
    })
  })
})
