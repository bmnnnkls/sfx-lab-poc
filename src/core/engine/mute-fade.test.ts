import { describe, expect, it } from 'vitest'
import { type Patch, noteGraphFrom } from '../patch'
import type { AudioClip } from '../project'
import { AudioBoard } from './audio-board'
import { ChannelStrip, SendKnobs } from './channel-strip'
import { Engine } from './engine'
import { mixFadeFrames } from './mix-fade'

/*
 * A track that stops or starts being heard fades over 5 ms on its strip, and so do its sends to the return tracks it is blocked
 * from (I5 step 13, the review's fault 2): a sine at 0.8 muted at its peak stepped by 0.79 between two frames.
 */

const RATE = 48000
const FADE = mixFadeFrames(RATE)
/** A sine slow enough that its own step between two frames (0.0021) leaves the fade's to read. */
const HZ = 20
const LEVEL = 0.8
const STEP = 0.01
const SAMPLE_ID = 's'.repeat(64)

const sine = (frames: number, from = 0): Float32Array => Float32Array.from({ length: frames }, (_, i) => LEVEL * Math.sin((2 * Math.PI * HZ * (from + i)) / RATE))

/** The largest step between two neighbouring frames. */
const largestStep = (signal: ArrayLike<number>): number => {
  let step = 0
  for (let i = 1; i < signal.length; i++) step = Math.max(step, Math.abs((signal[i] as number) - (signal[i - 1] as number)))
  return step
}

/** The first frame from which `signal` is exactly 0 to its end. */
const silentFrom = (signal: ArrayLike<number>): number => {
  let at = signal.length
  while (at > 0 && signal[at - 1] === 0) at--
  return at
}

// ---- The strip alone

/** A strip mixing a stereo sine in blocks of `block` frames, `change` called before the block that starts at its frame. */
const stripRun = (frames: number, block: number, change: (strip: ChannelStrip, at: number) => void, setup: (strip: ChannelStrip) => void = () => {}) => {
  const strip = new ChannelStrip(1, RATE)
  setup(strip)
  const left = new Float32Array(frames), right = new Float32Array(frames), peaks: number[] = []
  const signal = sine(frames)
  for (let at = 0; at < frames; at += block) {
    const n = Math.min(block, frames - at)
    change(strip, at)
    strip.mixInto(left, right, at, n, [signal.subarray(at, at + n), signal.subarray(at, at + n)])
    peaks.push(strip.takePeak())
  }
  return { left, right, peaks }
}

/** The peak of the sine at 20 Hz: a quarter period, 600 frames, not a block's edge at 100 or 128. */
const PEAK = 600

