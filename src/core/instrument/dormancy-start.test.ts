import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, type DspNode } from '../dsp'
import { type ModuleDefinition, type Patch, flattenScopes, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { dormancyOf } from './dormancy'
import type { RunningNode, RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { REASON_DORMANT } from './suspend'
import { SWITCH_WAKE, firstBlock, haltSwitch, resumeSwitch } from './switch'

/*
 * A voice's start from silence (I4b step 6, ADR-0008 rules 1, 4, 6 and 10; `suspend.ts`'s `startFromSilence`): one path puts back what a
 * start must, whatever the copy did since it last started. So a second start before any block is rendered leaves every node as one start
 * does, and a voice that starts after an install starts as it does with none, bit for bit.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()

const instrumentOf = (patch: Patch, voices = 1): Instrument => new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount())
/** An install of `patch` over `instrument` as the engine makes one: built over the running graph, then adopted. */
const reinstall = (instrument: Instrument, patch: Patch, voices = 1): Instrument => {
  const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
  const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, instrument.running()).finish()
  const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
  next.adopt(instrument, build)
  return next
}
const renderOf = (instrument: Instrument, blocks: number, before?: (block: number) => void): Float32Array => {
  const out = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(b)
    out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return out
}
/** Renders until no voice sounds; how many blocks that took. */
const untilIdle = (instrument: Instrument): number => {
  let blocks = 0
  for (; blocks < 4000 && instrument.activeVoiceCount > 0; blocks++) instrument.render(BLOCK)
  return blocks
}
const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const copiesOf = (instrument: Instrument): RunningStage[] => instrument.running().copies.map((stages) => stages[0] as RunningStage)
const stateOf = (stage: RunningStage, id: string): string =>
  dormancyOf(
    stage,
    stage.nodes.findIndex((node) => node.id === id),
  )
/** How often node `id` was reset, over every copy of the voice stage (the instances are kept through an install). */
const resetsOf = (instrument: Instrument, id: string): (() => number) => {
  let resets = 0
  for (const copy of copiesOf(instrument)) {
    for (const run of (copy.byId.get(id)?.runs ?? []) as DspNode[]) {
      const reset = run.reset.bind(run)
      run.reset = (): void => {
        resets++
        reset()
      }
    }
  }
  return () => resets
}

/** A voice: a saw into a resonant filter `x` into a gain `g`, an amp under an envelope. */
const voice = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'x', type: 'filter', params: { cutoff: 1200, resonance: 12 } },
      { id: 'g', type: 'gain', params: { gain: 0.1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 } },
      { id: 'amp', type: 'gain' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'x.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
  )

/** What the filter was at its voice's last end: dormant (its reader off), switched off, or running. */
type Part = 'dormant' | 'off' | 'ran'
/** One note with the filter left as `part` says when the voice ends, then the reader or the switch back on while nothing sounds. */
const lastNote = (instrument: Instrument, part: Part): void => {
  instrument.noteOn(45, 0.8)
  renderOf(instrument, 5)
  if (part === 'dormant') instrument.setParam('g', ACTIVE_PARAM, 0)
  if (part === 'off') instrument.setParam('x', ACTIVE_PARAM, 0)
  renderOf(instrument, 6)
  if (part === 'dormant') expect(stateOf(copiesOf(instrument)[instrument.voiceNotes()[0]!.slot]!, 'x')).toBe('dormant')
  instrument.noteOff(45)
  untilIdle(instrument)
  instrument.setParam('g', ACTIVE_PARAM, 1)
  instrument.setParam('x', ACTIVE_PARAM, 1)
}

