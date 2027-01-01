/*
 * The shape of a switch's fade (ADR-0008 rule 4, I4b decision 3): a raised cosine of the fade's progress, so the gain has no corner
 * where the fade starts or ends. Every place that turns a fade's level into a gain reads it here: a node's outputs and its audio inputs
 * (`switch.ts`'s `fadeOutputs`, `fadeInputs`) and a binding going back to its source over one fade (`param-table.ts`'s `blend`).
 *
 * The gain at `level` frames of a fade of `total` frames is (1 − cos(π·level/total)) / 2: 0 at 0, 1 at `total`. It is read from a table
 * per fade length (`fadeCurve`), made where a switch is built and shared by every switch with that length: in a block only that table
 * is read, held by the switch's spec and by a binding blending back (never this file's cache). A level between two frames (a fade
 * turned round, `fadeTurn`) reads the line between them.
 */

/** The tables made so far, by fade length in frames. Grown where a switch is built (`fadeCurve`); nothing reads it in a block. */
const curves = new Map<number, Float64Array>()

/** The fade's gain at `level` frames of a fade of `total` frames: a raised cosine, 0 at 0 and below, 1 at `total` and above. */
export const fadeGain = (level: number, total: number): number => {
  if (level <= 0) return 0
  if (level >= total) return 1
  return 0.5 - 0.5 * Math.cos(Math.PI * (level / total))
}

/**
 * The fade's gain at each whole frame of a fade of `total` frames (`fadeGain`), 0 to `total` (`total + 1` entries). Made once per
 * length, where a switch is built (`SwitchSpec.curve`), never in a block.
 */
export const fadeCurve = (total: number): Float64Array => {
  let curve = curves.get(total)
  if (curve === undefined) {
    curve = new Float64Array(total + 1)
    for (let level = 0; level <= total; level++) curve[level] = fadeGain(level, total)
    curves.set(total, curve)
  }
  return curve
}

/** A fade turned round turns its speed round over this part of a fade (`fadeTurn`). */
const TURN_PARTS = 16

/**
 * How much a fade's speed (its level's step per frame, −1 to 1) changes per frame while it turns round (ADR-0008 rule 4: a switch
 * reversed mid-fade turns the fade round from its level): from one direction to the other over a sixteenth of a fade, so the level
 * slows, stops and comes back with no corner in the gain, rather than reversing between two frames (a corner of twice the fade's
 * slope there). A one-frame fade turns at once.
 */
export const fadeTurn = (total: number): number => 2 / Math.max(1, Math.round(total / TURN_PARTS))
