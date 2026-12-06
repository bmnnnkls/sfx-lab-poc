import type { Patch } from '../../patch'
import type { Project } from '../../project'
import { knob, octaves, patchOf, resOfQ, semitones } from '../builder'
import { type InstrumentSpec, projectOf } from '../tracks'

/**
 * The Factory's starters: plain sounds to begin from, written down with the examples' DSL and their rules (every node but the
 * knobs locked, musical knob ranges, no samples). Each lives on a track of a small project of its own, so the Factory captures it
 * the way it captures the examples' sounds: by owner and graph.
 */

/** A saw through a low-pass that an envelope opens, and an amplitude envelope: the synth every tutorial starts with. */
const basicSynth = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', name: 'Saw', params: { waveform: 1 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.35, sustain: 0.2, release: 0.3 } },
      { id: 'envOct', type: 'multiply', name: 'Envelope in octaves' },
      { id: 'filt', type: 'filter', name: 'Low-pass', params: { mode: 0, cutoff: 600, res: resOfQ(2) } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.3 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.45 } },
      { id: 'out', type: 'output' },
      knob('cutoff', 'Cutoff', { value: 600, min: 80, max: 8000, unit: 'Hz', curve: 'log' }),
      knob('reso', 'Resonance', { value: resOfQ(2), min: resOfQ(0.5), max: resOfQ(10), curve: 'linear' }),
      knob('envAmt', 'Envelope', { value: 2.5, min: 0, max: 5, unit: 'oct', step: 0.05 }),
      knob('decay', 'Decay', { value: 0.35, min: 0.05, max: 2, unit: 's', curve: 'log' }),
      knob('release', 'Release', { value: 0.3, min: 0.02, max: 3, unit: 's', curve: 'log' }),
    ],
    [
      'note.pitch>osc.param:pitch',
      'note.gate>filtEnv.gate',
      'note.gate>ampEnv.gate',
      'osc.out>filt.in',
      'filtEnv.out>envOct.a',
      'envAmt.out>envOct.b',
      `envOct.out>filt.param:cutoff@${octaves(1)}`,
      'cutoff.out>filt.param:cutoff',
      'reso.out>filt.param:res',
      'decay.out>filtEnv.param:decay',
      'release.out>ampEnv.param:release',
      'filt.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/**
 * Two-operator FM: a modulator at `Ratio` times the pitch bends the pitch of a sine carrier, by an amount (the index) that falls
 * with an envelope, so the note strikes bright and rings out pure. The ratio goes in as semitones above the note's pitch; the
 * modulation is linear FM into the carrier's `fm` input, a share of the carrier's frequency (I5 step 5): the modulator times the
 * index, so the index means the same on every note.
 */
const fmBell = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'ratioSt', type: 'ratioToSemitones', name: 'Ratio in semitones' },
      { id: 'modPitch', type: 'add', name: 'Modulator pitch' },
      { id: 'mod', type: 'oscillator', name: 'Modulator', params: { waveform: 0 } },
      { id: 'indexEnv', type: 'envelope', name: 'Brightness fall', params: { attack: 0.001, decay: 0.6, sustain: 0, release: 0.6 } },
      { id: 'indexNow', type: 'multiply', name: 'Index over time' },
      { id: 'wobble', type: 'multiply', name: 'Modulation' },
      { id: 'carrier', type: 'oscillator', name: 'Carrier', params: { waveform: 0 } },
      { id: 'ampEnv', type: 'envelope', name: 'Ring', params: { attack: 0.001, decay: 1.6, sustain: 0, release: 1.6 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.4 } },
      { id: 'out', type: 'output' },
      knob('ratio', 'Ratio', { value: 3.5, min: 0.5, max: 8, curve: 'log' }),
      knob('index', 'Bright', { value: 2, min: 0, max: 6 }),
      knob('fall', 'Brightness fall', { value: 0.6, min: 0.05, max: 3, unit: 's', curve: 'log' }),
      knob('ring', 'Ring', { value: 1.6, min: 0.2, max: 5, unit: 's', curve: 'log' }),
    ],
    [
      'note.pitch>modPitch.a',
      'ratio.out>ratioSt.ratio',
      'ratioSt.out>modPitch.b',
      'modPitch.out>mod.param:pitch',
      'note.gate>indexEnv.gate',
      'fall.out>indexEnv.param:decay',
      'fall.out>indexEnv.param:release',
      'index.out>indexNow.a',
      'indexEnv.out>indexNow.b',
      'mod.out>wobble.a',
      'indexNow.out>wobble.b',
      'note.pitch>carrier.param:pitch',
      'wobble.out>carrier.fm',
      'note.gate>ampEnv.gate',
      'ring.out>ampEnv.param:decay',
      'ring.out>ampEnv.param:release',
      'carrier.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/** White noise through a resonant band-pass that an envelope sweeps up while the note is held: a whoosh, a riser, wind. */
const noiseSweep = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'noise', type: 'noise', name: 'Noise', params: { colour: 0, level: 0.8, seed: 7 } },
      { id: 'sweepEnv', type: 'envelope', name: 'Sweep', params: { attack: 1.2, decay: 0.2, sustain: 1, release: 0.6 } },
      { id: 'sweepOct', type: 'multiply', name: 'Sweep in octaves' },
      { id: 'filt', type: 'filter', name: 'Band-pass', params: { mode: 2, cutoff: 300, res: resOfQ(4) } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.3, decay: 0.2, sustain: 1, release: 0.6 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.5 } },
      { id: 'out', type: 'output' },
      knob('from', 'From', { value: 300, min: 60, max: 3000, unit: 'Hz', curve: 'log' }),
      knob('reach', 'Sweep', { value: 4, min: 0, max: 6, unit: 'oct', step: 0.05 }),
      knob('time', 'Sweep time', { value: 1.2, min: 0.05, max: 4, unit: 's', curve: 'log' }),
      knob('reso', 'Resonance', { value: resOfQ(4), min: resOfQ(0.5), max: resOfQ(12), curve: 'linear' }),
    ],
    [
      'note.gate>sweepEnv.gate',
      'note.gate>ampEnv.gate',
      'noise.out>filt.in',
      'sweepEnv.out>sweepOct.a',
      'reach.out>sweepOct.b',
      `sweepOct.out>filt.param:cutoff@${octaves(1)}`,
      'from.out>filt.param:cutoff',
      'reso.out>filt.param:res',
      'time.out>sweepEnv.param:attack',
      'filt.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/** A sine for the weight, with a touch of its octave so it still shows on a small speaker. */
const sineSub = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'sine', type: 'oscillator', name: 'Sine', params: { waveform: 0 } },
      { id: 'octavePitch', type: 'add', name: 'An octave up', params: { b: 12 } },
      { id: 'octave', type: 'oscillator', name: 'Octave', params: { waveform: 0 } },
      { id: 'octaveVca', type: 'gain', name: 'Octave level' },
      { id: 'mix', type: 'gain', name: 'Mix' },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.004, decay: 0.3, sustain: 0.85, release: 0.12 } },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.6 } },
      { id: 'out', type: 'output' },
      knob('harmonic', 'Octave', { value: 0.2, min: 0, max: 0.6 }),
      knob('release', 'Release', { value: 0.12, min: 0.02, max: 1.5, unit: 's', curve: 'log' }),
    ],
    [
      'note.pitch>sine.param:pitch',
      'note.pitch>octavePitch.a',
      'octavePitch.out>octave.param:pitch',
      'octave.out>octaveVca.in',
      'harmonic.out>octaveVca.param:gain',
      'sine.out>mix.in',
      'octaveVca.out>mix.in',
      'note.gate>ampEnv.gate',
      'release.out>ampEnv.param:release',
      'mix.out>amp.in',
      'ampEnv.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/**
 * A lead that answers everything a keyboard sends: two detuned saws through a 24 dB low-pass. Velocity sets how loud and how
 * bright a note starts, the mod wheel (CC 1) adds vibrato, pressure opens the filter while a key is held, and the pitch wheel
 * bends every voice by the track's bend range. The wheel and pressure are smoothed, so a 7-bit controller doesn't step.
 */
const expressiveLead = (): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'wheelIn', type: 'midiCC', name: 'Mod wheel', params: { cc: 1 } },
      { id: 'wheel', type: 'smooth', name: 'Wheel, smoothed', params: { mode: 0, time: 0.03 } },
      { id: 'vibLfo', type: 'lfo', name: 'Vibrato', params: { shape: 0, rate: 5.5 } },
      { id: 'vibrato', type: 'multiply', name: 'Vibrato by the wheel' },
      { id: 'vibSt', type: 'multiply', name: 'Vibrato in semitones' },
      { id: 'osc1', type: 'oscillator', name: 'Saw', params: { waveform: 1 } },
      { id: 'osc2', type: 'oscillator', name: 'Saw, detuned', params: { waveform: 1, detune: 9 } },
      { id: 'oscs', type: 'gain', name: 'Oscillators', params: { gain: 0.5 } },
      { id: 'filtEnv', type: 'envelope', name: 'Filter envelope', params: { attack: 0.005, decay: 0.4, sustain: 0.3, release: 0.4 } },
      { id: 'envOct', type: 'multiply', name: 'Envelope in octaves' },
      { id: 'velOct', type: 'multiply', name: 'Velocity in octaves' },
      { id: 'pressure', type: 'smooth', name: 'Pressure, smoothed', params: { mode: 0, time: 0.05 } },
      { id: 'pressOct', type: 'multiply', name: 'Pressure in octaves' },
      { id: 'filt', type: 'filter', name: 'Low-pass', params: { mode: 0, cutoff: 900, res: resOfQ(1.5), keyTrack: 0.5, slope: 1 } },
      { id: 'softest', type: 'mix', name: 'Softest note', params: { a: 1, b: 0 } },
      { id: 'velLevel', type: 'mix', name: 'Velocity to level', params: { b: 1 } },
      { id: 'ampEnv', type: 'envelope', name: 'Amp envelope', params: { attack: 0.005, decay: 0.3, sustain: 0.8, release: 0.35 } },
      { id: 'ampVel', type: 'multiply', name: 'Envelope by velocity' },
      { id: 'amp', type: 'gain', name: 'Note shape' },
      { id: 'level', type: 'gain', name: 'Level', params: { gain: 0.4 } },
      { id: 'out', type: 'output' },
      knob('cutoff', 'Cutoff', { value: 900, min: 80, max: 8000, unit: 'Hz', curve: 'log' }),
      knob('reso', 'Resonance', { value: resOfQ(1.5), min: resOfQ(0.5), max: resOfQ(10), curve: 'linear' }),
      knob('envAmt', 'Envelope', { value: 2, min: 0, max: 5, unit: 'oct', step: 0.05 }),
      knob('velAmt', 'Velocity level', { value: 0.7, min: 0, max: 1 }),
      knob('velBright', 'Velocity bright', { value: 2, min: 0, max: 4, unit: 'oct', step: 0.05 }),
      knob('vibDepth', 'Wheel vibrato', { value: 0.5, min: 0, max: 2, unit: 'st', step: 0.05 }),
      knob('vibRate', 'Vibrato rate', { value: 5.5, min: 1, max: 12, unit: 'Hz', curve: 'log' }),
      knob('pressBright', 'Pressure bright', { value: 2, min: 0, max: 4, unit: 'oct', step: 0.05 }),
      knob('release', 'Release', { value: 0.35, min: 0.02, max: 3, unit: 's', curve: 'log' }),
    ],
    [
      // Pitch, and the wheel's vibrato on both saws: a route in semitones, the depth knob times the LFO times the wheel.
      'note.pitch>osc1.param:pitch',
      'note.pitch>osc2.param:pitch',
      'wheelIn.out>wheel.in',
      'note.gate>vibLfo.gate',
      'vibRate.out>vibLfo.param:rate',
      'vibLfo.out>vibrato.a',
      'wheel.out>vibrato.b',
      'vibrato.out>vibSt.a',
      'vibDepth.out>vibSt.b',
      `vibSt.out>osc1.param:pitch@${semitones(1)}`,
      `vibSt.out>osc2.param:pitch@${semitones(1)}`,
      'osc1.out>oscs.in',
      'osc2.out>oscs.in',
      // The filter: three routes into its cutoff at an octave per unit, the envelope's, the velocity's and the pressure's, each in octaves.
      'oscs.out>filt.in',
      'note.gate>filtEnv.gate',
      'filtEnv.out>envOct.a',
      'envAmt.out>envOct.b',
      'note.velocity>velOct.a',
      'velBright.out>velOct.b',
      'note.pressure>pressure.in',
      'pressure.out>pressOct.a',
      'pressBright.out>pressOct.b',
      `envOct.out>filt.param:cutoff@${octaves(1)}`,
      `velOct.out>filt.param:cutoff@${octaves(1)}`,
      `pressOct.out>filt.param:cutoff@${octaves(1)}`,
      'cutoff.out>filt.param:cutoff',
      'reso.out>filt.param:res',
      // Loudness: the envelope times a level between the softest note (1 - Velocity level) and 1.
      'velAmt.out>softest.t',
      'softest.out>velLevel.a',
      'note.velocity>velLevel.t',
      'note.gate>ampEnv.gate',
      'release.out>ampEnv.param:release',
      'release.out>filtEnv.param:release',
      'ampEnv.out>ampVel.a',
      'velLevel.out>ampVel.b',
      'filt.out>amp.in',
      'ampVel.out>amp.cv',
      'amp.out>level.in',
      'level.out>out.in',
    ],
    { prefix: 'n_' },
  )

