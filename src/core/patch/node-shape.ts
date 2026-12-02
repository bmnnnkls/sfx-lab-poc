import { ACTIVE_SPEC, DOWNMIX_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE, type NodeCategory, type NodeDefinition, type ParamSpec, type PortSpec, channelsOf, downmixLayout, drawnInputs, findNodeDefinition, hasChannelOverride, liveSpec, paramSockets, RETURN_IN_TYPE, TRACK_OUT_TYPE } from '../dsp'
import { channelOverride } from './channel-counts'
import { findNoteNode } from '../notefx'
import { controlParamKey, moduleControls } from './module-controls'
import { nodeTitles } from './titles'
import { MODULE_NODE_TYPE, type ModuleBypassPair, type ModuleDefinition, type ModuleLibrary, type ModulePort } from './module-types'
import { type ModulePaths, modulePaths } from './module-paths'
import type { PatchNode } from './types'

/** Which kind of patch a node belongs to: sound (`audio`) or notes (`notes`). */
export type NodeDomain = 'audio' | 'notes'

/**
 * How a wire travels in the patcher: the editor's view of a port, which draws and connects by it. `signal` is sound of any
 * width, `notes` a stream of note events and `control` a value that changes slowly (a knob's, a parameter socket's). The DSP
 * contract has only `PortKind` (`audio` and `notes`) and channels (ADR-0003, ADR-0006); the shape derives this one from the
 * port's kind and, for `control`, from `CONTROL_PORTS`. Width is not a kind: any audio output connects to any audio input
 * (ADR-0006 rule 3; a wider signal into a narrower input is downmixed by the table).
 */
export type WireKind = 'signal' | 'notes' | 'control'

/** A port as the editor sees it. An absent `kind` is `signal`. */
export interface ShapePort {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  /** On a parameter socket: the parameter's range, default and unit, so a knob can be made from the socket. */
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  readonly kind?: WireKind
  /**
   * The channels the port carries where the node alone says, when more than one: a count its definition declares, or the
   * node's channel override on a port that follows it. Absent: one, or what reaches it, which only the whole patch tells
   * (`channelCounts`).
   */
  readonly channels?: number
  /** On a parameter socket: the id of the parameter the port drives (`paramSockets`). */
  readonly param?: string
}

/** What the editor and the connection rules need to know about a node: its ports and parameters. */
export type NodeShape = Pick<NodeDefinition, 'label' | 'description' | 'keywords' | 'panelKind' | 'indicator' | 'inNotes' | 'params' | 'usesSample' | 'usesTuning'> & {
  readonly inputs: readonly ShapePort[]
  readonly outputs: readonly ShapePort[]
  /** `PatchNode.channels` applies to the node (`hasChannelOverride`). */
  readonly hasChannelOverride?: boolean
  /** Where the picker files it; a module's is `Modules`. */
  readonly category?: NodeCategory | 'Modules'
  /** The node refers to another track and the editor shows a track picker: `notes` takes notes from an instrument track, `return` sends to a return track, `audio` takes another track's sound. */
  readonly usesTrack?: 'notes' | 'return' | 'audio'
  /**
   * The node offers bypass (ADR-0008 rule 2): it has bypass pairs, so `whenInactive: 'bypass'` passes them on while it is off. A
   * note effect with one notes input and one notes output, a module use with pairs (`bypassPairs`), and a sound node that declares
   * `bypass` (since I4b step 3: every sound node with one main audio input and output, and the compressor's main path; decision 7).
   */
  readonly bypassable?: boolean
  readonly domain?: NodeDomain
}

/**
 * The ports the patcher draws as `control` and connects as one: a knob's or a pad's value, a modulator's output, an
 * indicator's input, a meter's reading. They are mono signals of one channel in the contract, which cannot say this; the
 * parameter sockets are `control` too (`socketPort`). The registry test names a port that does not exist. It is a list and not a
 * rule over `carries` (ADR-0003): a knob's or a meter's `value` port carries the same as the gain's `cv` or the filter's
 * `cutoff`, which are not controls, and the MIDI CC node's output and the pitch analyser's `confidence` carry `unipolar` and are.
 */
