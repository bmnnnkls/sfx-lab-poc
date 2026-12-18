import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { type TrackExpression, noteRandom } from '../dsp'
import { bentFrequency, createTrackExpression } from '../midi'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { createNonFiniteCount } from './sanitize'
import type { PoolSettings } from './voice-pool'

/*
 * The voice's facts (ADR-0007 rule 6) through real voices and the Note node: each output against what the voice holds, the ramps
 * of decision 14 across block edges of 128, 100 and 7 frames, a mono retrigger's velocity, and the note's random value from the
 * note-on counter (ADR-0012 rule 1).
 */

const RATE = 48000
const BLOCK = 128

type Settings = Partial<Omit<PoolSettings, 'glide'>> & { glide?: Partial<PoolSettings['glide']> }

const instrumentOf = (patch: Patch, voices: number, expression: TrackExpression = createTrackExpression(2), settings: Settings = {}): Instrument => {
  const instrument = instrumentFromPatch(patch, RATE, voices, new SampleBank(), undefined, expression, createNonFiniteCount())
  instrument.setVoiceSettings({ mode: settings.mode ?? 'poly', priority: settings.priority ?? 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds', ...settings.glide } })
  return instrument
}

/** One fact of the Note node into the output: with one voice sounding, the output is the fact. */
const factPatch = (fact: string): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], [`note.${fact}>out.in`])

const render = (instrument: Instrument, frames: number): Float32Array => instrument.render(frames)[0]!.slice(0, frames)

/** A float32 step at `value`: the resolution the output holds it in. */
const ulp = (value: number): number => 2 ** (Math.floor(Math.log2(Math.max(Math.abs(value), 2 ** -126))) - 23)

/**
 * The carried ramp a fact follows (`dsp/voice-facts.ts`), worked out again here: a target that differs from the last starts a ramp
 * of `length` frames (128, or for the pitch while a glide moves the frames it moves in the render: I4a decision 15) from where the
 * fact is then, frame k of it `from + (to − from) · k / length`, the target itself from frame `length` on; a render shorter than
 * what is left of the ramp leaves the fact on the way.
 */
class Ramp {
  private from: number
  private to: number
  private length = BLOCK
  private done = BLOCK
  constructor(value: number) {
    this.from = value
    this.to = value
  }
  get position(): number {
    return this.done >= this.length ? this.to : this.from + (this.to - this.from) * (this.done / this.length)
  }
  /** A note's own value: the fact is there, its ramp done. */
  set(value: number): void {
    this.from = value
    this.to = value
    this.length = BLOCK
    this.done = BLOCK
  }
  /** The frames of a render of `frames` frames whose target is `target`, a new ramp `length` frames long. */
  render(target: number, frames: number, length = BLOCK): number[] {
    if (target !== this.to) {
      this.from = this.position
      this.to = target
      this.length = length
      this.done = 0
    }
    const out = Array.from({ length: frames }, (_, i) => {
      const k = this.done + i + 1
      return k >= this.length ? this.to : this.from + (this.to - this.from) * (k / this.length)
    })
    this.done = Math.min(this.length, this.done + frames)
    return out
  }
  /** The largest step a frame of its running ramp takes. */
  get slope(): number {
    return Math.abs(this.to - this.from) / this.length
  }
}

/**
 * The frames a glide at `now` moves towards `target` at `rate` in a render of `frames`: all of them, or up to its arrival (I4a decision
 * 15; a quotient a millionth of a frame past a whole number counts as it, as the voice counts it); 128 when it does not move.
 */
const glideLength = (now: number, target: number, rate: number, frames: number): number => {
  if (now === target || rate <= 0) return BLOCK
  const arrival = Math.ceil(Math.abs(target - now) / rate - 1e-6)
  return arrival < frames ? Math.max(arrival, 1) : frames
}

