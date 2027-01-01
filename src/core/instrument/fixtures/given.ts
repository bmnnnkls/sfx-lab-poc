import type { DspNode, NodeIO, ParamFrame, ProcessContext } from '../../dsp'
import type { RunningNode } from '../executor'

/*
 * A test fixture (I4b step 6): what a node is given. A node that keeps its input in its state (a delay line, a reverb, a filter) plays
 * back whatever enters it, so a junction, a corner, a cut or a missing fade in at its input is a step there whatever the graph's output
 * is doing at the time. `givenTo` wraps the first instance's `process` and `reset` (an install keeps the instance, so the tap goes on
 * through it) and keeps the frames its audio input was given in the blocks it ran, laid end to end: what its state took in.
 */

export interface Given {
  /** How often it ran, and how often it was reset. */
  readonly calls: () => number
  readonly resets: () => number
  /** What it was given since its last reset, the blocks it ran laid end to end. */
  readonly last: () => Float32Array
  /**
   * The largest second difference |x[n] − 2x[n−1] + x[n−2]| of what it was given, in dBFS, from frame `from` of the frames it took in
   * since it was made: over each stretch between two resets, the blocks it ran laid end to end. A stretch after a reset starts from the
   * silence a reset leaves (two frames of it are put before the stretch), so an input that comes back at full level shows as a step.
   */
  readonly click: (from?: number) => number
}

/** The tap on `node`'s first instance, reading channel 0 of input `port` (see the header). */
export const givenTo = (node: RunningNode, port = 0): Given => {
  const run = node.runs[0] as DspNode
  const process = run.process.bind(run)
  const reset = run.reset.bind(run)
  // Each stretch: the frames given between two resets, and how many frames came before it.
  const stretches: Array<{ readonly frames: number[]; readonly before: number; readonly afterReset: boolean }> = [{ frames: [], before: 0, afterReset: false }]
  let calls = 0
  let resets = 0
  let total = 0
  run.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
    calls++
    const view = io.inputs[port]?.[0]
    const frames = (stretches[stretches.length - 1] as (typeof stretches)[number]).frames
    for (let i = 0; i < context.frames; i++) frames.push(view === undefined ? 0 : (view[i] as number))
    total += context.frames
    process(context, io, params)
  }
  run.reset = (): void => {
    resets++
    stretches.push({ frames: [], before: total, afterReset: true })
    reset()
  }
  return {
    calls: () => calls,
    resets: () => resets,
    last: () => Float32Array.from((stretches[stretches.length - 1] as (typeof stretches)[number]).frames),
    click: (from = 0) => {
      let largest = 0
      for (const stretch of stretches) {
        const x = stretch.afterReset ? [0, 0, ...stretch.frames] : stretch.frames
        const lead = stretch.afterReset ? 2 : 0
        for (let i = 2; i < x.length; i++) {
          if (stretch.before + i - lead < from) continue
          const d = Math.abs((x[i] as number) - 2 * (x[i - 1] as number) + (x[i - 2] as number))
          if (d > largest) largest = d
        }
      }
      return 20 * Math.log10(largest)
    },
  }
}
