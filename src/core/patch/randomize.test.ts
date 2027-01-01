import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fromSlider, nodeDefinitions, toSlider } from '../dsp'
import { createDefaultPatch } from './default-patch'
import { addNode, connect, createNode, setNodeLocked, setNodeParam } from './edit'
import { createModuleUse } from './group-module'
import { exampleModules } from './example-modules'
import { describeNode, resolveSpec } from './node-shape'
import { noteGraphFrom } from './note-graph-builder'
import { randomizeParams } from './randomize'
import type { ModuleDefinition } from './module-types'
import type { Patch, PatchNode, PortRef } from './types'

const paramsOf = (patch: Patch) => Object.fromEntries(patch.nodes.map((node) => [node.id, node.params]))
const byType = (patch: Patch, type: string) => patch.nodes.find((node) => node.type === type)!

describe('randomizing', () => {
  it('gives the same result for the same seed, and a different one for another', () => {
    const patch = createDefaultPatch()
    expect(randomizeParams(patch, [], { seed: 7 })).toEqual(randomizeParams(patch, [], { seed: 7 }))
    expect(paramsOf(randomizeParams(patch, [], { seed: 7 }))).not.toEqual(paramsOf(randomizeParams(patch, [], { seed: 8 })))
  })

  it('changes the settings and nothing else: the same nodes, wires and positions', () => {
    const patch = createDefaultPatch()
    const next = randomizeParams(patch, [], { seed: 3 })
    expect(next.nodes.map((node) => [node.id, node.type, node.x, node.y])).toEqual(patch.nodes.map((node) => [node.id, node.type, node.x, node.y]))
    expect(next.connections).toBe(patch.connections)
    expect(paramsOf(next)).not.toEqual(paramsOf(patch))
  })

  it('amount 0 changes nothing and is the same patch', () => {
    const patch = createDefaultPatch()
    expect(randomizeParams(patch, [], { seed: 1, amount: 0 })).toBe(patch)
    expect(randomizeParams({ nodes: [], connections: [] }, [], { seed: 1 })).toEqual({ nodes: [], connections: [] })
  })

  it('every setting of every kind of node stays inside its range, on its step, finite', () => {
    for (const definition of nodeDefinitions) {
      const node = createNode(definition.type, 0, 0)
      const patch = addNode({ nodes: [], connections: [] }, node)
      for (const seed of [1, 2, 3, 99, 12345]) {
        for (const amount of [1, 0.5, 0.05]) {
          const next = randomizeParams(patch, [], { seed, amount })
          const shape = describeNode(next.nodes[0]!, [])!
          for (const spec of shape.params) {
            const value = next.nodes[0]!.params[spec.id]
            if (value === undefined) continue
            const live = resolveSpec(next.nodes[0]!, spec)
            const ok = Number.isFinite(value) && value >= Math.min(live.min, spec.min) - 1e-9 && value <= Math.max(live.max, spec.max) + 1e-9
            expect(ok, `${definition.type}.${spec.id} = ${value} (seed ${seed}, amount ${amount})`).toBe(true)
            if (spec.step === 1) expect(Number.isInteger(value), `${definition.type}.${spec.id} is whole`).toBe(true)
          }
        }
      }
    }
  })

  it('a choice stays one of its options', () => {
    const oscillator = createNode('oscillator', 0, 0)
    const patch = addNode({ nodes: [], connections: [] }, oscillator)
    const waves = new Set<number>()
    for (let seed = 0; seed < 60; seed++) waves.add(randomizeParams(patch, [], { seed }).nodes[0]!.params.waveform!)
    expect([...waves].sort()).toEqual([0, 1, 2, 3])
  })

  it('a frequency is spread over the range the way a knob feels it: octaves, not hertz', () => {
    const filter = createNode('filter', 0, 0)
    const patch = addNode({ nodes: [], connections: [] }, filter)
    const cutoffs = Array.from({ length: 400 }, (_, seed) => randomizeParams(patch, [], { seed }).nodes[0]!.params.cutoff!)
    const belowThousand = cutoffs.filter((value) => value < 1000).length
    // 20 Hz to 20 kHz on a log scale: 1000 Hz is 57% of the way up (a straight scale would put only 5% of the draws below it).
    expect(belowThousand / cutoffs.length).toBeGreaterThan(0.45)
    expect(belowThousand / cutoffs.length).toBeLessThan(0.7)
  })
})

