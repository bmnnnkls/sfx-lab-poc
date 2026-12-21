import {
  type ModuleBypassPair,
  type ModuleDefinition,
  type ModuleKnob,
  type ModuleLibrary,
  type ModulePort,
  type PortRef,
  exposedKnobId,
  exposedPortId,
  isBypassPair,
  pruneModuleInterface,
} from '../patch'
import { LIMITS } from './format'
import { type Entry, buildInDependencyOrder } from './dependency-order'
import { type Raw, type Warn, asList, isRecord, nonEmptyText } from './raw'
import { sanitizePatch } from './sanitize-patch'

const readRef = (raw: unknown): PortRef | null =>
  isRecord(raw) && typeof raw.node === 'string' && typeof raw.port === 'string' ? { node: raw.node, port: raw.port } : null

const readPorts = (raw: unknown): ModulePort[] =>
  asList(raw)
    .slice(0, LIMITS.portsPerModule)
    .flatMap((item) => {
      const inner = isRecord(item) ? readRef(item.inner) : null
      return inner && isRecord(item)
        ? [{ id: exposedPortId(inner), label: nonEmptyText(item.label, inner.port, 40), inner }]
        : []
    })

const readKnobs = (raw: unknown): ModuleKnob[] =>
  asList(raw)
    .slice(0, LIMITS.portsPerModule)
    .flatMap((item) =>
      isRecord(item) && typeof item.node === 'string' && typeof item.param === 'string'
        ? [{ id: exposedKnobId(item.node, item.param), label: nonEmptyText(item.label, item.param, 40), node: item.node, param: item.param }]
        : [],
    )

/** The bypass pairs as the file gives them, each an input id and an output id; checked against the ports once they are known. */
const readBypass = (raw: unknown): ModuleBypassPair[] | undefined =>
  Array.isArray(raw)
    ? asList(raw)
        .slice(0, LIMITS.portsPerModule)
        .flatMap((item) => (isRecord(item) && typeof item.input === 'string' && typeof item.output === 'string' ? [{ input: item.input, output: item.output }] : []))
    : undefined

/**
 * One module, built against the modules that are already known to be valid. Invalid ports and knobs are dropped, and so is a
 * bypass pair that is not an input and an output of the module of the same transport, or repeats one (ADR-0008
 * rule 14). A module whose file has no `bypass` list has none (its default pair, if any, is the shape's: `bypassPairs`).
 */
const sanitizeModule = (raw: Raw, id: string, sampleIds: ReadonlySet<string>, library: ModuleLibrary, warn: Warn): ModuleDefinition => {
  const name = nonEmptyText(raw.name, 'Module', 60)
  const where = `Module "${name}"`
  const definition: ModuleDefinition = {
    id,
    name,
    patch: sanitizePatch(raw.patch, where, sampleIds, library, warn, 'any'),
    inputs: readPorts(raw.inputs),
    outputs: readPorts(raw.outputs),
    knobs: readKnobs(raw.knobs),
  }
  const pruned = pruneModuleInterface(definition, library)
  if (pruned !== definition) warn(`${where}: dropped ports or knobs that point at things that do not exist`)
  const pairs = readBypass(raw.bypass)
  if (pairs === undefined) return pruned
  // What the file listed, malformed entries included, so a list of junk is no list either.
  const listed = Math.min(asList(raw.bypass).length, LIMITS.portsPerModule)
  const seen = new Set<string>()
  const bypass = pairs.filter((pair) => {
    const key = JSON.stringify([pair.input, pair.output])
    if (seen.has(key) || !isBypassPair(pruned, pair, library)) return false
    seen.add(key)
    return true
  })
  if (bypass.length !== listed) warn(`${where}: dropped bypass pairs that are malformed or not an input and an output of the same kind`)
  // A list the file gave and none of whose entries held is no list: an empty one would suppress the default pair (`bypassPairs`).
  return bypass.length === 0 && listed > 0 ? pruned : { ...pruned, bypass }
}

const referencedModules = (raw: Raw): string[] =>
  asList(isRecord(raw.patch) ? raw.patch.nodes : []).flatMap((node) =>
    isRecord(node) && node.type === 'module' && typeof node.moduleId === 'string' ? [node.moduleId] : [],
  )

/**
 * The module library of a file. Modules can contain uses of other modules, so each is built once the ones it
 * uses are; a module that (directly or not) contains itself can never be built and is dropped.
 */
export const sanitizeModules = (raw: unknown, sampleIds: ReadonlySet<string>, warn: Warn): ModuleDefinition[] => {
  const rawList = asList(raw)
  if (rawList.length > LIMITS.modules) warn(`Only the first ${LIMITS.modules} modules were kept`)

  const seen = new Set<string>()
  const entries: Entry[] = []
  for (const item of rawList.slice(0, LIMITS.modules)) {
    if (!isRecord(item) || typeof item.id !== 'string' || seen.has(item.id)) {
      warn('Skipped a malformed or duplicate module')
      continue
    }
    seen.add(item.id)
    entries.push({ raw: item, id: item.id })
  }

  return buildInDependencyOrder<ModuleDefinition>(
    entries,
    referencedModules,
    (entry, library) => sanitizeModule(entry.raw, entry.id, sampleIds, library, warn),
    (count) => warn(`Dropped ${count} module(s) that contain themselves`),
  )
}
