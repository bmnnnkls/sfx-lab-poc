import { type DownmixMatrix, MAX_BLOCK_FRAMES, type NodeIO } from '../dsp'
import type { RunningNode, RunningStage } from './executor'
import {
  ENTERING,
  FRESH,
  LEAVING,
  OFF,
  RUNNING,
  type RunningSwitch,
  SCOPE_LEFT,
  SCOPE_PASS,
  SCOPE_SLOTS,
  SWITCH_DIRTY,
  SWITCH_STATE,
  type SumAlias,
  type SwitchInputs,
  firstRead,
  passing,
  refreshAlias,
  scopeCommit,
  scopeGains,
  scopePassed,
  stopInside,
  stopInsideLongAgo,
  wakeInside,
} from './switch'
import { type RunningBypass, feedLines, mixPairs, passPairs } from './switch-bypass'

/*
 * Module uses at runtime (ADR-0008 rules 12 to 18, I4b decisions 3 and 4, "Module uses as scopes"): each use's part in a stage copy is a
 * switch (`RunningSwitch`, read like a node's: its stored value, a set, a curve, or the wires into its socket) of a stand-in node that
 * has no instances, in the stage's switches and found by the use's flat id. Its fade, its leftover and its first read are a node's
 * (`scopeGains` and `scopeCommit` are `fadeOutputs` split in two: the gains worked out once a block, applied to each point).
 *
 * **A point's buffer always holds what the readers outside the use read** (`PlanPoint`). Right after its producer's turn, run or skipped,
 * each use on it that is not plainly running treats the buffer as a node's switch treats its own output (`chainOps`): the fade in place,
 * the crossfade to the bypass source in place, one clear when it stops with silence for its leftover, the pass written into it each block
 * while it is bypassed. Uses nested on one buffer go innermost first, each on what the one inside left (a chain of points). So every read
 * from outside the use, in this stage or a later one, at any time in the block, reads the buffer as it is. While every use on a buffer is
 * plainly running nothing is done.
 *
 * **A reader inside the use** that reads one of its points (`PlanPoint.readers`) is the one exception, only while the use fades: the frames
 * from before the fade are kept in a scratch of the point and swapped in around that reader's turn (`swapIn`, `swapOut`), so the use fades
 * once, at its boundary.
 *
 * **The inside of an off use is off, by membership**: every node inside it is skipped whatever its own switch says and whether it has one,
 * and every buffer it writes is cleared once (`gateNode`); a latency line inside it is not fed, so it plays silence when the use wakes. A
 * *Send* inside a fading use fades its input with the use's boundary, and a sink inside one is faded in place (a `sink` point) or through
 * an input of its own (`PlanSinkInput`). Nothing allocates in a block.
 */

/** `RunningScopes.flags`: a use around the node is to be read as in a first block; one is off (skip it); its points have work after its
 * turn (or it is a sink with an input of its own); it reads a point from inside a fading use (swap); a use around it fades its inputs. */
export const SCOPE_FIRST = 1
export const SCOPE_GATE = 2
export const SCOPE_AFTER = 4
export const SCOPE_SWAP = 8
export const SCOPE_FADE_IN = 16

/** `RunningPoint.kind`, from `PlanPoint.kind`. */
export const POINT_PORT = 0
export const POINT_CROSSING = 1
export const POINT_SINK = 2

/** `RunningChain.state`: its buffer may hold frames (its producer's or a boundary's); it is silent, cleared since. */
const WRITTEN = 0
const SILENT = 1

/** `RunningScopes.fadeKind`: what a use's fade does to the node's inputs: nothing; the inner input fade (it keeps its input in its state,
 * or has a latency line); the boundary's fade (a *Send*: what it hands out of the graph is heard as the use's outputs are). */
export const FADE_NONE = 0
export const FADE_INNER = 1
export const FADE_EXIT = 2

/** A boundary point in a stage copy (`PlanPoint`): its use, its kind, and the pair passing to it here. */
export interface RunningPoint {
  readonly scope: number
  readonly kind: number
  /** The pair whose output is this point (its line this copy's), null where none is built. */
  readonly bypass: RunningBypass | null
  /** The sum that writes its pair's input (an input wired from more than one outer source, `PlanScope.bypass.sums`). */
  readonly sums: readonly ScopeSum[]
  /** Its pair has a line, fed every block the use is not inside an off one (`switch-bypass.ts`). */
  readonly latent: boolean
  /** The frames its buffer held before this point's fade, for its readers inside (`PlanPoint.readers`); null without readers. */
  readonly pre: readonly Float32Array[] | null
  /** The uses of the stage around its use: its line takes their inner input fade, as a node's inside them does (`gainsAround`). */
  readonly outer: Int32Array
}

