import { defaultVoiceSettings } from '../project'
import { describe, expect, it, vi } from 'vitest'
import { Engine } from './engine'
import { renderProject } from './bounce'
import { TrackRuntime } from './track-runtime'
import { diffProject } from '../sync'
import { type AutomationLane, type AutomationPoint, compileAutomation } from '../automation'
import { type ControlTarget, controlFromNormalized, resolveControlTarget } from '../control'
import { createClip, createEmptyProject, createNote, type InstrumentTrack, type Project } from '../project'
import { type ModuleDefinition, addNode, connect, createModuleUse, createNode, drawWire, exposedPortId, noteGraphFrom, type Patch, wiringDomain } from '../patch'
import { NOTE_ON, type NoteEvents } from '../session'
const RATE = 8000, BEAT = RATE / 2
const point = (beat: number, value: number, interpolation: 'linear' | 'hold' = 'linear'): AutomationPoint => ({ id: `p${beat}`, beat, value, interpolation })
const target: ControlTarget = { kind: 'mixer', owner: { kind: 'track', trackId: 'a' }, control: 'volume' }
const make = (points = [point(0, 0), point(2, 1)], laneTarget: ControlTarget = target): Project => {
  const initial = createEmptyProject(), track = initial.tracks[0] as InstrumentTrack
  const patch: Patch = { nodes: [{ id: 'n', type: 'note', x: 0, y: 0, params: {} }, { id: 'o', type: 'output', x: 0, y: 0, params: {} }], connections: [{ id: 'w', from: { node: 'n', port: 'gate' }, to: { node: 'o', port: 'in' } }] }
  const lane: AutomationLane = { id: 'lane', enabled: true, target: laneTarget, points }
  return { ...initial, tempo: 120, tracks: [{ ...track, id: 'a', patch, volume: 0.2, clips: [{ ...createClip('sweep', 2, [createNote(60, 0, 2, 1)]), id: 'clip', automation: [lane] }, null] }] }
}
const setup = (project = make()) => { const e = new Engine(RATE); diffProject(null, project).forEach((c) => e.apply(c)); e.apply({ type: 'clip/launch', trackId: 'a', clipId: 'clip' }); return e }
const render = (engine: Engine, frames: number, chunk = 128) => {
  const result = new Float32Array(frames)
  for (let i = 0; i < frames; i += chunk) { const l = new Float32Array(Math.min(chunk, frames - i)); engine.render(l, new Float32Array(l.length)); result.set(l, i) }
  return result
}
describe('engine clip automation', () => {
  it('renders smooth ramps inside blocks, holds endpoints, wraps and is independent of block size', () => {
    const a = render(setup(), BEAT * 5, 173), b = render(setup(), BEAT * 5, 97)
    expect(a).toEqual(b)
    for (const frame of [0, 11, 127, 1000, BEAT, BEAT * 2 - 2, BEAT * 2 + 1]) expect(a[frame]).toBeCloseTo(Math.tanh((frame % (BEAT * 2)) / (BEAT * 2)), 4)
  })
  it('follows tempo changes on the musical clock and restores authored bases on stop/reset', () => {
    const e = setup(); render(e, BEAT)
    e.apply({ type: 'transport/setTempo', bpm: 60 }); render(e, BEAT)
    expect(e.status().automation?.[0]?.value).toBeCloseTo(0.75, 3)
    e.apply({ type: 'transport/stop' }); expect(e.status().automation).toEqual([])
    e.apply({ type: 'track/noteOn', trackId: 'a', note: { sourceId: 'key', channel: 0, noteId: 'hold' }, pitch: 60, velocity: 1 })
    expect(render(e, 128)[127]).toBeCloseTo(Math.tanh(0.2), 5)
  })
  it('supports overrides and re-enable while the lane is holding a constant value', () => {
    const e = setup(make([point(0, 0.5)])); render(e, 10)
    e.apply({ type: 'automation/overrides', values: [{ target, value: 0.1 }] })
    expect(render(e, 5)[0]).toBeCloseTo(Math.tanh(0.1), 5)
    e.apply({ type: 'automation/overrides', values: [] })
    expect(render(e, 5)[0]).toBeCloseTo(Math.tanh(0.5), 5)
  })
  it('steps at exact events and releases lanes at a quantized empty scene/stop', () => {
    const e = setup(make([point(0, 0.1, 'hold'), point(1, 0.8)]))
    const signal = render(e, BEAT + 2, 137)
    expect(signal[BEAT - 2]).toBeCloseTo(Math.tanh(0.1), 5)
    expect(signal[BEAT + 1]).toBeCloseTo(Math.tanh(0.8), 5)
    e.apply({ type: 'scene/launch', scene: 1 }); render(e, BEAT * 3 + 10)
    expect(e.status().automation).toEqual([])
  })
  it('ignores missing, disabled, empty and wire-owned targets', () => {
    const p = make(); const t = p.tracks[0] as InstrumentTrack, clip = t.clips[0]!
    for (const lane of [{ ...clip.automation![0]!, enabled: false }, { ...clip.automation![0]!, points: [] }, { ...clip.automation![0]!, target: { ...target, owner: { kind: 'track' as const, trackId: 'missing' } } }]) {
      const project = { ...p, tracks: [{ ...t, clips: [{ ...clip, automation: [lane] }] }] }
      expect(render(setup(project), 128)[127]).toBeCloseTo(Math.tanh(0.2), 5)
    }
  })
  it('attaches newly drawn lanes to an already playing clip and handles lane deletion', () => {
    const p = make(), t = p.tracks[0] as InstrumentTrack, c = t.clips[0]!
    const bare = { ...p, tracks: [{ ...t, clips: [{ ...c, automation: [] }] }] }
    const e = setup(bare); render(e, BEAT)
    diffProject(bare, p).forEach((cmd) => e.apply(cmd)); render(e, 2)
    expect(e.status().automation?.[0]?.value).toBeCloseTo(0.5, 3)
    diffProject(p, bare).forEach((cmd) => e.apply(cmd)); render(e, 2)
    expect(e.status().automation).toEqual([])
  })
  it('uses the same sample timing for offline clip/scene exports and live engine playback', () => {
    const project = make(), e = new Engine(48000)
    diffProject(null, project).forEach((c) => e.apply(c)); e.apply({ type: 'clip/launch', trackId: 'a', clipId: 'clip' })
    const live = render(e, 48000, 173)
    for (const scope of [{ kind: 'clip' as const, trackId: 'a', clipId: 'clip' }, { kind: 'scene' as const, scene: 0 }]) {
      const offline = renderProject(project, [], { scope, maxTail: 0 })
      expect(offline.left.slice(0, 48000)).toEqual(live)
    }
  })
  it('converts graph lanes through their current scale with exact discrete targets', () => {
    const p = make(), t = p.tracks[0] as InstrumentTrack
    const graph: Patch = { nodes: [{ id: 'control', type: 'control', x: 0, y: 0, params: { value: 0.3, min: 0.01, max: 1, curve: 1 } }, { id: 'o', type: 'output', x: 0, y: 0, params: {} }], connections: [{ id: 'w', from: { node: 'control', port: 'out' }, to: { node: 'o', port: 'in' } }] }
    const graphTarget: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'a' }, domain: 'patch', path: [], nodeId: 'control', nodeType: 'control', paramId: 'value' }
    const project = { ...make([point(0, 0), point(2, 1)], graphTarget), tracks: [{ ...t, patch: graph, clips: (make([point(0, 0), point(2, 1)], graphTarget).tracks[0] as InstrumentTrack).clips }] }
    const e = setup(project), signal = render(e, BEAT + 2)
    const resolved = resolveControlTarget(project, graphTarget)
    if (resolved.status !== 'available') throw new Error('missing target')
    expect(signal[BEAT]).toBeCloseTo(Math.tanh(controlFromNormalized(resolved.spec, 0.5) * 0.2), 4)
    expect(compileAutomation(project)[0]?.clips[0]?.lanes[0]?.target).toEqual(graphTarget)
  })
})

