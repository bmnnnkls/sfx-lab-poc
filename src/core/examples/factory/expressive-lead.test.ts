import { describe, expect, it } from 'vitest'
import type { AutomationLane } from '../../automation'
import { expressionTarget } from '../../control'
import type { ExpressionControl } from '../../midi'
import { type Project, createClip, createNote } from '../../project'
import { SLOW, only, renderScene, rmsDb } from '../test-helpers'
import { createStarters } from './starters'

const TRACK = 'expressive-lead'
const BEATS = 4

/** A lane that holds `value` (as a lane stores it, 0 to 1; the pitch wheel's centre is 0.5) for the whole clip. */
const held = (control: ExpressionControl, value: number): AutomationLane => ({
  id: `lane-${typeof control === 'string' ? control : control.cc}`,
  target: expressionTarget(TRACK, control),
  enabled: true,
  points: [
    { id: 'a', beat: 0, value, interpolation: 'hold' },
    { id: 'b', beat: BEATS, value, interpolation: 'hold' },
  ],
})

/** The Expressive lead alone, holding middle C at `velocity` for the clip, under the lanes given. */
const play = (velocity: number, lanes: readonly AutomationLane[] = []) => {
  const starters = only(createStarters(), [TRACK])
  const clip = { ...createClip('Held', BEATS, [createNote(60, 0, BEATS, velocity)]), ...(lanes.length ? { automation: lanes } : {}) }
  const project: Project = { ...starters, tracks: starters.tracks.map((track) => (track.id === TRACK && track.kind === 'instrument' ? { ...track, clips: [clip] } : track)) }
  const { left } = renderScene(project, 0, 1)
  // The sustained part: past the attack, before the release.
  return left.subarray(Math.round(left.length * 0.25), Math.round(left.length * 0.9))
}

const level = (data: Float32Array) => rmsDb(data, data)

/** How much of the signal is in its sample-to-sample change: higher is brighter. */
const brightness = (data: Float32Array) => {
  let change = 0, total = 0
  for (let i = 1; i < data.length; i++) {
    change += ((data[i] as number) - (data[i - 1] as number)) ** 2
    total += (data[i] as number) ** 2
  }
  return Math.sqrt(change / total)
}

/**
 * The period in samples of each window of `size`, every `hop`: the lag at which `data` best matches itself, looked for
 * between 120 and 260 (middle C is 183 at 48 kHz) so the detuned pair's beating can't pass for an octave down.
 */
const periods = (data: Float32Array, size = 2048, hop = 1024) => {
  const found: number[] = []
  for (let from = 0; from + size + 260 <= data.length; from += hop) {
    let best = 0, bestLag = 0
    for (let lag = 120; lag <= 260; lag++) {
      let sum = 0
      for (let i = from; i < from + size; i++) sum += (data[i] as number) * (data[i + lag] as number)
      if (sum > best) [best, bestLag] = [sum, lag]
    }
    found.push(bestLag)
  }
  return found
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

const spread = (values: readonly number[]) => Math.sqrt(mean(values.map((value) => (value - mean(values)) ** 2)))

describe('the Expressive lead starter', () => {
  it('answers velocity, pressure, the pitch wheel and the mod wheel', { timeout: SLOW }, () => {
    const soft = play(0.3), hard = play(1)
    expect(level(hard) - level(soft), 'a hard note is louder').toBeGreaterThan(4)
    expect(brightness(hard) / brightness(soft), 'and brighter').toBeGreaterThan(1.2)

    const pressed = play(0.6, [held('pressure', 1)]), unpressed = play(0.6)
    expect(brightness(pressed) / brightness(unpressed), 'pressure opens the filter').toBeGreaterThan(1.2)

    const straight = periods(unpressed)
    expect(mean(straight) / mean(periods(play(0.6, [held('pitchBend', 1)]))), 'a full bend is two semitones up').toBeCloseTo(2 ** (2 / 12), 2)

    // Windows of about a quarter of the vibrato's cycle: the period moves with the wheel up, and holds still without it.
    expect(spread(straight), 'no wheel, no vibrato').toBeLessThan(1)
    expect(spread(periods(play(0.6, [held({ cc: 1 }, 1)]))), 'the mod wheel adds vibrato').toBeGreaterThan(2)
  })
})
