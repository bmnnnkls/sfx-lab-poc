import { describe, expect, it } from 'vitest'
import { equalTemperamentTable, isMapped, parseKbm, parseScl, scalaTable, tuningDataOf, tuningTableOf, UNMAPPED } from '.'

/*
 * The parser and the table against Scala's published examples, each written from its definition and checked within 1e-9 cent
 * (a pitch is a note number, so a cent is 0.01 of it), and against files that are not tuning files.
 */

const CENT = 0.01
const EXACT = 1e-9

/** 5-limit just intonation, the 12-note ratio set (Scala's `just.scl`: ratios, as published). */
const JUST = `! just.scl
!
5-limit just intonation, 12 notes
 12
!
 16/15
 9/8
 6/5
 5/4
 4/3
 45/32
 3/2
 8/5
 5/3
 9/5
 15/8
 2/1
`
const JUST_RATIOS = [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 9 / 5, 15 / 8, 2]

/** 24-TET, in cents: 50 cents a step, as Scala's `24-tet`/`quarter tone` files list it. */
const TET24 = `! 24-tet.scl
24 tone equal temperament
 24
${Array.from({ length: 24 }, (_, step) => ` ${((step + 1) * 50).toFixed(1)}`).join('\n')}
`

/**
 * Quarter-comma meantone as Scala's `meanquar.scl` has it (C, C#, D, Eb, E, F, F#, G, G#, A, Bb, B): a chain of fifths of 5^(1/4), each
 * note the chain's step folded into the octave. The cents are written to 12 places from the definition.
 */
const FIFTH = (1200 * Math.log2(5)) / 4
const MEANTONE_STEPS = [7, 2, -3, 4, -1, 6, 1, 8, 3, -2, 5]
const meantoneCents = (steps: number): number => (((steps * FIFTH) % 1200) + 1200) % 1200
const MEANTONE = `! meanquar.scl
1/4-comma meantone scale, 12 notes
 12
${MEANTONE_STEPS.map((steps) => ` ${meantoneCents(steps).toFixed(12)}`).join('\n')}
 2/1
`

const table = (scl: string, kbm?: string): Float64Array => {
  const result = tuningTableOf({ scl, ...(kbm !== undefined && { kbm }) })
  if (!result.ok) throw new Error(result.error)
  return result.value
}

/** The distance between two keys' pitches, in cents. */
const centsBetween = (pitches: Float64Array, from: number, to: number): number => ((pitches[to] as number) - (pitches[from] as number)) / CENT

