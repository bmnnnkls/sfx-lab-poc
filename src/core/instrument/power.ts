import { type EffectiveDomain, powerNodeKey } from '../patch'
import type { EffectiveSource } from './effective'
import type { RunningNode, RunningStage } from './executor'
import { NODE_UNHEARD } from './plan-dormancy'
import type { RunningScopes } from './scope'
import { REASON_ASLEEP, REASON_DORMANT, REASON_UNHEARD } from './suspend'
import { ENTERING, FRESH, RUNNING, type RunningSwitch, SILENT_QUIET, SWITCH_STATE, hushOf, switchStored } from './switch'
import type { Voice } from './voice'

/*
 * The power state of a graph's parts, as the patcher draws them (ADR-0008 rule 21, I4b decision 24; the engine's `power-report.ts`
 * carries it in the status). Read only: it looks at what the switches, the uses and the bytes of reasons (`suspend.ts`) hold after
 * the last block and changes nothing, so nothing renders or runs otherwise for being watched.
 *
 * A graph lists its parts once, as keys (`powerNodeKey`): every node of its stages by its flat id, in the stages' order (an
 * instrument's global, shared, then voice stage), then every module use with a part in one of them by its flat id, in the order its
 * parts are first met. A read writes one byte per key, in that order, into a buffer the engine owns: nothing allocated per part or
 * per report once the graph's layout is worked out (at its first `powerKeys`).
 *
 * **A part in one copy of a stage** (`copyCode`), first to last:
 * * its own switch, as its fade goes (on or coming on is on): off, `PART_BYPASS` where its plan bypasses it while inactive, else
 *   `PART_OFF`;
 * * the uses around it, outermost first (ADR-0008 rules 13 and 18: what an outer use does decides what is heard of an inner one),
 *   each as a node's own switch, bypassed where the use is (`whenInactive: 'bypass'` with a pair in some part of it);
 * * not heard by its plan (`PART_UNHEARD`), dormant by the walk (`PART_UNREAD`: nothing running listens, or a routing node does not
 *   read it now), stopped by silence (`PART_UNFED` where every silent input was a stopped part's, `PART_SLEEPING` where one was quiet:
 *   the switch's `HUSH`), else `PART_RUNNING`.
 * Its own switch comes first: the card's power control is its own, and a use's state is on the use's card and the module editor's
 * banner. The byte's `REASON_GATED` is not read: the uses' switches say it, and read as they fade (a use coming on still gates its
 * members until its next block starts).
 *
 * **The voice stage** (decision 24): while no voice sounds, a node reads its own switch at rest first (`restingOn`: no fade is read), then the
 * uses around it outermost first, then `PART_UNHEARD` if its plan does not hear it (rule 7: dormant from its creation, voice or no
 * voice), else `PART_IDLE`; with a voice, the newest voice's (`VoicePool.newest`, lane 0) where it is off, bypassed,
 * running or not heard there; else (dormant or stopped in the newest voice) `PART_RUNNING` if it runs in any lane of any sounding voice,
 * and the newest voice's cause where it runs in none.
 *
 * **A use**: by its switch in the newest voice's lane 0 where it has a part in the voice stage and a voice sounds, else by its part in
 * the shared stage, else in the global stage, else (only in the voice stage, no voice sounding) by its resting switches, idle where
 * they are on; off or bypassed so, that. On (or idle), as its members are reported
 * (`membersCode`): running if one runs; a use whose members are all dormant, unheard or asleep is not running and says why, so its card
 * is hatched or shows the moon as theirs do. The order where they differ: every one not heard, `PART_UNHEARD`; else, the unheard left
 * out, `PART_UNREAD` before `PART_SLEEPING` before `PART_UNFED` before `PART_IDLE`. Off or bypassed members (their own switch, or a use
 * inside) are left out: the use is on, and where nothing else is left it reads running, its own switch's state. The members read are those
 * with a switch, the parts with a power control (a control node a stopped filter reads runs on, rule 7), or all where none has one.
 */

/** The codes, as the engine's `power-report.ts` has them (`POWER_*`; a test holds them equal): the instrument layer does not import the engine. */
export const PART_RUNNING = 0
export const PART_OFF = 1
export const PART_BYPASS = 2
export const PART_UNHEARD = 3
export const PART_UNREAD = 4
export const PART_UNFED = 5
export const PART_SLEEPING = 6
export const PART_IDLE = 7

