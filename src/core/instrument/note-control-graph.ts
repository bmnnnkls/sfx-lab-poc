import { findNodeDefinition, paramOfPort } from '../dsp'
import { type Patch, withoutRoutes } from '../patch'
import { type RunningStage, instantiateStage, runStage, setStageParam, stageContext } from './executor'
import { compileGraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { bufferKey } from './stages'

const NO_SAMPLES = { get: () => undefined, loopOf: () => undefined }

/** Dynamic counterpart of note-graph constant baking. Helpers retain normal wire ownership. */
export class NoteControlGraph {
  private readonly stage: RunningStage
  private readonly feeds: readonly { nodeId: string; paramId: string; sources: readonly Float32Array[] }[]
  private readonly signature: string
  constructor(patch: Patch, sampleRate: number) {
    this.signature = structure(patch)
    const nodes = patch.nodes.filter((node) => findNodeDefinition(node.type)?.global === true)
    const ids = new Set(nodes.map((node) => node.id))
    // A note graph reads a route as no wire (ADR-0004 rule 8), wherever it reaches this class: its only producer (`noteControlGraph`)
    // leaves them out, and a graph handed here another way must not compile one as modulation among the helpers or sum one into a note
    // parameter either. `withoutRoutes` copies nothing when there is no route.
    const wires = withoutRoutes(patch).connections
    const helpers = { nodes, connections: wires.filter((wire) => ids.has(wire.to.node) && ids.has(wire.from.node)) }
    // Nothing dormant: the note graph reads the helpers' outputs from outside the plan (`feeds`), which no sink of it does.
    const plan = compileGraphPlan(helpers, { sampleRate, dormancy: 'off' })
    const buffers = new BufferPool(plan.graphFrames, 0, 0)
    // One frame per call, no note, no tempo of its own (the default).
    const context = stageContext(sampleRate, NO_SAMPLES)
    context.frames = 1
    this.stage = instantiateStage(plan.stage, plan.buffers, buffers, context)
    const feeds = new Map<string, { nodeId: string; paramId: string; sources: Float32Array[]; valid: boolean }>()
    for (const wire of wires) {
      const paramId = paramOfPort(wire.to.port)
      if (!paramId || ids.has(wire.to.node)) continue
      const key = bufferKey(wire.to.node, paramId)
      const entry = feeds.get(key) ?? { nodeId: wire.to.node, paramId, sources: [], valid: true }
      const source = plan.outputs.get(bufferKey(wire.from.node, wire.from.port))
      if (source !== undefined) entry.sources.push(buffers.channel(plan.buffers[source] as PlanBuffer, 0))
      else entry.valid = false
      feeds.set(key, entry)
    }
    this.feeds = [...feeds.values()].filter((entry) => entry.valid)
  }
  get clocked(): boolean { return this.stage.nodes.length > 0 }

  /** Parameter-only/configuration updates never clock a helper. Structural changes reset it. */
  sync(patch: Patch): boolean {
    if (structure(patch) !== this.signature) return false
    for (const node of patch.nodes) for (const [id, value] of Object.entries(node.params)) this.setParam(node.id, id, value)
    return true
  }
  setParam(nodeId: string, paramId: string, value: number): void { setStageParam(this.stage, nodeId, paramId, value) }
  process(write: (nodeId: string, paramId: string, value: number) => void): void {
    runStage(this.stage)
    for (const feed of this.feeds) {
      let value = 0
      for (const source of feed.sources) value += source[0] ?? 0
      if (Number.isFinite(value)) write(feed.nodeId, feed.paramId, value)
    }
  }
}

const structure = (patch: Patch): string => JSON.stringify([patch.nodes.map(n => [n.id, n.type]), patch.connections.map(w => [w.from.node, w.from.port, w.to.node, w.to.port])])