describe('Scala files', () => {
  it('reads 5-limit just intonation within 1e-9 cent of its ratios, from key 60 up and down, key 60 at middle C (the Scala default without a mapping)', () => {
    const pitches = table(JUST)
    // Degree 0 sits on key 60 at 261.6255653 Hz, which is pitch 60.
    expect(pitches[60]).toBeCloseTo(60, 12)
    expect(440 * 2 ** (((pitches[60] as number) - 69) / 12)).toBeCloseTo(261.6255653, 6)
    for (let key = 0; key < 128; key++) {
      const offset = key - 60
      const octave = Math.floor(offset / 12)
      const degree = offset - octave * 12
      const cents = 1200 * (octave + Math.log2(JUST_RATIOS[degree] as number))
      expect(Math.abs(centsBetween(pitches, 60, key) - cents), `key ${key}`).toBeLessThan(EXACT)
    }
    // The ratios themselves: the fifth above C is 3/2, the third 5/4, an octave 2, as frequencies.
    const ratio = (from: number, to: number) => 2 ** (((pitches[to] as number) - (pitches[from] as number)) / 12)
    expect(ratio(60, 67)).toBeCloseTo(3 / 2, 12)
    expect(ratio(60, 64)).toBeCloseTo(5 / 4, 12)
    expect(ratio(60, 72)).toBeCloseTo(2, 12)
    expect(ratio(48, 72)).toBeCloseTo(4, 12)
  })

  it('reads 24-TET in cents within 1e-9 cent: 24 steps to the octave from key 60, 12 keys to half of it', () => {
    const pitches = table(TET24)
    for (let key = 0; key < 128; key++) expect(Math.abs(centsBetween(pitches, 60, key) - (key - 60) * 50), `key ${key}`).toBeLessThan(EXACT)
    expect(Math.abs(centsBetween(pitches, 60, 84) - 1200)).toBeLessThan(EXACT)
  })

  it('reads quarter-comma meantone within 1e-9 cent: a fifth of 5^(1/4), a pure major third, the wolf fifth', () => {
    const pitches = table(MEANTONE)
    expect(Math.abs(centsBetween(pitches, 60, 67) - 1200 * Math.log2(5 ** 0.25))).toBeLessThan(EXACT)
    // The major third is 5/4 exactly, four fifths less two octaves.
    expect(Math.abs(centsBetween(pitches, 60, 64) - 1200 * Math.log2(5 / 4))).toBeLessThan(EXACT)
    for (let key = 0; key < 128; key++) {
      const offset = key - 60
      const octave = Math.floor(offset / 12)
      const degree = offset - octave * 12
      const expected = octave * 1200 + (degree === 0 ? 0 : meantoneCents(MEANTONE_STEPS[degree - 1] as number))
      expect(Math.abs(centsBetween(pitches, 60, key) - expected), `key ${key}`).toBeLessThan(EXACT)
    }
  })

  it('reads a scale of plain cents and whole-number ratios, comments after a pitch, CRLF line ends and a BOM', () => {
    const text = '﻿! comment\r\nA scale\r\n3\r\n 100.0 first step\r\n 3/2 the fifth\r\n 2 octave\r\n'
    const result = parseScl(text)
    expect(result.ok && result.value.cents.map((cents) => cents.toFixed(6))).toEqual(['100.000000', '701.955001', '1200.000000'])
    expect(result.ok && result.value.description).toBe('A scale')
  })

  it('reads an empty description, and negative cents', () => {
    const result = parseScl('\n2\n -50.0\n1200.0\n')
    expect(result.ok && result.value.cents).toEqual([-50, 1200])
  })

  it('refuses files that are not scales, each with a message', () => {
    const refused: Array<[string, string, RegExp]> = [
      ['an empty file', '', /empty/],
      ['only comments', '! a\n! b\n', /empty/],
      ['no count', 'description\n', /no count/],
      ['a count that is not a number', 'd\nmany\n 1/1\n', /count of notes "many"/],
      ['a fractional count', 'd\n2.5\n 3/2\n 2/1\n', /not a whole number/],
      ['a count of 0', 'd\n0\n', /at least one note/],
      ['fewer pitches than the count', 'd\n3\n 3/2\n 2/1\n', /3 notes but holds 2/],
      ['more pitches than the count', 'd\n1\n 3/2\n 2/1\n', /1 notes but holds 2/],
      ['a non-numeric line', 'd\n2\n 3/2\n octave\n', /Line 4: "octave"/],
      ['a ratio of zero', 'd\n2\n 0/1\n 2/1\n', /Line 3.*above 0/],
      ['a negative ratio', 'd\n2\n -3/2\n 2/1\n', /Line 3.*above 0/],
      ['a ratio over zero', 'd\n2\n 3/0\n 2/1\n', /Line 3.*above 0/],
      ['a period of 0 cents', 'd\n1\n 0.0\n', /period.*above 0/],
      ['a count past the limit', 'd\n99999\n 2/1\n', /more than/],
    ]
    for (const [what, text, message] of refused) {
      const result = parseScl(text)
      expect(result.ok, what).toBe(false)
      expect(!result.ok && result.error, what).toMatch(message)
    }
  })
})

/** A `.kbm`: size, first key, last key, middle key, reference key, its frequency, the octave's degree, then the entries. */
const DIATONIC_SCALE = `! seven\nJust diatonic\n 7\n 9/8\n 5/4\n 4/3\n 3/2\n 5/3\n 15/8\n 2/1\n`