/** Track in -> a delay locked to the tempo (a quarter note), mixed in -> Track out. */
const syncedDelay = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'delay', type: 'delay', name: 'Quarter note', channels: 2, params: { time: 1, feedback: 0.4, mix: 0.3, sync: 1, division: 10 } },
      { id: 'tone', type: 'filter', name: 'Darken', channels: 2, params: { mode: 0, cutoff: 7000, res: resOfQ(0.7) } },
      { id: 'out', type: 'trackOut' },
      knob('feedback', 'Feedback', { value: 0.4, min: 0, max: 0.85 }),
      knob('mix', 'Mix', { value: 0.3, min: 0, max: 1 }),
      knob('darken', 'Darken', { value: 7000, min: 800, max: 18000, unit: 'Hz', curve: 'log' }),
    ],
    ['in.out>delay.in', 'feedback.out>delay.param:feedback', 'mix.out>delay.param:mix', 'delay.out>tone.in', 'darken.out>tone.param:cutoff', 'tone.out>out.in'],
    { prefix: 'fx_' },
  )

/** Track in -> a high-pass -> Track out: clears the low end out of what doesn't need it. */
const lowCut = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'hp', type: 'filter', name: 'Low cut', channels: 2, params: { mode: 1, cutoff: 150, res: resOfQ(0.7) } },
      { id: 'out', type: 'trackOut' },
      knob('cutoff', 'Low cut', { value: 150, min: 20, max: 1200, unit: 'Hz', curve: 'log' }),
      knob('reso', 'Resonance', { value: resOfQ(0.7), min: resOfQ(0.5), max: resOfQ(4), curve: 'linear' }),
    ],
    ['in.out>hp.in', 'cutoff.out>hp.param:cutoff', 'reso.out>hp.param:res', 'hp.out>out.in'],
    { prefix: 'fx_' },
  )

