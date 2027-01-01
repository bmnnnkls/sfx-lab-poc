import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM } from '../dsp'
import { type ModuleDefinition, type Patch, type PatchNode, flattenScopes, noteGraphFrom } from '../patch'
import { defaultVoiceSettings } from '../project'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { outputSilent } from './silence'
import { REASONS, SKIP_WORK } from './suspend'
import { VoiceSilence } from './voice-silence'

/*
 * The buffers a voice leaves out of its sums while they hold zeros (`voice-silence.ts`): every render must be, bit for bit, the render
 * that adds them, and the buffers must really be left out where the node writing them does not run.
 */

const RATE = 48000
const BLOCK = 128

type Spec = readonly [id: string, type: string, params?: Record<string, number>]
const nodesOf = (specs: readonly Spec[]) => specs.map(([id, type, params]) => ({ id, type, params: params ?? {} }))

/** A voice with two layers, each into its own shared effect (two boundaries), and a dry path to the voice's Output. */
const LAYERS: readonly Spec[] = [
  ['note', 'note'], ['osc', 'oscillator', { waveform: 1 }], ['env', 'envelope', { attack: 0.005, release: 0.4 }], ['amp', 'gain', { gain: 0.4 }], ['out', 'output'],
  ['a', 'gain', { gain: 0.5 }], ['b', 'pan', { pan: 0.4 }], ['rev', 'reverb'], ['ra', 'gain', { gain: 0.5 }], ['dly', 'delay', { time: 0.05 }], ['rb', 'gain', { gain: 0.5 }], ['outA', 'output'], ['outB', 'output'],
]
const WIRES = ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in', 'amp.out>a.in', 'amp.out>b.in', 'a.out>rev.in', 'rev.out>ra.in', 'ra.out>outA.in', 'b.out>dly.in', 'dly.out>rb.in', 'rb.out>outB.in']
const layers = (): Patch => noteGraphFrom(nodesOf(LAYERS), WIRES)

/** The first layer on in the lanes left of the centre only (`Note.lane` below 0; lane 0 is not): a voice's lanes differ. */
const byLane = (): Patch => noteGraphFrom(nodesOf([...LAYERS, ['left', 'compare', { a: -0.1 }]]), [...WIRES, 'note.lane>left.b', 'left.out>a.param:active'])

/** A use around the layer's gain, bypassed or (without `whenInactive`) cut while off, whose output port is the voice→shared boundary. */
const USE: ModuleDefinition = {
  id: 'layer', name: 'Layer', patch: noteGraphFrom(nodesOf([['g', 'gain', { gain: 0.5 }]]), []),
  inputs: [{ id: 'in', label: 'In', inner: { node: 'g', port: 'in' } }], outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }], knobs: [],
}
const withUse = (whenInactive?: 'bypass'): Patch => {
  const base = layers()
  const use: PatchNode = { id: 'a', type: 'module', moduleId: 'layer', x: 0, y: 0, params: {}, ...(whenInactive && { whenInactive }) }
  return { ...base, nodes: base.nodes.map((node) => (node.id === 'a' ? use : node)) }
}

type Event = readonly [block: number, node: string, value: number]
/**
 * How each block of 128 is rendered: at once; as two renders, of 37 and 91 frames; or split as a track splits it at its own events: one
 * block in parts of 37, 1 and 90 frames (the first two with `midBlock`), with a note-on after the first part in some blocks.
 */
type Cut = 'whole' | 'two renders' | 'split'
interface Played {
  readonly out: Float32Array
  /** The sounding voices after each block: when one ends is part of the render. */
  readonly notes: string
  /** Blocks of a voice in which some buffer was left out. */
  readonly left: number
}

const instrumentOf = (patch: Patch, lanes: number): Instrument => {
  const scoped = flattenScopes(patch, [USE])
  const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE, voiceWidth: lanes > 1 ? 2 : 1, scopes: scoped.scopes })
  const voices = { ...defaultVoiceSettings(3), unison: { lanes, detune: 12, spread: 0.6, blend: 0.8 } }
  return new Instrument(plan, RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
}

/** The patch played: a chord, a steal, its end, with `events`; `adding`: nothing left out. */
const play = (patch: Patch, lanes: number, events: readonly Event[], cut: Cut, adding: boolean): Played => {
  const read = VoiceSilence.prototype.read
  let left = 0
  VoiceSilence.prototype.read = function (this: VoiceSilence): void {
    if (adding) return
    read.call(this)
    left += this.some
  }
  try {
    const instrument = instrumentOf(patch, lanes)
    const frames: number[] = []
    const notes: unknown[] = []
    const take = (channels: readonly Float32Array[], size: number): void => {
      for (const channel of channels) for (let i = 0; i < size; i++) frames.push(channel[i] as number)
    }
    for (let block = 0; block < 220; block++) {
      if (block === 0) for (const pitch of [48, 55, 60]) instrument.noteOn(pitch, 0.8)
      if (block === 90) instrument.noteOn(67, 0.7)
      if (block === 150) for (const pitch of [48, 55, 60, 67]) instrument.noteOff(pitch)
      for (const [at, node, value] of events) if (at === block) instrument.setParam(node, ACTIVE_PARAM, value)
      if (cut === 'split') {
        instrument.beginBlock(BLOCK)
        instrument.renderPart(0, 37)
        if (block % 25 === 10) instrument.noteOn(50 + (block % 9), 0.6)
        instrument.renderPart(37, 1)
        instrument.renderPart(38, 90)
        take(instrument.endBlock(), BLOCK)
      } else for (const size of cut === 'whole' ? [BLOCK] : [37, BLOCK - 37]) take(instrument.render(size), size)
      notes.push(instrument.voiceNotes())
    }
    return { out: Float32Array.from(frames), notes: JSON.stringify(notes), left }
  } finally {
    VoiceSilence.prototype.read = read
  }
}

