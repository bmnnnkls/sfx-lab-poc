import { afterAll, describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { probeOf } from '../probe'
import { createRng } from '../random'
import { nodeDefinitions } from '../registry'
import type { NodeDefinition, ParamSpec } from '../types'

/*
 * Block mode at the node (ADR-0005's Tests bullet): every node that declares `blockMode`, rendered one frame per block with
 * `ctx.hop` the block's frames, gives the last frame of the same node rendered in full, within 1e-6, over 2000 blocks whose
 * parameters move at every block edge (and its latches are pressed now and then), at blocks of 128, 100, 7 and of mixed
 * lengths. An input that carries neither gate nor trigger gets the full render's signal, and the block-mode node its last
 * frame, as the executor hands it; a gate or trigger input stays unwired, since a wire there keeps a node at full rate (the
 * envelope's steps through attack, decay and release, which only a gate reaches, are checked with the gate held per block).
 * The executor's side (when a node renders one frame, and what it is handed) is `instrument/block-mode.test.ts`.
 */

const RATE = 48000
const BLOCKS = 2000
const LENGTHS: ReadonlyArray<readonly [string, readonly number[]]> = [
  ['128', [128]],
  ['100', [100]],
  ['7', [7]],
  ['mixed', [128, 100, 7, 1, 64, 33, 128, 2, 127]],
]

const blockModeTypes = nodeDefinitions.filter((definition) => definition.blockMode === true)

/** A parameter's next value: mostly anywhere in its range (a narrower one for the ±100000 operands), sometimes the same again, sometimes past an end. */
const nextValue = (spec: ParamSpec, previous: number, draw: () => number): number => {
  const roll = draw()
  if (roll < 0.1) return previous
  if (spec.options !== undefined) return Math.floor(draw() * spec.options.length)
  const wide = spec.max - spec.min > 1000
  const min = wide ? -8 : spec.min
  const max = wide ? 8 : spec.max
  if (roll < 0.14) return draw() < 0.5 ? spec.min - 1 : spec.max + 1
  const value = min + draw() * (max - min)
  return spec.step !== undefined && spec.step >= 1 ? Math.round(value) : value
}

/** The tempos a block may have: the LFO's beat sync reads it. */
const TEMPOS = [60, 97, 120, 174]

const gateOrTrigger = (definition: NodeDefinition, port: number) => {
  const carries = definition.inputs[port]?.carries
  return carries === 'gate' || carries === 'trigger'
}

/** The largest difference between the block-mode frame and the full render's last frame, over every output and block. */
const largestDifference = (definition: NodeDefinition, lengths: readonly number[]): number => {
  const draw = createRng(0x5eed + definition.type.length).next
  const full = probeOf(definition, RATE, 1)
  const block = probeOf(definition, RATE, 1)
  const samples = new SampleBank()
  const values = definition.params.map((spec) => spec.default)
  const inputs = definition.inputs.map((_, port) => (gateOrTrigger(definition, port) ? null : new Float32Array(MAX_BLOCK_FRAMES)))
  const lastInputs = inputs.map((input) => (input === null ? null : new Float32Array(1)))
  const fullOutputs = definition.outputs.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const blockOutputs = definition.outputs.map(() => new Float32Array(1))
  let largest = 0
  for (let b = 0; b < BLOCKS; b++) {
    const frames = lengths[b % lengths.length] as number
    definition.params.forEach((spec, index) => {
      if (spec.structural === true) return
      let value: number
      if (spec.latch !== undefined) {
        // A press or a reseed now and then: the latch counts it at the block's start, at either rate.
        if (draw() > 0.08) return
        value = spec.latch === 'rise' ? ((values[index] as number) >= 0.5 ? 0 : 1) : Math.floor(draw() * 4)
      } else value = nextValue(spec, values[index] as number, draw)
      values[index] = value
      full.set(spec.id, value)
      block.set(spec.id, value)
    })
    inputs.forEach((input, port) => {
      if (input === null) return
      for (let i = 0; i < frames; i++) input[i] = draw() * 4 - 2
      ;(lastInputs[port] as Float32Array)[0] = input[frames - 1] as number
    })
    const tempo = TEMPOS[Math.floor(draw() * TEMPOS.length)] as number
    full.process({ frames, sampleRate: RATE, samples, tempo }, inputs, fullOutputs)
    block.process({ frames: 1, hop: frames, sampleRate: RATE, samples, tempo }, lastInputs, blockOutputs)
    for (let o = 0; o < fullOutputs.length; o++) {
      const a = (fullOutputs[o] as Float32Array)[frames - 1] as number
      const z = (blockOutputs[o] as Float32Array)[0] as number
      const difference = Number.isNaN(a) && Number.isNaN(z) ? 0 : Math.abs(a - z)
      largest = Math.max(largest, Number.isNaN(difference) ? Infinity : difference)
    }
  }
  return largest
}

const table: string[] = []
afterAll(() => {
  if (process.env.BLOCK_MODE_TABLE) console.log(`Largest difference, block mode against the full render's last frame:\n${table.join('\n')}`)
})

describe('block mode at the node', () => {
  it('is declared by the modulators, the controls and the pure math rules, and not by a rule that keeps state from its input', () => {
    const types = blockModeTypes.map((definition) => definition.type)
    for (const type of ['lfo', 'envelope', 'perlin', 'random', 'control', 'xyPad', 'switch', 'selector', 'add', 'multiply', 'mapRange']) expect(types).toContain(type)
    // The plan's decision 6: one frame can't stand for the frames such a rule skipped.
    for (const type of ['smooth', 'controlDelay', 'sampleHold', 'schmitt', 'edge', 'flipFlop', 'counter', 'divider', 'clock']) expect(types).not.toContain(type)
  })

  it('only the pure math rules have an input that carries neither gate nor trigger (the executor hands such a node its moving parameters at their last frame, exact only without state)', () => {
    const withSignalInputs = blockModeTypes
      .filter((definition) => definition.inputs.some((port) => port.carries !== 'gate' && port.carries !== 'trigger'))
      .map((definition) => definition.type)
      .sort()
    // A new type here must keep no state, or the executor's rule for a wired node in block mode (`executor.ts`) is wrong for it.
    expect(withSignalInputs).toEqual(
      [
        'abs', 'add', 'clamp', 'compare', 'dbToGain', 'divide', 'gainToDb', 'hzToMidi', 'hzToMs', 'invert', 'mapRange', 'max',
        'midiToHz', 'min', 'mix', 'msToHz', 'multiply', 'quantize', 'ratioToSemitones', 'semitonesToRatio', 'subtract',
      ].sort(),
    )
  })

  it('the envelope takes every step of the frames it stands for, through attack, decay, sustain and release, with a gate held per block', () => {
    // The engine never renders a gated envelope in block mode (a wired gate keeps it at full rate); this holds the gate constant
    // through each block, so the full render's last frame is what one frame standing for the block must give.
    const definition = nodeDefinitions.find((candidate) => candidate.type === 'envelope') as NodeDefinition
    const samples = new SampleBank()
    for (const [name, lengths] of LENGTHS) {
      const full = probeOf(definition, 44100)
      const block = probeOf(definition, 44100)
      for (const probe of [full, block]) {
        probe.set('attack', 0.004)
        probe.set('decay', 0.01)
        probe.set('sustain', 0.4)
        probe.set('release', 0.006)
      }
      const draw = createRng(3).next
      const gate = new Float32Array(MAX_BLOCK_FRAMES)
      const lastGate = new Float32Array(1)
      const out = new Float32Array(MAX_BLOCK_FRAMES)
      const lastOut = new Float32Array(1)
      const stages = new Set<string>()
      let held = 0
      let largest = 0
      let before = 0
      for (let b = 0; b < BLOCKS; b++) {
        const frames = lengths[b % lengths.length] as number
        // About every 1280 frames, so short blocks reach the sustain too.
        if (draw() < frames / 1280) held = 1 - held
        gate.fill(held)
        lastGate[0] = held
        full.process({ frames, sampleRate: 44100, samples, tempo: 120 }, [gate], [out])
        block.process({ frames: 1, hop: frames, sampleRate: 44100, samples, tempo: 120 }, [lastGate], [lastOut])
        const after = out[frames - 1] as number
        stages.add(held === 1 ? (after === Math.fround(0.4) ? 'holding' : after > before ? 'rising' : 'decaying') : after > 0 ? 'releasing' : 'idle')
        before = after
        largest = Math.max(largest, Math.abs(after - (lastOut[0] as number)))
      }
      table.push(`${'envelope (gated)'.padEnd(12)} ${name.padStart(5)}  ${largest}`)
      expect(largest, name).toBe(0)
      expect([...stages].sort(), name).toEqual(['decaying', 'holding', 'idle', 'releasing', 'rising'])
    }
  })

  for (const definition of blockModeTypes) {
    for (const [name, lengths] of LENGTHS) {
      it(`${definition.type}: one frame for the block is the full render's last frame within 1e-6, ${BLOCKS} blocks of ${name} frames`, () => {
        const largest = largestDifference(definition, lengths)
        table.push(`${definition.type.padEnd(12)} ${name.padStart(5)}  ${largest}`)
        expect(largest).toBeLessThanOrEqual(1e-6)
      })
    }
  }
})
