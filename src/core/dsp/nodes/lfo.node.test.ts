import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { type NodeProbe, probeOf } from '../probe'
import { SeededRng, createRng, voiceSeed } from '../random'
import { requireNodeDefinition } from '../registry'

/*
 * The LFO of I5 step 8 (the plan's Design, decision 21): `phase`, `fade`, `retrigger` (note, free, one-shot), `seed`, `voices` and
 * the *smooth* shape. Its defaults are the LFO before I5 bit for bit (a hash of the node at 91c5147); block mode is bit for bit with
 * the full render with every new setting in play; a restart goes to Phase; the fade's level at a quarter, a half and the whole of
 * its time; *smooth* steps no further than a sine at its rate and repeats for a seed; voices differ under *differ* and agree under
 * *same*. The engine's side (a chord rendered twice) is in `instrument/voice-seed.test.ts`.
 */

const RATE = 48000
const definition = requireNodeDefinition('lfo')
const samples = new SampleBank()
const index = (id: string): number => definition.params.findIndex((spec) => spec.id === id)
const TEMPOS = [60, 97, 120, 174]

/** Puts `buffer` (or none) on parameter `id` of the probe for its next call. */
const setBuffer = (probe: NodeProbe, id: string, buffer: Float32Array | null): void => {
  ;(probe.frame.buffers as Array<Float32Array | null>)[index(id)] = buffer
}

/**
 * The LFO with only the four parameters it had before I5 step 8 set (shape 0 to 4, rate, sync, depth), over 48 runs of 600 blocks:
 * every shape, synced and not, at 48 and 44.1 kHz, a gate wired with rises in some runs, the rate and the depth under ramps now and
 * then, blocks of 1 to 128 frames, and in a quarter of the runs (no gate, as the executor has it) most blocks in block mode, one
 * frame standing for the block. Every frame of both outputs goes into a SHA-256, so a hash taken from the node at 91c5147 holds the
 * output bit for bit (`docs/dev/verification.md`: a change that must leave a node's output as it was).
 */
const defaultsHash = (): { hash: string; frames: number } => {
  const draw = createRng(0x1f0).next
  const hash = createHash('sha256')
  const out = new Float32Array(MAX_BLOCK_FRAMES)
  const uni = new Float32Array(MAX_BLOCK_FRAMES)
  const gate = new Float32Array(MAX_BLOCK_FRAMES)
  let total = 0
  for (let run = 0; run < 48; run++) {
    const sampleRate = run % 3 === 0 ? 44100 : 48000
    const probe = probeOf(definition, sampleRate)
    const gated = run % 4 === 1 || run % 4 === 2
    const blocky = run % 4 === 3
    const values: Record<string, number> = { shape: run % 5, rate: 0.05 + draw() * 20, sync: Math.floor(run / 5) % 2, depth: 0.2 + draw() * 0.8 }
    for (const [id, value] of Object.entries(values)) probe.set(id, value)
    let held = 0
    for (let b = 0; b < 600; b++) {
      const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
      if (draw() < 0.05) {
        const which = Math.floor(draw() * 4)
        const id = ['shape', 'rate', 'sync', 'depth'][which] as string
        const roll = draw()
        const value = id === 'shape' ? Math.floor(roll * 5) : id === 'sync' ? Math.round(roll) : id === 'rate' ? (roll < 0.05 ? -1 : roll > 0.95 ? 40 : 0.05 + roll * 30) : roll < 0.05 ? 1.5 : roll
        values[id] = value
        probe.set(id, value)
      }
      const tempo = TEMPOS[Math.floor(draw() * TEMPOS.length)] as number
      if (blocky && draw() < 0.7) {
        probe.process({ frames: 1, hop: frames, sampleRate, samples, tempo }, [null], [out.subarray(0, 1), uni.subarray(0, 1)])
        hash.update(new Uint8Array(out.buffer, 0, 4))
        hash.update(new Uint8Array(uni.buffer, 0, 4))
        total += 1
        continue
      }
      const ramped: string[] = []
      if (draw() < 0.2) {
        for (const id of ['rate', 'depth']) {
          if (draw() < 0.5) continue
          const from = values[id] as number
          const to = id === 'rate' ? 0.05 + draw() * 30 : draw()
          setBuffer(probe, id, Float32Array.from({ length: frames }, (_, i) => from + ((to - from) * (i + 1)) / frames))
          ramped.push(id)
        }
      }
      for (let i = 0; i < frames; i++) {
        if (draw() < 1 / 600) held = 1 - held
        gate[i] = held
      }
      probe.process({ frames, sampleRate, samples, tempo }, [gated ? gate.subarray(0, frames) : null], [out.subarray(0, frames), uni.subarray(0, frames)])
      hash.update(new Uint8Array(out.buffer, 0, frames * 4))
      hash.update(new Uint8Array(uni.buffer, 0, frames * 4))
      total += frames
      for (const id of ramped) {
        const buffer = probe.frame.buffers[index(id)] as Float32Array
        values[id] = buffer[frames - 1] as number
        probe.set(id, values[id] as number)
        setBuffer(probe, id, null)
      }
    }
  }
  return { hash: hash.digest('hex'), frames: total }
}

/** Printed with `LFO_TABLE=1`: the figures the step's report quotes. */
const table: string[] = []
afterAll(() => {
  if (process.env.LFO_TABLE) console.log(table.join('\n'))
})

/** A new LFO probe with `values` set: the latched ones (`seed`, `voices`) last, so the start their first call makes takes the rest. */
const lfoWith = (values: Record<string, number>, salt = 0, sampleRate = RATE): NodeProbe => {
  const probe = probeOf(definition, sampleRate, salt)
  const latched = (id: string) => definition.params.find((spec) => spec.id === id)?.latch !== undefined
  for (const [id, value] of Object.entries(values)) if (!latched(id)) probe.set(id, value)
  for (const [id, value] of Object.entries(values)) if (latched(id)) probe.set(id, value)
  return probe
}

/** `frames` frames of both outputs, in blocks of `block`, the gate (or none) wired. */
const renderOf = (probe: NodeProbe, frames: number, gate: Float32Array | null = null, block = 128, tempo = 120): { out: Float32Array; uni: Float32Array } => {
  const out = new Float32Array(frames)
  const uni = new Float32Array(frames)
  for (let at = 0; at < frames; at += block) {
    const length = Math.min(block, frames - at)
    probe.process({ frames: length, sampleRate: RATE, samples, tempo }, [gate === null ? null : gate.subarray(at, at + length)], [out.subarray(at, at + length), uni.subarray(at, at + length)])
  }
  return { out, uni }
}

const render = (values: Record<string, number>, frames: number, gate: Float32Array | null = null, salt = 0) => renderOf(lfoWith(values, salt), frames, gate)

/** A gate that rises at each frame of `rises` and stays high for `high` frames. */
const gateRising = (frames: number, rises: readonly number[], high = 2400): Float32Array => {
  const gate = new Float32Array(frames)
  for (const rise of rises) gate.fill(1, rise, Math.min(frames, rise + high))
  return gate
}

