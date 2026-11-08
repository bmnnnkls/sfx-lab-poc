import { type NodeDefinitionV2, type PortSpecV2, initialLatchEvents, paramOfPort, portedDefinitions } from '../dsp'
import { type Patch, topologicalOrder } from '../patch'
import { runtimeDefinition } from './definitions'
import { BufferTable, type PlanBuffer } from './pool'
import { bufferKey, planStages } from './stages'
import type { LegacyNodeSetup } from './v1-adapter'

/*
 * The compiled plan of a graph (ADR-0005): pure data, worked out once from a patch, which `executor.ts` instantiates over
 * a buffer pool and runs. Every buffer is an index into `buffers` (`pool.ts`); every parameter an index into its
 * definition's `params`.
 *
 * It decides what `compileStage` decided, the same way, so the sound does not change (I1 is sound-neutral, ADR-0002 rule
 * 5): a wire's channels come from `PatchNode.stereo` as `stereoPorts` decides them (one or two, ADR-0006 rule 6 in its I1
 * form); a single source of the input's channel count is read in place, anything else is summed into a buffer of the
 * input's own (a mono source heard in every channel); a wired parameter socket replaces the stored value and takes no
 * automation; the voice→shared boundaries are mono sums. In I1 the plan is still computed where the graph is built; I4
 * moves it into the command (ADR-0010), with the flattening of modules that `diffProject` does today.
 */

/** Several wires into one input, summed into the input's own buffer before the node runs. */
export interface PlanSum {
  readonly target: number
  readonly sources: readonly number[]
}

/** A wired parameter socket: the sum of its sources' first frame is the parameter's value, or their sum per frame when one varies. */
export interface PlanFeed {
  readonly param: number
  readonly sources: readonly number[]
  /** A buffer for the per-frame sum of several sources; -1 for one source, whose own buffer is read. */
  readonly scratch: number
}

export interface PlanNode {
  readonly id: string
  readonly type: string
  /** One instance per channel, each handed its channel's views (`PatchNode.stereo` on a `lift` node); otherwise one. */
  readonly lifted: boolean
  /** What each instance's `create` gets, in channel order. The voice's salt is filled in when a voice is instantiated. */
  readonly setups: readonly LegacyNodeSetup[]
  readonly sampleId?: string
  readonly trackId?: string
  /** Per input port, the buffer the node reads (its single source's, or the sum's); -1 when unconnected. */
  readonly inputs: readonly number[]
  readonly outputs: readonly number[]
  readonly sums: readonly PlanSum[]
  readonly feeds: readonly PlanFeed[]
  /** Every parameter's value before anything sets it: the stored one, else the default. */
  readonly values: readonly number[]
  /**
   * Per parameter, the latch events (ADR-0005 `latch`) its first block shows: a latched parameter the patch stores counts
   * as one set from outside, as the v1 compiler's `setParam` at creation did (a switch stored on pulses once). 0 elsewhere.
   */
  readonly latched: readonly number[]
  /** Per parameter, the graph-region buffer an automation curve is written to; -1 for a wired or structural one, which takes none. */
  readonly automation: readonly number[]
  /**
   * The input buffers whose varying makes the outputs vary (feeding a wired socket downstream per frame): every input of
   * a node that is not lifted, and only the one-channel inputs of a lifted one, whose channel inputs v1 handed over as
   * views it never marked.
   */
  readonly varyingFrom: readonly number[]
  /** For a sink (`Output`, `Track out`): the buffer of its first input, which the graph's output adds up; -1 otherwise. */
  readonly sink: number
}

export interface PlanStage {
  /** Nodes in execution order. */
  readonly nodes: readonly PlanNode[]
}

/**
 * Where step 6 replaces non-finite frames with 0 and counts them, recorded here, not yet acted on: the voice sum (after
 * the voices, before the shared stage), each input of the shared stage (a boundary sum, after the voices), and the
 * track's output (an insert graph's out, after its stage).
 */
export interface SanitizePoint {
  readonly kind: 'voice-sum' | 'shared-input' | 'track-output'
  readonly buffer: number
}

/** One voice output read by the shared stage: summed over the sounding voices into a mono graph buffer. */
export interface PlanBoundary {
  readonly key: string
  /** The voice-region buffer of the voice output; -1 when the port does not exist. */
  readonly source: number
  readonly target: number
}

