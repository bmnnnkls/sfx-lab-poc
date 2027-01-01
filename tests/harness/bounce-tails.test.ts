import { describe, expect, it } from 'vitest'
import { BOUNCE_CHUNK_FRAMES, Bounce, type BounceOptions, DEFAULT_MAX_TAIL } from '../../src/core/engine'
import { findExampleProject, loadFactoryModule } from '../../src/core/examples'
import { type Patch, noteGraphFrom } from '../../src/core/patch'
import { type Project, addTrack, createClip, createEmptyProject, createNote, createTrack, setClipAt } from '../../src/core/project'
import { createDemoProject } from '../../src/core/examples'
import type { AutomationLane } from '../../src/core/automation'

/*
 * The bounce's tail decision (ADR-0005 `gapSeconds` and `tailSeconds`, I1 step 5): the bounce renders the whole budget
 * wherever a node declares a gap (`gapSeconds`: a delay or a ping-pong, at any setting), and stops after a quiet quarter
 * second elsewhere. Gaps add up through nodes in series (two delays of 2 s echo at 4 s, three of 0.1 s at 0.3 s), so no quiet
 * stretch can be trusted after one. A filter, a reverb or a comb only decays and never held. Lanes and wires that move a
 * delay's settings change nothing of that decision. Until I2's step 1 each case was also compared with the bounce of the
 * commit before the decision (`75af8c8`), file against file; that engine cannot read the renamed ports, so the files are
 * checked here by the decision's outcome, the length of the tail.
 */

const { createStarters } = await loadFactoryModule()

const SLOW = 300_000

/** The scene in which the most clips play. */
const busiestScene = (project: Project): number =>
  Array.from({ length: project.sceneCount }, (_, scene) => scene).reduce((best, scene) => (clipsIn(project, scene) > clipsIn(project, best) ? scene : best), 0)
const clipsIn = (project: Project, scene: number) => project.tracks.filter((track) => track.kind === 'instrument' && track.clips[scene]).length

/**
 * How many chunks the bounce renders against how many the whole budget takes (the body's, then `maxTail` seconds' worth, 10 by
 * default). The file itself is trimmed to the last audible sample, so its length does not tell whether the tail was rendered.
 */
const chunksOf = (project: Project, options: BounceOptions): { steps: number; all: number; frames: number; body: number } => {
  const bounce = new Bounce(project, [], options)
  let steps = 0
  while (!bounce.done) {
    bounce.step()
    steps++
  }
  const file = bounce.result()
  const budget = Math.round((options.maxTail ?? DEFAULT_MAX_TAIL) * file.sampleRate)
  return { steps, all: Math.ceil(file.bodyFrames / BOUNCE_CHUNK_FRAMES) + Math.ceil(budget / BOUNCE_CHUNK_FRAMES), frames: file.left.length, body: file.bodyFrames }
}
/** The whole budget is rendered, quiet or not: a node of the project declares a gap. */
const rendersAll = (project: Project, options: BounceOptions) => {
  const result = chunksOf(project, options)
  expect(result.steps).toBe(result.all)
  return result
}
/** The tail stopped after the quiet stretch, well inside the budget. */
const stopsEarly = (project: Project, options: BounceOptions) => {
  const result = chunksOf(project, options)
  expect(result.steps).toBeLessThan(result.all - 10)
  return result
}

/** A short beep through `fx` (the track's insert graph), in a clip of one bar; by default at the bar's start. */
const beep = (fx?: Patch, note = createNote(69, 0, 0.5, 1)) => {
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
  const clip = createClip('beep', 4, [note])
  const track = createTrack('Beep', 4, patch)
  const project = setClipAt(addTrack({ ...createEmptyProject(), tracks: [] }, fx ? { ...track, fx } : track), track.id, 0, clip)
  return { project, options: { scope: { kind: 'clip' as const, trackId: track.id, clipId: clip.id } } }
}
const through = (type: string, params: Record<string, number>): Patch =>
  noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'fx', type, params }, { id: 'out', type: 'trackOut' }], ['in.out>fx.in', 'fx.out>out.in'])
/** Delays in series between Track in and Track out, each with these settings. */
const series = (count: number, params: Record<string, number>): Patch =>
  noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, ...Array.from({ length: count }, (_, index) => ({ id: `d${index}`, type: 'delay', params })), { id: 'out', type: 'trackOut' }],
    Array.from({ length: count + 1 }, (_, index) => `${index === 0 ? 'in' : `d${index - 1}`}.out>${index === count ? 'out' : `d${index}`}.in`),
  )