describe('a voice started twice before its first render', () => {
  for (const part of ['dormant', 'off', 'ran'] as const) {
    it(`two note-ons at one frame on a mono voice, its filter ${part} at its last end: every node as one start leaves it, the resets and the render`, () => {
      const run = (twice: boolean): { out: Float32Array; resets: number } => {
        const instrument = instrumentOf(voice())
        instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds' } })
        const resets = resetsOf(instrument, 'x')
        lastNote(instrument, part)
        const before = resets()
        if (twice) instrument.noteOn(45, 0.8)
        instrument.noteOn(45, 0.8)
        return { out: renderOf(instrument, 40), resets: resets() - before }
      }
      const [one, two] = [run(false), run(true)]
      expect(one.out.some((value) => value !== 0)).toBe(true)
      // Dormant at the last end, it is reset by the start (rule 4), and switched off, by the switch's first read (rule 6: any absence
      // counts): once, however often the voice starts before it renders.
      expect(one.resets).toBe(part === 'ran' ? 0 : 1)
      expect(two.resets).toBe(one.resets)
      expect(sameBits(two.out, one.out)).toBe(true)
    })

    it(`a chord that steals a voice that never rendered, its filter ${part} at its last end: reset in place and started again, the note sounds as a new voice's, bit for bit`, () => {
      // One voice: the first key of the chord starts it from silence, the second takes it before a block is rendered (`steal`: reset
      // in its own place, then started). The reset makes every node a new voice's, the oscillator too; the second start must leave
      // them so, whatever the first one woke, reset or counted.
      const instrument = instrumentOf(voice())
      lastNote(instrument, part)
      instrument.noteOn(40, 0.8)
      instrument.noteOn(45, 0.8)
      const out = renderOf(instrument, 40)
      expect(instrument.voiceNotes().map((note) => `${note.pitch} in ${note.slot}: ${stateOf(copiesOf(instrument)[note.slot]!, 'x')}`)).toEqual(['45 in 0: running'])
      const fresh = instrumentOf(voice())
      fresh.noteOn(45, 0.8)
      expect(out.some((value) => value !== 0)).toBe(true)
      expect(sameBits(out, renderOf(fresh, 40))).toBe(true)
    })
  }
})

