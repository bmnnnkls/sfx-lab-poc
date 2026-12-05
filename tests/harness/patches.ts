import type { Patch } from '../../src/core'
import { type NodeSpec, octaves, patchOf } from '../../src/core/examples/builder'

/*
 * The reference patches of the CPU harness, instrument patches built from the registry's nodes. Each is a stand-in for a number the
 * engine PI quotes, so it must not drift: change one and the figure it anchors is a different figure.
 */

/**
 * The flagship reference voice (Decision 9): 2 saws and a pulse through a 24 dB filter, 2 envelopes, 2 LFOs and six modulation chains
 * of routes (ADR-0004), onto cutoff, level, pitch and pulse width. It is O7's starting point: the harness measures its µs
 * per voice per block, and ADR-0015 budgets 40 µs for it. ADR-0013 puts a 3-oscillator, 24 dB voice at about 11 µs per block
 * before any modulation.
 *
 * Each chain is one route per source (`source>node.param:id@depth`), a depth in units of the parameter's full travel
 * (ADR-0004: value = denorm(clamp01(norm(base) + depth × shape(source)))). Each oscillator's `pitch` is bound to the Note's (I3b
 * step 5; until then the Note's frequency on its `freq` input), and pitch is routed on `detune`, as it was before `pitch` was a
 * parameter, so the figure stays the one it was. Until I5 step 5 the oscillator had no pulse width, and the pulse-width chain drove
 * the second saw's `detune` in its place; since then the second oscillator is a pulse and the chain drives its `width` (I5
 * decision 25; its rows are a new series from I5). The chains, with their arithmetic:
 *
 *   1. cutoff: LFO 1 (±1) and the filter envelope (0..1). The knob spans log2(20000 / 20) = 9.966 octaves, so 3 octaves
 *      (the envelope's full reach) are 3 / 9.966 = 0.301 of its travel and ±1.2 octaves (the LFO's) are 0.1204.
 *   2. cutoff: LFO 2 (0..1) and the note's velocity (0..1): the LFO sweeps 1.2 octaves upward (0.1204 unipolar), velocity
 *      opens up to 3 octaves (0.301 unipolar).
 *      The knob rests at 170.5 Hz, the cutoff with the envelope, velocity and both LFOs at 0.
 *   3. level:  LFO 1 (0..1) onto Level's `gain` (linear 0..2, so a depth of 0.0125 is a gain of 0.025): 0.075 at the
 *      LFO's bottom, 0.1 at its top.
 *   4. pitch:  LFO 1 (±1) onto Saw 1's and the pulse's `detune` (±1200 cents, a travel of 2400): ±12 cents is a depth of 0.005.
 *   5. pitch:  LFO 2 (±1) onto Saw 3's `detune`: ±6 cents is 0.0025.
 *   6. pulse width: LFO 2 (0..1) onto the pulse's `width` (0.01 to 0.99, a travel of 0.98): 0.3 of it sweeps the width from
 *      0.5 (a square) to 0.794, inside the 0.2 to 0.8 its aliasing is held to (decision 3).
 *
 * In I2, before the pulse, its render differed from the chains' (peak 0.175 at 4.045 s, rms of the difference -46.5 dBFS) only in the cutoff; the level,
 * pitch and pulse-width routes match the chains to -160 dBFS and below. Two designed differences: the route clamps the cutoff
 * at the parameter's 20 kHz top, where the chains' `cutoff` input reached about 38 kHz at note onsets and the biquad held it
 * at 0.45 × fs (about -48 dBFS of the difference); and the filter reads its `cutoff` input at a 16-frame stretch's first frame
 * but a parameter buffer at its last, a 15-frame lead heard in the 5 ms attack (about -51 dBFS).
 */
