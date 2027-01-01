import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, type DspNode, MAX_BLOCK_FRAMES, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ProcessContext, nodeDefinitions, requireNodeDefinition } from '../dsp'
import { Engine } from '../engine'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type ModuleDefinition, type Patch, type PatchConnection, type PatchNode, createDefaultFxGraph, createDefaultNoteGraph, flattenPatch, flattenScopes, noteGraphFrom } from '../patch'
import { type Project, defaultVoiceSettings } from '../project'
import { createDemoProject } from '../examples'
import { SampleBank } from '../sample'
import { diffProject } from '../sync'
import { instantiateStage, stageContext } from './executor'
import { FxGraph } from './fx-graph'
import { Instrument } from './instrument'
import { listensForSilence } from './plan-dormancy'
import { type InstrumentPlan, type PlanNode, type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { readFlags } from './plan-reads'
import { BufferPool, BufferTable, type PlanBuffer } from './pool'
import { createNonFiniteCount } from './sanitize'
import { VoiceRun } from './voice-run'

/*
 * The outputs nothing reads (ADR-0005 `NodeIO.read`, I4b decision 14): which of a plan's outputs have a reader, the scratch buffer a
 * node's others share, and that nothing hears it. A reader the plan missed would be a wrong sound without an error, so the sound is
 * checked by poison too: every output marked unread is filled with NaN after its node's turn, and the render must not change by a bit.
 * A node that may stop when nothing arrives is not poisoned: the check before that stop reads all its outputs (ADR-0008 rule 8).
 */

const RATE = 48000
const BLOCK = 128

const bits = (view: Float32Array): Uint32Array => new Uint32Array(view.buffer, view.byteOffset, view.length)
const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = bits(a)
  const y = bits(b)
  return x.length === y.length && x.every((word, i) => word === y[i])
}

const NOTE_OUTPUTS = requireNodeDefinition('note').outputs.map((port) => port.id)
const stagesOf = (plan: InstrumentPlan): PlanStage[] => [plan.global, plan.voice, plan.shared]
const nodeOf = (plan: InstrumentPlan, id: string): PlanNode => stagesOf(plan).flatMap((stage) => stage.nodes).find((each) => each.id === id) as PlanNode
/** The outputs of node `id` the plan marks as read, by port id. */
const readOf = (plan: InstrumentPlan, id: string): string[] => {
  const node = nodeOf(plan, id)
  return requireNodeDefinition(node.type).outputs.flatMap((port, p) => (node.read[p] === 1 ? [port.id] : []))
}

/** Whether an instance handed `io` may stop when nothing arrives (`listensForSilence`, by the inputs it has). */
const asked = (definition: NodeDefinition, io: NodeIO): boolean =>
  definition.params.some((param) => param.id === ACTIVE_PARAM) && listensForSilence({ inputs: io.inputs.map((views) => (views === null ? -1 : 0)), switch: {} as PlanNode['switch'] }, definition)

/** `run` with every output its `NodeIO.read` marks unread (of a node the check before a stop never reads) filled with NaN after each turn of every node made meanwhile; returns how many were. */
const poisoned = (run: () => void): number => {
  let filled = 0
  const restore: Array<() => void> = []
  for (const definition of nodeDefinitions as Array<{ -readonly [K in keyof NodeDefinition]: NodeDefinition[K] }>) {
    if (definition.outputs.length === 0) continue
    const create = definition.create
    restore.push(() => void (definition.create = create))
    definition.create = (setup: NodeSetup): DspNode => {
      const node = create(setup)
      const process = node.process.bind(node)
      node.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
        process(context, io, params)
        if (asked(definition, io)) return
        for (let p = 0; p < io.outputs.length; p++) {
          if (io.read[p] === 1) continue
          filled++
          for (const view of io.outputs[p] as readonly Float32Array[]) view.fill(Number.NaN)
        }
      }
      return node
    }
  }
  try {
    run()
  } finally {
    for (const back of restore) back()
  }
  return filled
}

