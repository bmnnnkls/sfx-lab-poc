import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, type DspNode, type NodeDefinition, defaultNodeSetup, requireNodeDefinition } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { dormancyOf, dormancyWalks } from './dormancy'
import type { RunningNode, RunningStage } from './executor'
import { type Given, givenTo } from './fixtures/given'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import type { DormancyMode } from './plan-dormancy'
import { createNonFiniteCount } from './sanitize'
import { SWITCH_TAIL } from './switch'

/*
 * Nothing arrives (ADR-0008 rules 8 and 9, I4b step 7's check; `silence.ts`): a node whose wired audio inputs read only silent buffers
 * counts its tail, from the values it holds, and stops; it wakes in the block one of them is no longer silent, reset, with no fade.
 * Under a quiet entry it sleeps (rule 9), under stopped parts it is dormant (rule 8): one mechanism. What it reads runs on, with no walk
 * (ADR-0008 rule 7); the forward cases of step 6 are `dormancy.test.ts`'s; block by block against an oracle, the twin's.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()

const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS. */
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

/** The largest magnitude of a signal. */
const peak = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 0; i < signal.length; i++) largest = Math.max(largest, Math.abs(signal[i] as number))
  return largest
}

/** A graph from node specs and wires `from.port>to.port` (`noteGraphFrom`), a modulation route where `@depth` follows. */
const graphOf = (nodes: Parameters<typeof noteGraphFrom>[0], wires: readonly string[]): Patch => {
  const patch = noteGraphFrom(nodes, wires.filter((wire) => !wire.includes('@')))
  const routes = wires.flatMap((wire, k) => {
    if (!wire.includes('@')) return []
    const [body = '', depth = '0'] = wire.split('@')
    const [from = '', to = ''] = body.split('>')
    const [fromNode = '', fromPort = ''] = from.split('.')
    const at = to.indexOf('.')
    return [{ id: `route-${k}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, role: 'route' as const, depth: Number(depth) }]
  })
  return { ...patch, connections: [...patch.connections, ...routes] }
}

const fxOf = (patch: Patch, dormancy: DormancyMode = 'walk', input = 1): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE, dormancy }, input, 2), RATE, SAMPLES, 120, createNonFiniteCount())
const stageOf = (fx: FxGraph): RunningStage => fx.running().stage
const nodeOf = (stage: RunningStage, id: string): RunningNode => stage.byId.get(id) as RunningNode
const stateOf = (stage: RunningStage, id: string): string => dormancyOf(stage, stage.nodes.findIndex((node) => node.id === id))
const tailOf = (stage: RunningStage, id: string): number => (nodeOf(stage, id).switch as NonNullable<RunningNode['switch']>).state[SWITCH_TAIL] as number

/** How often the node ran and was reset: its first instance's `process` and `reset` calls (a lifted node's instances run together). */
const spyOn = (node: RunningNode): { readonly calls: () => number; readonly resets: () => number } => {
  const run = node.runs[0] as DspNode
  const processes = vi.spyOn(run, 'process')
  const resets = vi.spyOn(run, 'reset')
  return { calls: () => processes.mock.calls.length, resets: () => resets.mock.calls.length }
}

/** The 110 Hz sine at −20 dBFS from its frame `n`, coming up over its first 1024 frames on a raised cosine: no corner where it starts. */
const ONSET = 1024
const sine = (n: number): number => 0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET))

/**
 * `blocks` blocks through the graph from block `from`, its input the sine in the blocks `sounds` says (from the sine's frame 0 at each
 * onset; it stops as it is), silence in the others; `before(b)` called before block `b`. The left channel.
 */
const play = (fx: FxGraph, blocks: number, sounds: (block: number) => boolean, before?: (block: number) => void, from = 0): Float32Array => {
  const left = new Float32Array(blocks * BLOCK)
  for (let b = from; b < from + blocks; b++) {
    before?.(b)
    const input = new Float32Array(BLOCK)
    if (sounds(b)) {
      let onset = b
      while (onset > 0 && sounds(onset - 1)) onset--
      for (let i = 0; i < BLOCK; i++) input[i] = sine((b - onset) * BLOCK + i)
    }
    left.set((fx.process([input], BLOCK)[0] as Float32Array).subarray(0, BLOCK), (b - from) * BLOCK)
  }
  return left
}

/** A node's tail as its definition declares it at the values the running node holds, in frames. */
const declaredOf = (stage: RunningStage, id: string, type: string): number => {
  const definition = requireNodeDefinition(type)
  const node = nodeOf(stage, id)
  let longest = 0
  node.runs.forEach((_, channel) => {
    longest = Math.max(longest, (definition.tailSeconds as NonNullable<NodeDefinition['tailSeconds']>)({ ...defaultNodeSetup(definition, RATE), channel }, node.values) * RATE)
  })
  return Math.ceil(longest)
}

describe('a return\'s reverb sleeps and wakes (rule 9)', () => {
  /** A return: what is sent to it through a reverb, all wet, to the output. */
  const hall = (): Patch => noteGraphFrom([{ id: 'in', type: 'returnIn' }, { id: 'rev', type: 'reverb', params: { size: 0, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in'])

  it('sleeps once its input has been silent for its tail, its `process` not called while it does, and wakes in the block the next note arrives, reset', () => {
    const fx = fxOf(hall(), 'walk', 2)
    const stage = stageOf(fx)
    const reverb = spyOn(nodeOf(stage, 'rev'))
    const entry = spyOn(nodeOf(stage, 'in'))
    // Sound in blocks 0 to 19, then silence: the count begins at block 20.
    play(fx, 21, (b) => b < 20)
    expect(stateOf(stage, 'rev')).toBe('running')
    const tail = tailOf(stage, 'rev')
    expect(tail).toBe(declaredOf(stage, 'rev', 'reverb'))
    // It runs every block whose first frame, less the count's start, is under its tail, and no other.
    const last = 20 + Math.ceil(tail / BLOCK)
    play(fx, last - 21, () => false, undefined, 21)
    expect(stateOf(stage, 'rev')).toBe('running')
    expect(reverb.calls()).toBe(last)
    play(fx, 1, () => false, undefined, last)
    expect(stateOf(stage, 'rev')).toBe('sleeping')
    expect(reverb.calls()).toBe(last)
    play(fx, 200, () => false, undefined, last + 1)
    expect(reverb.calls()).toBe(last)
    expect(reverb.resets()).toBe(0)
    // The entry goes on handing the (silent) input on: the sleeping reverb listens there.
    expect(stateOf(stage, 'in')).toBe('running')
    expect(entry.calls()).toBe(last + 201)
    // The next note: it runs from that very block, reset first.
    play(fx, 1, (b) => b >= last + 201, undefined, last + 201)
    expect(stateOf(stage, 'rev')).toBe('running')
    expect(reverb.calls()).toBe(last + 1)
    expect(reverb.resets()).toBe(1)
    expect(stage.skips).toBeNull()
  })

  it('wakes without a click, the first block after the wake the render\'s without sleep within −80 dBFS, and what it cut of its tail under −80 dBFS', () => {
    const sounds = (b: number): boolean => b < 20 || (b >= 700 && b < 760)
    const [slept, plain] = (['walk', 'static'] as const).map((mode) => {
      const fx = fxOf(hall(), mode, 2)
      const states: string[] = []
      const out = play(fx, 900, sounds, (b) => (b === 699 || b === 701) && states.push(stateOf(stageOf(fx), 'rev')))
      return { out, states }
    }) as [{ out: Float32Array; states: string[] }, { out: Float32Array; states: string[] }]
    expect(slept.states).toEqual(['sleeping', 'running'])
    expect(plain.states).toEqual(['running', 'running'])
    let worst = 0
    for (let i = 0; i < slept.out.length; i++) worst = Math.max(worst, Math.abs((slept.out[i] as number) - (plain.out[i] as number)))
    // What sleep cut: the reverb's ring past its declared tail, and what of it the wake's reset took.
    expect(dbfs(worst)).toBeLessThan(-80)
    expect(worst).toBeGreaterThan(0)
    // The block of the wake, and the note's onset after it: no step (the largest second difference on the 110 Hz sine at −20 dBFS).
    expect(secondDifference(slept.out.subarray(699 * BLOCK, 740 * BLOCK))).toBeLessThan(-60)
    let first = 0
    for (let i = 700 * BLOCK; i < 701 * BLOCK; i++) first = Math.max(first, Math.abs((slept.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(first)).toBeLessThan(-80)
    // It sounded in the wake's block: the same reverb of the same onset.
    expect(peak(slept.out.subarray(700 * BLOCK, 712 * BLOCK))).toBeGreaterThan(1e-3)
  })

  it('a decay turned up from 1.3 s to 8 s half a second into its ring-out: it sleeps by the new tail, its output until then the render\'s without sleep', () => {
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = fxOf(hall(), mode, 2)
      const stage = stageOf(fx)
      const reverb = spyOn(nodeOf(stage, 'rev'))
      const half = 20 + Math.round((0.5 * RATE) / BLOCK)
      const tails: number[] = []
      let slept = -1
      const out = play(fx, 3600, (b) => b < 20, (b) => {
        if (b === half) fx.setParam('rev', 'size', 0.9)
        if (mode === 'walk' && slept < 0 && b > 20 && stateOf(stage, 'rev') === 'sleeping') slept = b - 1
        if (mode === 'walk' && (b === half || b === half + 8)) tails.push(tailOf(stage, 'rev'), declaredOf(stage, 'rev', 'reverb'))
      })
      return { out, slept, tails, calls: reverb.calls() }
    })
    const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    // The tail before the turn (1.3 s; its second channel's lines, spread, ring 1.5 s) and once the set has ramped (over 8 s): what its
    // declaration gives at the values it holds, worked out again after the blocks in which the size moved.
    const [before, declaredBefore, after, declaredAfter] = walked.tails as [number, number, number, number]
    expect(before).toBe(declaredBefore)
    expect(before / RATE).toBeGreaterThan(1.3)
    expect(before / RATE).toBeLessThan(1.6)
    expect(after).toBe(declaredAfter)
    expect(after / RATE).toBeGreaterThan(8)
    // Its deadline is the count's start (block 20) plus the longest tail since: it slept in the first block whose first frame is not
    // before the new tail from there, not the old one.
    expect(walked.slept).toBe(20 + Math.ceil(after / BLOCK))
    expect(walked.calls).toBe(walked.slept)
    // Until then the render without sleep, bit for bit; after, what it cut is under −80 dBFS.
    const until = walked.slept * BLOCK
    expect(walked.out.subarray(0, until).every((value, i) => Object.is(value, plain.out[i]))).toBe(true)
    expect(peak(plain.out.subarray(20 * BLOCK + Math.round(1.6 * RATE), until))).toBeGreaterThan(0)
    let cut = 0
    for (let i = until; i < walked.out.length; i++) cut = Math.max(cut, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(cut)).toBeLessThan(-80)
  }, 60_000)

  it('a decay turned down from 8 s to 1.3 s two seconds into its ring-out: what it rang before the turn still rings out, so it sleeps at the count\'s start plus the long tail, not at the turn', () => {
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'returnIn' }, { id: 'rev', type: 'reverb', params: { size: 0.9, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in']), mode, 2)
      const stage = stageOf(fx)
      const turn = 20 + Math.round((2 * RATE) / BLOCK)
      let slept = -1
      let first = -1
      const out = play(fx, 3600, (b) => b < 20, (b) => {
        if (b === turn) fx.setParam('rev', 'size', 0.1)
        if (mode !== 'walk') return
        if (b === 21) first = tailOf(stage, 'rev')
        if (slept < 0 && b > 20 && stateOf(stage, 'rev') === 'sleeping') slept = b - 1
      })
      return { out, slept, first }
    })
    const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(walked.first / RATE).toBeGreaterThan(8)
    expect(walked.slept).toBe(20 + Math.ceil(walked.first / BLOCK))
    // Nothing it rang under the long decay is cut at the turn: the render without sleep up to the deadline, under −80 dBFS after it.
    const until = walked.slept * BLOCK
    let before = 0
    for (let i = 0; i < until; i++) before = Math.max(before, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(before).toBe(0)
    let cut = 0
    for (let i = until; i < walked.out.length; i++) cut = Math.max(cut, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(cut)).toBeLessThan(-80)
  }, 60_000)

  it('a kept sleeping reverb stays asleep through an install: nothing runs, nothing is reset, and it wakes on the next note as with none', () => {
    const fx = fxOf(hall(), 'walk', 2)
    const reverb = spyOn(nodeOf(stageOf(fx), 'rev'))
    play(fx, 800, (b) => b < 20)
    expect(stateOf(stageOf(fx), 'rev')).toBe('sleeping')
    const calls = reverb.calls()
    // The same return with a loose LFO added: every node kept.
    const patch = hall()
    const plan = compileGraphPlan({ ...patch, nodes: [...patch.nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] }, { sampleRate: RATE }, 2, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    expect(stateOf(stageOf(next), 'rev')).toBe('sleeping')
    play(next, 50, () => false, undefined, 800)
    expect(reverb.calls()).toBe(calls)
    expect(reverb.resets()).toBe(0)
    play(next, 2, (b) => b >= 850, undefined, 850)
    expect(stateOf(stageOf(next), 'rev')).toBe('running')
    expect(reverb.calls()).toBe(calls + 2)
    expect(reverb.resets()).toBe(1)
  })
})

describe('an install over a node silence stopped', () => {
  it('a sleeping compressor whose gain reduction gains a reader at an install wakes there by the one wake and runs: the new plan no longer lets it stop by silence', () => {
    const base = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'c', type: 'compressor' }, { id: 'out', type: 'trackOut' }], ['in.out>c.in', 'c.out>out.in'])
    const fx = fxOf(base)
    const compressor = spyOn(nodeOf(stageOf(fx), 'c'))
    // At 120 ms of release it runs on for about 3.3 s of silence, until it has let go (rule 8).
    play(fx, 1400, (b) => b < 20)
    expect(stateOf(stageOf(fx), 'c')).toBe('sleeping')
    const calls = compressor.calls()
    const read = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'c', type: 'compressor' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>c.in', 'c.out>out.in', 'c.gr>g.cv', 'in.out>g.in', 'g.out>out.in'])
    const plan = compileGraphPlan(read, { sampleRate: RATE }, 2, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    // Its gain reduction read, it is no longer one that may stop by silence: the adopt wakes it by the one wake, as a wake by silence
    // (a compressor declares no tail, so it resumes as it froze: rule 6; one that keeps its input would be reset). The running node's
    // instances are other objects than the spied ones: its calls are counted afresh.
    expect(nodeOf(stageOf(next), 'c').listens).toBeNull()
    expect(stateOf(stageOf(next), 'c')).toBe('running')
    expect(compressor.resets()).toBe(0)
    expect(compressor.calls()).toBe(calls)
    const kept = spyOn(nodeOf(stageOf(next), 'c'))
    play(next, 20, () => false, undefined, 1400)
    expect(kept.calls()).toBe(20)
  })
})

describe('an insert graph (rule 9)', () => {
  it('a delay sleeps only after its gap and its feedback tail, a gain after it at once with it', () => {
    // 0.25 s, feedback 0.5: echoes at 0.25 s, 0.5 s, …, 80 dB down after 14.3 rounds: its tail, the gap included, is 3.83 s.
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.25, feedback: 0.5, mix: 1 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>g.in', 'g.out>out.in']))
    const stage = stageOf(fx)
    const [delay, gain] = ['d', 'g'].map((id) => spyOn(nodeOf(stage, id)))
    const out = play(fx, 20 + 1500, (b) => b < 20)
    const tail = tailOf(stage, 'd')
    expect(tail).toBe(declaredOf(stage, 'd', 'delay'))
    expect(tail / RATE).toBeGreaterThan(0.25 * 14)
    const last = 20 + Math.ceil(tail / BLOCK)
    expect(delay!.calls()).toBe(last)
    // The gain runs while the delay does (what a running node writes is running), and stops in the block the delay does: it has no tail.
    expect(gain!.calls()).toBe(last)
    expect([stateOf(stage, 'd'), stateOf(stage, 'g')]).toEqual(['sleeping', 'sleeping'])
    // Its echoes sounded through the gap and after: the first one a quarter of a second after the input stopped.
    const echo = out.subarray(20 * BLOCK + Math.round(0.2 * RATE), 20 * BLOCK + Math.round(0.45 * RATE))
    expect(peak(echo)).toBeGreaterThan(0.01)
  })

  it('a filter whose cutoff a running LFO routes stays awake under a quiet input; its count paused, its tail not worked out, until the LFO stops; one bound to a still knob sleeps, and the knob runs on', () => {
    const patch = (source: 'lfo' | 'control', wire: string): Patch =>
      graphOf([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 800, res: 0.875 } }, { id: 'm', type: source, params: source === 'lfo' ? { rate: 3 } : { value: 0.1667 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in', wire])
    // Routed from an LFO: one of its tables moves in every block, so it never sleeps (rule 9's never-list), and the LFO runs on; its count
    // is paused meanwhile.
    const routed = fxOf(patch('lfo', 'm.out>f.param:cutoff@0.2'))
    const [filter, lfo] = ['f', 'm'].map((id) => spyOn(nodeOf(stageOf(routed), id)))
    play(routed, 20, (b) => b < 10)
    // While the table moves its tail is not worked out at all (no declaration a block, whose result would box).
    const tail = (nodeOf(stageOf(routed), 'f').switch as unknown as { spec: { tail: { declare: (...args: unknown[]) => number } } }).spec.tail
    const declare = tail.declare
    let declared = 0
    tail.declare = (...args: unknown[]): number => {
      declared++
      return declare(...args)
    }
    try {
      play(routed, 380, () => false, undefined, 20)
      expect(declared).toBe(0)
      expect(stateOf(stageOf(routed), 'f')).toBe('running')
      expect(filter!.calls()).toBe(400)
      expect(lfo!.calls()).toBe(400)
      // The LFO switched off: its route reads 0 once its fade is over, the table holds still, and the count starts again at the first
      // turn that ends so (one declaration), the filter sleeping its tail after that.
      routed.setParam('m', ACTIVE_PARAM, 0)
      let slept = -1
      play(routed, 300, () => false, (b) => {
        if (slept < 0 && stateOf(stageOf(routed), 'f') === 'sleeping') slept = b - 1
      }, 400)
      expect(slept).toBeGreaterThan(400 + Math.ceil(tailOf(stageOf(routed), 'f') / BLOCK))
      expect(declared).toBeLessThanOrEqual(2 * nodeOf(stageOf(routed), 'f').runs.length)
    } finally {
      tail.declare = declare
    }
    // Bound to a knob that holds still (at 0.1667, `res` for Q 0.6): its table does not move, and it sleeps after its tail; the knob,
    // which only it reads, runs on:
    // the sleeping filter still reads it (ADR-0008 rule 7, the owner's call on 2026-11-29).
    const bound = fxOf(patch('control', 'm.out>f.param:res'))
    const stage = stageOf(bound)
    const [still, knob] = ['f', 'm'].map((id) => spyOn(nodeOf(stage, id)))
    play(bound, 400, (b) => b < 10)
    expect(stateOf(stage, 'f')).toBe('sleeping')
    // Its tail is under a block, so its deadline passes in block 11; but its turn in block 10 rang the input's end out above −80 dBFS, so
    // it is verified quiet only after its turn in block 11, and stops in block 12 (ADR-0008 rule 8: it stops only once its last counted
    // turn was under −80 dBFS).
    expect(tailOf(stage, 'f')).toBeLessThan(BLOCK)
    const last = 10 + Math.ceil(tailOf(stage, 'f') / BLOCK) + 1
    expect(still!.calls()).toBe(last)
    expect(stateOf(stage, 'm')).toBe('running')
    expect(knob!.calls()).toBe(400)
  })

  it('an audio-rate table moved only where it handed the node a buffer: the first turn after the LFO stops whose cutoff hands none starts the count, though the value there is a hair off the last buffer\'s frame', () => {
    // The twin's cell: a filter at 300 Hz, Q 20, its cutoff routed from an LFO at depth 0.05, the input quiet from block 20, the
    // LFO switched off at block 50 (its fade over 240 frames).
    const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'filter', params: { cutoff: 300, res: 0.975 } }, { id: 'l', type: 'lfo', params: { rate: 3 } }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>out.in', 'l.out>x.param:cutoff@0.05']))
    const stage = stageOf(fx)
    const filter = nodeOf(stage, 'x')
    const calls = spyOn(filter)
    const cutoff = (filter.tables[0] as RunningNode['tables'][number]).param
    // After each block: whether the cutoff's table handed a buffer, and the value it left.
    const handed: boolean[] = []
    const left: number[] = []
    play(fx, 300, (b) => b < 20, (b) => {
      if (b === 50) fx.setParam('l', ACTIVE_PARAM, 0)
      if (b > 0) {
        handed[b - 1] = filter.buffers[cutoff] !== null
        left[b - 1] = filter.values[cutoff] as number
      }
    })
    // The first block after the switch in which the table hands no buffer: the LFO's route holds still there. Its value is worked out
    // once, in doubles, and is not the float32 frame the last buffer ended on: what this test is about.
    let still = 50
    while (handed[still] === true) still++
    expect(still).toBeLessThan(50 + 4)
    expect(left[still]).not.toBe(left[still - 1])
    // That turn ended with its tables still: the count starts at its block, against the tail of the values then (reading 14).
    const deadline = still * BLOCK + tailOf(stage, 'x')
    expect(tailOf(stage, 'x')).toBe(declaredOf(stage, 'x', 'filter'))
    expect(stateOf(stage, 'x')).toBe('sleeping')
    expect(calls.calls()).toBe(Math.ceil(deadline / BLOCK))
  })

  it('a bell turned down from its top six blocks before its input falls quiet rings out what it stored: the render with sleep within −80 dBFS of the one without', () => {
    // A filter's peak at +24 dB, Q 20, on the input's 110 Hz, turned to −24 dB, and an EQ's mid band at +18 dB, Q 10, at its lowest,
    // 200 Hz, turned to 0: their state still rings after the input stops (cut there when a gain of 0 declared 0 s). (The filter's bell at
    // 0 dB hands on its input alone since I5, its band weighed k·(A² − 1), so what it stored is heard only at another gain.)
    const cases = [
      { type: 'filter', params: { mode: 4, cutoff: 110, res: 0.975, gain: 24 }, gain: 'gain', to: -24, rings: -30 },
      { type: 'eq', params: { lowGain: 0, midFreq: 200, midQ: 10, midGain: 18, highGain: 0 }, gain: 'midGain', to: 0, rings: -70 },
    ] as const
    for (const { type, params, gain, to, rings } of cases) {
      const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type, params }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
      const renders = (['walk', 'static'] as const).map((mode) => {
        const fx = fxOf(patch, mode)
        const out = play(fx, 600, (b) => b < 100, (b) => {
          if (b === 94) fx.setParam('f', gain, to)
        })
        return { fx, out }
      })
      const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
      expect(stateOf(stageOf(walked.fx), 'f'), type).toBe('sleeping')
      // What it rang after the input stopped is loud, and what sleep cut of it is under −80 dBFS.
      expect(dbfs(peak(plain.out.subarray(100 * BLOCK))), type).toBeGreaterThan(rings)
      let worst = 0
      for (let i = 0; i < plain.out.length; i++) worst = Math.max(worst, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
      expect(dbfs(worst), type).toBeLessThan(-80)
    }
  })

  it('a node stops only once its last counted turn was under −80 dBFS: a bandpass at 200 Hz, Q 0.5, whose declared tail is short of its ring, is held until its output is quiet', () => {
    // A full-scale square at 100 Hz, then silence: the bandpass's two real poles near critical damping ring past what its tail declares.
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { mode: 2, cutoff: 200, res: 0 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const stop = 400
    const blocks = 460
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = fxOf(patch, mode)
      const out = new Float32Array(blocks * BLOCK)
      let slept = -1
      for (let b = 0; b < blocks; b++) {
        const input = new Float32Array(BLOCK)
        if (b < stop) for (let i = 0; i < BLOCK; i++) input[i] = ((b * BLOCK + i) % 480) < 240 ? 1 : -1
        out.set((fx.process([input], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
        if (slept < 0 && stateOf(stageOf(fx), 'f') === 'sleeping') slept = b
      }
      return { fx, out, slept }
    })
    const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    // Its deadline passes in a block before the one it stops in: the turns between rang above −80 dBFS, so it ran them.
    const deadline = stop + Math.ceil(tailOf(stageOf(walked.fx), 'f') / BLOCK)
    expect(walked.slept).toBeGreaterThan(deadline)
    // What it rang in its last turn before the stop is under −80 dBFS, and so is all that sleep cut.
    expect(dbfs(peak(plain.out.subarray((walked.slept - 1) * BLOCK, walked.slept * BLOCK)))).toBeLessThan(-80)
    let worst = 0
    for (let i = 0; i < plain.out.length; i++) worst = Math.max(worst, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(worst)).toBeLessThan(-80)
  })

  describe('an install over a node silence is counting (the owner\'s call, 2026-11-29: nothing stops by silence in the block after an adopt)', () => {
    // The bandpass above, every node kept by an install that adds a loose LFO before block `install` (−1: none).
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { mode: 2, cutoff: 200, res: 0 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const stop = 400
    const blocks = 460
    const render = (mode: DormancyMode, install: number): { readonly out: Float32Array; readonly slept: number; readonly deadline: number } => {
      let fx = fxOf(patch, mode)
      const out = new Float32Array(blocks * BLOCK)
      let slept = -1
      for (let b = 0; b < blocks; b++) {
        if (b === install) {
          const plan = compileGraphPlan({ ...patch, nodes: [...patch.nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] }, { sampleRate: RATE, dormancy: mode }, 1, 2)
          const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
          const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
          next.adopt(fx, build)
          fx = next
        }
        const input = new Float32Array(BLOCK)
        if (b < stop) for (let i = 0; i < BLOCK; i++) input[i] = ((b * BLOCK + i) % 480) < 240 ? 1 : -1
        out.set((fx.process([input], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
        if (slept < 0 && stateOf(stageOf(fx), 'f') === 'sleeping') slept = b
      }
      // The first block whose start is not before the count's deadline (its count began at block `stop`).
      const deadline = stop + Math.ceil(tailOf(stageOf(fx), 'f') / BLOCK)
      return { out, slept, deadline }
    }
    const worstOf = (a: Float32Array, b: Float32Array): number => {
      let worst = 0
      for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs((a[i] as number) - (b[i] as number)))
      return worst
    }
    const alone = render('walk', -1)

    it('an install in each block the guard holds the ringing filter past its deadline cuts nothing: it counts there, stops where it would with none, and the render is within −80 dBFS of `static`', () => {
      // The guard holds it from its deadline's block to the block before it stops (the case above).
      expect(alone.slept).toBeGreaterThan(alone.deadline)
      for (let install = alone.deadline; install < alone.slept; install++) {
        const walked = render('walk', install)
        const plain = render('static', install)
        // Its new views are empty in the install's block: it does not read them as its last turn, and asks again at the next.
        expect(walked.slept, `install at ${install}`).toBe(alone.slept)
        expect(dbfs(worstOf(walked.out, plain.out)), `install at ${install}`).toBeLessThan(-80)
      }
    })

    it('an install while it only counts (its deadline not yet passed) changes nothing: the render the one with no install, bit for bit', () => {
      expect(alone.deadline).toBeGreaterThan(stop)
      for (let install = stop; install < alone.deadline; install++) {
        const walked = render('walk', install)
        expect(walked.slept, `install at ${install}`).toBe(alone.slept)
        expect(worstOf(walked.out, alone.out), `install at ${install}`).toBe(0)
      }
    })
  })

  it('an input just under the scan\'s threshold that a resonant filter raises keeps the filter running: its output never falls under −80 dBFS', () => {
    // A sine at 1 kHz, at −20 dBFS for 40 blocks and then steady at 0.99e-5 (quiet to the scan, every frame under 1e-5), into a lowpass
    // at 1 kHz, Q 20, 24 dB: about +52 dB at its peak, so −48 dBFS comes out. Fed, it counts, its deadline passes, and every turn is too
    // loud to stop after (it was cut there before the guard). Never fed, with nothing to ring out, it would stop at once.
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { mode: 0, cutoff: 1000, res: 0.975, slope: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const fx = fxOf(patch)
    const filter = spyOn(nodeOf(stageOf(fx), 'f'))
    const blocks = 40 + Math.ceil(tailOf(stageOf(fx), 'f') / BLOCK) + 200
    let loudest = 0
    for (let b = 0; b < blocks; b++) {
      const input = new Float32Array(BLOCK)
      for (let i = 0; i < BLOCK; i++) input[i] = (b < 40 ? 0.1 : 0.99e-5) * Math.sin((2 * Math.PI * 1000 * (b * BLOCK + i)) / RATE)
      const out = fx.process([input], BLOCK)[0] as Float32Array
      if (b >= blocks - 10) loudest = Math.max(loudest, peak(out.subarray(0, BLOCK)))
    }
    expect(stateOf(stageOf(fx), 'f')).toBe('running')
    expect(filter.calls()).toBe(blocks)
    expect(dbfs(loudest)).toBeGreaterThan(-60)
  })

  it('a gain whose `cv` a running LFO moves sleeps when its audio input is silent: a wire into a value input is no table, and no audio', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo', params: { rate: 4 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'l.uni>g.cv', 'g.out>out.in']))
    const stage = stageOf(fx)
    const [gain, lfo] = ['g', 'l'].map((id) => spyOn(nodeOf(stage, id)))
    play(fx, 40, (b) => b < 10)
    // No tail: it stops in the first block its input is silent in, block 10; the LFO runs on, which the sleeping gain still reads.
    expect(stateOf(stage, 'g')).toBe('sleeping')
    expect(gain!.calls()).toBe(10)
    expect(stateOf(stage, 'l')).toBe('running')
    expect(lfo!.calls()).toBe(40)
  })

  it('what a part stopped by silence reads runs on: an LFO routed into a gain\'s gain runs every block, so in the block of the gain\'s wake, with no walk, and the gain takes no step', () => {
    // A gain whose gain an LFO routes deeply, under a still input it sleeps... its table moves: under a quiet entry it stays awake. So
    // the route is on a gain behind a second one that sleeps first: both read a stopped part's silence once the first gain's switch is
    // off, where a moving table keeps nothing awake (rule 8).
    const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain' }, { id: 'l', type: 'lfo', params: { rate: 7 } }, { id: 'g', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'a.out>g.in', 'g.out>out.in', 'l.out>g.param:gain@0.4']))
    const stage = stageOf(fx)
    const [gain, lfo] = ['g', 'l'].map((id) => spyOn(nodeOf(stage, id)))
    const walks = dormancyWalks()
    const out = play(fx, 60, () => true, (b) => {
      if (b === 10) fx.setParam('a', ACTIVE_PARAM, 0)
      if (b === 40) fx.setParam('a', ACTIVE_PARAM, 1)
    })
    // `a` is read off at block 10's end, fades over 11 and 12, and is silent from 13: `g` stops there, dormant (nothing arrives); the LFO
    // runs on, which `g` still reads (ADR-0008 rule 7). `a` is read on at block 40's end and runs from 41: `g` wakes at its turn in block
    // 41, the LFO having run before it in that block.
    expect(gain!.calls()).toBe(13 + (60 - 41))
    expect(lfo!.calls()).toBe(60)
    expect(stateOf(stage, 'g')).toBe('running')
    // The walks: `a`'s switch off (its fade's start and end), `a`'s switch on (start and end of its fade); none for `g`'s stop or wake.
    expect(dormancyWalks() - walks).toBe(4)
    // No step in the wake or in the block after it (`a` fades in over blocks 41 and 42, the gain's gain following the LFO from frame 0).
    expect(secondDifference(out, 40 * BLOCK)).toBeLessThan(-60)
  })

  it('an input under −100 dBFS is quiet, one above it is not: the threshold is 1e-5 on every frame', () => {
    const level = (amplitude: number): string => {
      const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']))
      for (let b = 0; b < 4; b++) {
        const input = new Float32Array(BLOCK).fill(0)
        input[BLOCK - 1] = amplitude
        fx.process([input], BLOCK)
      }
      return stateOf(stageOf(fx), 'g')
    }
    expect(level(0.9e-5)).toBe('sleeping')
    expect(level(-0.9e-5)).toBe('sleeping')
    expect(level(1.1e-5)).toBe('running')
    expect(level(-1.1e-5)).toBe('running')
    expect(level(Number.NaN)).toBe('running')
  })

  it('a new graph whose input is silent runs its first block and sleeps from its second: a part never fed since its reset waits out no tail', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb' }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in']))
    const reverb = spyOn(nodeOf(stageOf(fx), 'rev'))
    play(fx, 30, () => false)
    expect(reverb.calls()).toBe(1)
    expect(stateOf(stageOf(fx), 'rev')).toBe('sleeping')
    // Fed for a block, it rings its tail out the next time.
    play(fx, 30, (b) => b === 30 || b === 31, undefined, 30)
    expect(reverb.calls()).toBe(31)
    expect(stateOf(stageOf(fx), 'rev')).toBe('running')
  })

  it('a node woken by sound takes its input as it is, from the first frame, reset: no fade on what starts from silence', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>out.in']))
    const stage = stageOf(fx)
    const delay: Given = givenTo(nodeOf(stage, 'd'))
    play(fx, 60, (b) => b < 10)
    expect(stateOf(stage, 'd')).toBe('sleeping')
    expect(delay.resets()).toBe(0)
    play(fx, 4, (b) => b >= 60, undefined, 60)
    expect(delay.resets()).toBe(1)
    // What it was given since its reset: the sine from its first frame, unscaled.
    const given = delay.last()
    expect(given.length).toBe(4 * BLOCK)
    for (let i = 0; i < given.length; i++) expect(given[i]).toBe(Math.fround(sine(i)))
  })

  it('a tail at the cap never sleeps: a delay at 2 s, feedback 0.95, runs on under a silent input', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 2, feedback: 0.95, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>out.in']))
    const delay = spyOn(nodeOf(stageOf(fx), 'd'))
    const blocks = 10 + Math.ceil((31 * RATE) / BLOCK)
    play(fx, blocks, (b) => b < 10)
    expect(stateOf(stageOf(fx), 'd')).toBe('running')
    expect(delay.calls()).toBe(blocks)
  }, 60_000)

  it('a filter at `res` 1 never sleeps: it declares the cap, and rings on under a silent input (I5 decision 15)', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 440, res: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in']))
    const filter = spyOn(nodeOf(stageOf(fx), 'f'))
    const blocks = 10 + Math.ceil((31 * RATE) / BLOCK)
    const out = play(fx, blocks, (b) => b < 10)
    expect(stateOf(stageOf(fx), 'f')).toBe('running')
    expect(filter.calls()).toBe(blocks)
    // Still ringing at the end, at about −6 dBFS.
    let peak = 0
    for (let i = out.length - BLOCK; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i] as number))
    expect(peak).toBeGreaterThan(0.25)
  }, 60_000)

  it('a notch, a peak, an all-pass or a shelf at `res` 1 sleeps: they stop at Q 50 and their ring ends (the owner, 2026-12-05)', () => {
    for (const mode of [3, 4, 5, 6, 7]) {
      const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { mode, cutoff: 440, res: 1, gain: 12 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in']))
      play(fx, 10 + Math.ceil((5 * RATE) / BLOCK), (b) => b < 10)
      expect(stateOf(stageOf(fx), 'f'), `mode ${mode}`).toBe('sleeping')
    }
  }, 60_000)

  it('compiled without the walks (`static`, `off`) nothing sleeps', () => {
    for (const mode of ['static', 'off'] as const) {
      const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']), mode)
      const gain = spyOn(nodeOf(stageOf(fx), 'g'))
      play(fx, 20, () => false)
      expect(gain.calls(), mode).toBe(20)
      expect(stageOf(fx).silence, mode).toBeNull()
    }
  })
})

describe('in a voice and behind it (rules 8 and 9)', () => {
  const instrumentOf = (patch: Patch, voices = 2, dormancy: DormancyMode = 'walk'): Instrument => new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE, dormancy }), RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount())
  const renderOf = (instrument: Instrument, blocks: number, before?: (block: number) => void): Float32Array => {
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) {
      before?.(b)
      out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return out
  }

  it('two voices counting at different held values each keep their own tail cache: once their values hold still no declaration runs, though the other voice\'s values differ', () => {
    // A filter whose cutoff follows the note, after an oscillator switched off: both voices count their filter's tail, at notes 40 and 50.
    const patch = graphOf(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'f', type: 'filter', params: { res: 0.9583 } }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'note.pitch>f.param:cutoff', 'f.out>out.in'],
    )
    // The build takes the declaration in (its tail cache), so it is watched from before the build.
    const declare = vi.spyOn(requireNodeDefinition('filter') as { tailSeconds: NonNullable<NodeDefinition['tailSeconds']> }, 'tailSeconds')
    let instrument: Instrument
    try {
      instrument = instrumentOf(patch, 4)
      instrument.noteOn(40, 0.8)
      instrument.noteOn(50, 0.8)
      renderOf(instrument, 20)
      instrument.setParam('osc', ACTIVE_PARAM, 0)
      renderOf(instrument, 5)
      expect(declare.mock.calls.length).toBeGreaterThan(0)
      declare.mockClear()
      renderOf(instrument, 40)
      expect(declare.mock.calls.length).toBe(0)
    } finally {
      declare.mockRestore()
    }
    const copies = instrument.running().copies.map((stages) => stages[0] as RunningStage)
    // Both still count (their tails are long at a low cutoff and Q 12), each against the tail of its own values.
    const slots = instrument.voiceNotes().map((voice) => voice.slot)
    expect(slots).toHaveLength(2)
    const tails = slots.map((slot) => tailOf(copies[slot]!, 'f'))
    for (const [k, slot] of slots.entries()) {
      expect(stateOf(copies[slot]!, 'f')).toBe('running')
      expect(tails[k]).toBe(declaredOf(copies[slot]!, 'f', 'filter'))
    }
    expect(tails[0]).not.toBe(tails[1])
  })

  it('the other velocity layer\'s switchless filter in a voice from silence runs one block, not its tail, in a new voice and in one reused after a note that fed it', () => {
    // Two layers switched by the note's velocity (an oscillator each), a filter with no switch binding of its own after each; an envelope
    // on the amplifier, so a voice ends after its note.
    const patch = graphOf(
      [
        { id: 'note', type: 'note' }, { id: 'cA', type: 'compare' }, { id: 'cB', type: 'compare', params: { a: 0.5 } },
        { id: 'oscA', type: 'oscillator', params: { waveform: 1 } }, { id: 'oscB', type: 'oscillator', params: { waveform: 2 } },
        { id: 'fA', type: 'filter', params: { cutoff: 1500, res: 0.875 } }, { id: 'fB', type: 'filter', params: { cutoff: 300, res: 0.875 } },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.5, release: 0.02 } },
        { id: 'amp', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' },
      ],
      [
        'note.velocity>cA.a', 'note.velocity>cB.param:b', 'note.pitch>oscA.param:pitch', 'note.pitch>oscB.param:pitch', 'cA.out>oscA.param:active', 'cB.out>oscB.param:active',
        'oscA.out>fA.in', 'oscB.out>fB.in', 'fA.out>amp.in', 'fB.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in',
      ],
    )
    const instrument = instrumentOf(patch)
    const copies = instrument.running().copies.map((stages) => stages[0] as RunningStage)
    const spies = copies.map((copy) => ({ fA: spyOn(nodeOf(copy, 'fA')), fB: spyOn(nodeOf(copy, 'fB')) }))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 40)
    const slot = instrument.voiceNotes()[0]!.slot
    // Velocity 0.8: layer A sounds. Layer B's oscillator is read off in the voice's first block; its filter runs that block (a first
    // block runs every part) and stops in the second: never fed, it has no tail to wait out (58 blocks before step 7).
    expect(spies[slot]!.fA.calls()).toBe(40)
    expect(spies[slot]!.fB.calls()).toBe(1)
    expect(stateOf(copies[slot]!, 'fB')).toBe('dormant')
    expect(tailOf(copies[slot]!, 'fB')).toBeGreaterThan(10 * BLOCK)
    // One voice: a soft note feeds layer B's filter, and the voice ends after it (below −80 dB). The loud note that reuses the voice
    // starts it from silence, which clears what fed the filter before: it runs that first block and stops in the second again.
    const one = instrumentOf(patch, 1)
    const copy = one.running().copies[0]![0] as RunningStage
    const used = { fA: spyOn(nodeOf(copy, 'fA')), fB: spyOn(nodeOf(copy, 'fB')) }
    one.noteOn(57, 0.3)
    renderOf(one, 20)
    one.noteOff(57)
    renderOf(one, 400)
    expect(one.voiceNotes().length).toBe(0)
    expect(used.fB.calls()).toBeGreaterThan(20)
    const [fedA, fedB] = [used.fA.calls(), used.fB.calls()]
    one.noteOn(57, 0.8)
    renderOf(one, 40)
    expect(used.fA.calls() - fedA).toBe(40)
    expect(used.fB.calls() - fedB).toBe(1)
    expect(stateOf(copy, 'fB')).toBe('dormant')
  })

  it('a filter woken by its oscillator coming back takes the oscillator\'s fade alone: the render without the walks within −80 dBFS from the wake', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'f', type: 'filter', params: { cutoff: 400, res: 0.9167 } }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>out.in'],
    )
    const renders = (['walk', 'static'] as const).map((mode) => {
      const instrument = instrumentOf(patch, 1, mode)
      const copy = instrument.running().copies[0]![0] as RunningStage
      const filter = givenTo(nodeOf(copy, 'f'))
      instrument.noteOn(45, 0.8)
      let stopped = -1
      const out = renderOf(instrument, 260, (b) => {
        if (b === 20) instrument.setParam('osc', ACTIVE_PARAM, 0)
        if (b === 200) instrument.setParam('osc', ACTIVE_PARAM, 1)
        if (mode === 'walk' && stopped < 0 && stateOf(copy, 'f') === 'dormant') stopped = b - 1
      })
      return { out, filter, stopped }
    })
    const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    // The oscillator is read off at block 20's end and fades over 21 and 22; the filter counts from block 23 and stops after its tail.
    expect(walked.stopped).toBeGreaterThan(23 + 5)
    expect(walked.stopped).toBeLessThan(120)
    // Read on at block 200's end, the oscillator runs, fading in, from block 201: the filter wakes in that block (no block late), reset,
    // and is given the oscillator's own fade, nothing on top of it.
    expect(walked.filter.calls()).toBe(walked.stopped + (260 - 201))
    expect(walked.filter.resets()).toBe(1)
    const given = walked.filter.last()
    const same = plain.filter.last().subarray(201 * BLOCK)
    expect(given.length).toBe(same.length)
    for (let i = 0; i < given.length; i++) expect(given[i]).toBe(same[i])
    // From the wake the render without the walks, within −80 dBFS (its filter still holds what was left of its ring, under −80 dB).
    let worst = 0
    for (let i = 201 * BLOCK; i < walked.out.length; i++) worst = Math.max(worst, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(worst)).toBeLessThan(-80)
    expect(peak(walked.out.subarray(205 * BLOCK))).toBeGreaterThan(0.05)
  })

  it('a comb bound to `Note.pitch` at C1 declares the tail of C1: the values it holds, not the stored ones (BACKLOG X20)', () => {
    const comb = { id: 'c', type: 'comb', params: { feedback: 0.9, pitch: 60 } }
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, comb, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>c.in', 'note.pitch>c.param:pitch', 'c.out>out.in'],
    )
    const instrument = instrumentOf(patch, 1)
    const copy = instrument.running().copies[0]![0] as RunningStage
    instrument.noteOn(24, 0.8)
    renderOf(instrument, 10)
    // Switched off, its tail is worked out from what it holds: the note's C1 (32.7 Hz), not the stored C4.
    instrument.setParam('c', ACTIVE_PARAM, 0)
    renderOf(instrument, 10)
    const held = nodeOf(copy, 'c').values
    const pitch = requireNodeDefinition('comb').params.findIndex((spec) => spec.id === 'pitch')
    expect(held[pitch]).toBe(24)
    const definition = requireNodeDefinition('comb')
    const declare = (values: Float64Array): number => (definition.tailSeconds as NonNullable<NodeDefinition['tailSeconds']>)(defaultNodeSetup(definition, RATE), values)
    const stored = declare(Float64Array.from(definition.params, (spec) => (comb.params as Record<string, number>)[spec.id] ?? spec.default))
    const atC1 = declare(held)
    expect(atC1 / stored).toBeGreaterThan(6.7)
    expect(atC1 / stored).toBeLessThan(8.1)
    expect(tailOf(copy, 'c')).toBe(Math.ceil(atC1 * RATE))
    expect(tailOf(copy, 'c')).toBe(declaredOf(copy, 'c', 'comb'))
  })

  it('a shared delay sleeps once its voices are silent and its tail has passed, and wakes at the next note with its first frames', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.5, release: 0.02 } }, { id: 'amp', type: 'gain' }, { id: 'd', type: 'delay', params: { time: 0.02, feedback: 0.3, mix: 1 } }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>d.in', 'd.out>out.in'],
    )
    const renders = (['walk', 'static'] as const).map((mode) => {
      const instrument = instrumentOf(patch, 2, mode)
      const delay = spyOn(nodeOf(instrument.running().shared, 'd'))
      const walks = dormancyWalks()
      const out = renderOf(instrument, 400, (b) => {
        if (b === 0 || b === 300) instrument.noteOn(57, 0.8)
        if (b === 20 || b === 320) instrument.noteOff(57)
      })
      return { out, calls: delay.calls(), state: stateOf(instrument.running().shared, 'd'), walks: dormancyWalks() - walks }
    })
    const [walked, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(plain.calls).toBe(400)
    expect(walked.calls).toBeLessThan(200)
    expect(walked.state).toBe('sleeping')
    // Nothing of the delay's is modulated: its sleep and its wake walk nothing, in the shared stage or a voice.
    expect(walked.walks).toBe(0)
    let worst = 0
    for (let i = 0; i < walked.out.length; i++) worst = Math.max(worst, Math.abs((walked.out[i] as number) - (plain.out[i] as number)))
    expect(dbfs(worst)).toBeLessThan(-80)
    expect(peak(walked.out.subarray(301 * BLOCK, 330 * BLOCK))).toBeGreaterThan(0.05)
    expect(secondDifference(walked.out, 299 * BLOCK)).toBeLessThan(secondDifference(plain.out, 299 * BLOCK) + 0.5)
  })
})
