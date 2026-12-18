import { SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamSpec, PortSpec, ProcessContext } from '../types'

/** Wide bounds: an indicator may show a frequency, a decibel level or a note number alike. Thresholds within them have no knob range: bindings only (ADR-0004 "The value of a parameter" rule 7). */
const BOUND = 100000

/**
 * An indicator is a sink that only remembers the latest value it saw; the engine reads it with `readout()` and reports it to the
 * screen (`EngineStatus.readouts`). It has no outputs and does nothing to the sound. The value is the last sample of the block, so a
 * control (constant over a block) shows exactly, and a moving signal shows where it is now. Its parameters are settings the screen
 * reads (how to draw the value), not the node, so `process` looks at none of them.
 */
class Indicator implements DspNode {
  private latest = 0

  reset(): void {
    this.latest = 0
  }

  readout(): number {
    return this.latest
  }

  process({ frames }: ProcessContext, io: NodeIO): void {
    if (frames <= 0) return
    // Not `?? 0` on the read: that boxes a double a block (ADR-0005 rule 1). An unconnected input reads as silence.
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const value = input[frames - 1] as number
    this.latest = Number.isFinite(value) ? value : 0
  }
}

// One signal in a lifted node, as a v1 `control` port was (`channels: 1`), though the node is mono anyway.
const IN: readonly PortSpec[] = [{ id: 'in', label: 'In', kind: 'audio', carries: 'value', channels: 1 }]

export const LED_MODES = ['on/off', 'brightness'] as const
export const LED_COLOURS = ['green', 'red', 'amber', 'blue'] as const

const LED_PARAMS: readonly ParamSpec[] = [
  { id: 'mode', label: 'Mode', min: 0, max: LED_MODES.length - 1, default: 0, step: 1, options: LED_MODES, smoothMs: 0 },
  { id: 'threshold', label: 'Threshold', min: -BOUND, max: BOUND, default: 0.5, bindingsOnly: true },
  { id: 'low', label: 'Dark at', min: -BOUND, max: BOUND, default: 0, bindingsOnly: true },
  { id: 'high', label: 'Bright at', min: -BOUND, max: BOUND, default: 1, bindingsOnly: true },
  { id: 'colour', label: 'Colour', min: 0, max: LED_COLOURS.length - 1, default: 0, step: 1, options: LED_COLOURS, smoothMs: 0 },
]

export const ledNode: NodeDefinition = {
  type: 'led',
  label: 'LED',
  inputs: IN,
  outputs: [],
  params: LED_PARAMS,
  global: true,
  indicator: true,
  panelKind: 'led',
  paramSockets: false,
  channels: 'mono',
  sideEffects: true,
  create: () => new Indicator(),
}

export const DISPLAY_STYLES = ['number', 'note name'] as const

const DISPLAY_PARAMS: readonly ParamSpec[] = [
  { id: 'decimals', label: 'Decimals', min: 0, max: 6, default: 2, step: 1 },
  { id: 'style', label: 'Style', min: 0, max: DISPLAY_STYLES.length - 1, default: 0, step: 1, options: DISPLAY_STYLES, smoothMs: 0 },
]

export const displayNode: NodeDefinition = {
  type: 'display',
  label: 'Number display',
  inputs: IN,
  outputs: [],
  params: DISPLAY_PARAMS,
  global: true,
  indicator: true,
  panelKind: 'display',
  paramSockets: false,
  channels: 'mono',
  sideEffects: true,
  create: () => new Indicator(),
}

const BAR_PARAMS: readonly ParamSpec[] = [
  { id: 'min', label: 'Empty at', min: -BOUND, max: BOUND, default: 0, bindingsOnly: true },
  { id: 'max', label: 'Full at', min: -BOUND, max: BOUND, default: 1, bindingsOnly: true },
]

export const barNode: NodeDefinition = {
  type: 'bar',
  label: 'Bar meter',
  inputs: IN,
  outputs: [],
  params: BAR_PARAMS,
  global: true,
  indicator: true,
  panelKind: 'bar',
  paramSockets: false,
  channels: 'mono',
  sideEffects: true,
  create: () => new Indicator(),
}