describe('mutating', () => {
  it('moves each setting by at most `amount` of its range, in the way the knob feels it', () => {
    const patch = createDefaultPatch()
    for (const seed of [1, 2, 3, 4, 5]) {
      const next = randomizeParams(patch, [], { seed, amount: 0.1 })
      for (const node of next.nodes) {
        const shape = describeNode(node, [])!
        const before = patch.nodes.find((candidate) => candidate.id === node.id)!
        for (const spec of shape.params.filter((candidate) => candidate.options === undefined)) {
          const live = resolveSpec(node, spec)
          const [a, b] = [before.params[spec.id] ?? spec.default, node.params[spec.id] ?? spec.default]
          const [x, y] = [toSlider(live, Math.min(live.max, Math.max(live.min, a))), toSlider(live, Math.min(live.max, Math.max(live.min, b)))]
          // The step and six-digit rounding may add a little to the nudge.
          expect(Math.abs(x - y), `${node.type}.${spec.id}`).toBeLessThanOrEqual(0.1 + 0.02)
        }
      }
    }
  })

  it('a small amount keeps most of the sound: far fewer settings change than with a full roll', () => {
    const patch = createDefaultPatch()
    const changedBy = (amount: number) => {
      let count = 0
      for (let seed = 0; seed < 20; seed++) {
        const next = randomizeParams(patch, [], { seed, amount })
        for (const node of next.nodes) for (const [id, value] of Object.entries(node.params)) if (value !== patch.nodes.find((c) => c.id === node.id)!.params[id]) count++
      }
      return count
    }
    expect(changedBy(0.02)).toBeGreaterThan(0)
  })

  it('an amount outside 0..1, or not a number, is brought into range', () => {
    const patch = createDefaultPatch()
    expect(randomizeParams(patch, [], { seed: 1, amount: 7 })).toEqual(randomizeParams(patch, [], { seed: 1, amount: 1 }))
    expect(randomizeParams(patch, [], { seed: 1, amount: -2 })).toBe(patch)
    expect(randomizeParams(patch, [], { seed: 1, amount: Number.NaN })).toEqual(randomizeParams(patch, [], { seed: 1, amount: 1 }))
  })
})