/** A graph whose parts' power states the engine can report: an `Instrument` or an `FxGraph`. */
export interface PowerSource {
  /** Appends the key of every node and module use, in the order `readPower` writes them. A graph's keys never change. */
  powerKeys(domain: EffectiveDomain, into: string[]): void
  /** Writes each part's code into `into` from `offset` on, in the order of `powerKeys`; returns the offset after the last. Allocates nothing once the keys are known. */
  readPower(into: Uint8Array, offset: number): number
}

/** A graph the engine watches (`engine/watchParams`): its effective values and its parts' power states. */
export type WatchedGraph = EffectiveSource & PowerSource

/**
 * On, or coming on (decision 24: during a fade, the state it fades to). A switch still to be read as in a first block (`FRESH`) where
 * nothing is wired into it: as its first read (`switch.ts`'s `readSwitch`) takes it, the curve's first frame where automation draws on it
 * (the curve `node` holds, as `curveEnds` hands it over: single precision), else its value, a non-finite frame its value; a bound one, the
 * state it had (its bindings are read from the coming block's buffers). Writes nothing. `node` is the switch's node (a use's stand-in).
 */
export const switchOn = (node: RunningNode, sw: RunningSwitch): boolean => {
  let state = sw.state[SWITCH_STATE] as number
  if (state >= FRESH) {
    if (sw.sources.length === 0) return restingOn(node, sw)
    state -= FRESH
  }
  return state === RUNNING || state === ENTERING
}

/**
 * A switch as a copy that has not started would take it, with no state of its own read (a voice-stage part while no voice sounds: the
 * template's copy holds the last voice's states): the curve's first frame where automation draws on it (single precision, as
 * `curveEnds` hands it over), else its value, a non-finite frame its value; a bound one its stored value (`switchStored`: what it reads
 * while its bindings hold it), a non-finite one its value. Writes nothing.
 */
const restingOn = (node: RunningNode, sw: RunningSwitch): boolean => {
  let value: number
  if (sw.sources.length > 0) value = switchStored(node)
  else {
    const curve = node.curves[sw.param]
    value = curve === null || curve === undefined ? (sw.values[sw.param] as number) : Math.fround(curve[0] as number)
  }
  if (value - value !== 0) value = sw.values[sw.param] as number
  return value > 0.5
}

/** What a stage's uses add to its parts' codes, the same in every copy of the stage: made once per graph. */
interface StagePower {
  /** Per use part of the stage (`RunningScopes.switches`' order), 1 where the use is bypassed while inactive. */
  readonly bypass: Uint8Array
  /** Per use part, the uses around it in this stage, outermost first. */
  readonly around: readonly Int32Array[]
}

const NO_STAGE_POWER: StagePower = { bypass: new Uint8Array(0), around: [] }

/** No voices: what an insert graph reads its parts with. */
export const NO_VOICES: readonly Voice[] = []

/** Off or bypassed by the switch `sw` of `node`, which a use bypasses where `bypass`: the code, or `PART_RUNNING` where it is on. `resting`: as `restingOn` reads it. */
const switchCode = (node: RunningNode, sw: RunningSwitch, bypass: boolean, resting: boolean): number =>
  (resting ? restingOn(node, sw) : switchOn(node, sw)) ? PART_RUNNING : bypass ? PART_BYPASS : PART_OFF

/** The reasons that alone make a copy's code something other than running (`copyCode`); `REASON_GATED` is not one, as the header says. */
const STOPS = REASON_UNHEARD | REASON_DORMANT | REASON_ASLEEP

/** Node `n` of a copy of a stage: its code there (the header). Allocates nothing. */
const copyCode = (stage: RunningStage, n: number, power: StagePower): number => {
  const node = stage.nodes[n]
  if (node === undefined) return PART_RUNNING
  const sw = node.switch
  if (sw !== null && !switchOn(node, sw)) return sw.spec.bypass ? PART_BYPASS : PART_OFF
  const scopes = stage.scopes
  if (scopes !== null) {
    const around = scopes.around[n]
    if (around !== null && around !== undefined) {
      for (let k = 0; k < around.length; k++) {
        const s = around[k] as number
        if (!switchOn(scopes.nodes[s] as RunningNode, scopes.switches[s] as RunningSwitch)) return power.bypass[s] === 1 ? PART_BYPASS : PART_OFF
      }
    }
  }
  const reasons = stage.reasons
  const byte = n < reasons.length ? (reasons[n] as number) : 0
  if ((byte & REASON_UNHEARD) !== 0) return PART_UNHEARD
  if ((byte & REASON_DORMANT) !== 0) return PART_UNREAD
  if ((byte & REASON_ASLEEP) !== 0) return sw !== null && hushOf(sw) === SILENT_QUIET ? PART_SLEEPING : PART_UNFED
  return PART_RUNNING
}

