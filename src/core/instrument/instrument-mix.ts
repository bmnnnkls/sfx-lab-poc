import { type Channels, type DownmixMatrix, MAX_BLOCK_FRAMES, downmixMatrix, layoutOf } from '../dsp'
import type { VoiceRecipe } from './instrument-build'
import { type InstrumentPlan, sinkBufferOf } from './plan'
import type { BufferPool, PlanBuffer } from './pool'

/**
 * Which channel of a source of `from` channels a target channel of `to` adds: mono is heard in every channel, a narrower wider one
 * keeps its own channels (the table's discrete rule, L, R, 0, 0; ADR-0006 rule 3). Every target an instrument adds into is at least as
 * wide as what is added into it (the plan makes the voice sum, the boundaries and the mix as wide as their widest source).
 */
export const channelPairs = (from: number, to: number): Array<[number, number]> =>
  Array.from({ length: to }, (_, target) => [from === 1 ? 0 : target < from ? target : -1, target] as [number, number]).filter(([source]) => source >= 0)

/**
 * Where an instrument's voices, boundaries and shared sinks meet, as views of its pool (ADR-0006 rule 4): worked out once per build,
 * a part of it (`InstrumentBuild`), so the install that hands it to the `Instrument` does no work that grows with the plan.
 */
export interface InstrumentMix {
  /** The voice sum's channel each of a voice's `Voice.outputSources` is added into, in the same order. */
  readonly voiceTargets: readonly Float32Array[]
  /** The `sum` boundaries' target channel each of a voice's `Voice.boundarySources` is added into, in the same order. */
  readonly crossTargets: readonly Float32Array[]
  /** Every channel of every `sum` boundary's target, emptied before the voices add into them. */
  readonly crossChannels: readonly Float32Array[]
  /**
   * Each `sum` boundary's target, its channels in a list, in the plan's order: the shared stage's entries, which the instrument scans
   * for silence before that stage runs (ADR-0008 rule 9, `silence.ts`).
   */
  readonly entryChannels: ReadonlyArray<readonly Float32Array[]>
  /** The `newest` boundaries' targets, one channel each, in the plan's order; each voice's own buffers are `Voice.newestSources`. */
  readonly newestTargets: readonly Float32Array[]
  /** Each `newest` target in a list of its own, as `downmixInto` writes it. */
  readonly newestLists: ReadonlyArray<readonly Float32Array[]>
  /** Per `newest` boundary, the table's downmix of a wider voice output into its one channel (ADR-0006 rule 3); null for a one-channel one, copied. */
  readonly newestMatrices: ReadonlyArray<DownmixMatrix | null>
  /** One channel of a shared sink's input each, added into the mix's channel at the same place of `sinkTargets`. */
  readonly sinkSources: readonly Float32Array[]
  readonly sinkTargets: readonly Float32Array[]
  readonly voiceSum: readonly Float32Array[]
  /** Per channel of the mix, the voice sum's channel it starts from (one channel heard in every channel), or null: 0. */
  readonly mixFrom: ReadonlyArray<Float32Array | null>
  /** The instrument's output, its channels in a list made once (`Channels`): one for a mono patch. */
  readonly output: Channels
  /** The plan's sanitizing points before the shared stage, every channel: the voice sum, then each shared stage input (both kinds of boundary). */
  readonly sanitizeAt: readonly Float32Array[]
  /** The plan's sanitizing point after it: the instrument's mix, before the track's insert graph reads it; none without a shared sink. */
  readonly sanitizeMix: readonly Float32Array[]
  /**
   * Every channel of the global stage's outputs the shared stage reads (an input, a sum's source, a binding, a route), and a block of
   * frames of its own for each, at the same place: a block the instrument splits at its own events renders the global stage a segment
   * at a time, each from index 0, and the shared stage reads the whole block once, so each segment's frames are kept at their place in
   * the block and put back before the shared stage runs (I4a decision 13). Empty when the shared stage reads none.
   */
  readonly globalReads: readonly Float32Array[]
  readonly globalBlocks: readonly Float32Array[]
}

/** The global stage's output buffers that a node of the shared stage reads, in buffer order. */
const globalReadsOf = (plan: InstrumentPlan): number[] => {
  const written = new Set<number>()
  for (const node of plan.global.nodes) for (const buffer of node.outputs) if (buffer >= 0) written.add(buffer)
  const read = new Set<number>()
  const reads = (buffer: number): void => {
    if (written.has(buffer)) read.add(buffer)
  }
  for (const node of plan.shared.nodes) {
    node.inputs.forEach(reads)
    for (const sum of node.sums) sum.sources.forEach(reads)
    for (const table of node.tables) {
      table.bindings.forEach(reads)
      for (const route of table.routes) reads(route.source)
    }
  }
  return [...read].sort((a, b) => a - b)
}

/** An instrument's mix over `buffers`, the pool of its build, with its voices put together by `recipe`. */
export const instrumentMix = (plan: InstrumentPlan, buffers: BufferPool, recipe: VoiceRecipe): InstrumentMix => {
  const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
  const sinks = (stage: typeof plan.voice) => stage.nodes.flatMap((node, n) => (node.sink >= 0 ? [at(sinkBufferOf(stage, n))] : []))
  const sums = plan.boundaries.filter(({ kind }) => kind === 'sum')
  const newest = plan.boundaries.filter(({ kind }) => kind === 'newest')
  const voiceSum = buffers.channels(at(plan.voiceSum))
  const mix = buffers.channels(at(plan.mix))
  const pairs = channelPairs
  const { outputPairs, crossPairs } = recipe
  const crossTargets = sums.map(({ target }) => buffers.channels(at(target)))
  const newestTargets = newest.map(({ target }) => buffers.channel(at(target), 0))
  const sharedPairs = sinks(plan.shared).flatMap((buffer) => {
    const views = buffers.channels(buffer)
    return pairs(buffer.channels, mix.length).map(([source, target]) => ({ view: views[source] as Float32Array, target: mix[target] as Float32Array }))
  })
  const sinkSources = sharedPairs.map(({ view }) => view)
  const globalReads = globalReadsOf(plan).flatMap((buffer) => buffers.channels(at(buffer)))
  return {
    voiceTargets: outputPairs.map(({ target }) => voiceSum[target] as Float32Array),
    crossTargets: crossPairs.map(({ boundary, to }) => (crossTargets[boundary] as Float32Array[])[to] as Float32Array),
    crossChannels: crossTargets.flat(),
    entryChannels: crossTargets,
    newestTargets,
    newestLists: newestTargets.map((target) => [target]),
    newestMatrices: newest.map(({ source }) => (source < 0 || at(source).channels === 1 ? null : downmixMatrix(layoutOf(at(source).channels), 'mono'))),
    sinkSources,
    sinkTargets: sharedPairs.map(({ target }) => target),
    voiceSum,
    mixFrom: pairs(voiceSum.length, mix.length).reduce<Array<Float32Array | null>>((from, [source, target]) => {
      from[target] = voiceSum[source] as Float32Array
      return from
    }, mix.map(() => null)),
    output: mix,
    sanitizeAt: plan.sanitize.filter(({ kind }) => kind !== 'mix').flatMap(({ buffer }) => buffers.channels(at(buffer))),
    // With no shared sink the mix is a copy of the voice sum, already made finite: nothing to scan.
    sanitizeMix: sinkSources.length === 0 ? [] : plan.sanitize.filter(({ kind }) => kind === 'mix').flatMap(({ buffer }) => buffers.channels(at(buffer))),
    globalReads,
    globalBlocks: globalReads.map(() => new Float32Array(MAX_BLOCK_FRAMES)),
  }
}
