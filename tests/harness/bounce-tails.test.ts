import { describe, expect, it } from 'vitest'
import { type BounceOptions, renderProject } from '../../src/core/engine'
import { findExampleProject, loadFactoryModule } from '../../src/core/examples'
import { type Patch, noteGraphFrom } from '../../src/core/patch'
import { type Project, addTrack, createClip, createDemoProject, createEmptyProject, createNote, createTrack, setClipAt } from '../../src/core/project'
import type { AutomationLane } from '../../src/core/automation'
import { commitAvailable } from './equivalence'
import { EFFECTS_BOUNCE_COMMIT, effectsRenderProjectAt } from './equivalence-effects'

/*
 * The bounce's tail decision (ADR-0005 `gapSeconds` and `tailSeconds`, I1 step 5) against the one before it, which rendered
 * the whole budget wherever a delay or a ping-pong was (`hasDelay`) and stopped after a quiet quarter second elsewhere: the
 * files must be the same. The bounce now renders the whole budget wherever a node declares a gap (`gapSeconds`: a delay or a
 * ping-pong, at any setting), which is the same decision: gaps add up through nodes in series (two delays of 2 s echo at 4 s,
 * three of 0.1 s at 0.3 s), so no quiet stretch can be trusted after one. A filter, a reverb or a comb only decays and never
 * held. Lanes and wires that move a delay's settings change nothing of that decision.
 */

const available = commitAvailable(EFFECTS_BOUNCE_COMMIT)
const reason = `needs the commit ${EFFECTS_BOUNCE_COMMIT} in the clone (git fetch --unshallow)`
if (!available) console.warn(`bounce-tails: skipped, ${reason}`)
const before = available ? await effectsRenderProjectAt(EFFECTS_BOUNCE_COMMIT) : undefined
const { createStarters } = await loadFactoryModule()

const SLOW = 300_000

/** The scene in which the most clips play. */
const busiestScene = (project: Project): number =>
  Array.from({ length: project.sceneCount }, (_, scene) => scene).reduce((best, scene) => (clipsIn(project, scene) > clipsIn(project, best) ? scene : best), 0)
const clipsIn = (project: Project, scene: number) => project.tracks.filter((track) => track.kind === 'instrument' && track.clips[scene]).length

const sameFile = (project: Project, options: BounceOptions): { frames: number; body: number } => {
  const now = renderProject(project, [], options)
  const then = before!(project, [], options)
  expect(now.left.length).toBe(then.left.length)
  expect(now.bodyFrames).toBe(then.bodyFrames)
  // Compared in a loop: `toEqual` on arrays this long takes seconds.
  let differs = -1
  for (let i = 0; i < now.left.length && differs < 0; i++) if (!Object.is(now.left[i], then.left[i]) || !Object.is(now.right[i], then.right[i])) differs = i
  expect(differs).toBe(-1)
  return { frames: now.left.length, body: now.bodyFrames }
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
    ['note.frequency>osc.freq', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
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

describe.skipIf(!available)(`the bounce's files against the bounce of ${EFFECTS_BOUNCE_COMMIT}${available ? '' : ` (skipped: ${reason})`}`, () => {
  it.each(['low-light', 'glass-rain', 'demo', 'starters'])('%s, its busiest scene with the default tail budget, is the same file', (name) => {
    const project = name === 'demo' ? createDemoProject() : name === 'starters' ? createStarters() : findExampleProject(name)!.create()
    const { frames, body } = sameFile(project, { scope: { kind: 'scene', scene: busiestScene(project) }, bars: 1 })
    console.log(`${name}: ${frames} frames, ${body} of them the body`)
  }, SLOW)

  it.each([
    ['a short delay (0.1 s)', 'delay', { time: 0.1, feedback: 0.6, mix: 0.5 }],
    ['a long delay (0.5 s)', 'delay', { time: 0.5, feedback: 0.5, mix: 0.5 }],
    ['a ping-pong (0.4 s)', 'pingPong', { time: 0.4, feedback: 0.5, mix: 0.5 }],
    ['a reverb (no hold, then as now)', 'stereoReverb', { size: 0.9, mix: 0.5 }],
    ['a resonant filter (no hold, then as now)', 'filter', { cutoff: 300, resonance: 20 }],
    ['a comb (no hold, then as now)', 'comb', { follow: 1, frequency: 110, feedback: 0.9 }],
  ] as const)('a beep through %s is the same file', (_, type, params) => {
    const { project, options } = beep(through(type, params))
    sameFile(project, options)
    sameFile(project, { ...options, maxTail: 2 })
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

  it('a delay stored short (0.1 s) with a lane to a long time (1 s) is the same file', () => {
    const { project, options } = withLane(through('delay', { time: 0.1, feedback: 0.6, mix: 0.6 }), (trackId) => lane(trackId, 'delay', 'time', 0.1, 1))
    sameFile(project, options)
    sameFile(project, { ...options, maxTail: 3 })
  }, SLOW)

  // A clip lane stops with the transport (the feedback falls back to the stored 0); the socket case below keeps it at 0.9 after the
  // stop, where a quiet stretch between two echoes would end a bounce that didn't hold.
  it('a delay whose feedback a lane raises (0 to 0.9) is the same file', () => {
    const { project, options } = withLane(through('delay', { time: 0.8, feedback: 0, mix: 1 }), (trackId) => lane(trackId, 'delay', 'feedback', 0, 0.9))
    sameFile(project, options)
    sameFile(project, { ...options, maxTail: 3 })
  }, SLOW)

  it('a delay stored short whose time is wired from a control (1 s) is the same file', () => {
    const fx = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control', params: { value: 1 } }, { id: 'fx', type: 'delay', params: { time: 0.1, feedback: 0.6, mix: 0.6 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>fx.in', 'ctl.out>fx.param:time', 'fx.out>out.in'],
    )
    const { project, options } = beep(fx)
    sameFile(project, options)
    sameFile(project, { ...options, maxTail: 3 })
  }, SLOW)

  it('a delay stored without feedback whose feedback is wired from a control (0.9) is the same file', () => {
    const fx = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'ctl', type: 'control', params: { value: 0.9 } }, { id: 'fx', type: 'delay', params: { time: 0.8, feedback: 0, mix: 1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>fx.in', 'ctl.out>fx.param:feedback', 'fx.out>out.in'],
    )
    const { project, options } = beep(fx)
    sameFile(project, options)
  }, SLOW)

  it('two delays of 2 s in series (feedback 0), a note near the end of the bar, are the same file: the second echo comes at 4 s', () => {
    const { project, options } = beep(series(2, { time: 2, feedback: 0, mix: 0.5 }), createNote(69, 3.5, 0.25, 1))
    const { frames } = sameFile(project, options)
    console.log(`two delays of 2 s in series: ${frames} frames`)
  }, SLOW)

  it('three delays of 0.1 s in series are the same file', () => {
    const { project, options } = beep(series(3, { time: 0.1, feedback: 0.5, mix: 0.5 }))
    sameFile(project, options)
    sameFile(project, { ...options, maxTail: 2 })
  }, SLOW)
})
