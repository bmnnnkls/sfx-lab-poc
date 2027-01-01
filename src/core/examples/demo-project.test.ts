import { describe, expect, it } from 'vitest'
import { type Patch, createDefaultPatch } from '../patch'
import { parseProject, serializeProject } from '../persistence'
import { createDemoProject } from '.'
import { instrumentTracks } from './test-helpers'

/** A graph without its ids: each node's type, settings and place, and each wire by the types at its ends. */
const shapeOf = (patch: Patch) => {
  const types = new Map(patch.nodes.map((node) => [node.id, node.type]))
  return {
    params: Object.fromEntries(patch.nodes.map((node) => [node.type, node.params])),
    places: Object.fromEntries(patch.nodes.map((node) => [node.type, [node.x, node.y]])),
    wires: patch.connections.map(({ from, to, role }) => `${types.get(from.node)}.${from.port}>${types.get(to.node)}.${to.port}${role ?? ''}`).sort(),
  }
}

describe('the demo project', () => {
  it('is the same on every call, its ids included, and saves and opens with no warnings', () => {
    expect(createDemoProject()).toEqual(createDemoProject())
    const parsed = parseProject(serializeProject(createDemoProject()))
    expect(parsed.ok && parsed.warnings).toEqual([])
  })

  it("plays the app's default voice on each track, but for the settings that make the track", () => {
    const plain = shapeOf(createDefaultPatch())
    const tracks = instrumentTracks(createDemoProject())
    const own: Record<string, Record<string, Record<string, number>>> = {
      bass: { filter: { cutoff: 700 } },
      lead: { oscillator: { waveform: 2 } },
      pad: { oscillator: { waveform: 3 }, envelope: { attack: 0.4, release: 1.2 } },
    }
    expect(tracks.map((track) => track.id)).toEqual(Object.keys(own))
    for (const track of tracks) {
      const params = Object.fromEntries(Object.entries(plain.params).map(([type, values]) => [type, { ...values, ...own[track.id]?.[type] }]))
      expect(shapeOf(track.patch), track.name).toEqual({ ...plain, params })
    }
  })

  it('locks nothing a Randomize moves, and gives each track node ids of its own', () => {
    const tracks = instrumentTracks(createDemoProject())
    const nodes = tracks.flatMap((track) => track.patch.nodes)
    expect(nodes.filter((node) => node.locked)).toEqual([])
    expect(new Set(nodes.map((node) => node.id)).size).toBe(nodes.length)
  })
})
