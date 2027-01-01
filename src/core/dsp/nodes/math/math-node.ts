import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, stretchEnd } from '../../block'
import { type DspNode, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type PortMeaning, type ProcessContext, tempoOf } from '../../types'

/** Wide bounds for an operand: math nodes work on frequencies, notes, gains and times alike. */
const BOUND = 100000

export interface Operand {
  readonly id: string
  readonly label: string
  /** What the operand is while nothing is wired into it. */
  readonly default: number
  /** What the operand's port means (ADR-0003); `value` unless it says otherwise. */
  readonly carries?: PortMeaning
}

/** What a rule may look at besides its operands: facts about the block being processed, updated before every `block`. */
export interface BlockInfo {
  /** The project's tempo in BPM. */
  tempo: number
}

/**
 * The operands of a run of frames, frame by frame, and where the rule writes its result for each: `a`, `b` and `c` hold
 * the first, second and third operand (the wired input's sample, or the held parameter), `out` the result as a double,
 * which the node then rounds to the buffer's precision and keeps finite. One set per node instance, made in `create`.
 */
export interface MathLanes {
  readonly a: Float64Array
  readonly b: Float64Array
  readonly c: Float64Array
  readonly out: Float64Array
}

/**
 * A rule with its settings and state. `run(from, to)` computes `out[i]` from `a[i]`, `b[i]` and `c[i]` for every frame
 * in `[from, to)`, in order: each rule writes its own loop, so the expression is compiled into it and no double crosses a
 * call (a call V8 doesn't inline passes a double boxed, and one shared per-sample call over 31 rules is never inlined:
 * ADR-0005 rule 1). A double the rule keeps from frame to frame lives in a typed array, since a closure's variable boxes
 * each double written to it. `block` reads the settings (and works out anything from them, such as a coefficient), so
 * `run` does no lookups; the node calls it before the first block and again whenever a setting or the tempo differs
 * from the one it last saw (ADR-0005 rule 3), and, while a setting has a buffer, once per stretch of 16 frames
 * (`MODULATION_BLOCK`) with the settings of the stretch's last frame (then `run` covers one stretch at a time), so the
 * output follows an automated setting at rule 3's cadence. `reset` puts the state `run` keeps back to what it was when the
 * rule was made, without allocating.
 */
export interface MathRule {
  readonly block?: () => void
  readonly run: (from: number, to: number) => void
  readonly reset?: () => void
}

/** What `make` gets to build a rule for one instance. */
export interface MathSetup {
  readonly sampleRate: number
  /** Says what the current block is like (the tempo). */
  readonly block: BlockInfo
  /** The held value of every parameter, inside its range, by index: what `block` reads. */
  readonly held: Float64Array
  /** The index in `held` of the parameter `id`. Asked once, here, not in the loop. */
  readonly indexOf: (id: string) => number
  /** Where `run` reads its operands and writes its results. */
  readonly lanes: MathLanes
}

export interface MathSpec {
  readonly type: string
  readonly label: string
  /** Up to three. Each is an input port and also a parameter of the same id (its value while the port is unwired). */
  readonly operands: readonly Operand[]
  /** What the output means (ADR-0003); `value` unless it says otherwise. */
  readonly carries?: PortMeaning
  /** Parameters that are not operands (a range, a step, a curve). */
  readonly extra?: readonly ParamSpec[]
  /** `false`: the node has state over time (a clock, a counter), so it makes no sense as a constant in a note graph. */
  readonly inNotes?: false
  /**
   * `true`: the output depends only on the operands and the parameters, with no state. With nothing wired into it and no
   * parameter under a buffer, the rule then runs once per block instead of once per sample; and the node can render in block
   * mode (`blockMode`, ADR-0005), which a rule with state can't.
   */
  readonly pure?: true
  /** What its `create` costs in build units (`NodeDefinition.buildUnits`), when more than a light node's. */
  readonly buildUnits?: (setup: NodeSetup) => number
  /**
   * The settings (by id) whose `block` works out something that costs from them: an `exp`, a `pow`, a `log`, a table.
   * Under a buffer on those alone, `block` runs once per stretch of `MODULATION_BLOCK` frames, with their values at its last
   * frame (ADR-0005 rule 3). Every other setting enters the output directly or through cheap arithmetic, and under a buffer
   * the rule takes it frame by frame, `block` before each.
   */
  readonly sampled?: readonly string[]
  /** Builds the rule for one instance. */
  readonly make: (setup: MathSetup) => MathRule
}