const largestStep = (signal: Float32Array, from = 1, to = signal.length): number => {
  let largest = 0
  for (let i = Math.max(1, from); i < to; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - (signal[i - 1] as number)))
  return largest
}

describe('the LFO (I5 step 8)', () => {
  it('has the Design’s parameters, in its order, ids, ranges and options, the four of before as they were', () => {
    // `active` is the registry's, appended after the definition's own (ADR-0008 rule 1).
    expect(definition.params.filter((spec) => spec.id !== 'active').map((spec) => [spec.id, spec.min, spec.max, spec.default])).toEqual([
      ['shape', 0, 5, 0],
      ['rate', 0.05, 30, 2],
      ['sync', 0, 1, 0],
      ['depth', 0, 1, 1],
      ['phase', 0, 1, 0],
      ['fade', 0, 10, 0],
      ['retrigger', 0, 2, 0],
      ['seed', 0, 9999, 1],
      ['voices', 0, 1, 1],
    ])
    expect(definition.params[index('shape')]?.options).toEqual(['sine', 'triangle', 'saw', 'square', 'random', 'smooth'])
    expect(definition.params[index('retrigger')]?.options).toEqual(['note', 'free', 'one-shot'])
    expect(definition.params[index('voices')]?.options).toEqual(['differ', 'same'])
    // The Random node's seed and voices: latched, never ramped, no socket.
    for (const id of ['seed', 'voices']) expect(definition.params[index(id)], id).toMatchObject({ latch: 'set', smoothMs: 0 })
    expect(definition.params[index('seed')]?.socket).toBe(false)
    expect(definition.inputs.map((port) => port.id)).toEqual(['gate'])
    expect(definition.outputs.map((port) => port.id)).toEqual(['out', 'uni'])
    expect(definition.blockMode).toBe(true)
  })

  it('with the new settings at their defaults is the LFO before I5 bit for bit: a hash of every frame, taken from the node at 91c5147', () => {
    const { hash, frames } = defaultsHash()
    expect(frames).toBe(1_542_296)
    expect(hash).toBe('617ef2c02edf719c62c5c66622efd944c8f4f3a6bb2454eb3413277743a9a85c')
  })

  it('a restart goes to Phase, at every rise, and the node starts there when it is made', () => {
    const frames = 24000
    const rises = [5000, 13001]
    for (const phase of [0, 0.25, 0.6]) {
      const gate = gateRising(frames, rises)
      const saw = render({ shape: 2, rate: 1.3, phase }, frames, gate).out
      const sine = render({ shape: 0, rate: 1.3, phase }, frames, gate).out
      for (const rise of rises) {
        expect(saw[rise], `saw at ${phase}`).toBeCloseTo(2 * phase - 1, 6)
        expect(sine[rise], `sine at ${phase}`).toBeCloseTo(Math.sin(2 * Math.PI * phase), 6)
      }
      expect(saw[0], `saw made at ${phase}`).toBeCloseTo(2 * phase - 1, 6)
    }
    // Phase 1 is a whole cycle: the start of one.
    expect(render({ shape: 2, rate: 1, phase: 1 }, 1).out[0]).toBe(-1)
  })

  describe('retrigger on a gate', () => {
    const frames = 48000
    const gate = gateRising(frames, [10000, 30000])

    it('note restarts the cycle at a rise and changes nothing before it', () => {
      const free = render({ shape: 2, rate: 1.7 }, frames).out
      const note = render({ shape: 2, rate: 1.7, retrigger: 0 }, frames, gate).out
      expect(Array.from(note.subarray(0, 10000))).toEqual(Array.from(free.subarray(0, 10000)))
      expect(note[10000]).toBe(-1)
      expect(note[30000]).toBe(-1)
      expect(free[10000]).not.toBeCloseTo(-1, 2)
    })

    it('free ignores the gate: bit for bit the LFO with no gate wired, the random shapes too', () => {
      for (const shape of [0, 2, 4, 5]) {
        const unwired = render({ shape, rate: 3.1, retrigger: 1 }, frames)
        const gated = render({ shape, rate: 3.1, retrigger: 1 }, frames, gate)
        expect(Array.from(gated.out), `shape ${shape}`).toEqual(Array.from(unwired.out))
        expect(Array.from(gated.uni), `shape ${shape}`).toEqual(Array.from(unwired.uni))
      }
    })

    it('one-shot restarts at a rise, runs one cycle and holds its last frame until the next rise', () => {
      // 2 Hz: a cycle is 24000 frames. The rise at 1000 cuts short the cycle the node's creation began.
      const all = 100000
      const saw = render({ shape: 2, rate: 2, retrigger: 2 }, all, gateRising(all, [1000, 60000])).out
      expect(saw[1000]).toBe(-1)
      // The cycle runs on from the rise without a wrap, then the value holds at its top until the next rise.
      let top = -2
      for (let i = 1001; i < 60000; i++) {
        expect(saw[i]! >= saw[i - 1]!, `frame ${i}`).toBe(true)
        top = Math.max(top, saw[i]!)
      }
      expect(top).toBeGreaterThan(0.9999)
      const held = saw.subarray(25001, 60000)
      expect(held.every((value) => value === top)).toBe(true)
      expect(saw[24900]).toBeLessThan(top)
      expect(saw[60000]).toBe(-1)
      expect(saw[60000 + 12000]).toBeCloseTo(0, 3)
      table.push(`one-shot: the saw holds ${top} from frame ${saw.findIndex((value, i) => i > 1000 && value === top)} (the rise at 1000, a cycle 24000 frames)`)
    })

    it('one-shot before the first rise, and with the gate unwired, runs the cycle its creation starts, then holds; a reset starts another', () => {
      const all = 60000
      for (const wired of [true, false]) {
        const probe = lfoWith({ shape: 0, rate: 2, retrigger: 2, phase: 0.25 })
        const { out } = renderOf(probe, all, wired ? gateRising(all, [50000]) : null)
        // A sine from a quarter: 1, down through -1 and back up towards 1, then held just short of it.
        expect(out[0]).toBe(1)
        expect(Math.min(...out.subarray(0, 24000))).toBeCloseTo(-1, 6)
        const last = out[24001]!
        expect(last).toBeGreaterThan(0.99999)
        expect(out.subarray(24001, wired ? 50000 : all).every((value) => value === last), `wired ${wired}`).toBe(true)
        if (wired) expect(out[50000]).toBe(1)
        probe.reset()
        const again = renderOf(probe, 24000).out
        expect(again[0]).toBe(1)
        expect(Array.from(again.subarray(0, 23000))).toEqual(Array.from(out.subarray(0, 23000)))
      }
    })

    it('one-shot holds from the frame after its cycle’s last, at that last frame’s value, in the full render and in block mode', () => {
      // 23.4375 Hz at 48 kHz moves the phase by 1/2048 a frame exactly, so one-shot's count reaches 1 exactly on the cycle's last
      // frame (2047): the step after it is not taken, and every frame from there holds the saw at 2047/2048. Were the count to stop
      // only past 1, that step would wrap the phase and the saw would hold at -1.
      const rate = 23.4375
      const frames = 4096
      const top = 2 * (2047 / 2048) - 1
      const saw = render({ shape: 2, rate, retrigger: 2 }, frames).out
      expect(saw[2046]).toBe(2 * (2046 / 2048) - 1)
      expect(saw[2047]).toBe(top)
      expect(saw[2048]).toBe(top)
      expect(saw.subarray(2047).every((value) => value === top)).toBe(true)
      // In block mode the step after frame 2047 is the rendered frame's own at hops of 128 (2047 ends the 16th) and one of the hops
      // before it at hops of 100.
      for (const hop of [128, 100]) {
        const probe = lfoWith({ shape: 2, rate, retrigger: 2 })
        const last = new Float32Array(1)
        for (let at = 0; at < frames; at += hop) {
          const length = Math.min(hop, frames - at)
          probe.process({ frames: 1, hop: length, sampleRate: RATE, samples, tempo: 120 }, [null], [last, new Float32Array(1)])
          expect(last[0], `hop ${hop}, frame ${at + length - 1}`).toBe(saw[at + length - 1])
        }
        expect(last[0], `hop ${hop}`).toBe(top)
      }
    })

    it('a switch to one-shot runs a fresh cycle from where it is, though it held before: between blocks, under a buffer and in block mode', () => {
      // 10 Hz: a cycle is 4800 frames. One-shot holds after its first cycle; note runs on for half a cycle; one-shot again.
      const switches = (probe: NodeProbe, block: number, hops: boolean): Float32Array => {
        // In block mode only each block's last frame is written; the rest stay NaN.
        const all = new Float32Array(9600 + 2400 + 9600).fill(Number.NaN)
        let at = 0
        for (const [retrigger, frames] of [[2, 9600], [0, 2400], [2, 9600]] as const) {
          probe.set('retrigger', retrigger)
          for (let end = at + frames; at < end; ) {
            const length = Math.min(block, end - at)
            if (hops) probe.process({ frames: 1, hop: length, sampleRate: RATE, samples, tempo: 120 }, [null], [all.subarray(at + length - 1, at + length), new Float32Array(1)])
            else probe.process({ frames: length, sampleRate: RATE, samples, tempo: 120 }, [null], [all.subarray(at, at + length), new Float32Array(length)])
            at += length
          }
        }
        return all
      }
      const values = { shape: 2, rate: 10, retrigger: 2 }
      const full = switches(lfoWith(values), 128, false)
      const held = full[4801]!
      expect(full.subarray(4801, 9600).every((value) => value === held)).toBe(true)
      // After the second switch: moving (not held at once), a wrap, then held one cycle on, just short of where it set out.
      const last = full.subarray(12000)
      expect(last[1]).not.toBe(last[0])
      expect(last.findIndex((value, i) => i > 0 && value < last[i - 1]!)).toBeGreaterThan(0)
      const end = last[4801]!
      expect(last.subarray(4801).every((value) => value === end)).toBe(true)
      expect(last[4790]).not.toBe(end)
      expect(Math.abs(end - last[0]!)).toBeLessThanOrEqual(4 / 4800)
      // Under a buffer, the same switches at the same frames, read per frame: bit for bit.
      const buffered = lfoWith(values)
      const out = new Float32Array(full.length)
      for (let at = 0; at < full.length; at += 120) {
        setBuffer(buffered, 'retrigger', Float32Array.from({ length: 120 }, (_, i) => (at + i >= 9600 && at + i < 12000 ? 0 : 2)))
        buffered.process({ frames: 120, sampleRate: RATE, samples, tempo: 120 }, [null], [out.subarray(at, at + 120), new Float32Array(120)])
      }
      expect(Array.from(out)).toEqual(Array.from(full))
      // Block mode: each rendered frame is the full render's last of its block.
      for (const block of [128, 100]) {
        const reference = switches(lfoWith(values), block, false)
        const hopped = switches(lfoWith(values), block, true)
        let compared = 0
        for (let at = 0; at < full.length; at++) {
          if (Number.isNaN(hopped[at])) continue
          expect(hopped[at], `blocks of ${block}, frame ${at}`).toBe(reference[at])
          compared++
        }
        expect(compared, `blocks of ${block}`).toBeGreaterThan(160)
      }
    })

    it('one-shot holds a random shape at its cycle’s value, and smooth at its last frame', () => {
      const all = 48000
      const random = render({ shape: 4, rate: 4, retrigger: 2 }, all).out
      // The value drawn at the start holds through the cycle and after it: no draw at the cycle's end.
      expect(random.every((value) => value === random[0])).toBe(true)
      expect(random[0]).toBe(Math.fround(new SeededRng(1).next() * 2 - 1))
      const smooth = render({ shape: 5, rate: 4, retrigger: 2 }, all).out
      // From 0 towards the first value over the cycle (12000 frames), then held just short of it.
      expect(smooth[0]).toBe(0)
      expect(smooth[11999]).toBeCloseTo(random[0]!, 6)
      expect(smooth.subarray(12001).every((value) => value === smooth[12001])).toBe(true)
    })
  })

  it('the fade raises the scale from 0 to Depth in a straight line over its time, after the start and after each restart; uni rises from 0 with it', () => {
    // A square at 0.05 Hz is +1 for its first 10 s: the output is the scale itself.
    const fade = 1
    const frames = 120000
    const { out, uni } = render({ shape: 3, rate: 0.05, depth: 0.8, fade }, frames, gateRising(frames, [60000]))
    const at = (start: number, part: number) => out[start + Math.round(part * fade * RATE)] as number
    for (const start of [0, 60000]) {
      if (start === 0) {
        expect(out[start], `start ${start}`).toBe(0)
        expect(uni[start], `start ${start}`).toBe(0)
      } else {
        // A restart under a fade crossfades from the frame before it into the new cycle over 5 ms (I5 step 13; until then both
        // dropped to 0 at once): no step, and 5 ms on the fade alone, its level 240 steps up.
        expect(out[start], `start ${start}`).toBe(out[start - 1])
        expect(uni[start], `start ${start}`).toBe(uni[start - 1])
        expect(out[start - 1], `start ${start}`).toBe(Math.fround(0.8))
        expect(out[start + 240], `start ${start}`).toBeCloseTo((0.8 * 240) / RATE, 9)
      }
      expect(at(start, 0.25)).toBeCloseTo(0.2, 6)
      expect(at(start, 0.5)).toBeCloseTo(0.4, 6)
      expect(at(start, 1)).toBeCloseTo(0.8, 6)
      expect(out[start + 48000 + 5000]).toBe(Math.fround(0.8))
      table.push(`fade 1 s from frame ${start}: ${at(start, 0.25)} at a quarter, ${at(start, 0.5)} at a half, ${at(start, 1)} at the whole (depth 0.8)`)
    }
    // Uni is (out + scale) / 2: on the square's top it is the scale too, never a jump to half the depth.
    for (let i = 0; i < frames; i += 997) expect(uni[i]).toBe(out[i])
    // A sine fading in: uni between 0 and the scale at every frame, starting at 0.
    const sine = render({ shape: 0, rate: 5, fade: 0.5 }, 48000)
    expect(sine.uni[0]).toBe(0)
    for (let i = 0; i < 48000; i++) {
      const scale = Math.min(1, i / 24000)
      expect(sine.uni[i]!).toBeLessThanOrEqual(scale + 1e-6)
      expect(Math.abs(sine.out[i]!)).toBeLessThanOrEqual(scale + 1e-6)
    }
    // A fade of 0 is no fade, at a restart too.
    const none = render({ shape: 3, rate: 0.05 }, 4800, gateRising(4800, [2000])).out
    expect(none.every((value) => value === 1)).toBe(true)
  })

  describe('smooth', () => {
    it('steps no further from frame to frame than a sine at its rate', () => {
      for (const rate of [0.1, 1, 5, 30]) {
        const frames = Math.min(960000, Math.ceil((12 * RATE) / rate))
        const smooth = render({ shape: 5, rate }, frames).out
        const sine = render({ shape: 0, rate }, frames).out
        const bound = (2 * Math.PI * rate) / RATE
        expect(largestStep(smooth), `rate ${rate}`).toBeLessThanOrEqual(largestStep(sine))
        expect(largestStep(smooth), `rate ${rate}`).toBeLessThanOrEqual(bound)
        table.push(`smooth at ${rate} Hz: largest step ${largestStep(smooth).toExponential(3)}, the sine's ${largestStep(sine).toExponential(3)}, 2π·rate/48000 ${bound.toExponential(3)}`)
        // Restarted by a gate at irregular times, part way through a cycle: the curve leaves from where it is, so no step either.
        const rises = [0.137, 0.29, 0.411, 0.58, 0.733, 0.871].map((part) => Math.round(part * frames) + 17)
        const gated = render({ shape: 5, rate }, frames, gateRising(frames, rises, 1000)).out
        expect(largestStep(gated), `rate ${rate}, gated`).toBeLessThanOrEqual(bound)
        table.push(`smooth at ${rate} Hz restarted at ${rises.length} rises: largest step ${largestStep(gated).toExponential(3)}`)
      }
    })

    it('under a rate that moves per frame, steps no further than a sine at each frame’s rate', () => {
      const probe = lfoWith({ shape: 5, rate: 0.5 })
      const draw = createRng(19).next
      let rate = 0.5
      let previous = 0
      let previousRate = rate
      let largest = 0
      for (let b = 0; b < 3000; b++) {
        const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
        const to = draw() < 0.1 ? 30 : 0.05 + draw() * 20
        const buffer = Float32Array.from({ length: frames }, (_, i) => rate + ((to - rate) * (i + 1)) / frames)
        setBuffer(probe, 'rate', buffer)
        const { out } = renderOf(probe, frames, null, frames)
        for (let i = 0; i < frames; i++) {
          const step = Math.abs((out[i] as number) - previous)
          // The step into frame i is the increment of the frame before it; a float32's rounding on top.
          if (b > 0 || i > 0) {
            expect(step, `block ${b} frame ${i}`).toBeLessThanOrEqual((2 * Math.PI * previousRate) / RATE + 2e-7)
            largest = Math.max(largest, step / ((2 * Math.PI * previousRate) / RATE))
          }
          previous = out[i] as number
          previousRate = buffer[i] as number
        }
        rate = buffer[frames - 1] as number
        probe.set('rate', rate)
        setBuffer(probe, 'rate', null)
      }
      table.push(`smooth under a moving rate: the largest step ${largest.toFixed(3)} of a sine's at that frame's rate`)
    })

    it('moves through the random shape’s values, repeats for a seed, and another seed differs', () => {
      const frames = 48000
      const random = render({ shape: 4, rate: 7, seed: 31 }, frames).out
      const smooth = render({ shape: 5, rate: 7, seed: 31 }, frames).out
      // At the frame before each draw, smooth has nearly reached the value random held through that cycle.
      let draws = 0
      for (let i = 1; i < frames; i++) {
        if (random[i] === random[i - 1]) continue
        expect(Math.abs(smooth[i - 1]! - random[i - 1]!), `frame ${i}`).toBeLessThan(1e-6)
        draws++
      }
      expect(draws).toBeGreaterThanOrEqual(6)
      expect(Array.from(render({ shape: 5, rate: 7, seed: 31 }, frames).out)).toEqual(Array.from(smooth))
      expect(Array.from(render({ shape: 5, rate: 7, seed: 32 }, frames).out)).not.toEqual(Array.from(smooth))
      // Inside ±depth.
      expect(Math.max(...smooth.map(Math.abs))).toBeLessThanOrEqual(1)
    })
  })

  describe('seed and voices', () => {
    it('under same with seed 1 every voice draws the sequence the LFO always drew; under differ two voices differ, and slot 0 keeps the typed seed', () => {
      for (const shape of [4, 5]) {
        const plain = render({ shape, rate: 10 }, 24000, null, 0).out
        expect(Array.from(render({ shape, rate: 10 }, 24000, null, 3).out), `shape ${shape}, same`).toEqual(Array.from(plain))
        const three = render({ shape, rate: 10, voices: 0 }, 24000, null, 3).out
        const four = render({ shape, rate: 10, voices: 0 }, 24000, null, 4).out
        expect(Array.from(three), `shape ${shape}, differ`).not.toEqual(Array.from(plain))
        expect(Array.from(four), `shape ${shape}, differ`).not.toEqual(Array.from(three))
        expect(Array.from(render({ shape, rate: 10, voices: 0 }, 24000, null, 0).out), `shape ${shape}, slot 0`).toEqual(Array.from(plain))
      }
      // The held values under differ are the voice's seed's sequence (ADR-0012 rule 1: the seed and the voice's salt).
      const out = render({ shape: 4, rate: 10, voices: 0, seed: 12 }, 48000, null, 3).out
      const held: number[] = [out[0]!]
      for (let i = 1; i < out.length; i++) if (out[i] !== out[i - 1]) held.push(out[i]!)
      const rng = new SeededRng(voiceSeed(12, 3, true))
      expect(held).toEqual(held.map(() => Math.fround(rng.next() * 2 - 1)))
      expect(held.length).toBeGreaterThanOrEqual(9)
    })

    it('a set of the seed starts the sequence again where the cycle is: random jumps to the first value, the next comes at the cycle’s own wrap', () => {
      // 10 Hz: a cycle is 4800 frames; the set comes half way through the third.
      const probe = lfoWith({ shape: 4, rate: 10 })
      renderOf(probe, 12000)
      probe.set('seed', 5)
      const after = renderOf(probe, 9600).out
      const rng = new SeededRng(5)
      expect(after[0]).toBe(Math.fround(rng.next() * 2 - 1))
      const next = after.findIndex((value) => value !== after[0])
      expect(Math.abs(next - 2400)).toBeLessThanOrEqual(1)
      expect(after[next]).toBe(Math.fround(rng.next() * 2 - 1))
      // The same seed set again starts it again.
      probe.set('seed', 5)
      expect(renderOf(probe, 1).out[0]).toBe(after[0])
    })

    it('a set of the seed under smooth does not step: the curve it is on runs to the cycle’s end, and the wrap draws the new seed’s first value', () => {
      // 10 Hz: a cycle is 4800 frames; the set comes half way through the third, so the next wrap is near frame 2400 after it.
      const bound = (2 * Math.PI * 10) / RATE
      const probe = lfoWith({ shape: 5, rate: 10 })
      const before = renderOf(probe, 12000).out
      probe.set('seed', 5)
      const after = renderOf(probe, 2400 + 9600 + 100).out
      expect(Math.abs(after[0]! - before[11999]!)).toBeLessThanOrEqual(bound)
      expect(largestStep(after)).toBeLessThanOrEqual(bound)
      // The curve reaches the new seed's first value at the end of the cycle after the wrap, and its second a cycle later.
      const rng = new SeededRng(5)
      const first = Math.fround(rng.next() * 2 - 1)
      const second = Math.fround(rng.next() * 2 - 1)
      expect(after[2400 + 4800 - 2]).toBeCloseTo(first, 4)
      expect(after[2400 + 9600 - 2]).toBeCloseTo(second, 4)
    })

    it('forty sets of the seed and voices under smooth, at irregular frames, step no further than a sine; random jumps to each new first value', () => {
      const rate = 7
      const bound = (2 * Math.PI * rate) / RATE
      for (const shape of [5, 4]) {
        const draw = createRng(88).next
        const probe = lfoWith({ shape, rate, voices: 0 }, 3)
        let previous = renderOf(probe, 1000).out[999]!
        let largest = 0
        let seed = 1
        let voices = 0
        for (let set = 0; set < 40; set++) {
          if (draw() < 0.25) {
            voices = Math.round(draw())
            probe.set('voices', voices)
          } else {
            seed = Math.floor(draw() * 9999)
            probe.set('seed', seed)
          }
          const out = renderOf(probe, 200 + Math.floor(draw() * 9000), null, 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)).out
          largest = Math.max(largest, Math.abs(out[0]! - previous), largestStep(out))
          previous = out[out.length - 1]!
          if (shape === 4) expect(out[0], `set ${set}`).toBe(Math.fround(new SeededRng(voiceSeed(seed, 3, voices === 0)).next() * 2 - 1))
        }
        if (shape === 5) expect(largest, 'smooth').toBeLessThanOrEqual(bound)
        table.push(`${shape === 5 ? 'smooth' : 'random'} under 40 sets of seed and voices: largest step ${largest.toExponential(3)} (a sine's ${bound.toExponential(3)})`)
      }
    })

    it('its seeding, written out in the node (I5 step 10), is voiceSeed then the generator’s state, at a start and at a set, over every seed’s range and salt', () => {
      // The node works `seedState(voiceSeed(seed, salt, voicesDiffer(voices)))` out in place; the first value random holds is the
      // first draw of that state's sequence, as `SeededRng` (on the same `mix`) draws it.
      const first = (seed: number, salt: number, voices: number) => Math.fround(new SeededRng(voiceSeed(seed, salt, voices === 0)).next() * 2 - 1)
      let compared = 0
      for (const seed of [0, 1, 2, 12, 404, 4096, 9998, 9999]) {
        for (const salt of [0, 1, 3, 63, 64, 64 * 7 + 31, 511]) {
          for (const voices of [0, 1]) {
            expect(render({ shape: 4, rate: 10, seed, voices }, 1, null, salt).out[0], `start: seed ${seed}, salt ${salt}, voices ${voices}`).toBe(first(seed, salt, voices))
            const probe = lfoWith({ shape: 4, rate: 10, seed: seed === 0 ? 1 : 0, voices: 1 - voices }, salt)
            renderOf(probe, 300)
            probe.set('seed', seed)
            probe.set('voices', voices)
            expect(renderOf(probe, 1).out[0], `set: seed ${seed}, salt ${salt}, voices ${voices}`).toBe(first(seed, salt, voices))
            compared += 2
          }
        }
      }
      expect(compared).toBe(224)
    })

    it('a render repeats (ADR-0012): the same settings and seed give the same frames', () => {
      const values = { shape: 5, rate: 6.5, phase: 0.3, fade: 0.2, retrigger: 2, seed: 404, voices: 0 }
      const gate = gateRising(48000, [3000, 21000, 40000])
      const first = render(values, 48000, gate, 5)
      const second = render(values, 48000, gate, 5)
      expect(Array.from(second.out)).toEqual(Array.from(first.out))
      expect(Array.from(second.uni)).toEqual(Array.from(first.uni))
    })
  })
})

