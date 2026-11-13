import type { ModuleDefinition, Patch } from '../patch'
import { moduleOf, patchOf, useModule } from './builder'

/** Test fixtures for modulation routes (ADR-0004): small graphs written in the DSL, with and without a module. */

/** An LFO routed into a filter's cutoff (depth 0.4, unipolar) and another into its resonance (-0.25, no polarity), and a binding into the pitch. */
export const routedPatch = (): Patch =>
  patchOf(
    [
      { id: 'osc', type: 'oscillator' },
      { id: 'lfo', type: 'lfo' },
      { id: 'lfo2', type: 'lfo' },
      { id: 'filter', type: 'filter' },
      { id: 'out', type: 'output' },
    ],
    ['osc.out>filter.in', 'filter.out>out.in', 'lfo.out>filter.param:cutoff@0.4u', 'lfo2.out>filter.param:resonance@-0.25', 'lfo2.uni>osc.param:detune'],
  )

/** A filter module: its cutoff is a module input, and an LFO inside it is routed into its resonance (0.3, bipolar). */
export const filterModule = (): ModuleDefinition =>
  moduleOf({
    id: 'routed-filter',
    name: 'Routed filter',
    nodes: [
      { id: 'filter', type: 'filter' },
      { id: 'lfo', type: 'lfo' },
    ],
    wires: ['lfo.out>filter.param:resonance@0.3b'],
    inputs: [
      { label: 'In', at: 'filter.in' },
      { label: 'Cutoff', at: 'filter.param:cutoff' },
    ],
    outputs: [{ label: 'Out', at: 'filter.out' }],
  })

/** A patch that uses `filterModule` and routes an LFO into the use's cutoff input (depth -0.5, unipolar). */
export const moduleRoutedPatch = (module: ModuleDefinition = filterModule()): Patch =>
  patchOf(
    [{ id: 'osc', type: 'oscillator' }, useModule('use', module.id), { id: 'lfo', type: 'lfo' }, { id: 'out', type: 'output' }],
    ['osc.out>use.filter:in', 'use.filter:out>out.in', 'lfo.out>use.filter:param:cutoff@-0.5u'],
    { modules: [module] },
  )
