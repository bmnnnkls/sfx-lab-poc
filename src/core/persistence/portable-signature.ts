import { MAX_CHANNELS } from '../dsp'
import { validateBundleObjectBudget } from '../library'
import { ROUTE_POLARITIES } from '../patch'
import { CONFIGURED_TYPES } from '../preset'
import { compareCodeUnits } from '../shared'

const fail = (): never => { throw new Error('Invalid library bundle: malformed portable graph signature') }
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256
const parse = (signature: unknown): unknown => {
  if (typeof signature !== 'string' || signature.length > 1024 * 1024) return fail()
  let value: unknown
  try { value = JSON.parse(signature) } catch { return fail() }
  validateBundleObjectBudget(value)
  return value
}
const tupleOrder = (a: unknown, b: unknown): number => compareCodeUnits(JSON.stringify(a), JSON.stringify(b))

/**
 * A portable lane's graph signature (`graphShape`) in its one canonical form: portable signatures have no source graph, so the
 * exact bounded shape is validated, node order (a lane's `nodeIndex`) kept, a configured node's entries and the wires sorted. A
 * node is `[type, channels, whenInactive, config]`: a channel override from 1 to `MAX_CHANNELS` or `null`, `'bypass'` or `null`,
 * and the configuration of a `CONFIGURED_TYPES` node, else `null`. Throws on anything else; the bundle validator then compares
 * the result with the lane's own text, so only a signature already canonical passes.
 */
export const canonicalPortableSignature = (signature: unknown): string => {
  const value = parse(signature)
  if (!Array.isArray(value) || value.length !== 2) return fail()
  const [nodes, connections] = value
  if (!Array.isArray(nodes) || nodes.length > 10000 || !Array.isArray(connections) || connections.length > 100000) return fail()
  const normalized = nodes.map((node: unknown) => {
    if (!Array.isArray(node) || node.length !== 4 || !text(node[0])) return fail()
    const [type, channels, whenInactive, config] = node
    if (channels !== null && (!Number.isInteger(channels) || channels < 1 || channels > MAX_CHANNELS)) return fail()
    if (whenInactive !== null && whenInactive !== 'bypass') return fail()
    if (!CONFIGURED_TYPES.includes(type)) { if (config !== null) return fail(); return node }
    if (!Array.isArray(config) || config.length > 256 || config.some(entry => !Array.isArray(entry) || entry.length !== 2 || !text(entry[0]) || typeof entry[1] !== 'number' || !Number.isFinite(entry[1]))) return fail()
    if (new Set(config.map(entry => entry[0])).size !== config.length) return fail()
    return [type, channels, whenInactive, [...config].sort()]
  })
  for (const c of connections) {
    // A binding is a tuple of four; a route adds `'route'` and its polarity (`null` for the source's own).
    if (!Array.isArray(c) || !(c.length === 4 || (c.length === 6 && c[4] === 'route' && (c[5] === null || ROUTE_POLARITIES.includes(c[5])))) || !Number.isInteger(c[0]) || c[0] < 0 || c[0] >= nodes.length || !text(c[1]) || !Number.isInteger(c[2]) || c[2] < 0 || c[2] >= nodes.length || !text(c[3])) return fail()
  }
  return JSON.stringify([normalized, [...connections].sort(tupleOrder)])
}
