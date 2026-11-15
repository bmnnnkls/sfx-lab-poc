import type { EffectiveStatus, EngineStatus } from '@core'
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

interface StatusState {
  readonly status: EngineStatus | null
  /** The watched owner's modulated parameters by key, from the latest status; null while nothing is watched. */
  readonly effective: EffectiveReading | null
  readonly audioFailure: string | null
  setStatus(status: EngineStatus): void
  setAudioFailure(message: string): void
}

/** Latest snapshot reported by the audio engine (playhead, launch states). Updates ~30x/s. */
export const useStatusStore = create<StatusState>((set, get) => ({
  status: null,
  effective: null,
  audioFailure: null,
  setStatus: (status) => set({ status, effective: nextEffective(get().effective, status.effective) }),
  setAudioFailure: (audioFailure) => set({ audioFailure }),
}))
