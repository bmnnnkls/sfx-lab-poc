import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type Patch, createDefaultFxGraph, createDefaultPatch, noteGraphFrom } from '../patch'
import { type Project } from '../project'
import { createDemoProject } from '../examples'
import { SampleBank } from '../sample'
import { diffProject } from '../sync'
import { createNonFiniteCount } from './sanitize'

/*
 * What an instrument hands its track (ADR-0006 rule 4, I3a step 4): `Instrument.render` returns the channels its patch makes,
 * one for every shipped patch, heard in both channels of the track only at its end; the insert graph takes what it is handed.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128

/** Every shipped instrument patch as the engine receives it (modules flattened), by `project/place`. */
const instrumentPatches = (name: string, project: Project): Array<[string, Patch]> => {
  const found: Array<[string, Patch]> = []
  let track = 0
  for (const command of diffProject(null, project)) {
    if (command.type !== 'track/add') continue
    if (command.kind === 'instrument') found.push([`${name}/${track}`, command.patch!])
    track++
  }
  return found
}

const instrumentOf = (patch: Patch) => instrumentFromPatch(patch, SAMPLE_RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())
const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

describe('the shipped instruments', () => {
  it('render one channel, which the default insert graph hands on identically in both of its channels', async () => {
    const patches = [
      ...exampleProjects.flatMap((example) => instrumentPatches(example.id, example.create())),
      ...instrumentPatches('demo', createDemoProject()),
      ...instrumentPatches('starters', (await loadFactoryModule()).createStarters()),
      ['default', createDefaultPatch()] as [string, Patch],
    ]
    expect(patches.length).toBeGreaterThan(20)
    let sounding = 0
    for (const [name, patch] of patches) {
      const instrument = instrumentOf(patch)
      expect(instrument.output.length, name).toBe(1)
      const graph = fxGraphFromPatch(createDefaultFxGraph(), SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount(), instrument.output.length)
      instrument.noteOn(60, 0.9)
      instrument.noteOn(67, 0.7)
      let heard = false
      for (let block = 0; block < 12; block++) {
        const dry = instrument.render(BLOCK)
        expect(dry.length, name).toBe(1)
        const [left, right] = graph.process(dry, BLOCK)
        expect(same(left!, dry[0]!) && same(right!, dry[0]!), `${name}, block ${block}`).toBe(true)
        heard ||= dry[0]!.some((value) => value !== 0)
      }
      if (heard) sounding++
    }
    // Most play from their first blocks (a patch that waits for a clock or a slow attack may not), so the check is not on silence.
    expect(sounding).toBeGreaterThan(patches.length / 2)
  })
})

describe('an insert graph handed two channels', () => {
  const chain = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 900 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
  const noise = (seed: number) => {
    let state = seed
    return Float32Array.from({ length: BLOCK }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 2 ** 31 - 1
    })
  }

  it('runs its Track in and what follows at two channels on auto, each channel as a one-channel graph runs it', () => {
    const wide = fxGraphFromPatch(chain, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount(), 2)
    const left = fxGraphFromPatch(chain, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    const right = fxGraphFromPatch(chain, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    expect([wide.input, left.input]).toEqual([2, 1])
    for (let block = 0; block < 20; block++) {
      const input = [noise(1 + block), noise(100 + block)]
      const out = wide.process(input, BLOCK).map((channel) => channel.slice())
      expect(same(out[0]!, left.process([input[0]!], BLOCK)[0]!.slice()), `block ${block}`).toBe(true)
      expect(same(out[1]!, right.process([input[1]!], BLOCK)[0]!.slice()), `block ${block}`).toBe(true)
    }
  })

  it('with its Track in fixed at 1, runs at one channel on their average', () => {
    const fixed = { ...chain, nodes: chain.nodes.map((node) => (node.id === 'in' ? { ...node, channels: 1 } : node)) }
    const wide = fxGraphFromPatch(fixed, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount(), 2)
    const mono = fxGraphFromPatch(chain, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    for (let block = 0; block < 20; block++) {
      const input = [noise(1 + block), noise(100 + block)]
      const average = Float32Array.from(input[0]!, (value, i) => (value + input[1]![i]!) / 2)
      const out = wide.process(input, BLOCK).map((channel) => channel.slice())
      const expected = mono.process([average], BLOCK)[0]!.slice()
      expect(same(out[0]!, expected) && same(out[1]!, expected), `block ${block}`).toBe(true)
    }
  })
})
