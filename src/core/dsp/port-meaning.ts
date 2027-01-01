import type { NodeDefinition, PortMeaning, PortSpec } from './types'

/**
 * The control nodes' outputs that carry `value` whatever their range, with the two parameters whose stored values are that
 * range (ADR-0003: a control node's output carries `unipolar` when its range is 0..1, `bipolar` when it is −1..1).
 */
const RANGES: Readonly<Record<string, Readonly<Record<string, readonly [string, string]>>>> = {
  control: { out: ['min', 'max'] },
  xyPad: { out: ['xMin', 'xMax'], y: ['yMin', 'yMax'] },
  switch: { out: ['offValue', 'onValue'] },
}

/**
 * What a node's output carries in one instance (ADR-0003): the port's declared meaning, except on a control node's output,
 * which carries `unipolar` when its stored range is 0..1, `bipolar` when it is −1..1 (in either order), and `value` otherwise.
 */
export const instanceMeaning = (definition: NodeDefinition, port: PortSpec, stored: Readonly<Record<string, number>>): PortMeaning => {
  const range = RANGES[definition.type]?.[port.id]
  if (!range) return port.carries
  const valueOf = (id: string): number => stored[id] ?? definition.params.find((spec) => spec.id === id)?.default ?? Number.NaN
  const low = Math.min(valueOf(range[0]), valueOf(range[1]))
  const high = Math.max(valueOf(range[0]), valueOf(range[1]))
  if (low === 0 && high === 1) return 'unipolar'
  if (low === -1 && high === 1) return 'bipolar'
  return port.carries
}

/**
 * The polarity a route takes from its source's meaning when it names none (ADR-0004 "The value of a parameter" rule 2): `bipolar` and `audio` are
 * bipolar; `unipolar`, `gate`, `trigger` and `phase` unipolar; `pitch` and `value` have none and are read raw.
 */
export const meaningPolarity = (meaning: PortMeaning): 'unipolar' | 'bipolar' | null => {
  switch (meaning) {
    case 'bipolar':
    case 'audio':
      return 'bipolar'
    case 'unipolar':
    case 'gate':
    case 'trigger':
    case 'phase':
      return 'unipolar'
    case 'pitch':
    case 'value':
      return null
  }
}
