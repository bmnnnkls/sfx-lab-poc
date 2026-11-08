import { type Channels, MAX_BLOCK_FRAMES, type SendSink } from '../dsp'
import type { AudioBoard } from './audio-board'

const NO_SENDS_BLOCKED: ReadonlySet<string> = new Set()

/**
 * A track's send knobs: how much of it, after its fader, goes to each return track, in the order of the levels it was
 * given (`Object.entries`). The levels are in a typed array, so an automated send changes one in place, allocating nothing.
 */
export class SendKnobs {
  ids: readonly string[] = []
  levels = new Float64Array(0)

  set(sends: Readonly<Record<string, number>>): void {
    const entries = Object.entries(sends)
    this.ids = entries.map(([id]) => id)
    this.levels = Float64Array.from(entries, ([, level]) => level)
  }

  /** Sets the level of the send to `returnId` to `values[index]`; false when the track has no such send. */
  setLevel(returnId: string, values: Float64Array, index: number): boolean {
    const ids = this.ids
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] !== returnId) continue
      this.levels[i] = values[index]!
      return true
    }
    return false
  }
}

/** A send's automation in the stretch being mixed: its curve, or none. Kept per return track, so a stretch allocates nothing. */
interface SendCurve {
  readonly returnId: string
  values: Float64Array | undefined
}

/**
 * The send path of one track, with the mute/solo decision applied: hands sound to the engine's board except for the
 * return tracks the engine has blocked. Send nodes inside the track's insert graph and its send knobs both go through it.
 */
class SendGate implements SendSink {
  private board: AudioBoard | null = null
  /** Return tracks that get nothing from this track right now (it is muted, or soloed out). */
  blocked: ReadonlySet<string> = NO_SENDS_BLOCKED

  open(board: AudioBoard): this {
    this.board = board
    return this
  }

  add(trackId: string, source: Channels, amount: number, frames: number, offset = 0): void {
    if (!this.blocked.has(trackId)) this.board?.add(trackId, source, amount, frames, offset)
  }

  /** `add` at offset 0 with the amount in `amount[0]` (`AudioBoard.addAmount`). */
  addAmount(trackId: string, source: Channels, amount: Float64Array, frames: number): void {
    if (!this.blocked.has(trackId)) this.board?.addAmount(trackId, source, amount, frames)
  }
}

/**
 * A track's place in the mix, after its insert graph: fader, pan, mute/solo and the level meter. The same for every
 * kind of track, so each runtime just hands its stereo signal to `mixInto`.
 */
export class ChannelStrip {
  /** 0..1 */
  volumeCurve?: Float64Array
  panCurve?: Float64Array
  private readonly sendCurves: SendCurve[] = []
  private readonly sendScratch: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  private readonly sendAmount = new Float64Array(1)
  /** Given a number here, not only in the constructor: a field that starts undefined holds its number boxed, and the mix loop then boxed every frame's gain. */
  volume = 1
  /** -1..1 */
  pan = 0
  muted = false
  soloed = false
  /** Whether the track is heard in the output. Decided by the engine from every track's mute and solo, not here. */
  audible = true
  private readonly gate = new SendGate()
  private peak = 0

  constructor(volume: number) {
    this.volume = volume
  }

  /** Return tracks this one must not send to (the engine updates it when a mute or solo changes). */
  set blockedSends(ids: ReadonlySet<string>) {
    this.gate.blocked = ids
  }

  /** Where the track's Send nodes and send knobs deliver to: the engine's board behind this track's mute/solo gate. */
  sendsTo(board: AudioBoard): SendSink {
    return this.gate.open(board)
  }

