import {
  AUDIO_ROUTER_TYPE,
  AUDIO_SELECTOR_TYPE,
  AUDIO_SWITCH_TYPE,
  CROSSFADER_TYPE,
  type NodePower,
  type Patch,
  type PatchNode,
  POWER_BYPASS,
  POWER_IDLE,
  POWER_OFF,
  POWER_RUNNING,
  POWER_SLEEPING,
  POWER_UNFED,
  POWER_UNHEARD,
  POWER_UNREAD,
  type PowerCode,
  findNodeDefinition,
  nodePower,
} from '@core'

/** The values `data-power` takes on a card (round 13a; ADR-0008 rule 21); none for a part that runs. */
export type PowerAttr = 'off' | 'bypass' | 'dormant' | 'sleeping'

/** How a card shows its part's state: the attribute, and for a dormant or sleeping part what it says about why. */
export interface PowerLook {
  readonly power?: PowerAttr
  readonly tip?: string
}

const STORED: Record<NodePower, PowerAttr | undefined> = { on: undefined, off: 'off', bypass: 'bypass' }

const ATTR_OF_CODE: Record<number, PowerAttr | undefined> = {
  [POWER_RUNNING]: undefined,
  [POWER_OFF]: 'off',
  [POWER_BYPASS]: 'bypass',
  [POWER_UNHEARD]: 'dormant',
  [POWER_UNREAD]: 'dormant',
  [POWER_UNFED]: 'dormant',
  [POWER_SLEEPING]: 'sleeping',
}

/**
 * What a card shows for a part: the engine's state where the status has one (a state the engine reports wins over what is stored, since
 * a wire can switch the part and a module use around it can), else what the patch stores: off or bypassed, or nothing. A voice part
 * while no voice sounds (`POWER_IDLE`) has no state of its own to show, so it takes the stored one too.
 */
export const powerAttr = (node: PatchNode, code: PowerCode | undefined): PowerAttr | undefined =>
  code === undefined || code === POWER_IDLE ? STORED[nodePower(node)] : ATTR_OF_CODE[code]

/** What a routing node's card says (ADR-0008 rule 11), by its type: the parameter that is its choice, and how it is put. */
const CHOICES: Readonly<Record<string, { readonly param: string; readonly text: (value: number) => string }>> = {
  [AUDIO_SELECTOR_TYPE]: { param: 'index', text: (value) => `Input ${Math.round(value) + 1}` },
  [AUDIO_ROUTER_TYPE]: { param: 'index', text: (value) => `Output ${Math.round(value) + 1}` },
  [CROSSFADER_TYPE]: { param: 'position', text: (value) => (value <= 0 ? 'A' : value >= 1 ? 'B' : `${Math.round((1 - value) * 100)}% A, ${Math.round(value * 100)}% B`) },
  [AUDIO_SWITCH_TYPE]: { param: 'on', text: (value) => (value > 0.5 ? 'Open' : 'Closed') },
}

/** The parameter that is a routing node's choice, or undefined for any other node. */
export const choiceParam = (node: PatchNode): string | undefined => CHOICES[node.type]?.param

/**
 * What a routing node's card shows as its choice, from `value`: the effective value where the parameter is moved by a wire (`effective`),
 * else the one stored. Undefined for a node that is not a routing node.
 */
export const routingChoice = (node: PatchNode, effective: number | undefined, fallback: number): string | undefined => {
  const choice = CHOICES[node.type]
  return choice === undefined ? undefined : choice.text(effective ?? node.params[choice.param] ?? fallback)
}

/**
 * What the module editor's banner says (ADR-0008 rule 20) of the use being edited: when it is off or bypassed (by the status where it has
 * one, else as stored); nothing for a use that runs. `uses` are the uses of the open module in the graph that holds it and `opened` the id
 * of the one the editor was entered through, where known; without it the use is the only one, and with several there is no telling which.
 */
export const moduleBanner = (uses: readonly PatchNode[], codeOf: (id: string) => PowerCode | undefined, opened?: string): string | undefined => {
  const use = opened === undefined ? (uses.length === 1 ? uses[0] : undefined) : uses.find((candidate) => candidate.id === opened)
  if (use === undefined) return undefined
  const attr = powerAttr(use, codeOf(use.id))
  if (attr === 'off') return 'This use is off: nothing inside it runs.'
  if (attr === 'bypass') return 'This use is bypassed: it passes its input on.'
  return undefined
}

/** What a bypass pair's latency reads as in the module editor: "latency 64 samples", nothing at 0 (no node on the path declares one). */
export const pairLatencyText = (samples: number): string | undefined => {
  const whole = Math.round(samples)
  return whole > 0 ? `latency ${whole} ${whole === 1 ? 'sample' : 'samples'}` : undefined
}

/** The plain-words cause a dormant or sleeping part's tooltip gives, and the routing node (running) that explains it where one does. */
export interface TipFacts {
  /** The flattened graph (module uses expanded), where a part's readers and feeders are those wired to it. */
  readonly flat: Patch
  /** The graph as the canvas shows it (module uses not expanded): where the wires on a use's ports are. */
  readonly shown?: Patch
  /** A part's state in the status, by its id in the flat graph. */
  readonly codeOf: (id: string) => PowerCode | undefined
  /** What a part is called on the canvas. */
  readonly titleOf: (id: string) => string
}

const isRouting = (node: PatchNode | undefined): boolean => node !== undefined && findNodeDefinition(node.type)?.routing === true

/**
 * The tooltip of a dormant or sleeping part (ADR-0008 rules 7 to 9, 21), naming the cause: nothing listens (no path to a sink, or
 * everything after it is off or dormant), nothing arrives (what writes its inputs does not run), or that a routing node is not
 * selecting it ("Not selected by Audio selector"): where a reader, for dormant by "nothing listens", or a feeder, for "nothing
 * arrives", is a routing node that runs. Undefined for any other state.
 */
export const powerTip = (id: string, code: PowerCode | undefined, facts: TipFacts): string | undefined => {
  if (code === POWER_SLEEPING) return 'Asleep: nothing has arrived for a while and its tail has died away. It wakes when sound reaches it.'
  const reading = code === POWER_UNHEARD || code === POWER_UNREAD
  if (!reading && code !== POWER_UNFED) return undefined
  const { flat, shown } = facts
  // A use is no node of the flat graph, so its wires are found in the graph as shown; a part inside one is found in both.
  const wires = shown === undefined ? flat.connections : [...flat.connections, ...shown.connections]
  const others = wires.flatMap((wire) => (reading ? (wire.from.node === id ? [wire.to.node] : []) : wire.to.node === id ? [wire.from.node] : []))
  const nodeOf = (other: string) => flat.nodes.find((node) => node.id === other) ?? shown?.nodes.find((node) => node.id === other)
  const chooser = others.find((other) => isRouting(nodeOf(other)) && facts.codeOf(other) === POWER_RUNNING)
  if (chooser !== undefined) return `Dormant: not selected by ${facts.titleOf(chooser)}.`
  if (code === POWER_UNHEARD) return 'Dormant: nothing listens. No path from here reaches an output.'
  return reading ? 'Dormant: nothing listens. Everything after it is off or dormant.' : 'Dormant: nothing arrives. What feeds it is off or dormant.'
}