export const flagshipPatch = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc1', type: 'oscillator', name: 'Saw 1', params: { waveform: 1, detune: -9 } },
      { id: 'osc2', type: 'oscillator', name: 'Pulse', params: { waveform: 2, detune: -12 } },
      { id: 'osc3', type: 'oscillator', name: 'Saw 3', params: { waveform: 1, detune: 9 } },
      { id: 'filt', type: 'filter', name: '24 dB low-pass', params: { mode: 0, slope: 1, cutoff: 170.5, resonance: 2 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.4, sustain: 0.3, release: 0.3 } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 } },
      { id: 'lfo1', type: 'lfo', name: 'LFO 1', params: { shape: 0, rate: 5.5 } },
      { id: 'lfo2', type: 'lfo', name: 'LFO 2', params: { shape: 1, rate: 0.4 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.075 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.pitch>osc1.param:pitch',
      'note.pitch>osc2.param:pitch',
      'note.pitch>osc3.param:pitch',
      'note.gate>filtEnv.gate',
      'note.gate>ampEnv.gate',
      // 1 and 2: cutoff
      'lfo1.out>filt.param:cutoff@0.1204',
      'filtEnv.out>filt.param:cutoff@0.301',
      'lfo2.uni>filt.param:cutoff@0.1204',
      'note.velocity>filt.param:cutoff@0.301',
      // 3: level
      'lfo1.uni>level.param:gain@0.0125',
      // 4 and 5: pitch
      'lfo1.out>osc1.param:detune@0.005',
      'lfo1.out>osc2.param:detune@0.005',
      'lfo2.out>osc3.param:detune@0.0025',
      // 6: pulse width
      'lfo2.uni>osc2.param:width@0.3',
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
      { id: 'low', type: 'filter', name: '24 dB low-pass', params: { mode: 0, slope: 1, cutoff: 1800, resonance: 1.2 } },
      { id: 'high', type: 'filter', name: '24 dB high-pass', params: { mode: 1, slope: 1, cutoff: 80, resonance: 0.707 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.4, sustain: 0.4, release: 0.3 } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.04 } },
      { id: 'out', type: 'output' },
    ],
    [
      ...detunes.flatMap((_, index) => [`note.pitch>osc${index + 1}.param:pitch`, `osc${index + 1}.out>low.in`]),
      'note.gate>filtEnv.gate',
      'note.gate>ampEnv.gate',
      // Two octaves at the envelope's top: its CV amount of 2 on the filter's `cutoff` input until I3b step 5.
      `filtEnv.out>low.param:cutoff@${octaves(2)}`,
      'low.out>high.in',
      'high.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )
}

/** Voices of eighteen oscillators in the 80-node patch (`voice80Patch`). */
export const VOICE80_CHAINS = 18

/**
 * A voice of 80 nodes (I4a's exit criterion and step 4: "a 32-voice patch of 80 voice nodes"): eighteen saws, each through its own
 * 12 dB low-pass, an envelope and a gain, summed with a noise through a gain into a level, and two LFOs routed onto the cutoffs and
 * the detunes. Every node is a voice node, so a voice's build is 80 creates and its views. It stands for the largest patch the worklet
 * trace's `swap` activity builds and edits while a scene plays, and the harness's build rows of it at 32 voices.
 */
export const voice80Patch = (): Patch => {
  const chains = Array.from({ length: VOICE80_CHAINS }, (_, i) => i)
  return patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'lfo1', type: 'lfo', params: { shape: 0, rate: 5.5 } },
      { id: 'lfo2', type: 'lfo', params: { shape: 1, rate: 0.4 } },
      { id: 'noise', type: 'noise' },
      { id: 'drive', type: 'gain', params: { gain: 0.01 } },
      { id: 'mix', type: 'gain', params: { gain: 1 } },
      { id: 'level', type: 'gain', params: { gain: 0.05 } },
      { id: 'out', type: 'output' },
      ...chains.flatMap((i): NodeSpec[] => [
        { id: `osc${i}`, type: 'oscillator', params: { waveform: 1, detune: (i - VOICE80_CHAINS / 2) * 2 } },
        { id: `filt${i}`, type: 'filter', params: { mode: 0, slope: 0, cutoff: 800 + 100 * i, resonance: 1 } },
        { id: `env${i}`, type: 'envelope', params: { attack: 0.005 + 0.001 * i, decay: 0.3, sustain: 0.6, release: 0.3 } },
        { id: `amp${i}`, type: 'gain', params: { gain: 0.05 } },
      ]),
    ],
    [
      'noise.out>drive.in',
      'drive.out>mix.in',
      'mix.out>level.in',
      'level.out>out.in',
      ...chains.flatMap((i) => [
        `note.pitch>osc${i}.param:pitch`,
        `note.gate>env${i}.gate`,
        `osc${i}.out>filt${i}.in`,
        `filt${i}.out>amp${i}.in`,
        `env${i}.out>amp${i}.cv`,
        `amp${i}.out>mix.in`,
        i % 2 === 0 ? `lfo1.out>filt${i}.param:cutoff@0.05` : `lfo2.out>osc${i}.param:detune@0.002`,
      ]),
    ],
    { prefix: 'v_' },
  )
}