/** Use part `s` of a copy of a stage, by its switches: its own, then the uses around it outermost first (`resting`: as `restingOn` reads them). Allocates nothing. */
const useSwitchCode = (stage: RunningStage, s: number, power: StagePower, resting = false): number => {
  const scopes = stage.scopes
  if (scopes === null) return PART_RUNNING
  const switches = scopes.switches
  const nodes = scopes.nodes
  const own = switchCode(nodes[s] as RunningNode, switches[s] as RunningSwitch, power.bypass[s] === 1, resting)
  if (own !== PART_RUNNING) return own
  const around = power.around[s] as Int32Array
  for (let k = 0; k < around.length; k++) {
    const t = around[k] as number
    const code = switchCode(nodes[t] as RunningNode, switches[t] as RunningSwitch, power.bypass[t] === 1, resting)
    if (code !== PART_RUNNING) return code
  }
  return PART_RUNNING
}

/**
 * A use that is on (or, with no voice sounding, idle), by its members' codes as this read reported them (`codes` from `at` on, the
 * positions `members[from, to)`): running if one runs. Else, of the members not off or bypassed (their own switch, or a use inside this
 * one), unheard where every one is; else, leaving the unheard out, dormant by its readers (`PART_UNREAD`) before asleep
 * (`PART_SLEEPING`, a quiet cause winning over a stopped one as in rule 9) before stopped (`PART_UNFED`) before idle; `base` where no
 * member is left (every one off or bypassed). Allocates nothing.
 */
const membersCode = (codes: Uint8Array, at: number, members: Int32Array, from: number, to: number, base: number): number => {
  let seen = 0
  for (let k = from; k < to; k++) {
    const code = codes[at + (members[k] as number)] as number
    if (code === PART_RUNNING) return PART_RUNNING
    seen |= 1 << code
  }
  if ((seen & (1 << PART_UNREAD)) !== 0) return PART_UNREAD
  if ((seen & (1 << PART_SLEEPING)) !== 0) return PART_SLEEPING
  if ((seen & (1 << PART_UNFED)) !== 0) return PART_UNFED
  if ((seen & (1 << PART_IDLE)) !== 0) return PART_IDLE
  if ((seen & (1 << PART_UNHEARD)) !== 0) return PART_UNHEARD
  return base
}

/** The ids of a stage's use parts (`RunningScopes.nodes`, each a stand-in with the use's id). */
const useIds = (stage: RunningStage): readonly string[] => stage.scopes?.nodes.map((node) => node.id) ?? []

/**
 * A graph's parts as the patcher's states are read from them: its keys' layout, worked out once per graph (it allocates; `readPower`
 * then does not). `statics` are the stages with one copy (an instrument's global and shared stage, an insert graph's), `voice` lane 0
 * of the instrument's template voice, whose plan every voice and lane copies, null for an insert graph.
 */
export class GraphPower {
  /** The uses, by flat id, in the order of their keys. */
  private readonly uses: readonly string[]
  /** Per use, its part's index among each stage's uses: `parts` per use, statics first then the voice stage, −1 where it has none. */
  private readonly useAt: Int32Array
  /** Per stage, statics first then the voice stage: what its uses add to its parts' codes. */
  private readonly stages: readonly StagePower[]
  private readonly parts: number
  private readonly voiceNodes: number
  /** Per voice node, 1 where its plan does not hear it (`NODE_UNHEARD`, rule 7's static part): `PART_UNHEARD` whether a voice sounds or not. */
  private readonly voiceUnheard: Uint8Array
  /** Lane 0 of the template voice (null for an insert graph): its nodes' and uses' switches read at rest while no voice sounds. */
  private readonly template: RunningStage | null
  /** Per use, 1 where it has a part in the voice stage only. */
  private readonly useAlone: Uint8Array
  /**
   * Per use, the members its code is read from (`membersCode`), at `memberAt[memberStart[u], memberStart[u + 1])`: each one's place among
   * the node keys (from the read's offset), in every stage. The members with a switch (the parts with a power control, rule 21), or every
   * member where none has one: a control, math or logic node runs while a stopped part reads it (rule 7), and would keep a use whose
   * every effect sleeps from reading asleep.
   */
  private readonly memberAt: Int32Array
  private readonly memberStart: Int32Array