/** Each frame of `out` within a float32 step or two of `expected`. */
const expectFrames = (out: readonly number[], expected: readonly number[], label: string): void => {
  expect(out.length, label).toBe(expected.length)
  for (let i = 0; i < out.length; i++) {
    const tolerance = 2 * ulp(expected[i] as number)
    expect(Math.abs((out[i] as number) - (expected[i] as number)), `${label}, frame ${i}: ${out[i]} for ${expected[i]}`).toBeLessThanOrEqual(tolerance)
  }
}

/** The largest step from one frame to the next. */
const largestStep = (out: readonly number[]): number => {
  let largest = 0
  for (let i = 1; i < out.length; i++) largest = Math.max(largest, Math.abs((out[i] as number) - (out[i - 1] as number)))
  return largest
}

describe('the Note node’s outputs on a voice', () => {
  it('each output against the voice’s values: the key, the pitch bent by the wheel, the gate, velocity, pressure, bend, CC 74 as slide, the note’s random value, the lane, the age and the frequency', () => {
    const outputs: Record<string, Float32Array> = {}
    for (const fact of ['pitch', 'note', 'gate', 'velocity', 'pressure', 'bend', 'slide', 'random', 'lane', 'age', 'frequency']) {
      const expression = createTrackExpression(2)
      expression.bend = 0.25
      expression.pressure = 0.4
      expression.cc[74] = 0.6
      const instrument = instrumentOf(factPatch(fact), 4, expression)
      instrument.noteOn(61, 0.7)
      outputs[fact] = render(instrument, BLOCK)
    }
    const constant = (value: number) => Array.from({ length: BLOCK }, () => Math.fround(value))
    expect(Array.from(outputs.pitch!)).toEqual(constant(61.5))
    expect(Array.from(outputs.note!)).toEqual(constant(61))
    expect(Array.from(outputs.gate!)).toEqual([0, ...constant(1).slice(1)]) // a new note dips the gate for a frame
    expect(Array.from(outputs.velocity!)).toEqual(constant(0.7))
    expect(Array.from(outputs.pressure!)).toEqual(constant(0.4))
    expect(Array.from(outputs.bend!)).toEqual(constant(0.25))
    expect(Array.from(outputs.slide!)).toEqual(constant(Math.fround(0.6)))
    expect(Array.from(outputs.random!)).toEqual(constant(noteRandom(0, 0)))
    expect(Array.from(outputs.lane!)).toEqual(constant(0))
    expect(Array.from(outputs.age!)).toEqual(Array.from({ length: BLOCK }, (_, i) => Math.fround(i / RATE)))
    // The frequency is the pitch in Hz by the arithmetic the voice always used: a patch on `Note.frequency` hears what it did.
    expect(Array.from(outputs.frequency!)).toEqual(constant(bentFrequency(61, 0.25, 2)))
    expect(Math.fround(bentFrequency(61, 0.25, 2))).toBe(Math.fround(440 * 2 ** ((61.5 - 69) / 12)))
  })

  it('a second note’s random value is drawn from its number, and its age counts from its own start; the first ages on', () => {
    const random = instrumentOf(factPatch('random'), 4)
    const age = instrumentOf(factPatch('age'), 4)
    for (const instrument of [random, age]) {
      instrument.noteOn(60, 1)
      render(instrument, BLOCK)
    }
    expect(render(random, BLOCK)[0]).toBe(Math.fround(noteRandom(0, 0)))
    expect(render(age, BLOCK)[0]).toBe(Math.fround(BLOCK / RATE))
    for (const instrument of [random, age]) instrument.noteOn(64, 1)
    // Two voices sound: the output is the sum of both.
    expect(render(random, BLOCK)[0]).toBe(Math.fround(Math.fround(noteRandom(0, 0)) + Math.fround(noteRandom(1, 0))))
    expect(render(age, BLOCK)[5]).toBe(Math.fround(Math.fround((2 * BLOCK + 5) / RATE) + Math.fround(5 / RATE)))
  })
})