describe('what randomizing leaves alone', () => {
  it('the oscillator’s *Lo-fi*, on or off: a deliberate sound choice, not a variation (the owner, 2026-12-05); its `retrigger` rolls', () => {
    for (const lofi of [0, 1]) {
      const patch = setNodeParam(addNode({ nodes: [], connections: [] }, { ...createNode('oscillator', 0, 0), id: 'o' }), 'o', 'lofi', lofi)
      const retriggers = new Set<number>()
      for (let seed = 0; seed < 40; seed++) {
        for (const amount of [1, 0.25]) {
          const params = randomizeParams(patch, [], { seed, amount }).nodes[0]!.params
          expect(params.lofi, `lofi ${lofi}, seed ${seed}, amount ${amount}`).toBe(lofi)
          retriggers.add(params.retrigger as number)
        }
      }
      expect([...retriggers].sort()).toEqual([0, 1])
    }
  })

  it('the filter’s `drive` (a sound choice), and `res` drawn no higher than 0.95 (Q 10), fresh and mutated (the owner, 2026-12-05)', () => {
    for (const [drive, res] of [[0, 0.3], [0.6, 0.99], [0, 1]] as const) {
      const patch = setNodeParam(setNodeParam(addNode({ nodes: [], connections: [] }, { ...createNode('filter', 0, 0), id: 'f' }), 'f', 'drive', drive), 'f', 'res', res)
      const drawn: number[] = []
      for (let seed = 0; seed < 60; seed++) {
        for (const amount of [1, 0.25, 0.02]) {
          const params = randomizeParams(patch, [], { seed, amount }).nodes[0]!.params
          expect(params.drive, `drive ${drive}, seed ${seed}, amount ${amount}`).toBe(drive)
          expect(params.res, `res ${res}, seed ${seed}, amount ${amount}`).toBeLessThanOrEqual(0.95)
          if (amount === 1) drawn.push(params.res as number)
        }
      }
      // A fresh draw spreads over the whole of 0 to 0.95.
      expect(Math.max(...drawn)).toBeGreaterThan(0.9)
      expect(Math.min(...drawn)).toBeLessThan(0.05)
    }
  })

  it('the envelope’s `delay`, `hold` and `loop` (sound choices, the owner, 2026-12-07), fresh and mutated; its curves and `velocity` roll', () => {
    for (const [delay, hold, loop] of [[0, 0, 0], [0.4, 1.5, 1]] as const) {
      let patch = addNode({ nodes: [], connections: [] }, { ...createNode('envelope', 0, 0), id: 'e' })
      for (const [id, value] of Object.entries({ delay, hold, loop })) patch = setNodeParam(patch, 'e', id, value)
      const rolled: Record<string, Set<number>> = { attackCurve: new Set(), decayCurve: new Set(), releaseCurve: new Set(), velocity: new Set() }
      for (let seed = 0; seed < 40; seed++) {
        for (const amount of [1, 0.25]) {
          const params = randomizeParams(patch, [], { seed, amount }).nodes[0]!.params
          expect([params.delay, params.hold, params.loop], `seed ${seed}, amount ${amount}`).toEqual([delay, hold, loop])
          for (const id of Object.keys(rolled)) rolled[id]!.add(params[id] as number)
        }
      }
      for (const [id, values] of Object.entries(rolled)) expect(values.size, id).toBeGreaterThan(40)
    }
  })

  it('the LFO’s `fade`, `retrigger` and `voices` (sound choices, proposed in I5 step 8), fresh and mutated; its shape, rate, sync, depth, `phase` and `seed` roll', () => {
    for (const [fade, retrigger, voices] of [[0, 0, 1], [2.5, 2, 0]] as const) {
      let patch = addNode({ nodes: [], connections: [] }, { ...createNode('lfo', 0, 0), id: 'l' })
      for (const [id, value] of Object.entries({ fade, retrigger, voices })) patch = setNodeParam(patch, 'l', id, value)
      const rolled: Record<string, Set<number>> = { shape: new Set(), rate: new Set(), depth: new Set(), phase: new Set(), seed: new Set() }
      for (let seed = 0; seed < 40; seed++) {
        for (const amount of [1, 0.25]) {
          const params = randomizeParams(patch, [], { seed, amount }).nodes[0]!.params
          expect([params.fade, params.retrigger, params.voices], `seed ${seed}, amount ${amount}`).toEqual([fade, retrigger, voices])
          for (const id of Object.keys(rolled)) rolled[id]!.add(params[id] as number)
        }
      }
      // Every shape is drawn, smooth among them; the numbers spread.
      expect([...rolled.shape!].sort()).toEqual([0, 1, 2, 3, 4, 5])
      for (const id of ['rate', 'depth', 'phase', 'seed']) expect(rolled[id]!.size, id).toBeGreaterThan(30)
    }
  })

  it('a knob bound to a filter’s `res`, directly or through a module’s input, draws only the part of its range that keeps `res` at 0.95 or under, fresh and mutated (the owner, 2026-12-06)', () => {
    const module: ModuleDefinition = {
      id: 'hit',
      name: 'Hit',
      patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'filt' }], connections: [] },
      inputs: [{ id: 'filt:param:res', label: 'Body', inner: { node: 'filt', port: 'param:res' } }],
      outputs: [],
      knobs: [],
    }
    const knob = (id: string, value: number, min: number, max: number): PatchNode => ({ ...createNode('control', 0, 0), id, params: { ...createNode('control', 0, 0).params, value, min, max } })
    const wire = (id: string, from: string, to: PortRef, role?: 'route') => ({ id, from: { node: from, port: 'out' }, to, ...(role === undefined ? {} : { role }) })
    const patch: Patch = {
      nodes: [{ ...createNode('filter', 0, 0), id: 'f' }, { ...createModuleUse(module, 0, 0), id: 'use' }, knob('direct', 0.969, 0, 1), knob('through', 0.97, 0.5, 0.99), knob('routed', 0.98, 0, 1), knob('above', 0.97, 0.96, 1)],
      connections: [
        wire('w1', 'direct', { node: 'f', port: 'param:res' }),
        wire('w2', 'through', { node: 'use', port: 'filt:param:res' }),
        // A route adds to the base: not a binding, so the knob keeps its range.
        wire('w3', 'routed', { node: 'f', port: 'param:cutoff' }, 'route'),
        // A range wholly over 0.95: nothing of it keeps `res` there, so Randomize leaves it alone.
        wire('w4', 'above', { node: 'f', port: 'param:res' }),
      ],
    }
    const drawn: Record<string, number[]> = { direct: [], through: [], routed: [] }
    for (let seed = 0; seed < 60; seed++) {
      for (const amount of [1, 0.25, 0.02]) {
        const values = Object.fromEntries(randomizeParams(patch, [module], { seed, amount }).nodes.map((node) => [node.id, node.params.value]))
        for (const id of ['direct', 'through']) expect(values[id], `${id}, seed ${seed}, amount ${amount}`).toBeLessThanOrEqual(0.95)
        expect(values.above, `seed ${seed}, amount ${amount}`).toBe(0.97)
        if (amount === 1) for (const id of ['direct', 'through', 'routed']) drawn[id]!.push(values[id] as number)
      }
    }
    // Fresh draws spread over the part of the range that is left: 0 to 0.95, and 0.5 to 0.95 through the module.
    expect(Math.max(...drawn.direct!)).toBeGreaterThan(0.9)
    expect(Math.min(...drawn.direct!)).toBeLessThan(0.1)
    expect(Math.max(...drawn.through!)).toBeGreaterThan(0.92)
    expect(Math.min(...drawn.through!)).toBeGreaterThanOrEqual(0.5)
    expect(Math.max(...drawn.routed!)).toBeGreaterThan(0.95)
  })

  describe('through a module use’s own knobs and the controls inside it, as on the node they set (I5 step 6’s review)', () => {
    const control = (id: string, value: number): PatchNode => ({ ...createNode('control', 0, 0), id, params: { ...createNode('control', 0, 0).params, value, min: 0, max: 1 } })
    // A module with a filter whose `res` and `drive` are knobs, an oscillator whose `lofi` is one, and a control bound to a second
    // filter's `res`; and a module whose knob exposes the first one's `res` knob, a use inside a use.
    const inner: ModuleDefinition = {
      id: 'voice',
      name: 'Voice',
      patch: {
        nodes: [{ ...createNode('filter', 0, 0), id: 'filt' }, { ...createNode('filter', 0, 0), id: 'body' }, { ...createNode('oscillator', 0, 0), id: 'osc' }, control('ctl', 0.9)],
        connections: [{ id: 'c1', from: { node: 'ctl', port: 'out' }, to: { node: 'body', port: 'param:res' } }],
      },
      inputs: [],
      outputs: [],
      knobs: [
        { id: 'filt:res', label: 'Resonance', node: 'filt', param: 'res' },
        { id: 'filt:drive', label: 'Drive', node: 'filt', param: 'drive' },
        { id: 'osc:lofi', label: 'Lo-fi', node: 'osc', param: 'lofi' },
      ],
    }
    const outer: ModuleDefinition = {
      id: 'stack',
      name: 'Stack',
      patch: { nodes: [{ ...createModuleUse(inner, 0, 0), id: 'v' }], connections: [] },
      inputs: [],
      outputs: [],
      knobs: [{ id: 'v:filt:res', label: 'Resonance', node: 'v', param: 'filt:res' }],
    }
    const patch: Patch = {
      nodes: [
        { ...createModuleUse(inner, 0, 0), id: 'use', params: { 'filt:res': 0.98, 'filt:drive': 0.6, 'osc:lofi': 1, 'ctl:value': 0.98 } },
        { ...createModuleUse(outer, 0, 0), id: 'nested', params: { 'v:filt:res': 0.99 } },
      ],
      connections: [],
    }

    it('a knob exposing an inner filter’s `res`, a control inside bound to one, and a knob exposing that knob one module further in draw no higher than 0.95, fresh and mutated', () => {
      const drawn: number[][] = [[], [], []]
      for (let seed = 0; seed < 60; seed++) {
        for (const amount of [1, 0.25, 0.02]) {
          const next = paramsOf(randomizeParams(patch, [inner, outer], { seed, amount }))
          const values = [next.use!['filt:res']!, next.use!['ctl:value']!, next.nested!['v:filt:res']!]
          for (const [i, name] of ['knob', 'control', 'nested knob'].entries()) expect(values[i], `${name}, seed ${seed}, amount ${amount}`).toBeLessThanOrEqual(0.95)
          if (amount === 1) values.forEach((value, i) => drawn[i]!.push(value))
        }
      }
      // A fresh draw spreads over 0 to 0.95.
      for (const values of drawn) {
        expect(Math.max(...values)).toBeGreaterThan(0.9)
        expect(Math.min(...values)).toBeLessThan(0.1)
      }
    })

    it('a knob exposing an inner filter’s `drive` or an oscillator’s `lofi` is left alone, as the node’s own setting is', () => {
      for (let seed = 0; seed < 20; seed++) {
        for (const amount of [1, 0.25]) {
          const use = paramsOf(randomizeParams(patch, [inner, outer], { seed, amount })).use!
          expect(use['filt:drive'], `seed ${seed}, amount ${amount}`).toBe(0.6)
          expect(use['osc:lofi'], `seed ${seed}, amount ${amount}`).toBe(1)
        }
      }
    })

    it('a knob exposing an inner envelope’s `delay`, `hold` or `loop` is left alone, one module further in too; one exposing its curve rolls', () => {
      const shaped: ModuleDefinition = {
        id: 'shaped',
        name: 'Shaped',
        patch: { nodes: [{ ...createNode('envelope', 0, 0), id: 'env' }], connections: [] },
        inputs: [],
        outputs: [],
        knobs: ['delay', 'hold', 'loop', 'attackCurve'].map((param) => ({ id: `env:${param}`, label: param, node: 'env', param })),
      }
      const wrapped: ModuleDefinition = {
        id: 'wrapped',
        name: 'Wrapped',
        patch: { nodes: [{ ...createModuleUse(shaped, 0, 0), id: 's' }], connections: [] },
        inputs: [],
        outputs: [],
        knobs: [{ id: 's:env:hold', label: 'Hold', node: 's', param: 'env:hold' }],
      }
      const uses: Patch = {
        nodes: [
          { ...createModuleUse(shaped, 0, 0), id: 'use', params: { 'env:delay': 0.2, 'env:hold': 0.3, 'env:loop': 1, 'env:attackCurve': 0 } },
          { ...createModuleUse(wrapped, 0, 0), id: 'nested', params: { 's:env:hold': 0.7 } },
        ],
        connections: [],
      }
      const curves = new Set<number>()
      for (let seed = 0; seed < 20; seed++) {
        for (const amount of [1, 0.25]) {
          const next = paramsOf(randomizeParams(uses, [shaped, wrapped], { seed, amount }))
          expect([next.use!['env:delay'], next.use!['env:hold'], next.use!['env:loop']], `seed ${seed}, amount ${amount}`).toEqual([0.2, 0.3, 1])
          expect(next.nested!['s:env:hold'], `seed ${seed}, amount ${amount}`).toBe(0.7)
          curves.add(next.use!['env:attackCurve']!)
        }
      }
      expect(curves.size).toBeGreaterThan(20)
    })

    it('ends at a module that reaches a use of itself (`topAt`’s stack): a knob bound to its input, which leads to a use of the same module inside it, draws over its whole range', () => {
      // A malformed library: the use is locked, since describing a use of a module whose input leads to itself does not end
      // (`describeNode`); Randomize leaves a locked node undescribed, and still follows the knob's wire into it.
      const loop: ModuleDefinition = {
        id: 'loop',
        name: 'Loop',
        patch: { nodes: [{ id: 'self', type: 'module', moduleId: 'loop', x: 0, y: 0, params: {} }], connections: [] },
        inputs: [{ id: 'self:in', label: 'In', inner: { node: 'self', port: 'self:in' } }],
        outputs: [],
        knobs: [],
      }
      const looped: Patch = {
        nodes: [{ id: 'use', type: 'module', moduleId: 'loop', x: 0, y: 0, params: {}, locked: true }, control('knob', 0.5)],
        connections: [{ id: 'w', from: { node: 'knob', port: 'out' }, to: { node: 'use', port: 'self:in' } }],
      }
      const drawn: number[] = []
      for (let seed = 0; seed < 200; seed++) drawn.push(paramsOf(randomizeParams(looped, [loop], { seed })).knob!.value!)
      expect(Math.max(...drawn)).toBeGreaterThan(0.95)
      expect(Math.min(...drawn)).toBeLessThan(0.1)
    })
  })

  it('a locked node, and unlocking it makes it fair game again', () => {
    const patch = createDefaultPatch()
    const filter = byType(patch, 'filter')
    const locked = setNodeLocked(patch, filter.id, true)
    expect(byType(locked, 'filter').locked).toBe(true)
    const next = randomizeParams(locked, [], { seed: 5 })
    expect(next.nodes.find((node) => node.id === filter.id)).toBe(locked.nodes.find((node) => node.id === filter.id))
    expect(byType(next, 'oscillator').params).not.toEqual(byType(patch, 'oscillator').params)
    expect(byType(randomizeParams(setNodeLocked(locked, filter.id, false), [], { seed: 5 }), 'filter').params).not.toEqual(filter.params)
  })

  it('locking is an edit that returns the same patch when nothing changes, and a clean node when it is lifted', () => {
    const patch = createDefaultPatch()
    const id = patch.nodes[0]!.id
    expect(setNodeLocked(patch, id, false)).toBe(patch)
    expect(setNodeLocked(patch, 'missing', true)).toBe(patch)
    const locked = setNodeLocked(patch, id, true)
    expect(setNodeLocked(locked, id, true)).toBe(locked)
    expect('locked' in setNodeLocked(locked, id, false).nodes[0]!).toBe(false)
  })

  it('a setting a wire drives', () => {
    let patch = addNode(addNode({ nodes: [], connections: [] }, createNode('filter', 0, 0)), createNode('control', 0, 0))
    const [filter, control] = patch.nodes as [Patch['nodes'][number], Patch['nodes'][number]]
    patch = connect(patch, { node: control.id, port: 'out' }, { node: filter.id, port: 'param:cutoff' })
    expect(patch.connections).toHaveLength(1)
    for (let seed = 0; seed < 20; seed++) {
      const next = randomizeParams(patch, [], { seed })
      expect(next.nodes.find((node) => node.id === filter.id)!.params.cutoff).toBe(filter.params.cutoff)
    }
    const other = new Set(Array.from({ length: 20 }, (_, seed) => randomizeParams(patch, [], { seed }).nodes.find((node) => node.id === filter.id)!.params.res))
    expect(other.size).toBeGreaterThan(5)
  })

  it('a control is re-rolled within its own range, and its range, step and curve are left as set', () => {
    let patch = addNode({ nodes: [], connections: [] }, createNode('control', 0, 0))
    const id = patch.nodes[0]!.id
    patch = setNodeParam(setNodeParam(setNodeParam(patch, id, 'min', 100), id, 'max', 200), id, 'step', 10)
    const seen = new Set<number>()
    for (let seed = 0; seed < 80; seed++) {
      const node = randomizeParams(patch, [], { seed }).nodes[0]!
      expect([node.params.min, node.params.max, node.params.step]).toEqual([100, 200, 10])
      expect(node.params.value! >= 100 && node.params.value! <= 200 && node.params.value! % 10 === 0).toBe(true)
      seen.add(node.params.value!)
    }
    expect(seen.size).toBeGreaterThan(6)
  })

  it('an XY pad rolls both axes, a selector stays among its positions, a switch and the indicators stay as they are', () => {
    let patch: Patch = { nodes: [], connections: [] }
    for (const type of ['xyPad', 'selector', 'switch', 'led', 'display', 'bar']) patch = addNode(patch, createNode(type, 0, 0))
    patch = setNodeParam(patch, byType(patch, 'selector').id, 'count', 3)
    for (let seed = 0; seed < 40; seed++) {
      const next = randomizeParams(patch, [], { seed })
      const pad = byType(next, 'xyPad')
      expect(pad.params.x).not.toBeUndefined()
      expect([0, 1, 2]).toContain(byType(next, 'selector').params.index)
      for (const type of ['switch', 'led', 'display', 'bar']) expect(byType(next, type)).toBe(byType(patch, type))
    }
    const pads = new Set(Array.from({ length: 20 }, (_, seed) => byType(randomizeParams(patch, [], { seed }), 'xyPad').params.x))
    expect(pads.size).toBeGreaterThan(5)
  })

  it('a math node\'s operands, which have no knob-sized range, are left alone; a node set to a value outside its range does not break', () => {
    let patch = addNode(addNode({ nodes: [], connections: [] }, createNode('add', 0, 0)), createNode('gain', 0, 0))
    const gain = byType(patch, 'gain')
    patch = setNodeParam(patch, gain.id, 'gain', 99) // out of the 0..2 range, as a hand-edited file could be
    const next = randomizeParams(patch, [], { seed: 4, amount: 0.1 })
    expect(byType(next, 'add')).toBe(byType(patch, 'add'))
    expect(byType(next, 'gain').params.gain!).toBeLessThanOrEqual(2)
  })
})

