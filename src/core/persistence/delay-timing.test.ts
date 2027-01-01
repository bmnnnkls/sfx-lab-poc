import { readFileSync } from 'node:fs'
import { CURRENT_VERSION } from './format'
import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from './index'
import type { InstrumentTrack } from '../project'
const fixture = () => readFileSync(new URL('./fixtures/v16-delay-timing.sfxlab.json', import.meta.url), 'utf8')

describe('v8 delay divisions', () => {
  it('round trips the committed fixture without changing free seconds or numeric beats', () => {
    const loaded = parseProject(fixture())
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.warnings).toEqual([])
    const track = loaded.project.tracks[0] as InstrumentTrack
    expect(track.patch.nodes.find(n => n.id === 'delay')?.params).toMatchObject({ time: 1.8, sync: 0 })
    expect(track.fx.nodes.find(n => n.id === 'echo')?.params).toMatchObject({ time: 0.75, sync: 1 })
    expect(track.fx.nodes.find(n => n.id === 'echo')?.params.division).toBe(8)
    const saved = serializeProject(loaded.project)
    expect(JSON.parse(saved).version).toBe(CURRENT_VERSION)
    expect(parseProject(saved)).toEqual(loaded)
  })
  it('loads a delay with no division without one', () => {
    const raw = JSON.parse(fixture(), (key, value) => (key === 'division' ? undefined : value))
    const loaded = parseProject(JSON.stringify(raw))
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.warnings).toEqual([])
    const track = loaded.project.tracks[0] as InstrumentTrack
    expect(track.patch.nodes.find(n => n.id === 'delay')?.params.division).toBeUndefined()
    expect(track.fx.nodes.find(n => n.id === 'echo')?.params).toMatchObject({ time: 0.75, sync: 1 })
    expect(track.fx.nodes.find(n => n.id === 'echo')?.params.division).toBeUndefined()
  })
  it('bounds hostile divisions without losing the legacy value', () => {
    const raw = JSON.parse(fixture())
    raw.project.tracks[0].fx.nodes[1].params.division = 1e9
    const parsed = parseProject(JSON.stringify(raw))
    expect(parsed.ok && parsed.project.tracks[0]?.fx.nodes[1]?.params).toMatchObject({ division: 24, time: 0.75 })
    raw.project.tracks[0].fx.nodes[1].params.division = null
    const invalid = parseProject(JSON.stringify(raw))
    expect(invalid.ok && invalid.project.tracks[0]?.fx.nodes[1]?.params.division).toBe(0)
  })
})
