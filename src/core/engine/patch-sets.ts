import { findNodeDefinition } from '../dsp'
import { type Patch, setNodeParam, withRouteDepth } from '../patch'

/**
 * The values `track/setParam` and `track/setRouteDepth` give an instrument's patch, kept beside it: a knob turned, a preset
 * recalled or a route's depth moved allocates nothing on the audio thread (ADR-0005 rule 1), where a new patch per set did. They
 * are written into the patch when the instrument is built again for another voice count (`applyTo`), so the rebuild plays them,
 * as it played the patch the sets rebuilt before.
 */
export class PatchSets {
  /** Each parameter's slot, by node and parameter id; each route's, by wire id. */
  private readonly params = new Map<string, Map<string, number>>()
  private readonly depths = new Map<string, number>()
  /** Per slot: what it addresses, its value, and whether it was set since the patch was given. */
  private readonly nodeIds: string[] = []
  private readonly paramIds: string[] = []
  private readonly wireIds: string[] = []
  private readonly values: Float64Array
  private readonly changed: Uint8Array
  /** The slots set, the first `count`, in the order they were first set. */
  private readonly order: Int32Array
  private count = 0

  constructor(patch: Patch) {
    for (const node of patch.nodes) {
      const byParam = new Map<string, number>()
      for (const spec of findNodeDefinition(node.type)?.params ?? []) {
        byParam.set(spec.id, this.nodeIds.length)
        this.nodeIds.push(node.id)
        this.paramIds.push(spec.id)
        this.wireIds.push('')
      }
      this.params.set(node.id, byParam)
    }
    for (const wire of patch.connections) {
      if (wire.role !== 'route') continue
      this.depths.set(wire.id, this.nodeIds.length)
      this.nodeIds.push('')
      this.paramIds.push('')
      this.wireIds.push(wire.id)
    }
    this.values = new Float64Array(this.nodeIds.length)
    this.changed = new Uint8Array(this.nodeIds.length)
    this.order = new Int32Array(this.nodeIds.length)
  }

  /** Keeps `values[index]` for a parameter of the patch; false, keeping nothing, when it has no such parameter. */
  setParam(nodeId: string, paramId: string, values: Float64Array, index: number): boolean {
    const slot = this.params.get(nodeId)?.get(paramId)
    if (slot === undefined) return false
    this.keep(slot, values, index)
    return true
  }

  /** Keeps `values[index]` for a route's depth; false when the patch has no such route. */
  setDepth(wireId: string, values: Float64Array, index: number): boolean {
    const slot = this.depths.get(wireId)
    if (slot === undefined) return false
    this.keep(slot, values, index)
    return true
  }

  private keep(slot: number, values: Float64Array, index: number): void {
    this.values[slot] = values[index] as number
    if (this.changed[slot] === 1) return
    this.changed[slot] = 1
    this.order[this.count++] = slot
  }

  /** `patch` with every value kept written into it (the patch this was made from, or one with the same nodes and wires); afterwards none is kept. */
  applyTo(patch: Patch): Patch {
    let result = patch
    for (let i = 0; i < this.count; i++) {
      const slot = this.order[i] as number
      const value = this.values[slot] as number
      const wireId = this.wireIds[slot] as string
      result = wireId === '' ? setNodeParam(result, this.nodeIds[slot] as string, this.paramIds[slot] as string, value) : withRouteDepth(result, wireId, value)
      this.changed[slot] = 0
    }
    this.count = 0
    return result
  }
}