type Spec = { id: string; type: string; params?: Record<string, number> }
const VOICE: Spec[] = [
  { id: 'note', type: 'note' },
  { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
  { id: 'env', type: 'envelope', params: { attack: 0.005, release: 0.02 } },
  { id: 'amp', type: 'gain', params: { gain: 0.3 } },
  { id: 'out', type: 'output' },
]
const WIRES = ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in']
const USUAL = ['pitch', 'gate']
const voice = (nodes: Spec[] = [], wires: string[] = [], without: string[] = []): Patch => noteGraphFrom([...VOICE, ...nodes], [...WIRES.filter((each) => !without.includes(each)), ...wires])
const withNodes = (patch: Patch, nodes: PatchNode[], wires: string[]): Patch => ({ nodes: [...patch.nodes, ...nodes], connections: [...patch.connections, ...noteGraphFrom([], wires).connections] })
const withRoute = (patch: Patch, from: string, to: string): Patch => {
  const [fromNode, fromPort] = from.split('.') as [string, string]
  const [toNode, toPort] = to.split('.') as [string, string]
  const wire: PatchConnection = { id: 'route', from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort }, role: 'route', depth: 0.3 }
  return { ...patch, connections: [...patch.connections, wire] }
}
const module = (id: string, patch: Patch, inputs: Array<[string, string, string]>, outputs: Array<[string, string, string]>): ModuleDefinition => ({
  id,
  name: id,
  patch,
  inputs: inputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
  outputs: outputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
  knobs: [],
})
const use = (id: string, moduleId: string, extra: Partial<PatchNode> = {}): PatchNode => ({ id, type: 'module', moduleId, x: 0, y: 0, params: {}, ...extra })
const GAIN_MODULE = module('gain', noteGraphFrom([{ id: 'g', type: 'gain' }], []), [['in', 'g', 'in']], [['out', 'g', 'out']])
const NOTE_MODULE = module('notes', noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'o', type: 'oscillator' }], ['n.pitch>o.param:pitch']), [], [['vel', 'n', 'velocity'], ['out', 'o', 'out']])
/** Its inner path crosses into the shared stage: a filter (voice) into a delay (shared). */
const ACROSS_MODULE = module('across', noteGraphFrom([{ id: 'f', type: 'filter' }, { id: 'd', type: 'delay' }], ['f.out>d.in']), [['in', 'f', 'in']], [['out', 'd', 'out']])

const planOf = (patch: Patch, modules: ModuleDefinition[] = []): InstrumentPlan => {
  const scoped = flattenScopes(patch, modules)
  return compileInstrumentPlan(scoped.patch, { sampleRate: RATE, ...(scoped.scopes.length > 0 ? { scopes: scoped.scopes } : {}) })
}

/** The instrument of `plan` through two chords with their releases, a wheel bend and 128-, 100- and 7-frame renders. */
const render = (plan: InstrumentPlan): Float32Array => {
  const expression = { bend: 0, bendRange: 2, pressure: 0, cc: new Float32Array(128) }
  const instrument = new Instrument(plan, RATE, defaultVoiceSettings(4), new SampleBank(), undefined, expression, createNonFiniteCount(), new VoiceRun())
  const out: number[] = []
  const blocks = (count: number, frames: number): void => {
    for (let b = 0; b < count; b++) for (const channel of instrument.render(frames)) out.push(...channel.subarray(0, frames))
  }
  for (const pitch of [48, 55, 60]) instrument.noteOn(pitch, 0.3 + pitch / 100)
  blocks(20, 128)
  expression.bend = 0.7
  expression.pressure = 0.4
  blocks(7, 100)
  for (const pitch of [48, 55]) instrument.noteOff(pitch)
  instrument.noteOn(72, 0.9)
  instrument.noteOn(74, 0.2)
  blocks(30, 7)
  expression.bend = -0.2
  blocks(40, 128)
  return Float32Array.from(out)
}