const kbm = (...lines: Array<number | string>): string => `! test.kbm\n${lines.join('\n')}\n`

describe('Scala keyboard mappings', () => {
  // A seven-note scale on the white keys of a 12-key mapping: degrees 0 to 6, the octave is degree 7.
  const DIATONIC = `! seven\nJust diatonic\n 7\n 9/8\n 5/4\n 4/3\n 3/2\n 5/3\n 15/8\n 2/1\n`
  const WHITE = kbm(12, 0, 127, 60, 69, 440, 7, 0, 'x', 1, 'x', 2, 3, 'x', 4, 'x', 5, 'x', 6)

  it('puts the scale on the mapped keys, repeating each 12 keys, and leaves the others out', () => {
    const pitches = table(DIATONIC, WHITE)
    const mapped = [0, 2, 4, 5, 7, 9, 11]
    const ratios = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8]
    for (let key = 0; key < 128; key++) {
      const offset = key - 60
      const octave = Math.floor(offset / 12)
      const index = offset - octave * 12
      const slot = mapped.indexOf(index)
      if (slot < 0) {
        expect(pitches[key], `key ${key}`).toBeNaN()
        expect(isMapped(pitches, key)).toBe(false)
      } else {
        const expected = 1200 * (octave + Math.log2(ratios[slot] as number))
        expect(Math.abs(centsBetween(pitches, 60, key) - expected), `key ${key}`).toBeLessThan(EXACT)
        expect(isMapped(pitches, key)).toBe(true)
      }
    }
  })

  it('tunes the reference key to its frequency: key 69, the sixth degree, at 440 Hz here, at 432 Hz below', () => {
    expect(table(DIATONIC, WHITE)[69]).toBeCloseTo(69, 12)
    const pitches = table(DIATONIC, kbm(12, 0, 127, 60, 69, 432, 7, 0, 'x', 1, 'x', 2, 3, 'x', 4, 'x', 5, 'x', 6))
    expect(pitches[69]).toBeCloseTo(69 + 12 * Math.log2(432 / 440), 12)
    // The same shape as before it, every pitch moved by the same amount.
    const plain = table(DIATONIC, WHITE)
    for (const key of [60, 62, 64, 65, 67, 71, 72]) expect((pitches[key] as number) - (plain[key] as number)).toBeCloseTo(12 * Math.log2(432 / 440), 12)
  })

  it('leaves out the keys outside the first and the last', () => {
    const pitches = table(JUST, kbm(0, 48, 72, 60, 60, 261.625565, 12))
    expect(pitches[47]).toBeNaN()
    expect(pitches[73]).toBeNaN()
    expect(pitches[48]).not.toBeNaN()
    expect(pitches[72]).not.toBeNaN()
    expect(pitches[60]).toBeCloseTo(69 + 12 * Math.log2(261.625565 / 440), 12)
    expect(pitches.filter((pitch) => pitch === pitch)).toHaveLength(25)
  })

  it('takes a reference key that is not the middle key, and a size of 0 as the scale in order', () => {
    const pitches = table(TET24, kbm(0, 0, 127, 60, 72, 880, 24))
    // Key 72 is degree 12 of the 24 (an octave over 60 would be 84): 600 cents above 60, tuned to 880 Hz.
    expect(pitches[72]).toBeCloseTo(69 + 12, 12)
    expect(Math.abs(centsBetween(pitches, 60, 72) - 600)).toBeLessThan(EXACT)
  })

  it('refuses malformed mappings, each with a message', () => {
    const refused: Array<[string, string, RegExp]> = [
      ['an empty file', '', /empty/],
      ['a short header', kbm(0, 0, 127), /7 header lines/],
      ['a size that is not a number', kbm('big', 0, 127, 60, 69, 440, 12), /size of the map/],
      ['a first key above the last', kbm(0, 100, 20, 60, 69, 440, 12), /above the last/],
      ['a key past 127', kbm(0, 0, 128, 60, 69, 440, 12), /outside 0 to 127/],
      ['a frequency of 0', kbm(0, 0, 127, 60, 69, 0, 12), /reference frequency/],
      ['an entry that is not a degree', kbm(2, 0, 127, 60, 69, 440, 12, 0, 'q'), /degree "q"/],
    ]
    for (const [what, text, message] of refused) {
      const result = parseKbm(text)
      expect(result.ok, what).toBe(false)
      expect(!result.ok && result.error, what).toMatch(message)
    }
  })

  it('refuses a mapping the scale cannot take: a degree past it, an octave degree past it, a reference key that plays nothing', () => {
    const refusedBy = (map: string) => {
      const result = tuningTableOf({ scl: JUST, kbm: map })
      return result.ok ? '' : result.error
    }
    expect(refusedBy(kbm(2, 0, 127, 60, 69, 440, 12, 0, 13))).toMatch(/degree 13.*12 notes/)
    expect(refusedBy(kbm(1, 0, 127, 60, 60, 440, 13, 0))).toMatch(/octave is degree 13/)
    expect(refusedBy(kbm(2, 0, 127, 60, 61, 440, 12, 0, 'x'))).toMatch(/reference key 61 plays nothing/)
  })

  it('names which file is wrong when a file and its mapping are taken together', () => {
    expect(tuningTableOf({ scl: 'x', kbm: undefined })).toMatchObject({ ok: false, error: expect.stringMatching(/^Scale:/) })
    expect(tuningTableOf({ scl: JUST, kbm: 'x' })).toMatchObject({ ok: false, error: expect.stringMatching(/^Mapping:/) })
  })
})

