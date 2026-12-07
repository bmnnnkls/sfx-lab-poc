import { ACTIVE_PARAM, createRng, fromSlider, paramOfPort, snapToStep, toSlider } from '../dsp'
import { boundParams } from './bound-params'
import { controlParamKey, moduleControls } from './module-controls'
import { MODULE_NODE_TYPE, type ModuleDefinition, type ModuleLibrary } from './module-types'
import { describeNode, resolveSpec } from './node-shape'
import type { Patch, PatchNode, PortRef } from './types'

/**
 * Re-rolls a patch's settings, the way a sound-effect generator does: `randomizeParams` with the default amount picks every setting
 * anywhere in its range; a smaller `amount` only nudges each by up to that much of its range (a mutation: the same sound, a little
 * different). Everything is drawn from the `seed`, so the same seed on the same patch gives the same result, and a result worth
 * keeping can be got back by remembering its number. Pure: the patch comes back changed, or the same object when nothing changed.
 */
export interface RandomizeOptions {
  readonly seed: number
  /** 0 changes nothing, 1 (the default) picks anywhere in the range. Between: how far each setting may move, as a part of its range. */
  readonly amount?: number
}

/** A range wider than this is a free number (a math node's operand), not a knob: it is left alone. */
const MAX_SPAN = 50000

/** The settings of a control node that carry its value; its range, step and curve are what the value is judged against, not randomized. */
const VALUE_PARAMS: Readonly<Record<string, readonly string[]>> = { value: ['value'], xy: ['x', 'y'], selector: ['index'] }

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/**
 * Settings Randomize leaves as they are, by node type: a deliberate sound choice, not a variation (the oscillator's *Lo-fi*, the naive
 * waves before I5, and the filter's drive, the owner, 2026-12-05; the envelope's delay, hold and loop, the owner, 2026-12-07; the LFO's fade, retrigger and voices,
 * proposed in I5 step 8 for the owner to confirm). Left out before anything is drawn, as the switch is. Named one by one: the general rule
 * that would take it in, every structural setting, would also stop rolling the downmix's layout and the reverb's spread, which roll.
 */
const SOUND_CHOICES: Readonly<Record<string, readonly string[]>> = { oscillator: ['lofi'], filter: ['drive'], envelope: ['delay', 'hold', 'loop'], lfo: ['fade', 'retrigger', 'voices'] }

/**
 * The highest a draw goes, by node type and setting, under the range's top: the filter's `res` stops at 0.95 (Q 10), where its
 * bounded top and the whistle at 1 begin, for a fresh draw and a mutation alike (the owner, 2026-12-05).
 */
const DRAW_TOPS: Readonly<Record<string, Readonly<Record<string, number>>>> = { filter: { res: 0.95 } }

/**
 * The top of `DRAW_TOPS` a wire into `ref` reaches, through the inputs of module uses to the node inside (a stack of the modules
 * entered, so a module that contains itself ends it); undefined where it reaches none.
 */
const topAt = (nodes: readonly PatchNode[], modules: ModuleLibrary, ref: PortRef, stack: ReadonlySet<string>): number | undefined => {
  const node = nodes.find((candidate) => candidate.id === ref.node)
  if (node === undefined) return undefined
  if (node.type === MODULE_NODE_TYPE) {
    const inner = modules.find((candidate) => candidate.id === node.moduleId)
    if (inner === undefined || stack.has(inner.id)) return undefined
    const port = inner.inputs.find((candidate) => candidate.id === ref.port)
    return port === undefined ? undefined : topAt(inner.patch.nodes, modules, port.inner, new Set([...stack, inner.id]))
  }
  const param = paramOfPort(ref.port)
  return param === undefined ? undefined : DRAW_TOPS[node.type]?.[param]
}

/**
 * The lowest top of `DRAW_TOPS` the control `nodeId` binds (a wire from it that is not a route, which sets the parameter to the
 * control's value), directly or into a module use: a knob bound to a filter's `res` draws no higher than 0.95 either (the owner,
 * 2026-12-06). Undefined when it binds none. A route only adds to its target's base, so it is not followed. `stack` holds the modules
 * the patch is inside.
 */
const boundTop = (patch: Patch, modules: ModuleLibrary, nodeId: string, stack: ReadonlySet<string>): number | undefined => {
  let top: number | undefined
  for (const connection of patch.connections) {
    if (connection.from.node !== nodeId || connection.role === 'route') continue
    const reached = topAt(patch.nodes, modules, connection.to, stack)
    if (reached !== undefined && (top === undefined || reached < top)) top = reached
  }
  return top
}

/**
 * The node and setting a parameter of a use of `definition` sets: an exposed knob's inner node and parameter, or an inner control's
 * value (`moduleControls`). Undefined for any other id.
 */
const innerOf = (definition: ModuleDefinition, id: string): { readonly node: PatchNode; readonly param: string } | undefined => {
  const knob = definition.knobs.find((candidate) => candidate.id === id)
  if (knob !== undefined) {
    const node = definition.patch.nodes.find((candidate) => candidate.id === knob.node)
    return node === undefined ? undefined : { node, param: knob.param }
  }
  for (const { node, params } of moduleControls(definition)) {
    for (const param of params) if (controlParamKey(node.id, param) === id) return { node, param }
  }
  return undefined
}