  /**
   * Adds the stereo `signal` (its two channels) to the buses, scaled by the fader and panned with a
   * constant-power law: the same cos/sin curve as the Pan node, scaled by sqrt(2) so the centre passes at unity. A track
   * that is not audible adds nothing (and its meter reads zero), but the caller has already run its effects.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, signal: Channels): void {
    if (!this.audible) return
    const angle = ((this.pan + 1) * Math.PI) / 4
    // pan 0 is exactly 1/1, so a project that never touches pan sounds as it did before there was one.
    const leftGain = this.volume * (this.pan === 0 ? 1 : Math.SQRT2 * Math.cos(angle))
    const rightGain = this.volume * (this.pan === 0 ? 1 : Math.SQRT2 * Math.sin(angle))
    let peak = this.peak
    // The curves and the knobs in locals, each frame's pan and volume picked without `?.`/`??`: a number that is either a
    // curve's element or a field would be boxed every frame.
    const panCurve = this.panCurve, volumeCurve = this.volumeCurve
    const knobPan = this.pan, knobVolume = this.volume
    const curved = panCurve !== undefined || volumeCurve !== undefined
    const signalLeft = signal[0] as Float32Array, signalRight = signal[1] as Float32Array
    for (let i = 0; i < frames; i++) {
      const pan = panCurve !== undefined ? (panCurve[i] as number) : knobPan
      const volume = volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume
      const theta = ((pan + 1) * Math.PI) / 4
      const l = (signalLeft[i] as number) * (curved ? volume * (pan === 0 ? 1 : Math.SQRT2 * Math.cos(theta)) : leftGain)
      const r = (signalRight[i] as number) * (curved ? volume * (pan === 0 ? 1 : Math.SQRT2 * Math.sin(theta)) : rightGain)
      left[offset + i] = (left[offset + i] ?? 0) + l
      right[offset + i] = (right[offset + i] ?? 0) + r
      peak = Math.max(peak, Math.abs(l), Math.abs(r))
    }
    this.peak = peak
  }

  clearAutomation(): void {
    this.volumeCurve = undefined
    this.panCurve = undefined
    for (let i = 0; i < this.sendCurves.length; i++) (this.sendCurves[i] as SendCurve).values = undefined
  }

  /** The curve of the send to `returnId` until `clearAutomation`. */
  setSendCurve(returnId: string, values: Float64Array): void {
    const slot = this.sendCurveOf(returnId)
    if (slot) slot.values = values
    else this.sendCurves.push({ returnId, values })
  }

  private sendCurveOf(returnId: string): SendCurve | undefined {
    for (let i = 0; i < this.sendCurves.length; i++) if ((this.sendCurves[i] as SendCurve).returnId === returnId) return this.sendCurves[i]
    return undefined
  }

  /** Sends `signal` through each of the knobs, in their order. */
  sendAll(sends: SendSink, knobs: SendKnobs, signal: Channels, frames: number): void {
    for (let k = 0; k < knobs.ids.length; k++) this.send(sends, knobs, k, signal, frames)
  }

  /** Sends `signal` to the return of knob `index`, at its level (read here: a level passed as an argument would be boxed). */
  send(sends: SendSink, knobs: SendKnobs, index: number, signal: Channels, frames: number): void {
    const id = knobs.ids[index]!
    const level = knobs.levels[index]!
    const curve = this.sendCurveOf(id)?.values
    if (!curve && !this.volumeCurve) {
      const amount = level * this.volume
      if (sends !== this.gate) { sends.add(id, signal, amount, frames); return }
      // Through the gate the amount goes in an array: worked out every block, it would be boxed as an argument.
      this.sendAmount[0] = amount
      this.gate.addAmount(id, signal, this.sendAmount, frames)
      return
    }
    const volumeCurve = this.volumeCurve, knobVolume = this.volume
    const knobLevel = level
    const signalLeft = signal[0] as Float32Array, signalRight = signal[1] as Float32Array
    const scratchLeft = this.sendScratch[0] as Float32Array, scratchRight = this.sendScratch[1] as Float32Array
    for (let i = 0; i < frames; i++) {
      // Without `?.`/`??`, as in `mixInto`.
      const gain = (curve !== undefined ? (curve[i] as number) : knobLevel) * (volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume)
      scratchLeft[i] = (signalLeft[i] as number) * gain
      scratchRight[i] = (signalRight[i] as number) * gain
    }
    sends.add(id, this.sendScratch, 1, frames)
  }

  /** The loudest sample this track added to the output since the previous call. */
  takePeak(): number {
    const peak = this.peak
    this.peak = 0
    return peak
  }
}