/** Each kind of reader, with the read outputs its one wire makes of `node`'s. */
const KINDS: ReadonlyArray<readonly [string, Patch, ModuleDefinition[], string, string[]]> = [
  ['an input', voice([{ id: 'm', type: 'multiply' }], ['note.velocity>m.a', 'm.out>osc.param:detune']), [], 'note', [...USUAL, 'velocity']],
  ['a sum', voice([], ['note.random>amp.in']), [], 'note', [...USUAL, 'random']],
  ['a table\'s binding', voice([], ['note.velocity>amp.param:gain']), [], 'note', [...USUAL, 'velocity']],
  ['a table\'s route', withRoute(voice(), 'note.age', 'amp.param:gain'), [], 'note', [...USUAL, 'age']],
  ['a node\'s switch', voice([], ['note.velocity>osc.param:active']), [], 'note', [...USUAL, 'velocity']],
  ['a sink, for the mix', voice([], ['note.bend>out.in']), [], 'note', [...USUAL, 'bend']],
  ['an indicator', voice([{ id: 'show', type: 'display' }], ['note.pressure>show.in']), [], 'note', [...USUAL, 'pressure']],
  ['a node no sink reads', voice([{ id: 'spare', type: 'gain' }], ['note.slide>spare.in']), [], 'note', [...USUAL, 'slide']],
  ['a `sum` boundary', voice([{ id: 'd', type: 'delay', params: { mix: 0.5 } }], ['note.random>d.in', 'd.out>out.in']), [], 'note', [...USUAL, 'random']],
  ['a `newest` boundary', voice([{ id: 'd', type: 'delay' }], ['amp.out>d.in', 'd.out>out.in', 'note.velocity>d.param:mix'], ['amp.out>out.in']), [], 'note', [...USUAL, 'velocity']],
  ['a voice reading the global stage', voice([{ id: 'xy', type: 'xyPad' }], ['xy.y>amp.param:gain']), [], 'xy', ['y']],
  ['the shared stage reading the global stage', voice([{ id: 'xy', type: 'xyPad' }, { id: 'd', type: 'delay' }], ['amp.out>d.in', 'd.out>out.in', 'xy.y>d.param:mix'], ['amp.out>out.in']), [], 'xy', ['y']],
  ['a use\'s switch', withNodes(voice([], [], ['amp.out>out.in']), [use('u', 'gain')], ['amp.out>u.in', 'u.out>out.in', 'note.velocity>u.param:active']), [GAIN_MODULE], 'note', [...USUAL, 'velocity']],
  ['the switch of a use no member of which is heard', withNodes(voice(), [use('u', 'gain')], ['amp.out>u.in', 'note.velocity>u.param:active']), [GAIN_MODULE], 'note', [...USUAL, 'velocity']],
  ['a use\'s bypass pair', withNodes(voice(), [use('u', 'gain', { params: { active: 0 }, whenInactive: 'bypass' })], ['note.bend>u.in', 'u.out>out.in']), [GAIN_MODULE], 'note', [...USUAL, 'bend']],
  ['a use\'s bypass pair of two sources', withNodes(voice(), [use('u', 'gain', { params: { active: 0 }, whenInactive: 'bypass' })], ['note.bend>u.in', 'note.random>u.in', 'u.out>out.in']), [GAIN_MODULE], 'note', [...USUAL, 'bend', 'random']],
  ['a use\'s pair across the stages', withNodes(voice(), [use('u', 'across', { params: { active: 0 }, whenInactive: 'bypass' })], ['note.random>u.in', 'u.out>out.in']), [ACROSS_MODULE], 'note', [...USUAL, 'random']],
  ['a use\'s boundary point nothing outside reads', withNodes(voice(), [use('u', 'notes')], ['u.out>out.in']), [NOTE_MODULE], 'u/n', ['pitch', 'velocity']],
]

describe('what reads an output', () => {
  for (const [kind, patch, modules, id, expected] of KINDS) {
    it(`${kind}: marked, the others not, and the sound is the same with the others poisoned`, () => {
      const plan = planOf(patch, modules)
      expect(readOf(plan, id).sort()).toEqual([...expected].sort())
      const plain = render(plan)
      expect(plain.some((frame) => frame !== 0)).toBe(true)
      let wild: Float32Array = new Float32Array(0)
      expect(poisoned(() => void (wild = render(planOf(patch, modules))))).toBeGreaterThan(100)
      expect(sameBits(wild, plain)).toBe(true)
    })
  }

  it('a wire the plan reads nothing by is no reader: a port the reader has not, a route into a parameter that takes none, a structural parameter', () => {
    const plan = planOf(withRoute(voice([{ id: 'm', type: 'add' }], ['note.velocity>m.nothing']), 'note.bend', 'm.param:b'))
    expect(readOf(plan, 'note').sort()).toEqual([...USUAL].sort())
    const graph = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'xy', type: 'xyPad' }, { id: 'd', type: 'reverb' }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>out.in', 'xy.out>d.param:mix', 'xy.y>d.param:spread'])
    expect(requireNodeDefinition('reverb').params.find((spec) => spec.id === 'spread')?.structural).toBe(true)
    expect(compileGraphPlan(graph, { sampleRate: RATE }).stage.nodes.find((node) => node.id === 'xy')!.read).toEqual([1, 0])
  })

  it('a plan whose outputs are read from outside it (dormancy `off`, a note graph\'s helpers) reads every one', () => {
    const helpers = noteGraphFrom([{ id: 'l', type: 'lfo' }, { id: 'xy', type: 'xyPad' }], [])
    expect(compileGraphPlan(helpers, { sampleRate: RATE, dormancy: 'off' }).stage.nodes.map((node) => node.read)).toEqual([[1, 1], [1, 1]])
    expect(compileGraphPlan(helpers, { sampleRate: RATE }).stage.nodes.map((node) => node.read)).toEqual([[0, 0], [0, 0]])
  })

  it('the flags a node holds are shared by every node of the same ones', () => {
    expect(readFlags([1, 0, 1])).toEqual(Uint8Array.of(1, 0, 1))
    expect(readFlags([1, 0, 1])).toBe(readFlags([1, 0, 1]))
    expect(readFlags([0, 1])).not.toEqual(readFlags([0, 0, 1]))
    expect(readFlags([])).toEqual(new Uint8Array(0))
  })
})