it('automates upstream controls in note graphs before note events, retaining wired parameter ownership', () => {
  const p = make(), t = p.tracks[0] as InstrumentTrack
  const noteTarget: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'a' }, domain: 'notes', path: [], nodeId: 'amount', nodeType: 'control', paramId: 'value' }
  const c = t.clips[0]!
  const project = { ...p, tracks: [{ ...t, voices: defaultVoiceSettings(1),
    patch: noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'gain', type: 'gain', params: { gain: 0.001 } }, { id: 'out', type: 'output' }], ['n.frequency>gain.in', 'gain.out>out.in']),
    noteGraph: noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'amount', type: 'control', params: { value: 0, min: 0, max: 12, step: 1 } }, { id: 'transpose', type: 'transpose' }, { id: 'out', type: 'noteOut' }], ['in.out>transpose.in', 'amount.out>transpose.param:semitones', 'transpose.out>out.in']),
    clips: [{ ...c, notes: [createNote(60, 0, 0.5), createNote(60, 1, 0.5)], automation: [{ id: 'lane', enabled: true, target: noteTarget, points: [point(0, 0, 'hold'), point(1, 1)] }] }],
  }] }
  const e = setup(project), signal = render(e, BEAT + 128, 173)
  expect(signal[100]).toBeCloseTo(Math.tanh(261.6256 * 0.001 * 0.2), 5)
  expect(signal[BEAT + 100]).toBeCloseTo(Math.tanh(523.2512 * 0.001 * 0.2), 5)
  expect(compileAutomation(project)[0]?.clips[0]?.lanes).toHaveLength(1)
})