describe('a restart under a fade does not step (I5 step 13)', () => {
  // Until this step a restart with Fade above 0 dropped the level to 0 at once (the owner's call of 2026-12-07, replaced on 2026-12-18).
  const CARRY = 240
  /** An LFO made at `from` with the same settings: the new cycle a restart there begins, with nothing carried. */
  const freshFrom = (values: Record<string, number>, frames: number) => render(values, frames)

  /** The crossfade's weight on the held value `k` frames after a restart: a raised cosine from 1 to 0 over 240 frames. */
  const kept = (k: number) => Math.cos((Math.PI * k) / (2 * CARRY)) ** 2

  it('the first frame after a restart is the frame before it, on out and on uni; then a raised-cosine crossfade over 5 ms to the new cycle, then the new cycle alone, bit for bit', () => {
    const frames = 24000
    const rise = 10007
    const settings: ReadonlyArray<Record<string, number>> = [
      { shape: 0, rate: 3.3, fade: 0.3 },
      { shape: 2, rate: 1.1, fade: 0.05, depth: 0.7, phase: 0.4 },
      { shape: 5, rate: 6, fade: 2, seed: 9 },
      { shape: 3, rate: 7, fade: 0.001, retrigger: 2 },
    ]
    for (const values of settings) {
      const { out, uni } = render(values, frames, gateRising(frames, [rise], 500))
      const name = JSON.stringify(values)
      expect(out[rise], name).toBe(out[rise - 1])
      expect(uni[rise], name).toBe(uni[rise - 1])
      if (values.shape === 5) continue
      // After the restart: the frame before it crossfaded to the new cycle, as an LFO made there renders it.
      const fresh = freshFrom(values, frames - rise)
      for (let k = 0; k < CARRY; k++) {
        const w = kept(k)
        expect(out[rise + k]!, `${name} out, ${k} after`).toBeCloseTo(w * (out[rise - 1] as number) + (1 - w) * (fresh.out[k] as number), 6)
        expect(uni[rise + k]!, `${name} uni, ${k} after`).toBeCloseTo(w * (uni[rise - 1] as number) + (1 - w) * (fresh.uni[k] as number), 6)
      }
      expect(Array.from(out.subarray(rise + CARRY)), name).toEqual(Array.from(fresh.out.subarray(CARRY)))
      expect(Array.from(uni.subarray(rise + CARRY)), name).toEqual(Array.from(fresh.uni.subarray(CARRY)))
    }
  })

  it('a second restart inside the 5 ms carries on from the output as it is then', () => {
    const frames = 12000
    const values = { shape: 1, rate: 5, fade: 0.2, phase: 0.3 }
    const { out, uni } = render(values, frames, gateRising(frames, [3000, 3100], 50))
    for (const rise of [3000, 3100]) {
      expect(out[rise], `rise ${rise}`).toBe(out[rise - 1])
      expect(uni[rise], `rise ${rise}`).toBe(uni[rise - 1])
    }
    const fresh = freshFrom(values, frames - 3100)
    expect(Array.from(out.subarray(3100 + CARRY))).toEqual(Array.from(fresh.out.subarray(CARRY)))
    expect(largestStep(out, 2990, 3400)).toBeLessThan(0.01)
  })

  it('a crossfade stays in the outputs’ range: at fades of 1, 2 and 4 ms, every shape and two depths, over 400 restarts each, uni in [0, depth] and |out| at most depth', () => {
    // Under the step's first rule (the difference added on top of the new cycle) a square at a fade of 1 ms reached 1.80.
    const frames = 4 * RATE
    const draw = createRng(0x5a17).next
    const rises: number[] = []
    for (let at = 300; at < frames - 1000; at += 20 + Math.floor(draw() * 400)) rises.push(at)
    const gate = new Float32Array(frames)
    for (const rise of rises) gate.fill(1, rise, rise + 1 + Math.floor(draw() * 15))
    let checked = 0
    for (const fade of [0.001, 0.002, 0.004]) {
      for (let shape = 0; shape <= 5; shape++) {
        for (const depth of [1, 0.37]) {
          const { out, uni } = render({ shape, rate: 9, fade, depth, phase: 0.2, seed: 5 }, frames, gate)
          const bound = Math.fround(depth) * (1 + 2 ** -22)
          let outside = 0
          for (let i = 0; i < frames; i++) {
            const o = out[i] as number
            const u = uni[i] as number
            outside = Math.max(outside, Math.abs(o) - bound, u - bound, -u, Number.isNaN(o) || Number.isNaN(u) ? Infinity : 0)
          }
          expect(outside, `fade ${fade}, shape ${shape}, depth ${depth}: the furthest outside [−depth, depth] and [0, depth]`).toBeLessThanOrEqual(0)
          checked++
        }
      }
    }
    expect(rises.length).toBeGreaterThan(400)
    expect(checked).toBe(36)
  })

  it('an output nothing reads is not left from: each output alone crossfades from its own frame before; one read by nothing restarts from 0 as before the step', () => {
    const values = { shape: 1, rate: 4, fade: 0.2, phase: 0.1 }
    const frames = 6000
    // On a block's first frame, so what it would leave from is the block before's last.
    const rise = 4096
    const gate = gateRising(frames, [rise], 300)
    const both = render(values, frames, gate)
    const alone = (port: 0 | 1) => {
      const probe = lfoWith(values)
      const signal = new Float32Array(frames)
      for (let at = 0; at < frames; at += 128) {
        const length = Math.min(128, frames - at)
        const view = signal.subarray(at, at + length)
        probe.process({ frames: length, sampleRate: RATE, samples, tempo: 120 }, [gate.subarray(at, at + length)], port === 0 ? [view] : [new Float32Array(0), view])
      }
      return signal
    }
    expect(Array.from(alone(0))).toEqual(Array.from(both.out))
    expect(Array.from(alone(1))).toEqual(Array.from(both.uni))
    // Both read by nothing, then read from the restart's block on: the restart leaves from 0, as an LFO before the step did.
    const probe = lfoWith(values)
    const blind = new Float32Array(frames)
    const blindUni = new Float32Array(frames)
    for (let at = 0; at < frames; at += 128) {
      const length = Math.min(128, frames - at)
      const outputs = at < rise ? [] : [blind.subarray(at, at + length), blindUni.subarray(at, at + length)]
      probe.process({ frames: length, sampleRate: RATE, samples, tempo: 120 }, [gate.subarray(at, at + length)], outputs)
    }
    expect(blind[rise]).toBe(0)
    expect(blindUni[rise]).toBe(0)
    const fresh = freshFrom(values, frames - rise)
    expect(Array.from(blind.subarray(rise))).toEqual(Array.from(fresh.out))
    expect(Array.from(blindUni.subarray(rise))).toEqual(Array.from(fresh.uni))
    // Read, the same restart leaves from the frame before.
    expect(both.out[rise]).toBe(both.out[rise - 1])
    expect(both.out[rise]).not.toBe(0)

    // Mid-block, `out` written but read by nothing (`NodeIO.read` 0; the engine hands it a buffer all the same) at −Depth, `uni`
    // read at 0 (a square's low half): from silence as far as anyone hears, so `uni` fades in from 0 as an LFO made there does.
    const square = { shape: 3, rate: 4, fade: 0.05 }
    const at = 8000
    const node = lfoWith(square)
    const unheard = new Float32Array(frames + 4000)
    const heard = new Float32Array(frames + 4000)
    const squareGate = gateRising(frames + 4000, [at], 300)
    for (let start = 0; start < heard.length; start += 128) {
      const length = Math.min(128, heard.length - start)
      const io = { inputs: [[squareGate.subarray(start, start + length)]], outputs: [[unheard.subarray(start, start + length)], [heard.subarray(start, start + length)]], read: Uint8Array.of(0, 1) }
      node.node.process({ frames: length, hop: 1, sampleRate: RATE, tempo: 120, samples }, io, node.frame)
    }
    expect(heard[at - 1]).toBe(0)
    expect(unheard[at - 1]).toBe(-1)
    expect(Array.from(heard.subarray(at, at + 600))).toEqual(Array.from(freshFrom(square, 600).uni))
  })

  it('after its voice starts from silence (`silenced`) a restart in the next 5 ms leaves from nothing, as a new LFO’s; one after them crossfades, and so does one with no start from silence', () => {
    const values = { shape: 0, rate: 3, fade: 0.2, phase: 0.1 }
    const frames = 20000
    // A note, its end, and a note on the same LFO 8000 frames on: the gate dips on the note's first frame and rises on its second.
    for (const [rise, quiet] of [[12001, true], [12000 + 239, true], [12000 + 240, false], [12000 + 600, false]] as const) {
      const gate = gateRising(frames, [100, rise], 1000)
      for (const silenced of [true, false]) {
        const probe = lfoWith(values)
        const out = new Float32Array(frames)
        const uni = new Float32Array(frames)
        // Blocks of 128 to frame 11904, one of 96, then 128 again: the voice's start from silence comes between blocks, at frame 12000.
        for (let at = 0; at < frames; ) {
          const length = Math.min(at === 11904 ? 96 : 128, frames - at)
          if (at === 12000 && silenced) (probe.node as { silenced(): void }).silenced()
          probe.process({ frames: length, sampleRate: RATE, samples, tempo: 120 }, [gate.subarray(at, at + length)], [out.subarray(at, at + length), uni.subarray(at, at + length)])
          at += length
        }
        const name = `rise at ${rise}, ${silenced ? 'silenced' : 'not silenced'}`
        if (silenced && quiet) {
          expect(out[rise], name).toBe(0)
          expect(uni[rise], name).toBe(0)
        } else {
          expect(out[rise], name).toBe(out[rise - 1])
          expect(uni[rise], name).toBe(uni[rise - 1])
          expect(out[rise], name).not.toBe(0)
        }
      }
    }
  })

  it('the node’s creation and a reset carry nothing; a fade of 0 restarts at once, as before', () => {
    const values = { shape: 0, rate: 3, fade: 0.1, phase: 0.25 }
    const made = render(values, 2000, gateRising(2000, [0, 1000], 10))
    expect(made.out[0]).toBe(0)
    expect(made.uni[0]).toBe(0)
    const probe = lfoWith(values)
    renderOf(probe, 1500)
    probe.reset()
    expect(Array.from(renderOf(probe, 2000).out)).toEqual(Array.from(render(values, 2000).out))
    // No fade: the restart goes to Phase at once (a sine at a quarter: 1, from about 0 half a cycle on).
    const none = render({ shape: 0, rate: 3, phase: 0.25 }, 6000, gateRising(6000, [4000], 10)).out
    expect(none[4000]).toBe(1)
    expect(Math.abs(none[4000]! - none[3999]!)).toBeGreaterThan(0.99)
  })

  it('listening row 33: a 233 Hz sine at a peak of 0.5 through a 4 Hz tremolo restarted every 0.75 s, fade 0.3 s: the largest step at a restart under 0.01', () => {
    // `render-listening-2.ts`'s `tremolo({ rate: 4, fade: 0.3 }, 0.75, plainSine())`: the oscillator's sine at A#3, −6 dB, times the
    // LFO's uni, its gate rising every 0.75 s and held for half of that, in blocks of 128.
    const frames = 6 * RATE
    const oscillator = probeOf(requireNodeDefinition('oscillator'), RATE)
    oscillator.set('waveform', 0)
    oscillator.set('pitch', 58)
    const carrier = new Float32Array(frames)
    for (let at = 0; at < frames; at += MAX_BLOCK_FRAMES) oscillator.process({ frames: MAX_BLOCK_FRAMES, sampleRate: RATE, samples }, [null, null, null], [carrier.subarray(at, at + MAX_BLOCK_FRAMES)])
    const gain = 10 ** (-6 / 20)
    const rises = Array.from({ length: 8 }, (_, k) => Math.round(k * 0.75 * RATE))
    const tremolo = (fade: number) => {
      const { uni } = render({ rate: 4, fade }, frames, gateRising(frames, rises, Math.round(0.375 * RATE)))
      return carrier.map((value, i) => value * gain * (uni[i] as number))
    }
    for (const fade of [0, 0.3]) {
      const out = tremolo(fade)
      // The steps from the frame before each restart through 10 ms after it (the carry's 5 ms and as long again).
      const steps = rises.slice(1).map((rise) => largestStep(out, rise, rise + 480))
      table.push(`row 33, fade ${fade}: the largest step from the frame before each restart through 10 ms after it ${steps.map((step) => step.toFixed(4)).join(', ')} (the sine's own at full gain ${((gain * 2 * Math.PI * 233.08) / RATE).toFixed(4)})`)
      for (const step of steps) expect(step, `fade ${fade}`).toBeLessThan(0.01)
    }
  })

  it('in block mode the carry moves on by the frames a rendered frame stands for: bit for bit the full render’s last frames, and a restart after it carries on from the rendered frame', () => {
    const values = { shape: 0, rate: 2.7, fade: 0.25, phase: 0.6 }
    for (const lengths of [[128], [100], [7], [7, 1, 33, 64, 2, 100, 128, 5]]) {
      const full = lfoWith(values)
      const block = lfoWith(values)
      const gate = new Float32Array(MAX_BLOCK_FRAMES)
      // 40 full blocks, the gate high from frame 50 to 100 of the 40th, so the carry of its rise runs into the blocks after it.
      for (let b = 0; b < 40; b++) {
        gate.fill(0)
        if (b === 39) gate.fill(1, 50, 100)
        const out = new Float32Array(MAX_BLOCK_FRAMES)
        const outB = new Float32Array(MAX_BLOCK_FRAMES)
        full.process({ frames: MAX_BLOCK_FRAMES, sampleRate: RATE, samples, tempo: 120 }, [gate], [out, new Float32Array(MAX_BLOCK_FRAMES)])
        block.process({ frames: MAX_BLOCK_FRAMES, sampleRate: RATE, samples, tempo: 120 }, [gate], [outB, new Float32Array(MAX_BLOCK_FRAMES)])
        expect(Array.from(outB)).toEqual(Array.from(out))
      }
      // The gate low from here, so no rise: the full render reads it, block mode does not.
      gate.fill(0)
      const out = new Float32Array(MAX_BLOCK_FRAMES)
      const uni = new Float32Array(MAX_BLOCK_FRAMES)
      const lastOut = new Float32Array(1)
      const lastUni = new Float32Array(1)
      let frames = 0
      for (let b = 0; frames < 600; b++) {
        const length = lengths[b % lengths.length] as number
        full.process({ frames: length, sampleRate: RATE, samples, tempo: 120 }, [gate.subarray(0, length)], [out.subarray(0, length), uni.subarray(0, length)])
        block.process({ frames: 1, hop: length, sampleRate: RATE, samples, tempo: 120 }, [null], [lastOut, lastUni])
        expect(lastOut[0], `blocks of ${lengths.join()}, ${frames + length} frames on`).toBe(out[length - 1])
        expect(lastUni[0], `blocks of ${lengths.join()}, ${frames + length} frames on`).toBe(uni[length - 1])
        frames += length
      }
      // A restart at the first frame of a full block: both carry on from the last frame rendered, block mode's its one frame.
      gate.fill(1)
      const afterFull = new Float32Array(MAX_BLOCK_FRAMES)
      const afterBlock = new Float32Array(MAX_BLOCK_FRAMES)
      full.process({ frames: MAX_BLOCK_FRAMES, sampleRate: RATE, samples, tempo: 120 }, [gate], [afterFull, new Float32Array(MAX_BLOCK_FRAMES)])
      block.process({ frames: MAX_BLOCK_FRAMES, sampleRate: RATE, samples, tempo: 120 }, [gate], [afterBlock, new Float32Array(MAX_BLOCK_FRAMES)])
      expect(Array.from(afterBlock), `blocks of ${lengths.join()}`).toEqual(Array.from(afterFull))
      expect(afterBlock[0], `blocks of ${lengths.join()}`).toBe(lastOut[0])
    }
  })
})

