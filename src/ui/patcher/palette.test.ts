import { describe, expect, it } from 'vitest'
import { paletteFor } from './palette'

/* What each graph's picker offers (ADR-0006 rule 4, I3a step 4): an instrument takes the stereo nodes, an insert graph its own ends. */

const types = (graph: Parameters<typeof paletteFor>[0], kind: Parameters<typeof paletteFor>[1]) => new Set(paletteFor(graph, kind).map((definition) => definition.type))

describe('the instrument picker', () => {
  it('offers Pan, Width and Ping-pong, beside Reverb', () => {
    const offered = types('patch', 'instrument')
    for (const type of ['pan', 'width', 'pingPong', 'reverb']) expect(offered.has(type), type).toBe(true)
  })

  it("leaves out the insert graph's own nodes: its ends, Send and Track audio", () => {
    const offered = types('patch', 'instrument')
    for (const type of ['trackIn', 'trackOut', 'returnIn', 'groupIn', 'masterIn', 'send', 'trackAudio']) expect(offered.has(type), type).toBe(false)
  })
})

describe('the insert graph picker', () => {
  it('offers Pan, Width and Ping-pong too, and its own start', () => {
    const offered = types('fx', 'instrument')
    for (const type of ['pan', 'width', 'pingPong', 'trackIn', 'trackOut', 'send']) expect(offered.has(type), type).toBe(true)
    expect(offered.has('returnIn')).toBe(false)
    expect(types('fx', 'return').has('returnIn')).toBe(true)
  })
})
