import { type DspNode, LIVE_INPUTS } from '../dsp'
import type { RunningNode, RunningStage } from './executor'

/*
 * The routing nodes in a running stage (ADR-0008 rules 10 and 11, I4b decision 19): what each one's instance says it reads and writes
 * (`DspNode.live`), kept per stage copy where the walk and the silence rule read it.
 *
 * * **Read after its turn** (`runStage`): the first instance's `live` (a lifted node's instances make the same choice), into `lives`;
 *   where it changed, a walk is due at the block's end, and the masks it finds apply from the next block's start. A node reports what it
 *   goes to from the block its choice moved in and takes it a block later, so what it goes to has been woken and runs when it is heard.
 * * **Backward** (`dormancy.ts`): an input port not in its mask is no read, so what feeds only that port goes dormant (the selector, the
 *   crossfader at an end, the switch off). Its other reads (its parameters, its switch) are reads as any node's.
 * * **Forward** (`silence.ts`): an output port not in its mask is silent, a part that does not run for its readers (rule 8), which stop
 *   when their tail has passed (the router's other outputs, the switch off). An output it writes is silent when every input its mask
 *   reads is (silence passes through it); the node itself never stops by silence (`NodeDefinition.routing`), so it always reads its choice.
 * * **At a voice's start from silence** (`restartRouting`) its instances are reset, so a first block takes the choice at frame 0, at
 *   once, and the walk at that block's end finds what the new note chose.
 * * **At an install** (`refreshRouting`), at the adopt: the masks as the kept instances say them then, not as at the build.
 * * **At rest** (`routesAtRest`): every wired input of every routing node read, so a walk could take nothing away for their sake.
 *
 * Nothing here allocates in a block.
 */

/** `RunningRouting.lives` of a node that is no routing node. */
export const NO_LIVE = -1

/** A stage copy's routing nodes (`RunningStage.routing`): null where it has none. */
export interface RunningRouting {
  /** Per node of the stage, a routing node's ports at its last turn (`DspNode.live`); `NO_LIVE` for any other node. */
  readonly lives: Int32Array
  /** Per node, the bits of a routing node's wired inputs (`1 << p`); 0 for any other. */
  readonly wired: Int32Array
  /** The routing nodes, by their place in the stage. */
  readonly nodes: Int32Array
}

/** Reader `r` of a stage reads at input `port` now: always, unless `r` is a routing node whose mask leaves the port out. */
export const portRead = (routing: RunningRouting | null, r: number, port: number): boolean => {
  if (routing === null || port < 0 || port >= LIVE_INPUTS) return true
  const live = routing.lives[r] as number
  return live < 0 || (live & (1 << port)) !== 0
}

/** Every wired input of every routing node of the stage is read now: a walk takes nothing away for their sake (`dormancy.ts`'s `atRest`). */
export const routesAtRest = (stage: RunningStage): boolean => {
  const routing = stage.routing
  if (routing === null) return true
  const nodes = routing.nodes
  const lives = routing.lives
  const wired = routing.wired
  for (let k = 0; k < nodes.length; k++) {
    const n = nodes[k] as number
    const inputs = wired[n] as number
    if (((lives[n] as number) & inputs) !== inputs) return false
  }
  return true
}

/**
 * The stage starts from silence (a voice's start) or is reset (a steal): each routing node's instances back to their just-created state,
 * so its first block takes its choice at frame 0, at once (ADR-0008 rule 10), and its mask what a node just made reports (every port)
 * until its first turn, whose own mask then calls the walk at that block's end. Allocates nothing.
 */
export const restartRouting = (stage: RunningStage): void => {
  const routing = stage.routing
  if (routing === null) return
  const nodes = routing.nodes
  for (let k = 0; k < nodes.length; k++) {
    const n = nodes[k] as number
    const runs = (stage.nodes[n] as RunningNode).runs
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).reset()
    routing.lives[n] = liveOf(runs[0])
  }
}

/**
 * At an install's adopt, before its rest check and its walk: each routing node's mask as its instance says it now. A kept instance went on
 * running in the graph the build was made over, so its choice may have moved since the build took its mask; its walk must find what
 * the instance reads and writes from the next block, or it would leave what a fade goes to dormant. Allocates nothing.
 */
export const refreshRouting = (stage: RunningStage): void => {
  const routing = stage.routing
  if (routing === null) return
  const nodes = routing.nodes
  for (let k = 0; k < nodes.length; k++) {
    const n = nodes[k] as number
    routing.lives[n] = liveOf((stage.nodes[n] as RunningNode).runs[0])
  }
}

/** A routing node's instance's mask (`DspNode.live`), every port where it reports none. */
export const liveOf = (run: DspNode | undefined): number => {
  const live = run?.live
  return live === undefined ? ALL_PORTS : live
}

/** Every input and output port's bit. */
const ALL_PORTS = 0x3fffffff