describe('a voice that starts from silence after an install starts as with no install', () => {
  /** `first` renders up to where nothing sounds; then the install (or none), and `second` renders the notes compared. */
  const bothWays = (patch: () => Patch, voices: number, first: (instrument: Instrument) => void, second: (instrument: Instrument) => Float32Array, builtWith = voices): { plain: Float32Array; installed: Float32Array } => {
    const run = (installs: boolean): Float32Array => {
      let instrument = instrumentOf(patch(), installs ? builtWith : voices)
      first(instrument)
      expect(instrument.activeVoiceCount).toBe(0)
      if (installs) instrument = reinstall(instrument, patch(), voices)
      return second(instrument)
    }
    return { plain: run(false), installed: run(true) }
  }
  const expectSame = ({ plain, installed }: { plain: Float32Array; installed: Float32Array }): void => {
    expect(plain.some((value) => value !== 0)).toBe(true)
    expect(sameBits(installed, plain)).toBe(true)
  }

  it('an idle copy with a silent count running: the count starts again at the note, not at the last note\'s clock (a filter that still counts when its voice ends stops its tail after the next note\'s start, with an install as with none)', () => {
    // A quiet oscillator, stored off, into a resonant filter whose tail (0.88 s) outlasts its voice: switched on for the first note and
    // off again, the filter is fed and counts its tail from there, and the voice ends (its ring under −80 dBFS for 50 ms) while it still
    // counts. (Never fed since its reset, a part waits out no tail: it stops in the voice's second block, whatever count it had.)
    const patch = (): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0, [ACTIVE_PARAM]: 0 } },
          { id: 'amp', type: 'gain', params: { gain: 0.003 } },
          { id: 'd', type: 'filter', params: { cutoff: 40, resonance: 12 } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'amp.out>d.in', 'd.out>out.in'],
      )
    const first = (instrument: Instrument): void => {
      instrument.setParam('osc', ACTIVE_PARAM, 1)
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 30)
      instrument.setParam('osc', ACTIVE_PARAM, 0)
      instrument.noteOff(57)
      untilIdle(instrument)
      expect(stateOf(copiesOf(instrument)[0]!, 'd')).toBe('running')
    }
    // Where the filter stops in the next note: its tail from the note's second block (in the first every part runs, the gain before it
    // too, so its input is silent from the second), with an install as with none; not in its second block, as a count kept from the
    // last note would end (the idle voice's clock stood still).
    const dormantAt: number[] = []
    bothWays(patch, 1, first, (instrument) => {
      instrument.noteOn(57, 0.8)
      let found = -1
      const out = renderOf(instrument, 450, (b) => {
        if (found < 0 && b > 0 && stateOf(copiesOf(instrument)[0]!, 'd') === 'dormant') found = b - 1
      })
      dormantAt.push(found)
      return out
    })
    expect(dormantAt[0]).toBeGreaterThan(300)
    expect(dormantAt[1]).toBe(dormantAt[0])
    // And what is heard: the oscillator on before the note's block 8, while the filter must still be running to take it in.
    expectSame(
      bothWays(patch, 1, first, (instrument) => {
        instrument.noteOn(57, 0.8)
        return renderOf(instrument, 60, (b) => {
          if (b === 8) instrument.setParam('osc', ACTIVE_PARAM, 1)
        })
      }),
    )
  })

  for (const part of ['dormant', 'off', 'ran'] as const) {
    it(`an idle copy whose filter was ${part} at its last end`, () => {
      expectSame(
        bothWays(
          voice,
          1,
          (instrument) => lastNote(instrument, part),
          (instrument) => {
            instrument.noteOn(45, 0.8)
            return renderOf(instrument, 40)
          },
        ),
      )
    })
  }

  it('an idle copy with a wake fade in flight when its voice ended: the fade is gone at the next note either way', () => {
    // The reader back on two blocks before the voice's last: the filter's wake fade is one block in when the copy stops rendering.
    const ending = (instrument: Instrument, stop: number): number => {
      instrument.noteOn(45, 0.8)
      renderOf(instrument, 5)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 6)
      instrument.noteOff(45)
      let blocks = 0
      for (; blocks < 4000 && instrument.activeVoiceCount > 0; blocks++) {
        if (blocks === stop) instrument.setParam('g', ACTIVE_PARAM, 1)
        instrument.render(BLOCK)
      }
      return blocks
    }
    const length = ending(instrumentOf(voice()), -1)
    expect(length).toBeGreaterThan(3)
    expectSame(
      bothWays(
        voice,
        1,
        (instrument) => {
          expect(ending(instrument, length - 2)).toBe(length)
          const x = copiesOf(instrument)[0]!.byId.get('x')!
          // In flight: the switch's state says so.
          expect(x.switch!.state[SWITCH_WAKE]).toBeGreaterThan(0)
        },
        (instrument) => {
          instrument.noteOn(45, 0.8)
          return renderOf(instrument, 40)
        },
      ),
    )
  })

  it('a wake fade in flight when the voice ended is gone from the node at the start, not only unused: an install in the middle of the next note, which reads every switch, finds none to go on with', () => {
    const ending = (instrument: Instrument, stop: number): number => {
      instrument.noteOn(45, 0.8)
      renderOf(instrument, 5)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 6)
      instrument.noteOff(45)
      let blocks = 0
      for (; blocks < 4000 && instrument.activeVoiceCount > 0; blocks++) {
        if (blocks === stop) instrument.setParam('g', ACTIVE_PARAM, 1)
        instrument.render(BLOCK)
      }
      return blocks
    }
    const length = ending(instrumentOf(voice()), -1)
    const note = (installs: boolean): Float32Array => {
      let instrument = instrumentOf(voice())
      ending(instrument, length - 2)
      expect(copiesOf(instrument)[0]!.byId.get('x')!.switch!.state[SWITCH_WAKE]).toBeGreaterThan(0)
      instrument.noteOn(45, 0.8)
      expect(copiesOf(instrument)[0]!.byId.get('x')!.switch!.state[SWITCH_WAKE]).toBe(0)
      const head = renderOf(instrument, 5)
      if (installs) {
        // A switch set since the copy's last full read: the install reads every switch of the copy, and their wake fades.
        instrument.setParam('g', ACTIVE_PARAM, 1)
        instrument = reinstall(instrument, voice())
      }
      return Float32Array.of(...head, ...renderOf(instrument, 20))
    }
    const [plain, installed] = [note(false), note(true)]
    expect(plain.some((value) => value !== 0)).toBe(true)
    expect(sameBits(installed, plain)).toBe(true)
  })

  it('a copy that never played, beside one that did: both voices of the next chord', () => {
    expectSame(
      bothWays(
        voice,
        2,
        (instrument) => lastNote(instrument, 'dormant'),
        (instrument) => {
          instrument.noteOn(45, 0.8)
          instrument.noteOn(52, 0.8)
          return renderOf(instrument, 40)
        },
      ),
    )
  })

  it('a copy the install built (the voice count raised from one to two): as an instrument that had two voices from the start', () => {
    expectSame(
      bothWays(
        voice,
        2,
        (instrument) => lastNote(instrument, 'dormant'),
        (instrument) => {
          instrument.noteOn(45, 0.8)
          instrument.noteOn(52, 0.8)
          return renderOf(instrument, 40)
        },
        1,
      ),
    )
  })
})

