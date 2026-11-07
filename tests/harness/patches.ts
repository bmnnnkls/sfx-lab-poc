import type { Patch } from '../../src/core'
import { patchOf } from '../../src/core/examples/builder'

/*
 * The two reference patches of the CPU harness, instrument patches built from today's nodes. Each is a stand-in for a
 * number the engine PI quotes, so it must not drift: change one and the figure it anchors is a different figure.
 */

/**
 * The flagship reference voice (Decision 9): 3 saws through a 24 dB filter, 2 envelopes, 2 LFOs and six modulation chains
 * made of *Map range* and *Add* nodes, onto cutoff, level, pitch and pulse width. It is O7's starting point: the harness
 * measures its µs per voice per block with today's chains, and O7's target of 40 µs measures the same voice after I2 has
 * replaced the chains with routes. ADR-0013 puts a 3-oscillator, 24 dB voice at about 11 µs per block before any chains.
 *
 * The oscillator has no pulse width (a square is fixed at 50%), so the pulse-width chain drives the closest thing it has:
 * the second saw's `detune` socket (`param:detune`), a slow sweep of ±12 cents that makes the three saws beat against each
 * other, the supersaw's own timbre movement. It is a chain of the same shape (LFO, *Map range*, *Add*, one wire onto a
 * parameter), so its cost is the cost O7's route replaces. The chains:
 *
 *   1. cutoff: LFO 1 -> Map range -> Add (plus the filter envelope) -> Cutoff
 *   2. cutoff: LFO 2 -> Map range -> Add (plus the note's velocity) -> Cutoff
 *   3. level:  LFO 1 (0..1) -> Map range -> Add -> Level's CV
 *   4. pitch:  LFO 1 -> Map range -> Add -> Pitch of saws 1 and 2 (vibrato)
 *   5. pitch:  LFO 2 -> Map range -> Add -> Pitch of saw 3 (a slow wander)
 *   6. "pulse width": LFO 2 (0..1) -> Map range -> Add -> Detune of saw 2
 */
