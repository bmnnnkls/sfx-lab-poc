import { describe, expect, it, vi } from 'vitest'
import { FxGraph, Instrument } from '../instrument'
import { createDefaultFxGraph, createDefaultNoteGraph, createNode, type Patch } from '../patch'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

const graph: Patch = { nodes: [{ ...createNode('control', 0, 0), id: 'k', params: { value: 0.2, min: 0, max: 1 } }, { ...createNode('output', 0, 0), id: 'out' }], connections: [{ id: 'w', from: { node: 'k', port: 'out' }, to: { node: 'out', port: 'in' } }] }
const setup = () => {
  const engine = new Engine(48000)
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: graph, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(1) })
  return engine
}
/**
 * An audition's level, at the end of its second block: past the 3 ms fade (144 frames) of the audition before, which its note steals
 * (ADR-0007 rule 4).
 */
const sound = (engine: Engine) => {
  engine.apply({ type: 'track/audition', trackId: 't', pitch: 60, velocity: 1 })
  const left = new Float32Array(128), right = new Float32Array(128)
  engine.render(left, right)
  engine.render(left, right)
  return left[127]!
}

describe('graph-scoped effective parameters', () => {
  it('dispatches only to the addressed domain; legacy commands retain their previous behavior', () => {
    const engine = setup()
    const instrument = vi.spyOn(Instrument.prototype, 'setParamAt')
    const fx = vi.spyOn(FxGraph.prototype, 'setParamAt')
    try {
      engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'k', paramId: 'value', value: 0.6 })
      expect(instrument).not.toHaveBeenCalled()
      expect(fx).toHaveBeenCalledTimes(1)
      engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'k', paramId: 'value', value: 0.8 })
      expect(instrument).toHaveBeenCalledTimes(1)
      expect(fx).toHaveBeenCalledTimes(1)
      engine.apply({ type: 'track/setParam', trackId: 't', nodeId: 'k', paramId: 'value', value: 0.4 })
      expect(instrument).toHaveBeenCalledTimes(2)
      expect(fx).toHaveBeenCalledTimes(2)
    } finally { instrument.mockRestore(); fx.mockRestore() }
  })
  it('preserves the latest effective parameter when voice-count edits rebuild an instrument', () => {
    const engine = setup()
    const base = sound(engine)
    engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'k', paramId: 'value', value: 0.8 })
    engine.apply({ type: 'transport/stop' })
    // The set ramps over 10 ms (ADR-0004 "Rates and smoothing" rule 4): the value it reaches is the one a rebuild keeps.
    for (let i = 0; i < 4; i++) sound(engine)
    const effective = sound(engine)
    expect(effective).toBeGreaterThan(base)
    engine.apply({ type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(2) })
    // Built by identity (ADR-0010 rule 2; until I4a's step 4 it was replaced whole, its notes ended): the audition that sounds goes on,
    // its control at the value set, where a new instrument from the patch would play its stored 0.2.
    const left = new Float32Array(128)
    for (let i = 0; i < 4; i++) engine.render(left, new Float32Array(128))
    expect(left[127]).toBeCloseTo(effective, 6)
  })
})