describe('the one wake in a first block', () => {
  it('makes no wake fade while its stage has rendered nothing since it started from silence, whoever calls it; one frame rendered, it makes one', () => {
    // The wake called as any path calls it, on a delay stopped by dormancy: the clock alone tells it the block is a first block.
    const fx = new FxGraph(
      compileGraphPlan(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>out.in']), { sampleRate: RATE }, 1, 2),
      RATE,
      SAMPLES,
      120,
      createNonFiniteCount(),
    )
    const stage = fx.running().stage
    const node = stage.byId.get('d')!
    const sw = node.switch!
    expect(firstBlock(stage.clock)).toBe(true)
    haltSwitch(node, sw, REASON_DORMANT, stage.clock, false)
    resumeSwitch(node, sw, stage.clock)
    expect(sw.state[SWITCH_WAKE]).toBe(0)
    fx.process([new Float32Array(BLOCK)], BLOCK)
    expect(firstBlock(stage.clock)).toBe(false)
    haltSwitch(node, sw, REASON_DORMANT, stage.clock, false)
    resumeSwitch(node, sw, stage.clock)
    expect(sw.state[SWITCH_WAKE]).toBe(sw.total)
    // A voice's copy: in its first block from its start to its first frame, each time it starts from silence.
    const instrument = instrumentOf(voice())
    const copy = copiesOf(instrument)[0]!
    instrument.noteOn(45, 0.8)
    expect(firstBlock(copy.clock)).toBe(true)
    instrument.render(BLOCK)
    expect(firstBlock(copy.clock)).toBe(false)
    instrument.noteOff(45)
    untilIdle(instrument)
    expect(firstBlock(copy.clock)).toBe(false)
    instrument.noteOn(45, 0.8)
    expect(firstBlock(copy.clock)).toBe(true)
  })
})

describe('an install between a note-on and the voice\'s first block', () => {
  it('that makes a node heard, on an instrument that has rendered nothing: the note is a new instrument\'s of the new patch, bit for bit (the review\'s 0.853 apart, the filter under a wake fade)', () => {
    const nodes: Parameters<typeof noteGraphFrom>[0] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'x', type: 'filter', params: { cutoff: 1200, resonance: 12 } }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }]
    const unheard = (): Patch => noteGraphFrom(nodes, ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'osc.out>g.in', 'g.out>out.in'])
    const heard = (): Patch => noteGraphFrom(nodes, ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'osc.out>g.in', 'x.out>g.in', 'g.out>out.in'])
    let instrument = instrumentOf(unheard())
    instrument.noteOn(57, 0.8)
    instrument = reinstall(instrument, heard())
    const x = copiesOf(instrument)[0]!.byId.get('x')!
    expect(x.switch!.state[SWITCH_WAKE]).toBe(0)
    const fresh = instrumentOf(heard())
    fresh.noteOn(57, 0.8)
    const out = renderOf(fresh, 8)
    expect(out.some((value) => value !== 0)).toBe(true)
    expect(sameBits(renderOf(instrument, 8), out)).toBe(true)
  })

  it('a node the plan does not hear keeps that through a start: heard by an install in the middle of the note, it wakes as from dormancy, its input in over the wake fade', () => {
    const nodes: Parameters<typeof noteGraphFrom>[0] = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'x', type: 'filter', params: { cutoff: 1200, resonance: 12 } }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }]
    const unheard = (): Patch => noteGraphFrom(nodes, ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'osc.out>g.in', 'g.out>out.in'])
    const heard = (): Patch => noteGraphFrom(nodes, ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'osc.out>g.in', 'x.out>g.in', 'g.out>out.in'])
    let instrument = instrumentOf(unheard())
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 10)
    instrument.noteOff(57)
    untilIdle(instrument)
    // An install while nothing sounds, so the next start has the copy's nodes to put back; the filter is still not heard.
    instrument = reinstall(instrument, unheard())
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 6)
    expect(stateOf(copiesOf(instrument)[0]!, 'x')).toBe('unheard')
    instrument = reinstall(instrument, heard())
    const x = copiesOf(instrument)[0]!.byId.get('x')!
    expect(x.switch!.state[SWITCH_WAKE]).toBe(x.switch!.total)
    renderOf(instrument, 3)
    expect(x.switch!.state[SWITCH_WAKE]).toBe(0)
  })

  it('built before the note-on and adopted after it: the copy is in its first block at the adopt as the running one is, and starts as with no install', () => {
    const run = (installs: boolean): Float32Array => {
      let instrument = instrumentOf(voice())
      lastNote(instrument, 'dormant')
      if (!installs) {
        instrument.noteOn(45, 0.8)
        return renderOf(instrument, 40)
      }
      const plan = compileInstrumentPlan(voice(), { sampleRate: RATE })
      const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
      instrument.noteOn(45, 0.8)
      const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
      next.adopt(instrument, build)
      instrument = next
      return renderOf(instrument, 40)
    }
    const [plain, installed] = [run(false), run(true)]
    expect(plain.some((value) => value !== 0)).toBe(true)
    expect(sameBits(installed, plain)).toBe(true)
  })
})