/** A pair input's sum: each source added channel by channel (a mono one in every channel), or through its downmix (`PlanSum`). */
export interface ScopeSum {
  readonly targets: readonly Float32Array[]
  readonly sources: ReadonlyArray<readonly Float32Array[]>
  readonly downmix: ReadonlyArray<DownmixMatrix | null>
}

/** The points on one buffer in a stage copy, innermost use first, and what the buffer holds. */
export interface RunningChain {
  readonly views: readonly Float32Array[]
  readonly points: readonly RunningPoint[]
  readonly producer: number
  /** The producer's own switch, null without one: a point that writes the buffer leaves it to clear when it next skips the producer. */
  readonly producerSwitch: RunningSwitch | null
  /** The uses around the producer, outermost first. */
  readonly around: Int32Array
  /** Per use of the stage, its point's place on the chain, -1 for none. */
  readonly levelOf: Int32Array
  /** `WRITTEN` or `SILENT`; a copy a build made starts as `WRITTEN` (to be worked out). */
  state: number
  /** Per point, 1 once its `pre` holds this block's frames from before the fades (`snapshot`). */
  readonly taken: Uint8Array
  /** Some point has readers inside. */
  readonly read: boolean
}

/** A sink's input of its own (`PlanSinkInput`): its input's views, and the views the mix reads. */
export interface RunningSinkInput {
  readonly input: readonly Float32Array[]
  readonly views: readonly Float32Array[]
}

/**
 * A sum of a reader outside some uses with a source that is a point of theirs here: the source is left out (its flag in `skip`, as an off
 * node's cleared output is, `RunningSum.skip`) while the outermost of those uses that is not plainly running is off and leaves silence.
 */
export interface ScopeSkip {
  readonly skip: Uint16Array
  readonly k: number
  readonly alias: SumAlias | null
  readonly chain: number
  /** The places on the chain of the uses the reader is outside of, outermost first. */
  readonly crossed: Int32Array
}

/** A use's part in a stage copy, and what the stage reads of them (`RunningStage.scopes`). */
export interface RunningScopes {
  /** One stand-in node per use here, its switch the use's (`RunningNode.switch`), in the plan's order (outermost first). */
  readonly nodes: readonly RunningNode[]
  readonly switches: readonly RunningSwitch[]
  /** Per use, its members' indices in the stage. */
  readonly members: ReadonlyArray<readonly number[]>
  /** Per node of the stage, the uses around it (outermost first), null for none. */
  readonly around: ReadonlyArray<Int32Array | null>
  /** Per node of the stage, the chains it writes, null for none. */
  readonly produces: ReadonlyArray<Int32Array | null>
  readonly chains: readonly RunningChain[]
  /** Per node of the stage, its reads from inside a use of a point: pairs of a chain's index and the place on it of its innermost use. */
  readonly swaps: ReadonlyArray<Int32Array | null>
  /** Per node inside a use, every view it writes (its outputs, its sums' targets, a sink's input of its own): cleared once when it stops. */
  readonly writes: ReadonlyArray<readonly Float32Array[] | null>
  /** Per node, 1 while what it wrote may be in those views: set when a use around it stops, cleared by the clear (`gateNode`). */
  readonly dirty: Uint8Array
  /** Per node, `FADE_NONE`, `FADE_INNER` or `FADE_EXIT`. */
  readonly fadeKind: Uint8Array
  /** Per node, a sink's input of its own (`PlanSinkInput`), null for the others. */
  readonly sinks: ReadonlyArray<RunningSinkInput | null>
  /** Per node of the stage, `SCOPE_FIRST`, `SCOPE_GATE`, `SCOPE_AFTER`, `SCOPE_SWAP`, `SCOPE_FADE_IN` (`flagNode`). */
  readonly flags: Uint8Array
  /** Per use, its fade's gains, its inner nodes' input fade and its leftover's gains for the block (scratch shared by every copy). */
  readonly gains: readonly Float64Array[]
  readonly inGains: readonly Float64Array[]
  readonly lefts: readonly Float64Array[]
  /** Per use, `scopeGains`' results. */
  readonly results: Float64Array
  /** Per use, the stage's clock its block's gains were worked out at (−1: not this block). */
  readonly gainsAt: Float64Array
  /** Per use, its state when the flags were last worked out (`refresh`). */
  readonly seen: Float64Array
  /** Some use fades, or an off one's leftover passes: the stage's start and end have work (`scopeStart`, `scopeEnd`). */
  work: boolean
  /** The readers' sums that leave a point out while it is silent (`ScopeSkip`). */
  readonly skips: readonly ScopeSkip[]
  /** Per use, the chains it has a point on, and the `skips` that cross it; per chain, the nodes whose flags it moves (producer, readers). */
  readonly scopeChains: readonly Int32Array[]
  readonly scopeSkips: readonly Int32Array[]
  readonly chainNodes: readonly Int32Array[]
  /** The node whose reads are swapped in now (`swapIn`), −1 for none. */
  swapped: number
}

