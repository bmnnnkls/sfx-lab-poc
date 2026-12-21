import type { ParamSpec } from '../dsp'
import type { NoteEvents } from '../session'
import { MappingProcessor } from './stateless'
import { NOTE_IN, NOTE_OUT, type NoteNodeDefinition } from './types'

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

/** Semitones above the root for each note of a scale. */
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'major pentatonic': [0, 2, 4, 7, 9],
  'minor pentatonic': [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
} as const
const SCALE_NAMES = Object.keys(SCALES) as (keyof typeof SCALES)[]

/** Semitones above the played note for each note of a chord. */
export const CHORDS = {
  octave: [0, 12],
  fifth: [0, 7],
  major: [0, 4, 7],
  minor: [0, 3, 7],
  sus4: [0, 5, 7],
  'major 7th': [0, 4, 7, 11],
  'minor 7th': [0, 3, 7, 10],
  dominant: [0, 4, 7, 10],
} as const
const CHORD_NAMES = Object.keys(CHORDS) as (keyof typeof CHORDS)[]

// ---- Transpose

const TRANSPOSE_PARAMS: readonly ParamSpec[] = [
  { id: 'semitones', label: 'Semitones', min: -24, max: 24, default: 0, step: 1, unit: 'st' },
]

/** Where each parameter's value is in `ParamStore.values` (read there: `get` returns a double, boxed where it isn't inlined). */
const SEMITONES = TRANSPOSE_PARAMS.findIndex((param) => param.id === 'semitones')

class Transpose extends MappingProcessor {
  constructor() {
    super(TRANSPOSE_PARAMS)
  }

  protected map(input: NoteEvents, row: number): number {
    this.pitches[0] = (input.pitch[row] as number) + Math.round(this.params.values[SEMITONES] as number)
    this.velocities[0] = input.velocity[row] as number
    return 1
  }
}

// ---- Scale lock

const SCALE_PARAMS: readonly ParamSpec[] = [
  { id: 'root', label: 'Root', min: 0, max: 11, default: 0, step: 1, options: NOTE_NAMES },
  { id: 'scale', label: 'Scale', min: 0, max: SCALE_NAMES.length - 1, default: 1, step: 1, options: SCALE_NAMES },
]

const ROOT = SCALE_PARAMS.findIndex((param) => param.id === 'root')
const SCALE = SCALE_PARAMS.findIndex((param) => param.id === 'scale')

/** Whether `candidate` is in `scale` from `root`. Out of `snapToScale`, where a closure would allocate a context per call. */
const inScale = (candidate: number, root: number, scale: readonly number[]): boolean => scale.includes((((candidate - root) % 12) + 12) % 12)

/** The pitch nearest to `pitch` that is in the scale (a tie goes down). */
export const snapToScale = (pitch: number, root: number, scale: readonly number[]): number => {
  for (let distance = 0; distance <= 6; distance++) {
    if (inScale(pitch - distance, root, scale)) return pitch - distance
    if (inScale(pitch + distance, root, scale)) return pitch + distance
  }
  return pitch
}

class ScaleLock extends MappingProcessor {
  constructor() {
    super(SCALE_PARAMS)
  }

  protected map(input: NoteEvents, row: number): number {
    const scale = SCALES[SCALE_NAMES[Math.round(this.params.values[SCALE] as number)] ?? 'major']
    // The root as a whole number (it is 0 to 11), so no double crosses the call.
    this.pitches[0] = snapToScale(input.pitch[row] as number, Math.round(this.params.values[ROOT] as number) | 0, scale)
    this.velocities[0] = input.velocity[row] as number
    return 1
  }
}

// ---- Chord

const CHORD_PARAMS: readonly ParamSpec[] = [
  { id: 'chord', label: 'Chord', min: 0, max: CHORD_NAMES.length - 1, default: 2, step: 1, options: CHORD_NAMES },
]

const CHORD = CHORD_PARAMS.findIndex((param) => param.id === 'chord')

class Chord extends MappingProcessor {
  constructor() {
    super(CHORD_PARAMS)
  }

  protected map(input: NoteEvents, row: number): number {
    const intervals: readonly number[] = CHORDS[CHORD_NAMES[Math.round(this.params.values[CHORD] as number)] ?? 'major']
    const pitch = input.pitch[row] as number
    for (let k = 0; k < intervals.length; k++) {
      this.pitches[k] = pitch + (intervals[k] as number)
      this.velocities[k] = input.velocity[row] as number
    }
    return intervals.length
  }
}

// ---- Velocity

const VELOCITY_PARAMS: readonly ParamSpec[] = [
  { id: 'scale', label: 'Scale', min: 0, max: 2, default: 1, step: 0.01 },
  { id: 'offset', label: 'Offset', min: -1, max: 1, default: 0, step: 0.01 },
]

const VELOCITY_SCALE = VELOCITY_PARAMS.findIndex((param) => param.id === 'scale')
const VELOCITY_OFFSET = VELOCITY_PARAMS.findIndex((param) => param.id === 'offset')

class Velocity extends MappingProcessor {
  constructor() {
    super(VELOCITY_PARAMS)
  }

  /** The velocity scaled, offset and kept in 0.01 to 1: `clamp(value, 0.01, 1)` written out (a tier that calls `Math.min` and `Math.max` boxes their result). */
  protected map(input: NoteEvents, row: number): number {
    const values = this.params.values
    const value = (input.velocity[row] as number) * (values[VELOCITY_SCALE] as number) + (values[VELOCITY_OFFSET] as number)
    const raised = value !== value ? value : value > 0.01 ? value : 0.01
    this.pitches[0] = input.pitch[row] as number
    this.velocities[0] = raised !== raised ? raised : raised < 1 ? raised : 1
    return 1
  }
}

export const transposeEffect: NoteNodeDefinition = {
  type: 'transpose',
  label: 'Transpose',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: TRANSPOSE_PARAMS,
  create: () => new Transpose(),
}

export const scaleLockEffect: NoteNodeDefinition = {
  type: 'scaleLock',
  label: 'Scale lock',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: SCALE_PARAMS,
  create: () => new ScaleLock(),
}

export const chordEffect: NoteNodeDefinition = {
  type: 'chord',
  label: 'Chord',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: CHORD_PARAMS,
  create: () => new Chord(),
}

export const velocityEffect: NoteNodeDefinition = {
  type: 'velocity',
  label: 'Velocity',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: VELOCITY_PARAMS,
  create: () => new Velocity(),
}
