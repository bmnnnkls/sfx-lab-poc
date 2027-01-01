import { describe, expect, it } from 'vitest'
import { type Patch, createDefaultFxGraph, createDefaultGroupGraph, createDefaultNoteGraph, createDefaultReturnGraph, noteGraphFrom } from '../patch'
import type { AudioClip, EndLayout } from '../project'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

/*
 * Layouts at the ends (ADR-0006 rule 5, I3a step 6): a track's, return's and group bus's layout is the width of its graph's end,
 * its strip and its board slot; the strip is the converter slot between the track's layout and its destination's.
 */

const SAMPLE_RATE = 48000
const FRAMES = 4800
const SAMPLE_ID = 'a'.repeat(64)
const BEAT = 24000

const MONO: Patch = noteGraphFrom(
  [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'out', type: 'output' }],
  ['n.pitch>osc.param:pitch', 'osc.out>out.in'],
)

/** The same sine placed hard left by a *Pan*: two channels out of the instrument. */
const PANNED_LEFT: Patch = noteGraphFrom(
  [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'p', type: 'pan', params: { pan: -1 } }, { id: 'out', type: 'output' }],
  ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>out.in'],
)

/** The same sine placed at −0.5: both channels carry it, the right one quieter, so the average is not exact in float32. */
const PANNED_OFF: Patch = noteGraphFrom(
  [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'p', type: 'pan', params: { pan: -0.5 } }, { id: 'out', type: 'output' }],
  ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>out.in'],
)

const track = (engine: Engine, patch: Patch, layout?: EndLayout, pan = 0, extra: { fx?: Patch; output?: string; volume?: number } = {}) =>
  engine.apply({
    type: 'track/add', kind: 'instrument', trackId: 'synth', patch, noteGraph: createDefaultNoteGraph(), fx: extra.fx ?? createDefaultFxGraph(),
    clips: [], volume: extra.volume ?? 0.1, voices: defaultVoiceSettings(4), pan, ...(layout && { layout }), ...(extra.output && { output: extra.output }),
  })

const play = (engine: Engine) =>
  engine.apply({ type: 'track/noteOn', trackId: 'synth', note: { sourceId: 'keys', channel: 0, noteId: 'n' }, pitch: 69, velocity: 1 })

const render = (engine: Engine, frames = FRAMES) => {
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  engine.render(left, right)
  return { left, right }
}

const heard = (patch: Patch, layout: EndLayout | undefined, pan = 0) => {
  const engine = new Engine(SAMPLE_RATE)
  track(engine, patch, layout, pan)
  play(engine)
  return render(engine)
}

describe('a mono track', () => {
  it('at centre is bit for bit what a stereo track with the same mono patch gives', () => {
    const stereo = heard(MONO, undefined)
    const mono = heard(MONO, 'mono')
    expect(Array.from(mono.left)).toEqual(Array.from(stereo.left))
    expect(Array.from(mono.right)).toEqual(Array.from(stereo.right))
    expect(mono.left.some((value) => Math.abs(value) > 0.01)).toBe(true)
  })

  it('off centre is panned on the strip’s curve, as a mono patch on a stereo track is', () => {
    const stereo = heard(MONO, undefined, -0.4)
    const mono = heard(MONO, 'mono', -0.4)
    expect(Array.from(mono.left)).toEqual(Array.from(stereo.left))
    expect(Array.from(mono.right)).toEqual(Array.from(stereo.right))
    expect(largestGap(mono.left, mono.right)).toBeGreaterThan(0.01)
  })

  it('downmixes a stereo patch at Track out: the same signal as the stereo track’s two channels averaged', () => {
    const stereo = heard(PANNED_LEFT, undefined)
    const mono = heard(PANNED_LEFT, 'mono')
    expect(rms(stereo.right)).toBeLessThan(1e-6)
    for (let i = 0; i < FRAMES; i++) {
      const average = Math.atanh(stereo.left[i]!) * 0.5 + Math.atanh(stereo.right[i]!) * 0.5
      expect(Math.atanh(mono.left[i]!)).toBeCloseTo(average, 6)
      expect(mono.right[i]).toBe(mono.left[i])
    }
  })

  it('rebuilds its insert graph when its layout changes, at the new width', () => {
    const engine = new Engine(SAMPLE_RATE)
    track(engine, MONO, 'mono')
    play(engine)
    render(engine)
    engine.apply({ type: 'track/setLayout', trackId: 'synth', layout: 'stereo', graph: createDefaultFxGraph() })
    const after = render(engine)
    expect(rms(after.left)).toBeGreaterThan(0.001)
    expect(rms(after.right)).toBeGreaterThan(0.001)
    const fx = (engine as unknown as { tracks: Map<string, { effectiveFx(): { output: number } }> }).tracks.get('synth')!.effectiveFx()
    expect(fx.output).toBe(2)
  })
})