it('a lane in a note graph leaves a route inside a module of controls and math no wire there (ADR-0004 rule 8): a bound parameter keeps its value', () => {
  // The module of `draw-wire.test.ts`: Hz to MIDI of its own 440 Hz less 60, 9, whose tuning takes a route from a constant (a sound
  // graph plays it; a note graph reads it as no wire). Its output sets a Transpose's semitones: the clip's 60 plays as 69, once in the
  // clip's two beats.
  const constant = (id: string, value: number) => ({ ...createNode('constant', 0, 0), id, params: { ...createNode('constant', 0, 0).params, value } })
  const body = [constant('a4', 440 * 2 ** (1 / 12)), constant('c', 60), { ...createNode('hzToMidi', 0, 0), id: 'h' }, { ...createNode('subtract', 0, 0), id: 's' }].reduce(addNode, noteGraphFrom([], []))
  const wired = drawWire(drawWire(body, { node: 'h', port: 'out' }, { node: 's', port: 'a' }), { node: 'c', port: 'out' }, { node: 's', port: 'b' })
  const out = { node: 's', port: 'out' }
  const definitionOf = (patch: Patch): ModuleDefinition => ({ id: 'math', name: 'math', patch, inputs: [], outputs: [{ id: exposedPortId(out), label: 'Out', inner: out }], knobs: [] })
  const routed = drawWire(wired, { node: 'a4', port: 'out' }, { node: 'h', port: 'param:tuning' }, { modules: [definitionOf(wired)], domain: wiringDomain(wired, [definitionOf(wired)], 'notes', definitionOf(wired)) })
  expect(routed.connections.at(-1)).toMatchObject({ role: 'route' })
  const math = definitionOf(routed)
  const chain = noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'transpose', type: 'transpose' }, { id: 'velocity', type: 'velocity' }, { id: 'out', type: 'noteOut' }], ['in.out>transpose.in', 'transpose.out>velocity.in', 'velocity.out>out.in'])
  const noteGraph = connect(addNode(chain, { ...createModuleUse(math, 0, 0), id: 'use' }), { node: 'use', port: exposedPortId(out) }, { node: 'transpose', port: 'param:semitones' }, { modules: [math] })
  expect(noteGraph.connections).toHaveLength(4)
  const p = make(), t = p.tracks[0] as InstrumentTrack, c = t.clips[0]!
  const scale: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'a' }, domain: 'notes', path: [], nodeId: 'velocity', nodeType: 'velocity', paramId: 'scale' }
  const lane: AutomationLane = { id: 'lane', enabled: true, target: scale, points: [point(0, 0.5)] }
  const noteOnsWith = (automation: AutomationLane[]): number[] => {
    const project: Project = { ...p, modules: [math], tracks: [{ ...t, noteGraph, clips: [{ ...c, notes: [createNote(60, 0, 1, 1)], automation }, null] }] }
    const pitches: number[] = []
    const original = TrackRuntime.prototype.apply
    const spy = vi.spyOn(TrackRuntime.prototype, 'apply').mockImplementation(function (this: TrackRuntime, events: NoteEvents, row: number) {
      if (events.kind[row] === NOTE_ON) pitches.push(events.pitch[row] as number)
      original.call(this, events, row)
    })
    try {
      renderProject(project, [], { scope: { kind: 'scene', scene: 0 }, bars: 0.5, maxTail: 0, sampleRate: 44100 })
    } finally {
      spy.mockRestore()
    }
    return pitches
  }
  expect(noteOnsWith([])).toEqual([69])
  expect(noteOnsWith([{ ...lane, enabled: false }])).toEqual([69])
  expect(noteOnsWith([{ ...lane, points: [] }])).toEqual([69])
})

