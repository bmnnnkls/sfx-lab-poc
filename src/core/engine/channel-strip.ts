import { balanceGains, type Channels, MAX_BLOCK_FRAMES, type SendSink } from '../dsp'
import { LinearRamp, MIXER_SMOOTH_MS, RAMP_TO, smoothingFrames } from '../instrument'
import type { AudioBoard } from './audio-board'
import { MixFade } from './mix-fade'

const NO_SENDS_BLOCKED: ReadonlySet<string> = new Set()

/** A hand-back's two values, where the lane left the value and the value handed back, are finite numbers. */
const finitePair = (values: Float64Array): boolean => {
  const from = values[0] as number
  const to = values[1] as number
  return from - from === 0 && to - to === 0
}

/**
 * A track's send knobs: how much of it, after its fader, goes to each return track, in the order of the levels it was
 * given (`Object.entries`). The levels are in a typed array, so an automated send changes one in place, allocating nothing.
 * A level set from outside (`track/setSends`, an override, a lane handing its value back) ramps there over 10 ms (I2
 * decision 10, ADR-0004 "Rates and smoothing" rule 4); one the knobs did not have, or any before the first block, is taken at
 * once, and a curve (`setLevel`) is never smoothed.
 */
export class SendKnobs {
  ids: readonly string[] = []
  levels = new Float64Array(0)
  /** Each knob's ramp, and the block of it `levelLane` writes. */
  private ramps: LinearRamp[] = []
  private lanes: Float64Array[] = []
  /** Per knob, frames of the coming blocks whose curves carry its ramp (a lane handed its level back inside them). */
  private carry = new Float64Array(0)
  private readonly frames: number
  /** A block has been sent: a set ramps from now on. */
  private started = false
  /** A level handed to a ramp (a double passed to a call is boxed). */
  private readonly io = new Float64Array(1)

  constructor(sampleRate: number) {
    this.frames = smoothingFrames(MIXER_SMOOTH_MS, sampleRate)
  }

  /** Whether the knobs are these returns, in this order: a change of their levels only. */
  same(sends: Readonly<Record<string, number>>): boolean {
    const ids = this.ids
    let count = 0
    for (const id in sends) {
      if (ids[count] !== id) return false
      count++
    }
    return count === ids.length
  }

  set(sends: Readonly<Record<string, number>>): void {
    // The same returns in the same order (a level moved): the levels change in place, each ramping from where it is.
    const ids = this.ids
    const io = this.io
    if (this.same(sends)) {
      let count = 0
      for (const id in sends) {
        io[0] = sends[id] as number
        const level = io[0] as number
        // A level that is not a finite number is ignored, as a fader's is.
        if (level - level === 0) {
          this.levels[count] = level
          ;(this.ramps[count] as LinearRamp).set(io, 0, this.started)
          this.carry[count] = 0
        }
        count++
      }
      return
    }
    // Returns added or removed: a knob the track had keeps its ramp and ramps to its new level; a new one starts at its level.
    const entries = Object.entries(sends)
    const ramps: LinearRamp[] = []
    const lanes: Float64Array[] = []
    for (const [id, level] of entries) {
      io[0] = level
      const before = ids.indexOf(id)
      const ramp = before >= 0 ? (this.ramps[before] as LinearRamp) : new LinearRamp(this.frames, io, 0)
      if (before >= 0 && level - level === 0) ramp.set(io, 0, this.started)
      ramps.push(ramp)
      lanes.push(before >= 0 ? (this.lanes[before] as Float64Array) : new Float64Array(MAX_BLOCK_FRAMES))
    }
    // A knob the track had keeps its level when the new one is not a finite number.
    const previous = this.levels
    this.levels = Float64Array.from(entries, ([id, level]) => (level - level === 0 || ids.indexOf(id) < 0 ? level : (previous[ids.indexOf(id)] as number)))
    this.ids = entries.map(([id]) => id)
    this.ramps = ramps
    this.lanes = lanes
    this.carry = new Float64Array(entries.length)
  }

