import type { ModuleBypassPair, ModuleDefinition, ModuleLibrary } from './module-types'
import { bypassPairs, candidatePairs, isBypassPair } from './node-shape'

/** One line of the bypass pairs a module editor lists (ADR-0008 rule 14, rule 20). */
export interface BypassRow {
  readonly pair: ModuleBypassPair
  /** The default pair (a module with one input and one output of a transport, which declares none) rather than one declared. */
  readonly isDefault: boolean
  /** Whether a use passes it: it has an inner path and its output has one pairing (`bypassPairs`); else it is listed as not passing. */
  readonly passing: boolean
}

const sameAs = (a: ModuleBypassPair, b: ModuleBypassPair): boolean => a.input === b.input && a.output === b.output

/** The pairs the editor lists: those declared, else the default; each with whether it holds. */
export const bypassRows = (definition: ModuleDefinition, modules: ModuleLibrary): readonly BypassRow[] => {
  const holding = bypassPairs(definition, modules)
  return candidatePairs(definition, modules).map((pair) => ({ pair, isDefault: definition.bypass === undefined, passing: holding.some((candidate) => sameAs(candidate, pair)) }))
}

/**
 * Declares `pair` beside the pairs listed now (the default one, when none is declared, becomes a declared pair, so the list stays what
 * the editor showed). The same definition when `pair` is not an input and an output of the module of the same transport, or is listed.
 */
export const addBypassPair = (definition: ModuleDefinition, pair: ModuleBypassPair, modules: ModuleLibrary): ModuleDefinition => {
  const listed = candidatePairs(definition, modules)
  if (!isBypassPair(definition, pair, modules) || listed.some((candidate) => sameAs(candidate, pair))) return definition
  return { ...definition, bypass: [...listed, pair] }
}

/**
 * Takes `pair` out of the list. Removing the default pair declares an empty list, which keeps the default away (`bypass` absent
 * means the default). The same definition when `pair` is not listed.
 */
export const removeBypassPair = (definition: ModuleDefinition, pair: ModuleBypassPair, modules: ModuleLibrary): ModuleDefinition => {
  const listed = candidatePairs(definition, modules)
  if (!listed.some((candidate) => sameAs(candidate, pair))) return definition
  return { ...definition, bypass: listed.filter((candidate) => !sameAs(candidate, pair)) }
}
