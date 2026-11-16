import { describe, expect, it } from 'vitest'
import type { ControlTarget } from '../control'
import { NoteControlGraph } from '../instrument'
import { type Patch, createDefaultNoteGraph, createDefaultReturnGraph, noteGraphFrom } from '../patch'
import type { AutomationLane } from '../automation'
import { type InstrumentTrack, type Project, createArrangementClip, createClip, createEmptyProject, createReturnTrack } from '../project'
import { diffProject } from '../sync'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

/*
 * Which values set from outside the engine ramps over 10 ms (ADR-0004 "Rates and smoothing" rule 4, I2 step 6 and decision 10),
 * through the engine's own paths: `track/setParam` and `master/setParam` (knobs, presets, snapshots, morphs), overrides
 * (touch, MIDI mappings, armed recall), a lane handing its value back through `writeAutomation`'s direct branch, the
 * mixer's volume, pan and send levels and the master fader; and which it does not: a curve, a track as it is built, the note
 * graph's parameters. The ramp itself, the route depths and the voices are in `instrument/smoothing.test.ts`.
 */

const RATE = 48000
const FRAMES = 128
/** 10 ms at 48 kHz. */
const RAMP = 480

const held: EngineCommand = { type: 'track/noteOn', trackId: 't', note: { sourceId: 'test', channel: 0, noteId: 'held' }, pitch: 60, velocity: 1 }

/** The engine's left channel over `blocks` blocks, with the soft clip taken off (`atanh`), so it reads the mix itself. */
const mix = (engine: Engine, blocks: number): number[] => {
  const out: number[] = []
  for (let b = 0; b < blocks; b++) {
    const left = new Float32Array(FRAMES)
    engine.render(left, new Float32Array(FRAMES))
    for (const v of left) out.push(Math.atanh(v))
  }
  return out
}

/** `ramp(k)` at frame `k` (from 1) of a 10 ms ramp from `from` to `to`. */
const line = (from: number, to: number) => (k: number) => from + ((to - from) * Math.min(k, RAMP)) / RAMP

const expectLine = (frames: readonly number[], expected: (k: number) => number, digits = 5): void => {
  for (let k = 1; k <= frames.length; k++) expect(frames[k - 1], `frame ${k}`).toBeCloseTo(expected(k), digits)
}

/** An instrument whose voice is the note's gate (1 while held) through a gain `g`, an insert graph gain `fg`, a master graph gain `mg`. */
const engineWith = (options: { readonly volume?: number; readonly pan?: number; readonly returnLevel?: number } = {}) => {
  const engine = new Engine(RATE)
  const patch: Patch = noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['n.gate>g.in', 'g.out>out.in'])
  const fx: Patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'fg', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>fg.in', 'fg.out>out.in'])
  const master: Patch = noteGraphFrom([{ id: 'in', type: 'masterIn' }, { id: 'mg', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>mg.in', 'mg.out>out.in'])
  engine.apply({ type: 'master/setFx', graph: master })
  if (options.returnLevel !== undefined) engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1 })
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: options.volume ?? 1, voices: defaultVoiceSettings(1), pan: options.pan ?? 0, ...(options.returnLevel === undefined ? {} : { sends: { r: options.returnLevel } }) })
  engine.apply(held)
  mix(engine, 2)
  return engine
}

