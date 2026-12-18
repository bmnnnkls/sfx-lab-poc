import { describe, expect, it, vi } from 'vitest'
import { noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { instrumentFromPatch } from './from-patch'
import { createNonFiniteCount } from './sanitize'
import { FADE_SECONDS } from './voice'
import { SPARE_VOICES } from './voice-pool'

/*
 * A chord on a full pool (ADR-0007 rule 4, I5 step 13, the review's fault 1): every note of a chord of up to four steals a voice, and
 * each stolen voice fades out over 3 ms in a spare, so the chord change has no step. With two spares a chord's third and fourth steals
 * found none free and were cut at full level: the review read −6.9 dBFS (three notes) and −1.5 (four) in the largest second difference
 * at a chord change, and −45.7 and −38.0 with four spares. The probe: plain sine voices at full level (the envelope held at 1, a release
 * of 2 s), the default 8 voices, poly, a chord every half second held for 0.4 s at velocity 1, so the released chords still ring when the
 * next one comes and fill the pool. Rebuilt for step 13 (the review's code is gone), it reads −46.1 and −36.9 with four spares, −6.7 and
 * −2.9 with two; the rest of the figure at a change is the new notes' own attacks and the fades' corners, four of them together.
 */

const RATE = 48000
const BLOCK = 128
const FADE = Math.round(FADE_SECONDS * RATE)
const VOICES = 8
/** A chord every half second, held for 0.4 s; six of them. */
const PERIOD = RATE / 2
const HELD = Math.round(0.4 * RATE)
/** Seventh chords; a three-note chord is the first three keys of each. */
const CHORDS = [[48, 52, 55, 59], [53, 57, 60, 64], [55, 59, 62, 65], [57, 60, 64, 67], [50, 53, 57, 60], [52, 55, 59, 62]] as const
/** The bound: under −35 dBFS for three notes and for four. */
const BOUND = -35

/** A sine at the note's frequency through an envelope held at 1 with a release of 2 s (its attack and decay the defaults), its level the note's velocity. */
const sineVoice = () =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'env', type: 'envelope', params: { sustain: 1, release: 2 } },
      { id: 'vel', type: 'gain' }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>vel.in', 'note.velocity>vel.cv', 'vel.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )

type Build = typeof instrumentFromPatch

interface ChordChanges {
  /** The largest second difference |x[n] − 2x[n−1] + x[n−2]| around the chord changes on a full pool, in dBFS. */
  readonly worst: number
  /** The chord changes measured: those that found all 8 voices sounding, so every note stole. */
  readonly measured: number
  /** At each of them, how many stolen voices were fading right after its note-ons. */
  readonly fading: readonly number[]
}

/** Six chords of `size` notes on an instrument `build` makes; the chord changes on a full pool measured. */
const chordChanges = (build: Build, size: 3 | 4): ChordChanges => {
  const instrument = build(sineVoice(), RATE, VOICES, new SampleBank(), undefined, undefined, createNonFiniteCount())
  const length = CHORDS.length * PERIOD + RATE
  const out = new Float32Array(length)
  let at = 0
  const renderTo = (frame: number): void => {
    while (at < frame) {
      const count = Math.min(BLOCK, frame - at)
      out.set(instrument.render(count)[0]!.subarray(0, count), at)
      at += count
    }
  }
  const starts: number[] = []
  const fading: number[] = []
  CHORDS.forEach((chord, c) => {
    const keys = chord.slice(0, size)
    renderTo(c * PERIOD)
    const full = instrument.voiceNotes().filter((voice) => !voice.fading).length === VOICES
    for (const key of keys) instrument.noteOn(key, 1)
    if (full) {
      starts.push(c * PERIOD)
      fading.push(instrument.voiceNotes().filter((voice) => voice.fading).length)
    }
    renderTo(c * PERIOD + HELD)
    for (const key of keys) instrument.noteOff(key)
  })
  renderTo(length)
  let largest = 0
  for (const start of starts) {
    // A block before the change, the fades, and a block after them.
    for (let n = Math.max(2, start - BLOCK); n < Math.min(length, start + FADE + 2 * BLOCK); n++) {
      largest = Math.max(largest, Math.abs((out[n] as number) - 2 * (out[n - 1] as number) + (out[n - 2] as number)))
    }
  }
  return { worst: 20 * Math.log10(largest), measured: starts.length, fading }
}

/** `instrumentFromPatch` from a module graph of its own in which the pool keeps `spares` spares: the shipped code, another constant. */
const buildWithSpares = async (spares: number): Promise<Build> => {
  vi.resetModules()
  vi.doMock('./voice-pool', async (importOriginal) => ({ ...(await importOriginal<typeof import('./voice-pool')>()), SPARE_VOICES: spares }))
  try {
    return (await import('./from-patch')).instrumentFromPatch
  } finally {
    vi.doUnmock('./voice-pool')
    vi.resetModules()
  }
}

const report = (label: string, figures: ChordChanges): void => {
  if (process.env.STEAL_CHORD_FIGURES === '1') process.stdout.write(`${label}: ${figures.worst.toFixed(1)} dBFS over ${figures.measured} chord changes, fading ${figures.fading.join(' ')}\n`)
}

describe('a chord on a full pool fades every voice it steals', () => {
  it('the pool keeps four spares', () => {
    expect(SPARE_VOICES).toBe(4)
  })

  it.each([3, 4] as const)('%i-note chords, 8 voices, a 2 s release: no corner above −35 dBFS at a chord change, every stolen voice fading', (size) => {
    const figures = chordChanges(instrumentFromPatch, size)
    report(`${size} notes, ${SPARE_VOICES} spares`, figures)
    // The pool was full at three changes at least, and at each every note stole a voice that fades out (none was cut).
    expect(figures.measured).toBeGreaterThanOrEqual(3)
    expect(figures.fading).toEqual(Array.from({ length: figures.measured }, () => size))
    expect(figures.worst).toBeLessThan(BOUND)
  })

  it('with two spares, as before step 13, the same probe finds the cuts: the bound would have caught them', async () => {
    const two = await buildWithSpares(2)
    for (const size of [3, 4] as const) {
      const figures = chordChanges(two, size)
      report(`${size} notes, 2 spares`, figures)
      expect(figures.measured).toBeGreaterThanOrEqual(3)
      // Two steals fade, the others are cut at full level.
      expect(figures.fading).toEqual(Array.from({ length: figures.measured }, () => 2))
      expect(figures.worst, `${size} notes`).toBeGreaterThan(BOUND + 15)
    }
  })
})