export const flagshipPatch = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc1', type: 'oscillator', name: 'Saw 1', params: { waveform: 1, detune: -9 } },
      { id: 'osc2', type: 'oscillator', name: 'Saw 2', params: { waveform: 1, detune: 0 } },
      { id: 'osc3', type: 'oscillator', name: 'Saw 3', params: { waveform: 1, detune: 9 } },
      { id: 'filt', type: 'filter', name: '24 dB low-pass', params: { mode: 0, slope: 1, cutoff: 900, resonance: 2, cvAmount: 3 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.4, sustain: 0.3, release: 0.3 } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 } },
      { id: 'lfo1', type: 'lfo', name: 'LFO 1', params: { shape: 0, rate: 5.5 } },
      { id: 'lfo2', type: 'lfo', name: 'LFO 2', params: { shape: 1, rate: 0.4 } },
      { id: 'cutMap1', type: 'mapRange', name: 'Cutoff 1: range', params: { inMin: -1, inMax: 1, outMin: -0.4, outMax: 0.4 } },
      { id: 'cutAdd1', type: 'add', name: 'Cutoff 1: plus envelope' },
      { id: 'cutMap2', type: 'mapRange', name: 'Cutoff 2: range', params: { inMin: 0, inMax: 1, outMin: -0.8, outMax: -0.4 } },
      { id: 'cutAdd2', type: 'add', name: 'Cutoff 2: plus velocity' },
      { id: 'levMap', type: 'mapRange', name: 'Level: range', params: { inMin: 0, inMax: 1, outMin: 0.75, outMax: 1 } },
      { id: 'levAdd', type: 'add', name: 'Level: offset' },
      { id: 'pitMap1', type: 'mapRange', name: 'Pitch 1: range', params: { inMin: -1, inMax: 1, outMin: -0.06, outMax: 0.06 } },
      { id: 'pitAdd1', type: 'add', name: 'Pitch 1: offset' },
      { id: 'pitMap2', type: 'mapRange', name: 'Pitch 2: range', params: { inMin: -1, inMax: 1, outMin: -0.03, outMax: 0.03 } },
      { id: 'pitAdd2', type: 'add', name: 'Pitch 2: offset' },
      { id: 'pwMap', type: 'mapRange', name: 'Pulse width stand-in: range', params: { inMin: 0, inMax: 1, outMin: -12, outMax: 12 } },
      { id: 'pwAdd', type: 'add', name: 'Pulse width stand-in: offset' },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.1 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.frequency>osc1.freq',
      'note.frequency>osc2.freq',
      'note.frequency>osc3.freq',
      'note.gate>filtEnv.gate',
      'note.gate>ampEnv.gate',
      // 1 and 2: cutoff
      'lfo1.out>cutMap1.in',
      'cutMap1.out>cutAdd1.a',
      'filtEnv.out>cutAdd1.b',
      'cutAdd1.out>filt.cutoff',
      'lfo2.uni>cutMap2.in',
      'cutMap2.out>cutAdd2.a',
      'note.velocity>cutAdd2.b',
      'cutAdd2.out>filt.cutoff',
      // 3: level
      'lfo1.uni>levMap.in',
      'levMap.out>levAdd.a',
      'levAdd.out>level.cv',
      // 4 and 5: pitch
      'lfo1.out>pitMap1.in',
      'pitMap1.out>pitAdd1.a',
      'pitAdd1.out>osc1.pitch',
      'pitAdd1.out>osc2.pitch',
      'lfo2.out>pitMap2.in',
      'pitMap2.out>pitAdd2.a',
      'pitAdd2.out>osc3.pitch',
      // 6: pulse width, as detune
      'lfo2.uni>pwMap.in',
      'pwMap.out>pwAdd.a',
      'pwAdd.out>osc2.param:detune',
      // the voice
      'osc1.out>filt.in',
      'osc2.out>filt.in',
      'osc3.out>filt.in',
      'filt.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/**
 * Seven saws detuned in 8-cent steps (-24 to +24) through two 24 dB filters in series (a low-pass an envelope opens, then a
 * high-pass at 80 Hz), and two envelopes. It stands for the "7-saw unison + two 24 dB filters, 16 voices" row of
 * docs/active/REPORT-engine-gaps.md section 1 (0.307 ms per block, 12% of the budget; ADR-0013 quotes it). That row does not
 * say which filter types or what else the voice held, so the types are my choice (a biquad costs the same in any mode)
 * and the envelopes are the ones of the flagship voice. The unison is seven separate oscillator nodes, since the engine
 * has no unison yet (ADR-0007).
 */
export const unison7Patch = (): Patch => {
  const detunes = [-24, -16, -8, 0, 8, 16, 24]
  return patchOf(
    [
      { id: 'note', type: 'note' },
      ...detunes.map((detune, index) => ({ id: `osc${index + 1}`, type: 'oscillator', name: `Saw ${index + 1}`, params: { waveform: 1, detune } })),
      { id: 'low', type: 'filter', name: '24 dB low-pass', params: { mode: 0, slope: 1, cutoff: 1800, resonance: 1.2, cvAmount: 2 } },
      { id: 'high', type: 'filter', name: '24 dB high-pass', params: { mode: 1, slope: 1, cutoff: 80, resonance: 0.707 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.4, sustain: 0.4, release: 0.3 } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.04 } },
      { id: 'out', type: 'output' },
    ],
    [
      ...detunes.flatMap((_, index) => [`note.frequency>osc${index + 1}.freq`, `osc${index + 1}.out>low.in`]),
      'note.gate>filtEnv.gate',
      'note.gate>ampEnv.gate',
      'filtEnv.out>low.cutoff',
      'low.out>high.in',
      'high.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )
}
