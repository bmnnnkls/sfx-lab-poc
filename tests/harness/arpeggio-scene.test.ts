import { describe, expect, it } from 'vitest'
import { Engine, diffProject } from '../../src/core'
import type { InstrumentTrack } from '../../src/core'
import { createArpeggioScene } from './arpeggio-scene'
import { measuredProjects, sceneProjects } from './cpu'

describe('the arpeggio scene', () => {
  it('is 32nd notes on one track, each its own on and off, beside eight pads each holding a chord through the bar, last among the scene rows', () => {
    const project = createArpeggioScene()
    const instruments = project.tracks.filter((track): track is InstrumentTrack => track.kind === 'instrument')
    expect(instruments.map(({ id }) => id)).toEqual(['arp', ...Array.from({ length: 8 }, (_, n) => `pad-${n + 1}`)])
    const [arp, ...pads] = instruments
    const notes = arp!.clips[0]!.notes
    expect(notes).toHaveLength(32)
    expect(notes.every((note, i) => note.start === i / 8 && note.duration === 1 / 16)).toBe(true)
    for (const pad of pads) expect(pad.clips[0]!.notes.map(({ start, duration }) => [start, duration])).toEqual([[0, 4], [0, 4], [0, 4], [0, 4]])
    expect(project.sceneCount).toBe(1)
    // Last among the scene rows; not among the projects the reference set and the build rows read.
    expect(measuredProjects().at(-1)?.id).toBe('arpeggio')
    expect(sceneProjects().map(({ id }) => id)).not.toContain('arpeggio')
  })

  it('plays: a second of it is finite and audible', () => {
    const project = createArpeggioScene()
    const engine = new Engine(48000, { strict: true })
    for (const command of diffProject(null, project, true, { sampleRate: 48000 })) engine.apply(command)
    engine.apply({ type: 'scene/launch', scene: 0 })
    let peak = 0
    const left = new Float32Array(128)
    const right = new Float32Array(128)
    for (let block = 0; block < 375; block++) {
      engine.render(left, right)
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(left[i]) && Number.isFinite(right[i])).toBe(true)
        peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!))
      }
    }
    expect(peak).toBeGreaterThan(0.01)
  })
})