it('applies automated upstream control buffers through parameter sockets across instrument stages, frame by frame along the line (an audio-rate gain)', () => {
  const p = make(), t = p.tracks[0] as InstrumentTrack, c = t.clips[0]!
  const upstream: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'a' }, domain: 'patch', path: [], nodeId: 'amount', nodeType: 'control', paramId: 'value' }
  const project = { ...p, tracks: [{ ...t,
    patch: noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'amount', type: 'control', params: { value: 0.5, min: 0, max: 1 } }, { id: 'gain', type: 'gain' }, { id: 'out', type: 'output' }], ['n.gate>gain.in', 'amount.out>gain.param:gain', 'gain.out>out.in']),
    clips: [{ ...c, automation: [{ id: 'lane', enabled: true, target: upstream, points: [point(0, 0), point(2, 1)] }] }],
  }] }
  const signal = render(setup(project), BEAT + 128, 137)
  // The gain is audio rate: it reads the control's buffer, the lane's line, at every frame (ADR-0004 "Rates and smoothing" rule 2).
  for (const i of [11, 127, BEAT, BEAT + 10]) expect(signal[i]).toBeCloseTo(Math.tanh(i / (BEAT * 2) * 0.2), 4)
  const driven: ControlTarget = { ...upstream, nodeId: 'gain', nodeType: 'gain', paramId: 'gain' }
  expect(resolveControlTarget(project, driven)).toMatchObject({ status: 'available', automatable: false })
})

it('a lane on a knob bound to a block-rate parameter is followed at block rate: a hold step becomes a line over its block; bound to an audio-rate gain, it steps at its frame', () => {
  // A hold at 0 until beat 1 (frame 4000 at 8 kHz and 120 BPM, frame 32 of the block from 3968), then 1.
  const p = make(), t = p.tracks[0] as InstrumentTrack, c = t.clips[0]!
  const upstream: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'a' }, domain: 'patch', path: [], nodeId: 'amount', nodeType: 'control', paramId: 'value' }
  const projectOf = (blockRate: boolean): Project => ({ ...p, tracks: [{ ...t,
    patch: blockRate
      // A constant's value (block rate) is its output, frame by frame.
      ? noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'amount', type: 'control', params: { value: 0, min: 0, max: 1 } }, { id: 'level', type: 'constant', params: { value: 0 } }, { id: 'out', type: 'output' }], ['amount.out>level.param:value', 'level.out>out.in'])
      : noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'amount', type: 'control', params: { value: 0, min: 0, max: 1 } }, { id: 'gain', type: 'gain' }, { id: 'out', type: 'output' }], ['n.gate>gain.in', 'amount.out>gain.param:gain', 'gain.out>out.in']),
    clips: [{ ...c, automation: [{ id: 'lane', enabled: true, target: upstream, points: [point(0, 0, 'hold'), point(1, 1)] }] }],
  }] })
  const start = BEAT - 32
  const block = render(setup(projectOf(true)), BEAT + 128).subarray(start, start + 128)
  for (const i of [0, 16, 31, 32, 64, 127]) expect(block[i], `frame ${i}`).toBeCloseTo(Math.tanh(((i + 1) / 128) * 0.2), 5)
  const stepped = render(setup(projectOf(false)), BEAT + 128).subarray(start, start + 128)
  for (const i of [0, 16, 31]) expect(stepped[i], `frame ${i}`).toBe(0)
  for (const i of [32, 64, 127]) expect(stepped[i], `frame ${i}`).toBeCloseTo(Math.tanh(0.2), 5)
})
