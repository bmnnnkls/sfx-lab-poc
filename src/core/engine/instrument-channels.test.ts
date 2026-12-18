import { describe, expect, it } from 'vitest'
import { type Patch, createDefaultFxGraph, createDefaultNoteGraph, noteGraphFrom } from '../patch'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

/*
 * Instruments output what their patch makes (ADR-0006 rule 4, I3a step 4): a voice with a *Pan* inside plays stereo through its track, each
 * voice's placement summed per channel, and the track's insert graph takes the instrument's channels, built again when an
 * edit of the instrument changes them.
 */

const SAMPLE_RATE = 48000
const FRAMES = 4800

/** Each voice's sine through a *Pan* placed by its velocity: 0.5 hard left, 1 hard right (a *Map range* from 0.5..1 to −1..1). */
const PANNED: Patch = noteGraphFrom(
  [
    { id: 'n', type: 'note' },
    { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
    { id: 'm', type: 'mapRange', params: { inMin: 0.5, inMax: 1, outMin: -1, outMax: 1 } },
    { id: 'p', type: 'pan' },
    { id: 'out', type: 'output' },
  ],
  ['n.pitch>osc.param:pitch', 'n.velocity>m.in', 'm.out>p.param:pan', 'osc.out>p.in', 'p.out>out.in'],
)

/** The same sine, mono. */
const MONO: Patch = noteGraphFrom(
  [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'out', type: 'output' }],
  ['n.pitch>osc.param:pitch', 'osc.out>out.in'],
)

const engineWith = (patch: Patch, fx: Patch = createDefaultFxGraph()) => {
  const engine = new Engine(SAMPLE_RATE)
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'synth', patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 0.1, voices: defaultVoiceSettings(4) })
  return engine
}

const play = (engine: Engine, pitch: number, velocity: number) =>
  engine.apply({ type: 'track/noteOn', trackId: 'synth', note: { sourceId: 'keys', channel: 0, noteId: `n${pitch}` }, pitch, velocity })

const render = (engine: Engine, frames = FRAMES) => {
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  engine.render(left, right)
  return { left, right }
}

const rms = (buffer: Float32Array) => Math.sqrt(buffer.reduce((sum, v) => sum + v * v, 0) / buffer.length)
const largestGap = (a: Float32Array, b: Float32Array) => a.reduce((largest, value, i) => Math.max(largest, Math.abs(value - b[i]!)), 0)