/**
 * The setting `param` of `node` in `patch` as Randomize judges it, followed through a use's knobs and inner controls to the node they
 * set (I5 step 6's review: a module's knob on an inner filter's `res` is capped and one on its `drive` left alone as the filter's own
 * would be): whether it is a sound choice (`SOUND_CHOICES`), and the top it draws to (`DRAW_TOPS`, or `boundTop` for a control's
 * value). `stack` holds the modules entered, so a module that contains itself ends it.
 */
const judged = (patch: Patch, modules: ModuleLibrary, node: PatchNode, param: string, stack: ReadonlySet<string>): { readonly choice: boolean; readonly top: number | undefined } => {
  if (node.type === MODULE_NODE_TYPE) {
    const definition = modules.find((candidate) => candidate.id === node.moduleId)
    if (definition === undefined || stack.has(definition.id)) return { choice: false, top: undefined }
    const inner = innerOf(definition, param)
    return inner === undefined ? { choice: false, top: undefined } : judged(definition.patch, modules, inner.node, inner.param, new Set([...stack, definition.id]))
  }
  if (SOUND_CHOICES[node.type]?.includes(param) === true) return { choice: true, top: undefined }
  // A knob's value is what it binds: one bound to a capped setting draws over the part of its range under that cap.
  if (param === 'value' && describeNode(node, modules)?.panelKind === 'value') return { choice: false, top: boundTop(patch, modules, node.id, stack) }
  return { choice: false, top: DRAW_TOPS[node.type]?.[param] }
}

/**
 * The settings `randomizeParams` would touch: numbers within a knob-sized range and choices, on nodes that are not locked, leaving
 * out what a binding drives (the wire's value wins anyway; a parameter with only routes is re-rolled, its knob is its base), a control's range, switches and indicators (a switch is for pressing), every part's `active` (Randomize never switches a part off), and the
 * sound choices of `SOUND_CHOICES` (the oscillator's `lofi`, the filter's `drive`, the envelope's `delay`, `hold` and `loop`, the LFO's `fade`, `retrigger` and `voices`); a setting of `DRAW_TOPS` draws no higher than its top,
 * and so does a knob bound to one (`boundTop`). A module use's knob, or an inner control's value, is judged as the setting it reaches
 * (`judged`).
 */
export const randomizeParams = (patch: Patch, modules: ModuleLibrary, options: RandomizeOptions): Patch => {
  const amount = clamp(Number.isFinite(options.amount ?? 1) ? (options.amount ?? 1) : 1, 0, 1)
  if (amount === 0) return patch
  const rng = createRng(options.seed)
  let changed = false

  const nodes = patch.nodes.map((node) => {
    if (node.locked === true) return node
    const shape = describeNode(node, modules)
    if (!shape) return node
    const allowed = shape.panelKind === undefined ? undefined : (VALUE_PARAMS[shape.panelKind] ?? [])
    const bound = boundParams(patch, node.id)
    let params = node.params

    for (const spec of shape.params) {
      // A switch is no setting to roll (ADR-0008 rule 1): left out before anything is drawn, so every seed gives what it gave before.
      if (spec.id === ACTIVE_PARAM) continue
      const { choice, top } = judged(patch, modules, node, spec.id, new Set())
      if (choice) continue
      if (allowed && !allowed.includes(spec.id)) continue
      if (bound.has(spec.id)) continue
      const live = resolveSpec(node, spec)
      // A selector's value only runs up to the number of positions it has; a capped setting (`judged`), up to its cap (none left: alone).
      const high = shape.panelKind === 'selector' && spec.id === 'index' ? Math.max(1, Math.round(node.params.count ?? 4)) - 1 : top === undefined ? live.max : Math.min(top, live.max)
      const low = live.min
      if (!Number.isFinite(low) || !Number.isFinite(high) || high - low > MAX_SPAN || high <= low) continue
      const before = clamp(params[spec.id] ?? spec.default, low, high)

      let next: number
      if (spec.options) {
        // A choice has no "a little": it changes with the chance `amount`, to any of the options.
        if (amount < 1 && rng.next() >= amount) continue
        next = Math.min(spec.options.length - 1, Math.floor(rng.next() * spec.options.length))
      } else {
        const bounded = { ...live, min: low, max: high }
        const position = amount >= 1 ? rng.next() : clamp(toSlider(bounded, before) + (rng.next() * 2 - 1) * amount, 0, 1)
        const value = snapToStep(bounded, fromSlider(bounded, position))
        // Six significant digits keep the saved file free of 0.30000000000000004.
        next = clamp(Number(value.toPrecision(6)), low, high)
      }
      if (!Number.isFinite(next) || next === params[spec.id]) continue
      params = { ...params, [spec.id]: next }
    }

    if (params === node.params) return node
    changed = true
    return { ...node, params }
  })

  return changed ? { ...patch, nodes } : patch
}