describe('a first block has no fade and carries no dormancy from before the start: every reason at the voice\'s last block, every way the first block wakes the node', () => {
  /*
   * The node under test `x` sits in a use `u`, read by a gain `g`, behind it an amp under an envelope that ends the voice. Its source
   * is an envelope too, so every source starts alike at a note and the reused voice can be compared with a new instrument's, bit for
   * bit. At the voice's last block `x` does not take its turn for one reason or two: dormant (`g` off), inside an off use (`u` off),
   * off by its own switch, not heard by the plan (no wire from the use to `g`). While nothing sounds every switch is set back on; what
   * wakes `x` in the next note's first block follows from the reasons (the start itself, the use read on, its own switch read on), or
   * is an install between the note-on and the first block: one that changes nothing, one that removes the use, one that makes `x`
   * heard. The note is then a new instrument's of the patch that ends up installed, and no node is left with a wake fade.
   */
  type Kind = 'filter' | 'envelope' | 'gain'
  type Reason = 'dormant' | 'gated' | 'off' | 'unheard'
  type Install = 'none' | 'same' | 'no use' | 'heard' | 'heard, no use'
  const moduleOf = (kind: Kind): ModuleDefinition => ({
    id: 'held',
    name: 'Held',
    patch: noteGraphFrom([kind === 'filter' ? { id: 'x', type: 'filter', params: { cutoff: 1200, resonance: 12 } } : kind === 'envelope' ? { id: 'x', type: 'envelope', params: { attack: 0.01, decay: 0.05, sustain: 0.6, release: 0.02 } } : { id: 'x', type: 'gain', params: { gain: 0.5 } }], []),
    inputs: [{ id: 'in', label: 'In', inner: { node: 'x', port: kind === 'envelope' ? 'gate' : 'in' } }],
    outputs: [{ id: 'out', label: 'Out', inner: { node: 'x', port: 'out' } }],
    knobs: [],
  })
  /** The patch with its use flattened; `heard` false leaves the use's output unwired. */
  const scopedOf = (kind: Kind, heard: boolean): ReturnType<typeof flattenScopes> => {
    const flat = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'src', type: 'envelope', params: { attack: 0, decay: 0.08, sustain: 0.3, release: 0.02 } },
        { id: 'g', type: 'gain' },
        { id: 'life', type: 'envelope', params: { attack: 0, decay: 0.01, sustain: 1, release: 0.02 } },
        { id: 'amp', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.gate>src.gate', 'g.out>amp.in', 'note.gate>life.gate', 'life.out>amp.cv', 'amp.out>out.in'],
    )
    const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Patch['connections'][number] => ({ id, from: { node: from, port: fromPort }, to: { node: to, port: toPort } })
    return flattenScopes(
      {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'held', x: 0, y: 0, params: {} }],
        connections: [...flat.connections, kind === 'envelope' ? wire('u-in', 'note', 'gate', 'u', 'in') : wire('u-in', 'src', 'out', 'u', 'in'), ...(heard ? [wire('u-out', 'u', 'out', 'g', 'in')] : [])],
      },
      [moduleOf(kind)],
    )
  }
  const planOf = (kind: Kind, heard: boolean, use: boolean): ReturnType<typeof compileInstrumentPlan> => {
    const scoped = scopedOf(kind, heard)
    return compileInstrumentPlan(scoped.patch, use ? { sampleRate: RATE, scopes: scoped.scopes } : { sampleRate: RATE })
  }
  const made = (plan: ReturnType<typeof compileInstrumentPlan>): Instrument => new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
  const installed = (instrument: Instrument, plan: ReturnType<typeof compileInstrumentPlan>): Instrument => {
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    return next
  }
  const NOTE = 24
  /** No node of the voice's copy is under a wake fade, or waits with one. */
  const fades = (instrument: Instrument): string[] => {
    const copy = copiesOf(instrument)[0]!
    return copy.nodes.flatMap((node: RunningNode, n) => ((node.switch !== null && (node.switch.state[SWITCH_WAKE] as number) !== 0) || ((copy.reasons[n] ?? 0) & 64) !== 0 ? [node.id] : []))
  }

  const histories: Array<readonly Reason[]> = [['dormant'], ['gated'], ['off'], ['unheard'], ['dormant', 'gated'], ['dormant', 'off'], ['dormant', 'unheard'], ['gated', 'off'], ['unheard', 'gated'], ['unheard', 'off']]
  for (const kind of ['filter', 'envelope', 'gain'] as const) {
    for (const reasons of histories) {
      const unheard = reasons.includes('unheard')
      for (const install of (unheard ? ['heard', 'heard, no use'] : ['none', 'same', 'no use']) as Install[]) {
        it(`${kind}: ${reasons.join(' then ')} at the voice's last block; ${install === 'none' ? 'no install' : `an install before the first block (${install})`}`, () => {
          // Not heard from the start, or (after dormancy) from an install while the note sounds.
          let instrument = made(planOf(kind, !(unheard && reasons[0] === 'unheard'), true))
          instrument.noteOn(57, 0.8)
          renderOf(instrument, 10)
          const apply = (reason: Reason): void => {
            if (reason === 'dormant') instrument.setParam('g', ACTIVE_PARAM, 0)
            if (reason === 'gated') instrument.setParam('u', ACTIVE_PARAM, 0)
            if (reason === 'off') instrument.setParam('u/x', ACTIVE_PARAM, 0)
            if (reason === 'unheard' && reasons[0] !== 'unheard') instrument = installed(instrument, planOf(kind, false, true))
          }
          for (const reason of reasons) {
            if (reason === 'unheard' && reasons[0] === 'unheard') continue
            apply(reason)
            renderOf(instrument, 8)
          }
          if (reasons[0] === 'dormant') expect(reasons.length === 1 ? stateOf(copiesOf(instrument)[0]!, 'u/x') : 'dormant').toBe('dormant')
          instrument.noteOff(57)
          expect(untilIdle(instrument)).toBeLessThan(60)
          // Every switch back on while nothing sounds.
          for (const id of ['g', 'u', 'u/x']) instrument.setParam(id, ACTIVE_PARAM, 1)
          instrument.noteOn(57, 0.8)
          const use = install === 'none' || install === 'same' || install === 'heard'
          if (install !== 'none') instrument = installed(instrument, planOf(kind, true, use))
          const reused = renderOf(instrument, NOTE)
          expect(fades(instrument)).toEqual([])
          const fresh = made(planOf(kind, true, use))
          fresh.noteOn(57, 0.8)
          const out = renderOf(fresh, NOTE)
          expect(out.some((value) => value !== 0)).toBe(true)
          expect(sameBits(reused.subarray(0, BLOCK), out.subarray(0, BLOCK)), 'the first block').toBe(true)
          expect(sameBits(reused, out), 'the note').toBe(true)
        })
      }
    }
  }

  it('an install built before the note-on and adopted after it, which makes the filter heard: the copy takes the running copy\'s start with its clock, and the note is a new instrument\'s', () => {
    let instrument = made(planOf('filter', false, true))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 10)
    instrument.noteOff(57)
    untilIdle(instrument)
    const plan = planOf('filter', true, true)
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    instrument.noteOn(57, 0.8)
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    instrument = next
    const reused = renderOf(instrument, NOTE)
    expect(fades(instrument)).toEqual([])
    const fresh = made(planOf('filter', true, true))
    fresh.noteOn(57, 0.8)
    const out = renderOf(fresh, NOTE)
    expect(out.some((value) => value !== 0)).toBe(true)
    expect(sameBits(reused, out)).toBe(true)
  })

  it('a use that comes on in the middle of the next note: the start consumed the dormancy of the node inside it, so the use wakes it by its own rule, with no wake fade, and the note is the one a node that was never dormant gives', () => {
    // The use off when the voice ends, with the filter dormant before that (its reader off first) or not. The reader back on while
    // nothing sounds, the use still off; then the use on before the note's block 8.
    const note = (dormantFirst: boolean, unheardFirst = false): { out: Float32Array; atStart: number } => {
      let instrument = made(planOf('filter', !unheardFirst, true))
      const resets = resetsOf(instrument, 'u/x')
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 10)
      if (dormantFirst) {
        instrument.setParam('g', ACTIVE_PARAM, 0)
        renderOf(instrument, 8)
        expect(stateOf(copiesOf(instrument)[0]!, 'u/x')).toBe('dormant')
      }
      instrument.setParam('u', ACTIVE_PARAM, 0)
      renderOf(instrument, 8)
      instrument.noteOff(57)
      untilIdle(instrument)
      // Not heard by the plan through the last note: heard by an install while nothing sounds.
      if (unheardFirst) instrument = installed(instrument, planOf('filter', true, true))
      instrument.setParam('g', ACTIVE_PARAM, 1)
      const before = resets()
      instrument.noteOn(57, 0.8)
      const atStart = resets() - before
      const out = renderOf(instrument, NOTE, (b) => {
        if (b === 4) expect(fades(instrument)).toEqual([])
        if (b === 8) instrument.setParam('u', ACTIVE_PARAM, 1)
        if (b === 10 || b === 12) expect(fades(instrument)).toEqual([])
      })
      return { out, atStart }
    }
    const [dormant, plain, unheard] = [note(true), note(false), note(false, true)]
    // Dormant when the copy last rendered, it is reset by the start though its use still keeps it from its turn; never dormant, not.
    expect(dormant.atStart).toBe(1)
    expect(plain.atStart).toBe(0)
    expect(dormant.out.subarray(12 * BLOCK).some((value) => value !== 0)).toBe(true)
    expect(sameBits(dormant.out, plain.out)).toBe(true)
    // Not heard by the last plan, inside the off use, and heard by the plan installed since: that mark is consumed too.
    expect(sameBits(unheard.out, plain.out)).toBe(true)
  })
})

