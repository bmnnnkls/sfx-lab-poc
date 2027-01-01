import v8 from 'node:v8'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { GROUP_IN_TYPE, LIVE_INPUTS, MASTER_IN_TYPE, RETURN_IN_TYPE, TRACK_IN_TYPE, requireNodeDefinition } from '../dsp'
import { exampleProjects } from '../examples'
import { type Patch, noteGraphFrom } from '../patch'
import { createDemoProject } from '../examples'
import { SampleBank } from '../sample'
import { diffProject } from '../sync'
import type { RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { type InstrumentVoices, instrumentBuild } from './instrument-build'
import { type GraphPlan, type InstrumentPlan, type PlanNode, type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { type Listening, NO_BYTE } from './silence'

/*
 * What a node listens to (`Listening`, ADR-0008 rules 8 and 9) in every copy of a stage. The numbers that are equal in every copy are
 * made once per plan node and shared; the rest is each copy's own. Every copy is held here against what its own stage holds, worked out
 * again from the plan (`expectListens`), so a copy that reads another copy's data fails:
 *
 * * two copies of one build (voices, lanes) have bytes, switches and masks of their own;
 * * a producer in a stage with no byte of reasons has none in a graph made whole, and one in a graph built over a running graph, so the
 *   place a reader reads at differs between two copies of one plan node;
 * * a node that was bypassed has its pairs in the copy of a voice that may still pass, and none in the copy of a voice that is new.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()
const GRAPH_INPUTS: ReadonlySet<string> = new Set([TRACK_IN_TYPE, RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

/** A stage as it runs, and the stage whose buffers it reads besides its own; `entries` the buffers no node writes that are its entries. */
interface Placed {
  readonly plan: PlanStage
  readonly stage: RunningStage
  readonly up: { readonly plan: PlanStage; readonly stage: RunningStage } | null
  readonly entries: readonly number[] | null
}

/** Each source a node listens to by the plan: the buffer and the port it reaches; once each, or once per port for a routing node. */
const sourcesOf = (node: PlanNode, byPort: boolean): Array<readonly [buffer: number, port: number]> => {
  const all = node.inputs.flatMap((buffer, port) => {
    if (buffer < 0 || requireNodeDefinition(node.type).inputs[port]?.carries !== 'audio') return []
    const sum = node.sums.find((each) => each.target === buffer)
    return (sum === undefined ? [buffer] : [...sum.sources]).map((source) => [source, port] as const)
  })
  return byPort ? all : all.filter(([buffer], k) => all.findIndex(([other]) => other === buffer) === k)
}

/** `listens` is what the stage itself holds for `node`: not what another copy of the node holds. Returns the sources it checked. */
const expectListens = (placed: Placed, node: PlanNode, listens: Listening, byPort: boolean, where: string): number => {
  const sources = sourcesOf(node, byPort)
  for (const list of [listens.bytes, listens.at, listens.switches, listens.paired, listens.scans, listens.scanAt, listens.lives, listens.liveAt, listens.outBits, listens.through, listens.ports]) {
    expect(list.length, where).toBe(sources.length)
  }
  sources.forEach(([buffer, port], k) => {
    const at = `${where} source ${k}`
    const writes = (plan: PlanStage): number => plan.nodes.findIndex((each) => each.outputs.includes(buffer))
    const own = writes(placed.plan)
    const from = own >= 0 ? placed : placed.up !== null && writes(placed.up.plan) >= 0 ? placed.up : null
    const n = own >= 0 ? own : from === null ? -1 : writes(from.plan)
    const producer = from === null ? null : (from.plan.nodes[n] as PlanNode)
    const made = from === null ? null : (from.stage.nodes[n] as RunningStage['nodes'][number])
    const keeps = from !== null && from.stage.reasons.length > 0
    expect(listens.bytes[k] === (keeps ? from.stage.reasons : NO_BYTE), `${at}: its own stage's bytes`).toBe(true)
    expect(listens.at[k], `${at}: the byte's place`).toBe(keeps ? n : 0)
    expect(listens.switches[k] === (made?.switch ?? null), `${at}: its own producer's switch`).toBe(true)
    const pairs = made?.switch?.bypass == null ? [] : (producer?.switch?.bypass?.pairs ?? [])
    expect(listens.paired[k], `${at}: paired`).toBe(pairs.some((pair) => pair.output === buffer) ? 1 : 0)
    // An entry: an insert graph's input node, or the target of a boundary that sums the voices.
    const entry = placed.entries !== null ? (producer === null ? placed.entries.indexOf(buffer) : -1) : producer !== null && own >= 0 && GRAPH_INPUTS.has(producer.type) ? 0 : -1
    if (placed.stage.silence !== null) expect(listens.scans[k] === (entry >= 0 ? placed.stage.silence.entries : NO_BYTE), `${at}: its own stage's scans`).toBe(true)
    expect(listens.scanAt[k], `${at}: the scan's place`).toBe(Math.max(0, entry))
    // A routing node's output: its own stage's masks, and the routing node's own `Listening` in this copy.
    const routes = producer !== null && requireNodeDefinition(producer.type).routing === true && from !== null
    expect(listens.lives[k] === (routes ? from.stage.routing!.lives : listens.lives[k]), `${at}: its own stage's masks`).toBe(true)
    expect(listens.lives[k]!.length, `${at}: masks`).toBe(routes ? from.plan.nodes.length : 0)
    expect(listens.liveAt[k], `${at}: the mask's place`).toBe(routes ? n : 0)
    expect(listens.outBits[k], `${at}: the output's bit`).toBe(routes ? 1 << (LIVE_INPUTS + (producer as PlanNode).outputs.indexOf(buffer)) : 0)
    expect(listens.through[k] !== null, `${at}: through`).toBe(routes)
    if (routes) expectListens({ ...placed, ...from, up: from === placed ? placed.up : null }, producer as PlanNode, listens.through[k] as Listening, true, `${at} through ${(producer as PlanNode).id}`)
    expect(listens.ports[k], `${at}: the port`).toBe(port)
  })
  return sources.length
}

/** Every node of the stage that listens; the sources checked. */
const expectStage = (placed: Placed, where: string): number => {
  let checked = 0
  placed.plan.nodes.forEach((node, n) => {
    const listens = (placed.stage.nodes[n] as RunningStage['nodes'][number]).listens
    if (listens !== null) checked += expectListens(placed, node, listens, false, `${where} ${node.id}`)
  })
  return checked
}

const expectInstrument = (instrument: Instrument, where: string): number => {
  const { plan, global, shared, copies } = instrument.running()
  const up = { plan: plan.global, stage: global }
  const entries = plan.boundaries.filter((boundary) => boundary.kind === 'sum').map((boundary) => boundary.target)
  let checked = expectStage({ plan: plan.shared, stage: shared, up, entries }, `${where} shared`)
  copies.forEach((lanes, slot) => {
    lanes.forEach((stage, lane) => {
      checked += expectStage({ plan: plan.voice, stage, up, entries: null }, `${where} voice ${slot} lane ${lane}`)
    })
  })
  return checked
}

const instrumentOver = (plan: InstrumentPlan, voices: number | InstrumentVoices, running: Instrument | null): Instrument => {
  const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, running === null ? null : running.running()).finish()
  const made = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
  if (running !== null) {
    expect(build.identity).toBe(true)
    made.adopt(running, build)
  }
  return made
}

const fxOver = (plan: GraphPlan, running: FxGraph): FxGraph => {
  const build = fxGraphBuild(plan, RATE, SAMPLES, running.running()).complete()
  expect(build.identity).toBe(true)
  const made = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
  made.adopt(running, build)
  return made
}

const compiled = (patch: Patch): InstrumentPlan => compileInstrumentPlan(patch, { sampleRate: RATE })
const listensOf = (stage: RunningStage, id: string): Listening => stage.byId.get(id)!.listens as Listening

describe('what a node listens to, in every copy', () => {
  it('is its own stage’s, in the shipped instruments and insert graphs made whole, built over themselves, and made whole again', () => {
    let checked = 0
    for (const { id, create } of [...exampleProjects, { id: 'demo', create: createDemoProject }]) {
      for (const command of diffProject(null, create(), true, { sampleRate: RATE })) {
        if (command.type === 'track/add' && command.kind === 'instrument' && command.plan !== undefined) {
          const first = instrumentOver(command.plan, { ...command.voices!, count: 3 }, null)
          checked += expectInstrument(first, `${id} ${command.trackId}`)
          checked += expectInstrument(instrumentOver(command.plan, { ...command.voices!, count: 4 }, first), `${id} ${command.trackId} over`)
          checked += expectInstrument(instrumentOver(command.plan, { ...command.voices!, count: 2 }, null), `${id} ${command.trackId} again`)
        }
        const fx = command.type === 'track/add' ? command.fxPlan : command.type === 'master/setFx' ? command.plan : undefined
        if (fx === undefined) continue
        const first = new FxGraph(fx, RATE, SAMPLES, 120, createNonFiniteCount())
        checked += expectStage({ plan: fx.stage, stage: first.running().stage, up: null, entries: null }, `${id} fx`)
        const over = fxOver(fx, first)
        checked += expectStage({ plan: fx.stage, stage: over.running().stage, up: null, entries: null }, `${id} fx over`)
      }
    }
    expect(checked).toBeGreaterThan(1000)
  }, 60_000)

  /** Two oscillators and a knob into one input, one of the two bypassed; a filter over them, and shared effects over the voices. */
  const layered: Patch = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'a', type: 'oscillator' },
      { id: 'b', type: 'oscillator' },
      { id: 'g', type: 'gain', params: { active: 0 }, whenInactive: 'bypass' },
      { id: 'filt', type: 'filter' },
      { id: 'd', type: 'delay' },
      { id: 'r', type: 'reverb' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>a.param:pitch', 'a.out>filt.in', 'b.out>g.in', 'g.out>filt.in', 'filt.out>d.in', 'd.out>r.in', 'r.out>out.in'],
  )

  it('is its own copy’s in every voice and every unison lane, only the equal numbers shared', () => {
    const plan = compiled(layered)
    const instrument = instrumentOver(plan, { count: 3, unison: { lanes: 2, detune: 10, spread: 0, blend: 1 } }, null)
    expect(expectInstrument(instrument, 'layered')).toBeGreaterThan(10)
    const stages = instrument.running().copies.flat()
    expect(stages.length).toBeGreaterThanOrEqual(6)
    const all = stages.map((stage) => listensOf(stage, 'filt'))
    const first = all[0] as Listening
    for (const listens of all.slice(1)) {
      for (const key of ['at', 'paired', 'scanAt', 'liveAt', 'outBits', 'ports'] as const) expect(listens[key], key).toBe(first[key])
      expect(listens.bytes).not.toBe(first.bytes)
      expect(listens.switches).not.toBe(first.switches)
    }
    // Two sources, and no switch of one copy is in another.
    expect(new Set(all.flatMap((listens) => [...listens.switches])).size).toBe(2 * all.length)
    expect(new Set(all.map((listens) => listens.bytes[0])).size).toBe(all.length)
  })

  it('reads the byte of a global producer where the graph has one, and none where it has none: the place differs between copies of one node', () => {
    // A knob (global, with no byte of reasons in a graph made whole) read at an audio input, after another knob so its place is not 0.
    const plan = compiled(
      noteGraphFrom(
        [
          { id: 'k0', type: 'control' },
          { id: 'k', type: 'control' },
          { id: 'osc', type: 'oscillator' },
          { id: 'amp', type: 'gain' },
          { id: 'ring', type: 'gain' },
          { id: 'd', type: 'delay' },
          { id: 'out', type: 'output' },
        ],
        ['k0.out>amp.param:gain', 'k.out>amp.in', 'osc.out>ring.in', 'amp.out>out.in', 'ring.out>out.in', 'k.out>d.in', 'd.out>out.in'],
      ),
    )
    const k = plan.global.nodes.findIndex((node) => node.id === 'k')
    expect(k).toBeGreaterThan(0)
    const whole = instrumentOver(plan, 2, null)
    const over = instrumentOver(plan, 4, whole)
    const again = instrumentOver(plan, 2, null)
    const places = (instrument: Instrument) => [...instrument.running().copies.map((lanes) => listensOf(lanes[0]!, 'amp').at[0]), listensOf(instrument.running().shared, 'd').at[0]]
    // The three were built from one plan, so from one cache: the first and the last have no byte, the one between has.
    expect(places(whole).every((at) => at === 0)).toBe(true)
    expect(places(over).every((at) => at === k)).toBe(true)
    expect(places(again).every((at) => at === 0)).toBe(true)
    // And none is changed by what was built after it.
    expect(places(whole).every((at) => at === 0)).toBe(true)
    for (const [name, instrument] of [['whole', whole], ['over', over], ['again', again]] as const) expect(expectInstrument(instrument, name)).toBeGreaterThan(4)
  })

  it('knows a paired output only in a copy whose pairs are there: an install where a voice that may pass meets a new one', () => {
    const patch = (whenInactive: 'bypass' | 'off'): Patch => ({ ...layered, nodes: layered.nodes.map((node) => (node.id !== 'g' ? node : { ...node, whenInactive: whenInactive === 'bypass' ? 'bypass' : undefined })) })
    const running = instrumentOver(compiled(patch('bypass')), 2, null)
    running.noteOn(60, 0.9)
    for (let block = 0; block < 20; block++) running.render(BLOCK)
    // From bypass to off: the copy of the voice that sounds may still pass its leftover; the voices that never ran, and the new ones, pass nothing.
    const next = instrumentOver(compiled(patch('off')), 4, running)
    const copies = next.running().copies.map((lanes) => lanes[0]!)
    const paired = copies.map((stage) => [...listensOf(stage, 'filt').paired])
    expect(paired).toContainEqual([0, 1])
    expect(paired).toContainEqual([0, 0])
    copies.forEach((stage, slot) => expect(paired[slot]![1], `slot ${slot}`).toBe(stage.byId.get('g')!.switch!.bypass === null ? 0 : 1))
    expect(expectInstrument(next, 'bypass to off')).toBeGreaterThan(8)
  })

  it('is its own stage’s through routing nodes, made whole and built over itself', () => {
    const plan = compileGraphPlan(
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'g', type: 'gain' },
          { id: 'route', type: 'audioRouter' },
          { id: 'sel', type: 'audioSelector' },
          { id: 'r', type: 'reverb' },
          { id: 'd', type: 'delay' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>route.in', 'route.out>r.in', 'route.out2>sel.in', 'in.out>sel.in', 'in.out>sel.in2', 'sel.out>d.in', 'r.out>out.in', 'd.out>out.in'],
      ),
      { sampleRate: RATE },
      1,
      2,
    )
    const placed = (fx: FxGraph): Placed => ({ plan: plan.stage, stage: fx.running().stage, up: null, entries: null })
    const first = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount())
    const second = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount())
    const over = fxOver(plan, first)
    for (const [name, fx] of [['first', first], ['second', second], ['over', over]] as const) expect(expectStage(placed(fx), name)).toBe(3)
    const of = (fx: FxGraph): Listening => listensOf(fx.running().stage, 'd')
    expect(of(first).through[0]).not.toBe(of(second).through[0])
    // The selector's own sources are one per port, a buffer at two ports twice.
    expect([...(of(first).through[0] as Listening).ports]).toEqual([0, 0, 1])
  })
})

