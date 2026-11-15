/**
 * Channel layouts, their order, the downmix table and the pan curve (ADR-0006 rules 1, 3 and 7). Everything that has to
 * agree about "which channel is which" or "how a wide signal folds down" reads it here.
 */

/**
 * The channel layout of a signal (ADR-0006 rule 1). Only mono and stereo can be chosen in the UI; the others are types,
 * tables and tests until a spatial node declares them.
 */
export type Layout =
  | 'mono'
  | 'stereo'
  | 'quad'
  | '5.1'
  | '7.1'
  | '7.1.4'
  | { readonly ambix: number }
  | { readonly discrete: number }

/** The most channels a signal has (ADR-0006 rule 1). */
export const MAX_CHANNELS = 16

/** The channel names of each speaker layout, in the project's internal order (ADR-0006 rule 7). */
const SPEAKER_ORDER = {
  mono: ['M'],
  stereo: ['L', 'R'],
  quad: ['L', 'R', 'SL', 'SR'],
  '5.1': ['L', 'R', 'C', 'LFE', 'SL', 'SR'],
  '7.1': ['L', 'R', 'C', 'LFE', 'SL', 'SR', 'SBL', 'SBR'],
  '7.1.4': ['L', 'R', 'C', 'LFE', 'SL', 'SR', 'SBL', 'SBR', 'TFL', 'TFR', 'TBL', 'TBR'],
} as const satisfies Record<string, readonly string[]>

type SpeakerLayout = keyof typeof SPEAKER_ORDER

const isSpeakerLayout = (layout: Layout): layout is SpeakerLayout => typeof layout === 'string'

/** The number of channels of a layout (1 to 16). Throws a `RangeError` for an unknown name, an `ambix` order or a `discrete` count that does not fit. */
export const channelsOf = (layout: Layout): number => {
  if (isSpeakerLayout(layout)) {
    if (!Object.hasOwn(SPEAKER_ORDER, layout)) throw new RangeError(`unknown layout ${String(layout)}`)
    return SPEAKER_ORDER[layout].length
  }
  if ('ambix' in layout) {
    const channels = (layout.ambix + 1) * (layout.ambix + 1)
    if (!Number.isInteger(layout.ambix) || layout.ambix < 0 || channels > MAX_CHANNELS) throw new RangeError(`ambix order ${layout.ambix} does not fit in ${MAX_CHANNELS} channels`)
    return channels
  }
  if (!Number.isInteger(layout.discrete) || layout.discrete < 1 || layout.discrete > MAX_CHANNELS) throw new RangeError(`discrete(${layout.discrete}) is not 1 to ${MAX_CHANNELS} channels`)
  return layout.discrete
}

/**
 * The names of a layout's channels in the internal order (ADR-0006 rule 7): L R; L R SL SR; L R C LFE SL SR; 7.1 adds
 * SBL SBR; 7.1.4 adds TFL TFR TBL TBR. `ambix` is in ACN order (`ACN0`, `ACN1`, ...), `discrete` is `1`, `2`, ... Export and
 * the device edge map from this order.
 */
export const channelOrder = (layout: Layout): readonly string[] => {
  const count = channelsOf(layout)
  if (isSpeakerLayout(layout)) return SPEAKER_ORDER[layout]
  const names: string[] = []
  for (let c = 0; c < count; c++) names.push('ambix' in layout ? `ACN${c}` : `${c + 1}`)
  return names
}

/**
 * The layout a bare channel count stands for: mono at 1, stereo at 2, `discrete(n)` above. Four channels are not taken
 * for quad: they could as well be first-order ambisonics. A wire carries a count until a spatial node declares a layout.
 */
export const layoutOf = (channels: number): Layout => {
  if (channels === 1) return 'mono'
  if (channels === 2) return 'stereo'
  const layout: Layout = { discrete: channels }
  channelsOf(layout)
  return layout
}

// ---- The pan curve

// One curve, θ = (pan + 1) · π/4, two normalizations (ADR-0006 rule 3). The expressions are written so that their bits
// match the *Pan* node's and the channel strip's. A function that returns a number to a hot loop can box it, so
// `placeGains` and `balanceGains` write a caller-owned pair, which the *Pan* node and the strip use. The scalar functions
// are what they are built from; the module does not export them to the rest of the engine, so they stay out of hot loops.

/** The left gain of a mono source placed at `pan` (-1 hard left, 1 hard right): constant power, -3 dB at centre. The *Pan* node places. */
export const placeLeft = (pan: number): number => Math.cos(((pan + 1) * Math.PI) / 4)

/** The right gain of a mono source placed at `pan`: constant power, -3 dB at centre. */
export const placeRight = (pan: number): number => Math.sin(((pan + 1) * Math.PI) / 4)

/**
 * The left gain of a stereo source balanced at `pan`: the same curve scaled by √2, so exactly 1 at pan 0 (a project that
 * never touches pan sounds as it did before there was one). The channel strip's pan.
 */