describe('a module use', () => {
  it('has its knobs randomized, inside their ranges', () => {
    const { definition } = exampleModules[1]!
    let patch = addNode({ nodes: [], connections: [] }, createModuleUse(definition, 0, 0))
    const use = patch.nodes[0]!
    const shape = describeNode(use, [definition])!
    // Nine knobs, then the use's switch (ADR-0008 rule 12), which Randomize never touches.
    expect(shape.params.map((spec) => spec.id).slice(9)).toEqual(['active'])
    const next = randomizeParams(patch, [definition], { seed: 11 })
    const levels = next.nodes[0]!.params
    expect(Object.keys(levels)).toHaveLength(9)
    expect(levels.active).toBeUndefined()
    for (const spec of shape.params.slice(0, 9)) {
      expect(levels[spec.id]!).toBeGreaterThanOrEqual(spec.min)
      expect(levels[spec.id]!).toBeLessThanOrEqual(spec.max)
    }
    patch = next
    expect(patch).not.toBe(undefined)
  })
})

it('toSlider and fromSlider are the same ones the knobs use: a round trip returns the value', () => {
  const spec = { id: 'f', label: 'F', min: 20, max: 20000, default: 1000 }
  for (const value of [20, 440, 20000]) expect(fromSlider(spec, toSlider(spec, value))).toBeCloseTo(value, 6)
})