export const CONTROL_PORTS: Readonly<Record<string, readonly string[]>> = {
  midiCC: ['out'],
  random: ['out'],
  compressor: ['gr'],
  control: ['out'],
  xyPad: ['out', 'y'],
  switch: ['out'],
  selector: ['out'],
  led: ['in'],
  display: ['in'],
  bar: ['in'],
  follower: ['out'],
  level: ['out'],
  pitch: ['out', 'confidence'],
}

/**
 * Sound connects to sound and notes to notes, never across, whatever the widths: a narrower signal is heard in every channel
 * of a wider input, and a wider one is downmixed by the table into a narrower input (ADR-0006 rule 3). A `control` (a knob's
 * value, a parameter socket) joins controls and signals either way: into a signal input it is a constant, and a signal into
 * a control socket is read once per block (a wider one downmixed). It never meets notes.
 */
export const kindsConnect = (from: WireKind = 'signal', to: WireKind = 'signal'): boolean =>
  from === to || (from === 'control' && to === 'signal') || (from === 'signal' && to === 'control')

export const findModule = (modules: ModuleLibrary, id: string | undefined): ModuleDefinition | undefined =>
  id === undefined ? undefined : modules.find((candidate) => candidate.id === id)

/**
 * The parameters of a module use that come from the control nodes inside the module (`moduleControls`): one per value of a
 * control, with the control's own live range, curve and unit, named after it. Those already exposed as a knob keep the knob.
 */
const controlSpecs = (definition: ModuleDefinition, known: ReadonlySet<string>): ParamSpec[] => {
  const titles = nodeTitles(definition.patch, [])
  return moduleControls(definition).flatMap(({ node, params }) => {
    const shape = describeNode(node)
    return params.flatMap((param) => {
      const id = controlParamKey(node.id, param)
      const spec = shape?.params.find((candidate) => candidate.id === param)
      if (!spec || known.has(id)) return []
      const resolved = resolveSpec(node, spec)
      const axis = param === 'x' ? ' X' : param === 'y' ? ' Y' : ''
      return [{ ...resolved, id, label: `${titles.get(node.id) ?? shape?.label ?? ''}${axis}`, default: node.params[param] ?? spec.default }]
    })
  })
}

/** A module use's parameters: its exposed knobs, then the values of the controls inside it. */
const moduleParams = (definition: ModuleDefinition, modules: ModuleLibrary): ParamSpec[] => {
  const knobs = knobSpecs(definition, modules)
  return [...knobs, ...controlSpecs(definition, new Set(knobs.map((spec) => spec.id)))]
}

/** The shape of a module's knob parameters: the inner node's own spec, renamed, defaulting to its current value. */
const knobSpecs = (definition: ModuleDefinition, modules: ModuleLibrary): ParamSpec[] =>
  definition.knobs.flatMap((knob) => {
    const inner = definition.patch.nodes.find((node) => node.id === knob.node)
    const spec = inner && describeNode(inner, modules)?.params.find((candidate) => candidate.id === knob.param)
    return inner && spec ? [{ ...spec, id: knob.id, label: knob.label, default: inner.params[knob.param] ?? spec.default }] : []
  })

/** A module's port as the outside sees it: the inner port's kind and known channels carry over, so wires stay type-checked. */
const outsidePorts = (
  definition: ModuleDefinition,
  ports: readonly ModulePort[],
  direction: 'inputs' | 'outputs',
  modules: ModuleLibrary,
): ShapePort[] =>
  ports.map(({ id, label, inner }) => {
    const node = definition.patch.nodes.find((candidate) => candidate.id === inner.node)
    const port = node && describeNode(node, modules)?.[direction].find((candidate) => candidate.id === inner.port)
    return { id, label, ...(port?.kind === undefined ? {} : { kind: port.kind }), ...(port?.channels === undefined ? {} : { channels: port.channels }) }
  })

