import { describe, expect, it } from 'vitest'
import { findNodeDefinition } from '../dsp'
import { findExampleProject, loadFactoryModule } from '../examples'
import { type Patch, noteGraphFrom } from '../patch'
import { type Project, addTrack, createClip, createEmptyProject, createNote, createTrack, setClipAt } from '../project'
import { createDemoProject } from '../examples'
import { BOUNCE_CHUNK_FRAMES, Bounce } from './bounce'
import { declaresGap, nodeGapSeconds, nodeTailSeconds } from './tail'

const RATE = 48000
const { createStarters } = await loadFactoryModule()

/** The graphs the bounce reads the tails of: the master's, the modules', every track's and every group bus's. */
const graphsOf = (project: Project): Patch[] => [
  project.master.fx,
  ...project.modules.map((module) => module.patch),
  ...project.tracks.flatMap((track) => (track.kind === 'instrument' ? [track.patch, track.fx] : [track.fx])),
  ...(project.groups ?? []).flatMap((group) => (group.bus ? [group.bus.fx] : [])),
]

const node = (type: string, params: Record<string, number> = {}, id = 'n') => ({ id, type, params })

describe('the declared tails and gaps the bounce reads', () => {
  it('reads them at the node\'s stored values, the defaults where it stores none, and treats a type without them as none', () => {
    const delay = nodeTailSeconds(node('delay'), RATE)
    expect(delay).toBeGreaterThan(3)
    expect(nodeTailSeconds(node('delay', { feedback: 0.9 }), RATE)).toBeGreaterThan(delay)
    expect(nodeGapSeconds(node('delay'), RATE)).toBeCloseTo(0.3, 12)
    expect(nodeGapSeconds(node('delay', { time: 1.25 }), RATE)).toBeCloseTo(1.25, 12)
    // Held inside the range, as the node holds it; a value that is not a number is the default.
    expect(nodeGapSeconds(node('pingPong', { time: 99 }), RATE)).toBe(2)
    expect(nodeGapSeconds(node('pingPong', { time: Number.NaN }), RATE)).toBeCloseTo(0.3, 12)
    expect(nodeTailSeconds(node('reverb'), RATE)).toBeGreaterThan(1)
    expect(nodeTailSeconds(node('envelope', { release: 2 }), RATE)).toBeGreaterThan(nodeTailSeconds(node('envelope', { release: 0.1 }), RATE))
    // Only a delay line leaves a gap: a filter, an EQ, a reverb or a comb (a resonator) only decays.
    for (const type of ['filter', 'eq', 'reverb', 'comb', 'envelope', 'gain']) expect(nodeGapSeconds(node(type, { res: 0.975, size: 1, pitch: 0, spread: 1 }), RATE), type).toBe(0)
    // A delay's or a ping-pong's gap is never 0, whatever its settings: no lane or wire can turn it off.
    for (const type of ['delay', 'pingPong']) for (const time of [0, 0.001, -5, Number.NaN]) expect(nodeGapSeconds(node(type, { time, sync: 0 }), RATE), `${type} ${time}`).toBeGreaterThan(0)
    // Declares none, or is unknown to the registry (a module use's type is the module's).
    for (const type of ['gain', 'compressor', 'oscillator', 'note', 'output', 'module:anything', 'nonsense']) {
      expect(nodeTailSeconds(node(type), RATE), type).toBe(0)
      expect(nodeGapSeconds(node(type), RATE), type).toBe(0)
    }
  })


  it('reads them at the values a running node holds where it is given them: a comb bound to the note playing C1 declares the tail of C1', () => {
    const comb = node('comb', { feedback: 0.9, pitch: 60 })
    const stored = nodeTailSeconds(comb, RATE, 1)
    // The comb's parameters by index as its running node holds them: its pitch where the binding left it, C1.
    const held = Float64Array.from(findNodeDefinition('comb')!.params, (spec) => (spec.id === 'pitch' ? 24 : ((comb.params as Record<string, number>)[spec.id] ?? spec.default)))
    const atC1 = nodeTailSeconds(comb, RATE, 1, held)
    // Three octaves down the loop is eight times as long, and its first return with it: 7.9 times the tail (6.7 at a feedback nearer 1).
    expect(atC1 / stored).toBeGreaterThan(6.7)
    expect(atC1 / stored).toBeLessThan(8.1)
  })

  it('a lifted node declares its widest channel’s: a Reverb’s and a Delay’s Spread lengthen the later channels (two unless told)', () => {
    const spread = node('reverb', { spread: 1 })
    const plain = nodeTailSeconds(node('reverb'), RATE)
    // At Spread 1 the right tank's lines are 23 samples longer, so it rings longer than the left's (Stereo reverb's right tank).
    expect(nodeTailSeconds(spread, RATE)).toBeGreaterThan(plain)
    expect(nodeTailSeconds(spread, RATE, 1)).toBe(plain)
    expect(nodeTailSeconds(spread, RATE, 4)).toBeGreaterThan(nodeTailSeconds(spread, RATE))
    expect(nodeTailSeconds(node('reverb', { spread: 0 }), RATE, 4)).toBe(plain)
    expect(nodeGapSeconds(node('delay', { time: 0.3, spread: 1 }), RATE)).toBeCloseTo(0.33, 12)
    expect(nodeGapSeconds(node('delay', { time: 0.3, spread: 1 }), RATE, 1)).toBeCloseTo(0.3, 12)
    expect(nodeTailSeconds(node('delay', { time: 0.3, spread: 1 }), RATE)).toBeGreaterThan(nodeTailSeconds(node('delay', { time: 0.3 }), RATE))
    // A count that is not a finite number is the default two; one past the cap is the cap (16).
    expect(nodeTailSeconds(spread, RATE, Number.POSITIVE_INFINITY)).toBe(nodeTailSeconds(spread, RATE))
    expect(nodeTailSeconds(spread, RATE, Number.NaN)).toBe(nodeTailSeconds(spread, RATE))
    expect(nodeTailSeconds(spread, RATE, 1000)).toBe(nodeTailSeconds(spread, RATE, 16))
    // A node that isn't lifted is read once.
    expect(nodeGapSeconds(node('pingPong', { time: 0.4 }), RATE, 4)).toBeCloseTo(0.4, 12)
  })

  it('finds a gap in any graph when a node declares one, and none in graphs that only decay', () => {
    const graph = (...types: string[]) => noteGraphFrom([{ id: 'in', type: 'trackIn' }, ...types.map((type, index) => ({ id: `n${index}`, type })), { id: 'out', type: 'trackOut' }], [])
    expect(declaresGap([], RATE)).toBe(false)
    expect(declaresGap([graph('filter', 'reverb', 'comb', 'eq'), graph('reverb', 'downmix')], RATE)).toBe(false)
    expect(declaresGap([graph('filter'), graph('reverb', 'delay')], RATE)).toBe(true)
    expect(declaresGap([graph('pingPong')], RATE)).toBe(true)
  })

  it('every shipped project declares a gap, as `hasDelay` found a delay or a ping-pong in each', () => {
    const projects: Record<string, Project> = {
      'low-light': findExampleProject('low-light')!.create(),
      'glass-rain': findExampleProject('glass-rain')!.create(),
      demo: createDemoProject(),
      starters: createStarters(),
    }
    for (const [name, project] of Object.entries(projects)) {
      const graphs = graphsOf(project)
      const hadDelay = graphs.some((graph) => graph.nodes.some((n) => n.type === 'delay' || n.type === 'pingPong'))
      expect([name, hadDelay]).toEqual([name, true])
      // `tests/harness/bounce-tails.test.ts` bounces each one and finds the whole tail budget rendered.
      expect([name, declaresGap(graphs, RATE)]).toEqual([name, true])
    }
  })
})

