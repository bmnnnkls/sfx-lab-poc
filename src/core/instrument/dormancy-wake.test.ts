import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM } from '../dsp'
import { type ModuleDefinition, type Patch, flattenScopes, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { dormancyOf } from './dormancy'
import type { RunningNode, RunningStage } from './executor'
import { type Given, givenTo } from './fixtures/given'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { ENTERING, LEAVING, switchState } from './switch'

/*
 * The faults the first build of I4b step 6 had (REPORT-i4b-dormancy sections 2 and 4, the plan's ledger), each as a test: a node that
 * keeps its input in its state, stopped by dormancy, by a use around it or by a plan that no longer hears it, and woken again, whatever its
 * own switch, a use or an install does meanwhile. Each fails on that build. The bound is the plan's: the largest second difference on the
 * 110 Hz sine at −20 dBFS under −60 dBFS, read at the graph's output and at the input the node is given (`fixtures/given.ts`: what enters
 * a delay line plays back, so a junction, a corner, a cut or a missing fade in is a step there whatever the output does at the time).
 * Then the same over every block an install can fall on, and every state a node can be in when a plan stops hearing it.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()
const CLICK = -60
/** The sine's onset: 1024 frames (a sine started at full level has a corner at frame 0, which a delay echoes). */
const ONSET = 1024

const dbfs = (value: number): number => 20 * Math.log10(value)
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}
const peak = (signal: Float32Array): number => signal.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)

const sineAt = (n: number): number => 0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET))
const sineBlock = (block: number): Float32Array => Float32Array.from({ length: BLOCK }, (_, i) => sineAt(block * BLOCK + i))
const zeroBlock = (): Float32Array => new Float32Array(BLOCK)
type Input = (block: number) => Float32Array

const planOf = (patch: Patch, modules: readonly ModuleDefinition[] = []) => {
  const scoped = flattenScopes(patch, modules)
  return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
}
const fxOf = (patch: Patch, modules: readonly ModuleDefinition[] = []): FxGraph => new FxGraph(planOf(patch, modules), RATE, SAMPLES, 120, createNonFiniteCount())
const stageOf = (fx: FxGraph): RunningStage => fx.running().stage
const nodeOf = (fx: FxGraph, id: string): RunningNode => stageOf(fx).byId.get(id) as RunningNode
const stateOf = (fx: FxGraph, id: string): string => dormancyOf(stageOf(fx), stageOf(fx).nodes.findIndex((node) => node.id === id))