/** No flags: a stage without scopes. */
export const NO_SCOPE_FLAGS = new Uint8Array(0)

/** The block's gains of use `s`, worked out once a block (`scopeGains`). */
const gainsOf = (stage: RunningStage, scopes: RunningScopes, s: number, frames: number): void => {
  const clock = stage.clock[0] as number
  if (scopes.gainsAt[s] === clock) return
  scopes.gainsAt[s] = clock
  scopeGains(scopes.switches[s] as RunningSwitch, frames, clock + frames, scopes.gains[s] as Float64Array, scopes.inGains[s] as Float64Array, scopes.lefts[s] as Float64Array, scopes.results, s * SCOPE_SLOTS)
}

/** `from` into `into`, frame by frame for the block. */
const copy = (from: readonly Float32Array[], into: readonly Float32Array[], frames: number): void => {
  for (let c = 0; c < into.length; c++) {
    const source = from[c] as Float32Array
    const target = into[c] as Float32Array
    for (let i = 0; i < frames; i++) target[i] = source[i] as number
  }
}

/** `a` and `b` swapped, frame by frame for the block. */
const exchange = (a: readonly Float32Array[], b: readonly Float32Array[], frames: number): void => {
  for (let c = 0; c < a.length; c++) {
    const x = a[c] as Float32Array
    const y = b[c] as Float32Array
    for (let i = 0; i < frames; i++) {
      const held = x[i] as number
      x[i] = y[i] as number
      y[i] = held
    }
  }
}

/** Every frame of `views` to 0. */
const clear = (views: readonly Float32Array[]): void => {
  for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
}

/** A pair input's sum for the block: as the executor's sums add (each term rounded to a float32 through a downmix, `sumFrames`). */
const runSum = (sum: ScopeSum, frames: number): void => {
  const targets = sum.targets
  for (let c = 0; c < targets.length; c++) (targets[c] as Float32Array).fill(0, 0, frames)
  for (let k = 0; k < sum.sources.length; k++) {
    const views = sum.sources[k] as readonly Float32Array[]
    const matrix = sum.downmix[k] ?? null
    if (matrix === null) {
      for (let c = 0; c < targets.length; c++) {
        const target = targets[c] as Float32Array
        const source = views[c < views.length ? c : 0] as Float32Array
        for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + (source[i] as number)
      }
      continue
    }
    if (matrix.average) {
      const target = targets[0] as Float32Array, left = views[0] as Float32Array, right = views[1] as Float32Array
      for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + Math.fround(((left[i] as number) + (right[i] as number)) * 0.5)
      continue
    }
    const { outChannels, tapStart, tapInput, tapGain } = matrix
    for (let o = 0; o < outChannels; o++) {
      const target = targets[o] as Float32Array
      const first = tapStart[o] as number, end = tapStart[o + 1] as number
      for (let i = 0; i < frames; i++) {
        let total = 0
        for (let t = first; t < end; t++) total += (tapGain[t] as number) * ((views[tapInput[t] as number] as Float32Array)[i] as number)
        target[i] = (target[i] as number) + Math.fround(total)
      }
    }
  }
}

/** A point's pair input summed, where several sources write it. */
const pointSums = (point: RunningPoint, frames: number): void => {
  const sums = point.sums
  for (let k = 0; k < sums.length; k++) runSum(sums[k] as ScopeSum, frames)
}

/** A point's pair's line fed, its output unread (`feedLines`): a bypass heard later starts warm. */
const feedPoint = (stage: RunningStage, scopes: RunningScopes, point: RunningPoint, frames: number): void => {
  pointSums(point, frames)
  const bypass = point.bypass as RunningBypass
  bypass.inGains = gainsAround(scopes, point.outer, frames)
  feedLines(bypass, frames, stage.clock[0] as number)
  bypass.inGains = null
}

/** The uses around node `n` still to be read as in a first block, read now, as the stage's order reaches it (I4b decision 2). */
export const scopeFirstReads = (stage: RunningStage, scopes: RunningScopes, n: number): void => {
  const around = scopes.around[n] as Int32Array
  let passes = false
  for (let k = 0; k < around.length; k++) {
    const s = around[k] as number
    const sw = scopes.switches[s] as RunningSwitch
    if ((sw.state[SWITCH_STATE] as number) < FRESH) continue
    firstRead(stage, scopes.nodes[s] as RunningNode, sw)
    const now = sw.state[SWITCH_STATE] as number
    const was = scopes.seen[s] as number
    scopes.seen[s] = now
    changeScope(stage, scopes, s, was, now)
    // Read as in a first block, it is running or off, never fading: only an off one whose pairs pass gives the stage's end work.
    if (now === OFF && passing(sw)) passes = true
  }
  if (passes) scopes.work = true
}

