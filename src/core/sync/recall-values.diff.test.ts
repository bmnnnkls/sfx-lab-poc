import { describe, expect, it } from 'vitest'
import { BUILD_UNITS_PER_BLOCK, Engine, type EngineCommand } from '../engine'
import { type ModuleDefinition, type Patch, connect, createModuleUse, noteGraphFrom, setNodePower } from '../patch'
import { type InstrumentTrack, type Project, createEmptyProject, defaultVoiceSettings } from '../project'
import { diffProject } from './diff-project'

/*
 * A value set since the last build, then a structural command whose plan stores that build's value (I6 decision 17, row 407 of the
 * decisions table; the plan's step 5a): the install by identity gives a kept node the new plan's value only where it differs from the running plan's, so the sync sends,
 * after the replace, the value commands between the graph it sent and the new one. Each case drives a real engine as the app does
 * (`diffProject(sent, next, false, settings)`, every command in order) and compares it with a fresh build of the recalled project.
 */

const RATE = 48000
const SETTINGS = { sampleRate: RATE }
const BLOCK = 128

/** An oscillator into a gain the note's gate opens. */
const synth: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }],
  ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>out.in'],
)

/** A module of one gain, used in the insert graph by `useOn`. */
const level: ModuleDefinition = {
  id: 'level', name: 'Level', patch: { nodes: [{ id: 'h', type: 'gain', x: 0, y: 0, params: { gain: 0.8 } }], connections: [] },
  inputs: [{ id: 'hIn', label: 'In', inner: { node: 'h', port: 'in' } }], outputs: [{ id: 'hOut', label: 'Out', inner: { node: 'h', port: 'out' } }], knobs: [],
}

interface Shape {
  readonly gain?: number
  readonly spread?: number
  /** A gain node nothing reads, added: a rewire that changes nothing heard. */
  readonly spare?: boolean
  /** A Control at 1 routed into `g.gain`, at this depth. */
  readonly depth?: number
  /** A use of `level` before `g`, switched on or off. */
  readonly useOn?: boolean
  /** The instrument's `amp.gain`, 0.5 by default. */
  readonly amp?: number
  /** A gain node nothing reads, added to the instrument's graph. */
  readonly spareInSynth?: boolean
  /** The instrument's count of voices, 4 by default. */
  readonly voices?: number
}

/** The insert graph `in > g(gain) > verb(reverb) > out`, with what `shape` adds. */
const fxOf = ({ gain = 1, spread = 0, spare = false, depth, useOn }: Shape): Patch => {
  const used = useOn !== undefined
  let fx = noteGraphFrom(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'g', type: 'gain', params: { gain: depth === undefined ? gain : 0.25 } },
      { id: 'verb', type: 'reverb', params: { spread, mix: 0.5 } },
      ...(spare ? [{ id: 'spare', type: 'gain' }] : []),
      ...(depth === undefined ? [] : [{ id: 'k', type: 'control', params: { value: 1 } }]),
      { id: 'out', type: 'trackOut' },
    ],
    [],
  )
  if (used) fx = { ...fx, nodes: [...fx.nodes, { ...createModuleUse(level, 0, 0), id: 'use' }] }
  const into: ReadonlyArray<readonly [string, string, string, string]> = used ? [['in', 'out', 'use', 'hIn'], ['use', 'hOut', 'g', 'in']] : [['in', 'out', 'g', 'in']]
  const wires: ReadonlyArray<readonly [string, string, string, string]> = [...into, ['g', 'out', 'verb', 'in'], ['verb', 'out', 'out', 'in']]
  for (const [from, fromPort, to, toPort] of wires) fx = connect(fx, { node: from, port: fromPort }, { node: to, port: toPort }, { id: `${from}-${to}`, modules: [level] })
  if (depth !== undefined) fx = connect(fx, { node: 'k', port: 'out' }, { node: 'g', port: 'param:gain' }, { id: 'kg', role: 'route', depth })
  if (useOn === false) fx = setNodePower(fx, 'use', 'off')
  return fx
}

/** One project the cases edit, so only the insert graph differs between two steps. */
const BASE = createEmptyProject()