/** How a port of a use travels (ADR-0008 rule 14's "transport"): notes, or audio, a control's value among it. */
const transportOf = (port: ShapePort | undefined): 'notes' | 'audio' | undefined => (port === undefined ? undefined : port.kind === 'notes' ? 'notes' : 'audio')

/**
 * Whether a pair of a module's ports can be a bypass pair (ADR-0008 rule 14): an input and an output of the module, of the same
 * transport (notes with notes, audio with audio).
 */
export const isBypassPair = (definition: ModuleDefinition, pair: ModuleBypassPair, modules: ModuleLibrary): boolean => {
  const input = definition.inputs.find((port) => port.id === pair.input)
  const output = definition.outputs.find((port) => port.id === pair.output)
  if (!input || !output) return false
  const [inside] = outsidePorts(definition, [input], 'inputs', modules)
  const [outside] = outsidePorts(definition, [output], 'outputs', modules)
  return transportOf(inside) !== undefined && transportOf(inside) === transportOf(outside)
}

/**
 * The pairs a module declares, else the default pair of a module with exactly one input and one output that are both sound signals or
 * both notes (a control's value is no signal to pass on: VCV's rule, never unrelated signals), else none. Before rule 14's two rules.
 */
export const candidatePairs = (definition: ModuleDefinition, modules: ModuleLibrary): readonly ModuleBypassPair[] => {
  if (definition.bypass !== undefined) return definition.bypass
  if (definition.inputs.length !== 1 || definition.outputs.length !== 1) return []
  const [input] = outsidePorts(definition, definition.inputs, 'inputs', modules)
  const [output] = outsidePorts(definition, definition.outputs, 'outputs', modules)
  const kind = input?.kind ?? 'signal'
  return kind !== 'control' && kind === (output?.kind ?? 'signal') ? [{ input: definition.inputs[0]!.id, output: definition.outputs[0]!.id }] : []
}

/**
 * Of `pairs`, those whose output's inner end no other output port shares with another pairing (ADR-0008 rule 14's second rule): ports
 * on one inner output are both unpaired or both paired with the same inputs, else neither port's pair is given.
 */
const onePairingPerOutput = (definition: ModuleDefinition, pairs: readonly ModuleBypassPair[], paths: ModulePaths): readonly ModuleBypassPair[] => {
  const pairing = (output: string): string => JSON.stringify(pairs.filter((pair) => pair.output === output).map((pair) => pair.input).sort())
  const byEnd = new Map<string, string>()
  const refused = new Set<string>()
  const keys = new Map<string, string>()
  for (const port of definition.outputs) {
    const end = paths.end(port.id, 'outputs')
    if (end === null) continue
    const key = JSON.stringify([end.node, end.port])
    keys.set(port.id, key)
    const own = pairing(port.id)
    const other = byEnd.get(key)
    if (other === undefined) byEnd.set(key, own)
    else if (other !== own) refused.add(key)
  }
  return refused.size === 0 ? pairs : pairs.filter((pair) => !refused.has(keys.get(pair.output) ?? ''))
}

/** The last answer of `bypassPairs` per definition, with the library it was worked out against (both are immutable values). */
const pairsCache = new WeakMap<ModuleDefinition, { readonly modules: ModuleLibrary; readonly pairs: readonly ModuleBypassPair[] }>()

/**
 * The pairs a use of the module passes while it is bypassed (ADR-0008 rule 14): those its definition declares, else the default pair
 * (`candidatePairs`), each given only where both of the rule's conditions hold. **An inner path**: signal wires between the module's
 * nodes, through the uses inside it, join the input's inner end (a signal input, not a parameter socket) to the node writing the
 * output; one node that is both counts. **One pairing per inner output**: two output ports with the same inner end are both unpaired or
 * both paired with the same input, else neither is given. The file keeps what was declared (the sanitizer does not apply these): whether
 * a pair holds can depend on another module's definition. The shape (`bypassable`), the patcher and `flattenScopes` read this.
 */