/**
 * Node `n`, inside a use that is off (ADR-0008 rule 13), skipped: its own switch's fade ends where it goes, unheard (`settleGated` in the
 * executor), and what it wrote is cleared once, so every reader of its outputs reads the silence an off node leaves (rule 5). Allocates
 * nothing.
 */
export const clearGated = (scopes: RunningScopes, n: number): void => {
  if (scopes.dirty[n] !== 1) return
  scopes.dirty[n] = 0
  const views = scopes.writes[n]
  if (views !== null && views !== undefined) clear(views)
}

/** Before node `n`'s turn, a use it reads a point of from inside fading: the frames from before the fade swapped into the point's buffer. */
export const swapIn = (scopes: RunningScopes, n: number, frames: number): void => {
  swapReads(scopes, n, frames)
  scopes.swapped = n
}

/** The swaps of `swapIn` undone, after node `n`'s turn and its points' work: the faded frames back in the buffer. */
const swapOut = (scopes: RunningScopes, n: number, frames: number): void => {
  swapReads(scopes, n, frames)
  scopes.swapped = -1
}

const swapReads = (scopes: RunningScopes, n: number, frames: number): void => {
  const swaps = scopes.swaps[n] as Int32Array
  for (let r = 0; r < swaps.length; r += 2) {
    const chain = scopes.chains[swaps[r] as number] as RunningChain
    const level = swaps[r + 1] as number
    if (chain.taken[level] !== 1) continue
    exchange(chain.views, (chain.points[level] as RunningPoint).pre as readonly Float32Array[], frames)
  }
}

/**
 * After node `n`'s turn (run or skipped): its sink's input of its own filled, each chain it writes worked (`chainOps`), and its reads
 * swapped back. Allocates nothing.
 */
export const scopeAfter = (stage: RunningStage, scopes: RunningScopes, n: number, frames: number): void => {
  if (frames > 0) {
    const sink = scopes.sinks[n]
    if (sink !== null && sink !== undefined && ((scopes.flags[n] as number) & SCOPE_GATE) === 0) sinkInput(scopes, n, sink, frames)
    const produced = scopes.produces[n]
    if (produced !== null && produced !== undefined) for (let k = 0; k < produced.length; k++) chainOps(stage, scopes, scopes.chains[produced[k] as number] as RunningChain, frames)
  }
  if (scopes.swapped === n) swapOut(scopes, n, frames)
}