describe('the strip fades a mute', () => {
  it('fades out at the mute and in at the unmute, in the middle of a block, every step under 0.01', () => {
    const muteAt = PEAK, unmuteAt = 2 * PEAK + 400
    const { left, right } = stripRun(4000, 100, (strip, at) => {
      if (at === muteAt) strip.audible = false
      if (at === unmuteAt) strip.audible = true
    })
    // What it was: a sine at its peak, 0.8, stopped in one frame.
    expect(Math.abs(left[muteAt - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(left)).toBeLessThan(STEP)
    expect(largestStep(right)).toBeLessThan(STEP)
    // Exactly silent from 5 ms after the mute, until the unmute.
    expect(left[muteAt + FADE - 2]).not.toBe(0)
    expect(left.subarray(muteAt + FADE - 1, unmuteAt).every((v) => v === 0)).toBe(true)
    // Back at the full level 5 ms after the unmute: what a strip never muted adds, bit for bit.
    const plain = stripRun(4000, 100, () => {}).left
    expect(left[unmuteAt + FADE - 2]).not.toBe(plain[unmuteAt + FADE - 2])
    expect(Array.from(left.subarray(unmuteAt + FADE - 1))).toEqual(Array.from(plain.subarray(unmuteAt + FADE - 1)))
    expect(Array.from(left.subarray(0, muteAt))).toEqual(Array.from(plain.subarray(0, muteAt)))
  })

  it('fades into a mono destination, and under a fader moving on a ramp', () => {
    const mono = stripRun(2000, 100, (strip, at) => { if (at === PEAK) strip.audible = false }, (strip) => { strip.monoDestination = true })
    expect(largestStep(mono.left)).toBeLessThan(STEP)
    expect(silentFrom(mono.left)).toBe(PEAK + FADE - 1)
    const ramp = stripRun(2000, 100, (strip, at) => {
      if (at === 500) strip.setVolume(0.9)
      if (at === PEAK) strip.audible = false
    }, (strip) => { strip.pan = 0.3 })
    expect(largestStep(ramp.left)).toBeLessThan(STEP)
    expect(silentFrom(ramp.left)).toBe(PEAK + FADE - 1)
    expect(silentFrom(ramp.right)).toBe(PEAK + FADE - 1)
  })

  it('turns round from where it is when unmuted in the middle of the fade', () => {
    const { left } = stripRun(3000, 100, (strip, at) => {
      if (at === PEAK) strip.audible = false
      if (at === PEAK + 100) strip.audible = true
    })
    expect(largestStep(left)).toBeLessThan(STEP)
    expect(Math.min(...Array.from(left.subarray(PEAK, PEAK + 300), Math.abs))).toBeGreaterThan(0.1)
    const plain = stripRun(3000, 100, () => {}).left
    expect(Array.from(left.subarray(PEAK + 400))).toEqual(Array.from(plain.subarray(PEAK + 400)))
  })

  it('takes a mute at once before its first block: silent from the first frame, its meter at 0', () => {
    const { left, peaks } = stripRun(1000, 100, () => {}, (strip) => { strip.audible = false })
    expect(left.every((v) => v === 0)).toBe(true)
    expect(peaks.every((p) => p === 0)).toBe(true)
  })

  it('meters the faded signal: under the level while it fades, 0 from its end', () => {
    const { peaks } = stripRun(1200, 100, (strip, at) => { if (at === PEAK) strip.audible = false })
    // Blocks 6 and 7 fade (frames 600 to 839), block 8 holds its last frame; block 9 on is silent.
    expect(peaks[6]).toBeGreaterThan(0)
    expect(peaks[6]).toBeLessThan(LEVEL)
    expect(peaks[8]).toBeGreaterThan(0)
    expect(peaks.slice(9).every((p) => p === 0)).toBe(true)
  })

  it('fades a send it is blocked from, and one it is unblocked to', () => {
    const board = new AudioBoard()
    board.sync(['ret'])
    const strip = new ChannelStrip(1, RATE)
    const knobs = new SendKnobs(RATE)
    knobs.set({ ret: 1 })
    const frames = 3000, block = 100
    const signal = sine(frames), out = new Float32Array(frames), mix = new Float32Array(block)
    const blocked = new Set(['ret']), open = new Set<string>()
    // The engine says what the track sends to before its first block.
    strip.setBlockedSends(open, ['ret'])
    for (let at = 0; at < frames; at += block) {
      if (at === PEAK) strip.setBlockedSends(blocked, ['ret'])
      if (at === 2000) strip.setBlockedSends(open, ['ret'])
      board.clear(block)
      strip.startBlock(block)
      const gate = strip.sendsTo(board)
      const views = [signal.subarray(at, at + block), signal.subarray(at, at + block)]
      strip.mixInto(mix, mix, 0, block, views)
      strip.sendAll(gate, knobs, views, block)
      out.set((board.read('ret')![0] as Float32Array).subarray(0, block), at)
    }
    expect(Math.abs(out[PEAK - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(out)).toBeLessThan(STEP)
    expect(out.subarray(PEAK + FADE - 1, 2000).every((v) => v === 0)).toBe(true)
    expect(out[PEAK + FADE - 2]).not.toBe(0)
    expect(Array.from(out.subarray(2000 + FADE - 1))).toEqual(Array.from(signal.subarray(2000 + FADE - 1)))
  })

  it('takes a send blocked before its first block, or one it did not send through, at once', () => {
    const board = new AudioBoard()
    board.sync(['ret'])
    const strip = new ChannelStrip(1, RATE)
    const knobs = new SendKnobs(RATE)
    knobs.set({ ret: 1 })
    strip.setBlockedSends(new Set(['ret']), ['ret'])
    const run = (): Float32Array => {
      board.clear(100)
      strip.startBlock(100)
      const gate = strip.sendsTo(board)
      const views = [sine(100), sine(100)]
      strip.mixInto(new Float32Array(100), new Float32Array(100), 0, 100, views)
      strip.sendAll(gate, knobs, views, 100)
      return Float32Array.from(board.read('ret')![0] as Float32Array)
    }
    expect(run().every((v) => v === 0)).toBe(true)
    // A send added to a track already blocked from it: nothing fades out of it.
    strip.setBlockedSends(new Set(), [])
    run()
    strip.setBlockedSends(new Set(['ret']), ['ret'])
    expect(run().every((v) => v === 0)).toBe(true)
  })
})

// ---- In the engine

const clip = (): AudioClip => ({ id: 'clip', name: 'clip', sampleId: SAMPLE_ID, lengthBeats: 8, loop: true, warp: 'off', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 })
const plainFx = (): Patch => noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
/** Track in -> Track out, and Track in -> a Send to `target` (before the fader). */
const sendingTo = (target: string): Patch =>
  noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'send', type: 'send', params: { amount: 1 }, trackId: target }, { id: 'out', type: 'trackOut' }],
    ['in.out>out.in', 'in.out>send.in'],
  )
const plainReturn = (): Patch => noteGraphFrom([{ id: 'in', type: 'returnIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
const plainGroup = (): Patch => noteGraphFrom([{ id: 'in', type: 'groupIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])

interface Part {
  readonly id: string
  readonly kind?: 'audio' | 'return' | 'group'
  readonly fx?: Patch
  readonly volume?: number
  readonly sends?: Readonly<Record<string, number>>
  readonly output?: string
  readonly muted?: boolean
  /** An audio track with no clip. */
  readonly silent?: boolean
}

/** An engine at 48 kHz, 120 BPM, every audio track playing the sine at 0.8 from the start. */
const build = (parts: readonly Part[]): Engine => {
  const engine = new Engine(RATE)
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  engine.apply({ type: 'sample/add', sample: { id: SAMPLE_ID, sampleRate: RATE, channels: [sine(4 * RATE)] } })
  for (const part of parts) {
    const common = { trackId: part.id, volume: part.volume ?? 1, ...(part.output && { output: part.output }), ...(part.muted && { muted: true }) }
    if (part.kind === 'return') engine.apply({ type: 'track/add', kind: 'return', fx: part.fx ?? plainReturn(), ...common })
    else if (part.kind === 'group') engine.apply({ type: 'track/add', kind: 'group', fx: part.fx ?? plainGroup(), sends: part.sends ?? {}, ...common })
    else {
      engine.apply({ type: 'track/add', kind: 'audio', fx: part.fx ?? plainFx(), clips: part.silent ? [null] : [clip()], sends: part.sends ?? {}, ...common })
      if (!part.silent) engine.apply({ type: 'clip/launch', trackId: part.id, clipId: 'clip' })
    }
  }
  return engine
}

/** The engine's left output for `frames`, in render calls of `sizes` (cycled), `commands` applied before the call that starts at their frame; the soft clip undone. */
const play = (engine: Engine, frames: number, commands: ReadonlyMap<number, readonly Parameters<Engine['apply']>[0][]>, sizes: readonly number[] = [128]): Float64Array => {
  const out = new Float64Array(frames)
  const edges = [...commands.keys(), frames].sort((a, b) => a - b)
  let at = 0, size = 0
  while (at < frames) {
    for (const command of commands.get(at) ?? []) engine.apply(command)
    const next = edges.find((edge) => edge > at)!
    const n = Math.min(sizes[size++ % sizes.length] as number, next - at)
    const left = new Float32Array(n), right = new Float32Array(n)
    engine.render(left, right)
    for (let i = 0; i < n; i++) out[at + i] = Math.atanh(left[i] as number)
    at += n
  }
  return out
}

/** The frame the sine peaks at in the engine's output (the clip starts at the first block), not on a block's edge. */
const PLAYED_PEAK = 4 * 2400 + PEAK

describe('the engine fades a mute, a solo and a send', () => {
  it('fades a track muted in the middle of a block, and unmuted', () => {
    const muteAt = PLAYED_PEAK, unmuteAt = PLAYED_PEAK + 1700
    const out = play(build([{ id: 'a' }]), 14_000, new Map([[muteAt, [{ type: 'track/setMute', trackId: 'a', muted: true }]], [unmuteAt, [{ type: 'track/setMute', trackId: 'a', muted: false }]]]))
    expect(Math.abs(out[muteAt - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(out)).toBeLessThan(STEP)
    expect(out[muteAt + FADE - 2]).not.toBe(0)
    expect(out.subarray(muteAt + FADE - 1, unmuteAt).every((v) => v === 0)).toBe(true)
    const plain = play(build([{ id: 'a' }]), 14_000, new Map())
    expect(Array.from(out.subarray(unmuteAt + FADE - 1))).toEqual(Array.from(plain.subarray(unmuteAt + FADE - 1)))
  })

  it('fades a track soloed out by another track’s solo', () => {
    const at = PLAYED_PEAK
    const out = play(build([{ id: 'a' }, { id: 'b', silent: true }]), 12_000, new Map([[at, [{ type: 'track/setSolo', trackId: 'b', soloed: true }]]]))
    expect(Math.abs(out[at - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(out)).toBeLessThan(STEP)
    expect(silentFrom(out)).toBe(at + FADE - 1)
  })

  it('fades a send to a return track the sender is blocked from, on the return', () => {
    // The track's own fader at 0: what is heard is the return, fed by a Send node before the fader.
    const at = PLAYED_PEAK
    const out = play(build([{ id: 'a', fx: sendingTo('r'), volume: 0 }, { id: 'r', kind: 'return' }]), 12_000, new Map([[at, [{ type: 'track/setMute', trackId: 'a', muted: true }]]]))
    expect(Math.abs(out[at - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(out)).toBeLessThan(STEP)
    expect(silentFrom(out)).toBe(at + FADE - 1)
    // And a send knob after the fader, under a solo of another track.
    const knob = play(build([{ id: 'a', sends: { r: 1 }, volume: 0.5 }, { id: 'r', kind: 'return' }, { id: 'b', silent: true }]), 12_000, new Map([[at, [{ type: 'track/setSolo', trackId: 'b', soloed: true }]]]))
    expect(Math.abs(knob[at - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(knob)).toBeLessThan(STEP)
    expect(silentFrom(knob)).toBe(at + FADE - 1)
  })

  it('fades a group bus muted, and its members heard through it', () => {
    const at = PLAYED_PEAK
    const out = play(build([{ id: 'a', output: 'g' }, { id: 'g', kind: 'group' }]), 12_000, new Map([[at, [{ type: 'track/setMute', trackId: 'g', muted: true }]]]))
    expect(Math.abs(out[at - 1] as number)).toBeGreaterThan(0.79)
    expect(largestStep(out)).toBeLessThan(STEP)
    expect(silentFrom(out)).toBe(at + FADE - 1)
  })

  it('gives the same output whatever the render calls cut', () => {
    const commands = new Map([[PLAYED_PEAK, [{ type: 'track/setMute' as const, trackId: 'a', muted: true }]], [PLAYED_PEAK + 130, [{ type: 'track/setMute' as const, trackId: 'a', muted: false }, { type: 'track/setSolo' as const, trackId: 'b', soloed: true }]]])
    const parts: Part[] = [{ id: 'a', fx: sendingTo('r'), sends: { r: 0.5 } }, { id: 'r', kind: 'return' }, { id: 'b', silent: true }]
    const whole = play(build(parts), 11_000, commands)
    for (const sizes of [[1], [16], [100, 7, 128, 33]]) {
      const cut = play(build(parts), 11_000, commands, sizes)
      let difference = 0
      for (let i = 0; i < whole.length; i++) difference = Math.max(difference, Math.abs((cut[i] as number) - (whole[i] as number)))
      expect(difference).toBeLessThan(1e-6)
    }
  })

  it('plays a project loaded with a track muted silent from its first frame, its sends too', () => {
    const out = play(build([{ id: 'a', fx: sendingTo('r'), sends: { r: 1 }, muted: true }, { id: 'r', kind: 'return' }]), 4000, new Map())
    expect(out.every((v) => v === 0)).toBe(true)
  })
})