export const bypassPairs = (definition: ModuleDefinition, modules: ModuleLibrary): readonly ModuleBypassPair[] => {
  const cached = pairsCache.get(definition)
  if (cached !== undefined && cached.modules === modules) return cached.pairs
  const candidates = candidatePairs(definition, modules)
  let pairs = candidates
  if (candidates.length > 0) {
    const paths = modulePaths(definition, modules)
    const joined = candidates.filter((pair) => paths.joins(pair.input, pair.output))
    pairs = onePairingPerOutput(definition, joined.length === candidates.length ? candidates : joined, paths)
  }
  pairsCache.set(definition, { modules, pairs })
  return pairs
}

/** The domain a module works in, from what is inside it. Undefined while it is empty (it fits anywhere). */
export const moduleDomain = (definition: ModuleDefinition, modules: ModuleLibrary, seen = new Set<string>()): NodeDomain | undefined => {
  if (seen.has(definition.id)) return undefined
  seen.add(definition.id)
  for (const node of definition.patch.nodes) {
    if (node.type === MODULE_NODE_TYPE) {
      const inner = findModule(modules, node.moduleId)
      const domain = inner && moduleDomain(inner, modules, seen)
      if (domain) return domain
    } else if (findNoteNode(node.type)) return 'notes'
    else if (findNodeDefinition(node.type)) {
      // Controls and math work in either kind of graph and so do not say which this module is.
      if (findNodeDefinition(node.type)?.inNotes !== true) return 'audio'
    }
  }
  return undefined
}

const soundShapes = new Map<string, NodeShape>()

/** A port's kind in the patcher: `notes`, `control` for a one-channel port listed in `CONTROL_PORTS`, else a signal. */
const wireKind = (type: string, port: PortSpec): WireKind | undefined => {
  if (port.kind === 'notes') return 'notes'
  return port.channels === 1 && CONTROL_PORTS[type]?.includes(port.id) === true ? 'control' : undefined
}

/**
 * A port as the editor sees it on a node that runs at `fixed` channels (its override; undefined on auto): a port that declares
 * its count keeps it, a port that follows the node carries the override, and a port of one channel (a modulation input) stays
 * one channel that every copy follows.
 */
const shapePort = (type: string, port: PortSpec, fixed: number | undefined): ShapePort => {
  const kind = wireKind(type, port)
  const channels = port.kind === 'notes' ? 1 : (port.channels ?? fixed ?? 1)
  const { kind: _kind, carries: _carries, channels: _channels, ...rest } = port
  return { ...rest, ...(kind === undefined ? {} : { kind }), ...(channels > 1 ? { channels } : {}) }
}

/** A parameter socket (`paramSockets`) as the editor sees it: a `control` input. */
const socketPort = (port: PortSpec): ShapePort => {
  const { kind: _kind, carries: _carries, channels: _channels, ...rest } = port
  return { ...rest, kind: 'control' }
}

/** The socket of a use's `active` (ADR-0008 rule 12), drawn after its ports as a node's sockets are. */
const USE_SOCKETS: readonly ShapePort[] = paramSockets({ params: [ACTIVE_SPEC] }).map((port) => socketPort(port))

/**
 * The ends of a graph take their owner's layout (ADR-0006 rule 5), which the compiler gets from the owner. A card knows only its
 * own definition, so the ends' cards are shown at the default layout, stereo; the wires into and out of them are drawn by what the
 * patch's counts say (`wireWidths`, which is given the owner's layout), so a mono owner's wires are thin.
 */
