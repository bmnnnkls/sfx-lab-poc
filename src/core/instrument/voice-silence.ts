import type { RunningStage } from './executor'
import { outputSilent } from './silence'

/*
 * The buffers a voice adds into its shared stage (the `sum` boundaries' sources) that hold nothing but zeros, because the node writing
 * them does not run and has cleared them: it is off, dormant, or stopped by silence. Adding zeros changes no frame, so three places leave
 * them out: the sum of the voice's lanes (`LaneSum`), the instrument's sum of its voices, and the voice's peak.
 *
 * **Exact.** Every sum starts at +0 and only zeros are left out, so every sum is equal as a number. The sign of a zero can differ: a tiny
 * product rounded to a float32 is −0, and an added +0 would have made it +0. Two places make such a −0:
 *
 * * a voice's sum of its lanes. The instrument's sum, which starts at +0, makes it +0 again;
 * * a stolen voice's fade, which is applied to its sounding frames on their way into a boundary's target. There a −0 can stay, where the
 *   +0 of a silent voice added later used to make it +0.
 *
 * A buffer that is a use's boundary point is never left out: the use may write into it after its node's turn (`scope.ts`).
 */
export class VoiceSilence {
  /** Per buffer and lane (`buffer × lanes + lane`), 1 while that lane's copy of the buffer holds zeros; only read while `some` is 1. */
  readonly copies: Uint8Array
  /** Per buffer, 1 while every lane's does; only read while `some` is 1. */
  readonly whole: Uint8Array
  /** Some copy of some buffer holds zeros now. */
  some = 0

  constructor(
    /** The voice's stages, lane by lane. */
    private readonly stages: readonly RunningStage[],
    /** Per buffer, the voice stage's node that writes it, −1 for one that is never left out. */
    private readonly nodes: Int32Array,
  ) {
    this.copies = new Uint8Array(nodes.length * stages.length)
    this.whole = new Uint8Array(nodes.length)
  }

  /** After every lane's stage has run its part of the block: which buffers hold zeros. Allocates nothing. */
  read(): void {
    const { stages, nodes, copies, whole } = this
    const lanes = stages.length
    this.some = 0
    for (let b = 0; b < nodes.length; b++) {
      const n = nodes[b] as number
      let silent = 0
      for (let lane = 0; lane < lanes; lane++) {
        const zeros = n >= 0 && outputSilent(stages[lane] as RunningStage, n) ? 1 : 0
        copies[b * lanes + lane] = zeros
        silent += zeros
      }
      whole[b] = silent === lanes ? 1 : 0
      if (silent > 0) this.some = 1
    }
  }
}