  constructor(statics: readonly RunningStage[], voice: RunningStage | null) {
    const all = voice === null ? statics : [...statics, voice]
    const parts = all.length
    const uses: string[] = []
    const at: number[] = []
    const bypassed: boolean[] = []
    const switched: number[][] = []
    const plain: number[][] = []
    let start = 0
    all.forEach((stage, p) => {
      const scopes = stage.scopes
      useIds(stage).forEach((id, s) => {
        let u = uses.indexOf(id)
        if (u < 0) {
          u = uses.length
          uses.push(id)
          bypassed.push(false)
          switched.push([])
          plain.push([])
          for (let q = 0; q < parts; q++) at.push(-1)
        }
        at[u * parts + p] = s
        // A use bypassed while inactive passes its pairs in the parts that have one; where it has none it is off there, and the use is bypassed.
        if (scopes !== null && (scopes.switches[s] as RunningSwitch).spec.bypass) bypassed[u] = true
        for (const n of (scopes as RunningScopes).members[s] ?? []) ((stage.nodes[n] as RunningNode).switch === null ? (plain[u] as number[]) : (switched[u] as number[])).push(start + n)
      })
      start += stage.nodes.length
    })
    this.uses = uses
    this.useAt = Int32Array.from(at)
    this.parts = parts
    this.voiceNodes = voice === null ? 0 : voice.nodes.length
    this.template = voice
    this.useAlone = Uint8Array.from(uses, (_, u) => {
      for (let p = 0; p < statics.length; p++) if ((at[u * parts + p] as number) >= 0) return 0
      return 1
    })
    const flags = voice?.dormancy?.plan.flags
    this.voiceUnheard = Uint8Array.from({ length: this.voiceNodes }, (_, n) => (flags !== undefined && ((flags[n] as number) & NODE_UNHEARD) !== 0 ? 1 : 0))
    const counted = uses.map((_, u) => ((switched[u] as number[]).length > 0 ? (switched[u] as number[]) : (plain[u] as number[])))
    this.memberAt = Int32Array.from(counted.flat())
    this.memberStart = new Int32Array(uses.length + 1)
    counted.forEach((list, u) => (this.memberStart[u + 1] = (this.memberStart[u] as number) + list.length))
    this.stages = all.map((stage): StagePower => {
      const ids = useIds(stage)
      if (ids.length === 0) return NO_STAGE_POWER
      const depth = (id: string): number => id.split('/').length
      return {
        bypass: Uint8Array.from(ids, (id) => (bypassed[uses.indexOf(id)] ? 1 : 0)),
        around: ids.map((id) => Int32Array.from(ids.map((other, t) => ({ other, t })).filter(({ other }) => id.startsWith(`${other}/`)).sort((a, b) => depth(a.other) - depth(b.other)).map(({ t }) => t))),
      }
    })
  }

  /** Voice node `n` while no voice sounds: its own switch at rest, then the uses around it outermost first, then not heard, else idle. */
  private idleCode(n: number, power: StagePower): number {
    const stage = this.template as RunningStage
    const node = stage.nodes[n] as RunningNode
    const sw = node.switch
    if (sw !== null && !restingOn(node, sw)) return sw.spec.bypass ? PART_BYPASS : PART_OFF
    const scopes = stage.scopes
    const around = scopes === null ? null : scopes.around[n]
    if (scopes !== null && around !== null && around !== undefined) {
      for (let k = 0; k < around.length; k++) {
        const s = around[k] as number
        if (!restingOn(scopes.nodes[s] as RunningNode, scopes.switches[s] as RunningSwitch)) return power.bypass[s] === 1 ? PART_BYPASS : PART_OFF
      }
    }
    return this.voiceUnheard[n] === 1 ? PART_UNHEARD : PART_IDLE
  }

