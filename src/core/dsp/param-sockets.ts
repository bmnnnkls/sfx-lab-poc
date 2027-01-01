import type { NodeDefinition, ParamSpec, PortMeaning, PortSpec } from './types'

/** A parameter `p` appears as the input socket `param:p`. */
export const PARAM_PORT_PREFIX = 'param:'

export const paramPortId = (paramId: string): string => `${PARAM_PORT_PREFIX}${paramId}`

/** The parameter a socket id stands for, or undefined for an ordinary port. */
export const paramOfPort = (portId: string): string | undefined =>
  portId.startsWith(PARAM_PORT_PREFIX) ? portId.slice(PARAM_PORT_PREFIX.length) : undefined

/** Enums are picked, not driven, and a parameter can opt out (`socket: false`); everything else with a number is a socket. */
const hasSocket = (spec: ParamSpec): boolean => spec.options === undefined && spec.socket !== false

/** What a parameter's socket carries (ADR-0003): `pitch` for a parameter shown as a MIDI note (a pitch parameter), `value` for the rest. */
export const paramMeaning = (spec: ParamSpec): PortMeaning => (spec.format === 'midiNote' ? 'pitch' : 'value')

/**
 * The sockets of a node: one input per numeric parameter, generated, not written per node. Wired, the wire's value replaces
 * the parameter's stored value (a constant for the block, or a buffer: ADR-0005); unwired, the node uses its own value. A
 * structural or latched parameter has none (ADR-0005), and each socket carries the parameter's meaning (ADR-0003): `pitch`
 * for a parameter shown as a MIDI note, `value` for the rest.
 */
export const paramSockets = (definition: Pick<NodeDefinition, 'params' | 'paramSockets'>): readonly PortSpec[] =>
  definition.paramSockets === false
    ? []
    : definition.params
        .filter((spec) => hasSocket(spec) && spec.structural !== true && spec.latch === undefined)
        .map((spec) => ({
          id: paramPortId(spec.id),
          label: spec.label,
          kind: 'audio' as const,
          carries: paramMeaning(spec),
          param: spec.id,
          ...(spec.description === undefined ? {} : { description: spec.description }),
          range: { min: spec.min, max: spec.max, default: spec.default, ...(spec.unit === undefined ? {} : { unit: spec.unit }) },
        }))

/**
 * A node's inputs as they are drawn: its own ports and its sockets (`paramSockets`, shaped by `socket`), in ADR-0003's order
 * ("Port order" rule 1). The socket of a parameter that is the node's main input (`ParamSpec.mainInput`: a pitched node's `pitch`)
 * stands in that input's place, after the node's audio inputs and before the rest of its own (gate, trigger, `fm`…); every other
 * socket comes after the node's own inputs, in parameter order, as generated.
 */
export const drawnInputs = <Input extends { readonly id: string; readonly carries?: string }, Port, Socket>(
  definition: Pick<NodeDefinition, 'params' | 'paramSockets'> & { readonly inputs: readonly Input[] },
  port: (spec: Input) => Port,
  socket: (spec: PortSpec) => Socket,
): Array<Port | Socket> => {
  const sockets = paramSockets(definition)
  const main = new Set(definition.params.filter((spec) => spec.mainInput === true).map((spec) => spec.id))
  const own = definition.inputs
  const audio = own.findIndex((input) => input.carries !== 'audio')
  const at = audio < 0 ? own.length : audio
  return [
    ...own.slice(0, at).map(port),
    ...sockets.filter((spec) => main.has(spec.param ?? '')).map(socket),
    ...own.slice(at).map(port),
    ...sockets.filter((spec) => !main.has(spec.param ?? '')).map(socket),
  ]
}

const CURVES = ['linear', 'log', 'exp'] as const

/**
 * The spec with its range, step and curve taken from the node's own parameters (`ParamSpec.range`); the spec itself
 * when it has none or the node lacks them.
 */
export const liveSpec = (spec: ParamSpec, values: Readonly<Record<string, number>>): ParamSpec => {
  if (!spec.range) return spec
  const low = values[spec.range.min]
  const high = values[spec.range.max]
  if (low === undefined || high === undefined || !Number.isFinite(low) || !Number.isFinite(high)) return spec
  const step = spec.range.step === undefined ? undefined : values[spec.range.step]
  const curveIndex = spec.range.curve === undefined ? undefined : values[spec.range.curve]
  const curve = curveIndex === undefined || !Number.isFinite(curveIndex) ? undefined : CURVES[Math.round(curveIndex)]
  return {
    ...spec,
    min: Math.min(low, high),
    max: Math.max(low, high),
    ...(step !== undefined && step > 0 ? { step } : { step: undefined }),
    ...(curve === undefined ? {} : { curve }),
  }
}

/** Wide positive ranges (20 Hz to 20 kHz) feel right on a logarithmic scale; the single place that says so. */
export const isWideRange = (spec: Pick<ParamSpec, 'min' | 'max'>): boolean => spec.min > 0 && spec.max / spec.min >= 50