describe('a set from outside ramps over 10 ms', () => {
  for (const [name, command] of [
    ['track/setParam on the patch', { type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'g', paramId: 'gain', value: 0.6 }],
    ['track/setParam on the insert graph', { type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'fg', paramId: 'gain', value: 1.5 }],
    ['master/setParam', { type: 'master/setParam', nodeId: 'mg', paramId: 'gain', value: 1.5 }],
  ] as const) {
    it(name, () => {
      const engine = engineWith()
      expect(mix(engine, 1).every((v) => Math.abs(v - 0.2) < 1e-6)).toBe(true)
      engine.apply(command as EngineCommand)
      // The voice's gain from 0.2 to 0.6, or a gain after it from 1 to 1.5.
      expectLine(mix(engine, 5), command.type === 'track/setParam' && command.graph === 'patch' ? line(0.2, 0.6) : (k) => 0.2 * line(1, 1.5)(k))
    })
  }

  it('the fader, the pan, a send level and the master fader (I2 decision 10)', () => {
    const volume = engineWith({ volume: 1 })
    volume.apply({ type: 'track/setVolume', trackId: 't', volume: 0.5 })
    expectLine(mix(volume, 5), (k) => 0.2 * line(1, 0.5)(k))

    // Pan 0 is exactly 1/1; elsewhere the left gain is √2·cos((pan + 1)π/4).
    const left = (pan: number) => (pan === 0 ? 1 : Math.SQRT2 * Math.cos(((pan + 1) * Math.PI) / 4))
    const pan = engineWith({ pan: -0.5 })
    pan.apply({ type: 'track/setPan', trackId: 't', pan: 0.5 })
    expectLine(mix(pan, 5), (k) => 0.2 * left(line(-0.5, 0.5)(k)))

    // The return adds the track's sound times the send's level (post-fader) to the mix.
    const send = engineWith({ returnLevel: 0.25 })
    send.apply({ type: 'track/setSends', trackId: 't', sends: { r: 1 } })
    expectLine(mix(send, 5), (k) => 0.2 + 0.2 * line(0.25, 1)(k))

    const master = engineWith()
    master.apply({ type: 'master/setVolume', volume: 0.25 })
    expectLine(mix(master, 5), (k) => 0.2 * line(1, 0.25)(k))
  })

  it('an override, on a graph parameter and on a fader, with no lane playing it', () => {
    const graph = engineWith()
    graph.apply({ type: 'automation/overrides', values: [{ target: { kind: 'graph', owner: { kind: 'track', trackId: 't' }, domain: 'fx', path: [], nodeId: 'fg', nodeType: 'gain', paramId: 'gain' }, value: 2 }] })
    expectLine(mix(graph, 5), line(0.2, 0.4))
    const fader = engineWith()
    fader.apply({ type: 'automation/overrides', values: [{ target: { kind: 'mixer', owner: { kind: 'track', trackId: 't' }, control: 'volume' }, value: 0.5 }] })
    expectLine(mix(fader, 5), (k) => 0.2 * line(1, 0.5)(k))
  })
})

describe('nothing is smoothed as a track is built', () => {
  it('a set before the first block, of a parameter, the fader or the pan, is the value at once', () => {
    const engine = new Engine(RATE)
    const patch: Patch = noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['n.gate>g.in', 'g.out>out.in'])
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: createDefaultNoteGraph(), fx: noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), clips: [], volume: 1, voices: defaultVoiceSettings(1) })
    engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'g', paramId: 'gain', value: 0.6 })
    engine.apply({ type: 'track/setVolume', trackId: 't', volume: 0.5 })
    engine.apply({ type: 'master/setVolume', volume: 0.5 })
    engine.apply(held)
    const frames = mix(engine, 2).slice(8)
    for (const v of frames) expect(v).toBeCloseTo(0.6 * 0.5 * 0.5, 6)
  })
})

/** A project whose session clip holds a lane at 0.9 on the insert graph's gain and one at 0.25 on the fader; the knobs hold 0.5 (gain 1) and 1. */
const laned = (): { project: Project; gain: ControlTarget; volume: ControlTarget } => {
  const base = createEmptyProject()
  const source = base.tracks[0] as InstrumentTrack
  const owner = { kind: 'track' as const, trackId: 't' }
  const gain: ControlTarget = { kind: 'graph', owner, domain: 'fx', path: [], nodeId: 'fg', nodeType: 'gain', paramId: 'gain' }
  const volume: ControlTarget = { kind: 'mixer', owner, control: 'volume' }
  const lane = (id: string, target: ControlTarget, value: number): AutomationLane => ({ id, target, enabled: true, points: [{ id: `${id}-p`, beat: 0, value, interpolation: 'hold' }] })
  const track: InstrumentTrack = {
    ...source,
    id: 't',
    volume: 1,
    patch: noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['n.gate>g.in', 'g.out>out.in']),
    fx: noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'fg', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>fg.in', 'fg.out>out.in']),
    clips: [{ ...createClip('Lanes', 4, []), automation: [lane('gain', gain, 0.9), lane('volume', volume, 0.25)] }],
  }
  return { project: { ...base, tracks: [track] }, gain, volume }
}

