import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { equalTemperamentTable, tuningDataOf, tuningTableOf } from '../../tuning'
import { probeOf } from '../probe'
import { requireNodeDefinition } from '../registry'

const SAMPLE_RATE = 48000

const JUST = `!\n5-limit just intonation\n 12\n 16/15\n 9/8\n 6/5\n 5/4\n 4/3\n 45/32\n 3/2\n 8/5\n 5/3\n 9/5\n 15/8\n 2/1\n`
/** Seven notes on the white keys of a 12-key mapping: key 61 and the other black keys play nothing. */
const WHITE = `12\n0\n127\n60\n69\n440\n12\n0\nx\n2\nx\n4\n5\nx\n7\nx\n9\nx\n11\n`

const bankOf = (files: Record<string, { scl: string; kbm?: string }>): SampleBank => {
  const bank = new SampleBank()
  for (const [id, file] of Object.entries(files)) {
    const table = tuningTableOf(file)
    if (!table.ok) throw new Error(table.error)
    bank.setTuning(id, tuningDataOf(table.value))
  }
  return bank
}

/** Renders `values` through a Tuning node of `mode`, pointed at `tuningId`, in the bank's world. */
const render = (values: number[], mode: 'keys' | 'snap', tuningId: string | null, bank: SampleBank = bankOf({ just: { scl: JUST }, white: { scl: JUST, kbm: WHITE } })): Float32Array => {
  const node = probeOf(requireNodeDefinition('tuning'), SAMPLE_RATE)
  node.setTuning(tuningId)
  node.set('mode', mode === 'keys' ? 0 : 1)
  const out = new Float32Array(values.length)
  node.process({ frames: values.length, sampleRate: SAMPLE_RATE, samples: bank }, [Float32Array.from(values)], [out])
  return out
}