describe('the Note node by what reads it', () => {
  it('every output wired, or any one alone: bit for bit what it renders where every output is written (a plan that reads them all)', () => {
    const wiresOf = (ids: readonly string[]): string[] => ids.map((id) => `note.${id}>out.in`)
    for (const ids of [NOTE_OUTPUTS, ...NOTE_OUTPUTS.map((id) => [id])]) {
      const patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], wiresOf(ids))
      const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
      expect(readOf(plan, 'note')).toEqual(NOTE_OUTPUTS.filter((id) => ids.includes(id)))
      const all = compileInstrumentPlan(patch, { sampleRate: RATE, dormancy: 'off' })
      expect(readOf(all, 'note')).toEqual(NOTE_OUTPUTS)
      expect(sameBits(render(plan), render(all)), ids.join()).toBe(true)
    }
  })
})

/** The frames a buffer's channels take in its region, [from, to). */
const spanOf = (buffer: PlanBuffer): readonly [number, number] => [buffer.offset, buffer.offset + buffer.channels * MAX_BLOCK_FRAMES]

/** Every stage of every plan a project's commands carry, as the engine receives them, with the plan's buffers. */
const plansOf = (project: Project): Array<{ readonly name: string; readonly stages: PlanStage[]; readonly buffers: readonly PlanBuffer[]; readonly voiceFrames: number; readonly graphFrames: number }> =>
  diffProject(null, project, true, { sampleRate: RATE }).flatMap((command) => {
    if (!('plan' in command) || command.plan === undefined) return []
    const plan = command.plan as Partial<InstrumentPlan> & { readonly stage?: PlanStage; readonly buffers: readonly PlanBuffer[]; readonly voiceFrames: number; readonly graphFrames: number }
    const stages = [plan.stage, plan.global, plan.voice, plan.shared].filter((stage) => stage !== undefined)
    return [{ name: `${command.type} ${'trackId' in command ? command.trackId : ''}`, stages, buffers: plan.buffers, voiceFrames: plan.voiceFrames, graphFrames: plan.graphFrames }]
  })

const projects = async (): Promise<Array<readonly [string, Project]>> => [
  ...exampleProjects.map((example) => [example.id, example.create()] as const),
  ['demo', createDemoProject()] as const,
  ['starters', (await loadFactoryModule()).createStarters()] as const,
]