const projectOf = (shape: Shape): Project => {
  const track = BASE.tracks[0] as InstrumentTrack
  const nodes = synth.nodes.map((node) => (node.id === 'amp' ? { ...node, params: { ...node.params, gain: shape.amp ?? 0.5 } } : node))
  const patch = { ...synth, nodes: shape.spareInSynth === true ? [...nodes, { id: 'spare', type: 'gain', x: 0, y: 0, params: {} }] : nodes }
  return { ...BASE, modules: [level], tracks: [{ ...track, id: 'synth', patch, fx: fxOf(shape), voices: defaultVoiceSettings(shape.voices ?? 4) }] }
}

/**
 * An engine fed as the app feeds it: each project diffed against the one sent before it, with blocks played between. `budgeted`: with
 * the worklet's build budget, so a structural command builds in slices while the running graph plays on; else each build is made
 * inside its command (and installed there, or after the duck where the graph has played).
 */
class Session {
  readonly engine = new Engine(RATE, { strict: true })
  private sent: Project | null = null
  readonly log: EngineCommand[][] = []
  /** Per step, the builds pending once its commands were applied. */
  readonly pending: number[] = []

  constructor(budgeted: boolean) {
    if (budgeted) this.engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
  }

  send(next: Project, blocks = 8): this {
    const commands = diffProject(this.sent, next, false, SETTINGS)
    this.log.push(commands)
    for (const command of commands) this.engine.apply(command)
    this.pending.push(this.engine.building.count)
    this.sent = next
    return this.play(blocks)
  }

  play(blocks: number): this {
    const left = new Float32Array(BLOCK)
    const right = new Float32Array(BLOCK)
    for (let block = 0; block < blocks; block++) this.engine.render(left, right)
    return this
  }

  /** Both channels of 40 blocks of an audition. */
  audition(): Float32Array {
    this.engine.apply({ type: 'track/audition', trackId: 'synth', pitch: 57, velocity: 0.9 })
    const left = new Float32Array(BLOCK)
    const right = new Float32Array(BLOCK)
    const out = new Float32Array(40 * BLOCK * 2)
    for (let block = 0; block < 40; block++) {
      this.engine.render(left, right)
      out.set(left, block * BLOCK * 2)
      out.set(right, block * BLOCK * 2 + BLOCK)
    }
    return out
  }
}

const peak = (samples: Float32Array): number => samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
const furthest = (a: Float32Array, b: Float32Array): number => a.reduce((max, value, i) => Math.max(max, Math.abs(value - (b[i] as number))), 0)

/**
 * `steps` sent one after another, 40 blocks played after the last (its install, its duck and the ramps settle), then an audition;
 * against a fresh build of the last step given as many blocks before its audition. Each step's value commands, sent after its replace,
 * reach a build that is pending, as they do in the worklet: the engine keeps them through the install (I4a decision 6).
 */
const recalled = (steps: readonly Project[], budgeted = true): { readonly live: Float32Array; readonly fresh: Float32Array; readonly commands: EngineCommand[] } => {
  const session = new Session(budgeted)
  steps.forEach((step, index) => session.send(step, index === steps.length - 1 ? 40 : 8))
  if (budgeted) expect(session.pending[session.pending.length - 1]).toBeGreaterThan(0)
  expect(session.engine.building.fallbacks).toBe(0)
  const live = session.audition()
  const fresh = new Session(budgeted).send(steps[steps.length - 1] as Project, 8 * (steps.length - 1) + 40).audition()
  return { live, fresh, commands: session.log[session.log.length - 1] as EngineCommand[] }
}

const expectSameAsFresh = ({ live, fresh }: { readonly live: Float32Array; readonly fresh: Float32Array }): void => {
  expect(peak(fresh)).toBeGreaterThan(0.05)
  expect(peak(live)).toBeCloseTo(peak(fresh), 6)
  expect(furthest(live, fresh)).toBeLessThan(1e-6)
}