export const balanceLeft = (pan: number): number => (pan === 0 ? 1 : Math.SQRT2 * Math.cos(((pan + 1) * Math.PI) / 4))

/** The right gain of a stereo source balanced at `pan`: exactly 1 at pan 0. */
export const balanceRight = (pan: number): number => (pan === 0 ? 1 : Math.SQRT2 * Math.sin(((pan + 1) * Math.PI) / 4))

/** Writes the left and right gains of `placeLeft` and `placeRight` into `out[0]` and `out[1]`. */
export const placeGains = (pan: number, out: Float64Array): void => {
  out[0] = placeLeft(pan)
  out[1] = placeRight(pan)
}

/** Writes the left and right gains of `balanceLeft` and `balanceRight` into `out[0]` and `out[1]`. */
export const balanceGains = (pan: number, out: Float64Array): void => {
  out[0] = balanceLeft(pan)
  out[1] = balanceRight(pan)
}

// ---- The downmix table

/**
 * A downmix as a matrix, `outChannels` rows of `inChannels` coefficients, row-major, channels in the internal order.
 * `average` marks stereo to mono, which `downmixInto` computes as `(L + R) * 0.5` like *Mono sum* and *Track in*.
 */
export interface DownmixMatrix {
  readonly inChannels: number
  readonly outChannels: number
  readonly coefficients: Float64Array
  readonly average: boolean
  /** Output `o` sums the taps `tapStart[o]` up to `tapStart[o + 1]`: the non-zero coefficients only, so a dropped channel is never read. */
  readonly tapStart: Int32Array
  readonly tapInput: Int32Array
  readonly tapGain: Float64Array
}

const withTaps = (inChannels: number, outChannels: number, coefficients: Float64Array, average: boolean): DownmixMatrix => {
  let count = 0
  for (let k = 0; k < coefficients.length; k++) if (coefficients[k] !== 0) count++
  const tapStart = new Int32Array(outChannels + 1), tapInput = new Int32Array(count), tapGain = new Float64Array(count)
  let t = 0
  for (let o = 0; o < outChannels; o++) {
    for (let c = 0; c < inChannels; c++) {
      const gain = coefficients[o * inChannels + c] as number
      if (gain === 0) continue
      tapInput[t] = c
      tapGain[t++] = gain
    }
    tapStart[o + 1] = t
  }
  return { inChannels, outChannels, coefficients, average, tapStart, tapInput, tapGain }
}

const H = Math.SQRT1_2

type Rows = readonly (readonly number[])[]

// The rows below are the "speakers" down-mix rules of the Web Audio API, https://www.w3.org/TR/webaudio/ section 4.5
// "Down Mixing Speaker Layouts" (2 to 1, 4 to 1, 5.1 to 1, 4 to 2, 5.1 to 2, 5.1 to 4; the LFE is dropped). 7.1 and 7.1.4
// are this project's extension, as the spec's matrices extend: the back pair is folded into the sides at √½, the heights
// into their floor pair at √½, then the 5.1 row applies. Columns are the input channels in the internal order.
const TO_MONO_2: Rows = [[0.5, 0.5]]
const TO_MONO_4: Rows = [[0.25, 0.25, 0.25, 0.25]]
const TO_MONO_6: Rows = [[H, H, 1, 0, 0.5, 0.5]]
const TO_STEREO_4: Rows = [
  [0.5, 0, 0.5, 0],
  [0, 0.5, 0, 0.5],
]
const TO_STEREO_6: Rows = [
  [1, 0, H, 0, H, 0],
  [0, 1, H, 0, 0, H],
]
const TO_QUAD_6: Rows = [
  [1, 0, H, 0, 0, 0],
  [0, 1, H, 0, 0, 0],
  [0, 0, 0, 0, 1, 0],
  [0, 0, 0, 0, 0, 1],
]
// 7.1 folded to 5.1: SBL into SL and SBR into SR at √½.
const FOLD_71: Rows = [
  [1, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 0, H, 0],
  [0, 0, 0, 0, 0, 1, 0, H],
]
// 7.1.4 folded to 7.1: TFL into L, TFR into R, TBL into SBL, TBR into SBR at √½.
const FOLD_714: Rows = [
  [1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0, 0],
  [0, 1, 0, 0, 0, 0, 0, 0, 0, H, 0, 0],
  [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, H, 0],
  [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, H],
]

/** `a` times `b` (apply `b` first), as rows. */
const multiply = (a: Rows, b: Rows): Rows => {
  const inner = b.length
  const cols = (b[0] as readonly number[]).length
  return a.map((row) =>
    Array.from({ length: cols }, (_, c) => {
      let sum = 0
      for (let k = 0; k < inner; k++) sum += (row[k] as number) * ((b[k] as readonly number[])[c] as number)
      return sum
    }),
  )
}