  /** Sets the level of the send to `returnId` to `values[index]` (a curve's frame: not smoothed); false when the track has no such send. */
  setLevel(returnId: string, values: Float64Array, index: number): boolean {
    const ids = this.ids
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] !== returnId) continue
      this.levels[i] = values[index]!
      // A curve that may carry a ramp's frames leaves it to `levelLane`, which knows the block's frames.
      if ((this.carry[i] as number) <= 0) (this.ramps[i] as LinearRamp).hold(values, index)
      return true
    }
    return false
  }

  /** A lane on the send to `returnId` stopping inside the coming block's planning horizon hands its level back, as `ChannelStrip.handBackVolumeAt`. */
  handBackAt(returnId: string, values: Float64Array, carry: number): void {
    const index = this.ids.indexOf(returnId)
    if (index < 0 || !finitePair(values)) return
    const ramp = this.ramps[index] as LinearRamp
    this.levels[index] = values[1] as number
    ramp.handBack(values, this.started || (values[2] as number) > 0)
    this.carry[index] = ramp.active ? carry : 0
  }

  /** The frames the send's running ramp plays `ahead` frames into the coming block, as `ChannelStrip.peekVolume`. */
  peekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    const index = this.ids.indexOf(returnId)
    const ramp = index < 0 ? undefined : this.ramps[index]
    if (ramp === undefined || !ramp.active) return false
    ramp.peek64(into, at, ahead, count)
    return true
  }

  /**
   * Knob `index`'s level for a block of `frames`: its ramp's frames while a set ramps, or undefined while the level holds
   * (`levels`). `curved`: a curve plays the send this block, which takes the level over and ends a ramp.
   */
  levelLane(index: number, frames: number, curved: boolean): Float64Array | undefined {
    this.started = true
    const ramp = this.ramps[index] as LinearRamp
    const carry = this.carry
    if (curved) {
      // A curve that carries the ramp's frames moves it on; any other takes the level over.
      if ((carry[index] as number) >= frames) {
        ramp.skip(frames)
        carry[index] = (carry[index] as number) - frames
        this.levels[index] = ramp.state[RAMP_TO] as number
      } else {
        // A lane writes on the send in this block (or none carries it): the ramp is over, the level follows the curve.
        carry[index] = 0
        ramp.hold(this.levels, index)
      }
      return undefined
    }
    carry[index] = 0
    if (!ramp.active) return undefined
    const lane = this.lanes[index] as Float64Array
    return ramp.fill64(lane, frames) ? lane : undefined
  }
}

/** A send's automation in the stretch being mixed: its curve, or none. Kept per return track, so a stretch allocates nothing. */
interface SendCurve {
  readonly returnId: string
  values: Float64Array | undefined
}

/** A return track a gate fades its sends to: blocked from or unblocked to while the track sends (I5 step 13). */
class SendFade {
  /** Where it goes: open (unblocked) or silent (blocked). */
  open: boolean
  readonly fade: MixFade

  /** A send about to close (`closes`) fades from open, one about to open from silence. */
  constructor(readonly returnId: string, sampleRate: number, closes: boolean) {
    this.fade = new MixFade(sampleRate, closes)
    this.open = !closes
  }
}

/**
 * The send path of one track, with the mute/solo decision applied: hands sound to the engine's board except for the
 * return tracks the engine has blocked. Send nodes inside the track's insert graph and its send knobs both go through it.
 *
 * A return the track sends to that it is blocked from, or unblocked to, while it plays fades over 5 ms (`SendFade`, a switch's
 * fade: `mix-fade.ts`), as the strip does; before the gate's first block, and for a send that was not there to be heard, the
 * block is taken at once. `startBlock` moves the fades on before anything of the block is sent (the engine calls it, through the
 * strip, before it mixes the block); while none moves the gate does what it did before the fades, bit for bit.
 */
class SendGate implements SendSink {
  private board: AudioBoard | null = null
  /** Return tracks that get nothing from this track right now (it is muted, or soloed out), once their fades are over. */
  blocked: ReadonlySet<string> = NO_SENDS_BLOCKED
  /** The return tracks this track sends to (its knobs' and its Send nodes'), as the engine last said. */
  private targets: readonly string[] = []
  /**
   * A fade per return a change of what is blocked has reached while the gate ran, kept to fade the next change (each goes where the
   * blocked set says, a block at a time); one at rest for a return the track no longer sends to is dropped at the next change.
   */
  private readonly fades: SendFade[] = []
  /** A fade moves in the block `startBlock` started: `add` reads the fades. */
  private moving = false
  /** A block has been started: a change of what is blocked fades from now on. */
  private started = false

