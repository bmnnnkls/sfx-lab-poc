import { describe, expect, it } from 'vitest'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { type InstrumentTrack, type Project, createEmptyProject } from '../project'
import { diffProject } from '../sync'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

/*
 * A route's depth is a value (ADR-0004 "The value of a parameter" rule 8, I2 decision 9): a change of it alone reaches the engine as
 * `track/setRouteDepth`, which writes the route table in place, and the engine then plays what a rebuild with that depth plays.
 */

const RATE = 48000
const FRAMES = 128

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const wire = (id: string, from: string, to: string, depth?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(depth === undefined ? {} : { role: 'route' as const, depth }) }
}

/** A saw through a gain an LFO is routed into (wire `r`), and an insert graph whose gain another LFO is routed into (wire `fr`). */
const base = createEmptyProject()
const projectWith = (depth: number, fxDepth: number): Project => {
  const track = base.tracks[0] as InstrumentTrack
  const patch: Patch = {
    nodes: [node('n', 'note'), node('osc', 'oscillator', { waveform: 1 }), node('l', 'lfo', { rate: 4 }), node('g', 'gain', { gain: 0.6 }), node('out', 'output')],
    connections: [wire('f', 'n.pitch', 'osc.param:pitch'), wire('a', 'osc.out', 'g.in'), wire('o', 'g.out', 'out.in'), wire('r', 'l.out', 'g.param:gain', depth)],
  }
  const fx: Patch = {
    nodes: [node('in', 'trackIn'), node('fl', 'lfo', { rate: 7 }), node('fg', 'gain', { gain: 1 }), node('fout', 'trackOut')],
    connections: [wire('fa', 'in.out', 'fg.in'), wire('fo', 'fg.out', 'fout.in'), wire('fr', 'fl.out', 'fg.param:gain', fxDepth)],
  }
  return { ...base, tracks: [{ ...track, id: 'a', voices: defaultVoiceSettings(2), patch, fx }] }
}

const held: EngineCommand = { type: 'track/noteOn', trackId: 'a', note: { sourceId: 'test', channel: 0, noteId: 'held' }, pitch: 52, velocity: 0.8 }

const engineFor = (project: Project): Engine => {
  const engine = new Engine(RATE)
  for (const command of diffProject(null, project)) engine.apply(command)
  engine.apply(held)
  return engine
}

const block = (engine: Engine): number[] => {
  const left = new Float32Array(FRAMES)
  const right = new Float32Array(FRAMES)
  engine.render(left, right)
  return [...left, ...right]
}

describe('a route’s depth changed alone', () => {
  it('is a command for the patch and one for the insert graph, which ramp over 10 ms and then play as engines built with the new depths', () => {
    const before = projectWith(0.2, -0.4)
    const after = projectWith(0.7, 0.3)
    const commands = diffProject(before, after)
    expect(commands).toEqual([
      { type: 'track/setRouteDepth', graph: 'patch', trackId: 'a', wireId: 'r', depth: 0.7 },
      { type: 'track/setRouteDepth', graph: 'fx', trackId: 'a', wireId: 'fr', depth: 0.3 },
    ])
    const changed = engineFor(before)
    const built = engineFor(after)
    let heard = 0
    for (let i = 0; i < 16; i++) {
      if (i === 6) for (const command of commands) changed.apply(command)
      const [a, b] = [block(changed), block(built)]
      heard = Math.max(heard, ...a.map(Math.abs))
      // Both gains are audio rate: a depth set by command ramps the route's contribution over the parameter's `smoothMs` (10 ms,
      // 480 frames: blocks 6 to 9) at both rates (ADR-0004 "Rates and smoothing" rule 4; `instrument/smoothing.test.ts`), and
      // the engine then plays what an engine built with the new depths plays.
      if (i < 10) expect(a, `block ${i}`).not.toEqual(b)
      else expect(a, `block ${i}`).toEqual(b)
    }
    expect(heard).toBeGreaterThan(0.05)
  })

  it('is kept when the instrument is built again for another voice count', () => {
    const before = projectWith(0.2, 0)
    const after = projectWith(-0.6, 0)
    const changed = engineFor(before)
    for (let i = 0; i < 4; i++) block(changed)
    for (const command of diffProject(before, after)) changed.apply(command)
    const built = engineFor(after)
    for (let i = 0; i < 4; i++) block(built)
    for (const engine of [changed, built]) {
      engine.apply({ type: 'track/setVoices', trackId: 'a', voices: defaultVoiceSettings(3) })
      // The rebuild is installed after the instrument's mix ducks (ADR-0010 rule 3), ending the notes there (until I4a's step 4).
      for (let i = 0; i < 4; i++) block(engine)
      engine.apply(held)
    }
    for (let i = 0; i < 8; i++) expect(block(changed), `block ${i}`).toEqual(block(built))
  })
})