describe('Scala\'s forms of a mapping, and its defaults', () => {
  it('reads the common linear form 0 / 0 / 127 / 60 / 69 / 440 / 0 as the scale in order, its last degree the period', () => {
    const pitches = table(TET24, kbm(0, 0, 127, 60, 69, 440, 0))
    // Key 69 is degree 9 of the 24, at 440 Hz; the others follow in 50-cent steps.
    expect(pitches[69]).toBeCloseTo(69, 12)
    expect(Math.abs(centsBetween(pitches, 69, 93) - 1200)).toBeLessThan(EXACT)
    expect(Math.abs(centsBetween(pitches, 60, 61) - 50)).toBeLessThan(EXACT)
  })

  it('with a size of 0 walks the scale by its own period whatever octave degree the file names', () => {
    // An octave degree of 3 (4/3) differs from the scale's 7 notes: were it used at size 0, 7 keys would rise 4/3 and not 2.
    const named = table(DIATONIC_SCALE, kbm(0, 0, 127, 60, 69, 440, 3))
    const zero = table(DIATONIC_SCALE, kbm(0, 0, 127, 60, 69, 440, 0))
    expect(named).toEqual(zero)
    // Keys rise: 7 notes an octave, upward.
    expect(Math.abs(centsBetween(named, 60, 67) - 1200)).toBeLessThan(EXACT)
    for (let key = 1; key < 128; key++) expect(named[key] as number).toBeGreaterThan(named[key - 1] as number)
  })

  it('takes an octave degree of 0 as the scale\'s last degree at any size', () => {
    const zero = table(JUST, kbm(12, 0, 127, 60, 69, 440, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11))
    const twelve = table(JUST, kbm(12, 0, 127, 60, 69, 440, 12, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11))
    expect(zero).toEqual(twelve)
  })

  it('reads entries left out at the end as unmapped, and ignores lines past the size', () => {
    const left = table(JUST, kbm(12, 0, 127, 60, 60, 261.625565, 12, 0, 1, 2))
    expect(left[60]).not.toBeNaN()
    expect(left[62]).not.toBeNaN()
    expect(left[63]).toBeNaN()
    expect(left[71]).toBeNaN()
    expect(left[72]).not.toBeNaN()
    const extra = table(JUST, kbm(2, 0, 127, 60, 60, 261.625565, 1, 0, 1, 'whatever', 99))
    expect(extra[60]).not.toBeNaN()
    expect(extra[61]).not.toBeNaN()
    expect(extra[62]).not.toBeNaN()
  })

  it('puts a scale with no mapping on middle C: key 60 is pitch 60 (261.6255653 Hz), and 24-TET is no longer at 339 Hz', () => {
    const pitches = table(TET24)
    expect(pitches[60]).toBeCloseTo(60, 12)
    expect(440 * 2 ** (((pitches[60] as number) - 69) / 12)).toBeCloseTo(261.6255653, 6)
    expect(pitches[61]).toBeCloseTo(60.5, 12)
  })

  it('keeps a scale of 12-TET steps with no mapping as the identity', () => {
    const pitches = table(`!\n12-TET\n 12\n${Array.from({ length: 12 }, (_, step) => `${((step + 1) * 100).toFixed(1)}`).join('\n')}\n`)
    for (let key = 0; key < 128; key++) expect(Math.abs((pitches[key] as number) - key)).toBeLessThan(1e-12)
  })
})