describe('a mono group bus', () => {
  const build = (layout: EndLayout | undefined, patch: Patch) => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'track/add', kind: 'group', trackId: 'bus', fx: createDefaultGroupGraph(), volume: 1, sends: {}, ...(layout && { layout }) })
    track(engine, patch, undefined, 0, { output: 'bus' })
    play(engine)
    return render(engine)
  }

  it('takes a mono track as the stereo bus would (both channels identical at centre)', () => {
    const stereoBus = build(undefined, MONO)
    const monoBus = build('mono', MONO)
    expect(Array.from(monoBus.left)).toEqual(Array.from(stereoBus.left))
    expect(Array.from(monoBus.right)).toEqual(Array.from(stereoBus.right))
  })

  it('downmixes a stereo track into it: the pan has nothing to move, the channels average', () => {
    const stereoBus = build(undefined, PANNED_LEFT)
    const monoBus = build('mono', PANNED_LEFT)
    for (let i = 0; i < FRAMES; i++) {
      const average = (Math.atanh(stereoBus.left[i]!) + Math.atanh(stereoBus.right[i]!)) * 0.5
      expect(Math.atanh(monoBus.left[i]!)).toBeCloseTo(average, 6)
      expect(monoBus.right[i]).toBe(monoBus.left[i])
    }
  })
})

describe('sends into a return', () => {
  const clip = (): AudioClip => ({ id: 'clip', name: 'clip', sampleId: SAMPLE_ID, lengthBeats: 4, loop: true, warp: 'repitch', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 })
  const sending: Patch = noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'send', type: 'send', params: { amount: 1 }, trackId: 'r' }, { id: 'out', type: 'trackOut' }],
    ['in.out>out.in', 'in.out>send.in'],
  )
  /** A stereo clip, 0.2 on the left and nothing on the right, sent to a return of `layout`; the track itself is muted-by-volume. */
  const build = (layout: EndLayout | undefined) => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({
      type: 'sample/add',
      sample: { id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT)] },
    })
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1, ...(layout && { layout }) })
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: sending, clips: [clip()], volume: 0, sends: {} })
    engine.apply({ type: 'clip/launch', trackId: 'a', clipId: 'clip' })
    const { left, right } = render(engine)
    return [Math.atanh(left[4000]!), Math.atanh(right[4000]!)]
  }

  it('a stereo return keeps the sends channels apart', () => {
    const [left, right] = build(undefined)
    expect(left).toBeCloseTo(0.2, 6)
    expect(right).toBeCloseTo(0, 6)
  })

  it('a mono return hears them downmixed, (L + R) · 0.5, in both channels of the master', () => {
    const [left, right] = build('mono')
    expect(left).toBeCloseTo(0.1, 6)
    expect(right).toBeCloseTo(0.1, 6)
  })
})

describe('a layout change on a return and on a group bus', () => {
  const boards = (engine: Engine) => engine as unknown as { sends: { channels(id: string): readonly Float32Array[] | undefined }; outputs: { channels(id: string): readonly Float32Array[] | undefined } }

  it('remakes the return’s board slot at the new width, and its graph', () => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1 })
    render(engine, 128)
    expect(boards(engine).sends.channels('r')).toHaveLength(2)
    // Every node of the graph changes width, so its install waits for the return's output to duck (ADR-0010 rule 3): the layout comes
    // with it, two blocks on.
    engine.apply({ type: 'track/setLayout', trackId: 'r', layout: 'mono', graph: createDefaultReturnGraph() })
    render(engine, 384)
    expect(boards(engine).sends.channels('r')).toHaveLength(1)
    engine.apply({ type: 'track/setLayout', trackId: 'r', layout: 'stereo', graph: createDefaultReturnGraph() })
    render(engine, 384)
    expect(boards(engine).sends.channels('r')).toHaveLength(2)
  })

  it('remakes the bus’s board slot, and a stereo track into it is then downmixed', () => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'track/add', kind: 'group', trackId: 'bus', fx: createDefaultGroupGraph(), volume: 1, sends: {} })
    track(engine, PANNED_LEFT, undefined, 0, { output: 'bus' })
    play(engine)
    const before = render(engine)
    expect(boards(engine).outputs.channels('bus')).toHaveLength(2)
    expect(rms(before.right)).toBeLessThan(1e-6)
    engine.apply({ type: 'track/setLayout', trackId: 'bus', layout: 'mono', graph: createDefaultGroupGraph() })
    // The bus's graph is installed after its output ducks, 5 ms and the block edge after (ADR-0010 rule 3), and fades back up.
    render(engine, 512)
    const after = render(engine)
    expect(boards(engine).outputs.channels('bus')).toHaveLength(1)
    expect(rms(after.left)).toBeGreaterThan(0.001)
    expect(Array.from(after.right)).toEqual(Array.from(after.left))
  })

  it('a stereo track into a mono bus is bit for bit the same track set to mono (both channels nonzero, the average rounded to float32 first)', () => {
    const viaBus = new Engine(SAMPLE_RATE)
    viaBus.apply({ type: 'track/add', kind: 'group', trackId: 'bus', fx: createDefaultGroupGraph(), volume: 1, sends: {}, layout: 'mono' })
    track(viaBus, PANNED_OFF, undefined, 0, { output: 'bus', volume: 0.37 })
    play(viaBus)
    const direct = new Engine(SAMPLE_RATE)
    track(direct, PANNED_OFF, 'mono', 0, { volume: 0.37 })
    play(direct)
    const bus = render(viaBus)
    const mono = render(direct)
    expect(rms(bus.left)).toBeGreaterThan(0.001)
    expect(Array.from(bus.left)).toEqual(Array.from(mono.left))
  })
})

