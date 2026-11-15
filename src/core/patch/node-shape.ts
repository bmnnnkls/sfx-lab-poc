import { type NodeCategory, type NodeDefinition, type ParamSpec, type PortSpec, findNodeDefinition, hasStereoToggle, liveSpec, paramSockets } from '../dsp'
import { findNoteNode } from '../notefx'
import { controlParamKey, moduleControls } from './module-controls'
import { nodeTitles } from './titles'
import { MODULE_NODE_TYPE, type ModuleDefinition, type ModuleLibrary, type ModulePort } from './module-types'
import type { PatchNode } from './types'

/** Which kind of patch a node belongs to: sound (`audio`) or notes (`notes`). */
export type NodeDomain = 'audio' | 'notes'

/**
 * How a wire travels in the patcher: the editor's view of a port, which draws and connects by it. `signal` is a mono signal,
 * `stereo` a left/right pair, `notes` a stream of note events and `control` a value that changes slowly (a knob's, a
 * parameter socket's). The DSP contract has only `PortKind` (`audio` and `notes`) and channels (ADR-0003, ADR-0006); the
 * shape derives this one from a port's channels and, for `control`, from `CONTROL_PORTS`.
 */
export type WireKind = 'signal' | 'stereo' | 'notes' | 'control'

/** A port as the editor sees it. An absent `kind` is `signal`. */
export interface ShapePort {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  /** On a parameter socket: the parameter's range, default and unit, so a knob can be made from the socket. */
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  readonly kind?: WireKind
  /** On a parameter socket: the id of the parameter the port drives (`paramSockets`). */
  readonly param?: string
}

/** What the editor and the connection rules need to know about a node: its ports and parameters. */
export type NodeShape = Pick<NodeDefinition, 'label' | 'description' | 'keywords' | 'panelKind' | 'indicator' | 'inNotes' | 'params' | 'usesSample'> & {
  readonly inputs: readonly ShapePort[]
  readonly outputs: readonly ShapePort[]
  /** `PatchNode.stereo` applies to the node (`hasStereoToggle`). */
  readonly hasStereoToggle?: boolean
  /** Where the picker files it; a module's is `Modules`. */
  readonly category?: NodeCategory | 'Modules'
  /** The node refers to another track and the editor shows a track picker: `notes` takes notes from an instrument track, `return` sends to a return track, `audio` takes another track's sound. */
  readonly usesTrack?: 'notes' | 'return' | 'audio'
  /** A note effect that can be switched off (notes then pass straight through). */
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
 * Sound connects to sound, stereo to stereo and notes to notes, never across. A mono signal may also feed a stereo
 * input (it is heard in both channels); going back to mono is the explicit *Mono sum* node. A `control` (a knob's
 * value, a parameter socket) joins controls and mono signals either way: into a signal input it is a constant, and a
 * signal into a control socket is read once per block. It never meets stereo or notes.
 */
export const kindsConnect = (from: WireKind = 'signal', to: WireKind = 'signal'): boolean =>
  from === to || (from === 'signal' && to === 'stereo') || (from === 'control' && to === 'signal') || (from === 'signal' && to === 'control')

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

/** A module's port as the outside sees it: the inner port's kind carries over, so wires stay type-checked. */
const outsidePorts = (
  definition: ModuleDefinition,
  ports: readonly ModulePort[],
  direction: 'inputs' | 'outputs',
  modules: ModuleLibrary,
): ShapePort[] =>
  ports.map(({ id, label, inner }) => {
    const node = definition.patch.nodes.find((candidate) => candidate.id === inner.node)
    const kind = node && describeNode(node, modules)?.[direction].find((port) => port.id === inner.port)?.kind
    return kind ? { id, label, kind } : { id, label }
  })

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

/**
 * A port's kind in the patcher. A port of two channels is `stereo`; one listed in `CONTROL_PORTS` is `control`; in a node
 * running in stereo (`lifted`) a port that takes the node's channels is `stereo` too, and a port of one channel (a
 * modulation input) stays a mono signal that both copies follow.
 */
const wireKind = (type: string, port: PortSpec, lifted: boolean): WireKind | undefined => {
  if (port.kind === 'notes') return 'notes'
  if (port.channels === 2) return 'stereo'
  if (port.channels === 1) return CONTROL_PORTS[type]?.includes(port.id) === true ? 'control' : undefined
  return lifted ? 'stereo' : undefined
}

const shapePort = (type: string, port: PortSpec, lifted: boolean): ShapePort => {
  const kind = wireKind(type, port, lifted)
  const { kind: _kind, carries: _carries, channels: _channels, ...rest } = port
  return kind === undefined ? rest : { ...rest, kind }
}

/** A parameter socket (`paramSockets`) as the editor sees it: a `control` input. */
const socketPort = (port: PortSpec): ShapePort => {
  const { kind: _kind, carries: _carries, channels: _channels, ...rest } = port
  return { ...rest, kind: 'control' }
}

/**
 * A sound node's shape: its own ports, then one socket per numeric parameter. A node running in stereo has stereo
 * ports; everything else about it is the same. Cached, so the shape of a type is one object, as the definition was.
 */
const soundShape = (definition: NodeDefinition, stereo: boolean): NodeShape => {
  const toggle = hasStereoToggle(definition)
  const lifted = stereo && toggle
  const key = `${definition.type}:${lifted}`
  const cached = soundShapes.get(key)
  if (cached) return cached
  const { inputs, outputs, ...rest } = definition
  const shape: NodeShape = {
    ...rest,
    inputs: [...inputs.map((port) => shapePort(definition.type, port, lifted)), ...paramSockets(definition).map(socketPort)],
    outputs: outputs.map((port) => shapePort(definition.type, port, lifted)),
    ...(toggle ? { hasStereoToggle: true } : {}),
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
    if (audio) return soundShape(audio, node.stereo === true)
    const note = findNoteNode(node.type)
    return (
      note && {
        label: note.label,
        description: note.description,
        category: note.category,
        keywords: note.keywords,
        inputs: [...note.inputs, ...paramSockets(note).map(socketPort)],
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
  return {
    label: definition.name,
    category: 'Modules',
    inputs: outsidePorts(definition, definition.inputs, 'inputs', modules),
    outputs: outsidePorts(definition, definition.outputs, 'outputs', modules),
    params: moduleParams(definition, modules),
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