/** Below this in size a whole number is a small integer to V8 (31 bits), which a call takes without boxing. */
const SMALL_INTEGER = 0x40000000

/** Stands in for a buffer in the list of those a block runs under, so the list never holds anything else. */
const EMPTY = new Float32Array(0)

/**
 * An elementwise math node over buffers, so it works on constants, control signals and audio alike. An operand is the
 * buffer wired into its port, or, with nothing wired, its parameter (which can in turn be driven by its socket). The
 * result is never NaN or infinite.
 *
 * Parameters arrive in the `ParamFrame` by index, operands first and then the extras in the order of the spec. The node
 * holds them inside their ranges and keeps a parameter's last finite value
 * when it is handed one that isn't. With no buffer it reads each value once per block. An operand under a buffer takes
 * every frame's value (it is the signal). A setting under a buffer is read frame by frame too, `block` and the rule run a
 * frame at a time, unless every setting under a buffer is one the spec names `sampled` (a costly derive): then `block` runs
 * once per stretch of 16 frames with their values at its last frame, and the rule over the stretch (rule 3). The operands of
 * the block are gathered into the lanes and the rule runs over all of them at once when no setting varies.
 */
class MathNode implements DspNode {
  private readonly run: (from: number, to: number) => void
  private readonly derive: (() => void) | undefined
  private readonly forget: (() => void) | undefined
  private readonly block: BlockInfo = { tempo: 0 }
  private readonly lanes: MathLanes
  private readonly pure: boolean
  private readonly operands: number
  private readonly low: Float64Array
  private readonly high: Float64Array
  private readonly initial: Float64Array
  /** The held value of each parameter. */
  private readonly current: Float64Array
  /** The settings' values when `derive` last ran (the operands are not read by it). */
  private readonly seen: Float64Array
  /** The block's tempo, and the one `derive` last ran with: a field each, so no double is passed to a call. */
  private readonly tempo = new Float64Array(2)
  /** `derive` must run before the next sample: nothing has run yet, or the node was reset. */
  private stale = true
  /** The operands under a buffer in this block, and their buffers: refilled every call. */
  private readonly active: Int32Array
  private readonly activeBuffers: Float32Array[]
  /** The same for the settings (the parameters after the operands). */
  private readonly settings: Int32Array
  private readonly settingBuffers: Float32Array[]
  /** 1 for a setting the spec names `sampled`, by parameter index. */
  private readonly sampledSettings: Uint8Array

  constructor(spec: MathSpec, params: readonly ParamSpec[], setup: NodeSetup) {
    const at = new Map(params.map((param, index) => [param.id, index]))
    this.initial = Float64Array.from(params, (param) => param.default)
    this.current = Float64Array.from(this.initial)
    this.lanes = { a: new Float64Array(MAX_BLOCK_FRAMES), b: new Float64Array(MAX_BLOCK_FRAMES), c: new Float64Array(MAX_BLOCK_FRAMES), out: new Float64Array(MAX_BLOCK_FRAMES) }
    const rule = spec.make({
      sampleRate: setup.sampleRate,
      block: this.block,
      held: this.current,
      indexOf: (id) => at.get(id) ?? -1,
      lanes: this.lanes,
    })
    this.run = rule.run
    this.derive = rule.block
    this.forget = rule.reset
    this.pure = spec.pure === true
    this.operands = spec.operands.length
    this.low = Float64Array.from(params, (param) => param.min)
    this.high = Float64Array.from(params, (param) => param.max)
    this.seen = new Float64Array(params.length)
    this.active = new Int32Array(params.length)
    this.activeBuffers = params.map(() => EMPTY)
    this.settings = new Int32Array(params.length)
    this.settingBuffers = params.map(() => EMPTY)
    for (const id of spec.sampled ?? []) if (!(spec.extra ?? []).some((param) => param.id === id)) throw new Error(`${spec.type}: no setting ${id} to sample`)
    this.sampledSettings = Uint8Array.from(params, (param, index) => (index >= spec.operands.length && (spec.sampled ?? []).includes(param.id) ? 1 : 0))
  }

