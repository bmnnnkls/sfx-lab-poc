import { describe, expect, it } from 'vitest'
import { MixFade, mixFadeCurve, mixFadeFrames, mixFadeTurn } from './mix-fade'

/* The fade of a mute or a solo (I5 step 13): a switch's fade (ADR-0008 rule 4), counted in frames. */

const RATE = 48000

/** The gains of `blocks` (block sizes), moving toward `open` from where the fade is. */
const gainsOf = (fade: MixFade, open: boolean, blocks: readonly number[]): number[] => {
  const out: number[] = []
  for (const frames of blocks) {
    fade.step(open, frames)
    for (let i = 0; i < frames; i++) out.push(fade.moving ? (fade.gains[i] as number) : fade.open ? 1 : 0)
  }
  return out
}

describe('the mix fade', () => {
  it('is 5 ms, a switch fade: a raised cosine from 0 to exactly 1, turning over a sixteenth of a fade', () => {
    expect(mixFadeFrames(RATE)).toBe(240)
    expect(mixFadeFrames(8000)).toBe(40)
    const curve = mixFadeCurve(240)
    expect(curve.length).toBe(241)
    expect(curve[0]).toBe(0)
    expect(curve[240]).toBe(1)
    // ADR-0008 rule 4's shape: the gain at the k-th frame of a fade of F frames is (1 − cos(π·k/F)) / 2.
    for (let k = 0; k < 240; k++) expect(curve[k]).toBeCloseTo((1 - Math.cos((Math.PI * k) / 240)) / 2, 15)
    expect(mixFadeTurn(240)).toBe(2 / 15)
    expect(mixFadeTurn(8)).toBe(2)
  })

  it('fades out from rest at full speed: silent from the 240th frame on, every step under the curve’s steepest', () => {
    const fade = new MixFade(RATE, true)
    const gains = gainsOf(fade, false, [128, 128, 128])
    expect(gains[0]).toBeLessThan(1)
    expect(gains[238]).toBeGreaterThan(0)
    expect(gains.slice(239).every((g) => g === 0)).toBe(true)
    let step = 0
    for (let i = 1; i < gains.length; i++) step = Math.max(step, Math.abs((gains[i] as number) - (gains[i - 1] as number)))
    expect(step).toBeLessThanOrEqual(Math.PI / 480 + 1e-12)
    expect(fade.silent).toBe(true)
    fade.step(false, 128)
    expect(fade.moving).toBe(false)
  })

  it('counts frames, not blocks: the same gains under any cut', () => {
    const whole = gainsOf(new MixFade(RATE, true), false, [128, 128, 128])
    const ones = Array.from({ length: 384 }, () => 1), sixteens = Array.from({ length: 24 }, () => 16)
    for (const cut of [ones, sixteens, [100, 7, 128, 128, 21], [1, 127, 128, 128]]) expect(gainsOf(new MixFade(RATE, true), false, cut)).toEqual(whole)
    // A turn in the middle counts frames too.
    const turned = (cut: readonly number[]): number[] => {
      const fade = new MixFade(RATE, true)
      return [...gainsOf(fade, false, cut.slice(0, 1)), ...gainsOf(fade, true, cut.slice(1))]
    }
    expect(turned([100, 7, 100, 100, 100])).toEqual(turned([100, 128, 128, 51]))
  })

  it('turns round from the level it reached, its speed turning, with no corner and no step', () => {
    const fade = new MixFade(RATE, true)
    const gains = [...gainsOf(fade, false, [100]), ...gainsOf(fade, true, [128, 128, 128])]
    let step = 0, corner = 0
    for (let i = 1; i < gains.length; i++) step = Math.max(step, Math.abs((gains[i] as number) - (gains[i - 1] as number)))
    for (let i = 2; i < gains.length; i++) corner = Math.max(corner, Math.abs((gains[i] as number) - 2 * (gains[i - 1] as number) + (gains[i - 2] as number)))
    expect(step).toBeLessThanOrEqual(Math.PI / 480 + 1e-12)
    // A reversal between two frames would leave a corner of twice the slope there (about 0.0105 at this level).
    expect(corner).toBeLessThan(0.002)
    expect(gains.at(-1)).toBe(1)
    expect(fade.open).toBe(true)
  })

  it('snaps at a first block', () => {
    const fade = new MixFade(RATE, true)
    fade.snap(false)
    expect(fade.silent).toBe(true)
    fade.step(false, 128)
    expect(fade.moving).toBe(false)
  })
})