/** `blocks` blocks from block `from`, `before(b)` before each: the left channel. */
const play = (fx: FxGraph, blocks: number, from: number, before?: (block: number) => void, input: Input = sineBlock): Float32Array => {
  const out = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(from + b)
    out.set((fx.process([input(from + b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return out
}

/** An install as the engine makes one (ADR-0010 rule 3): the running graph's changed inputs fade down over block `block`, then the adopt. */
const install = (fx: FxGraph, patch: Patch, block: number, modules: readonly ModuleDefinition[] = [], input: Input = sineBlock): FxGraph => {
  const plan = planOf(patch, modules)
  const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
  build.stage.fadeDown()
  play(fx, 1, block, undefined, input)
  const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
  next.adopt(fx, build)
  build.stage.startFades()
  return next
}

/** What the graph adds to the dry sine, `out` starting at block `from`. */
const wetOf = (out: Float32Array, from: number): Float32Array => Float32Array.from(out, (value, i) => value - sineAt(from * BLOCK + i))

const DELAY = { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }

/**
 * The sine dry to the output, and into the delay `d` (50 ms, feedback 0.5: a tail of 0.76 s, 286 blocks) whose only reader is the gain `g`.
 * `pre`: the delay's input through a gain of its own (an install that rewires it); `loose`: an LFO nothing reads (an install that changes
 * nothing of the delay); `heard` false: the wire from the delay to `g` gone (a plan that does not hear it); `bypass`: the delay bypassed
 * when off.
 */
const echo = ({ pre = false, loose = false, heard = true, bypass = false } = {}): Patch => {
  const patch = noteGraphFrom(
    [
      { id: 'in', type: 'trackIn' },
      { ...DELAY, ...(bypass ? { whenInactive: 'bypass' as const } : {}) },
      { id: 'g', type: 'gain' },
      { id: 'out', type: 'trackOut' },
      ...(pre ? [{ id: 'pre', type: 'gain' }] : []),
      ...(loose ? [{ id: 'l', type: 'lfo' }] : []),
    ],
    ['in.out>out.in', ...(pre ? ['in.out>pre.in', 'pre.out>d.in'] : ['in.out>d.in']), ...(heard ? ['d.out>g.in'] : []), 'g.out>out.in'],
  )
  return patch
}

/** A module: the delay `d` into a gain `g`, its input and its output the module's. */
const ECHO: ModuleDefinition = {
  id: 'echo',
  name: 'Echo',
  patch: noteGraphFrom([DELAY, { id: 'g', type: 'gain' }], ['d.out>g.in']),
  inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }],
  outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
  knobs: [],
}
/** The sine dry to the output (`dry`), and through a use `u` of `ECHO`; `heard` false: nothing reads the use. */
const inUse = ({ dry = true, heard = true, loose = false } = {}): Patch => {
  const flat = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }, ...(loose ? [{ id: 'l', type: 'lfo' }] : [])], dry ? ['in.out>out.in'] : [])
  return {
    nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'echo', x: 0, y: 0, params: {} }],
    connections: [...flat.connections, { id: 'u-in', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } }, ...(heard ? [{ id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }] : [])],
  }
}

/** The two bounds over a render: at the output (what the graph adds to the dry sine from block `from` on) and at the delay's own input. */
const expectNoStep = (wet: Float32Array, delay: Given, label: string): void => {
  expect(secondDifference(wet), `${label}: at the output`).toBeLessThan(CLICK)
  expect(delay.click(ONSET + 2), `${label}: at the delay's input`).toBeLessThan(CLICK)
}