/** The same bits in every frame: true or false, so that a failure prints no list of frames. */
const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length)
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length)
  return x.length === y.length && x.every((word, i) => word === y[i])
}

const CASES: ReadonlyArray<readonly [label: string, patch: () => Patch, events: readonly Event[], leaves: boolean]> = [
  ['a shared effect\'s reader off, so the voice\'s layer is dormant, and on again', layers, [[20, 'ra', 0], [60, 'ra', 1], [110, 'rb', 0]], true],
  ['a layer switched off and on, one of two', layers, [[20, 'a', 0], [50, 'a', 1], [70, 'b', 0], [120, 'b', 1]], true],
  ['both layers off', layers, [[20, 'a', 0], [25, 'b', 0], [130, 'a', 1]], true],
  ['switched on and off inside its fades', layers, [[20, 'a', 0], [21, 'a', 1], [22, 'a', 0], [40, 'a', 1]], true],
  ['a layer\'s use bypassed (its boundary passes) and on again', () => withUse('bypass'), [[20, 'a', 0], [80, 'a', 1]], false],
  ['a layer on in some lanes of a voice and off in others', byLane, [], true],
  ['nothing switched', layers, [], false],
]

describe('a voice\'s silent buffers left out of its sums', () => {
  for (const [label, patch, events, leaves] of CASES) {
    for (const lanes of [1, 4]) {
      for (const cut of ['whole', 'two renders', 'split'] as const) {
        it(`${label}, ${lanes} lane${lanes === 1 ? '' : 's'}${cut === 'whole' ? '' : `, ${cut}`}: as the render that adds them`, () => {
          const left = play(patch(), lanes, events, cut, false)
          const added = play(patch(), lanes, events, cut, true)
          expect(left.out.some((frame) => Math.abs(frame) > 0.01)).toBe(true)
          expect(sameBits(left.out, added.out)).toBe(true)
          expect(left.notes === added.notes).toBe(true)
          expect(left.left > 0).toBe(leaves)
        })
      }
    }
  }

  it('the use\'s pass is heard: a bypassed layer is not the layer switched off', () => {
    const bypassed = play(withUse('bypass'), 4, [[20, 'a', 0]], 'whole', false)
    const off = play(layers(), 4, [[20, 'a', 0]], 'whole', false)
    expect(sameBits(bypassed.out, off.out)).toBe(false)
  })
})

/*
 * Two of the guards back each other up, so no render fails without one of them alone. Each is tested here by itself: `outputSilent`
 * against the frames, and the list of buffers that may be left out against a switched-off use.
 */
describe('what may be left out', () => {
  it('a node `outputSilent` calls silent holds zeros, also in the block that stopped it, with its frames still to be cleared', () => {
    for (const patch of [layers(), byLane(), withUse(), withUse('bypass')]) {
      const instrument = instrumentOf(patch, 4)
      let silent = 0
      let wrong = 0
      let due = 0
      const check = (): void => {
        for (const stage of instrument.running().copies.flat()) {
          stage.nodes.forEach((node, n) => {
            const zeros = node.ios.every((io) => io.outputs.every((views, port) => io.read[port] === 0 || views.every((view) => view.every((frame) => frame === 0))))
            const byte = stage.reasons[n] ?? 0
            if (!zeros && (byte & REASONS) !== 0 && (byte & SKIP_WORK) !== 0) due++
            if (!outputSilent(stage, n)) return
            silent++
            if (!zeros) wrong++
          })
        }
      }
      for (const pitch of [48, 55, 60]) instrument.noteOn(pitch, 0.8)
      for (let block = 0; block < 120; block++) {
        for (const [at, node, value] of [[20, 'a', 0], [50, 'a', 1], [60, 'ra', 0], [90, 'ra', 1]] as const) if (at === block) instrument.setParam(node, ACTIVE_PARAM, value)
        instrument.render(BLOCK)
        check()
      }
      expect(silent).toBeGreaterThan(0)
      expect(wrong).toBe(0)
      // Frames not yet cleared were met, so the line above is not true for want of them.
      expect(due).toBeGreaterThan(0)
    }
  })

  it('a buffer that is a use\'s boundary point is never left out, not even while the use is off; the same gain outside a use is', () => {
    expect(play(withUse(), 1, [[20, 'a', 0]], 'whole', false).left).toBe(0)
    expect(play(layers(), 1, [[20, 'a', 0]], 'whole', false).left).toBeGreaterThan(0)
  })
})