  /** The keys of `statics`' nodes, then the voice stage's, then the uses'. */
  keys(statics: readonly RunningStage[], voice: RunningStage | null, domain: EffectiveDomain, into: string[]): void {
    for (const stage of statics) for (const node of stage.nodes) into.push(powerNodeKey(domain, node.id))
    if (voice !== null) for (const node of voice.nodes) into.push(powerNodeKey(domain, node.id))
    for (const id of this.uses) into.push(powerNodeKey(domain, id))
  }

  /**
   * Every part's code into `into` from `offset` on, in the order of `keys`: `statics` as they are (the same stages the layout was made
   * from), the voice stage from `voices` (each voice's `laneStages`), `newest` the newest sounding voice (−1: none; `VoicePool.newest`).
   * Returns the offset after the last. Allocates nothing.
   */
  read(statics: readonly RunningStage[], voices: readonly Voice[], newest: number, into: Uint8Array, offset: number): number {
    let at = offset
    const stages = this.stages
    for (let p = 0; p < statics.length; p++) {
      const stage = statics[p] as RunningStage
      const power = stages[p] as StagePower
      const count = stage.nodes.length
      for (let n = 0; n < count; n++) into[at++] = copyCode(stage, n, power)
    }
    const v = statics.length
    const hasVoice = stages.length > v
    if (hasVoice) {
      const power = stages[v] as StagePower
      const count = this.voiceNodes
      if (newest < 0) {
        // No voice sounds: in a copy's order, by the template's resting switches (its own, then the uses around it), then a node the plan
        // does not hear (dormant from its creation in every copy, rule 7), else idle.
        for (let n = 0; n < count; n++) into[at++] = this.idleCode(n, power)
      } else {
        const lead = (voices[newest] as Voice).laneStages[0] as RunningStage
        for (let n = 0; n < count; n++) into[at++] = voiceCode(lead, voices, n, power)
      }
    }
    const parts = this.parts
    const useAt = this.useAt
    const memberAt = this.memberAt
    const memberStart = this.memberStart
    for (let u = 0; u < this.uses.length; u++) {
      const base = u * parts
      const inVoice = hasVoice ? (useAt[base + v] as number) : -1
      let code = PART_IDLE
      if (inVoice >= 0 && newest >= 0) code = useSwitchCode((voices[newest] as Voice).laneStages[0] as RunningStage, inVoice, stages[v] as StagePower)
      else if (inVoice >= 0 && this.useAlone[u] === 1) {
        // Only in the voice stage, and no voice sounds: off or bypassed by its resting switches, else idle (then its members).
        code = useSwitchCode(this.template as RunningStage, inVoice, stages[v] as StagePower, true)
        if (code === PART_RUNNING) code = PART_IDLE
      } else {
        // A part with one copy: the shared stage's before the global one's (the last static first).
        for (let p = v - 1; p >= 0; p--) {
          const s = useAt[base + p] as number
          if (s < 0) continue
          code = useSwitchCode(statics[p] as RunningStage, s, stages[p] as StagePower)
          break
        }
      }
      // On (or idle): as its members are (the voice stage's by the voice rule, as reported above).
      if (code === PART_RUNNING || code === PART_IDLE) code = membersCode(into, offset, memberAt, memberStart[u] as number, memberStart[u + 1] as number, code)
      into[at++] = code
    }
    return at
  }
}

/**
 * Voice node `n`: the newest voice's code where it is off, bypassed, running or not heard there (the plan is every copy's: not heard in
 * one, in none); else running if any sounding copy runs it, else the newest's cause.
 *
 * Every copy is looked at, so each is asked the cheapest question first: a byte with a reason in it (`STOPS`) means the node does not
 * run there, whatever its switches say. Only a copy with none reads its switches (`copyCode`), so the answer is the same.
 */
const voiceCode = (lead: RunningStage, voices: readonly Voice[], n: number, power: StagePower): number => {
  const code = copyCode(lead, n, power)
  if (code !== PART_UNREAD && code !== PART_UNFED && code !== PART_SLEEPING) return code
  for (let v = 0; v < voices.length; v++) {
    const voice = voices[v] as Voice
    if (!voice.active) continue
    const lanes = voice.laneStages
    for (let l = 0; l < lanes.length; l++) {
      const stage = lanes[l] as RunningStage
      const reasons = stage.reasons
      if (n < reasons.length && ((reasons[n] as number) & STOPS) !== 0) continue
      if (copyCode(stage, n, power) === PART_RUNNING) return PART_RUNNING
    }
  }
  return code
}