describe('the bounce renders the whole tail budget wherever a node declares a gap', () => {
  it.each(['low-light', 'glass-rain', 'demo', 'starters'])('%s, its busiest scene, renders the whole default tail budget', (name) => {
    const project = name === 'demo' ? createDemoProject() : name === 'starters' ? createStarters() : findExampleProject(name)!.create()
    const { frames, body } = rendersAll(project, { scope: { kind: 'scene', scene: busiestScene(project) }, bars: 1 })
    console.log(`${name}: ${frames} frames, ${body} of them the body`)
  }, SLOW)

  it.each([
    ['a short delay (0.1 s)', 'delay', { time: 0.1, feedback: 0.6, mix: 0.5 }],
    ['a long delay (0.5 s)', 'delay', { time: 0.5, feedback: 0.5, mix: 0.5 }],
    ['a ping-pong (0.4 s)', 'pingPong', { time: 0.4, feedback: 0.5, mix: 0.5 }],
  ] as const)('a beep through %s renders the whole budget', (_, type, params) => {
    const { project, options } = beep(through(type, params))
    rendersAll(project, options)
    rendersAll(project, { ...options, maxTail: 2 })
  }, SLOW)

  it.each([
    ['a reverb', 'reverb', { size: 0.9, mix: 0.5, spread: 1 }],
    ['a resonant filter', 'filter', { cutoff: 300, res: 0.975 }],
    ['a comb', 'comb', { pitch: 45, feedback: 0.9 }],
  ] as const)('a beep through %s holds no tail: it stops after the quiet stretch', (_, type, params) => {
    const { project, options } = beep(through(type, params))
    stopsEarly(project, options)
  }, SLOW)

  /** A lane on the track's insert graph's node `fx`, a clip of one bar: `from` at the start, `to` from beat 2 on. */
  const lane = (trackId: string, nodeType: string, paramId: string, from: number, to: number): AutomationLane => ({
    id: `lane-${paramId}`,
    target: { kind: 'graph', owner: { kind: 'track', trackId }, domain: 'fx', path: [], nodeId: 'fx', nodeType, paramId },
    enabled: true,
    points: [
      { id: 'a', beat: 0, value: from, interpolation: 'linear' },
      { id: 'b', beat: 2, value: to, interpolation: 'hold' },
      { id: 'c', beat: 4, value: to, interpolation: 'hold' },
    ],
  })
  const withLane = (fx: Patch, make: (trackId: string) => AutomationLane) => {
    const { project, options } = beep(fx)
    const trackId = options.scope.trackId
    const automated: Project = {
      ...project,
      tracks: project.tracks.map((track) => (track.kind === 'instrument' ? { ...track, clips: track.clips.map((clip) => (clip ? { ...clip, automation: [make(trackId)] } : clip)) } : track)),
    }
    return { project: automated, options }
  }

  it('a delay stored short (0.1 s) with a lane to a long time (1 s) renders the whole budget', () => {
    const { project, options } = withLane(through('delay', { time: 0.1, feedback: 0.6, mix: 0.6 }), (trackId) => lane(trackId, 'delay', 'time', 0.1, 1))
    rendersAll(project, options)
    rendersAll(project, { ...options, maxTail: 3 })
  }, SLOW)

  // A clip lane stops with the transport (the feedback falls back to the stored 0); the socket case below keeps it at 0.9 after the
  // stop, where a quiet stretch between two echoes would end a bounce that didn't hold.
  it('a delay whose feedback a lane raises (0 to 0.9) renders the whole budget', () => {
    const { project, options } = withLane(through('delay', { time: 0.8, feedback: 0, mix: 1 }), (trackId) => lane(trackId, 'delay', 'feedback', 0, 0.9))
    rendersAll(project, options)
    rendersAll(project, { ...options, maxTail: 3 })
  }, SLOW)

  it('a delay stored short whose time is wired from a control (1 s) renders the whole budget', () => {
    const fx = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control', params: { value: 1 } }, { id: 'fx', type: 'delay', params: { time: 0.1, feedback: 0.6, mix: 0.6 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>fx.in', 'ctl.out>fx.param:time', 'fx.out>out.in'],
    )
    const { project, options } = beep(fx)
    rendersAll(project, options)
    rendersAll(project, { ...options, maxTail: 3 })
  }, SLOW)

  it('a delay stored without feedback whose feedback is wired from a control (0.9) renders the whole budget', () => {
    const fx = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control', params: { value: 0.9 } }, { id: 'fx', type: 'delay', params: { time: 0.8, feedback: 0, mix: 1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>fx.in', 'ctl.out>fx.param:feedback', 'fx.out>out.in'],
    )
    const { project, options } = beep(fx)
    rendersAll(project, options)
  }, SLOW)

  it('two delays of 2 s in series (feedback 0), a note near the end of the bar, render the whole budget: the second echo comes at 4 s', () => {
    const { project, options } = beep(series(2, { time: 2, feedback: 0, mix: 0.5 }), createNote(69, 3.5, 0.25, 1))
    const { frames } = rendersAll(project, options)
    console.log(`two delays of 2 s in series: ${frames} frames`)
  }, SLOW)

  it('three delays of 0.1 s in series render the whole budget', () => {
    const { project, options } = beep(series(3, { time: 0.1, feedback: 0.5, mix: 0.5 }))
    rendersAll(project, options)
    rendersAll(project, { ...options, maxTail: 2 })
  }, SLOW)
})
