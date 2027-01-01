import { type ControlTarget, createEmptyProject, effectiveParamKey, noteGraphFrom, type InstrumentTrack } from '@core'
import { type EffectiveReading, useProjectStore, useStatusStore } from '@state'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { EffectiveValue } from './EffectiveValue'

/*
 * "Modulated: x" for a parameter the engine reports (`EngineStatus.effective`), from the status store's reading of the watched owner.
 * Server rendering reads a zustand store's initial state, not its current one, so the status store's reading is written there too.
 */

const track = createEmptyProject().tracks[0] as InstrumentTrack
const patch = noteGraphFrom([{ id: 'g', type: 'gain' }, { id: 'h', type: 'gain' }, { id: 'out', type: 'output' }], ['g.out>h.in', 'h.out>out.in'])
const target = (nodeId: string, paramId: string, owner: ControlTarget['owner'] = { kind: 'track', trackId: track.id }): ControlTarget => ({ kind: 'graph', owner, domain: 'patch', path: [], nodeId, nodeType: 'gain', paramId })

const render = (target: ControlTarget): string => renderToStaticMarkup(createElement(EffectiveValue, { target }))

const setEffective = (effective: EffectiveReading | null) => {
  useStatusStore.setState({ effective })
  Object.assign(useStatusStore.getInitialState(), { effective })
}

const report = (owner: string, entries: Record<string, number>) => {
  const keys = Object.keys(entries)
  setEffective({ owner, revision: 1, keys, index: new Map(keys.map((key, place) => [key, place])), values: Float32Array.from(Object.values(entries)) })
}

describe('EffectiveValue for a modulated parameter', () => {
  beforeEach(() => {
    useProjectStore.setState({ project: { ...createEmptyProject(), tracks: [{ ...track, patch }] } })
    setEffective(null)
  })

  it('shows nothing while nothing is watched', () => {
    expect(render(target('g', 'gain'))).toBe('')
  })

  it('shows "Modulated: x" for a parameter the engine reports, in the parameter\'s own format', () => {
    report(track.id, { [effectiveParamKey('patch', 'g', 'gain')]: 1.25 })
    const shown = render(target('g', 'gain'))
    expect(shown).toContain('data-testid="modulated-value"')
    expect(shown).toContain('Modulated: 1.25')
  })

  it('shows nothing for a parameter that is not modulated, another owner\'s, or a voice parameter while no voice sounds', () => {
    report(track.id, { [effectiveParamKey('patch', 'g', 'gain')]: 1.25, [effectiveParamKey('patch', 'h', 'gain')]: Number.NaN })
    expect(render(target('h', 'gain'))).toBe('')
    expect(render(target('g', 'gain', { kind: 'track', trackId: 'other' }))).toBe('')
    expect(render({ kind: 'mixer', owner: { kind: 'track', trackId: track.id }, control: 'volume' })).toBe('')
  })
})