describe('any absence counts in a first block, whatever wakes the node', () => {
  /** A voice: a saw into a use `u` of a comb `d` that rings for seconds (feedback 0.995), an amp under a short envelope. */
  const ringing = (): Instrument => {
    const comb: ModuleDefinition = {
      id: 'ring',
      name: 'Ring',
      patch: noteGraphFrom([{ id: 'd', type: 'comb', params: { feedback: 0.995, damping: 0, mix: 1 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'd', port: 'out' } }],
      knobs: [],
    }
    const flat = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.005 } }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const scoped = flattenScopes(
      {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'ring', x: 0, y: 0, params: {} }],
        connections: [...flat.connections, { id: 'u-in', from: { node: 'osc', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'amp', port: 'in' } }],
      },
      [comb],
    )
    return new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
  }
  /** The comb stopped by `stop` four blocks before the note's end, well inside its tail; `stop` back on and the oscillator off at the next note: its peak, and the comb's resets at that start and in its first block. */
  const nextNote = (stop: 'u' | 'u/d'): { peak: number; resets: number; ended: number } => {
    const instrument = ringing()
    const resets = resetsOf(instrument, 'u/d')
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 40)
    instrument.setParam(stop, ACTIVE_PARAM, 0)
    renderOf(instrument, 4)
    instrument.noteOff(57)
    const ended = untilIdle(instrument)
    instrument.setParam(stop, ACTIVE_PARAM, 1)
    // The oscillator off: what the note carries is only what the comb held.
    instrument.setParam('osc', ACTIVE_PARAM, 0)
    const before = resets()
    instrument.noteOn(57, 0.8)
    instrument.render(BLOCK)
    const atStart = resets() - before
    const peak = renderOf(instrument, 40).reduce((most, value) => Math.max(most, Math.abs(value)), 0)
    return { peak, resets: atStart, ended }
  }

  it('a use read on in a voice\'s first block resets what is inside it that declares a tail: the note carries nothing of the last one, however soon the voice ended (the review\'s comb: a stale ring of 21.97 at HEAD)', () => {
    const { peak, resets, ended } = nextNote('u')
    // The voice ended a few blocks after the use stopped the comb: the idle copy's clock stands there, seconds inside the comb's tail.
    expect(ended).toBeLessThan(40)
    expect(resets).toBe(1)
    expect(peak).toBe(0)
  })

  it('a node\'s own switch read on in a voice\'s first block does the same: the two agree', () => {
    const { peak, resets, ended } = nextNote('u/d')
    expect(ended).toBeLessThan(40)
    expect(resets).toBe(1)
    expect(peak).toBe(0)
  })
})