const matrixOf = (from: SpeakerLayout, rows: Rows, average = false): DownmixMatrix => {
  const inChannels = SPEAKER_ORDER[from].length
  const coefficients = new Float64Array(rows.length * inChannels)
  rows.forEach((row, o) => coefficients.set(row, o * inChannels))
  return withTaps(inChannels, rows.length, coefficients, average)
}

const TABLE = new Map<string, DownmixMatrix>()
const enter = (from: SpeakerLayout, to: SpeakerLayout, rows: Rows, average = false): void => {
  TABLE.set(`${from}>${to}`, matrixOf(from, rows, average))
}

enter('stereo', 'mono', TO_MONO_2, true)
enter('quad', 'mono', TO_MONO_4)
enter('quad', 'stereo', TO_STEREO_4)
enter('5.1', 'mono', TO_MONO_6)
enter('5.1', 'stereo', TO_STEREO_6)
enter('5.1', 'quad', TO_QUAD_6)
enter('7.1.4', '7.1', FOLD_714)
for (const [to, rows] of [['mono', TO_MONO_6], ['stereo', TO_STEREO_6], ['quad', TO_QUAD_6], ['5.1', null]] as const) {
  const row71 = rows ? multiply(rows, FOLD_71) : FOLD_71
  enter('7.1', to, row71)
  enter('7.1.4', to, multiply(row71, FOLD_714))
}

/** The identity-shaped matrix of Web Audio's discrete rule: the first `min(in, out)` channels copied, the rest dropped or zeroed. */
const discreteMatrix = (inChannels: number, outChannels: number): DownmixMatrix => {
  const coefficients = new Float64Array(outChannels * inChannels)
  for (let c = 0; c < Math.min(inChannels, outChannels); c++) coefficients[c * inChannels + c] = 1
  return withTaps(inChannels, outChannels, coefficients, false)
}

/** Mono into a wider input: 1 in every output channel (ADR-0006 rule 3). */
const everyChannelMatrix = (outChannels: number): DownmixMatrix => withTaps(1, outChannels, new Float64Array(outChannels).fill(1), false)

const layoutKey = (layout: Layout): string => (isSpeakerLayout(layout) ? layout : '')

/**
 * The matrix that takes `from` to `to`. The table holds the downmixes of a wider speaker layout into a narrower one:
 * stereo to mono; quad to mono and stereo; 5.1 to mono, stereo and quad; 7.1 to mono, stereo, quad and 5.1; 7.1.4 to mono, stereo, quad, 5.1 and 7.1. Any other
 * pair follows Web Audio's discrete rule: the first `min(in, out)` channels copied, the rest dropped or zeroed (the same
 * layout, anything with `ambix` or `discrete`, a narrower speaker layout into a wider one). The exception is mono into a
 * wider input: it is heard in every channel (ADR-0006 rule 3). Any other up-mix goes through a converter node. Look it up
 * once, outside the audio callback: a pair off the table makes its matrix here.
 */
export const downmixMatrix = (from: Layout, to: Layout): DownmixMatrix => {
  const keyFrom = layoutKey(from), keyTo = layoutKey(to)
  if (keyFrom !== '' && keyTo !== '') {
    const row = TABLE.get(`${keyFrom}>${keyTo}`)
    if (row) return row
  }
  const inChannels = channelsOf(from), outChannels = channelsOf(to)
  if (from === 'mono' && outChannels > 1) return everyChannelMatrix(outChannels)
  return discreteMatrix(inChannels, outChannels)
}

/**
 * Writes `frames` frames of `inputs` (planar, at least `matrix.inChannels` of them) through `matrix` into `outputs` (at
 * least `matrix.outChannels`). Only the non-zero coefficients are read, so a channel the table drops (the LFE, a discrete
 * channel past the output's width) never reaches the outputs, even as NaN or Infinity. Allocates nothing; `outputs` must
 * not alias `inputs`. Throws a `RangeError` before writing if there are too few channels.
 */
export const downmixInto = (matrix: DownmixMatrix, inputs: readonly Float32Array[], outputs: readonly Float32Array[], frames: number): void => {
  const { outChannels, tapStart, tapInput, tapGain } = matrix
  if (inputs.length < matrix.inChannels || outputs.length < outChannels) {
    throw new RangeError(`downmix needs ${matrix.inChannels} inputs and ${outChannels} outputs, got ${inputs.length} and ${outputs.length}`)
  }
  if (matrix.average) {
    const left = inputs[0] as Float32Array, right = inputs[1] as Float32Array, out = outputs[0] as Float32Array
    for (let i = 0; i < frames; i++) out[i] = ((left[i] as number) + (right[i] as number)) * 0.5
    return
  }
  for (let o = 0; o < outChannels; o++) {
    const out = outputs[o] as Float32Array
    const first = tapStart[o] as number, end = tapStart[o + 1] as number
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (let t = first; t < end; t++) sum += (tapGain[t] as number) * ((inputs[tapInput[t] as number] as Float32Array)[i] as number)
      out[i] = sum
    }
  }
}
