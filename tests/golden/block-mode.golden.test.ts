import { afterAll, describe, expect, it } from 'vitest'
import { setBlockModeDefault } from '../../src/core/instrument'
import { SLOW } from '../../src/core/examples/test-helpers'
import { referenceRenders, renderReference } from '../harness/references'

/*
 * Block mode never changes the sound (ADR-0005 "Rates are decided by the executor, not by the wire"; I2 step 7's check): every
 * render of the reference set (every shipped graph: both examples' scenes, the demo project's, the Starters' tracks and the
 * Factory's items) rendered with block mode on and off, no frame more than 1e-6 apart, and the frames that differ counted
 * (none, so far: a block-mode frame is the full render's last bit for bit). About twice the golden check's time, so it has
 * its own switch.
 *
 * Run: GOLDEN_BLOCK_MODE=1 npx vitest run tests/golden/block-mode.golden.test.ts
 */

const armed = Boolean(process.env.GOLDEN_BLOCK_MODE)

describe.runIf(armed)('block mode on and off', () => {
  if (!armed) return
  const notes: string[] = []
  afterAll(() => {
    setBlockModeDefault(true)
    console.log(notes.join('\n'))
  })

  for (const spec of referenceRenders()) {
    it(spec.id, { timeout: SLOW }, () => {
      setBlockModeDefault(true)
      const on = renderReference(spec)
      setBlockModeDefault(false)
      const off = renderReference(spec)
      setBlockModeDefault(true)
      expect(on.left.length).toBe(off.left.length)
      let largest = 0
      let differing = 0
      for (const [a, z] of [[on.left, off.left], [on.right, off.right]] as const) {
        for (let i = 0; i < a.length; i++) {
          const difference = Math.abs((a[i] as number) - (z[i] as number))
          if (difference > 0) differing++
          if (difference > largest) largest = difference
        }
      }
      notes.push(`${spec.id}: largest difference ${largest}, ${differing} frames differ`)
      expect(largest).toBeLessThanOrEqual(1e-6)
    })
  }
})