describe('the scratch buffer', () => {
  it('is shared by a node\'s unread outputs and by nothing else: no two buffers of any shipped plan overlap but those, and each lies in its region', async () => {
    let shared = 0
    for (const [label, project] of await projects()) {
      for (const { name, stages, buffers, voiceFrames, graphFrames } of plansOf(project)) {
        const groupOf = new Map<number, string>()
        for (const stage of stages) for (const node of stage.nodes) node.outputs.forEach((buffer, p) => void (node.read[p] === 0 && groupOf.set(buffer, node.id)))
        for (const region of ['graph', 'voice'] as const) {
          const placed = buffers.flatMap((buffer, index) => (buffer.region === region ? [{ index, span: spanOf(buffer) }] : [])).sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1])
          let end = 0
          placed.forEach(({ index, span }, k) => {
            end = Math.max(end, span[1])
            for (let l = k + 1; l < placed.length; l++) {
              const other = placed[l] as (typeof placed)[number]
              if (other.span[0] >= span[1]) break
              shared++
              expect(groupOf.get(index), `${label} ${name}: buffers ${index} and ${other.index}`).toBeDefined()
              expect(groupOf.get(index), `${label} ${name}: buffers ${index} and ${other.index}`).toBe(groupOf.get(other.index))
            }
          })
          expect(end, `${label} ${name}`).toBe(region === 'graph' ? graphFrames : voiceFrames)
        }
      }
    }
    expect(shared).toBeGreaterThan(1000)
  })

  it('is a generator\'s: a node that may stop when nothing arrives keeps a buffer for each unread output, as a node of one unread output does', () => {
    // All unread: a compressor's `out` and `gr`, with its input wired and without; a Geiger's `out` and `trigger`. The LFO's `out` alone.
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'c', type: 'compressor' }, { id: 'free', type: 'compressor' }, { id: 'ge', type: 'geiger' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>c.in', 'in.out>g.in', 'l.uni>g.param:gain', 'g.out>out.in'])
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 2, 2)
    const at = (id: string) => plan.stage.nodes.find((node) => node.id === id)!.outputs.map((buffer) => plan.buffers[buffer] as PlanBuffer)
    const apart = ([a, b]: PlanBuffer[]): boolean => spanOf(a!)[1] <= b!.offset || spanOf(b!)[1] <= a!.offset
    expect(at('c').map((buffer) => buffer.channels)).toEqual([2, 1])
    expect([at('c'), at('free'), at('ge'), at('l')].map(apart)).toEqual([true, false, false, true])
    for (const { name, stages, buffers } of plansOf(createDemoProject())) {
      for (const stage of stages) {
        for (const node of stage.nodes) {
          if (!listensForSilence(node, requireNodeDefinition(node.type))) continue
          node.outputs.forEach((a, p) => node.outputs.slice(p + 1).forEach((b) => expect(apart([buffers[a] as PlanBuffer, buffers[b] as PlanBuffer]), `${name}: ${node.id}`).toBe(true)))
        }
      }
    }
  })

  it('takes the room of the widest of its buffers, whichever comes first, and closes the gaps the others leave, per region', () => {
    const table = new BufferTable()
    const [a, b, c, d, e, f] = [table.add('voice', 1), table.add('voice', 1), table.add('graph', 2), table.add('voice', 3), table.add('voice', 1), table.add('graph', 1)]
    table.share([[b, d]])
    const at = (index: number): number => (table.buffers[index] as PlanBuffer).offset / MAX_BLOCK_FRAMES
    // `d` (three channels) lies over `b` (one), which comes first: three blocks of frames there, then `e`.
    expect([a, b, d, e].map(at)).toEqual([0, 1, 1, 4])
    expect([c, f].map(at)).toEqual([0, 2])
    expect([table.voiceFrames, table.graphFrames]).toEqual([5 * MAX_BLOCK_FRAMES, 3 * MAX_BLOCK_FRAMES])
    expect(table.buffers.map((buffer) => buffer.channels)).toEqual([1, 1, 2, 3, 1, 1])
  })

  it('is not among what a switch fades and clears; every output of a node that may stop when nothing arrives is', () => {
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'c', type: 'compressor' }, { id: 'l', type: 'lfo' }, { id: 'out', type: 'trackOut' }], ['in.out>c.in', 'l.uni>c.param:mix', 'c.out>out.in'])
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const stage = instantiateStage(plan.stage, plan.buffers, new BufferPool(plan.graphFrames, 0, 0), stageContext(RATE, new SampleBank()))
    const outputsOf = (id: string): number => stage.byId.get(id)!.switch!.outputs.length
    expect([outputsOf('c'), outputsOf('l')]).toEqual([2, 1])
  })

  it('is heard by nothing: the shipped projects, every track\'s notes and scenes, bit for bit with every unread output poisoned', async () => {
    const play = (project: Project): Float32Array => {
      const engine = new Engine(RATE)
      for (const command of diffProject(null, project)) engine.apply(command)
      const out = new Float32Array(150 * BLOCK * 2)
      const tracks = project.tracks.filter((track) => track.kind === 'instrument').map((track) => track.id)
      for (let block = 0; block < 150; block++) {
        if (block === 2 || block === 40) for (const trackId of tracks) for (const pitch of [48, 55, 60]) engine.apply({ type: 'track/noteOn', trackId, note: { sourceId: 'reads', channel: 0, noteId: `${pitch}-${block}` }, pitch: pitch + block / 10, velocity: 0.3 + block / 100 })
        if (block === 60) for (const trackId of tracks) for (const pitch of [48, 55, 60]) engine.apply({ type: 'track/noteOff', trackId, note: { sourceId: 'reads', channel: 0, noteId: `${pitch}-2` } })
        engine.render(out.subarray(block * BLOCK * 2, block * BLOCK * 2 + BLOCK), out.subarray(block * BLOCK * 2 + BLOCK, (block + 1) * BLOCK * 2))
      }
      return out
    }
    for (const [label, project] of await projects()) {
      const plain = play(project)
      expect(plain.some((frame) => frame !== 0), label).toBe(true)
      let wild: Float32Array = new Float32Array(0)
      expect(poisoned(() => void (wild = play(project))), label).toBeGreaterThan(1000)
      expect(sameBits(wild, plain), label).toBe(true)
    }
  }, 60_000)
})

