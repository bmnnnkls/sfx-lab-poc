import { type EffectiveDomain, type EffectiveStatus, type EngineStatus, type PowerCode, type PowerStatus, powerNodeKey } from '@core'
import { create } from 'zustand'

/**
 * The effective values of the watched owner's parameters (`EngineStatus.effective`), kept by key: the engine sends the keys once
 * per revision and one float per key at every report, so this holds the keys and an index of them, and the latest values.
 */
export interface EffectiveReading {
  readonly owner: string
  readonly revision: number
  readonly keys: readonly string[]
  /** Each key's place in `values`. */
  readonly index: ReadonlyMap<string, number>
  readonly values: Float32Array
}

/**
 * The reading after a report: the report's own keys when it carries them, else the keys of the revision already held. Null for no
 * report (nothing is watched), and for one whose keys never arrived or whose values don't match them (a stale report after the
 * watched owner changed): there is nothing to show until the next one that carries its keys.
 */
export const nextEffective = (previous: EffectiveReading | null, report: EffectiveStatus | undefined): EffectiveReading | null => {
  if (report === undefined) return null
  if (report.keys !== undefined) {
    if (report.keys.length !== report.values.length) return null
    return { owner: report.owner, revision: report.revision, keys: report.keys, index: new Map(report.keys.map((key, place) => [key, place])), values: report.values }
  }
  if (previous === null || previous.owner !== report.owner || previous.revision !== report.revision || previous.keys.length !== report.values.length) return null
  return { ...previous, values: report.values }
}

/**
 * The effective value of `key` in `owner`'s graphs, or undefined when that owner isn't watched, the parameter isn't modulated, or
 * the value is NaN (a voice parameter while no voice sounds).
 */
export const effectiveValueOf = (reading: EffectiveReading | null, owner: string, key: string): number | undefined => {
  if (reading === null || reading.owner !== owner) return undefined
  const place = reading.index.get(key)
  if (place === undefined) return undefined
  const value = reading.values[place] as number
  return Number.isNaN(value) ? undefined : value
}

/**
 * Each part's power state in the watched owner's graphs (`EngineStatus.power`), kept like `EffectiveReading`: the keys once per
 * revision, the codes at every report.
 */
export interface PowerReading {
  readonly owner: string
  readonly revision: number
  readonly keys: readonly string[]
  /** Each key's place in `codes`. */
  readonly index: ReadonlyMap<string, number>
  readonly codes: Uint8Array
}

/**
 * The reading after a report, as `nextEffective` has it, and the reading already held when the codes are the same: a part's state
 * changes rarely, and a card that selects it should not render 30 times a second for a status that says what it said.
 */
export const nextPower = (previous: PowerReading | null, report: PowerStatus | undefined): PowerReading | null => {
  if (report === undefined) return null
  if (report.keys !== undefined) {
    if (report.keys.length !== report.codes.length) return null
    return { owner: report.owner, revision: report.revision, keys: report.keys, index: new Map(report.keys.map((key, place) => [key, place])), codes: report.codes.slice() }
  }
  if (previous === null || previous.owner !== report.owner || previous.revision !== report.revision || previous.keys.length !== report.codes.length) return null
  if (previous.codes.every((code, place) => code === report.codes[place])) return previous
  return { ...previous, codes: report.codes.slice() }
}

/** The state of the part `nodeId` (its id in the flattened graph) of `owner`'s graph `domain`, or undefined where that owner isn't watched or the part isn't reported. */
export const powerCodeOf = (reading: PowerReading | null, owner: string, domain: EffectiveDomain, nodeId: string): PowerCode | undefined => {
  if (reading === null || reading.owner !== owner) return undefined
  const place = reading.index.get(powerNodeKey(domain, nodeId))
  return place === undefined ? undefined : (reading.codes[place] as PowerCode)
}

interface StatusState {
  readonly status: EngineStatus | null
  /** The watched owner's modulated parameters by key, from the latest status; null while nothing is watched. */
  readonly effective: EffectiveReading | null
  /** The watched owner's parts' power states from the latest status; null while nothing is watched. */
  readonly power: PowerReading | null
  readonly audioFailure: string | null
  setStatus(status: EngineStatus): void
  setAudioFailure(message: string): void
}

/** Latest snapshot reported by the audio engine (playhead, launch states). Updates ~30x/s. */
export const useStatusStore = create<StatusState>((set, get) => ({
  status: null,
  effective: null,
  power: null,
  audioFailure: null,
  setStatus: (status) => set({ status, effective: nextEffective(get().effective, status.effective), power: nextPower(get().power, status.power) }),
  setAudioFailure: (audioFailure) => set({ audioFailure }),
}))