describe('send knobs into a mono return', () => {
  const clip = (): AudioClip => ({ id: 'clip', name: 'clip', sampleId: SAMPLE_ID, lengthBeats: 4, loop: true, warp: 'repitch', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 })
  /** A stereo clip (0.2 left, nothing right) with a send knob at 1 to a return of `layout`, or no return; the volume ramps to 0.5 when `ramp`. */
  const build = (layout: EndLayout | undefined | 'none', ramp: boolean) => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'sample/add', sample: { id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT)] } })
    if (layout !== 'none') engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1, ...(layout && { layout }) })
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: createDefaultFxGraph(), clips: [clip()], volume: 1, ...(layout !== 'none' && { sends: { r: 1 } }) })
    engine.apply({ type: 'clip/launch', trackId: 'a', clipId: 'clip' })
    render(engine, 4800)
    // A set fader ramps over 10 ms: the sends take the curved path through the strip's scratch for that block.
    if (ramp) engine.apply({ type: 'track/setVolume', trackId: 'a', volume: 0.5 })
    return render(engine, 240)
  }
  /** What the send added: the master's level (the soft clip undone) less the same without the return. */
  const added = (layout: EndLayout | undefined, ramp: boolean) => {
    const base = build('none', ramp), withReturn = build(layout, ramp)
    return {
      left: Array.from(withReturn.left, (value, i) => Math.atanh(value) - Math.atanh(base.left[i]!)),
      right: Array.from(withReturn.right, (value, i) => Math.atanh(value) - Math.atanh(base.right[i]!)),
    }
  }

  for (const ramp of [false, true]) {
    it(`${ramp ? 'on the curved path (a fader ramp)' : 'at a steady level'}: a stereo return keeps the channels, a mono one downmixes them`, () => {
      const stereo = added(undefined, ramp), mono = added('mono', ramp)
      for (let i = 0; i < 240; i++) {
        expect(stereo.right[i]!).toBeCloseTo(0, 6)
        expect(mono.left[i]!).toBeCloseTo(stereo.left[i]! * 0.5, 6)
        expect(mono.right[i]!).toBeCloseTo(mono.left[i]!, 6)
      }
      expect(stereo.left[239]!).toBeGreaterThan(0.05)
    })
  }
})

describe('a send into a mono return’s board slot', () => {
  const clip = (): AudioClip => ({ id: 'clip', name: 'clip', sampleId: SAMPLE_ID, lengthBeats: 4, loop: true, warp: 'repitch', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 })
  /** A stereo clip with both channels nonzero and unlike each other, a send knob at 0.37 to a mono return; the slot's first block, as the return reads it. */
  const slot = (trackLayout: EndLayout | undefined): number[] => {
    const left = Float32Array.from({ length: 4 * BEAT }, (_, i) => Math.sin(i * 0.011) * 0.41)
    const right = Float32Array.from({ length: 4 * BEAT }, (_, i) => Math.cos(i * 0.017) * 0.29)
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'sample/add', sample: { id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [left, right] } })
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1, layout: 'mono' })
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: createDefaultFxGraph(), clips: [clip()], volume: 1, sends: { r: 0.37 }, ...(trackLayout && { layout: trackLayout }) })
    engine.apply({ type: 'clip/launch', trackId: 'a', clipId: 'clip' })
    render(engine, 128)
    const channels = (engine as unknown as { sends: { channels(id: string): readonly Float32Array[] } }).sends.channels('r')
    expect(channels).toHaveLength(1)
    return Array.from(channels[0]!)
  }

  it('holds exactly what a mono-layout track hands it: the average rounded to float32, then scaled by the send', () => {
    const fromStereo = slot(undefined)
    const fromMono = slot('mono')
    expect(fromStereo.some((value) => Math.abs(value) > 0.01)).toBe(true)
    expect(fromStereo).toEqual(fromMono)
  })
})

const rms = (buffer: Float32Array) => Math.sqrt(buffer.reduce((sum, v) => sum + v * v, 0) / buffer.length)
const largestGap = (a: Float32Array, b: Float32Array) => a.reduce((largest, value, i) => Math.max(largest, Math.abs(value - b[i]!)), 0)
