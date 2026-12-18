import { type EffectiveDomain, effectiveParamKey } from '../patch'
import type { RunningNode, RunningStage } from './executor'
import type { RunningTable } from './param-table'

/*
 * Effective values (ADR-0004 "Voices and visibility"; the plan's Telemetry): what each parameter that a wire moves holds after the
 * block, `ParamFrame.values[p]` (at block rate its target, at audio rate its last frame). A graph lists its parameters once, as keys
 * (`effectiveParamKey`), in the order it reads them, and a read writes one float per key into a buffer the engine owns: no string
 * and no object per parameter or per report. The voice stage is read from the newest sounding voice (`VoicePool.newest`).
 */

/** A graph whose effective values the engine can report: an `Instrument` or an `FxGraph`. */
export interface EffectiveSource {
  /** Appends the key of every parameter a wire moves, in the order `readEffective` writes them. A graph's keys never change. */
  effectiveKeys(domain: EffectiveDomain, into: string[]): void
  /** Writes each parameter's effective value into `into` from `offset` on, in the order of `effectiveKeys`; returns the offset after the last. NaN for a voice parameter while no voice sounds. Allocates nothing. */
  readEffective(into: Float32Array, offset: number): number
}

/** How many parameters of the stage a wire moves. */
export const stageEffectiveCount = (stage: RunningStage): number => {
  let count = 0
  for (let n = 0; n < stage.nodes.length; n++) count += (stage.nodes[n] as RunningNode).tables.length
  return count
}

/** Appends the keys of the stage's moved parameters, in node order and then parameter order. */
export const stageEffectiveKeys = (stage: RunningStage, domain: EffectiveDomain, into: string[]): void => {
  for (const node of stage.nodes) for (const table of node.tables) into.push(effectiveParamKey(domain, node.id, node.paramIds[table.param] as string))
}

/** Writes the stage's moved parameters' values after its last block, in the order of `stageEffectiveKeys`; returns the offset after them. */
export const readStageEffective = (stage: RunningStage, into: Float32Array, offset: number): number => {
  const nodes = stage.nodes
  let at = offset
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const tables = node.tables
    for (let k = 0; k < tables.length; k++) into[at++] = node.values[(tables[k] as RunningTable).param] as number
  }
  return at
}

/** `count` NaNs from `offset` on: nothing sounds to read. Returns the offset after them. */
export const fillNoVoice = (into: Float32Array, offset: number, count: number): number => {
  into.fill(Number.NaN, offset, offset + count)
  return offset + count
}
