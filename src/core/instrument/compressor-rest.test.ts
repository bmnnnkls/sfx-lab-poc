import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, type DspNode } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { dormancyOf } from './dormancy'
import type { RunningNode, RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * At rest (ADR-0005 `DspNode.atRest`, ADR-0008 rules 8 and 9, I4b step 10a): a compressor holds its gain reduction with no tail and no
 * reset, so silence stops it only once it has let go. Each render against the same graph with no walks and no sleep (`static`): within
 * −80 dBFS from the first frame the sound is back. Where the case would pass without the question, the control renders the engine without
 * it (`forgets`: no instance answers it) and must part from the awake render.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()
/** −80 dBFS, in the check's words. */
const BOUND = 1e-4

type Spec = Parameters<typeof noteGraphFrom>[0][number]
type Wires = readonly string[]
type How = 'awake' | 'walk' | 'forgets'

const IN: Spec = { id: 'in', type: 'trackIn' }
const OUT: Spec = { id: 'out', type: 'trackOut' }
const LOOSE: Spec = { id: 'loose', type: 'lfo' }
const comp = (params: Record<string, number> = {}, id = 'c'): Spec => ({ id, type: 'compressor', params: { threshold: -40, ratio: 10, release: 500, ...params } })
const ALONE: Wires = ['in.out>c.in', 'c.out>out.in']

/** A graph from specs and wires, a route where `@depth` follows. */
const graphOf = (nodes: readonly Spec[], wires: Wires): Patch => {
  const patch = noteGraphFrom([...nodes], wires.filter((wire) => !wire.includes('@')))
  const routes = wires.flatMap((wire, k) => {
    const [body = '', depth] = wire.split('@')
    if (depth === undefined) return []
    const [from = '', to = ''] = body.split('>')
    const [fromNode = '', fromPort = ''] = from.split('.')
    const at = to.indexOf('.')
    return [{ id: `route-${k}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, role: 'route' as const, depth: Number(depth) }]
  })
  return { ...patch, connections: [...patch.connections, ...routes] }
}

/** The instances of the compressors of a stage no longer answer the question: the engine without it. */
const forget = (stage: RunningStage): void => {
  for (const node of stage.nodes) for (const run of node.runs) (run as { atRest?: DspNode['atRest'] }).atRest = undefined
}
const stateOf = (stage: RunningStage, id: string): string => dormancyOf(stage, stage.nodes.findIndex((node) => node.id === id))

interface Play {
  readonly blocks: number
  /** The input sounds in these frames: one sine through all of them (0.5 unless `level`). */
  readonly sounds: ReadonlyArray<readonly [from: number, to: number]>
  readonly level?: number
  /** Stands for the silence between the sounds. */
  readonly floor?: number
  readonly sets?: ReadonlyArray<readonly [block: number, node: string, param: string, value: number]>
  readonly installs?: ReadonlyArray<readonly [block: number, patch: Patch]>
  readonly watch?: string
}

/** The left channel, and the watched node's state in each block. */
const play = (patch: Patch, how: How, what: Play): { readonly out: Float32Array; readonly states: readonly string[] } => {
  const compile = (of: Patch): ReturnType<typeof compileGraphPlan> => compileGraphPlan(of, { sampleRate: RATE, dormancy: how === 'awake' ? 'static' : 'walk' }, 1, 2)
  let fx = new FxGraph(compile(patch), RATE, SAMPLES, 120, createNonFiniteCount())
  if (how === 'forgets') forget(fx.running().stage)
  const out = new Float32Array(what.blocks * BLOCK)
  const states: string[] = []
  for (let b = 0; b < what.blocks; b++) {
    for (const [at, to] of what.installs ?? []) {
      if (at !== b) continue
      const plan = compile(to)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      fx = next
      if (how === 'forgets') forget(fx.running().stage)
    }
    for (const [at, node, param, value] of what.sets ?? []) if (at === b) fx.setParam(node, param, value)
    const input = new Float32Array(BLOCK).fill(what.floor ?? 0)
    for (let i = 0; i < BLOCK; i++) {
      const n = b * BLOCK + i
      for (const [from, to] of what.sounds) if (n >= from && n < to) input[i] = (what.level ?? 0.5) * Math.sin(n * 0.05)
    }
    out.set((fx.process([input], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    states.push(stateOf(fx.running().stage, what.watch ?? 'c'))
  }
  return { out, states }
}

const worst = (a: Float32Array, b: Float32Array, from = 0): number => {
  let most = 0
  for (let i = from; i < a.length; i++) {
    const d = Math.abs((a[i] as number) - (b[i] as number))
    if (!(d <= most)) most = d
  }
  return most
}
const dbfs = (value: number): string => (value === 0 ? 'bit for bit' : `${(20 * Math.log10(value)).toFixed(1)} dBFS`)
const report = (line: string): void => {
  if (process.env.REST_REPORT === '1') process.stdout.write(`${line}\n`)
}
const ms = (milliseconds: number): number => Math.round((milliseconds * RATE) / 1000)

/** The sound to block `quiet`, silence to block `back`, the sound again for 40 blocks. */
const gap = (quiet: number, back: number, more: Partial<Play> = {}): Play => ({ blocks: back + 40, sounds: [[0, quiet * BLOCK], [back * BLOCK, (back + 40) * BLOCK]], ...more })

describe('the step\'s case: 4 s of silence, threshold −40, ratio 10, release 500 ms', () => {
  it('the first two blocks of the sound peak at 0.3248, as awake; without the question at 0.0156', () => {
    const patch = graphOf([IN, comp(), OUT], ALONE)
    const peak = (how: How): number => play(patch, how, gap(60, 1500)).out.subarray(1500 * BLOCK, 1502 * BLOCK).reduce((most, x) => Math.max(most, Math.abs(x)), 0)
    expect(peak('awake').toFixed(4)).toBe('0.3248')
    expect(peak('walk')).toBe(peak('awake'))
    expect(peak('forgets').toFixed(4)).toBe('0.0156')
  })
})

describe('an absence of any length renders as awake', () => {
  for (const detector of [0, 1]) {
    for (const release of [5, 120, 500]) {
      it(`release ${release} ms, ${detector === 1 ? 'RMS' : 'peak'}: one block, 1, 10 and 50 ms, 0.5, 4 and 10 s`, () => {
        const patch = graphOf([IN, comp({ release, detector }), OUT], ALONE)
        let parted = 0
        for (const frames of [BLOCK, ms(1), ms(10), ms(50), ms(500), ms(4000), ms(10000)]) {
          const from = 60 * BLOCK
          const what: Play = { blocks: 100 + Math.ceil(frames / BLOCK), sounds: [[0, from], [from + frames, Infinity]] }
          const awake = play(patch, 'awake', what)
          const walk = play(patch, 'walk', what)
          const off = worst(walk.out, awake.out)
          report(`release ${release}, detector ${detector}, ${frames} frames: ${dbfs(off)}, ${walk.states.includes('sleeping') ? `asleep from ${walk.states.indexOf('sleeping') - 60} blocks` : 'never asleep'}`)
          expect(off, `${frames} frames`).toBeLessThan(BOUND)
          if (worst(play(patch, 'forgets', what).out, awake.out) > BOUND) parted++
        }
        // Without the question nearly every absence parts (a millisecond holds no whole silent block).
        expect(parted).toBeGreaterThan(3)
      })
    }
  }

  it('at the settings that hear most of what is held (threshold −60, ratio 20, no knee, the longest attack, 24 dB of make-up), from 0 dBFS, at the first block it may sleep through', () => {
    for (const detector of [0, 1]) {
      for (const knee of [0, 24]) {
        const patch = graphOf([IN, comp({ threshold: -60, ratio: 20, knee, attack: 100, release: 5, makeup: 24, detector }), OUT], ALONE)
        const asleep = play(patch, 'walk', gap(200, 400, { level: 1 })).states.indexOf('sleeping')
        expect(asleep).toBeGreaterThan(200)
        const what = gap(200, asleep + 1, { level: 1 })
        const walk = play(patch, 'walk', what)
        expect(walk.states[asleep]).toBe('sleeping')
        const off = worst(walk.out, play(patch, 'awake', what).out)
        report(`the hardest settings, detector ${detector}, knee ${knee}: ${dbfs(off)}`)
        expect(off).toBeLessThan(BOUND)
      }
    }
  })
})

describe('in each place, after each event', () => {
  const QUIET = 60
  const STOPPED: Wires = ['in.out>s.in', 's.out>c.in', 'c.out>out.in']
  const S: Spec = { id: 's', type: 'gain' }
  const patchOf = (release: number, ...more: readonly Spec[]): Patch => graphOf([IN, comp({ release }), OUT, ...more], ALONE)
  /** Each case at a release that lets go inside the silence (20 ms: it sleeps) and at one that does not (500 ms). */
  const CASES: ReadonlyArray<readonly [label: string, patch: (release: number) => Patch, more: (release: number, back: number) => Partial<Play>, sleeps?: false]> = [
    ['its switch off as the sound ends, on a block later', (r) => patchOf(r), () => ({ sets: [[QUIET - 2, 'c', ACTIVE_PARAM, 0], [QUIET - 1, 'c', ACTIVE_PARAM, 1]] })],
    ['an install at its first silent block', (r) => patchOf(r), (r) => ({ installs: [[QUIET, patchOf(r, LOOSE)]] })],
    ['installs while it lets go', (r) => patchOf(r), (r) => ({ installs: [[QUIET + 5, patchOf(r, LOOSE)], [QUIET + 6, patchOf(r)], [QUIET + 100, patchOf(r, LOOSE)]] })],
    ['an install while it sleeps', (r) => patchOf(r), (r) => ({ installs: [[QUIET + 400, patchOf(r, LOOSE)]] })],
    ['a threshold and a ratio set while it lets go', (r) => patchOf(r), () => ({ sets: [[QUIET + 20, 'c', 'threshold', -55], [QUIET + 20, 'c', 'ratio', 20]] })],
    ['its detector set while it lets go', (r) => patchOf(r), () => ({ sets: [[QUIET + 20, 'c', 'detector', 1]] })],
    ['a second compressor behind it', (r) => graphOf([IN, comp({ release: r }), comp({ release: r, threshold: -50 }, 'c2'), OUT], ['in.out>c.in', 'c.out>c2.in', 'c2.out>out.in']), () => ({ watch: 'c2' })],
    ['its sidechain wired', (r) => graphOf([IN, comp({ release: r }), OUT], [...ALONE, 'in.out>c.sidechain']), () => ({})],
    ['behind a gain switched off with the sound and on before it', (r) => graphOf([IN, S, comp({ release: r }), OUT], STOPPED), (_, back) => ({ sounds: [[0, Infinity]], sets: [[QUIET, 's', ACTIVE_PARAM, 0], [back - 3, 's', ACTIVE_PARAM, 1]] })],
    ['an LFO on its threshold, behind a gain switched off, back at one block (the next test: at others)', (r) => graphOf([IN, S, comp({ release: r }), { id: 'l', type: 'lfo', params: { rate: 3 } }, OUT], [...STOPPED, 'l.uni>c.param:threshold@0.2']), (_, back) => ({ sounds: [[0, Infinity]], sets: [[QUIET, 's', ACTIVE_PARAM, 0], [back - 3, 's', ACTIVE_PARAM, 1]] })],
    ['an LFO on its threshold under a quiet entry (rule 9: never asleep)', (r) => graphOf([IN, comp({ release: r }), { id: 'l', type: 'lfo', params: { rate: 3 } }, OUT], [...ALONE, 'l.uni>c.param:threshold@0.2']), () => ({}), false],
    ['its gain reduction wired (never asleep)', (r) => graphOf([IN, comp({ release: r }), { id: 'g', type: 'gain' }, OUT], ['in.out>c.in', 'c.out>g.in', 'c.gr>g.param:gain@0.01', 'g.out>out.in']), () => ({}), false],
  ]
  for (const [label, patchFor, more, sleeps] of CASES) {
    it(label, () => {
      let parted = 0
      for (const release of [20, 500]) {
        const back = QUIET + 600
        const what = gap(QUIET, back, more(release, back))
        const awake = play(patchFor(release), 'awake', what)
        const walk = play(patchFor(release), 'walk', what)
        const off = worst(walk.out, awake.out)
        report(`${label}, release ${release}: ${dbfs(off)}`)
        expect(off, `release ${release}`).toBeLessThan(BOUND)
        const rests = walk.states.slice(QUIET, back).some((state) => state !== 'running')
        expect(rests, `release ${release}`).toBe(sleeps !== false && release === 20)
        if (worst(play(patchFor(release), 'forgets', what).out, awake.out) > BOUND) parted++
      }
      // (Not at each release: a turn it had to take lets the check of its unread `gr` hold it, for as long as 600 blocks at 500 ms.)
      expect(parted > 0, 'without the question').toBe(sleeps !== false)
    })
  }

  it('an LFO on its threshold, behind a gain switched off, back at 24 blocks: as awake but for the wake (a part woken behind a stopped one has no ramp from the block before)', () => {
    for (const rate of [3, 20]) {
      for (const release of [20, 500]) {
        const patch = graphOf([IN, S, comp({ release }), { id: 'l', type: 'lfo', params: { rate } }, OUT], [...STOPPED, 'l.uni>c.param:threshold@0.2'])
        let parted = 0
        let wake = 0
        for (let k = 0; k < 24; k++) {
          const back = QUIET + 600 + k * 7
          const what = gap(QUIET, back, { sounds: [[0, Infinity]], sets: [[QUIET, 's', ACTIVE_PARAM, 0], [back - 3, 's', ACTIVE_PARAM, 1]] })
          const awake = play(patch, 'awake', what).out
          const walk = play(patch, 'walk', what).out
          // The gain is set on before block back - 3 and read at its end: it fades in, and the compressor wakes, at back - 2.
          const from = (back - 2) * BLOCK
          const after = from + 2 * BLOCK
          expect(worst(walk.subarray(0, from), awake.subarray(0, from)), `${rate} Hz, ${release} ms, back at ${back}, before`).toBeLessThan(BOUND)
          expect(worst(walk, awake, after), `${rate} Hz, ${release} ms, back at ${back}, after`).toBeLessThan(BOUND)
          const here = worst(walk.subarray(from, after), awake.subarray(from, after))
          if (here > wake) wake = here
          // Held, it never stopped: no wake, no limit.
          if (release === 500) expect(here, `${rate} Hz, back at ${back}`).toBe(0)
          if (worst(play(patch, 'forgets', what).out, awake, after) > BOUND) parted++
        }
        report(`an LFO at ${rate} Hz behind a gain switched off, release ${release}: the wake's two blocks ${dbfs(wake)}, parted without the question ${parted} of 24`)
        expect(parted, 'without the question').toBe(24)
      }
    }
  }, 60_000)

  it('the release set while it lets go: it sleeps by the new one, and wakes as awake', () => {
    for (const [from, to, sleeps] of [[500, 5, true], [20, 500, false]] as const) {
      const what = gap(QUIET, QUIET + 600, { sets: [[QUIET + 20, 'c', 'release', to]] })
      const walk = play(patchOf(from), 'walk', what)
      expect(worst(walk.out, play(patchOf(from), 'awake', what).out)).toBeLessThan(BOUND)
      expect(walk.states.slice(QUIET, QUIET + 600).includes('sleeping')).toBe(sleeps)
    }
  })

  it('an input under −100 dBFS that its detector still follows above what it lets go at holds it awake: cost, no difference', () => {
    const what = gap(QUIET, QUIET + 600, { floor: 9e-6 })
    const walk = play(patchOf(20), 'walk', what)
    expect(worst(walk.out, play(patchOf(20), 'awake', what).out)).toBe(0)
    expect(walk.states.includes('sleeping')).toBe(false)
  })

  it('stopped another way it stops at once, as before: its own switch, and a reader switched off', () => {
    const patch = graphOf([IN, comp(), { id: 'g', type: 'gain' }, OUT], ['in.out>c.in', 'c.out>g.in', 'g.out>out.in'])
    for (const node of ['c', 'g']) {
      const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
      const process = vi.spyOn((fx.running().stage.byId.get('c') as RunningNode).runs[0] as DspNode, 'process')
      for (let b = 0; b < 40; b++) {
        if (b === 20) fx.setParam(node, ACTIVE_PARAM, 0)
        fx.process([new Float32Array(BLOCK).fill(0.5)], BLOCK)
      }
      // Set before block 20, read at its end, faded over 21 and 22.
      expect(process, node).toHaveBeenCalledTimes(23)
    }
  })
})