describe('an install', () => {
  // The velocity on the amp, and not; a gate read by a second envelope, and not: each output gains or loses its reader at the install.
  const env2: Spec = { id: 'env2', type: 'envelope', params: { attack: 0.01, decay: 0.2, sustain: 0.7 } }
  const bare = (): Patch => voice([env2, { id: 'spare', type: 'multiply' }])
  const wired = (): Patch => voice([env2, { id: 'spare', type: 'multiply' }], ['note.velocity>amp.param:gain', 'note.random>osc.param:detune', 'note.frequency>spare.a'])
  /** The same patch with every output of the Note node read besides, by a node nothing hears: the twin the engine never skipped anything for. */
  const full = (patch: Patch): Patch => {
    const nodes = NOTE_OUTPUTS.map((id): PatchNode => ({ id: `read-${id}`, type: 'gain', x: 0, y: 0, params: {} }))
    return withNodes(patch, nodes, NOTE_OUTPUTS.map((id) => `note.${id}>read-${id}.in`))
  }
  const played = (first: Patch, then: Patch): { readonly out: Float32Array; readonly kept: boolean } => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: first, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(4) })
    for (const [pitch, velocity] of [[48, 0.3], [55, 0.6], [60, 0.9]] as const) engine.apply({ type: 'track/noteOn', trackId: 't', note: { sourceId: 'reads', channel: 0, noteId: `${pitch}` }, pitch, velocity })
    const out = new Float32Array(90 * BLOCK)
    const right = new Float32Array(BLOCK)
    const noteOf = (): unknown => {
      const instrument = (engine as unknown as { tracks: Map<string, { effectivePatch(): Instrument }> }).tracks.get('t')!.effectivePatch()
      return instrument.running().copies[0]![0]!.byId.get('note')!.runs[0]
    }
    let before: unknown = null
    for (let block = 0; block < 90; block++) {
      if (block === 30) {
        before = noteOf()
        engine.apply({ type: 'track/setPatch', trackId: 't', patch: flattenPatch(then, []) })
      }
      engine.render(out.subarray(block * BLOCK, (block + 1) * BLOCK), right)
    }
    return { out, kept: before === noteOf() }
  }

  for (const [label, first, then] of [['gains readers', bare, wired], ['loses readers', wired, bare]] as const) {
    it(`an output that ${label}, its Note node kept under held notes: as where every output was read all along, and nothing hears the scratch`, () => {
      const plain = played(first(), then())
      const twin = played(full(first()), full(then()))
      expect([plain.kept, twin.kept]).toEqual([true, true])
      expect(sameBits(plain.out, twin.out)).toBe(true)
      // The install is heard: the velocities and the random detune move the chord.
      expect(sameBits(plain.out, played(first(), first()).out)).toBe(false)
      let wild: Float32Array = new Float32Array(0)
      expect(poisoned(() => void (wild = played(first(), then()).out))).toBeGreaterThan(100)
      expect(sameBits(wild, plain.out)).toBe(true)
    })
  }

  it('the gate, unread before: no dip in the held notes as it gains a reader, only at the next note', () => {
    // A trigger taken long ago is no new one: the second envelope's gate is high from its first frame with no edge inside the block.
    const gateless = (): Patch => voice([env2], ['amp.out>out.in'], WIRES.filter((wire) => wire !== 'amp.out>out.in' && wire !== 'osc.out>amp.in' && wire !== 'note.pitch>osc.param:pitch'))
    const gated = (): Patch => voice([env2], ['note.gate>env2.gate', 'env2.out>amp.cv', 'amp.out>out.in'], WIRES.filter((wire) => wire !== 'amp.out>out.in' && wire !== 'osc.out>amp.in' && wire !== 'note.pitch>osc.param:pitch'))
    expect(readOf(planOf(gateless()), 'note')).toEqual(['pitch'])
    expect(readOf(planOf(gated()), 'note')).toEqual(['pitch', 'gate'])
    const plain = played(gateless(), gated())
    expect(sameBits(plain.out, played(full(gateless()), full(gated())).out)).toBe(true)
  })
})

/*
 * The check before a node stops for silence asks about every output (ADR-0008 rule 8), read or not: a compressor whose `gr` nothing reads
 * runs on until its gain reduction is gone, and does not wake with it. The compressor of these tests does not answer `atRest`, the
 * question that keeps the shipped one awake for longer than this check (`compressor-rest.test.ts`). Each render against one by a plan whose outputs are all marked as
 * read after it was compiled (its dormancy as it is): the engine as it was before the mark. Checks that only ask about the read outputs
 * stop the compressor early and part from it in each case.
 */