describe('the bounce renders its whole tail budget only for a node that declares a gap', () => {
  /** A short beep, then nothing, in a clip of one bar; `fx` is the track's insert graph. */
  const beep = (fx?: Patch) => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'env', type: 'envelope', params: { attack: 0.001, decay: 0.01, sustain: 1, release: 0.01 } },
        { id: 'amp', type: 'gain', params: { gain: 0.5 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const clip = createClip('beep', 4, [createNote(69, 0, 0.5, 1)])
    const track = createTrack('Beep', 4, patch)
    const project = setClipAt(addTrack({ ...createEmptyProject(), tracks: [] }, fx ? { ...track, fx } : track), track.id, 0, clip)
    return { project, scope: { kind: 'clip' as const, trackId: track.id, clipId: clip.id } }
  }
  const through = (type: string, params: Record<string, number>): Patch =>
    noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'fx', type, params }, { id: 'out', type: 'trackOut' }], ['in.out>fx.in', 'fx.out>out.in'])
  const stepsOf = (bounce: Bounce): number => {
    let steps = 0
    while (!bounce.done) {
      bounce.step()
      steps++
    }
    return steps
  }
  const maxTail = 2
  // The body's chunks, then the tail's (a step never renders across the end of the body).
  const all = Math.ceil((2 * RATE) / BOUNCE_CHUNK_FRAMES) + Math.ceil((maxTail * RATE) / BOUNCE_CHUNK_FRAMES)

  it('a filter, an EQ, a reverb or a comb stops after a quiet quarter second, as a project of none does; any delay renders the whole budget', () => {
    const dry = beep()
    const quick = stepsOf(new Bounce(dry.project, [], { scope: dry.scope, maxTail }))
    expect(quick).toBeLessThan(all - 10)
    for (const [type, params] of [['filter', { cutoff: 300, res: 0.975 }], ['eq', { midQ: 10, midGain: 18 }], ['reverb', { size: 0.2, mix: 0.3 }], ['comb', { feedback: 0.5 }]] as const) {
      const { project, scope } = beep(through(type, params))
      expect([type, stepsOf(new Bounce(project, [], { scope, maxTail })) < all - 10]).toEqual([type, true])
    }
    // A delay, long or short: delays in series add their gaps up, so no quiet stretch is the end.
    for (const time of [0.5, 0.1]) {
      const echo = beep(through('delay', { time, feedback: 0.5 }))
      expect([time, stepsOf(new Bounce(echo.project, [], { scope: echo.scope, maxTail }))]).toEqual([time, all])
    }
  })
})