describe('in an instrument, whose compressor is in the shared stage', () => {
  const NODES: readonly Spec[] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 } }, { id: 'amp', type: 'gain', params: { gain: 0.5 } }, { id: 'v', type: 'gain' }, { id: 'out', type: 'output' }]
  // The dry signal is heard too, so nothing before the compressor goes backward dormant (an oscillator that did would resume its phase).
  const WIRES: Wires = ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv']
  type Sound = readonly [number, 'on' | 'off' | { readonly node: string; readonly value: number } | 'install']
  const render = (patch: Patch, how: How, blocks: number, events: readonly Sound[], other?: Patch): { readonly out: Float32Array; readonly states: readonly string[] } => {
    const compile = (of: Patch): ReturnType<typeof compileInstrumentPlan> => compileInstrumentPlan(of, { sampleRate: RATE, dormancy: how === 'awake' ? 'static' : 'walk' })
    const plan = compile(patch)
    expect(plan.shared.nodes.map((node) => node.id)).toContain('c')
    let instrument = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    if (how === 'forgets') forget(instrument.running().shared)
    const out = new Float32Array(blocks * BLOCK)
    const states: string[] = []
    for (let b = 0; b < blocks; b++) {
      for (const [at, event] of events) {
        if (at !== b) continue
        if (event === 'on') instrument.noteOn(57, 0.9)
        else if (event === 'off') instrument.noteOff(57)
        else if (event === 'install') {
          const next = compile(other as Patch)
          const build = instrumentBuild(next, RATE, 2, SAMPLES, undefined, instrument.running()).finish()
          const made = new Instrument(next, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
          made.adopt(instrument, build)
          instrument = made
          if (how === 'forgets') forget(instrument.running().shared)
        } else instrument.setParam(event.node, ACTIVE_PARAM, event.value)
      }
      out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      states.push(stateOf(instrument.running().shared, 'c'))
    }
    return { out, states }
  }
  const quiet = (release: number, ...more: readonly Spec[]): Patch => graphOf([...NODES, comp({ release }), ...more], [...WIRES, 'amp.out>v.in', 'v.out>c.in', 'c.out>out.in', 'amp.out>out.in'])
  // `eq` is shared by its type, so it and the compressor behind it are both in the shared stage: switched off, it leaves a stopped output.
  const stopped = (release: number): Patch => graphOf([...NODES, { id: 's', type: 'eq' }, comp({ release })], [...WIRES, 'amp.out>s.in', 's.out>c.in', 'c.out>out.in', 'amp.out>out.in'])
  const CASES: ReadonlyArray<readonly [string, (release: number) => Patch, readonly Sound[], string]> = [
    ['the voices end and a note starts again', quiet, [[0, 'on'], [40, 'off'], [700, 'on']], 'sleeping'],
    ['an install while it lets go', quiet, [[0, 'on'], [40, 'off'], [90, 'install'], [700, 'on']], 'sleeping'],
    ['a shared part before it switched off and on under a held note', stopped, [[0, 'on'], [40, { node: 's', value: 0 }], [700, { node: 's', value: 1 }]], 'dormant'],
    ['a voice part before it switched off and on under a held note', quiet, [[0, 'on'], [40, { node: 'v', value: 0 }], [700, { node: 'v', value: 1 }]], 'sleeping'],
  ]
  for (const [label, patchOf, events, state] of CASES) {
    it(`${label}: as awake, asleep in between at a release of 20 ms and not at 500`, () => {
      for (const release of [20, 500]) {
        const other = quiet(release, LOOSE)
        const awake = render(patchOf(release), 'awake', 760, events, other)
        const walk = render(patchOf(release), 'walk', 760, events, other)
        report(`instrument, ${label}, release ${release}: ${dbfs(worst(walk.out, awake.out))}`)
        expect(worst(walk.out, awake.out), `release ${release}`).toBeLessThan(BOUND)
        expect(new Set(walk.states.slice(100, 690)).has(state), `release ${release}`).toBe(release === 20)
        expect(worst(render(patchOf(release), 'forgets', 760, events, other).out, awake.out), `release ${release}, without the question`).toBeGreaterThan(BOUND)
      }
    })
  }
})

