import { isRecord } from './raw'

/*
 * Library records saved before I3a step 3, a build before the engine PI among them (catalog and bundle v2), hold `PatchNode.stereo`
 * where a node now holds its channel override, `PatchNode.channels` (ADR-0006 rule 6). A library record is compared with what
 * the sanitizer makes of it and refused when they differ (`validateLibraryPayloads`, a v1 catalog's upgrade), and a stored
 * catalog is used as it is, so a catalog is read here first: `stereo: true` becomes `channels: 2`, and the old key goes. A
 * project file has no such reader (v16 is one shape): its sanitizer drops `stereo` as any field a node does not have. The
 * library signs the override in the shape `stereo` had (decision 7 of the I3a plan), so every signature stays as it was. This
 * reader goes with the catalog's and the bundle's next bump, which sets v2 aside.
 */

/** A node with `stereo`: `channels: 2` where it was true and no override was set, the key gone. Others as they are. */
const readNode = (node: unknown): unknown => {
  if (!isRecord(node) || !('stereo' in node)) return node
  const { stereo, ...rest } = node
  return stereo === true && rest.channels === undefined ? { ...rest, channels: 2 } : rest
}

const readGraph = (graph: unknown): unknown => {
  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !graph.nodes.some((node) => isRecord(node) && 'stereo' in node)) return graph
  return { ...graph, nodes: graph.nodes.map(readNode) }
}

const readPayload = (payload: unknown): unknown => {
  if (!isRecord(payload)) return payload
  const modules = Array.isArray(payload.modules) ? payload.modules.map((module) => (isRecord(module) ? { ...module, patch: readGraph(module.patch) } : module)) : payload.modules
  return {
    ...payload,
    ...('patch' in payload ? { patch: readGraph(payload.patch) } : {}),
    ...('noteGraph' in payload ? { noteGraph: readGraph(payload.noteGraph) } : {}),
    ...('graph' in payload ? { graph: readGraph(payload.graph) } : {}),
    ...(modules === undefined ? {} : { modules }),
  }
}

/** Whether any graph a revision's payload holds has a node with `stereo`. */
const holdsStereo = (payload: unknown): boolean => {
  if (!isRecord(payload)) return false
  const graphs = [payload.patch, payload.noteGraph, payload.graph, ...(Array.isArray(payload.modules) ? payload.modules.map((module) => (isRecord(module) ? module.patch : undefined)) : [])]
  return graphs.some((graph) => isRecord(graph) && Array.isArray(graph.nodes) && graph.nodes.some((node) => isRecord(node) && 'stereo' in node))
}

/**
 * A library catalog (stored, or a bundle's, of either version) with every revision's nodes read as above. The same object
 * when no node holds `stereo`, as every catalog saved since does; anything malformed is left for the validation to refuse.
 */
export const readLegacyChannels = <T>(catalog: T): T => {
  if (!isRecord(catalog) || !Array.isArray(catalog.revisions) || !catalog.revisions.some((revision) => isRecord(revision) && holdsStereo(revision.payload))) return catalog
  return { ...catalog, revisions: catalog.revisions.map((revision) => (isRecord(revision) && holdsStereo(revision.payload) ? { ...revision, payload: readPayload(revision.payload) } : revision)) } as T
}