describe('a lane', () => {
  it('is not smoothed while it plays, and hands its value back on a stop as a set from outside: a ramp from where it left it', () => {
    const { project } = laned()
    const engine = new Engine(RATE)
    for (const command of diffProject(null, project)) engine.apply(command)
    engine.apply(held)
    // The gain at 0.9 of its travel (0 to 2) is 1.8, the fader 0.25, from the scene's first block: a curve, never ramped.
    engine.apply({ type: 'scene/launch', scene: 0 })
    const playing = mix(engine, 4)
    for (const v of playing.slice(8)) expect(v).toBeCloseTo(0.2 * 1.8 * 0.25, 6)
    // The stop restores the knobs (`EngineAutomation.restore`, `writeAutomation`'s direct branch): both ramp over 10 ms.
    engine.apply({ type: 'transport/stop' })
    engine.apply(held) // the stop released the note: held again, sounding from its second frame
    const restored = mix(engine, 5)
    for (let k = 2; k <= restored.length; k++) expect(restored[k - 1], `frame ${k}`).toBeCloseTo(0.2 * line(1.8, 1)(k) * line(0.25, 1)(k), 5)
  })
})

describe('a lane handing its value back inside a planning horizon', () => {
  /** The lane project, renders of `frames` in calls of `chunk`, the scene switched to the empty one at frame `at` (a block's edge). */
  const switched = (chunk: number, at: number, frames: number): Float32Array => {
    const { project } = laned()
    const empty = { ...project, tracks: [{ ...(project.tracks[0] as InstrumentTrack), clips: [...(project.tracks[0] as InstrumentTrack).clips, createClip('Empty', 4, [])] }] }
    const engine = new Engine(RATE)
    for (const command of diffProject(null, empty)) engine.apply(command)
    engine.apply(held)
    engine.apply({ type: 'scene/launch', scene: 0 })
    const out = new Float32Array(frames)
    for (let offset = 0; offset < frames; offset += chunk) {
      if (offset === at) engine.apply({ type: 'scene/launch', scene: 1 })
      const left = new Float32Array(Math.min(chunk, frames - offset))
      engine.render(left, new Float32Array(left.length))
      out.set(left, offset)
    }
    return out
  }

  it('ramps from the lane’s last value to the base over 10 ms, written into the curve, whatever the render’s split', () => {
    // The launch waits for the bar (2 s at 120 BPM): the lanes stop at frame 96000, inside the horizon of a 128-frame block.
    const reference = switched(128, 1280, 96000 + 1280)
    for (let k = 1; k <= 600; k++) {
      const expected = 0.2 * line(1.8, 1)(k) * line(0.25, 1)(k)
      expect(Math.atanh(reference[96000 + k - 1]!), `frame ${k} after the stop`).toBeCloseTo(expected, 5)
    }
    for (const chunk of [1, 97, 128]) {
      const other = switched(chunk, chunk === 97 ? 97 * 14 : 1280, 96000 + 1280)
      let worst = 0
      for (let i = 0; i < reference.length; i++) worst = Math.max(worst, Math.abs(other[i]! - reference[i]!))
      expect(worst, `in calls of ${chunk}`).toBeLessThan(1e-7)
    }
  })
})

describe('a ramp still running when a lane’s curve takes over', () => {
  it('runs on in the frames before the lane’s first one, whatever the render’s split (an override 8 frames before a launch)', () => {
    const render = (chunk: number): Float32Array => {
      const { project, volume } = laned()
      const track = project.tracks[0] as InstrumentTrack
      const quiet = { ...track, clips: [{ ...track.clips[0]!, automation: [] }, { ...createClip('Late', 4, []), automation: [{ id: 'late', target: volume, enabled: true, points: [{ id: 'p', beat: 0, value: 0.5, interpolation: 'hold' as const }] }] }] }
      const engine = new Engine(RATE)
      for (const command of diffProject(null, { ...project, tracks: [quiet] })) engine.apply(command)
      engine.apply(held)
      engine.apply({ type: 'scene/launch', scene: 0 })
      const out = new Float32Array(96000 + 256)
      const before = 96000 - 8
      for (let offset = 0; offset < out.length; ) {
        const frames = Math.min(offset < before ? Math.min(128, before - offset) : chunk, out.length - offset)
        if (offset === before) {
          engine.apply({ type: 'automation/overrides', values: [{ target: volume, value: 0.25 }] })
          engine.apply({ type: 'clip/launch', trackId: 't', clipId: quiet.clips[1]!.id })
        }
        const left = new Float32Array(frames)
        engine.render(left, new Float32Array(frames))
        out.set(left, offset)
        offset += frames
      }
      return out
    }
    const reference = render(128)
    // The 8 frames before the launch are the override's ramp from 1 toward 0.25, not a step to it.
    for (let k = 1; k <= 8; k++) expect(Math.atanh(reference[96000 - 8 + k - 1]!), `frame ${k}`).toBeCloseTo(0.2 * line(1, 0.25)(k), 6)
    for (const chunk of [1, 97]) {
      const other = render(chunk)
      let worst = 0
      for (let i = 0; i < reference.length; i++) worst = Math.max(worst, Math.abs(other[i]! - reference[i]!))
      expect(worst, `in calls of ${chunk}`).toBeLessThan(1e-7)
    }
  })
})