describe('it does sleep in the end', () => {
  // ln(1e12) = 27.6 times the release from a follower at 1 (0 dBFS), whatever the other settings.
  for (const release of [5, 120, 500]) {
    it(`release ${release} ms, from 0 dBFS: after 27.6 releases`, () => {
      const expected = (Math.log(1e12) * release * RATE) / 1000 / BLOCK
      const quiet = 300
      const asleep = play(graphOf([IN, comp({ release, attack: 0.1 }), OUT], ALONE), 'walk', { blocks: quiet + Math.ceil(expected) + 10, sounds: [[0, quiet * BLOCK]], level: 1 }).states.indexOf('sleeping') - quiet
      report(`release ${release}: asleep ${((asleep * BLOCK) / RATE).toFixed(3)} s after the sound (${asleep} blocks)`)
      expect(Math.abs(asleep - expected)).toBeLessThan(expected * 0.02 + 2)
      expect((asleep * BLOCK) / RATE).toBeLessThan(14)
    })
  }

  it('never fed, it stops in the second block', () => {
    expect(play(graphOf([IN, comp(), OUT], ALONE), 'walk', { blocks: 3, sounds: [] }).states[1]).toBe('sleeping')
  })

  it('the question is asked of one never fed too: a quiet input its detector follows above what it lets go at keeps it awake from the start', () => {
    // Under −100 dBFS from the first block, so silence to rule 9 and never fed: without the question it would sleep.
    const what: Play = { blocks: 60, sounds: [], floor: 9e-6 }
    const patch = graphOf([IN, comp(), OUT], ALONE)
    expect(play(patch, 'walk', what).states.includes('sleeping')).toBe(false)
    expect(play(patch, 'forgets', what).states[1]).toBe('sleeping')
  })
})

describe('every instance is asked', () => {
  // The shipped compressor has one instance, so a gain stands for it: lifted over two channels it has two, each given its own answer here.
  for (const [first, second] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    it(`the first at rest: ${first}, the second: ${second}`, () => {
      const plan = compileGraphPlan(graphOf([IN, { id: 'g', type: 'gain' }, OUT], ['in.out>g.in', 'g.out>out.in']), { sampleRate: RATE, dormancy: 'walk' }, 2, 2)
      const fx = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount())
      const stage = fx.running().stage
      const runs = (stage.byId.get('g') as RunningNode).runs as Array<DspNode & { atRest?: DspNode['atRest'] }>
      expect(runs.length).toBe(2)
      ;[first, second].forEach((rest, r) => ((runs[r] as DspNode).atRest = () => rest))
      const states: string[] = []
      for (let b = 0; b < 20; b++) {
        const loud = new Float32Array(BLOCK).fill(b < 5 ? 0.5 : 0)
        fx.process([loud, loud], BLOCK)
        states.push(stateOf(stage, 'g'))
      }
      expect(states.includes('sleeping')).toBe(first && second)
    })
  }
})