/** A sink's input of its own: its input as the sink reads it, through the fade of each use around it that fades. */
const sinkInput = (scopes: RunningScopes, n: number, sink: RunningSinkInput, frames: number): void => {
  const views = sink.views
  copy(sink.input, views, frames)
  const around = scopes.around[n] as Int32Array
  for (let k = 0; k < around.length; k++) {
    const s = around[k] as number
    const state = (scopes.switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    if (state !== ENTERING && state !== LEAVING) continue
    const gains = scopes.gains[s] as Float64Array
    for (let c = 0; c < views.length; c++) {
      const view = views[c] as Float32Array
      for (let i = 0; i < frames; i++) view[i] = (view[i] as number) * (gains[i] as number)
    }
  }
}

/** Before a point's fade writes the buffer: its frames kept for the readers of every point up to `level` that read them (`swapIn`). */
const snapshot = (chain: RunningChain, level: number, frames: number): void => {
  const points = chain.points
  for (let l = 0; l <= level; l++) {
    const pre = (points[l] as RunningPoint).pre
    if (pre === null || chain.taken[l] === 1) continue
    copy(chain.views, pre, frames)
    chain.taken[l] = 1
  }
}

/** The chain's buffer holds what one of its points wrote: its producer's own switch, if any, clears it when it next skips it. */
const wrote = (chain: RunningChain): void => {
  chain.state = WRITTEN
  const sw = chain.producerSwitch
  if (sw !== null) sw.state[SWITCH_DIRTY] = 1
}

/**
 * After a chain's producer's turn, run or skipped (ADR-0008 rule 17): each use on it that is not plainly running does to the buffer what a
 * node's switch does to its output, innermost first, each on what the one inside left. A use outside every use of the chain that is off:
 * nothing (nothing outside it reads the buffer, and what is inside it is fed silence). Else from the outermost use of the chain that is off
 * (what is inside it does not run): off, its pair passed into the buffer at its leftover's gain while it passes, else silence, cleared
 * once; then each use outside it: running, its line fed; fading, the buffer at the fade's gain, or crossfaded with its pair's source while
 * its pairs pass (`mixPairs`), a crossing point only the crossfade (the next part fades). Allocates nothing.
 */
const chainOps = (stage: RunningStage, scopes: RunningScopes, chain: RunningChain, frames: number): void => {
  const switches = scopes.switches
  const around = chain.around
  let start = 0
  for (let k = 0; k < around.length; k++) {
    const s = around[k] as number
    if (((switches[s] as RunningSwitch).state[SWITCH_STATE] as number) % FRESH !== OFF) continue
    const level = chain.levelOf[s] as number
    if (level < 0) return
    start = level
    break
  }
  if (chain.read) chain.taken.fill(0)
  const points = chain.points
  const views = chain.views
  const clock = stage.clock[0] as number
  const silentBefore = chain.state === SILENT
  for (let j = start; j < points.length; j++) {
    const point = points[j] as RunningPoint
    const s = point.scope
    const sw = switches[s] as RunningSwitch
    const state = (sw.state[SWITCH_STATE] as number) % FRESH
    const bypass = point.bypass
    if (state === RUNNING) {
      if (point.latent) feedPoint(stage, scopes, point, frames)
      continue
    }
    // Whether its pairs pass this block: read where its gains are worked out, before its leftover moves on (`SCOPE_PASS`).
    gainsOf(stage, scopes, s, frames)
    const pass = bypass !== null && point.kind !== POINT_SINK && scopes.results[s * SCOPE_SLOTS + SCOPE_PASS] === 1
    if (state === OFF) {
      if (pass) {
        pointSums(point, frames)
        if (point.latent) bypass.inGains = gainsAround(scopes, point.outer, frames)
        passPairs(bypass, frames, clock, scopes.results[s * SCOPE_SLOTS + SCOPE_LEFT] as number, scopes.lefts[s] as Float64Array)
        bypass.inGains = null
        scopePassed(sw)
        wrote(chain)
        continue
      }
      if (point.latent) feedPoint(stage, scopes, point, frames)
      if (chain.state !== SILENT) {
        clear(views)
        chain.state = SILENT
      }
      continue
    }
    // Fading: its gains worked out at the stage's start (`scopeStart`).
    if (chain.read) snapshot(chain, j, frames)
    if (pass) {
      pointSums(point, frames)
      if (point.latent) bypass.inGains = gainsAround(scopes, point.outer, frames)
      mixPairs(bypass, frames, clock, scopes.gains[s] as Float64Array, scopes.results[s * SCOPE_SLOTS + SCOPE_LEFT] as number, scopes.lefts[s] as Float64Array)
      bypass.inGains = null
      wrote(chain)
      continue
    }
    if (point.latent) feedPoint(stage, scopes, point, frames)
    if (point.kind === POINT_CROSSING || chain.state === SILENT) continue
    const gains = scopes.gains[s] as Float64Array
    for (let c = 0; c < views.length; c++) {
      const view = views[c] as Float32Array
      for (let i = 0; i < frames; i++) view[i] = (view[i] as number) * (gains[i] as number)
    }
    wrote(chain)
  }
  // Silent from now on: its producer's work after its turn is done while nothing changes (`chainBusy`).
  if (!silentBefore && chain.state === SILENT) flagNode(scopes, chain.producer)
}

/**
 * After the stage's last node, before its switches are read: each fading use's fade moved on (`scopeCommit`; the uses that stop stopping
 * what is inside them, `stopInside`), and an off one's leftover while it moves after an install.
 */
export const scopeEnd = (stage: RunningStage, scopes: RunningScopes, frames: number): void => {
  const switches = scopes.switches
  const end = (stage.clock[0] as number) + frames
  for (let s = 0; s < switches.length; s++) {
    const sw = switches[s] as RunningSwitch
    const state = sw.state[SWITCH_STATE] as number
    if (state === ENTERING || state === LEAVING) {
      gainsOf(stage, scopes, s, frames)
      scopeCommit(sw, scopes.results, s * SCOPE_SLOTS, end)
      if (sw.state[SWITCH_STATE] === OFF) {
        const members = scopes.members[s] as readonly number[]
        for (let m = 0; m < members.length; m++) stopInside(stage.nodes[members[m] as number] as RunningNode, end)
      }
    } else if (state === OFF && passing(sw)) gainsOf(stage, scopes, s, frames)
  }
}

/**
 * The flags of every node, worked out again when a use's state has changed since they were (`seen`): a use that woke wakes what is inside
 * it (rule 6, `wakeInside`), one that stops has what is inside it cleared once (`dirty`). Allocates nothing.
 */
export const refresh = (stage: RunningStage, scopes: RunningScopes): void => {
  const switches = scopes.switches
  const seen = scopes.seen
  let changed = false
  for (let s = 0; s < switches.length; s++) {
    const now = (switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    const was = seen[s] as number
    if (now === was) continue
    changed = true
    seen[s] = now
    changeScope(stage, scopes, s, was, now)
  }
  if (changed) scopes.work = workOf(scopes)
}

/**
 * Use `s`'s state went from `was` to `now`: only marked to be read as in a first block (a voice's restart), the nodes inside it are told
 * (`SCOPE_FIRST`); otherwise a use that woke wakes what is inside it (rule 6, `wakeInside`), one off from a first read counts what is
 * inside it as stopped long ago, one that stops has what is inside it cleared once, and the flags and sums it touches follow.
 */
const changeScope = (stage: RunningStage, scopes: RunningScopes, s: number, was: number, now: number): void => {
  const members = scopes.members[s] as readonly number[]
  if (now >= FRESH && now - FRESH === was) {
    for (let m = 0; m < members.length; m++) {
      const n = members[m] as number
      scopes.flags[n] = (scopes.flags[n] as number) | SCOPE_FIRST
    }
    return
  }
  const base = was >= FRESH ? was - FRESH : was
  // Read as in a first block and found as it was (a voice's restart, off or on again): only the first-read mark of the nodes inside it
  // goes (what its points' buffers hold, and its readers' sums, are as they were); one off counts what is inside it as stopped long ago.
  if (was >= FRESH && now === base) {
    for (let m = 0; m < members.length; m++) {
      const n = members[m] as number
      if (now === OFF) stopInsideLongAgo(stage.nodes[n] as RunningNode)
      // Inside this use alone: its mark goes and its skip is the use's, nothing else of its flags moves; inside others too, worked out.
      if ((scopes.around[n] as Int32Array).length === 1) scopes.flags[n] = ((scopes.flags[n] as number) & ~(SCOPE_FIRST | SCOPE_GATE)) | (now === OFF ? SCOPE_GATE : 0)
      else flagNode(scopes, n)
    }
    return
  }
  // Off, now on its way back (a block's end, or a first read, a voice's from silence included): what is inside it wakes as an off node
  // wakes, by how long it has been off (`stopInside` kept when).
  if (base === OFF && now !== OFF && now - FRESH !== OFF) for (let m = 0; m < members.length; m++) wakeInside(stage.nodes[members[m] as number] as RunningNode, stage.clock[0] as number)
  if (now === OFF) {
    // Off from a first read: what is inside it holds what it held from before this first block, long ago.
    if (was >= FRESH) for (let m = 0; m < members.length; m++) stopInsideLongAgo(stage.nodes[members[m] as number] as RunningNode)
    // Off now where it was not: what is inside it is cleared once, when it is next skipped.
    if (base !== OFF) for (let m = 0; m < members.length; m++) scopes.dirty[members[m] as number] = 1
  }
  // What its points' buffers hold is to be worked out again.
  const chains = scopes.scopeChains[s] as Int32Array
  for (let k = 0; k < chains.length; k++) (scopes.chains[chains[k] as number] as RunningChain).state = WRITTEN
  updateScope(scopes, s)
}

/** Use `s`'s state changed: the flags of the nodes inside it and of its chains' producers and readers, and the sums that cross it. */
const updateScope = (scopes: RunningScopes, s: number): void => {
  const members = scopes.members[s] as readonly number[]
  for (let m = 0; m < members.length; m++) flagNode(scopes, members[m] as number)
  const chains = scopes.scopeChains[s] as Int32Array
  for (let k = 0; k < chains.length; k++) {
    const nodes = scopes.chainNodes[chains[k] as number] as Int32Array
    for (let r = 0; r < nodes.length; r++) flagNode(scopes, nodes[r] as number)
  }
  const skips = scopes.scopeSkips[s] as Int32Array
  for (let k = 0; k < skips.length; k++) skipSilent(scopes, scopes.skips[skips[k] as number] as ScopeSkip)
}

/** Whether the stage's start and end have work (`scopeStart`, `scopeEnd`): a use fades, or an off one's leftover passes. */
const workOf = (scopes: RunningScopes): boolean => {
  const switches = scopes.switches
  for (let s = 0; s < switches.length; s++) {
    const state = (switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    if (state === ENTERING || state === LEAVING || (state === OFF && passing(switches[s] as RunningSwitch))) return true
  }
  return false
}

/**
 * A reader's sum leaves out a point whose buffer is silent for it (the outermost use it crosses that is not plainly running is off and
 * passes nothing there) and reads it again otherwise; the reading in place of the one source left follows (`refreshAlias`).
 */
const skipSilent = (scopes: RunningScopes, entry: ScopeSkip): void => {
  const chain = scopes.chains[entry.chain] as RunningChain
  const crossed = entry.crossed
  let left = 0
  for (let c = 0; c < crossed.length; c++) {
    const point = chain.points[crossed[c] as number] as RunningPoint
    const sw = scopes.switches[point.scope] as RunningSwitch
    // A use still to be read as in a first block keeps what it was (its read, before any reader of it, sets it again).
    const now = sw.state[SWITCH_STATE] as number
    const state = now >= FRESH ? now - FRESH : now
    if (state === RUNNING) continue
    if (state === OFF && !(point.bypass !== null && point.kind === POINT_PORT && passing(sw))) left = 1
    break
  }
  const skip = entry.skip
  const at = entry.k
  if (skip[at] === left) return
  skip[at] = left
  const count = skip.length - 1
  skip[count] = (skip[count] as number) + (left === 1 ? 1 : -1)
  if (entry.alias !== null) refreshAlias(entry.alias)
}

/** Whether chain `chain` has work after its producer's turn (`chainOps`): at rest, every use on it plainly running and no line, none. */
const chainBusy = (scopes: RunningScopes, chain: RunningChain): boolean => {
  const switches = scopes.switches
  const around = chain.around
  let start = 0
  for (let k = 0; k < around.length; k++) {
    const s = around[k] as number
    const state = (switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    // To be read where the order reaches the nodes inside it: its read works the flags out again.
    if (state >= FRESH) return true
    if (state !== OFF) continue
    const level = chain.levelOf[s] as number
    if (level < 0) return false
    start = level
    break
  }
  const points = chain.points
  for (let j = start; j < points.length; j++) if ((points[j] as RunningPoint).latent) return true
  for (let j = start + 1; j < points.length; j++) if (((switches[(points[j] as RunningPoint).scope] as RunningSwitch).state[SWITCH_STATE] as number) !== RUNNING) return true
  const first = points[start] as RunningPoint
  const sw = switches[first.scope] as RunningSwitch
  const state = sw.state[SWITCH_STATE] as number
  if (state === RUNNING) return false
  if (state !== OFF) return true
  return (first.bypass !== null && first.kind !== POINT_SINK && passing(sw)) || chain.state !== SILENT
}

/** Node `n`'s flags (`RunningScopes.flags`) from the states of the uses around it and of the chains it writes and reads. */
const flagNode = (scopes: RunningScopes, n: number): void => {
  const switches = scopes.switches
  let f = 0
  const around = scopes.around[n]
  if (around !== null && around !== undefined) {
    const kind = scopes.fadeKind[n] as number
    for (let k = 0; k < around.length; k++) {
      const sw = switches[around[k] as number] as RunningSwitch
      const state = sw.state[SWITCH_STATE] as number
      if (state >= FRESH) f |= SCOPE_FIRST
      else if (state === OFF) f |= SCOPE_GATE
      else if (state === ENTERING || state === LEAVING) {
        if ((kind === FADE_INNER && sw.span > sw.total) || kind === FADE_EXIT) f |= SCOPE_FADE_IN
      }
    }
  }
  const sink = scopes.sinks[n]
  if (sink !== null && sink !== undefined) f |= SCOPE_AFTER
  const produced = scopes.produces[n]
  if (produced !== null && produced !== undefined) for (let k = 0; k < produced.length; k++) if (chainBusy(scopes, scopes.chains[produced[k] as number] as RunningChain)) f |= SCOPE_AFTER
  const swaps = scopes.swaps[n]
  if (swaps !== null && swaps !== undefined) {
    for (let r = 0; r < swaps.length; r += 2) {
      const points = (scopes.chains[swaps[r] as number] as RunningChain).points
      for (let j = swaps[r + 1] as number; j < points.length; j++) {
        const state = (switches[(points[j] as RunningPoint).scope] as RunningSwitch).state[SWITCH_STATE] as number
        if (state === ENTERING || state === LEAVING) f |= SCOPE_SWAP
      }
    }
  }
  scopes.flags[n] = f
}

/** A scratch of `channels` channels for one block (made where a stage is built, never in a block). */
export const scratchViews = (channels: number): Float32Array[] => Array.from({ length: channels }, () => new Float32Array(MAX_BLOCK_FRAMES))

/**
 * Node `n` of `stage` is inside a use that is off and stays off by its value (unbound, stored off), off or still to be read in a voice not
 * started: a change to it is not heard (I4b "Installs and switches"), as `switchedOff` says of a node's own switch.
 */
export const insideOff = (stage: RunningStage, n: number): boolean => {
  const scopes = stage.scopes
  const around = scopes?.around[n]
  if (scopes === null || scopes === undefined || around === null || around === undefined) return false
  for (let k = 0; k < around.length; k++) {
    const sw = scopes.switches[around[k] as number] as RunningSwitch
    const now = sw.state[SWITCH_STATE] as number
    if (sw.sources.length === 0 && (sw.values[0] as number) <= 0.5 && (now === OFF || now >= FRESH)) return true
  }
  return false
}

/**
 * Before node `n` runs, a use around it fading (`SCOPE_FADE_IN`): its audio inputs through each fading use's gains, into the scratch its
 * own switch's input fade fills (`SwitchInputs`). A node that keeps its input in its state takes the inner input fade (ADR-0008 rules 3
 * and 4: off, its inputs go down before the boundary does; on, they come up after it; into and out of bypass the other way round), so
 * what freezes in its state ends in silence, unheard; a *Send* takes the boundary's (rule 4: what it hands out of the graph fades and stops
 * with the use). `faded`: the scratch holds this block's inputs already (its own fade, an install's), which this scales. Returns the views
 * it runs with. Allocates nothing.
 */
export const fadeInnerInputs = (scopes: RunningScopes, n: number, inputs: SwitchInputs, faded: boolean, frames: number): readonly NodeIO[] => {
  const around = scopes.around[n] as Int32Array
  const exit = scopes.fadeKind[n] === FADE_EXIT
  const sources = inputs.sources
  const targets = inputs.targets
  let first = !faded
  for (let k = 0; k < around.length; k++) {
    const s = around[k] as number
    const sw = scopes.switches[s] as RunningSwitch
    const state = sw.state[SWITCH_STATE] as number
    if ((state !== ENTERING && state !== LEAVING) || (!exit && sw.span <= sw.total)) continue
    // Worked out at the block's start (`scopeStart`).
    const gains = (exit ? scopes.gains[s] : scopes.inGains[s]) as Float64Array
    for (let j = 0; j < sources.length; j++) {
      const source = (first ? sources[j] : targets[j]) as Float32Array
      const target = targets[j] as Float32Array
      for (let i = 0; i < frames; i++) target[i] = (source[i] as number) * (gains[i] as number)
    }
    first = false
  }
  // No use around it fading (flags behind its state): its inputs as they are, so it never runs on a stale scratch.
  if (first) {
    for (let j = 0; j < sources.length; j++) {
      const source = sources[j] as Float32Array
      const target = targets[j] as Float32Array
      for (let i = 0; i < frames; i++) target[i] = source[i] as number
    }
  }
  return inputs.ios
}

/** The product of several uses' inner input gains (`innerInputGains`), for one block: shared by every stage (filled just before it is read). */
const IN_GAINS = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * Node `n`'s latency line, while a use around it fades its inner inputs (`SCOPE_FADE_IN`): the gains the line takes its whole input at for
 * the block (`RunningBypass.inGains`, as `fadeInnerInputs` fades a running node's inputs), so what it keeps comes up and goes down unheard
 * (ADR-0008 rule 3); null with none fading. Allocates nothing.
 */
export const innerInputGains = (scopes: RunningScopes, n: number, frames: number): Float64Array | null => gainsAround(scopes, scopes.around[n] as Int32Array, frames)

/**
 * The inner input fade of the uses `around` that fade it (a use with nodes inside that keep their input in their state), multiplied, for
 * one block; null with none fading. A line inside them takes its whole input at these gains (ADR-0008 rule 3). Allocates nothing.
 */
const gainsAround = (scopes: RunningScopes, around: Int32Array, frames: number): Float64Array | null => {
  let found: Float64Array | null = null
  for (let k = 0; k < around.length; k++) {
    const sw = scopes.switches[around[k] as number] as RunningSwitch
    const state = sw.state[SWITCH_STATE] as number
    if ((state !== ENTERING && state !== LEAVING) || sw.span <= sw.total) continue
    const gains = scopes.inGains[around[k] as number] as Float64Array
    if (found === null) found = gains
    else {
      if (found !== IN_GAINS) for (let i = 0; i < frames; i++) IN_GAINS[i] = found[i] as number
      for (let i = 0; i < frames; i++) IN_GAINS[i] = (IN_GAINS[i] as number) * (gains[i] as number)
      found = IN_GAINS
    }
  }
  return found
}

/**
 * At an install, a stage copy built over a running one: its uses' states (shared with the running graph's, which moved them on since
 * the build) taken as they are now, and every flag worked out from them, with no wake and no stop (the running graph did those on the
 * same instances). Allocates nothing.
 */
export const resyncScopes = (scopes: RunningScopes): void => {
  const switches = scopes.switches
  for (let s = 0; s < switches.length; s++) {
    scopes.seen[s] = (switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    updateScope(scopes, s)
  }
  scopes.work = workOf(scopes)
}

/**
 * Before the stage's first node, while a use fades: each fading use's gains for the block (`gainsOf`), worked out once, so the nodes
 * inside that fade their inputs (`fadeInnerInputs`) and the boundary read the same block of the fade. Allocates nothing.
 */
export const scopeStart = (stage: RunningStage, scopes: RunningScopes, frames: number): void => {
  const switches = scopes.switches
  for (let s = 0; s < switches.length; s++) {
    const state = (switches[s] as RunningSwitch).state[SWITCH_STATE] as number
    if (state === ENTERING || state === LEAVING) gainsOf(stage, scopes, s, frames)
  }
}

/** The flags of every node worked out from the states as they are (a stage just made). Allocates nothing. */
export const flagAll = (scopes: RunningScopes): void => {
  for (let n = 0; n < scopes.flags.length; n++) flagNode(scopes, n)
  for (let k = 0; k < scopes.skips.length; k++) skipSilent(scopes, scopes.skips[k] as ScopeSkip)
}