describe('a mixer level that is not a finite number', () => {
  it('is ignored, from a command or an override, after the strip has played: NaN or Infinity, then 0.5, never gives NaN', () => {
    const engine = engineWith({ pan: 0.25 })
    const heard: number[] = []
    const master: ControlTarget = { kind: 'mixer', owner: { kind: 'master' }, control: 'volume' }
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      engine.apply({ type: 'track/setVolume', trackId: 't', volume: bad })
      engine.apply({ type: 'track/setPan', trackId: 't', pan: bad })
      engine.apply({ type: 'master/setVolume', volume: bad })
      heard.push(...mix(engine, 2))
      engine.apply({ type: 'automation/overrides', values: [{ target: master, value: bad }] })
      heard.push(...mix(engine, 2))
      engine.apply({ type: 'automation/overrides', values: [] })
      engine.apply({ type: 'track/setVolume', trackId: 't', volume: 0.5 })
      engine.apply({ type: 'track/setPan', trackId: 't', pan: 0.5 })
      engine.apply({ type: 'master/setVolume', volume: 0.5 })
      heard.push(...mix(engine, 6))
    }
    expect(heard.every((v) => Number.isFinite(v))).toBe(true)
    const left = Math.SQRT2 * Math.cos(((0.5 + 1) * Math.PI) / 4)
    expect(heard[heard.length - 1]).toBeCloseTo(0.2 * 0.5 * left * 0.5, 6)
  })
})

describe('a send level a lane hands back inside a horizon', () => {
  /** A track sending to two returns at 0.5; scene 0 holds a lane on the send to `r1` at 0.9 (with `lane`), scene 1 nothing. */
  const sending = (lane: boolean): Engine => {
    const base = createEmptyProject()
    const source = base.tracks[0] as InstrumentTrack
    const owner = { kind: 'track' as const, trackId: 't' }
    const s1: ControlTarget = { kind: 'mixer', owner, control: 'send', returnId: 'r1' }
    const track: InstrumentTrack = {
      ...source, id: 't', volume: 1, sends: { r1: 0.5, r2: 0.5 },
      patch: noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['n.gate>g.in', 'g.out>out.in']),
      clips: [{ ...createClip('Lanes', 4, []), automation: lane ? [{ id: 'l1', target: s1, enabled: true, points: [{ id: 'p', beat: 0, value: 0.9, interpolation: 'hold' }] }] : [] }, createClip('Empty', 4, [])],
    }
    const engine = new Engine(RATE)
    for (const command of diffProject(null, { ...base, tracks: [track, { ...createReturnTrack('R1'), id: 'r1' }, { ...createReturnTrack('R2'), id: 'r2' }] })) engine.apply(command)
    engine.apply(held)
    engine.apply({ type: 'scene/launch', scene: 0 })
    mix(engine, 10)
    engine.apply({ type: 'scene/launch', scene: 1 })
    mix(engine, 800) // past the bar at frame 96000, where the lane hands 0.5 back
    return engine
  }

  it('is stored as the value handed back, so a later set of another send leaves it there', () => {
    const handed = sending(true)
    const plain = sending(false)
    const r2: ControlTarget = { kind: 'mixer', owner: { kind: 'track', trackId: 't' }, control: 'send', returnId: 'r2' }
    for (const engine of [handed, plain]) engine.apply({ type: 'automation/overrides', values: [{ target: r2, value: 0.7 }] })
    const [a, b] = [mix(handed, 10), mix(plain, 10)]
    for (let i = a.length - 128; i < a.length; i++) expect(a[i], `frame ${i}`).toBeCloseTo(b[i]!, 6)
  })
})

