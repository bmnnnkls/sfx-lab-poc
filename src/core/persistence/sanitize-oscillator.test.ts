import { describe, expect, it } from 'vitest'
import { sanitizePatch } from './sanitize-patch'

/*
 * An oscillator saved before I5 step 5 (format v16, no bump): its *square* was index 2 of `waveform`, which is the *pulse* now,
 * whose width of 0.5 is that square, so nothing is migrated. The parameters it did not have are filled at their defaults, which
 * play it as it played (`width` 0.5, `phase` 0, *free*, *Lo-fi* off), and its `fm` wire is kept: the port keeps its id.
 */

describe('an oscillator saved before I5 step 5', () => {
  it('keeps its waveform by index, a square read as the pulse at 0.5, and takes the new parameters at their defaults', () => {
    const warnings: string[] = []
    const raw = {
      nodes: [
        { id: 'k', type: 'trackIn', x: 0, y: 0, params: {} },
        { id: 'o', type: 'oscillator', x: 0, y: 0, params: { waveform: 2, pitch: 60, detune: 5 } },
        { id: 't', type: 'oscillator', x: 0, y: 0, params: { waveform: 3, pitch: 48, detune: 0 } },
        { id: 'out', type: 'trackOut', x: 0, y: 0, params: {} },
      ],
      connections: [
        { id: 'w1', from: { node: 'k', port: 'out' }, to: { node: 'o', port: 'fm' } },
        { id: 'w2', from: { node: 'o', port: 'out' }, to: { node: 'out', port: 'in' } },
      ],
    }
    const patch = sanitizePatch(raw, 'test', new Set(), [], (message) => warnings.push(message))
    expect(warnings).toEqual([])
    expect(patch.nodes.find((node) => node.id === 'o')?.params).toEqual({ waveform: 2, pitch: 60, detune: 5, width: 0.5, phase: 0, retrigger: 0, lofi: 0 })
    expect(patch.nodes.find((node) => node.id === 't')?.params).toEqual({ waveform: 3, pitch: 48, detune: 0, width: 0.5, phase: 0, retrigger: 0, lofi: 0 })
    expect(patch.connections.map((wire) => `${wire.from.node}.${wire.from.port}>${wire.to.node}.${wire.to.port}`)).toEqual(['k.out>o.fm', 'o.out>out.in'])
  })
})
