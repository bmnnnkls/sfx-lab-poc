/** How big a control is on the panel: knobs and sliders grow with it, a pad is 2x2, 3x2 or 3x3 cells. */
export const CONTROL_SIZES = ['S', 'M', 'L'] as const
export type ControlSize = (typeof CONTROL_SIZES)[number]

/**
 * Where a control node sits on the front panel. Absent: on the panel, its kind's default size, after the controls that
 * have an `order`, in patch order. Only what differs from that is stored.
 */
export interface NodePanel {
  /** `false` keeps the control off the panel (it still works in the graph). */
  readonly show?: false
  readonly size?: ControlSize
  /** Position among the panel's controls; a reorder numbers all of them. */
  readonly order?: number
}

/** How a control node is drawn on the panel. */
export const CONTROL_DISPLAYS = ['knob', 'slider', 'slider-horizontal'] as const
export type ControlDisplay = (typeof CONTROL_DISPLAYS)[number]

export interface PortRef {
  readonly node: string
  readonly port: string
}

export interface PatchNode {
  readonly id: string
  /** Key into the DSP node registry. */
  readonly type: string
  /** Canvas position, owned by the patcher UI but stored with the document. */
  readonly x: number
  readonly y: number
  readonly params: Readonly<Record<string, number>>
  /** For control nodes: the unit shown with the value ("Hz", "%"); for an XY pad, of its x axis. */
  readonly unit?: string
  /** For an XY pad: the unit of its y axis. */
  readonly unitY?: string
  /** For a *Control* node: how the panel draws it. Absent: a knob. */
  readonly display?: ControlDisplay
  /** For control nodes: where it sits on the front panel. */
  readonly panel?: NodePanel
  /** What the user calls this node. Absent: the node's type label, numbered when alike ("Oscillator 2"). */
  readonly name?: string
  /** For sample-playing nodes: id of the project sample to play. */
  readonly sampleId?: string
  /** For `trackNotes` nodes: which track the notes are taken from. For `send` nodes: which return track they send to. */
  readonly trackId?: string
  /** For *Tuning* nodes: id of the project tuning file the node maps through (`Project.tunings`). Absent: 12-TET at 440 Hz. */
  readonly tuningId?: string
  /**
   * The node's channel override (ADR-0006 rule 6): absent is auto, what reaches it; a whole count from 1 to 16 fixes what the
   * node runs at, 1 downmixing its inputs by the table. Only on a node whose definition leaves a port to follow it
   * (`hasChannelOverride`). Saved files before I3a hold `stereo: true`, read as 2.
   */
  readonly channels?: number
  /**
   * What the node or module use does while its `active` switch is off (ADR-0008 rule 2): `bypass` passes its bypass pairs from input
   * to output; absent is `off` (silent, not running). Part of the graph's structure; `active` itself is a value in `params`.
   */
  readonly whenInactive?: 'bypass'
  /** The node keeps its settings when the patch is randomized or mutated (`randomizeParams`). Absent: it does not. */
  readonly locked?: true
  /** For `module` nodes: which module definition this is a use of. `params` then holds the exposed knobs. */
  readonly moduleId?: string
}

/** Which way a route reads its source: 0..1 as it is, or centred on 0 (ADR-0004 rule 2). Absent: the source's own meaning. */
export const ROUTE_POLARITIES = ['unipolar', 'bipolar'] as const
export type RoutePolarity = (typeof ROUTE_POLARITIES)[number]

/**
 * A wire. Into a parameter's socket it is a **binding** (the default: it sets the parameter's base, as sockets always have)
 * or a **route** (`role: 'route'`: it adds `depth` times the source to the base, ADR-0004). Only a route carries `depth`
 * and `polarity`; `role` and `polarity` are structure, `depth` is a value.
 */
export interface PatchConnection {
  readonly id: string
  readonly from: PortRef
  readonly to: PortRef
  readonly role?: 'route'
  /** A route's depth in units of the parameter's travel, from -1 to 1. */
  readonly depth?: number
  readonly polarity?: RoutePolarity
}

/** A node graph describing one instrument. Immutable; edit via `patch/edit`. */
export interface Patch {
  readonly nodes: readonly PatchNode[]
  readonly connections: readonly PatchConnection[]
}