describe('the report\'s seven (N1 to N7)', () => {
  it('N1: a use switched off around the block its inner delay goes dormant, both back: no step (the first build: −27.5 dBFS)', () => {
    for (let useOffAt = 40; useOffAt <= 47; useOffAt++) {
      const fx = fxOf(inUse(), [ECHO])
      const delay = givenTo(nodeOf(fx, 'u/d'))
      play(fx, 60, 0, (b) => {
        if (b === 40) fx.setParam('u/g', ACTIVE_PARAM, 0)
        if (b === useOffAt) fx.setParam('u', ACTIVE_PARAM, 0)
      })
      const out = play(fx, 80, 60, (b) => {
        if (b !== 60) return
        fx.setParam('u', ACTIVE_PARAM, 1)
        fx.setParam('u/g', ACTIVE_PARAM, 1)
      })
      expectNoStep(wetOf(out, 60), delay, `the use off before block ${useOffAt}`)
    }
  })

  it('N2: an install that rewires the input of a delay around the block it goes dormant, or long after: no step at its next wake (−20.3 dBFS)', () => {
    for (const installAt of [41, 42, 43, 44, 45, 46, 100]) {
      let fx = fxOf(echo())
      const delay = givenTo(nodeOf(fx, 'd'))
      play(fx, installAt, 0, (b) => b === 40 && fx.setParam('g', ACTIVE_PARAM, 0))
      fx = install(fx, echo({ pre: true }), installAt)
      const back = installAt + 20
      play(fx, back - installAt - 1, installAt + 1)
      fx.setParam('g', ACTIVE_PARAM, 1)
      expectNoStep(wetOf(play(fx, 80, back), back), delay, `the install at block ${installAt}`)
    }
  })

  it('N3: the delay\'s own switch going off around the block it goes dormant, an install in between: no step (−20.4 dBFS)', () => {
    for (let offAt = 42; offAt <= 44; offAt++) {
      for (let installAt = offAt; installAt <= offAt + 2; installAt++) {
        let fx = fxOf(echo())
        const delay = givenTo(nodeOf(fx, 'd'))
        play(fx, offAt, 0, (b) => b === 40 && fx.setParam('g', ACTIVE_PARAM, 0))
        fx.setParam('d', ACTIVE_PARAM, 0)
        if (installAt > offAt) play(fx, installAt - offAt, offAt)
        fx = install(fx, echo({ loose: true }), installAt)
        play(fx, 60 - installAt - 1, installAt + 1)
        fx.setParam('d', ACTIVE_PARAM, 1)
        fx.setParam('g', ACTIVE_PARAM, 1)
        expectNoStep(wetOf(play(fx, 80, 60), 60), delay, `the delay off before block ${offAt}, the install at ${installAt}`)
      }
    }
  })

  it('N4: a running delay an install stops hearing while its source runs on, heard again inside its tail: reset, no step (−35.8 dBFS)', () => {
    for (const away of [3, 10, 40]) {
      let fx = fxOf(echo())
      const delay = givenTo(nodeOf(fx, 'd'))
      play(fx, 40, 0)
      fx = install(fx, echo({ heard: false }), 40)
      play(fx, away, 41)
      expect(delay.calls(), `away ${away} blocks`).toBe(41)
      fx = install(fx, echo(), 41 + away)
      const out = play(fx, 80, 42 + away)
      expect(delay.resets(), `away ${away} blocks`).toBe(1)
      expectNoStep(wetOf(out, 42 + away), delay, `away ${away} blocks`)
    }
  })

  it('N5: a delay dormant longer than its tail, then its use off and on: reset when it wakes, nothing of 1.1 s before out of silence', () => {
    const fx = fxOf(inUse({ dry: false }), [ECHO])
    const delay = givenTo(nodeOf(fx, 'u/d'))
    // The sine for 40 blocks, the inner reader off at block 20 (the delay goes dormant with the sine's echoes in its line); then silence.
    play(fx, 40, 0, (b) => b === 20 && fx.setParam('u/g', ACTIVE_PARAM, 0))
    expect(stateOf(fx, 'u/d')).toBe('dormant')
    // 400 blocks: longer than its tail. Then the use off for 10 blocks, and on.
    play(fx, 400, 40, undefined, zeroBlock)
    play(fx, 10, 440, (b) => b === 440 && fx.setParam('u', ACTIVE_PARAM, 0), zeroBlock)
    fx.setParam('u', ACTIVE_PARAM, 1)
    fx.setParam('u/g', ACTIVE_PARAM, 1)
    const out = play(fx, 60, 450, undefined, zeroBlock)
    expect(delay.resets()).toBe(1)
    expect(peak(out)).toBe(0)
  })

  it('N6: an idle voice whose comb was dormant at its note\'s end, an install, the next note from silence: as with no install', () => {
    const voice = (loose: boolean): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator' },
          { id: 'cb', type: 'comb', params: { feedback: 0.9 } },
          { id: 'g', type: 'gain' },
          { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
          { id: 'amp', type: 'gain' },
          { id: 'out', type: 'output' },
          ...(loose ? [{ id: 'x', type: 'lfo' }] : []),
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>cb.in', 'cb.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
      )
    const run = (withInstall: boolean): { largest: number; resets: number } => {
      let instrument = new Instrument(compileInstrumentPlan(voice(false), { sampleRate: RATE }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
      const copy = (): RunningStage => instrument.running().copies[0]?.[0] as RunningStage
      instrument.noteOn(57, 0.8)
      for (let b = 0; b < 20; b++) instrument.render(BLOCK)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      for (let b = 0; b < 10; b++) instrument.render(BLOCK)
      expect(dormancyOf(copy(), copy().nodes.findIndex((node) => node.id === 'cb'))).toBe('dormant')
      const comb = givenTo(copy().byId.get('cb') as RunningNode)
      instrument.noteOff(57)
      for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
      if (withInstall) {
        const plan = compileInstrumentPlan(voice(true), { sampleRate: RATE })
        const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
        const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
        next.adopt(instrument, build)
        instrument = next
      }
      for (let b = 0; b < 4; b++) instrument.render(BLOCK)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      // The oscillator off for the next note: what the comb gives is only what it held.
      instrument.setParam('osc', ACTIVE_PARAM, 0)
      instrument.noteOn(57, 0.8)
      let largest = 0
      for (let b = 0; b < 10; b++) {
        instrument.render(BLOCK)
        largest = Math.max(largest, peak(((copy().byId.get('cb') as RunningNode).ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, BLOCK)))
      }
      return { largest, resets: comb.resets() }
    }
    const [plain, installed] = [run(false), run(true)]
    expect(plain).toEqual({ largest: 0, resets: 1 })
    expect(installed).toEqual(plain)
  })

  it('a comb an install stopped hearing while its note sounded, heard again by an install while its voice is idle: the next note starts it from silence, however soon the note ended', () => {
    // An idle copy's clock stands still, so the absence it shows is the note's last blocks only, inside the comb's tail: a voice's start
    // from silence counts any absence as longer than a tail.
    const voice = (heard: boolean): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator' },
          { id: 'cb', type: 'comb', params: { feedback: 0.9 } },
          { id: 'g', type: 'gain' },
          { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.01 } },
          { id: 'amp', type: 'gain' },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>cb.in', 'osc.out>g.in', ...(heard ? ['cb.out>g.in'] : []), 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
      )
    let instrument = new Instrument(compileInstrumentPlan(voice(true), { sampleRate: RATE }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    const copy = (): RunningStage => instrument.running().copies[0]?.[0] as RunningStage
    const reinstall = (heard: boolean): void => {
      const plan = compileInstrumentPlan(voice(heard), { sampleRate: RATE })
      const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
      const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
      next.adopt(instrument, build)
      instrument = next
    }
    instrument.noteOn(57, 0.8)
    for (let b = 0; b < 20; b++) instrument.render(BLOCK)
    const comb = givenTo(copy().byId.get('cb') as RunningNode)
    reinstall(false)
    instrument.render(BLOCK)
    expect(dormancyOf(copy(), copy().nodes.findIndex((node) => node.id === 'cb'))).toBe('unheard')
    instrument.noteOff(57)
    let ended = 0
    for (; ended < 2000 && instrument.activeVoiceCount > 0; ended++) instrument.render(BLOCK)
    expect(ended).toBeLessThan(30)
    reinstall(true)
    // The oscillator off for the next note: what the comb gives is only what it held.
    instrument.setParam('osc', ACTIVE_PARAM, 0)
    const resets = comb.resets()
    instrument.noteOn(57, 0.8)
    let largest = 0
    for (let b = 0; b < 10; b++) {
      instrument.render(BLOCK)
      largest = Math.max(largest, peak(((copy().byId.get('cb') as RunningNode).ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, BLOCK)))
    }
    expect(comb.resets()).toBeGreaterThan(resets)
    expect(largest).toBe(0)
  })

  it('N7: installs while a delay is dormant do not run it: nothing of what played at each install is in its line when it wakes', () => {
    for (const installs of [1, 3]) {
      let fx = fxOf(echo())
      const delay = givenTo(nodeOf(fx, 'd'))
      // Dormant for 400 blocks, longer than its tail, the sine running on.
      play(fx, 440, 0, (b) => b === 40 && fx.setParam('g', ACTIVE_PARAM, 0))
      const ran = delay.calls()
      let block = 440
      for (let k = 0; k < installs; k++) {
        fx = install(fx, echo({ loose: k % 2 === 0 }), block)
        play(fx, 5, block + 1)
        block += 6
      }
      play(fx, 460 - block, block)
      expect(stateOf(fx, 'd'), `${installs} installs`).toBe('dormant')
      expect(delay.calls(), `${installs} installs`).toBe(ran)
      fx.setParam('g', ACTIVE_PARAM, 1)
      // The delay's own output for the 45 ms after it wakes (block 461 on): before its first echo of what it takes in now.
      const tapped = new Float32Array(18 * BLOCK)
      for (let b = 0; b < 18; b++) {
        play(fx, 1, 460 + b)
        tapped.set((nodeOf(fx, 'd').ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      expect(peak(tapped.subarray(BLOCK, BLOCK + 2100)), `${installs} installs`).toBe(0)
    }
  })
})

describe('blocker 8: a kept node an install stops hearing while its own switch fades', () => {
  /** The sine into the delay and a gain `k`, both to the output; `heard` false: the delay's wire to the output gone. */
  const patchOf = (heard: boolean): Patch =>
    noteGraphFrom([{ id: 'in', type: 'trackIn' }, DELAY, { id: 'k', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'in.out>k.in', 'k.out>out.in', ...(heard ? ['d.out>out.in'] : [])])
  /** The delay's own output over `blocks` blocks. */
  const tapped = (fx: FxGraph, blocks: number, from: number, input: Input): Float32Array => {
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) {
      play(fx, 1, from + b, undefined, input)
      out.set((nodeOf(fx, 'd').ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return out
  }

  for (const state of ['running', 'fading off', 'fading on'] as const) {
    for (const gap of [10, 400]) {
      it(`${state} at the install, unheard for ${gap} blocks of silence, heard again: its fade settled, its stop recorded, and it wakes empty`, () => {
        let fx = fxOf(patchOf(true))
        if (state === 'fading on') fx.setParam('d', ACTIVE_PARAM, 0)
        play(fx, 400, 0)
        if (state === 'fading off') fx.setParam('d', ACTIVE_PARAM, 0)
        if (state === 'fading on') fx.setParam('d', ACTIVE_PARAM, 1)
        // The install's block: the switch is read at its end, so the delay is one block into its fade at the adopt.
        fx = install(fx, patchOf(false), 400, [], state === 'fading on' ? sineBlock : zeroBlock)
        play(fx, 2, 401, undefined, zeroBlock)
        // Not heard, it fades nothing: the fade is where it goes, not left in flight for good.
        expect([ENTERING, LEAVING]).not.toContain(switchState(nodeOf(fx, 'd')))
        play(fx, gap - 2, 403, undefined, zeroBlock)
        fx = install(fx, patchOf(true), 401 + gap, [], zeroBlock)
        play(fx, 3, 402 + gap, undefined, zeroBlock)
        fx.setParam('d', ACTIVE_PARAM, 1)
        // Silence in: reset, it gives nothing; resumed, the sine's echoes from before the install.
        expect(peak(tapped(fx, 60, 405 + gap, zeroBlock)), 'silence in').toBe(0)
        // And it runs again: the sine in, its echoes out.
        expect(peak(tapped(fx, 40, 465 + gap, sineBlock)), 'the sine in').toBeGreaterThan(0.05)
      })
    }
  }
})

describe('installs at every block of every fade in flight', () => {
  /*
   * One timeline, the install moved over it: `g` off before block 40 (its fade over 41 and 42, the delay dormant from 43), `g` on before
   * 60 (the delay wakes at 61: its wake fade and `g`'s over 61 and 62), the delay's own switch off before 70 (its two fades over 71 to
   * 74) and on before 80 (81 to 84), `g` off before 90 while the delay's switch goes off too, both on before 100.
   */
  const events = (fx: FxGraph, b: number, d = 'd', g = 'g'): void => {
    if (b === 40) fx.setParam(g, ACTIVE_PARAM, 0)
    if (b === 60) fx.setParam(g, ACTIVE_PARAM, 1)
    if (b === 70) fx.setParam(d, ACTIVE_PARAM, 0)
    if (b === 80) fx.setParam(d, ACTIVE_PARAM, 1)
    if (b === 90) {
      fx.setParam(g, ACTIVE_PARAM, 0)
      fx.setParam(d, ACTIVE_PARAM, 0)
    }
    if (b === 100) {
      fx.setParam(g, ACTIVE_PARAM, 1)
      fx.setParam(d, ACTIVE_PARAM, 1)
    }
  }

  for (const [label, changed] of [['that changes nothing of the delay', { loose: true }], ['that rewires the delay\'s input', { pre: true }]] as const) {
    it(`an install ${label}, at each block from 38 to 106: no step at the output, none at the delay's input`, () => {
      let worst = -Infinity
      let worstGiven = -Infinity
      let where = -1
      for (let installAt = 38; installAt <= 106; installAt++) {
        let fx = fxOf(echo())
        const delay = givenTo(nodeOf(fx, 'd'))
        const head = play(fx, installAt, 0, (b) => events(fx, b))
        events(fx, installAt)
        const plan = planOf(echo(changed))
        const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
        build.stage.fadeDown()
        const edge = play(fx, 1, installAt)
        const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
        next.adopt(fx, build)
        build.stage.startFades()
        fx = next
        const tail = play(fx, 150 - installAt - 1, installAt + 1, (b) => events(fx, b))
        const click = secondDifference(wetOf(Float32Array.of(...head, ...edge, ...tail), 0), 36 * BLOCK)
        const given = delay.click(ONSET + 2)
        if (Math.max(click, given) > Math.max(worst, worstGiven)) where = installAt
        worst = Math.max(worst, click)
        worstGiven = Math.max(worstGiven, given)
      }
      process.env.DORMANCY_REPORT === '1' && process.stdout.write(`an install ${label}: worst ${worst.toFixed(1)} dBFS at the output, ${worstGiven.toFixed(1)} dBFS at the delay's input (the install at block ${where})\n`)
      expect(worst, `the install at block ${where}`).toBeLessThan(CLICK)
      expect(worstGiven, `the install at block ${where}`).toBeLessThan(CLICK)
    }, 60_000)
  }

  it('inside a use: the use switched off and on over the same timeline, an install at each block from 38 to 106', () => {
    // The inner reader `u/g` off before 40 and on before 60; the use off before 70 and on before 80; both off before 90, on before 100.
    let worst = -Infinity
    let worstGiven = -Infinity
    let where = -1
    for (let installAt = 38; installAt <= 106; installAt++) {
      let fx = fxOf(inUse(), [ECHO])
      const delay = givenTo(nodeOf(fx, 'u/d'))
      const head = play(fx, installAt, 0, (b) => events(fx, b, 'u', 'u/g'))
      events(fx, installAt, 'u', 'u/g')
      const plan = planOf(inUse({ loose: true }), [ECHO])
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      const edge = play(fx, 1, installAt)
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      fx = next
      const tail = play(fx, 150 - installAt - 1, installAt + 1, (b) => events(fx, b, 'u', 'u/g'))
      const click = secondDifference(wetOf(Float32Array.of(...head, ...edge, ...tail), 0), 36 * BLOCK)
      const given = delay.click(ONSET + 2)
      if (Math.max(click, given) > Math.max(worst, worstGiven)) where = installAt
      worst = Math.max(worst, click)
      worstGiven = Math.max(worstGiven, given)
    }
    process.env.DORMANCY_REPORT === '1' && process.stdout.write(`inside a use: worst ${worst.toFixed(1)} dBFS at the output, ${worstGiven.toFixed(1)} dBFS at the delay's input (the install at block ${where})\n`)
    expect(worst, `the install at block ${where}`).toBeLessThan(CLICK)
    expect(worstGiven, `the install at block ${where}`).toBeLessThan(CLICK)
  }, 60_000)
})

describe('a plan that stops hearing a node, in each state the node can be in, and hears it again', () => {
  type State = 'running' | 'fading off' | 'fading on' | 'off' | 'bypassed' | 'inside an off use' | 'dormant' | 'waking'
  const STATES: readonly State[] = ['running', 'fading off', 'fading on', 'off', 'bypassed', 'inside an off use', 'dormant', 'waking']
  /** The states in which the delay was running when the plan stopped hearing it, or dormancy had stopped it while it ran: it wakes empty. */
  const CUT: ReadonlySet<State> = new Set(['running', 'fading off', 'fading on', 'dormant', 'waking'])

  /**
   * The delay brought to `state` by block 60, the install that stops hearing it at 60, `away` blocks, the install that hears it again,
   * then everything on: what the graph adds from the second install on, the delay's tap, and its own output from there.
   */
  const run = (state: State, away: number, input: Input): { wet: Float32Array; delay: Given; out: Float32Array } => {
    const used = state === 'inside an off use'
    const d = used ? 'u/d' : 'd'
    const patch = (heard: boolean): Patch => (used ? inUse({ heard }) : echo({ heard, bypass: state === 'bypassed' }))
    const modules = used ? [ECHO] : []
    let fx = fxOf(patch(true), modules)
    const delay = givenTo(nodeOf(fx, d))
    play(fx, 60, 0, (b) => {
      if (b === 40 && (state === 'off' || state === 'bypassed' || state === 'fading on')) fx.setParam(d, ACTIVE_PARAM, 0)
      if (b === 40 && used) fx.setParam('u', ACTIVE_PARAM, 0)
      if (b === 40 && (state === 'dormant' || state === 'waking')) fx.setParam(used ? 'u/g' : 'g', ACTIVE_PARAM, 0)
      // Read at block 58's end, the delay wakes at 59: one block into its wake fade at the install's block.
      if (b === 58 && state === 'waking') fx.setParam('g', ACTIVE_PARAM, 1)
    })
    // Read at the end of the install's own block: one block into its fade at the adopt.
    if (state === 'fading off') fx.setParam(d, ACTIVE_PARAM, 0)
    if (state === 'fading on') fx.setParam(d, ACTIVE_PARAM, 1)
    fx = install(fx, patch(false), 60, modules)
    play(fx, away, 61, undefined, input)
    fx = install(fx, patch(true), 61 + away, modules, input)
    fx.setParam(d, ACTIVE_PARAM, 1)
    fx.setParam(used ? 'u/g' : 'g', ACTIVE_PARAM, 1)
    if (used) fx.setParam('u', ACTIVE_PARAM, 1)
    const from = 62 + away
    const out = new Float32Array(100 * BLOCK)
    const own = new Float32Array(100 * BLOCK)
    for (let b = 0; b < 100; b++) {
      out.set(play(fx, 1, from + b, undefined, input), b * BLOCK)
      own.set((nodeOf(fx, d).ios[0]?.outputs[0]?.[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return { wet: input === sineBlock ? wetOf(out, from) : out, delay, out: own }
  }

  for (const state of STATES) {
    it(`${state}: heard again inside its tail and past it, no step at the output and none at its input; past its tail, or cut while it ran, it wakes empty`, () => {
      for (const away of [5, 400]) {
        const sounding = run(state, away, sineBlock)
        expectNoStep(sounding.wet, sounding.delay, `${away} blocks away`)
        // And it runs again.
        expect(peak(sounding.out), `${away} blocks away`).toBeGreaterThan(0.05)
        // Silence in from the first install on: what it gives then is only what it held.
        const silent = run(state, away, zeroBlock)
        if (away === 400 || CUT.has(state)) expect(peak(silent.out), `${away} blocks away, silence in`).toBe(0)
      }
    })
  }
})
