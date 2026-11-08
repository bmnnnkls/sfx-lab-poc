import { clamp } from '../../../shared'
import { type DspNodeV2, type NodeDefinitionV2, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpecV2, type PortMeaning, type ProcessContextV2, tempoOf } from '../../types'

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

/** The per-sample rule of a math node; it may keep state in its closure (one closure per node instance). */
export type MathFn = (a: number, b: number, c: number) => number

/**
 * A rule with settings and state. `block` reads the settings (and works out anything from them, such as a coefficient)
 * into the closure, so `sample` does no lookups; the node calls it before the first block and again whenever a setting
 * or the tempo differs from the one it last saw (ADR-0005 rule 3), frame by frame while a setting has a buffer, so the
 * output follows an automated setting. `reset` puts the state `sample` keeps back to what it was when the rule was made,
 * without allocating.
 */
export interface MathRule {
  readonly block?: () => void
  readonly sample: MathFn
  readonly reset?: () => void
}

/** What `make` gets to build a rule for one instance. */
export interface MathSetup {
  readonly sampleRate: number
  /** Says what the current block is like (the tempo). */
  readonly block: BlockInfo
  /** A reader of the parameter `id`: its current value, held inside the parameter's range. Made once, here, not in the loop. */
  readonly read: (id: string) => () => number
}

export interface MathSpec {
  readonly type: string
  readonly label: string
  /** Up to three. Each is an input port and also a parameter of the same id (its value while the port is unwired). */
  readonly operands: readonly Operand[]
  /** What the output means (ADR-0003); `value` unless it says otherwise. */
  readonly carries?: PortMeaning
  /** Parameters that are not operands (a range, a step, a curve). */
  readonly extra?: readonly ParamSpecV2[]
  /** `false`: the node has state over time (a clock, a counter), so it makes no sense as a constant in a note graph. */
  readonly inNotes?: false
  /**
   * `true`: the output depends only on the operands and the parameters, with no state. With nothing wired into it and no
   * parameter under a buffer, the rule then runs once per block instead of once per sample.
   */
  readonly pure?: true
  /** Builds the rule for one instance. A rule that reads settings or keeps state returns a `MathRule`; a bare function is a rule without either. */
  readonly make: (setup: MathSetup) => MathFn | MathRule
}

/** Stands in for a buffer in the list of those a block runs under, so the list never holds anything else. */
const EMPTY = new Float32Array(0)

/**
 * An elementwise math node over buffers, so it works on constants, control signals and audio alike. An operand is the
 * buffer wired into its port, or, with nothing wired, its parameter (which can in turn be driven by its socket). The
 * result is never NaN or infinite.
 *
 * Parameters arrive in the `ParamFrame` by index, operands first and then the extras in the order of the spec. The node
 * holds them inside their ranges, as the v1 node's storage did (`Params.set`), and keeps a parameter's last finite value
 * when it is handed one that isn't. A parameter under a buffer takes that frame's value, so the node then runs frame by
 * frame; with none it reads each value once per block.
 */
class MathNode implements DspNodeV2 {
  private readonly fn: MathFn
  private readonly derive: (() => void) | undefined
  private readonly forget: (() => void) | undefined
  private readonly block: BlockInfo = { tempo: 0 }
  private readonly pure: boolean
  private readonly operands: number
  private readonly low: Float64Array
  private readonly high: Float64Array
  private readonly initial: Float64Array
  /** The held value of each parameter. */
  private readonly current: Float64Array
  /** The settings' values when `derive` last ran (the operands are not read by it). */
  private readonly seen: Float64Array
  private seenTempo = 0
  /** `derive` must run before the next sample: nothing has run yet, or the node was reset. */
  private stale = true
  /** The parameters under a buffer in this block, and their buffers: refilled every call, `varying` of them. */
  private readonly active: Int32Array
  private readonly activeBuffers: Float32Array[]