  reset(): void {
    this.forget?.()
    this.current.set(this.initial)
    this.stale = true
  }

  /** Runs the rule's `block` if a setting or the tempo (`tempo[0]`) changed since it last ran. */
  private refresh(): void {
    if (!this.derive) return
    const { current, seen, tempo } = this
    const now = tempo[0] as number
    let changed = this.stale || now !== tempo[1]
    for (let i = this.operands; i < current.length && !changed; i++) changed = current[i] !== seen[i]
    if (!changed) return
    this.stale = false
    tempo[1] = now
    seen.set(current)
    this.block.tempo = now
    this.derive()
  }

  /**
   * Fills operand `index`'s lane for frames `[0, frames)`: the wired input's samples (0 past its end, as v1 read it), or the
   * held parameter. A lane the rule has no operand for is left as it is.
   */
  private gather(lane: Float64Array, input: Float32Array | null, index: number, frames: number): void {
    if (index >= this.operands) return
    if (input) {
      const n = Math.min(frames, input.length)
      for (let i = 0; i < n; i++) lane[i] = input[i] as number
      for (let i = n; i < frames; i++) lane[i] = 0
      return
    }
    const value = this.current[index] as number
    for (let i = 0; i < frames; i++) lane[i] = value
  }

  /** The rule's results for frames `[0, frames)` into the buffer: rounded to its precision first, since a double that fits may still be Infinity once stored, and 0 for what isn't finite. */
  private emit(out: Float32Array, frames: number): void {
    const result = this.lanes.out
    for (let i = 0; i < frames; i++) {
      const value = Math.fround(result[i] as number)
      out[i] = Number.isFinite(value) ? value : 0
    }
  }

  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const { frames } = ctx
    this.tempo[0] = tempoOf(ctx)
    const { values, buffers } = params
    const { current, low, high, active, activeBuffers, settings, settingBuffers, operands, lanes } = this
    let varying = 0
    let settingsVary = 0
    for (let i = 0; i < current.length; i++) {
      const buffer = buffers[i]
      if (buffer) {
        if (i < operands) {
          active[varying] = i
          activeBuffers[varying++] = buffer
        } else {
          settings[settingsVary] = i
          settingBuffers[settingsVary++] = buffer
        }
      }
      // Whatever is not a finite number leaves the held value, as a feed or a curve that gave none did.
      const value = values[i] as number
      if (Number.isFinite(value)) current[i] = Math.min(high[i] as number, Math.max(low[i] as number, value))
    }
    this.refresh()

    const inA = io.inputs[0]?.[0] ?? null
    const inB = io.inputs[1]?.[0] ?? null
    const inC = io.inputs[2]?.[0] ?? null
    const { a, b, c } = lanes

    if (varying === 0 && settingsVary === 0) {
      if (this.pure && !inA && !inB && !inC) {
        // Nothing wired and no state: every sample of the block would be the same.
        a[0] = operands > 0 ? (current[0] as number) : 0
        b[0] = operands > 1 ? (current[1] as number) : 0
        c[0] = operands > 2 ? (current[2] as number) : 0
        this.run(0, 1)
        const result = Math.fround(lanes.out[0] as number)
        const value = Number.isFinite(result) ? result : 0
        // `fill` takes a small integer as it is (the common case: a default, a gate); any other double it would box (rule 1).
        if (Number.isInteger(value) && Math.abs(value) < SMALL_INTEGER && !Object.is(value, -0)) out.fill(value, 0, frames)
        else for (let i = 0; i < frames; i++) out[i] = value
        return
      }
      this.gather(a, inA, 0, frames)
      this.gather(b, inB, 1, frames)
      this.gather(c, inC, 2, frames)
      this.run(0, frames)
      this.emit(out, frames)
      return
    }