describe('the LFO in block mode, phase, fade, one-shot, smooth and seed sets included', () => {
  const LENGTHS: ReadonlyArray<readonly [string, readonly number[]]> = [
    ['128', [128]],
    ['100', [100]],
    ['7', [7]],
    ['mixed', [128, 100, 7, 1, 64, 33, 128, 2, 127]],
  ]
  const SETTINGS: ReadonlyArray<Record<string, number>> = [
    { shape: 5, rate: 3.7, fade: 0.05, phase: 0.3 },
    { shape: 2, rate: 9, retrigger: 2, phase: 0.6 },
    { shape: 4, rate: 13, fade: 0.2, retrigger: 2, voices: 0, seed: 77 },
    { shape: 5, rate: 0.7, sync: 1, retrigger: 1, fade: 0.01, seed: 3 },
    { shape: 0, rate: 4.4, phase: 0.9, fade: 0.3, retrigger: 2, depth: 0.6 },
  ]
  for (const [name, lengths] of LENGTHS) {
    it(`bit for bit at blocks of ${name}`, () => {
      const draw = createRng(41).next
      let compared = 0
      let held = 0
      SETTINGS.forEach((values, run) => {
        const full = lfoWith(values, 2)
        const block = lfoWith(values, 2)
        const out = new Float32Array(MAX_BLOCK_FRAMES)
        const uni = new Float32Array(MAX_BLOCK_FRAMES)
        const lastOut = new Float32Array(1)
        const lastUni = new Float32Array(1)
        let before = Number.NaN
        for (let b = 0; b < 2000; b++) {
          const frames = lengths[b % lengths.length] as number
          const roll = draw()
          // Now and then a reset (a start: the phase, the fade, one-shot's cycle), a reseed, or a setting between blocks.
          if (roll < 0.01) {
            full.reset()
            block.reset()
          } else if (roll < 0.02) {
            const seed = Math.floor(draw() * 100)
            full.set('seed', seed)
            block.set('seed', seed)
          } else if (roll < 0.05) {
            const id = ['rate', 'depth', 'fade', 'phase', 'shape', 'retrigger'][Math.floor(draw() * 6)] as string
            const value = id === 'rate' ? 0.05 + draw() * 20 : id === 'fade' ? draw() * 0.3 : id === 'shape' ? Math.floor(draw() * 6) : id === 'retrigger' ? Math.floor(draw() * 3) : draw()
            full.set(id, value)
            block.set(id, value)
          }
          const tempo = TEMPOS[Math.floor(draw() * TEMPOS.length)] as number
          full.process({ frames, sampleRate: RATE, samples, tempo }, [null], [out.subarray(0, frames), uni.subarray(0, frames)])
          block.process({ frames: 1, hop: frames, sampleRate: RATE, samples, tempo }, [null], [lastOut, lastUni])
          expect(lastOut[0], `run ${run} block ${b}`).toBe(out[frames - 1])
          expect(lastUni[0], `run ${run} block ${b}`).toBe(uni[frames - 1])
          if (out[frames - 1] === before) held++
          before = out[frames - 1] as number
          compared++
        }
      })
      expect(compared).toBe(SETTINGS.length * 2000)
      // One-shot held for whole blocks in some of them.
      expect(held).toBeGreaterThan(100)
    })
  }
})

