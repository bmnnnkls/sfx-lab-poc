import { useSyncExternalStore } from 'react'
import { type ParamSpec, pitchName } from '@core'

/*
 * How a pitch and a phase are shown (ADR-0003 "Pitch": wires carry one unit and the UI shows others; choosing one changes nothing in
 * the signal). A way of looking, kept per browser and not in the project.
 */

export type PitchUnit = 'name' | 'hz' | 'note'
export type PhaseUnit = 'turns' | 'degrees'

export interface DisplayUnits {
  readonly pitch: PitchUnit
  readonly phase: PhaseUnit
}

export const PITCH_UNITS: readonly { readonly value: PitchUnit; readonly label: string }[] = [
  { value: 'name', label: 'Note name' },
  { value: 'hz', label: 'Hz' },
  { value: 'note', label: 'Note number' },
]

export const PHASE_UNITS: readonly { readonly value: PhaseUnit; readonly label: string }[] = [
  { value: 'turns', label: '0 to 1' },
  { value: 'degrees', label: 'Degrees' },
]

export const DEFAULT_UNITS: DisplayUnits = { pitch: 'name', phase: 'degrees' }

export const isPitchUnit = (value: unknown): value is PitchUnit => PITCH_UNITS.some((unit) => unit.value === value)
export const isPhaseUnit = (value: unknown): value is PhaseUnit => PHASE_UNITS.some((unit) => unit.value === value)

/** The frequency of a MIDI note number as a float (69 is 440 Hz; a fraction is a microtone). */
export const noteToHz = (note: number): number => 440 * 2 ** ((note - 69) / 12)
/** The note number of a frequency. */
export const hzToNote = (hz: number): number => 69 + 12 * Math.log2(hz / 440)

/** At most two decimals, no trailing zeros. */
const plain = (value: number): string => String(Number(value.toFixed(2)))

/**
 * A parameter that holds a key, not a pitch (a split's limits, a sampler's root: whole steps): its frequency is not what it
 * sounds under another tuning (ADR-0003 keeps keys and pitches apart), so Hz is not offered for it.
 */
export const isKeyParam = (spec: ParamSpec): boolean => spec.step === 1

/** The unit a pitch parameter is shown in: the browser's, except that a key is never shown in Hz. */
export const pitchUnitFor = (spec: ParamSpec, unit: PitchUnit): PitchUnit => (unit === 'hz' && isKeyParam(spec) ? 'name' : unit)

/** A pitch (a MIDI note number as a float) in a unit: its note name with cents off the nearest note ("C4 +25 ct"), Hz, or the number. */
export const formatPitch = (note: number, unit: PitchUnit): string => {
  if (unit === 'note') return plain(note)
  if (unit === 'hz') {
    const hz = noteToHz(note)
    return `${hz.toFixed(hz >= 1000 ? 1 : 2)} Hz`
  }
  const nearest = Math.round(note)
  const cents = Math.round((note - nearest) * 100)
  return cents === 0 ? pitchName(nearest) : `${pitchName(nearest)} ${cents > 0 ? '+' : '−'}${Math.abs(cents)} ct`
}

/** A phase (0 to 1, wrapping) in a unit: as it is, or in degrees. */
export const formatPhase = (phase: number, unit: PhaseUnit): string => (unit === 'degrees' ? `${plain(phase * 360)}°` : plain(phase))

const PITCH_KEY = 'sfxlab:pitch-unit'
const PHASE_KEY = 'sfxlab:phase-unit'

// Storage can be missing or blocked (private mode), so every access is guarded, as in `useStoredState`.
const read = <T>(key: string, fallback: T, isValid: (value: unknown) => value is T): T => {
  try {
    const raw = localStorage.getItem(key)
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw)
      if (isValid(parsed)) return parsed
    }
  } catch {
    // Unreadable or unavailable: the default.
  }
  return fallback
}

const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not kept; the choice still holds for this visit.
  }
}

let units: DisplayUnits | undefined
const listeners = new Set<() => void>()

/** The units now. Not reactive: a component that draws them uses `useDisplayUnits`. */
export const displayUnits = (): DisplayUnits => (units ??= { pitch: read(PITCH_KEY, DEFAULT_UNITS.pitch, isPitchUnit), phase: read(PHASE_KEY, DEFAULT_UNITS.phase, isPhaseUnit) })

const change = (next: DisplayUnits): void => {
  units = next
  for (const listener of listeners) listener()
}

export const setPitchUnit = (pitch: PitchUnit): void => {
  if (displayUnits().pitch === pitch) return
  write(PITCH_KEY, pitch)
  change({ ...displayUnits(), pitch })
}

export const setPhaseUnit = (phase: PhaseUnit): void => {
  if (displayUnits().phase === phase) return
  write(PHASE_KEY, phase)
  change({ ...displayUnits(), phase })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The units, redrawing the component when one is chosen. */
export const useDisplayUnits = (): DisplayUnits => useSyncExternalStore(subscribe, displayUnits, displayUnits)

/** Forgets what was read, so a test can start from the stored values again. */
export const resetDisplayUnits = (): void => {
  units = undefined
}