describe('the facts that ramp over a block’s length (decision 14)', () => {
  for (const piece of [128, 100, 7]) {
    it(`a bend moving at every render and a glide in mono move the pitch on carried ramps, the glide's over the frames it moves (I4a decision 15) and the bend's over 128, no step larger than their slopes (renders of ${piece} frames)`, () => {
      const expression = createTrackExpression(2)
      const instrument = instrumentOf(factPatch('pitch'), 4, expression, { mode: 'mono', glide: { mode: 'always', time: 0.05 } })
      const rate = 12 / (0.05 * RATE)
      // The pitch is two ramps (`dsp/voice-facts.ts`): the unbent pitch's, over the glide's frames while it moves, and the bend's,
      // over 128 frames, times the wheel's range of 2.
      const pitch = new Ramp(60)
      const bend = new Ramp(0)
      const out: number[] = []
      const expected: number[] = []
      let glided = 60
      let slope = 0
      let k = 0
      const step = (gliding: boolean) => {
        expression.bend = 0.3 * Math.sin(0.7 * k++)
        const length = gliding ? glideLength(glided, 72, rate, piece) : BLOCK
        if (gliding) glided = Math.min(72, glided + rate * piece)
        const bends = bend.render(expression.bend, piece)
        const unbent = pitch.render(glided, piece, length)
        expected.push(...unbent.map((value, i) => value + (bends[i] as number) * 2))
        slope = Math.max(slope, pitch.slope + 2 * bend.slope)
        out.push(...render(instrument, piece))
      }
      instrument.noteOn(60, 1)
      for (let r = 0; r < Math.ceil(1000 / piece); r++) step(false)
      // A mono retrigger that glides from 60: the pitch keeps its ramp and takes the new target from where it is (no reset).
      instrument.noteOn(72, 1)
      step(true)
      for (let r = 0; r < Math.ceil(3000 / piece); r++) step(true)
      expect(glided).toBe(72) // the glide arrived inside the window
      expectFrames(out, expected, `${piece} frames`)
      expect(largestStep(out)).toBeLessThanOrEqual(slope + 2 * ulp(80))
    })
  }

  for (const piece of [128, 100, 7]) {
    it(`the wheel, pressure and CC 74 ramp over 128 frames from where they are and hold still where they did not move (renders of ${piece} frames)`, () => {
      for (const [fact, set] of [
        ['bend', (expression: TrackExpression, value: number) => { expression.bend = value }],
        ['pressure', (expression: TrackExpression, value: number) => { expression.pressure = (value + 1) / 2 }],
        ['slide', (expression: TrackExpression, value: number) => { expression.cc[74] = (value + 1) / 2 }],
      ] as const) {
        const expression = createTrackExpression(2)
        const instrument = instrumentOf(factPatch(fact), 4, expression)
        set(expression, 0)
        instrument.noteOn(60, 1)
        const value = () => (fact === 'bend' ? expression.bend : fact === 'pressure' ? expression.pressure : (expression.cc[74] as number))
        const ramp = new Ramp(value())
        const out: number[] = []
        const expected: number[] = []
        for (let k = 0; k < Math.ceil(1500 / piece); k++) {
          // Changes in two renders of three, then a stretch of 300 frames that holds still: the fact arrives and is a constant.
          if (k % 3 !== 2) set(expression, Math.sin(0.4 * k) * 0.8)
          expected.push(...ramp.render(value(), piece))
          out.push(...render(instrument, piece))
        }
        expectFrames(out, expected, `${fact}, ${piece} frames`)
        const still: number[] = []
        for (let done = 0; done < 300; done += piece) still.push(...render(instrument, Math.min(piece, 300 - done)))
        expect(new Set(still.slice(128)).size, `${fact} still`).toBe(1)
        expect(still[still.length - 1]).toBe(Math.fround(value()))
      }
    })
  }

  it('a held voice’s bend and pitch are the same whatever the engine splits its renders at (another track’s events): 1, 7 and 100 frames into each block', () => {
    const play = (split: number) => {
      const bend = createTrackExpression(2)
      const pitch = createTrackExpression(2)
      const instruments = [instrumentOf(factPatch('bend'), 4, bend), instrumentOf(factPatch('pitch'), 4, pitch)]
      for (const instrument of instruments) instrument.noteOn(60, 1)
      const out: number[][] = [[], []]
      for (let block = 0; block < 12; block++) {
        // The wheel moves between blocks, as a keyboard's commands reach the engine.
        bend.bend = pitch.bend = block % 4 === 3 ? bend.bend : 0.5 * Math.sin(block)
        instruments.forEach((instrument, at) => {
          for (const frames of split === 0 ? [BLOCK] : [split, BLOCK - split]) out[at]!.push(...render(instrument, frames))
        })
      }
      return out
    }
    const whole = play(0)
    for (const split of [1, 7, 100]) expect(play(split), `split at ${split}`).toEqual(whole)
    // And the wheel does move inside a block: the test is not of constants.
    expect(new Set(whole[0]!.slice(BLOCK, 2 * BLOCK)).size).toBe(BLOCK)
  })

  it('a note’s facts are its own at its first render with frames, a render of 0 frames before it or not', () => {
    const expression = createTrackExpression(2)
    const instrument = instrumentOf(factPatch('bend'), 4, expression)
    instrument.noteOn(60, 1)
    render(instrument, 0)
    expression.bend = 0.5
    // The note starts at the wheel where it is when the note first renders: no ramp from where it was at the empty render.
    expect(render(instrument, BLOCK)[0]).toBe(0.5)
  })

  it('without frames the facts are left as they are: a render of 0 frames does not move a ramp’s start', () => {
    const expression = createTrackExpression(2)
    const instrument = instrumentOf(factPatch('bend'), 4, expression)
    instrument.noteOn(60, 1)
    render(instrument, BLOCK)
    expression.bend = 0.5
    render(instrument, 0)
    const out = render(instrument, BLOCK)
    expect(out[0]).toBe(Math.fround(0.5 / BLOCK))
    expect(out[BLOCK - 1]).toBe(0.5)
  })

  it('a legato change with the wheel moving steps the pitch by the keys alone; the bend, and the bend in the pitch, go on along their ramps', () => {
    for (const offset of [0, 50]) {
      const bendOut = createTrackExpression(2)
      const pitchOut = createTrackExpression(2)
      const bendInstrument = instrumentOf(factPatch('bend'), 4, bendOut, { mode: 'legato' })
      const pitchInstrument = instrumentOf(factPatch('pitch'), 4, pitchOut, { mode: 'legato' })
      const all = [bendInstrument, pitchInstrument]
      for (const instrument of all) instrument.noteOn(60, 0.5)
      const bend = new Ramp(0)
      const bends: number[] = []
      const pitches: number[] = []
      const expectedBends: number[] = []
      const expectedPitches: number[] = []
      let key = 60
      const renderPart = (frames: number) => {
        // The pitch is the key and the bend's own ramp times the wheel's range of 2 (`dsp/voice-facts.ts`).
        const ramp = bend.render(bendOut.bend, frames)
        expectedBends.push(...ramp)
        expectedPitches.push(...ramp.map((value) => key + value * 2))
        bends.push(...render(bendInstrument, frames))
        pitches.push(...render(pitchInstrument, frames))
      }
      for (let block = 0; block < 8; block++) {
        bendOut.bend = pitchOut.bend = 0.4 * Math.sin(0.9 * block)
        if (block === 5) {
          if (offset > 0) renderPart(offset)
          for (const instrument of all) instrument.noteOn(67, 1) // 60 still held: a legato change
          key = 67
          const changeAt = pitches.length
          renderPart(BLOCK - offset)
          // The step at the change is the keys' 7 semitones and a frame of the bend's ramp.
          const jump = (pitches[changeAt] as number) - (pitches[changeAt - 1] as number)
          expect(Math.abs(jump - 7), `offset ${offset}`).toBeLessThanOrEqual(bend.slope * 2 + 2 * ulp(70))
          continue
        }
        renderPart(BLOCK)
      }
      expectFrames(bends, expectedBends, `bend, offset ${offset}`)
      expectFrames(pitches, expectedPitches, `pitch, offset ${offset}`)
      // The bend never steps, the change included.
      expect(largestStep(bends)).toBeLessThanOrEqual(0.8 / BLOCK + 2 * ulp(1))
    }
  })

  it('a mono retrigger in the middle of a glide does not step the pitch, wherever in a block it comes and however the renders are split', () => {
    // Glide 0.05 s (24 semitones over 2400 frames: 0.01 a frame), 48 to 72, then 60 while 72's glide is on its way: the new note
    // glides on from where the last one's glide is, so the pitch's step at the new note is no larger than the steps around it.
    for (const [offset, piece] of [[1, BLOCK], [64, BLOCK], [127, BLOCK], [0, 1], [64, 64]] as const) {
      const instrument = instrumentOf(factPatch('pitch'), 4, createTrackExpression(2), { mode: 'mono', glide: { mode: 'always', time: 0.05 } })
      const out: number[] = []
      const renderFor = (frames: number) => {
        for (let done = 0; done < frames; done += piece) out.push(...render(instrument, Math.min(piece, frames - done)))
      }
      instrument.noteOn(48, 1)
      renderFor(BLOCK)
      instrument.noteOn(72, 1)
      renderFor(8 * BLOCK + offset)
      const at = out.length
      instrument.noteOn(60, 1)
      renderFor(21 * BLOCK) // the glide's 0.05 s and a block
      const around = out.slice(at - BLOCK, at)
      const step = Math.abs((out[at] as number) - (out[at - 1] as number))
      expect(step, `retriggered ${offset} frames into a block, renders of ${piece}`).toBeLessThanOrEqual(largestStep(around) + 2 * ulp(72))
      // 72's glide had come up to between 58 and 60: the new note glides on to 60 and arrives.
      expect(out[at] as number).toBeLessThan(59.7)
      expect(out[out.length - 1]).toBe(60)
    }
  })

  /**
   * The glides and the pitch's carried ramp of a mono or legato voice under renders of `piece` frames, worked out again here
   * (`glide.ts`, `dsp/voice-facts.ts`): `play(key)` starts a gliding note from where the glide is (the run's first note does not
   * glide), the pitch's ramp going on (a carried start: it never resets), and `render(frames)` moves the glide on and the ramp
   * to where the glide is at the render's end, over the frames the glide moves in it (I4a decision 15).
   */
  const gliding = (time: number, first: number, piece: number) => {
    const glide = { now: first, target: first, rate: 0 }
    const pitch = new Ramp(first)
    const expected: number[] = []
    return {
      expected,
      play: (key: number) => {
        glide.rate = Math.abs(key - glide.now) / (time * RATE)
        glide.target = key
      },
      render: (frames: number) => {
        for (let done = 0; done < frames; done += piece) {
          const length = Math.min(piece, frames - done)
          const ramp = glideLength(glide.now, glide.target, glide.rate, length)
          if (glide.now !== glide.target) {
            const next = glide.now < glide.target ? glide.now + glide.rate * length : glide.now - glide.rate * length
            glide.now = glide.now < glide.target ? Math.min(next, glide.target) : Math.max(next, glide.target)
          }
          expected.push(...pitch.render(glide.now, length, ramp))
        }
      },
    }
  }

  it('a mono retrigger in the middle of a glide follows the carried ramp frame by frame, within a float32 step or two, wherever it comes and however the renders are split', () => {
    // The test above bounds the step at the retrigger; this holds every frame to the model, so a ramp reset there (a step of the
    // glide's rate times the ramp's frames left, up to 1.27 semitones) misses by thousands of float32 steps, not a few dozen.
    for (const [offset, piece] of [[1, BLOCK], [64, BLOCK], [127, BLOCK], [0, 1], [64, 64]] as const) {
      const instrument = instrumentOf(factPatch('pitch'), 4, createTrackExpression(2), { mode: 'mono', glide: { mode: 'always', time: 0.05 } })
      const model = gliding(0.05, 48, piece)
      const out: number[] = []
      const renderFor = (frames: number) => {
        for (let done = 0; done < frames; done += piece) out.push(...render(instrument, Math.min(piece, frames - done)))
        model.render(frames)
      }
      instrument.noteOn(48, 1)
      renderFor(BLOCK)
      instrument.noteOn(72, 1)
      model.play(72)
      renderFor(8 * BLOCK + offset)
      instrument.noteOn(60, 1)
      model.play(60)
      renderFor(21 * BLOCK)
      expectFrames(out, model.expected, `retriggered ${offset} frames into a block, renders of ${piece}`)
    }
  })

  it('a legato change in the middle of a glide does not step the pitch either: it follows the carried ramp, the keys held', () => {
    for (const [offset, piece] of [[1, BLOCK], [64, BLOCK], [127, BLOCK], [0, 1], [64, 64]] as const) {
      const instrument = instrumentOf(factPatch('pitch'), 4, createTrackExpression(2), { mode: 'legato', glide: { mode: 'legato', time: 0.05 } })
      const model = gliding(0.05, 48, piece)
      const out: number[] = []
      const renderFor = (frames: number) => {
        for (let done = 0; done < frames; done += piece) out.push(...render(instrument, Math.min(piece, frames - done)))
        model.render(frames)
      }
      // 48 held, then 72 while it is held (a legato change, which glides), then 60 while both are held, on 72's way up.
      instrument.noteOn(48, 1)
      renderFor(BLOCK)
      instrument.noteOn(72, 1)
      model.play(72)
      renderFor(8 * BLOCK + offset)
      const at = out.length
      instrument.noteOn(60, 1)
      model.play(60)
      renderFor(21 * BLOCK)
      const around = out.slice(at - BLOCK, at)
      const step = Math.abs((out[at] as number) - (out[at - 1] as number))
      expect(step, `changed ${offset} frames into a block, renders of ${piece}`).toBeLessThanOrEqual(largestStep(around) + 2 * ulp(72))
      expectFrames(out, model.expected, `changed ${offset} frames into a block, renders of ${piece}`)
      expect(out[out.length - 1]).toBe(60)
    }
  })

  it('a mono retrigger of the same key soon after its glide arrived does not step the pitch, which arrived with the glide', () => {
    // Under renders of 1 or 64 frames the pitch trailed the glide by up to 128 frames before I4a, up to 1.26 semitones short when the
    // glide reached 72; now it ramps over the frames the glide moves in each render (decision 15) and is at 72 when the glide is. The
    // same key again, 20 frames later, glides nowhere (its rate is 0 at no distance), and the pitch stays there.
    for (const piece of [1, 64]) {
      const instrument = instrumentOf(factPatch('pitch'), 4, createTrackExpression(2), { mode: 'mono', glide: { mode: 'always', time: 0.05 } })
      const model = gliding(0.05, 48, piece)
      const out: number[] = []
      const renderFor = (frames: number) => {
        for (let done = 0; done < frames; done += piece) out.push(...render(instrument, Math.min(piece, frames - done)))
        model.render(frames)
      }
      instrument.noteOn(48, 1)
      renderFor(BLOCK)
      instrument.noteOn(72, 1)
      model.play(72)
      // The glide's 2400 frames, and 20 more: the glide has arrived, and the pitch with it.
      renderFor(2400 + 20)
      const at = out.length
      expect(out[at - 1], `renders of ${piece}: the pitch arrived with the glide`).toBe(72)
      instrument.noteOn(72, 1)
      model.play(72)
      renderFor(4 * BLOCK)
      const step = Math.abs((out[at] as number) - (out[at - 1] as number))
      expect(step, `renders of ${piece}`).toBeLessThanOrEqual(largestStep(out.slice(at - BLOCK, at)) + 2 * ulp(72))
      expectFrames(out, model.expected, `renders of ${piece}`)
      expect(out[out.length - 1]).toBe(72)
    }
  })

  it('a second start before any render keeps what the first carried: a mono retrigger and another note on the same frame ramp the velocity from the sounding note’s', () => {
    const instrument = instrumentOf(factPatch('velocity'), 1, createTrackExpression(2), { mode: 'mono' })
    instrument.noteOn(60, 0.1)
    render(instrument, BLOCK)
    instrument.noteOn(62, 1)
    instrument.noteOn(64, 0.5)
    expect(render(instrument, BLOCK)[0]).toBe(Math.fround(0.1 + 0.4 / BLOCK))
  })

  it('a legato change before a fresh voice has rendered keeps the note’s own values: the phrase’s velocity from its first frame', () => {
    const instrument = instrumentOf(factPatch('velocity'), 1, createTrackExpression(2), { mode: 'legato' })
    instrument.noteOn(60, 0.7)
    instrument.noteOn(64, 1) // 60 still held: a legato change, before any render
    expect(render(instrument, BLOCK)[0]).toBe(Math.fround(0.7))
  })

  it('a legato change steps the pitch to the new key (no glide set) and keeps the velocity, the number and the age; mono restarts the age and draws a new random value', () => {
    for (const mode of ['legato', 'mono'] as const) {
      const pitch = instrumentOf(factPatch('pitch'), 4, createTrackExpression(2), { mode })
      const age = instrumentOf(factPatch('age'), 4, createTrackExpression(2), { mode })
      const random = instrumentOf(factPatch('random'), 4, createTrackExpression(2), { mode })
      const velocity = instrumentOf(factPatch('velocity'), 4, createTrackExpression(2), { mode })
      const all = [pitch, age, random, velocity]
      for (const instrument of all) instrument.noteOn(60, 0.5)
      for (const instrument of all) render(instrument, BLOCK)
      for (const instrument of all) instrument.noteOn(67, 1)
      expect(Array.from(render(pitch, BLOCK))).toEqual(Array.from({ length: BLOCK }, () => 67))
      expect(render(age, BLOCK)[0]).toBe(mode === 'legato' ? Math.fround(BLOCK / RATE) : 0)
      expect(render(random, BLOCK)[0]).toBe(Math.fround(noteRandom(mode === 'legato' ? 0 : 1, 0)))
      const velocities = render(velocity, BLOCK)
      if (mode === 'legato') expect(new Set(velocities)).toEqual(new Set([0.5]))
      else expect([velocities[0], velocities[1], velocities[BLOCK - 1]]).toEqual([Math.fround(0.5 + 0.5 / BLOCK), Math.fround(0.5 + 1 / BLOCK), 1])
    }
  })
})