describe('the LFO under parameter buffers', () => {
  /** The values a buffer on each parameter takes: whole options for the enums (a few past the end), a range a little past the spec's. */
  const RANGES: Record<string, readonly [number, number]> = { shape: [0, 5.4], sync: [0, 1], fade: [-0.1, 0.05], retrigger: [0, 2.4], phase: [-0.2, 1.2], rate: [0, 40], depth: [-0.1, 1.1] }
  const OPTIONS = new Set(['shape', 'sync', 'retrigger'])
  const SETS: ReadonlyArray<readonly string[]> = [['shape'], ['sync'], ['fade'], ['retrigger'], ['phase'], ['shape', 'fade'], ['sync', 'retrigger', 'rate'], ['depth', 'phase', 'fade', 'shape']]

  it('reads every buffered parameter per frame, alone and together, buffers coming and going, NaN and out-of-range frames: bit for bit with one-frame blocks set to the same values', () => {
    for (const ids of SETS) {
      const draw = createRng(ids.length * 7 + (ids[0] as string).length).next
      const buffered = probeOf(definition, RATE, 3)
      const framed = probeOf(definition, RATE, 3)
      for (const probe of [buffered, framed]) {
        probe.set('rate', 9)
        probe.set('fade', 0.01)
        probe.set('shape', 5)
      }
      const gate = new Float32Array(MAX_BLOCK_FRAMES)
      let high = 0
      for (let b = 0; b < 800; b++) {
        const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
        // Block 0 has no buffer: the start reads the values held at the block's start, not its first frame.
        const underBuffer = b > 0 && draw() < 0.6
        const buffers = new Map<string, Float32Array>()
        for (const id of ids) {
          const [low, top] = RANGES[id] as readonly [number, number]
          buffers.set(id, Float32Array.from({ length: frames }, () => (draw() < 0.03 ? Number.NaN : OPTIONS.has(id) && draw() < 0.9 ? Math.floor(draw() * (top + 1)) : low + draw() * (top - low))))
        }
        for (let i = 0; i < frames; i++) {
          if (draw() < 0.01) high = 1 - high
          gate[i] = high
        }
        const want = { out: new Float32Array(frames), uni: new Float32Array(frames) }
        const got = { out: new Float32Array(frames), uni: new Float32Array(frames) }
        if (underBuffer) {
          for (const [id, buffer] of buffers) setBuffer(buffered, id, buffer)
          buffered.process({ frames, sampleRate: RATE, samples, tempo: 97 }, [gate.subarray(0, frames)], [got.out, got.uni])
          // The value a buffer leaves is its last finite frame, as the executor hands it back.
          for (const [id, buffer] of buffers) {
            const last = Array.from(buffer).reverse().find((value) => Number.isFinite(value))
            if (last !== undefined) buffered.set(id, last)
            setBuffer(buffered, id, null)
          }
          for (let i = 0; i < frames; i++) {
            for (const [id, buffer] of buffers) framed.set(id, buffer[i] as number)
            framed.process({ frames: 1, sampleRate: RATE, samples, tempo: 97 }, [gate.subarray(i, i + 1)], [want.out.subarray(i, i + 1), want.uni.subarray(i, i + 1)])
          }
        } else {
          for (const [id, buffer] of buffers) {
            buffered.set(id, buffer[0] as number)
            framed.set(id, buffer[0] as number)
          }
          buffered.process({ frames, sampleRate: RATE, samples, tempo: 97 }, [gate.subarray(0, frames)], [got.out, got.uni])
          framed.process({ frames, sampleRate: RATE, samples, tempo: 97 }, [gate.subarray(0, frames)], [want.out, want.uni])
        }
        expect(Array.from(got.out), `${ids.join()} block ${b}`).toEqual(Array.from(want.out))
        expect(Array.from(got.uni), `${ids.join()} block ${b}`).toEqual(Array.from(want.uni))
      }
    }
  })
})