  constructor(private readonly sampleRate: number) {}

  open(board: AudioBoard): this {
    this.board = board
    return this
  }

  /**
   * What is blocked from now on, of the returns in `targets`: a return newly blocked that the track sent to fades out, one
   * unblocked that it still sends to fades in, from the level its fade has reached; a send added or removed, or any change
   * before the first block, is taken at once. Called where a mute or solo changes, never per block; once a return has a fade
   * it allocates nothing (the probe's `strip/mute-fade` row sets it every 20 blocks).
   */
  setBlocked(blocked: ReadonlySet<string>, targets: readonly string[]): void {
    const before = this.blocked
    const beforeTargets = this.targets
    const fades = this.fades
    for (let f = 0; f < fades.length; f++) {
      const fade = fades[f] as SendFade
      fade.open = !blocked.has(fade.returnId)
    }
    if (this.started) {
      for (let t = 0; t < targets.length; t++) {
        const id = targets[t] as string
        const closes = blocked.has(id)
        if (closes === before.has(id)) continue
        let fade = this.fadeOf(id)
        // A send the track did not send through before: nothing was heard of it, so the change is taken at once.
        if (!beforeTargets.includes(id)) {
          if (fade !== null) fade.fade.snap(!closes)
          continue
        }
        if (fade === null) {
          fade = new SendFade(id, this.sampleRate, closes)
          fades.push(fade)
        }
        fade.open = !closes
      }
      // A fade at rest for a return the track no longer sends to: dropped, in place.
      let kept = 0
      for (let f = 0; f < fades.length; f++) {
        const fade = fades[f] as SendFade
        if (targets.includes(fade.returnId) || fade.fade.moving || !(fade.open ? fade.fade.open : fade.fade.silent)) fades[kept++] = fade
      }
      if (kept < fades.length) fades.length = kept
    }
    this.blocked = blocked
    this.targets = targets
  }

  /** The fade of the send to `returnId`, or null. */
  private fadeOf(returnId: string): SendFade | null {
    const fades = this.fades
    for (let f = 0; f < fades.length; f++) if ((fades[f] as SendFade).returnId === returnId) return fades[f] as SendFade
    return null
  }

  /** Moves every fade on by the block of `frames` to come; before the first block, takes the state at once. */
  startBlock(frames: number): void {
    const fades = this.fades
    if (!this.started) {
      this.started = true
      for (let f = 0; f < fades.length; f++) {
        const fade = fades[f] as SendFade
        fade.fade.snap(fade.open)
      }
      this.moving = false
      return
    }
    let moving = false
    for (let f = 0; f < fades.length; f++) {
      const fade = fades[f] as SendFade
      fade.fade.step(fade.open, frames)
      if (fade.fade.moving) moving = true
    }
    this.moving = moving
  }

  /** The fade of the send to `trackId` that moves in this block, or null. */
  private movingFade(trackId: string): MixFade | null {
    const fades = this.fades
    for (let f = 0; f < fades.length; f++) {
      const fade = fades[f] as SendFade
      if (fade.returnId === trackId) return fade.fade.moving ? fade.fade : null
    }
    return null
  }

  add(trackId: string, source: Channels, amount: number, frames: number, offset = 0): void {
    if (this.moving) {
      const fade = this.movingFade(trackId)
      if (fade !== null) {
        this.amount[0] = amount
        this.board?.addFaded(trackId, source, this.amount, fade.gains, frames, offset)
        return
      }
    }
    if (!this.blocked.has(trackId)) this.board?.add(trackId, source, amount, frames, offset)
  }

  /** `add` at offset 0 with the amount in `amount[0]` (`AudioBoard.addAmount`). */
  addAmount(trackId: string, source: Channels, amount: Float64Array, frames: number): void {
    if (this.moving) {
      const fade = this.movingFade(trackId)
      if (fade !== null) {
        this.board?.addFaded(trackId, source, amount, fade.gains, frames, 0)
        return
      }
    }
    if (!this.blocked.has(trackId)) this.board?.addAmount(trackId, source, amount, frames)
  }

