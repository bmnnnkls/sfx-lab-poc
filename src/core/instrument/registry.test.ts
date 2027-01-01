import { describe, expect, it } from 'vitest'
import { type NodeDefinition, type PortMeaning, type PortSpec, drawnInputs, nodeDefinitions, paramSockets } from '../dsp'
import { CONTROL_PORTS } from '../patch'

/**
 * ADR-0003's rules for ports, checked over the registry: the order of the inputs, the fixed names, and a declared meaning on every port.
 */
const registry: readonly NodeDefinition[] = nodeDefinitions

const MEANINGS: readonly PortMeaning[] = ['audio', 'pitch', 'bipolar', 'unipolar', 'gate', 'trigger', 'phase', 'value']

/** ADR-0003 "Port order and names", rule 1: audio, `pitch`, `gate` and `trigger`, the dedicated audio-rate inputs, sidechains. */
const inputRank = (port: PortSpec): number => {
  if (port.id === 'sidechain') return 4
  if (['pm', 'fm', 'sync'].includes(port.id)) return 3
  if (port.carries === 'gate' || port.carries === 'trigger') return 2
  return port.carries === 'pitch' ? 1 : 0
}

/** Rule 3: a port with one of these names carries this meaning. */
const FIXED_NAMES: Readonly<Record<string, PortMeaning>> = {
  pitch: 'pitch',
  gate: 'gate',
  trigger: 'trigger',
  velocity: 'unipolar',
  pressure: 'unipolar',
}

type Rule = 'main output is out' | 'fixed name keeps its meaning' | 'input order'

/**
 * Every port that breaks a rule. Saved files address ports by id (`PatchConnection.to.port`), so renaming one is a file-format
 * change: the four renames of I1 came with the v16 bump, and I3b step 5 took the oscillator's `pitch` input out (its pitch is a
 * parameter, ADR-0003). The entry left is by design: ADR-0003 "Pitch" makes the Note node's sounding pitch its first output. A
 * test fails when an entry stops being a violation or a violation has no entry, so the table only shrinks.
 */
const EXCEPTIONS: ReadonlyArray<{ readonly node: string; readonly port: string; readonly rule: Rule; readonly why: string }> = [
  {
    node: 'note',
    port: 'pitch',
    rule: 'main output is out',
    why: 'The Note node has no `out`: its outputs are the facts of the voice (ADR-0007 rule 6), the sounding pitch first (ADR-0003 "Pitch").',
  },
]

const violations = (definition: NodeDefinition): Array<{ node: string; port: string; rule: Rule }> => {
  const found: Array<{ node: string; port: string; rule: Rule }> = []
  const add = (port: PortSpec, rule: Rule) => found.push({ node: definition.type, port: port.id, rule })
  const first = definition.outputs[0]
  if (first && first.id !== 'out') add(first, 'main output is out')
  for (const port of [...definition.inputs, ...definition.outputs]) {
    const meaning = FIXED_NAMES[port.id]
    if (meaning !== undefined && port.carries !== meaning) add(port, 'fixed name keeps its meaning')
  }
  definition.inputs.forEach((port, index) => {
    const before = definition.inputs[index - 1]
    if (before && inputRank(before) > inputRank(port)) add(port, 'input order')
  })
  return found
}

describe('the registry’s ports follow ADR-0003', () => {
  it('has a definition for every node type, in the registry’s order', () => {
    expect(registry.map((definition) => definition.type)).toEqual(nodeDefinitions.map((definition) => definition.type))
  })

  it('breaks the rules of order and names only where the table of exceptions says so', () => {
    const found = registry.flatMap(violations).map(({ node, port, rule }) => `${node}.${port}: ${rule}`)
    const listed = EXCEPTIONS.map(({ node, port, rule }) => `${node}.${port}: ${rule}`)
    expect(found.sort()).toEqual(listed.sort())
    for (const exception of EXCEPTIONS) expect(exception.why.length, `${exception.node}.${exception.port}`).toBeGreaterThan(20)
  })

  it('draws the inputs in that order too, a main-input parameter’s socket (`ParamSpec.mainInput`, a pitch) in its input’s place and every other socket after', () => {
    for (const definition of registry) {
      const drawn = drawnInputs(definition, (port) => port, (socket) => socket)
      const own = drawn.filter((port) => !port.id.startsWith('param:') || definition.params.find((spec) => `param:${spec.id}` === port.id)?.mainInput === true)
      own.forEach((port, index) => {
        const before = own[index - 1]
        if (before) expect(inputRank(before) <= inputRank(port), `${definition.type}: ${before.id} before ${port.id}`).toBe(true)
      })
      // The other sockets come after every input of the node's own.
      const firstSocket = drawn.findIndex((port) => !own.includes(port))
      if (firstSocket >= 0) expect(drawn.slice(firstSocket).every((port) => !own.includes(port)), definition.type).toBe(true)
    }
    expect(registry.find((definition) => definition.type === 'oscillator')!.params.find((spec) => spec.id === 'pitch')?.mainInput).toBe(true)
  })

  it('puts the inputs in ADR-0003’s order: audio, pitch, gate and trigger, pm / fm / sync, sidechain', () => {
    // The ranks are tested on a definition built to break them, so the check above cannot pass by finding nothing.
    const port = (id: string, carries: PortMeaning): PortSpec => ({ id, label: id, kind: 'audio', carries })
    const wrong = { ...registry[0]!, type: 'wrong', inputs: [port('gate', 'gate'), port('in', 'audio')], outputs: [port('x', 'audio')] }
    expect(violations(wrong).map(({ port: id, rule }) => `${id}: ${rule}`)).toEqual(['x: main output is out', 'in: input order'])
    expect(registry.find((definition) => definition.type === 'compressor')?.inputs.map((input) => input.id)).toEqual(['in', 'sidechain'])
  })

  it('has unique port ids in each node, sockets included, and a socket only for a parameter the node has', () => {
    for (const definition of registry) {
      const sockets = paramSockets(definition)
      const ids = [...definition.inputs, ...sockets, ...definition.outputs.map((port) => ({ ...port, id: `out:${port.id}` }))].map((port) => port.id)
      expect(new Set(ids).size, definition.type).toBe(ids.length)
      for (const socket of sockets) {
        expect(socket.id, definition.type).toBe(`param:${socket.param}`)
        expect(definition.params.some((spec) => spec.id === socket.param), `${definition.type}.${socket.id}`).toBe(true)
      }
    }
  })
})