  constructor(spec: MathSpec, params: readonly ParamSpecV2[], setup: NodeSetup) {
    const at = new Map(params.map((param, index) => [param.id, index]))
    this.initial = Float64Array.from(params, (param) => param.default)
    this.current = Float64Array.from(this.initial)
    const current = this.current
    const rule = spec.make({
      sampleRate: setup.sampleRate,
      block: this.block,
      read: (id) => {
        const index = at.get(id) ?? -1
        return () => current[index] ?? 0
      },
    })
    this.fn = typeof rule === 'function' ? rule : rule.sample
    this.derive = typeof rule === 'function' ? undefined : rule.block
    this.forget = typeof rule === 'function' ? undefined : rule.reset
    this.pure = spec.pure === true
    this.operands = spec.operands.length
    this.low = Float64Array.from(params, (param) => param.min)
    this.high = Float64Array.from(params, (param) => param.max)
    this.seen = new Float64Array(params.length)
    this.active = new Int32Array(params.length)
    this.activeBuffers = params.map(() => EMPTY)
  }

  reset(): void {
    this.forget?.()
    this.current.set(this.initial)
    this.stale = true
  }

  /** Runs the rule's `block` if a setting or the tempo changed since it last ran. */
  private refresh(tempo: number): void {
    if (!this.derive) return
    const { current, seen } = this
    let changed = this.stale || tempo !== this.seenTempo
    for (let i = this.operands; i < current.length && !changed; i++) changed = current[i] !== seen[i]
    if (!changed) return
    this.stale = false
    this.seenTempo = tempo
    seen.set(current)
    this.block.tempo = tempo
    this.derive()
  }

  process(ctx: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const { frames } = ctx
    const tempo = tempoOf(ctx)
    const { values, buffers } = params
    const { current, low, high, active, activeBuffers, operands } = this
    let varying = 0
    let settingsVary = false
    for (let i = 0; i < current.length; i++) {
      const buffer = buffers[i]
      if (buffer) {
        active[varying] = i
        activeBuffers[varying++] = buffer
        if (i >= operands) settingsVary = true
      }
      // Whatever is not a finite number leaves the held value, as a feed or a curve that gave none did.
      const value = values[i] as number
      if (Number.isFinite(value)) current[i] = clamp(value, low[i] as number, high[i] as number)
    }
    this.refresh(tempo)

    const fn = this.fn
    const inA = io.inputs[0]?.[0] ?? null
    const inB = io.inputs[1]?.[0] ?? null
    const inC = io.inputs[2]?.[0] ?? null

    if (varying === 0) {
      const a = operands > 0 ? (current[0] as number) : 0
      const b = operands > 1 ? (current[1] as number) : 0
      const c = operands > 2 ? (current[2] as number) : 0
      if (this.pure && !inA && !inB && !inC) {
        // Nothing wired and no state: every sample of the block would be the same.
        const result = Math.fround(fn(a, b, c))
        out.fill(Number.isFinite(result) ? result : 0, 0, frames)
        return
      }
      for (let i = 0; i < frames; i++) {
        // Rounded to the buffer's precision first: a double that fits may still be Infinity once stored.
        const result = Math.fround(fn(inA ? (inA[i] ?? 0) : a, inB ? (inB[i] ?? 0) : b, inC ? (inC[i] ?? 0) : c))
        out[i] = Number.isFinite(result) ? result : 0
      }
      return
    }

    for (let i = 0; i < frames; i++) {
      for (let k = 0; k < varying; k++) {
        const value = (activeBuffers[k] as Float32Array)[i] as number
        if (!Number.isFinite(value)) continue
        const p = active[k] as number
        current[p] = clamp(value, low[p] as number, high[p] as number)
      }
      if (settingsVary) this.refresh(tempo)
      const a = inA ? (inA[i] ?? 0) : operands > 0 ? (current[0] as number) : 0
      const b = inB ? (inB[i] ?? 0) : operands > 1 ? (current[1] as number) : 0
      const c = inC ? (inC[i] ?? 0) : operands > 2 ? (current[2] as number) : 0
      const result = Math.fround(fn(a, b, c))
      out[i] = Number.isFinite(result) ? result : 0
    }
  }
}

export const mathNode = (spec: MathSpec): NodeDefinitionV2 => {
  const params: ParamSpecV2[] = [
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
    blockMode: true,
    create: (setup) => new MathNode(spec, params, setup),
  }
}
