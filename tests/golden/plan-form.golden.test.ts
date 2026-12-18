import { describe, expect, it } from 'vitest'
import { BEATS_PER_BAR, Engine, type EngineCommand, diffProject } from '../../src/core'
import { SLOW } from '../../src/core/examples/test-helpers'
import { referenceRenders } from '../harness/references'

/*
 * The plan form and the patch form of every shipped project give the same render (ADR-0010 rule 1; the I4a plan's step 1): every
 * project of the reference set (both examples' scenes, the demo project's, the Starters' tracks and the Factory's items), its body
 * rendered as the bounce renders it, by a strict engine from the plans `diffProject` compiles and by an engine compiling the patches
 * where it applies them, bit for bit. The reference renders themselves run the plan form (`Bounce`); this holds the patch form, which
 * the tests and the tools still write, to it.
 *
 * Run: npm run golden (with GOLDEN=1, as the reference check).
 */

const armed = Boolean(process.env.GOLDEN)
const BLOCK = 128

/** Both channels of the body of a reference render: its scene launched as the bounce launches it, for its bars at its tempo. */
const body = (commands: readonly EngineCommand[], strict: boolean, sampleRate: number, frames: number, scene: number): Float32Array => {
  const engine = new Engine(sampleRate, { strict })
  engine.setBeatsPerBar(BEATS_PER_BAR)
  for (const command of commands) engine.apply(command)
  engine.apply({ type: 'arrangement/setLoop', loop: null })
  engine.apply({ type: 'scene/launch', scene })
  const out = new Float32Array(frames * 2)
  const left = new Float32Array(BLOCK)
  const right = new Float32Array(BLOCK)
  for (let at = 0; at < frames; at += BLOCK) {
    const n = Math.min(BLOCK, frames - at)
    engine.render(left.subarray(0, n), right.subarray(0, n))
    out.set(left.subarray(0, n), at)
    out.set(right.subarray(0, n), frames + at)
  }
  return out
}

describe.runIf(armed)('the plan form and the patch form of every shipped project', () => {
  if (!armed) return
  for (const spec of referenceRenders()) {
    it(spec.id, { timeout: SLOW }, () => {
      const project = spec.project()
      const { sampleRate, bars, scene } = spec.options
      const frames = Math.round(((bars * BEATS_PER_BAR * 60) / project.tempo) * sampleRate)
      const planned = body(diffProject(null, project, true, { sampleRate }), true, sampleRate, frames, scene)
      const patched = body(diffProject(null, project), false, sampleRate, frames, scene)
      expect(planned.some((value) => value !== 0)).toBe(true)
      let first = -1
      const a = new Uint32Array(planned.buffer)
      const b = new Uint32Array(patched.buffer)
      for (let i = 0; i < a.length && first < 0; i++) if (a[i] !== b[i]) first = i
      expect(first, 'the first frame whose bits differ').toBe(-1)
    })
  }
})