    this.processVarying(out, inA, inB, inC, frames, varying, settingsVary)
  }

  /**
   * A block with a parameter under a buffer, apart from `process` so that its no-buffer path stays as it was for the
   * optimiser (one `process` serves every rule). The operands, frame by frame: a wired input as it is, an operand under a
   * buffer from it, the held value otherwise; then the rule over the block when no setting varies, a stretch at a time when
   * only `sampled` settings do, and a frame at a time otherwise.
   */
  private processVarying(out: Float32Array, inA: Float32Array | null, inB: Float32Array | null, inC: Float32Array | null, frames: number, varying: number, settingsVary: number): void {
    const { current, low, high, active, activeBuffers, settings, settingBuffers, lanes } = this
    const { a, b, c } = lanes
    this.gather(a, inA, 0, frames)
    this.gather(b, inB, 1, frames)
    this.gather(c, inC, 2, frames)
    for (let k = 0; k < varying; k++) {
      const p = active[k] as number
      // A wired input wins over its parameter, buffer or not.
      if ((p === 0 && inA) || (p === 1 && inB) || (p === 2 && inC)) continue
      this.follow(p === 0 ? a : p === 1 ? b : c, activeBuffers[k] as Float32Array, p, frames)
    }
    if (settingsVary === 0) {
      this.run(0, frames)
      this.emit(out, frames)
      return
    }
    const sampledSettings = this.sampledSettings
    let direct = false
    for (let k = 0; k < settingsVary; k++) if (sampledSettings[settings[k] as number] === 0) direct = true
    if (direct) {
      // A setting that enters the output directly: `block` and the rule a frame at a time, each frame with its own settings.
      for (let i = 0; i < frames; i++) {
        for (let k = 0; k < settingsVary; k++) {
          const value = (settingBuffers[k] as Float32Array)[i] as number
          if (!Number.isFinite(value)) continue
          const p = settings[k] as number
          current[p] = Math.min(high[p] as number, Math.max(low[p] as number, value))
        }
        this.refresh()
        this.run(i, i + 1)
      }
      this.emit(out, frames)
      return
    }
    // Only costly settings under a buffer: `block` once per stretch, with the settings of its last frame, and the rule over the stretch.
    for (let start = 0; start < frames; start += MODULATION_BLOCK) {
      const end = stretchEnd(start, frames)
      for (let k = 0; k < settingsVary; k++) {
        const value = (settingBuffers[k] as Float32Array)[end] as number
        if (!Number.isFinite(value)) continue
        const p = settings[k] as number
        current[p] = Math.min(high[p] as number, Math.max(low[p] as number, value))
      }
      this.refresh()
      this.run(start, end + 1)
    }
    this.emit(out, frames)
  }

  /**
   * Fills an unwired operand's lane from its buffer, frame by frame: each finite frame held inside the range, a frame that
   * isn't leaving the value before it. The operand holds the last one after the block.
   */
  private follow(lane: Float64Array, buffer: Float32Array, p: number, frames: number): void {
    const current = this.current
    const lowest = this.low[p] as number
    const highest = this.high[p] as number
    let value = current[p] as number
    for (let i = 0; i < frames; i++) {
      const frame = buffer[i] as number
      if (Number.isFinite(frame)) value = Math.min(highest, Math.max(lowest, frame))
      lane[i] = value
    }
    current[p] = value
  }
}

export const mathNode = (spec: MathSpec): NodeDefinition => {
  const params: ParamSpec[] = [
    ...spec.operands.map((operand) => ({
      id: operand.id,
      label: operand.label,
      min: -BOUND,
      max: BOUND,
      default: operand.default,
      bindingsOnly: true as const,
    })),
    // An enum is picked, not ramped (ADR-0005).
    ...(spec.extra ?? []).map((param) => (param.options === undefined ? param : { ...param, smoothMs: 0 })),
  ]
  return {
    type: spec.type,
    label: spec.label,
    inputs: spec.operands.map(({ id, label, carries }) => ({ id, label, kind: 'audio' as const, carries: carries ?? 'value' })),
    outputs: [{ id: 'out', label: 'Out', kind: 'audio' as const, carries: spec.carries ?? 'value' }],
    params,
    global: true,
    ...(spec.inNotes === false ? {} : { inNotes: true as const }),
    channels: 'mono',
    // A rule with state (a smoother, a sample and hold, the stateful logic) keeps it from its inputs: one frame can't stand for
    // the frames it skipped, so only a pure rule renders in block mode (ADR-0005), and it needs nothing for it: its frame is the
    // rule on its operands' and settings' last frames.
    ...(spec.pure === true ? { blockMode: true as const } : {}),
    ...(spec.buildUnits === undefined ? {} : { buildUnits: spec.buildUnits }),
    create: (setup) => new MathNode(spec, params, setup),
  }
}