interface PlanBase {
  readonly buffers: readonly PlanBuffer[]
  readonly graphFrames: number
  readonly voiceFrames: number
  readonly sanitize: readonly SanitizePoint[]
  /** Every node output's buffer by `bufferKey`, and the boundary sums under their voice output's key. */
  readonly outputs: ReadonlyMap<string, number>
}

/** An instrument's patch: the global, voice and shared stages of `planStages`, and the mono mix they add up to. */
export interface InstrumentPlan extends PlanBase {
  readonly global: PlanStage
  readonly voice: PlanStage
  readonly shared: PlanStage
  readonly boundaries: readonly PlanBoundary[]
  /** What the voices' sinks add up to (mono), before anything of the shared stage is added. */
  readonly voiceSum: number
  /** The instrument's mono output: the voice sum, then the shared stage's sinks added. */
  readonly mix: number
}

/** A graph with one copy of every node, in topological order: an insert graph, or the helpers of a note graph. */
export interface GraphPlan extends PlanBase {
  readonly stage: PlanStage
  /** The graph's stereo output: its sinks added up, a mono one heard in both channels. */
  readonly out: number
}

export interface PlanSettings {
  readonly sampleRate: number
}

/**
 * A port's channels: one for notes and for a declared mono port, two for a fixed stereo one, else the node's own: two in a
 * stereo node (`PatchNode.stereo`) that is lifted or handles the layout itself, one otherwise.
 */
const portChannels = (port: PortSpecV2, wide: boolean): 1 | 2 => {
  if (port.kind === 'notes') return 1
  return port.channels ?? (wide ? 2 : 1)
}

/** The node types that run natively (`dsp/registry.ts`), not through the v1 adapter, while I1 lands in batches. */
const NATIVE: ReadonlySet<string> = new Set(portedDefinitions.map((definition) => definition.type))

/** `NodeSetup.structural`: the structural parameters' values at their index, 0 elsewhere. */
const structuralValues = (definition: NodeDefinitionV2, values: readonly number[]): Float64Array =>
  Float64Array.from(definition.params, (spec, index) => (spec.structural === true ? (values[index] as number) : 0))

/**
 * One stage: its nodes in `order`, their buffers in `region`. `outputs` holds the buffers of other stages this one reads
 * (the global stage's, the boundary sums) and gains this stage's.
 */
const compileStage = (
  patch: Patch,
  order: readonly string[],
  region: 'graph' | 'voice',
  table: BufferTable,
  outputs: Map<string, number>,
  settings: PlanSettings,
): PlanStage => {
  const nodesById = new Map(patch.nodes.map((node) => [node.id, node]))
  const nodes: PlanNode[] = []

  for (const id of order) {
    const node = nodesById.get(id)
    if (!node) continue
    const definition = runtimeDefinition(node.type)
    const policy = definition.channels ?? 'lift'
    const lifted = node.stereo === true && policy === 'lift'
    // A stereo node's undeclared ports have two channels: one per instance when lifted, both for a native `layout` node
    // (`Track in`, whose output follows `PatchNode.stereo`, ADR-0006 rule 4 in its I1 form). An adapted `layout` node (one
    // with fixed stereo ports in v1: Pan, Mono sum) keeps its other ports at one channel under a stray `stereo`, as v1 did,
    // and a `mono` node stays one channel.
    const wide = lifted || (node.stereo === true && policy === 'layout' && NATIVE.has(node.type))

    const outputSlots = definition.outputs.map((port) => {
      const buffer = table.add(region, portChannels(port, wide))
      outputs.set(bufferKey(id, port.id), buffer)
      return buffer
    })

    const sums: PlanSum[] = []
    const varyingFrom: number[] = []
    const inputSlots = definition.inputs.map((port) => {
      const sources = patch.connections
        .filter((connection) => connection.to.node === id && connection.to.port === port.id)
        .map((connection) => outputs.get(bufferKey(connection.from.node, connection.from.port)))
        .filter((buffer): buffer is number => buffer !== undefined)
      if (sources.length === 0) return -1
      const channels = portChannels(port, wide)
      const single = sources.length === 1 && table.buffers[sources[0] as number]?.channels === channels
      const input = single ? (sources[0] as number) : table.add(region, channels)
      if (!single) sums.push({ target: input, sources })
      if (!lifted || channels === 1) varyingFrom.push(input)
      return input
    })

    // Parameter sockets, in the order their first wire appears: each wired parameter is read from its wires every block.
    const wired = new Map<number, number[]>()
    for (const connection of patch.connections) {
      const paramId = connection.to.node === id ? paramOfPort(connection.to.port) : undefined
      const source = paramId === undefined ? undefined : outputs.get(bufferKey(connection.from.node, connection.from.port))
      const param = paramId === undefined ? -1 : definition.params.findIndex((spec) => spec.id === paramId)
      if (source === undefined || param < 0) continue
      wired.set(param, [...(wired.get(param) ?? []), source])
    }
    const feeds: PlanFeed[] = [...wired].map(([param, sources]) => ({
      param,
      sources,
      scratch: sources.length > 1 ? table.add(region, 1) : -1,
    }))

    const values = definition.params.map((spec) => node.params[spec.id] ?? spec.default)
    const latched = definition.params.map((spec) => initialLatchEvents(spec, node.params[spec.id]))
    // Curves land in the graph region, once for every voice.
    const automation = definition.params.map((spec, index) => (wired.has(index) || spec.structural === true ? -1 : table.add('graph', 1)))
    const structural = structuralValues(definition, values)
    const stereoNode = !lifted && [...definition.inputs, ...definition.outputs].some((port) => portChannels(port, wide) === 2)
    const legacyParams = { ...node.params }
    const setups: LegacyNodeSetup[] = Array.from({ length: lifted ? 2 : 1 }, (_, channel) => ({
      sampleRate: settings.sampleRate,
      structural,
      channels: stereoNode && definition.channels === 'layout' ? 2 : 1,
      layout: stereoNode && definition.channels === 'layout' ? 'stereo' : 'mono',
      quality: 'normal',
      voiceSalt: 0,
      ...(lifted ? { legacyChannel: channel === 0 ? (0 as const) : (1 as const) } : {}),
      legacyParams,
    }))

    nodes.push({
      id,
      type: node.type,
      lifted,
      setups,
      ...(node.sampleId === undefined ? {} : { sampleId: node.sampleId }),
      ...(node.trackId === undefined ? {} : { trackId: node.trackId }),
      inputs: inputSlots,
      outputs: outputSlots,
      sums,
      feeds,
      values,
      latched,
      automation,
      varyingFrom,
      sink: definition.sink === true ? (inputSlots[0] ?? -1) : -1,
    })
  }
  return { nodes }
}