describe('the Tuning node', () => {
  const just = tuningTableOf({ scl: JUST })
  if (!just.ok) throw new Error(just.error)
  const table = just.value

  it('in keys mode looks a key up in the file: each whole key is the table\'s pitch', () => {
    const keys = [0, 36, 60, 61, 64, 67, 69, 72, 127]
    const out = render(keys, 'keys', 'just')
    keys.forEach((key, index) => expect(out[index]).toBe(Math.fround(table[key] as number)))
  })

  it('in keys mode runs between two keys along the line between their pitches, and past the ends by the excess', () => {
    const out = render([60.5, 64.25, -2, 129.5], 'keys', 'just')
    expect(out[0]).toBeCloseTo(((table[60] as number) + (table[61] as number)) / 2, 5)
    expect(out[1]).toBeCloseTo((table[64] as number) + 0.25 * ((table[65] as number) - (table[64] as number)), 5)
    expect(out[2]).toBeCloseTo((table[0] as number) - 2, 5)
    expect(out[3]).toBeCloseTo((table[127] as number) + 2.5, 5)
  })

  it('in keys mode follows the line between the nearest mapped keys through a key the file leaves out', () => {
    const white = bankOf({ white: { scl: JUST, kbm: WHITE } }).tunings?.get('white')
    const out = render([60, 61, 62, 60.5, 61.5], 'keys', 'white')
    const t = white?.table as Float64Array
    expect(t[61]).toBeNaN()
    expect(out[0]).toBe(Math.fround(t[60] as number))
    expect(out[1]).toBeCloseTo(((t[60] as number) + (t[62] as number)) / 2, 5)
    expect(out[2]).toBe(Math.fround(t[62] as number))
    // Between key 60 and the hole at 61, a quarter of the way along the line 60 to 62.
    expect(out[3]).toBeCloseTo((t[60] as number) + 0.25 * ((t[62] as number) - (t[60] as number)), 5)
    expect(out[4]).toBeCloseTo((t[60] as number) + 0.75 * ((t[62] as number) - (t[60] as number)), 5)
    // A sweep is monotonic over every hole of a monotonic table: no jump to the key's own 12-TET number.
    const sweep = render(Array.from({ length: 129 }, (_, index) => 40 + index * 0.1), 'keys', 'white')
    for (let index = 1; index < sweep.length; index++) expect(sweep[index] as number).toBeGreaterThanOrEqual(sweep[index - 1] as number)
  })

  it('continues a semitone a key below the first mapped key and above the last', () => {
    const data = tuningDataOf(Float64Array.from({ length: 128 }, (_, key) => (key >= 50 && key <= 70 ? key * 0.5 + 10 : Number.NaN)))
    expect(data.keys[49]).toBe((data.table[50] as number) - 1)
    expect(data.keys[0]).toBe((data.table[50] as number) - 50)
    expect(data.keys[71]).toBe((data.table[70] as number) + 1)
    expect(data.keys[127]).toBe((data.table[70] as number) + 57)
  })

  it('is 12-TET at 440 Hz with no file, a file the project does not hold, or a bank with no files', () => {
    const values = [0, 12.5, 60, 69.25, 127]
    for (const tuningId of [null, 'gone']) {
      expect(Array.from(render(values, 'keys', tuningId))).toEqual(values.map(Math.fround))
    }
    expect(Array.from(render(values, 'keys', 'just', new SampleBank()))).toEqual(values.map(Math.fround))
    // And snap, with no file, is the nearest key.
    // The last step is 135, the oscillator's range, not key 127.
    expect(Array.from(render([59.4, 59.6, 60.5, -3, 130, 140], 'snap', null))).toEqual([59, 60, 60, 0, 130, 135])
  })

  it('in snap mode moves a pitch to the nearest step of the table, the lower of two equally near, the end step past the ends', () => {
    const steps = [table[60] as number, table[61] as number, table[62] as number]
    const middle = (steps[0] as number + (steps[1] as number)) / 2
    const out = render([59.99, (steps[0] as number) + 0.0001, middle - 0.001, middle + 0.001, (steps[2] as number) - 0.001, -50, 500], 'snap', 'just')
    expect(out[0]).toBe(Math.fround(steps[0] as number))
    expect(out[1]).toBe(Math.fround(steps[0] as number))
    expect(out[2]).toBe(Math.fround(steps[0] as number))
    expect(out[3]).toBe(Math.fround(steps[1] as number))
    expect(out[4]).toBe(Math.fround(steps[2] as number))
    expect(out[5]).toBe(Math.fround(table[0] as number))
    expect(out[6]).toBe(Math.fround(table[127] as number))
  })

  it('in snap mode holds the steps of a file that leaves keys out: only the keys it plays', () => {
    const white = bankOf({ white: { scl: JUST, kbm: WHITE } }).tunings?.get('white')
    const out = render([60.9, 61, 61.1, 62.5], 'snap', 'white')
    const steps = Array.from(white?.steps ?? []).map(Math.fround)
    for (const pitch of out) expect(steps).toContain(pitch)
    // Each is the nearest step to its input, by brute force.
    const inputs = [60.9, 61, 61.1, 62.5]
    inputs.forEach((x, index) => {
      const nearest = Array.from(white?.steps ?? []).reduce((best, step) => (Math.abs(step - x) < Math.abs(best - x) ? step : best))
      expect(out[index]).toBe(Math.fround(nearest))
    })
  })

  it('reads the file again every block: a changed file is heard at once, a removed one is 12-TET', () => {
    const bank = bankOf({ f: { scl: JUST } })
    const node = probeOf(requireNodeDefinition('tuning'), SAMPLE_RATE)
    node.setTuning('f')
    const run = () => {
      const out = new Float32Array(1)
      node.process({ frames: 1, sampleRate: SAMPLE_RATE, samples: bank }, [Float32Array.of(64)], [out])
      return out[0]
    }
    expect(run()).toBe(Math.fround(table[64] as number))
    bank.setTuning('f', tuningDataOf(equalTemperamentTable(432)))
    expect(run()).toBe(Math.fround(64 + 12 * Math.log2(432 / 440)))
    bank.setTuning('f', null)
    expect(run()).toBe(64)
  })

  it('holds the last output through a frame that is not a number, and reset puts that back to 0', () => {
    const node = probeOf(requireNodeDefinition('tuning'), SAMPLE_RATE)
    const bank = bankOf({})
    const out = new Float32Array(3)
    node.process({ frames: 3, sampleRate: SAMPLE_RATE, samples: bank }, [Float32Array.of(50, Number.NaN, Number.POSITIVE_INFINITY)], [out])
    expect(Array.from(out)).toEqual([50, 50, 50])
    node.reset()
    node.process({ frames: 1, sampleRate: SAMPLE_RATE, samples: bank }, [Float32Array.of(Number.NaN)], [out])
    expect(out[0]).toBe(0)
  })

  it('in snap mode with a file that holds no step passes the pitch through, and never reads past the steps', () => {
    const bank = new SampleBank()
    bank.setTuning('e', { table: new Float64Array(128), keys: new Float64Array(128), steps: new Float64Array(0) })
    const out = render([12.5, 70], 'snap', 'e', bank)
    expect(Array.from(out)).toEqual([12.5, 70])
  })

  it('with nothing wired outputs the tuned key 0', () => {
    const node = probeOf(requireNodeDefinition('tuning'), SAMPLE_RATE)
    node.setTuning('just')
    const out = new Float32Array(2).fill(9)
    node.process({ frames: 2, sampleRate: SAMPLE_RATE, samples: bankOf({ just: { scl: JUST } }) }, [null], [out])
    expect(Array.from(out)).toEqual([Math.fround(table[0] as number), Math.fround(table[0] as number)])
  })

  it('declares the typed setting the patcher draws a picker for, and carries pitch in and out', () => {
    const definition = requireNodeDefinition('tuning')
    expect(definition.usesTuning).toBe(true)
    expect(definition.inputs.map((port) => port.carries)).toEqual(['pitch'])
    expect(definition.outputs.map((port) => port.carries)).toEqual(['pitch'])
  })
})