describe('numbers that are not pitches', () => {
  it('refuses a cents line that overflows to infinity, with a message that names the line', () => {
    for (const cents of [`${'9'.repeat(400)}.0`, `-${'9'.repeat(400)}.0`]) {
      const result = parseScl(`d\n2\n 100.0\n ${cents}\n`)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.error).toMatch(/Line 4.*out of range/)
    }
  })

  it('leaves a key unmapped when its pitch is out of -240 to 375 semitones, and keeps the file: the far keys play nothing, the near ones are right', () => {
    const result = tuningTableOf({ scl: 'd\n2\n 700.0\n 1200.0\n' })
    expect(result.ok).toBe(true)
    const pitches = result.ok ? result.value : new Float64Array(0)
    // Middle C is key 60 at pitch 60; 1200 cents an octave of two notes: 2 octaves... keys further than 20 octaves away are out.
    expect(pitches[60]).toBeCloseTo(60, 12)
    expect(Math.abs(centsBetween(pitches, 60, 61) - 700)).toBeLessThan(EXACT)
    expect(Math.abs(centsBetween(pitches, 60, 62) - 1200)).toBeLessThan(EXACT)
    expect(pitches[0]).toBeNaN()
    expect(pitches[127]).toBeNaN()
    for (let key = 0; key < 128; key++) if (pitches[key] === pitches[key]) expect(pitches[key] as number).toBeGreaterThanOrEqual(-240)
    expect(pitches.filter((pitch) => pitch === pitch).length).toBeGreaterThan(10)
    // One note of an octave over 128 keys: the near keys are right, the far ones are left out.
    const octave = tuningTableOf({ scl: 'd\n1\n 2/1\n' })
    expect(octave.ok && octave.value[60]).toBeCloseTo(60, 12)
    expect(octave.ok && octave.value[62]).toBeCloseTo(84, 12)
    expect(octave.ok && octave.value[0]).toBeNaN()
    // A cents value so large that every key but the reference is far away: only the reference plays.
    const wide = tuningTableOf({ scl: `d\n1\n 1${'0'.repeat(300)}.0\n` })
    expect(wide.ok && wide.value.filter((pitch) => pitch === pitch)).toEqual(Float64Array.of(60))
  })

  it('refuses a reference key whose cents overflow, which would read every key as unmapped', () => {
    const scl = `d\n1\n 17976931348623157${'0'.repeat(291)}.0\n`
    expect(parseScl(scl).ok).toBe(true)
    const result = tuningTableOf({ scl, kbm: '!\n1\n127\n127\n0\n127\n440\n1\n0\n' })
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/reference key 127 is out of range/) })
  })

  it('never holds an infinity: an entry is a pitch in range or NaN', () => {
    for (const text of [`d\n1\n ${'9'.repeat(300)}.0\n`, 'd\n1\n 2/1\n', `d\n2\n -${'9'.repeat(300)}.0\n 1200.0\n`]) {
      const result = tuningTableOf({ scl: text })
      if (result.ok) for (const pitch of result.value) expect(pitch !== pitch || (pitch >= -240 && pitch <= 375)).toBe(true)
    }
  })

  it('bounds the reference frequency\'s shift: a mapping\'s frequency is 1 to 20000 Hz, so its shift is within the range', () => {
    expect(parseKbm(kbm(0, 0, 127, 60, 69, 0.5, 12)).ok).toBe(false)
    expect(parseKbm(kbm(0, 0, 127, 60, 69, 1e9, 12)).ok).toBe(false)
    const low = table(JUST, kbm(0, 0, 127, 60, 69, 1, 12))
    expect(low[69]).toBeCloseTo(69 + 12 * Math.log2(1 / 440), 12)
    const result = scalaTable({ description: '', cents: [1200] }, { size: 1, first: 60, last: 60, middle: 60, reference: 60, frequency: 1e-300, octaveDegree: 1, degrees: [0] })
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/out of range/) })
  })
})