/** Track in -> mid/side width -> Track out: 0 is mono, 1 as it is, 2 twice as wide. */
const widener = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'width', type: 'width', name: 'Width', params: { width: 1.4 } },
      { id: 'out', type: 'trackOut' },
      knob('amount', 'Width', { value: 1.4, min: 0, max: 2 }),
    ],
    ['in.out>width.in', 'amount.out>width.param:width', 'width.out>out.in'],
    { prefix: 'fx_' },
  )

const masterThrough = (): Patch => patchOf([{ id: 'in', type: 'masterIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'], { prefix: 'master_' })

/** The track ids the starters live on, which the Factory's table names as their owners. */
export const STARTER_TRACKS = ['basic-synth', 'fm-bell', 'noise-sweep', 'sine-sub', 'expressive-lead', 'synced-delay', 'low-cut', 'widener'] as const

/** A project holding the starters: each instrument on its own track, and each effect in a track's effects (over a sine). */
export const createStarters = (): Project => {
  const instrument = (id: string, name: string, patch: Patch): InstrumentSpec => ({ id, name, patch, clips: {} })
  const effect = (id: string, name: string, fx: Patch): InstrumentSpec => ({ id, name, patch: sineSub(), fx, clips: {} })
  return projectOf({
    name: 'Starters',
    tempo: 120,
    sceneCount: 1,
    sceneNames: ['Start'],
    modules: [],
    master: { fx: masterThrough() },
    tracks: [
      instrument('basic-synth', 'Basic synth', basicSynth()),
      instrument('fm-bell', 'FM bell', fmBell()),
      instrument('noise-sweep', 'Noise sweep', noiseSweep()),
      instrument('sine-sub', 'Sine sub', sineSub()),
      instrument('expressive-lead', 'Expressive lead', expressiveLead()),
      effect('synced-delay', 'Synced delay', syncedDelay()),
      effect('low-cut', 'Low cut', lowCut()),
      effect('widener', 'Widener', widener()),
    ],
    returns: [],
  })
}