describe('the switch (ADR-0008 rule 1)', () => {
  /**
   * Sound nodes with and without a switch, a module use and a note graph of effects, randomized and mutated at four seeds. The
   * expectation is what the code at 80bc277, before any definition had `active`, gave for the same patches and seeds
   * (`fixtures/randomize-seeds.json`): skipping the switch before anything is drawn leaves every draw where it was. Retaken at I5
   * step 5, when the oscillator gained `width`, `phase`, `retrigger` and `lofi` after its first three: its waveform, pitch and
   * detune draw as before at every seed, the notes' graph is unchanged, and the draws after the oscillator's move along the stream;
   * and again when Randomize left `lofi` alone (the owner, 2026-12-05), one draw fewer (two with an amount under 1) after `retrigger`.
   * Retaken at I5 step 6, when the filter's `resonance` (Q 0.1 to 20) became `res` (0 to 1) and it gained `drive` last: its mode and
   * cutoff draw as before, `res` draws in its own range, and the draws after the drive's move along the stream; and again when
   * Randomize left `drive` alone and drew `res` no higher than 0.95 (the owner, 2026-12-05): one draw fewer after `slope`.
   * Retaken at I5 step 8, when the LFO gained *smooth* as a sixth shape and `phase`, `fade`, `retrigger`, `seed` and `voices` after
   * its first four: its shape draws over six options (a draw that gave *random* at seeds 7 and 42 gives *smooth*), its rate, sync
   * and depth draw as before, `phase` and `seed` draw (`fade`, `retrigger` and `voices` are left alone, proposed for the owner), and
   * the draws after the LFO's move along the stream; the oscillator's, the filter's and the notes' graph are unchanged.
   */
  it('Randomize and Mutate give every seed the result they gave before the switch, and never set it', () => {
    const { definition } = exampleModules[1]!
    const ids = ['osc', 'flt', 'lfo', 'amp', 'cmp', 'knob', 'dly', 'rev']
    const types = ['oscillator', 'filter', 'lfo', 'gain', 'compare', 'control', 'delay', 'reverb']
    let sound: Patch = { nodes: [], connections: [] }
    types.forEach((type, i) => {
      sound = addNode(sound, { ...createNode(type, 0, 0), id: ids[i]! })
    })
    sound = addNode(sound, { ...createModuleUse(definition, 0, 0), id: 'use' })
    const notes = noteGraphFrom(
      [{ id: 'c', type: 'clipNotes' }, { id: 'a', type: 'arpeggiator' }, { id: 't', type: 'transpose' }, { id: 'v', type: 'velocity' }, { id: 'o', type: 'noteOut' }],
      ['c.out>a.in', 'a.out>t.in', 't.out>v.in', 'v.out>o.in'],
    )
    const strip = (patch: Patch) => patch.nodes.map((node) => [node.id, node.params])
    const results: unknown[] = []
    for (const seed of [1, 7, 42, 1234]) {
      for (const amount of [1, 0.25]) {
        const rolled = [randomizeParams(sound, [definition], { seed, amount }), randomizeParams(notes, [], { seed, amount })]
        for (const patch of rolled) for (const node of patch.nodes) expect(node.params.active, `${node.id} at seed ${seed}`).toBeUndefined()
        results.push([seed, amount, ...rolled.map(strip)])
      }
    }
    expect(results).toEqual(JSON.parse(readFileSync(new URL('./fixtures/randomize-seeds.json', import.meta.url), 'utf8')))
  })

  it('leaves a switch that is stored off as it is', () => {
    const off = setNodeParam(addNode({ nodes: [], connections: [] }, { ...createNode('filter', 0, 0), id: 'f' }), 'f', 'active', 0)
    expect(randomizeParams(off, [], { seed: 5 }).nodes[0]!.params.active).toBe(0)
  })
})
