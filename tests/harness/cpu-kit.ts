import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { edgeKitCases } from './kit-edges'
import { shaperKitCases } from './kit-shapers'
import { TRIALS, TRIAL_BLOCKS, WARM_UP_BLOCKS, trialBlocks } from './cpu-nodes'
import { type MeasuredRow, measuredRow, timeInterleaved } from './timing'

/*
 * The cost of the DSP kit's helpers (the band-limited step and ramp, the sine turn, the saturator, the halfband and the rest), as µs per 128-frame block, in Node on the native
 * runner like `cpu-nodes.ts`: a row for each helper, `kit/<name>`, each running the helper over a block of seeded input and
 * nothing else. Each file of helpers gives its cases (`kit-edges.ts`: the band-limited edges, the sine, the tan;
 * `kit-shapers.ts`: the saturator's ADAA and the halfbands).
 */

export { BLOCK_SIZE, SAMPLE_RATE }

// The warm-up, the fewest blocks in a trial, the trial count and the rule for a trial's length are the node runner's own
// (`cpu-nodes.ts`), so a kit row and a node row are timed alike: a trial lasts at least `MIN_TRIAL_MS`.

/** A helper ready to run: `run(blocks)` is the timed part, over blocks of `BLOCK_SIZE` frames, nothing allocated in it. */
export interface KitCase {
  /** `kit/<name>`. */
  readonly id: string
  /** What the row measures, in a few words (the input, the frames). */
  readonly what: string
  run(blocks: number): void
}

export interface KitRow extends MeasuredRow {
  readonly what: string
  readonly blocksPerTrial: number
}

/** The kit's cases, in the order of their rows. */
export const kitCases = (): KitCase[] => [...edgeKitCases(), ...shaperKitCases()]

/**
 * Every case warmed up, each probed for the blocks a trial needs to last at least `MIN_TRIAL_MS` (`trialBlocks`, as the node
 * runner does), then timed trial by trial across all of them (`timeInterleaved`): µs per block.
 */
export const measureKit = (): KitRow[] => {
  const cases = kitCases()
  for (const kitCase of cases) kitCase.run(WARM_UP_BLOCKS)
  const blocks = cases.map((kitCase) => {
    const start = performance.now()
    kitCase.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((kitCase, index) => () => kitCase.run(blocks[index] as number)), TRIALS)
  return cases.map((kitCase, index) => ({ ...measuredRow(kitCase.id, 'us/block', times[index] as number[], blocks[index] as number, 1000), what: kitCase.what, blocksPerTrial: blocks[index] as number }))
}
