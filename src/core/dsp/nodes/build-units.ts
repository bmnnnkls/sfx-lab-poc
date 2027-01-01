import type { NodeSetup } from '../types'

/*
 * What a heavy `create` declares (`NodeDefinition.buildUnits`, ADR-0005; the build budget of ADR-0010 rule 2): its work in units of a
 * light node's place in a stage, as the build harness measures it at 48 kHz (`build/node/<type>`, `tests/harness/cpu-build-slices.ts`).
 */

/** The rate the units are measured at. */
const MEASURED_RATE = 48000

/** `units` at 48 kHz for a node whose memory, and so its `create`, grows with the rate (a line of a fixed time), rounded up. */
export const unitsAtRate =
  (units: number) =>
  ({ sampleRate }: NodeSetup): number =>
    Math.ceil((units * sampleRate) / MEASURED_RATE)

/** `units` whatever the setup. */
export const fixedUnits =
  (units: number) =>
  (): number =>
    units