describe('a node with no switch carries no dormancy past a start', () => {
  /*
   * A clamp (no `active`, so no switch: what it keeps is in its byte alone) inside a use, its `max` wired from a slow envelope. A wake
   * from dormancy starts its wired parameter from its source's frame 0 (`DOZED`); a wake from its use alone lets it go on from the
   * value it held. So a mark left on it past a start is heard when its use comes on in the middle of the note.
   */
  const clamped = (heard: boolean): ReturnType<typeof compileInstrumentPlan> => {
    const module: ModuleDefinition = {
      id: 'held',
      name: 'Held',
      patch: noteGraphFrom([{ id: 'x', type: 'clamp', params: { min: 0, max: 1 } }], []),
      inputs: [
        { id: 'in', label: 'In', inner: { node: 'x', port: 'in' } },
        { id: 'mx', label: 'Max', inner: { node: 'x', port: 'param:max' } },
      ],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'x', port: 'out' } }],
      knobs: [],
    }
    const flat = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'src', type: 'envelope', params: { attack: 0, decay: 0.08, sustain: 0.9, release: 0.02 } },
        { id: 'slow', type: 'envelope', params: { attack: 0.3, decay: 0.01, sustain: 1, release: 0.5 } },
        { id: 'g', type: 'gain' },
        { id: 'life', type: 'envelope', params: { attack: 0, decay: 0.01, sustain: 1, release: 0.02 } },
        { id: 'amp', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.gate>src.gate', 'note.gate>slow.gate', 'g.out>amp.in', 'note.gate>life.gate', 'life.out>amp.cv', 'amp.out>out.in'],
    )
    const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Patch['connections'][number] => ({ id, from: { node: from, port: fromPort }, to: { node: to, port: toPort } })
    const scoped = flattenScopes(
      {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'held', x: 0, y: 0, params: {} }],
        connections: [...flat.connections, wire('a', 'src', 'out', 'u', 'in'), wire('b', 'slow', 'out', 'u', 'mx'), ...(heard ? [wire('c', 'u', 'out', 'g', 'in')] : [])],
      },
      [module],
    )
    return compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
  }
  const made = (plan: ReturnType<typeof compileInstrumentPlan>): Instrument => new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
  const installed = (instrument: Instrument, plan: ReturnType<typeof compileInstrumentPlan>): Instrument => {
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    return next
  }

  it('dormant, then its use off, the voice idle, a start, the use on in the middle of the note: the start consumed the mark, and the note is the one of a node that was never dormant, bit for bit', () => {
    const note = (dormantFirst: boolean): Float32Array => {
      const instrument = made(clamped(true))
      expect(copiesOf(instrument)[0]!.byId.get('u/x')!.switch).toBeNull()
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 10)
      if (dormantFirst) {
        instrument.setParam('g', ACTIVE_PARAM, 0)
        renderOf(instrument, 8)
        expect(stateOf(copiesOf(instrument)[0]!, 'u/x')).toBe('dormant')
      }
      instrument.setParam('u', ACTIVE_PARAM, 0)
      renderOf(instrument, 8)
      instrument.noteOff(57)
      untilIdle(instrument)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      instrument.noteOn(57, 0.8)
      return renderOf(instrument, 24, (b) => {
        if (b === 8) instrument.setParam('u', ACTIVE_PARAM, 1)
      })
    }
    const [dormant, plain] = [note(true), note(false)]
    expect(plain.subarray(12 * BLOCK).some((value) => value !== 0)).toBe(true)
    expect(sameBits(dormant, plain)).toBe(true)
  })

  it('not heard by its plan through a start, then heard by an install in the middle of the note: the note is the one with no start in between, bit for bit', () => {
    // The install that hears it comes before the note's block 8, while the slow envelope is still far from the value the clamp holds.
    // (Its byte is the copy's: the install derives the new copy's from the new plan and carries nothing for a node with no switch.)
    const note = (startBetween: boolean): Float32Array => {
      let instrument = made(clamped(false))
      if (startBetween) {
        instrument.noteOn(57, 0.8)
        renderOf(instrument, 10)
        instrument.noteOff(57)
        untilIdle(instrument)
        // An install while nothing sounds, so the next start has the copy's nodes to put back.
        instrument = installed(instrument, clamped(false))
      }
      instrument.noteOn(57, 0.8)
      const head = renderOf(instrument, 8)
      expect(stateOf(copiesOf(instrument)[0]!, 'u/x')).toBe('unheard')
      instrument = installed(instrument, clamped(true))
      return Float32Array.of(...head, ...renderOf(instrument, 16))
    }
    const [between, plain] = [note(true), note(false)]
    expect(plain.subarray(8 * BLOCK).some((value) => value !== 0)).toBe(true)
    expect(sameBits(between, plain)).toBe(true)
  })
})