describe('lanes on the fader in an arrangement, ending and starting inside one horizon', () => {
  const vol: ControlTarget = { kind: 'mixer', owner: { kind: 'track', trackId: 't' }, control: 'volume' }
  /** Region A (a lane at 0.25) ends at beat 4, region B (a lane at 0.9, `length` beats long) starts at `start`. */
  const regions = (start: number, length: number): Project => {
    const base = createEmptyProject()
    const source = base.tracks[0] as InstrumentTrack
    const lane = (id: string, value: number): AutomationLane => ({ id, target: vol, enabled: true, points: [{ id: `${id}p`, beat: 0, value, interpolation: 'hold' }] })
    const track: InstrumentTrack = {
      ...source, id: 't', volume: 1,
      patch: noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'g', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['n.gate>g.in', 'g.out>out.in']),
      clips: source.clips.map(() => null),
    }
    return { ...base, tempo: 120, tracks: [track], arrangement: [
      createArrangementClip('t', 0, { ...createClip('A', 4, []), automation: [lane('a', 0.25)] }),
      createArrangementClip('t', start, { ...createClip('B', length, []), automation: [lane('b', 0.9)] }),
    ] }
  }
  /** 750 blocks, then calls of `chunks` across beat 4, then (with `stop`) the transport stopped and the note held again, then 8 blocks. */
  const play = (project: Project, chunks: readonly number[], stop: boolean): number[] => {
    const engine = new Engine(RATE)
    for (const command of diffProject(null, project)) engine.apply(command)
    engine.apply({ type: 'arrangement/play', fromBeat: 0 })
    engine.apply(held)
    const out: number[] = []
    const render = (frames: number) => {
      const left = new Float32Array(frames)
      engine.render(left, new Float32Array(frames))
      for (const v of left) out.push(Math.atanh(v))
    }
    for (let i = 0; i < 750; i++) render(128)
    for (const frames of chunks) render(frames)
    if (stop) {
      engine.apply({ type: 'transport/stop' })
      engine.apply(held)
    }
    for (let i = 0; i < 8; i++) render(128)
    return out
  }
  const worst = (a: readonly number[], b: readonly number[]) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0)

  it('a hand-back, then the next lane a few frames on, then a stop: the same whatever the split', () => {
    const project = regions(4.003, 1)
    expect(worst(play(project, [128], true), play(project, [72, 56], true))).toBeLessThan(1e-6)
  })

  it('two lanes stopping in one horizon each hand their value back: the same whatever the split', () => {
    const project = regions(4.001, 0.002)
    const reference = play(project, [128, 128], false)
    expect(worst(reference, play(project, [30, 98, 128], false))).toBeLessThan(1e-6)
    // A stops at frame 96000 and hands the knob's 1 back from 0.25; B plays 0.9 from frame 96024 (a lane: a curve, not smoothed)
    // and stops at 96072, handing 1 back from 0.9. Neither hand-back is lost.
    for (let k = 1; k <= 24; k++) expect(reference[96000 + k - 1], `A's hand-back, frame ${k}`).toBeCloseTo(0.2 * line(0.25, 1)(k), 6)
    for (let i = 96024; i < 96072; i++) expect(reference[i], `B, frame ${i}`).toBeCloseTo(0.2 * 0.9, 6)
    for (let k = 1; k <= 120; k++) expect(reference[96072 + k - 1], `B's hand-back, frame ${k}`).toBeCloseTo(0.2 * line(0.9, 1)(k), 6)
  })
})

describe('the note graph is not smoothed', () => {
  it('a helper control set from outside reaches the note graph’s parameter in the next frame (ADR-0005 does not cover notefx)', () => {
    const notes: Patch = noteGraphFrom([{ id: 'k', type: 'control', params: { value: 0.5, min: 0, max: 2 } }, { id: 'v', type: 'velocity', params: { scale: 1 } }], ['k.out>v.param:scale'])
    const helpers = new NoteControlGraph(notes, RATE)
    const written: number[] = []
    const write = (_node: string, _param: string, value: number) => written.push(value)
    helpers.process(write)
    helpers.setParam('k', 'value', 1.5)
    helpers.process(write)
    expect(written).toEqual([0.5, 1.5])
  })
})