describe('the registry’s ports declare what they carry', () => {
  const ports = registry.flatMap((definition) => [...definition.inputs, ...definition.outputs].map((port) => ({ definition, port })))

  it('gives every port a transport and a known meaning', () => {
    for (const { definition, port } of ports) {
      expect(['audio', 'notes'], `${definition.type}.${port.id} kind`).toContain(port.kind)
      expect(MEANINGS, `${definition.type}.${port.id} carries`).toContain(port.carries)
    }
  })

  it('names every port the patcher draws as a control (`CONTROL_PORTS`): it exists, is one channel wide and declares its meaning', () => {
    for (const [type, ids] of Object.entries(CONTROL_PORTS)) {
      const definition = registry.find((candidate) => candidate.type === type)
      expect(definition, type).toBeDefined()
      for (const id of ids) {
        const port = [...definition!.inputs, ...definition!.outputs].find((candidate) => candidate.id === id)
        expect(port, `${type}.${id}`).toBeDefined()
        expect(port?.channels, `${type}.${id} channels`).toBe(1)
        expect(port?.carries, `${type}.${id}`).not.toBe('audio')
      }
    }
  })

  it('keeps `audio` for sound: no port of a control, math, logic or indicator node carries it', () => {
    for (const { definition, port } of ports.filter(({ definition }) => definition.global === true)) {
      expect(port.carries, `${definition.type}.${port.id}`).not.toBe('audio')
    }
  })

  it('names audio inputs `in`, `in2`… or `sidechain`', () => {
    for (const { definition, port } of ports.filter(({ definition, port }) => definition.inputs.includes(port) && port.carries === 'audio')) {
      expect(port.id, definition.type).toMatch(/^(in\d*|sidechain)$/)
    }
  })

  it('declares the meanings the ADR gives to the voice, the modulators and the gates', () => {
    const carries = (type: string, port: string) =>
      [...registry.find((definition) => definition.type === type)!.inputs, ...registry.find((definition) => definition.type === type)!.outputs].find(
        (candidate) => candidate.id === port,
      )?.carries
    expect(carries('note', 'gate')).toBe('gate')
    expect(carries('note', 'velocity')).toBe('unipolar')
    expect(carries('note', 'pressure')).toBe('unipolar')
    expect(carries('note', 'bend')).toBe('bipolar')
    expect(carries('envelope', 'gate')).toBe('gate')
    expect(carries('envelope', 'out')).toBe('unipolar')
    expect(carries('lfo', 'out')).toBe('bipolar')
    expect(carries('lfo', 'uni')).toBe('unipolar')
    expect(carries('perlin', 'out')).toBe('bipolar')
    expect(carries('perlin', 'uni')).toBe('unipolar')
    expect(carries('geiger', 'trigger')).toBe('trigger')
    expect(carries('flipFlop', 'reset')).toBe('trigger')
    expect(carries('midiToHz', 'note')).toBe('pitch')
    expect(carries('hzToMidi', 'out')).toBe('pitch')
    expect(carries('oscillator', 'out')).toBe('audio')
    expect(carries('pan', 'out')).toBe('audio')
  })

  it('declares `value` for the outputs of the control nodes, whatever their range', () => {
    // ADR-0003: a control’s output is `unipolar` for 0..1, `bipolar` for −1..1, else `value`. That depends on the node’s own
    // range, which a static definition cannot state, so it declares `value`; where meanings are used (I2’s routes, the patcher)
    // the instance’s meaning is derived from its range.
    const outputs = (type: string) => registry.find((definition) => definition.type === type)!.outputs
    for (const type of ['control', 'xyPad', 'switch', 'selector']) {
      for (const port of outputs(type)) expect(port.carries, `${type}.${port.id}`).toBe('value')
    }
  })

  it('gives each generated socket the meaning of its parameter: `pitch` for a MIDI note, `value` for the rest', () => {
    const sockets = registry.flatMap((definition) => paramSockets(definition).map((socket) => ({ definition, socket })))
    expect(sockets.length).toBeGreaterThan(100)
    for (const { definition, socket } of sockets) {
      const spec = definition.params.find((candidate) => candidate.id === socket.param)!
      expect(socket.kind, `${definition.type}.${socket.id}`).toBe('audio')
      expect(socket.carries, `${definition.type}.${socket.id}`).toBe(spec.format === 'midiNote' ? 'pitch' : 'value')
    }
    expect(sockets.filter(({ socket }) => socket.carries === 'pitch').map(({ definition, socket }) => `${definition.type}.${socket.id}`)).toEqual(['oscillator.param:pitch', 'sampler.param:pitch', 'sampler.param:root', 'comb.param:pitch'])
  })
})