const END_SHAPE_CHANNELS = 2
const GRAPH_ENDS: ReadonlySet<string> = new Set([TRACK_OUT_TYPE, RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

/**
 * A sound node's shape at its channel override (`channels`, undefined on auto): its own ports, then one socket per numeric
 * parameter, the socket of a main-input parameter in that input's place (`drawnInputs`). A node fixed at N has ports of N channels
 * where they follow it; everything else about it is the same. Cached by type and N, so the shape of a type is one object, as the
 * definition was. An override is ignored on a node it does not apply to. `made` is the count of outputs a setting decides
 * (*Downmix*'s Layout), as `channelCounts` reads it.
 */
const soundShape = (definition: NodeDefinition, channels: number | undefined, made?: number): NodeShape => {
  const override = hasChannelOverride(definition)
  const fixed = override ? channels : GRAPH_ENDS.has(definition.type) ? END_SHAPE_CHANNELS : undefined
  const key = `${definition.type}:${fixed ?? 'auto'}${made === undefined ? '' : `:${made}`}`
  const cached = soundShapes.get(key)
  if (cached) return cached
  const { inputs, outputs, ...rest } = definition
  const shape: NodeShape = {
    ...rest,
    inputs: drawnInputs(definition, (port) => shapePort(definition.type, port, fixed), socketPort),
    outputs: outputs.map((port) => shapePort(definition.type, port, made ?? fixed)),
    ...(override ? { hasChannelOverride: true } : {}),
    ...(definition.bypass !== undefined && definition.bypass.length > 0 ? { bypassable: true } : {}),
  }
  soundShapes.set(key, shape)
  return shape
}

/**
 * Ports and parameters of any node: sound nodes come from the DSP registry, note nodes from the note registry,
 * uses of a module from its definition. Undefined for an unknown type or a module that is not in the library.
 */
export const describeNode = (node: PatchNode, modules: ModuleLibrary = []): NodeShape | undefined => {
  if (node.type !== MODULE_NODE_TYPE) {
    const audio = findNodeDefinition(node.type)
    if (audio) return soundShape(audio, channelOverride(node), audio.type === DOWNMIX_TYPE ? channelsOf(downmixLayout(node.params.layout)) : undefined)
    const note = findNoteNode(node.type)
    return (
      note && {
        label: note.label,
        description: note.description,
        category: note.category,
        keywords: note.keywords,
        inputs: drawnInputs(note, (port) => port, socketPort),
        outputs: note.outputs,
        params: note.params,
        usesTrack: note.usesTrack === true ? 'notes' : undefined,
        bypassable: note.role === 'effect' && note.inputs.length === 1 && note.outputs.length === 1,
        domain: 'notes',
      }
    )
  }
  const definition = findModule(modules, node.moduleId)
  if (!definition) return undefined
  // A use has `active` beside its knobs, with its socket after its ports (ADR-0008 rule 12; I4b decision 25: every use).
  return {
    label: definition.name,
    category: 'Modules',
    inputs: [...outsidePorts(definition, definition.inputs, 'inputs', modules), ...USE_SOCKETS],
    outputs: outsidePorts(definition, definition.outputs, 'outputs', modules),
    params: [...moduleParams(definition, modules), ACTIVE_SPEC],
    ...(bypassPairs(definition, modules).length > 0 ? { bypassable: true } : {}),
    domain: moduleDomain(definition, modules),
  }
}

/**
 * A parameter's spec as this node has it: a control's range, step and curve are its own settings (`liveSpec`), its
 * default is its own `default` setting and its unit is the text the user gave it. The spec itself for everything else.
 */
export const resolveSpec = (node: Pick<PatchNode, 'params' | 'unit' | 'unitY'>, spec: ParamSpec): ParamSpec => {
  const live = liveSpec(spec, node.params)
  const unit = spec.unitFrom === undefined ? undefined : node[spec.unitFrom]
  // A control's default is its own `default` setting, not the spec's.
  const reset = live.range?.reset === undefined ? undefined : node.params[live.range.reset]
  const resolved = reset === undefined ? live : { ...live, default: reset }
  return unit === undefined ? resolved : { ...resolved, unit }
}