/** A sine at the note's frequency through a gain the velocity drives: the velocity on a gain, as step 2's review measured it. */
const velocityGainPatch = (): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'note.velocity>g.cv', 'g.out>out.in'],
  )

/** The largest second difference |x[i+1] − 2x[i] + x[i−1]| over frames `from` to `to`. */
const largestSecondDifference = (x: Float32Array, from: number, to: number): number => {
  let largest = 0
  for (let i = Math.max(1, from); i < Math.min(x.length - 1, to); i++) largest = Math.max(largest, Math.abs((x[i + 1] as number) - 2 * (x[i] as number) + (x[i - 1] as number)))
  return largest
}

const dbfs = (value: number): number => 20 * Math.log10(value)

describe('a mono retrigger to another velocity', () => {
  /** A 110 Hz sine at velocity 0.1, then the same key again at 1 (a mono retrigger: the oscillator runs on) `offset` frames into a block; the output and where the retrigger came. */
  const retrigger = (offset: number) => {
    const instrument = instrumentOf(velocityGainPatch(), 1, createTrackExpression(2), { mode: 'mono' })
    const at = 20 * BLOCK + offset
    const out = new Float32Array(at + 4 * BLOCK)
    instrument.noteOn(45, 0.1)
    let done = 0
    for (; done + BLOCK <= 20 * BLOCK; done += BLOCK) out.set(render(instrument, BLOCK), done)
    if (offset > 0) {
      out.set(render(instrument, offset), done)
      done += offset
    }
    instrument.noteOn(45, 1)
    // The engine renders the rest of the block, then whole blocks.
    out.set(render(instrument, BLOCK - offset), done)
    for (done += BLOCK - offset; done < out.length; done += BLOCK) out.set(render(instrument, Math.min(BLOCK, out.length - done)), done)
    return { out, at }
  }

  it('ramps the velocity on a gain over 128 frames wherever in a block the retrigger comes: the corner stays at its level for a retrigger at the block’s start, where a step reached −15 dBFS', () => {
    // |Δ²(v·s)| ≤ |Δ²v|·|s| + 2|Δv|·|Δs| + |v|·|Δ²s|: the ramp's corners (its slope, 0.9 / 128), the ramp against the sine's own
    // movement, and the sine's curvature (−74 dBFS at full level).
    const w = (2 * Math.PI * 110) / RATE
    const slope = 0.9 / BLOCK
    const bound = slope + 2 * slope * w + w * w
    for (const offset of [0, 64, 120, 126, 127]) {
      const { out, at } = retrigger(offset)
      const corner = largestSecondDifference(out, at - BLOCK, at + 2 * BLOCK)
      expect(corner, `retriggered ${offset} frames into a block: ${dbfs(corner).toFixed(1)} dBFS`).toBeLessThanOrEqual(bound * 1.01)
      expect(dbfs(corner)).toBeLessThan(-40)
      // It did reach the new velocity: 128 frames on, the sine is at full level.
      let peak = 0
      for (let i = at + BLOCK; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i] as number))
      expect(peak).toBeGreaterThan(0.95)
    }
  })

  it('something sampling the velocity as the gate rises reads about the sounding note’s: 0.114 for 0.1 to 1 (the docs say so)', () => {
    const instrument = instrumentOf(factPatch('velocity'), 1, createTrackExpression(2), { mode: 'mono' })
    instrument.noteOn(45, 0.1)
    render(instrument, BLOCK)
    instrument.noteOn(45, 1)
    // The gate dips at frame 0 and rises at frame 1.
    expect(render(instrument, BLOCK)[1]).toBeCloseTo(0.1 + (0.9 * 2) / BLOCK, 6)
  })
})