/**
 * An instrument's plan: the global stage first (its buffers are what the other two read, shared by all voices), then the
 * shared stage, fed by the global buffers and the boundary sums, then the voice stage, laid out once and instantiated
 * per voice. Throws for a cyclic patch, as `planStages` does.
 */
export const compileInstrumentPlan = (patch: Patch, settings: PlanSettings): InstrumentPlan => {
  const stages = planStages(patch)
  const table = new BufferTable()
  const globalOutputs = new Map<string, number>()
  const global = compileStage(patch, stages.globalOrder, 'graph', table, globalOutputs, settings)

  const targets = stages.boundaries.map((key) => [key, table.add('graph', 1)] as const)
  const sharedOutputs = new Map([...globalOutputs, ...targets])
  const shared = compileStage(patch, stages.sharedOrder, 'graph', table, sharedOutputs, settings)

  const voiceOutputs = new Map(globalOutputs)
  const voice = compileStage(patch, stages.voiceOrder, 'voice', table, voiceOutputs, settings)
  const boundaries = targets.map(([key, target]) => ({ key, source: voiceOutputs.get(key) ?? -1, target }))
  const voiceSum = table.add('graph', 1)
  const mix = table.add('graph', 1)

  return {
    buffers: table.buffers,
    graphFrames: table.graphFrames,
    voiceFrames: table.voiceFrames,
    global,
    voice,
    shared,
    boundaries,
    voiceSum,
    mix,
    sanitize: [{ kind: 'voice-sum', buffer: voiceSum }, ...boundaries.map(({ target }) => ({ kind: 'shared-input' as const, buffer: target }))],
    outputs: new Map([...voiceOutputs, ...sharedOutputs]),
  }
}

/** A graph's plan: one stage of every node in topological order (none for a cyclic patch). */
export const compileGraphPlan = (patch: Patch, settings: PlanSettings): GraphPlan => {
  const table = new BufferTable()
  const outputs = new Map<string, number>()
  const stage = compileStage(patch, topologicalOrder(patch) ?? [], 'graph', table, outputs, settings)
  const out = table.add('graph', 2)
  return {
    buffers: table.buffers,
    graphFrames: table.graphFrames,
    voiceFrames: table.voiceFrames,
    stage,
    out,
    sanitize: [{ kind: 'track-output', buffer: out }],
    outputs,
  }
}
