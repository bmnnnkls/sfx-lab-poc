import { effectiveParamKey } from '../patch'
import { flatControlNodeId } from './resolve'
import type { ControlTarget } from './types'

/**
 * The key the engine reports a parameter's effective value under (`EngineStatus.effective`, `effectiveParamKey`), or null for a
 * target it doesn't report: a mixer control, an expression lane, and a note graph's parameter (outside the modulation model).
 */
export const effectiveKeyOf = (target: ControlTarget): string | null =>
  target.kind === 'graph' && target.domain !== 'notes' ? effectiveParamKey(target.domain, flatControlNodeId(target), target.paramId) : null
