import { describe, expect, it } from 'vitest'
import { noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { instrumentFromPatch } from './from-patch'
import { createNonFiniteCount } from './sanitize'

/*
 * I5 step 13's LFO restart under a fade, in a voice: a restart crossfades from the frame before it, but a note that starts on a
 * voice that was not sounding leaves from nothing (`DspNode.silenced`, called by `restartStage`): the voice that ended by itself
 * is not reset (its oscillators run on), so the LFO still holds the last note's output, and its Note node's gate rises on the
 * note's second frame, the first written with the cycle it had. A note there renders as on a new instrument (`voice.ts`: a note
 * never glides in from where the last one left a parameter). Found by the step's correctness review: a 5 ms burst at the old
 * level (a peak of 0.69 under the step's first rule, 0.78 under its crossfade, against a new voice's 0.010).
 */

const RATE = 48000

/** A tremolo: a saw through an envelope, then a gain the LFO's `uni` sets; the LFO restarts on the note's gate, fading in over 0.3 s. */
const tremolo = () =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'lfo', type: 'lfo', params: { rate: 6, depth: 1, fade: 0.3, retrigger: 0 } },
      { id: 'osc', type: 'oscillator', params: { waveform: 0, retrigger: 1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.001, sustain: 1, release: 0.01 } },
      { id: 'amp', type: 'gain' },
      { id: 'g2', type: 'gain' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>lfo.gate', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>g2.in', 'lfo.uni>g2.param:gain', 'g2.out>out.in'],
  )

type Played = { render(frames: number): Float32Array[]; noteOn(pitch: number, velocity: number): void; noteOff(pitch: number): void; voiceNotes(): unknown[] }

const make = (): Played => instrumentFromPatch(tremolo(), RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount()) as unknown as Played

/** `frames` frames of the first channel, in blocks of `lengths` (cycled). */
const play = (instrument: Played, frames: number, lengths: readonly number[] = [128]): Float32Array => {
  const out = new Float32Array(frames)
  for (let at = 0, b = 0; at < frames; b++) {
    const length = Math.min(lengths[b % lengths.length] as number, frames - at)
    out.set((instrument.render(length)[0] as Float32Array).subarray(0, length), at)
    at += length
  }
  return out
}

const largestDifference = (a: Float32Array, b: Float32Array): number => {
  let largest = 0
  for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs((a[i] as number) - (b[i] as number)))
  return largest
}

describe('an LFO’s restart in a voice that starts from silence (I5 step 13)', () => {
  it.each([
    ['blocks of 128, the last note held 0.5 s and 37 frames', [128], 0.5 * RATE + 37],
    ['blocks of 7, 128 and 1, the last note held 0.31 s', [7, 128, 1, 64, 100], Math.round(0.31 * RATE)],
  ])('a note on a voice whose last note ended renders as on a new instrument: %s', (_, lengths, held) => {
    const reused = make()
    reused.noteOn(60, 1)
    play(reused, held, lengths)
    reused.noteOff(60)
    play(reused, RATE, lengths)
    // The voice has ended by itself: no note sounds, and the next takes the same voice, not reset.
    expect(reused.voiceNotes()).toEqual([])
    reused.noteOn(60, 1)
    const again = play(reused, 0.05 * RATE, lengths)
    const fresh = make()
    fresh.noteOn(60, 1)
    const first = play(fresh, 0.05 * RATE, lengths)
    let peak = 0
    for (let i = 0; i < 240; i++) peak = Math.max(peak, Math.abs(again[i] as number))
    expect(peak, 'the reused voice’s first 5 ms').toBeLessThan(0.02)
    expect(largestDifference(again, first)).toBeLessThan(1e-6)
  })
})