describe('a note’s random value', () => {
  /** The gate keeps each voice sounding; the random value into an indicator (the newest voice's: the note just started). */
  const randomPatch = (): Patch =>
    noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }, { id: 'show', type: 'display' }], ['note.gate>out.in', 'note.random>show.in'])

  /** Each note's random value as its first block shows it, and the slot each note took. */
  const play = (voices: number) => {
    const instrument = instrumentOf(randomPatch(), voices)
    const values: number[] = []
    const slots: number[] = []
    for (let n = 0; n < 16; n++) {
      instrument.noteOn(48 + ((n * 5) % 24), 1)
      render(instrument, BLOCK)
      values.push(instrument.readouts().show!)
      const newest = instrument.voiceNotes().find(({ number, fading }) => number === n && !fading)
      slots.push(newest?.slot ?? -1)
    }
    return { values, slots }
  }

  it('is the same for the same notes with 8 and with 32 voices, though the notes land on other voices', () => {
    const eight = play(8)
    const many = play(32)
    expect(eight.values).toEqual(many.values)
    expect(eight.values).toEqual(Array.from({ length: 16 }, (_, n) => Math.fround(noteRandom(n, 0))))
    // The allocation differs (8 voices steal from the ninth note on), so a value drawn from the slot would differ too.
    expect(eight.slots).not.toEqual(many.slots)
  })
})