describe('a voice with a Pan inside', () => {
  it('plays stereo through the track: two voices, hard left and hard right, each on its own channel', () => {
    const leftOnly = engineWith(PANNED)
    play(leftOnly, 57, 0.5)
    const left = render(leftOnly)
    const rightOnly = engineWith(PANNED)
    play(rightOnly, 64, 1)
    const right = render(rightOnly)
    const both = engineWith(PANNED)
    play(both, 57, 0.5)
    play(both, 64, 1)
    const heard = render(both)
    expect(rms(left.left)).toBeGreaterThan(0.03)
    expect(rms(left.right)).toBeLessThan(1e-9)
    expect(rms(right.right)).toBeGreaterThan(0.03)
    expect(rms(right.left)).toBeLessThan(1e-9)
    // Summed per channel: each channel holds its own voice, the other's being about 6e-17 of it (cos 90°).
    expect(largestGap(heard.left, left.left)).toBeLessThan(1e-7)
    expect(largestGap(heard.right, right.right)).toBeLessThan(1e-7)
  })

  it("rebuilds the track's insert graph at two channels when an edit makes the instrument stereo, keeping what was set on it", () => {
    const halved = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in'])
    const engine = engineWith(MONO, halved)
    play(engine, 64, 1)
    const before = render(engine)
    expect(rms(before.left)).toBeGreaterThan(0.03)
    expect(rms(before.right)).toBeCloseTo(rms(before.left), 9) // a mono instrument is heard in both channels at the end
    engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 'g', paramId: 'gain', value: 0.5 })
    render(engine) // the set's ramp
    const set = render(engine)
    engine.apply({ type: 'track/setPatch', trackId: 'synth', patch: PANNED })
    // The note goes on through the install (ADR-0010 rule 3; until I4a's step 3 the rebuild ended it), after the mix and the graph
    // duck: past the dip, it is the new patch's.
    render(engine, 1024)
    const after = render(engine)
    // Hard right through a two-channel insert graph: the left is silent, where a one-channel graph would have averaged it into both.
    expect(rms(after.left)).toBeLessThan(1e-9)
    expect(rms(after.right)).toBeGreaterThan(0.01)
    // And the gain set on the graph before the rebuild still halves it, against a fresh track at gain 1 (quiet: the master's soft clip stays near linear).
    const fresh = engineWith(PANNED, halved)
    play(fresh, 64, 1)
    expect(rms(after.right) / rms(render(fresh).right)).toBeCloseTo(0.5, 2)
    expect(rms(set.left) / rms(before.left)).toBeCloseTo(0.5, 2)
    // Mono again: the graph is built at one channel again, the gain still there.
    engine.apply({ type: 'track/setPatch', trackId: 'synth', patch: MONO })
    render(engine, 1024)
    const back = render(engine)
    expect(rms(back.right)).toBeCloseTo(rms(back.left), 9)
    expect(rms(back.left) / rms(before.left)).toBeCloseTo(0.5, 2)
  })

  it("keeps a sample set live on its insert graph across that rebuild", () => {
    const A = 'a'.repeat(64)
    const B = 'b'.repeat(64)
    const sampled: Patch = {
      ...noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'one', type: 'constant' }, { id: 's', type: 'sampler' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'one.out>s.gate', 's.out>out.in'],
      ),
    }
    const fx = { ...sampled, nodes: sampled.nodes.map((node) => (node.id === 's' ? { ...node, sampleId: A } : node)) }
    const engine = new Engine(SAMPLE_RATE)
    for (const [id, level] of [[A, 0.1], [B, 0.4]] as const) {
      engine.apply({ type: 'sample/add', sample: { id, sampleRate: SAMPLE_RATE, channels: [new Float32Array(4 * SAMPLE_RATE).fill(level)] } })
    }
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'synth', patch: MONO, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 1, voices: defaultVoiceSettings(4) })
    expect(render(engine).left[4000]).toBeCloseTo(Math.tanh(0.1), 6)
    engine.apply({ type: 'track/setSample', trackId: 'synth', nodeId: 's', sampleId: B })
    expect(render(engine).left[4000]).toBeCloseTo(Math.tanh(0.4), 6)
    // The instrument turns stereo: the graph is built again at two channels, its sampler on B, not on the A it was given with.
    engine.apply({ type: 'track/setPatch', trackId: 'synth', patch: PANNED })
    const after = render(engine)
    expect(after.left[4000]).toBeCloseTo(Math.tanh(0.4), 6)
    expect(after.right[4000]).toBeCloseTo(Math.tanh(0.4), 6)
  })

  it('keeps a route depth set on its insert graph across that rebuild', () => {
    // A gain at 0.5 with a constant 1 routed into it: its depth moves the gain.
    const routed = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'one', type: 'constant' }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>g.in', 'g.out>out.in'],
    )
    const withRoute = (depth: number): Patch => ({
      ...routed,
      connections: [...routed.connections, { id: 'route', from: { node: 'one', port: 'out' }, to: { node: 'g', port: 'param:gain' }, role: 'route', depth }],
    })
    const engine = engineWith(MONO, withRoute(0))
    play(engine, 64, 1)
    const atZero = rms(render(engine).left)
    engine.apply({ type: 'track/setRouteDepth', graph: 'fx', trackId: 'synth', wireId: 'route', depth: 0.25 })
    render(engine) // the depth's ramp
    const set = rms(render(engine).left)
    expect(set / atZero).toBeGreaterThan(1.5)
    engine.apply({ type: 'track/setPatch', trackId: 'synth', patch: PANNED })
    // The note goes on through the install (ADR-0010 rule 3), and the dip is over within this render.
    render(engine)
    const after = rms(render(engine).right)
    // Against a track whose graph was given that depth from the start, its note as old (the kept oscillator's phase goes on).
    const fresh = engineWith(PANNED, withRoute(0.25))
    play(fresh, 64, 1)
    for (let i = 0; i < 4; i++) render(fresh)
    expect(after / rms(render(fresh).right)).toBeCloseTo(1, 3)
  })
})
