import { FILTER_MODES, filterResponseDb } from '@core'
import { type Point, type Preview, type Values, MARGIN, PREVIEW_HEIGHT, PREVIEW_WIDTH, clamp, round } from './types'

const SAMPLE_RATE = 48000
const LOW_HZ = 20
const HIGH_HZ = 20000
/** The picture shows this range of gain: a little above unity for a resonant peak, and well down for the stop band. */
export const TOP_DB = 18
export const BOTTOM_DB = -36

/**
 * The frequency response across 20 Hz to 20 kHz on a log axis, with a dim line at 0 dB: the node's own (`filterResponseDb`, from
 * its state-variable filter's arithmetic), all eight modes, the peak's and the shelves' gain, and the 24 dB slope. The drive is not
 * drawn; the picture is the linear response.
 */
export const filterPreview = (values: Values): Preview => {
  const mode = Math.round(clamp(values.mode ?? 0, 0, FILTER_MODES.length - 1))
  const cutoff = clamp(values.cutoff ?? 2000, LOW_HZ, HIGH_HZ)
  // The picture stops at `res` 0.99 (Q 50): at 1 the filter rings on its own.
  const res = clamp(values.res ?? 0.3, 0, 0.99)
  const gain = clamp(values.gain ?? 0, -24, 24)
  const slope = clamp(values.slope ?? 0, 0, 1)
  const top = MARGIN
  const bottom = PREVIEW_HEIGHT - MARGIN
  const y = (db: number) => round(bottom - ((clamp(db, BOTTOM_DB, TOP_DB) - BOTTOM_DB) / (TOP_DB - BOTTOM_DB)) * (bottom - top))
  const steps = 76
  // The even samples are about 9.5% apart: a narrow notch or peak falls between them. The cutoff the node uses (capped at 0.45 of the
  // rate) is sampled itself, with a sample a little each side, so the dip or the peak is drawn at its depth.
  const centre = Math.min(cutoff, 0.45 * SAMPLE_RATE)
  const along = (hz: number) => Math.log(hz / LOW_HZ) / Math.log(HIGH_HZ / LOW_HZ)
  const positions = Array.from({ length: steps + 1 }, (_, i) => i / steps)
  for (const hz of [centre / 2 ** (1 / 24), centre, centre * 2 ** (1 / 24)]) if (hz >= LOW_HZ && hz <= HIGH_HZ) positions.push(along(hz))
  positions.sort((a, b) => a - b)
  const points: Point[] = positions.map((position) => {
    const hz = LOW_HZ * (HIGH_HZ / LOW_HZ) ** position
    return [round(position * PREVIEW_WIDTH), y(filterResponseDb(mode, cutoff, res, gain, slope, SAMPLE_RATE, hz))]
  })
  return {
    shapes: [
      { kind: 'line', points: [[0, y(0)], [PREVIEW_WIDTH, y(0)]], tone: 'dim' },
      { kind: 'line', points, tone: 'main' },
    ],
  }
}