  /** An amount handed to the board (a double passed to a call is boxed). */
  private readonly amount = new Float64Array(1)
}

/**
 * A track's place in the mix, after its insert graph: fader, pan, mute/solo and the level meter. The same for every
 * kind of track, so each runtime just hands its signal (its layout's channels) to `mixInto`.
 *
 * The strip is the converter slot between the track's layout and its destination's (ADR-0006 rule 5, the I3a plan's decision 4):
 * into a stereo destination a mono signal is panned and a stereo one balanced, both on `balanceGains`' curve (unity at centre, so a
 * mono track at centre is heard in both channels at the fader's level, as a mono patch on a stereo track is); into a mono
 * destination (`monoDestination`) a stereo signal is downmixed by the table and a mono one passes, at the fader's level, and the
 * pan, a position between two speakers, has nothing to move.
 *
 * A volume or pan set from outside (`setVolume`, `setPan`: a command, an override, a lane handing its value back) ramps over
 * 10 ms from where it is, as a parameter set from outside does (I2 decision 10, ADR-0004 "Rates and smoothing" rule 4), and is
 * taken at once before the strip's first block; a curve is never smoothed, and ends a ramp. Writing `volume` or `pan` itself
 * is the value at once (a track built, a curve's last frame).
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
  /**
   * Whether the track is heard in the output. Decided by the engine from every track's mute and solo, not here. A change fades
   * over 5 ms from the next block's start (`fade`), except before the strip's first block, which takes it at once.
   */
  audible = true
  /** Whether the destination `mixInto` adds to is one channel (a mono group bus), set by the engine from the bus's layout before every mix. */
  monoDestination = false
  private readonly gate: SendGate
  /** The fade between heard and not (I5 step 13, a switch's fade: `mix-fade.ts`), moved a block on by `startBlock`. */
  private readonly fade: MixFade
  /** `startBlock` has run: the first block's takes `audible` at once. */
  private fadeStarted = false
  /** `startBlock` ran for the block `mixInto` mixes next (the engine's call); without it, `mixInto` starts the block itself. */
  private blockStarted = false
  private peak = 0
  /** The fader's and the pan's ramps after a set from outside, and the block of each `mixInto` writes. */
  private readonly volumeRamp: LinearRamp
  private readonly panRamp: LinearRamp
  private readonly volumeLane = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly panLane = new Float64Array(MAX_BLOCK_FRAMES)
  /** The pan's two gains from `balanceGains`, written in place: a call that returned them as numbers would box them. */
  private readonly panGains = new Float64Array(2)
  /** The block's volume frame by frame (a curve, or a ramp), or undefined while it holds: `mixInto` decides it, the sends read it. */
  private volumeFrames: Float64Array | undefined = undefined
  /** A block has been mixed: a set ramps from now on. */
  private started = false
  /** A value handed to a ramp (a double passed to a call is boxed). */
  private readonly io = new Float64Array(1)
  /** Frames of the coming blocks whose curves carry the fader's or the pan's ramp (a lane handed its value back inside them). */
  private volumeCarry = 0
  private panCarry = 0

  constructor(volume: number, sampleRate: number) {
    this.volume = volume
    this.gate = new SendGate(sampleRate)
    this.fade = new MixFade(sampleRate, true)
    const frames = smoothingFrames(MIXER_SMOOTH_MS, sampleRate)
    const io = this.io
    io[0] = volume
    this.volumeRamp = new LinearRamp(frames, io, 0)
    io[0] = 0
    this.panRamp = new LinearRamp(frames, io, 0)
  }

  /**
   * The fader set from outside: a ramp from where it is (`volume` holds the new value at once for anything that reads it), at
   * once before the first block. Under a curve the curve stays the value: a block with one ends the ramp.
   */
  setVolume(value: number): void {
    const io = this.io
    io[0] = value
    this.setVolumeAt(io)
  }

  /** `setVolume` with the value in `values[0]` (a double passed to a call is boxed). A value that is not a finite number is ignored. */
  setVolumeAt(values: Float64Array): void {
    const value = values[0] as number
    if (value - value !== 0) return
    const io = this.io
    // Where the fader is: the ramp's last frame, or, with none running, the value written last (a track built, a curve's end).
    if (!this.volumeRamp.active) {
      io[0] = this.volume
      this.volumeRamp.hold(io, 0)
    }
    io[0] = value
    this.volume = value
    this.volumeRamp.set(io, 0, this.started)
    this.volumeCarry = 0
  }

  /** The pan set from outside, as `setVolume`. */
  setPan(value: number): void {
    const io = this.io
    io[0] = value
    this.setPanAt(io)
  }

  /** `setPan` with the value in `values[0]`; a value that is not a finite number is ignored. */
  setPanAt(values: Float64Array): void {
    const value = values[0] as number
    if (value - value !== 0) return
    const io = this.io
    if (!this.panRamp.active) {
      io[0] = this.pan
      this.panRamp.hold(io, 0)
    }
    io[0] = value
    this.pan = value
    this.panRamp.set(io, 0, this.started)
    this.panCarry = 0
  }

  /**
   * A lane on the fader stopping inside the coming block's planning horizon hands its value back: a ramp from `values[0]` to
   * `values[1]` after frame `values[2]`, whose frames the horizon's curve carries for its first `carry` frames (`peekVolume`), and
   * which, with no lane after it, runs on after it. Values that are not finite numbers are ignored. It ramps from the strip's first
   * block on, or inside it after a frame of the lane's (whole blocks plan the block before the first is mixed, I4a decision 13).
   */
  handBackVolumeAt(values: Float64Array, carry: number): void {
    if (!finitePair(values)) return
    this.volume = values[1] as number
    this.volumeRamp.handBack(values, this.started || (values[2] as number) > 0)
    this.volumeCarry = this.volumeRamp.active ? carry : 0
  }

  /** `handBackVolumeAt` for the pan. */
  handBackPanAt(values: Float64Array, carry: number): void {
    if (!finitePair(values)) return
    this.pan = values[1] as number
    this.panRamp.handBack(values, this.started || (values[2] as number) > 0)
    this.panCarry = this.panRamp.active ? carry : 0
  }

  /** The frames the fader's running ramp plays `ahead` frames into the coming block, into `into[at, at + count)`; false when none runs. */
  peekVolume(into: Float64Array, at: number, ahead: number, count: number): boolean {
    if (!this.volumeRamp.active) return false
    this.volumeRamp.peek64(into, at, ahead, count)
    return true
  }

  /** `peekVolume` for the pan. */
  peekPan(into: Float64Array, at: number, ahead: number, count: number): boolean {
    if (!this.panRamp.active) return false
    this.panRamp.peek64(into, at, ahead, count)
    return true
  }

  /**
   * Return tracks this one must not send to, of those it sends to (`targets`): the engine updates them when a mute or solo
   * changes. A send it is blocked from or unblocked to while it plays fades over 5 ms (`SendGate`).
   */
  setBlockedSends(ids: ReadonlySet<string>, targets: readonly string[]): void {
    this.gate.setBlocked(ids, targets)
  }

  /**
   * Moves the fades on by the block of `frames` about to be mixed (I5 step 13): the strip's, toward `audible`, and its sends'. The
   * engine calls it for every track before it mixes a block, whether the track then mixes or not (a track held while it builds),
   * so a fade counts frames and a Send node in the insert graph, which sends before the strip mixes, reads this block's gains. The
   * first call takes the state at once: a track made or loaded muted is silent from its first frame.
   */
  startBlock(frames: number): void {
    this.blockStarted = true
    if (!this.fadeStarted) {
      this.fadeStarted = true
      this.fade.snap(this.audible)
    } else this.fade.step(this.audible, frames)
    this.gate.startBlock(frames)
  }

  /** Where the track's Send nodes and send knobs deliver to: the engine's board behind this track's mute/solo gate. */
  sendsTo(board: AudioBoard): SendSink {
    return this.gate.open(board)
  }

  /**
   * Adds `signal` (its layout's channels: one or two) to the destination, scaled by the fader and panned or balanced by the pan
   * (`balanceGains` in `dsp/layout.ts` is the law): `left` and `right`, or, into a mono destination, `left` alone. A track that is
   * not audible adds nothing (and its meter reads zero), but the caller has already run its effects.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, signal: Channels): void {
    // The block's volume and pan, decided whether the track is heard or not, so a ramp runs on while it is muted: a curve, or
    // a ramp after a set from outside, or the value held.
    // A curve whose frames carry a ramp (a lane handed its value back in it) moves the ramp on under it.
    const io = this.io
    let volumeCurve = this.volumeCurve
    if (volumeCurve !== undefined) {
      if (this.volumeCarry >= frames) {
        this.volumeRamp.skip(frames)
        this.volumeCarry -= frames
        // The value set is the ramp's end, not the curve's last frame the engine wrote into `volume`.
        this.volume = this.volumeRamp.state[RAMP_TO] as number
      } else {
        // A lane writes on the fader in this block (or none carries it): the ramp is over, the value follows the curve.
        this.volumeCarry = 0
        io[0] = this.volume
        this.volumeRamp.hold(io, 0)
      }
    } else {
      this.volumeCarry = 0
      if (this.volumeRamp.active && this.volumeRamp.fill64(this.volumeLane, frames)) volumeCurve = this.volumeLane
    }
    let panCurve = this.panCurve
    if (panCurve !== undefined) {
      if (this.panCarry >= frames) {
        this.panRamp.skip(frames)
        this.panCarry -= frames
        this.pan = this.panRamp.state[RAMP_TO] as number
      } else {
        this.panCarry = 0
        io[0] = this.pan
        this.panRamp.hold(io, 0)
      }
    } else {
      this.panCarry = 0
      if (this.panRamp.active && this.panRamp.fill64(this.panLane, frames)) panCurve = this.panLane
    }
    this.volumeFrames = volumeCurve
    this.started = true
    // A strip mixed without the engine (a test) starts its own block.
    if (!this.blockStarted) this.startBlock(frames)
    this.blockStarted = false
    // Fading in or out: every frame through its gain. At rest the paths below, as before there was a fade.
    if (this.fade.moving) {
      this.mixFaded(left, right, offset, frames, signal, volumeCurve, panCurve)
      return
    }
    if (!this.audible) return
    if (this.monoDestination) {
      this.mixDown(left, offset, frames, signal, volumeCurve)
      return
    }
    // The balance curve is the layout module's (ADR-0006 rule 3): pan 0 is exactly 1/1, so a project that never touches
    // pan sounds as it did before there was one.
    const gains = this.panGains
    balanceGains(this.pan, gains)
    const leftGain = this.volume * (gains[0] as number)
    const rightGain = this.volume * (gains[1] as number)
    let peak = this.peak
    // The curves and the knobs in locals, each frame's pan and volume picked without `?.`/`??`: a number that is either a
    // curve's element or a field would be boxed every frame.
    const knobPan = this.pan, knobVolume = this.volume
    // A mono signal is heard in both channels, panned.
    const signalLeft = signal[0] as Float32Array, signalRight = (signal[1] ?? signalLeft) as Float32Array
    if (panCurve === undefined && volumeCurve !== undefined) {
      // Only the fader moves: the pan's gains once, as the loop below works them out (the same arithmetic).
      const panLeft = gains[0] as number
      const panRight = gains[1] as number
      for (let i = 0; i < frames; i++) {
        const volume = volumeCurve[i] as number
        const l = (signalLeft[i] as number) * (volume * panLeft)
        const r = (signalRight[i] as number) * (volume * panRight)
        left[offset + i] = (left[offset + i] ?? 0) + l
        right[offset + i] = (right[offset + i] ?? 0) + r
        peak = Math.max(peak, Math.abs(l), Math.abs(r))
      }
      this.peak = peak
      return
    }
    const curved = panCurve !== undefined || volumeCurve !== undefined
    for (let i = 0; i < frames; i++) {
      const pan = panCurve !== undefined ? (panCurve[i] as number) : knobPan
      const volume = volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume
      if (curved) balanceGains(pan, gains)
      const l = (signalLeft[i] as number) * (curved ? volume * (gains[0] as number) : leftGain)
      const r = (signalRight[i] as number) * (curved ? volume * (gains[1] as number) : rightGain)
      left[offset + i] = (left[offset + i] ?? 0) + l
      right[offset + i] = (right[offset + i] ?? 0) + r
      peak = Math.max(peak, Math.abs(l), Math.abs(r))
    }
    this.peak = peak
  }

  /** `mixInto` into a mono destination: the signal's average (a mono one as it is) at the fader's level, the pan left out. */
  private mixDown(into: Float32Array, offset: number, frames: number, signal: Channels, volumeCurve: Float64Array | undefined): void {
    const knobVolume = this.volume
    const signalLeft = signal[0] as Float32Array
    const signalRight = signal[1]
    let peak = this.peak
    for (let i = 0; i < frames; i++) {
      const volume = volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume
      // The average is rounded to float32 first, as a signal of one channel would be (`downmixInto`), so a stereo track into a mono bus equals the same track set to mono.
      const heard = signalRight !== undefined ? Math.fround(((signalLeft[i] as number) + (signalRight[i] as number)) * 0.5) : (signalLeft[i] as number)
      const l = heard * volume
      into[offset + i] = (into[offset + i] as number) + l
      peak = Math.max(peak, Math.abs(l))
    }
    this.peak = peak
  }

  /**
   * `mixInto` while the strip fades (`fade.moving`): the same arithmetic as its paths, each frame then times the fade's gain, so a
   * frame whose gain is 1 is what they add, bit for bit; the meter reads the faded signal. Into a mono destination as `mixDown`.
   */
  private mixFaded(left: Float32Array, right: Float32Array, offset: number, frames: number, signal: Channels, volumeCurve: Float64Array | undefined, panCurve: Float64Array | undefined): void {
    const fades = this.fade.gains
    const knobPan = this.pan, knobVolume = this.volume
    const signalLeft = signal[0] as Float32Array
    let peak = this.peak
    if (this.monoDestination) {
      const signalRight = signal[1]
      for (let i = 0; i < frames; i++) {
        const volume = volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume
        const heard = signalRight !== undefined ? Math.fround(((signalLeft[i] as number) + (signalRight[i] as number)) * 0.5) : (signalLeft[i] as number)
        const l = heard * volume * (fades[i] as number)
        left[offset + i] = (left[offset + i] as number) + l
        peak = Math.max(peak, Math.abs(l))
      }
      this.peak = peak
      return
    }
    const gains = this.panGains
    balanceGains(knobPan, gains)
    const leftGain = knobVolume * (gains[0] as number)
    const rightGain = knobVolume * (gains[1] as number)
    const signalRight = (signal[1] ?? signalLeft) as Float32Array
    const curved = panCurve !== undefined || volumeCurve !== undefined
    for (let i = 0; i < frames; i++) {
      const pan = panCurve !== undefined ? (panCurve[i] as number) : knobPan
      const volume = volumeCurve !== undefined ? (volumeCurve[i] as number) : knobVolume
      if (curved) balanceGains(pan, gains)
      const fade = fades[i] as number
      const l = (signalLeft[i] as number) * (curved ? volume * (gains[0] as number) : leftGain) * fade
      const r = (signalRight[i] as number) * (curved ? volume * (gains[1] as number) : rightGain) * fade
      left[offset + i] = (left[offset + i] as number) + l
      right[offset + i] = (right[offset + i] as number) + r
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
    const sendCurve = this.sendCurveOf(id)?.values
    // The level frame by frame: a curve, or a ramp after a set from outside (`SendKnobs.levelLane`).
    const ramped = knobs.levelLane(index, frames, sendCurve !== undefined)
    const curve = sendCurve ?? ramped
    // The fader frame by frame, as `mixInto` decided it for this block.
    const volumeCurve = this.volumeFrames
    if (!curve && !volumeCurve) {
      const amount = level * this.volume
      if (sends !== this.gate) { sends.add(id, signal, amount, frames); return }
      // Through the gate the amount goes in an array: worked out every block, it would be boxed as an argument.
      this.sendAmount[0] = amount
      this.gate.addAmount(id, signal, this.sendAmount, frames)
      return
    }
    const knobVolume = this.volume
    const knobLevel = level
    const signalLeft = signal[0] as Float32Array, signalRight = (signal[1] ?? signalLeft) as Float32Array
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