describe('a value set, then a structural command whose plan stores the last build\'s value', () => {
  it('a knob, then a recall that changes a structural parameter: the graph plays the recalled value', () => {
    const result = recalled([projectOf({ gain: 1, spread: 0 }), projectOf({ gain: 0, spread: 0 }), projectOf({ gain: 1, spread: 1 })])
    expectSameAsFresh(result)
    expect(result.commands).toEqual([expect.objectContaining({ type: 'track/setFx' }), { type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 'g', paramId: 'gain', value: 1 }])
  })

  it('a knob, then a recall that rewires', () => {
    const result = recalled([projectOf({ gain: 1 }), projectOf({ gain: 0 }), projectOf({ gain: 1, spare: true })])
    expectSameAsFresh(result)
    expect(result.commands.map((command) => command.type)).toEqual(['track/setFx', 'track/setParam'])
  })

  it('a route\'s depth, then a recall that changes a structural parameter', () => {
    const result = recalled([projectOf({ depth: 0.5 }), projectOf({ depth: 0 }), projectOf({ depth: 0.5, spread: 1 })])
    expectSameAsFresh(result)
    expect(result.commands).toEqual([expect.objectContaining({ type: 'track/setFx' }), { type: 'track/setRouteDepth', graph: 'fx', trackId: 'synth', wireId: 'kg', depth: 0.5 }])
  })

  it('a module use switched off, then a recall that switches it on and changes a structural parameter', () => {
    const result = recalled([projectOf({ useOn: true }), projectOf({ useOn: false }), projectOf({ useOn: true, spread: 1 })])
    expectSameAsFresh(result)
    expect(result.commands).toEqual([expect.objectContaining({ type: 'track/setFx' }), { type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 'use', paramId: 'active', value: 1 }])
  })

  it('a snapshot at gain 1 and spread 0, the spread to 1, a knob to 0.25, the snapshot recalled', () => {
    const snapshot = projectOf({ gain: 1, spread: 0 })
    expectSameAsFresh(recalled([snapshot, projectOf({ gain: 1, spread: 1 }), projectOf({ gain: 0.25, spread: 1 }), snapshot]))
  })

  it('in the instrument\'s graph: a knob, then a recall that adds a node, alone and with a count of voices that rebuilds', () => {
    const alone = recalled([projectOf({}), projectOf({ amp: 0 }), projectOf({ spareInSynth: true })])
    expectSameAsFresh(alone)
    expect(alone.commands).toEqual([expect.objectContaining({ type: 'track/setPatch' }), { type: 'track/setParam', graph: 'patch', trackId: 'synth', nodeId: 'amp', paramId: 'gain', value: 0.5 }])
    // The voices' command carries the plan, the replace is dropped and the value command is kept.
    const counted = recalled([projectOf({}), projectOf({ amp: 0 }), projectOf({ spareInSynth: true, voices: 6 })])
    expectSameAsFresh(counted)
    expect(counted.commands.map((command) => command.type)).toEqual(['track/setParam', 'track/setVoices'])
  })

  it('the same without a build budget, each build made inside its command and installed after the duck', () => {
    expectSameAsFresh(recalled([projectOf({ gain: 1, spread: 0 }), projectOf({ gain: 0, spread: 0 }), projectOf({ gain: 1, spread: 1 })], false))
    expectSameAsFresh(recalled([projectOf({ depth: 0.5 }), projectOf({ depth: 0 }), projectOf({ depth: 0.5, spread: 1 })], false))
    expectSameAsFresh(recalled([projectOf({ useOn: true }), projectOf({ useOn: false }), projectOf({ useOn: true, spread: 1 })], false))
  })

  it('sends no value command for a part the new graph adds, nor for a structural parameter', () => {
    const [, ...rest] = diffProject(projectOf({ gain: 0 }), projectOf({ gain: 0.5, spread: 1, depth: 0.5 }), false, SETTINGS)
    // `g` is kept and its stored value moved; `k` and its route are new, and `spread` is the replace's.
    expect(rest).toEqual([{ type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 'g', paramId: 'gain', value: 0.25 }])
  })

  it('a first build sends what it sent before: one command per graph, no value command', () => {
    const commands = diffProject(null, projectOf({ gain: 0.3, spread: 1, depth: 0.5, useOn: false }), false, SETTINGS)
    expect(commands.map((command) => command.type)).toEqual(['transport/setTempo', 'master/setFx', 'track/add'])
  })
})