describe('what the plan nodes keep', () => {
  it('holds no build: one dropped is collected while its plan lives on', async () => {
    const plan = compiled(
      noteGraphFrom(
        [
          { id: 'osc', type: 'oscillator' },
          { id: 'sw', type: 'audioSwitch' },
          { id: 'filt', type: 'filter' },
          { id: 'd', type: 'delay' },
          { id: 'out', type: 'output' },
        ],
        ['osc.out>sw.in', 'sw.out>filt.in', 'filt.out>d.in', 'd.out>out.in'],
      ),
    )
    v8.setFlagsFromString('--expose_gc')
    const collect = vm.runInNewContext('gc') as () => void
    // In functions of their own, so no local of this test holds a build. One is dropped unfinished; the last is built over the one before, so the caches hold what its copies made last.
    const dropped = ((): Array<WeakRef<object>> => {
      const pending = instrumentBuild(plan, RATE, 2, SAMPLES)
      pending.advance(8, true)
      const first = instrumentOver(plan, 2, null)
      const second = instrumentOver(plan, 3, first)
      const stages = [first, second].flatMap((each) => [each.running().shared, ...each.running().copies.flat()])
      return [first, second, pending, ...stages, ...stages.map((stage) => stage.reasons), ...stages.flatMap((stage) => stage.nodes.flatMap((node) => [node, ...(node.switch === null ? [] : [node.switch]), ...(node.listens === null ? [] : [node.listens])]))].map((each) => new WeakRef<object>(each))
    })()
    // A `WeakRef` made or read holds its target to the end of the turn. A whole collection: whether a young one frees a dropped build is
    // not stable enough for a test (the build harness measures it, docs/dev/gotchas.md).
    for (let turn = 0; turn < 10 && dropped.some((ref) => ref.deref() !== undefined); turn++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      collect()
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(dropped.map((ref) => ref.deref() === undefined)).toEqual(dropped.map(() => true))
    expect(plan.voice.nodes.length).toBeGreaterThan(0)
  })
})