describe('12-TET with a reference', () => {
  it('is each key itself at 440 Hz, exactly', () => {
    const pitches = equalTemperamentTable(440)
    for (let key = 0; key < 128; key++) expect(pitches[key]).toBe(key)
    expect(equalTemperamentTable()).toEqual(pitches)
  })

  it('at 432 Hz is the table shifted by 12 log2(432 / 440), and key 69 is then 432 Hz', () => {
    const shift = 12 * Math.log2(432 / 440)
    const pitches = equalTemperamentTable(432)
    for (let key = 0; key < 128; key++) expect(pitches[key]).toBe(key + shift)
    expect(440 * 2 ** (((pitches[69] as number) - 69) / 12)).toBeCloseTo(432, 10)
  })
})

/** Just intonation on the white keys only: 7 of every 12 keys play. */
const WHITE_ONLY = JUST
const WHITE_MAP = kbm(12, 0, 127, 60, 69, 440, 12, 0, 'x', 2, 'x', 4, 5, 'x', 7, 'x', 9, 'x', 11)

describe('the table', () => {
  it('has 128 entries, and a scale with no mapping is 12-TET when its notes are the 12-TET steps', () => {
    const pitches = table(`!\n12-TET\n 12\n${Array.from({ length: 12 }, (_, step) => `${((step + 1) * 100).toFixed(1)}`).join('\n')}\n`)
    expect(pitches).toHaveLength(128)
    for (let key = 0; key < 128; key++) expect(Math.abs((pitches[key] as number) - key)).toBeLessThan(1e-12)
  })

  it('treats a key outside the table, or a fraction, as played as it is', () => {
    const pitches = table(WHITE_ONLY, WHITE_MAP)
    expect(isMapped(pitches, 61)).toBe(false)
    expect(isMapped(pitches, 61.5)).toBe(true)
    expect(isMapped(pitches, -1)).toBe(true)
    expect(isMapped(pitches, 200)).toBe(true)
  })

  it('gives the steps ascending, once each, leaving the keys it leaves out', () => {
    const data = tuningDataOf(table(WHITE_ONLY, WHITE_MAP))
    expect(data.steps.length).toBe(table(WHITE_ONLY, WHITE_MAP).filter((pitch) => pitch === pitch).length)
    expect(data.steps.length).toBeLessThan(128)
    for (let index = 1; index < data.steps.length; index++) expect(data.steps[index] as number).toBeGreaterThan(data.steps[index - 1] as number)
    expect(tuningDataOf(Float64Array.from({ length: 128 }, (_, key) => (key < 4 ? 5 : UNMAPPED))).steps).toEqual(Float64Array.of(5))
  })

  it('is refused when a scale\'s mapping leaves no key playing', () => {
    const result = scalaTable({ description: '', cents: [1200] }, { size: 1, first: 0, last: 127, middle: 60, reference: 69, frequency: 440, octaveDegree: 1, degrees: [-1] })
    expect(result.ok).toBe(false)
  })
})