describe('the check before a stop reads the unread outputs too', () => {
  const comp = (release: number): Spec[] => [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'env', type: 'envelope', params: { attack: 0.002, release: 0.01 } }, { id: 'amp', type: 'gain', params: { gain: 0.8 } }, { id: 'c', type: 'compressor', params: { release } }, { id: 'out', type: 'output' }]
  const wires = ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>c.in', 'c.out>out.in']
  const plain = (release: number, nodes: Spec[] = []): Patch => noteGraphFrom([...comp(release), ...nodes], wires)
  const routed = (release: number): Patch => {
    const patch = withRoute(plain(release, [{ id: 'l', type: 'lfo', params: { rate: 5 } }]), 'l.uni', 'c.param:threshold')
    return { ...patch, connections: patch.connections.map((wire) => (wire.id === 'route' ? { ...wire, depth: 0.1 } : wire)) }
  }
  const compile = (patch: Patch, all: boolean): InstrumentPlan => {
    const plan = planOf(patch)
    expect(readOf(plan, 'c')).toEqual(['out'])
    if (all) for (const stage of stagesOf(plan)) for (const node of stage.nodes as Array<PlanNode & { read: readonly number[] }>) node.read = node.outputs.map(() => 1)
    return plan
  }
  type Event = readonly [block: number, command: 'on' | 'off' | { readonly node: string; readonly value: number } | { readonly install: Patch }]
  /** How many turns the compressor took, and the output. */
  const played = (patch: Patch, events: readonly Event[], all: boolean): { readonly out: Float32Array; readonly turns: number } => {
    let turns = 0
    const definition = requireNodeDefinition('compressor') as { -readonly [K in keyof NodeDefinition]: NodeDefinition[K] }
    const create = definition.create
    definition.create = (setup: NodeSetup): DspNode => {
      const node = create(setup)
      ;(node as { atRest?: undefined }).atRest = undefined
      const process = node.process.bind(node)
      node.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
        turns++
        process(context, io, params)
      }
      return node
    }
    try {
      const engine = new Engine(RATE)
      engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', plan: compile(patch, all), fxPlan: compileGraphPlan(createDefaultFxGraph(), { sampleRate: RATE }, 2, 2), noteGraph: createDefaultNoteGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(3) })
      const out = new Float32Array(220 * BLOCK)
      const right = new Float32Array(BLOCK)
      const note = { sourceId: 'reads', channel: 0, noteId: 'n' }
      for (let block = 0; block < 220; block++) {
        for (const [at, command] of events) {
          if (at !== block) continue
          if (command === 'on') engine.apply({ type: 'track/noteOn', trackId: 't', note, pitch: 57, velocity: 1 })
          else if (command === 'off') engine.apply({ type: 'track/noteOff', trackId: 't', note })
          else if ('install' in command) engine.apply({ type: 'track/setPatch', trackId: 't', plan: compile(command.install, all) })
          else engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: command.node, paramId: ACTIVE_PARAM, value: command.value })
        }
        engine.render(out.subarray(block * BLOCK, (block + 1) * BLOCK), right)
      }
      return { out, turns }
    } finally {
      definition.create = create
    }
  }
  const CASES: ReadonlyArray<readonly [string, (release: number) => Patch, (release: number) => readonly Event[]]> = [
    ['an LFO on the threshold, two notes 60 blocks apart', routed, () => [[0, 'on'], [40, 'off'], [100, 'on']]],
    ['the gain before it and the compressor switched off together', plain, () => [[0, 'on'], [40, { node: 'amp', value: 0 }], [40, { node: 'c', value: 0 }], [42, { node: 'c', value: 1 }], [104, { node: 'amp', value: 1 }]]],
    // Set before block 40, read at its end, faded over 41 and 42: the compressor's first silent block is 43.
    ['an install at its first silent block', plain, (release) => [[0, 'on'], [40, { node: 'amp', value: 0 }], [43, { install: plain(release, [{ id: 'loose', type: 'gain' }]) }], [104, { node: 'amp', value: 1 }]]],
  ]
  // The gain reduction outlasts the silence at the default release; at the short one it ends inside it, and the compressor stops.
  for (const [label, patchOf, eventsOf] of CASES) {
    for (const release of [120, 20]) {
      it(`${label}, a release of ${release} ms: as where every output is read`, () => {
        const own = played(patchOf(release), eventsOf(release), false)
        const all = played(patchOf(release), eventsOf(release), true)
        expect(own.out.some((frame) => Math.abs(frame) > 0.1)).toBe(true)
        expect(sameBits(own.out, all.out)).toBe(true)
        expect(own.turns).toBe(all.turns)
        if (release === 20) expect(own.turns).toBeLessThan(215)
      })
    }
  }

  /** A type with an output the check can ask about, by the rule the plan itself reads (`listensForSilence`), every input wired. */
  const mayBeAsked = (definition: NodeDefinition): boolean =>
    definition.outputs.length > 0 && definition.params.some((param) => param.id === ACTIVE_PARAM) && listensForSilence({ inputs: definition.inputs.map(() => 0), switch: {} as PlanNode['switch'] }, definition)

  /** Sound (a ramp, its sign turned each frame, so nothing holds still), silence after it, then sound again: whole blocks and blocks of 37. */
  const RUN: ReadonlyArray<readonly [frames: number, level: number]> = [...Array.from({ length: 6 }, () => [BLOCK, 0.5] as const), ...Array.from({ length: 6 }, () => [37, 0.5] as const), ...Array.from({ length: 8 }, () => [BLOCK, 0] as const), ...Array.from({ length: 8 }, () => [37, 0] as const), [37, 0.5], [BLOCK, 0.5]]

  /**
   * Every type the check can ask about, its audio inputs wired, run over `RUN` with every output marked as unread and filled with NaN
   * before each turn: the outputs left with a NaN in the turn's frames, and the types that ran. At the defaults, then with each parameter
   * at each end of its range. Nothing sleeps meanwhile (no dormancy in the plan), so each turn is the node's own.
   */
  const leftUnwritten = (): { readonly types: ReadonlySet<string>; readonly unwritten: ReadonlySet<string> } => {
    const types = new Set<string>()
    const unwritten = new Set<string>()
    for (const definition of nodeDefinitions as Array<{ -readonly [K in keyof NodeDefinition]: NodeDefinition[K] }>) {
      if (!mayBeAsked(definition)) continue
      const audio = definition.inputs.filter((port) => port.carries === 'audio')
      const create = definition.create
      definition.create = (setup: NodeSetup): DspNode => {
        const node = create(setup)
        const process = node.process.bind(node)
        node.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
          types.add(definition.type)
          for (const views of io.outputs) for (const view of views) view.fill(Number.NaN)
          process(context, { ...io, read: new Uint8Array(io.outputs.length) }, params)
          io.outputs.forEach((views, p) => views.some((view) => view.subarray(0, context.frames).some(Number.isNaN)) && unwritten.add(`${definition.type}.${definition.outputs[p]!.id}`))
        }
        return node
      }
      try {
        const ends = definition.params.filter((param) => param.id !== ACTIVE_PARAM).flatMap((param) => [param.min, param.max].map((value) => ({ [param.id]: value })))
        for (const params of [{}, ...ends]) {
          const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'x', type: definition.type, params }, { id: 'out', type: 'trackOut' }], [...audio.map((port) => `in.out>x.${port.id}`), `x.${definition.outputs[0]!.id}>out.in`])
          const plan = compileGraphPlan(patch, { sampleRate: RATE, dormancy: 'off' }, 2, 2)
          expect(listensForSilence(plan.stage.nodes.find((node) => node.id === 'x') as PlanNode, definition), definition.type).toBe(true)
          const graph = new FxGraph(plan, RATE, new SampleBank(), 120, createNonFiniteCount())
          for (const [frames, level] of RUN) graph.process([Float32Array.from({ length: BLOCK }, (_, i) => level * (i / BLOCK) * (i % 2 === 0 ? 1 : -1))], frames)
        }
      } finally {
        definition.create = create
      }
    }
    return { types, unwritten }
  }

  it('every node type that may stop when nothing arrives writes every output in every block, marked as read or not', () => {
    const { types, unwritten } = leftUnwritten()
    expect([...unwritten]).toEqual([])
    // The types come from the registry: none the check can ask about is left out, and a type added later is among them.
    expect([...types].sort()).toEqual(nodeDefinitions.filter(mayBeAsked).map((definition) => definition.type).sort())
    expect([...types]).toEqual(expect.arrayContaining(['compressor', 'pitch', 'gain', 'filter', 'delay']))
  })

  it('a compressor that leaves its unread gr unwritten after its first block is found by that', () => {
    const definition = requireNodeDefinition('compressor') as { -readonly [K in keyof NodeDefinition]: NodeDefinition[K] }
    const gr = definition.outputs.findIndex((port) => port.id === 'gr')
    const create = definition.create
    definition.create = (setup: NodeSetup): DspNode => {
      const node = create(setup)
      const process = node.process.bind(node)
      const spare = [new Float32Array(MAX_BLOCK_FRAMES)]
      let blocks = 0
      node.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
        const skips = blocks++ > 0 && io.read[gr] === 0
        process(context, skips ? { ...io, outputs: io.outputs.map((views, p) => (p === gr ? spare : views)) } : io, params)
      }
      return node
    }
    try {
      expect([...leftUnwritten().unwritten]).toEqual(['compressor.gr'])
    } finally {
      definition.create = create
    }
  })
})
