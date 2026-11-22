import { ACTIVE_PARAM, type ControlResolution, type NodeShape, type ParamSpec, type PatchNode, resolveSpec } from '@core'
import type { WireRow } from './route-rows'

/** One line of the property editor: a parameter as this node has it, what drives it, and where "reset" goes. */
export interface PropertyRow {
  readonly spec: ParamSpec
  readonly value: number
  /** What is wired into its socket, if anything: the stored value is then ignored. */
  readonly drivenBy?: string
  /** The wires into its socket that the editor lists under it (`wireRowsOf`), every one of them when it has a route or a binding from a signal. Empty for a parameter nothing or only controls drive. */
  readonly wires: readonly WireRow[]
  /** The parameter has a socket, so a control can be made for it. */
  readonly hasSocket: boolean
  readonly resetTo: number
}

/** Past this span a slider is no use for picking a value (the wide bounds of a control's own range): the number field does it. */
const SLIDER_SPAN_LIMIT = 50000

export const showsSlider = (spec: ParamSpec): boolean => spec.options === undefined && spec.max - spec.min < SLIDER_SPAN_LIMIT

/** Where reset goes: a control's value to its own `default`, everything else to the spec's default. */
const resetOf = (node: PatchNode, spec: ParamSpec): number => {
  const holder = spec.range?.reset
  return (holder === undefined ? undefined : node.params[holder]) ?? spec.default
}

export const rowsOf = (
  node: PatchNode,
  shape: NodeShape,
  driven: ReadonlyMap<string, string>,
  wires: ReadonlyMap<string, readonly WireRow[]> = new Map(),
): readonly PropertyRow[] =>
  // `active` has no row: the power control stands for it (until I4b step 9, the editor's On / Off / Bypass select).
  shape.params.filter((param) => param.id !== ACTIVE_PARAM).map((param) => {
    const spec = resolveSpec(node, param)
    return {
      spec,
      value: node.params[param.id] ?? param.default,
      drivenBy: driven.get(param.id),
      wires: wires.get(param.id) ?? [],
      hasSocket: spec.options === undefined && shape.inputs.some((port) => port.param === param.id),
      resetTo: resetOf(node, param),
    }
  })

/**
 * A row as its control target has it: the target's live range and its saved value, under the row's own id and label. A
 * target bound by a wire marks the row driven; the row names the wire's source itself, so the target's reason ("Driven by
 * a wire; …", written for the target pickers) only stands in, as "a wire", where the row knows no source.
 */
export const withControlTarget = (row: PropertyRow, resolved: ControlResolution | undefined): PropertyRow =>
  resolved?.status === 'available'
    ? {
        ...row,
        spec: { ...resolved.spec, id: row.spec.id, label: row.spec.label },
        value: resolved.baseValue,
        ...(resolved.reason?.startsWith('Driven') ? { drivenBy: row.drivenBy ?? 'a wire' } : {}),
      }
    : row

/** What a number field makes of what was typed: a finite number, or nothing (the field keeps what it had). */
export const parseNumber = (text: string): number | undefined => {
  const trimmed = text.trim().replace(',', '.')
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(trimmed)) return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** Keeps a typed value inside the parameter's range (the engine would clamp it anyway; the file should not hold more). */
export const clampToSpec = (spec: ParamSpec, value: number): number => Math.min(spec.max, Math.max(spec.min, value))
