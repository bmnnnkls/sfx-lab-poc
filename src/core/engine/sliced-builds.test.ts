import { describe, expect, it, vi } from 'vitest'
import { type NodeDefinition, nodeDefinitions } from '../dsp'
import { compileInstrumentPlan, createNonFiniteCount, instrumentBuild, instrumentFromPatch } from '../instrument'
import { type Patch, type PatchNode, createDefaultFxGraph, createDefaultMasterGraph, createDefaultNoteGraph, createSamplerPatch, noteGraphFrom } from '../patch'
import { type VoiceSettings, createClip, createNote, defaultVoiceSettings } from '../project'
import { SampleBank } from '../sample'
import { flagshipPatch } from '../../../tests/harness/patches'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { BUILD_UNITS_PER_BLOCK } from './graph-builds'
import { PatchForm } from './patch-form'

/*
 * Builds in slices (ADR-0010 rule 2, I4a step 2): with a budget a structural command builds its graph beside the running one, a slice a
 * block, and installs it at the edge of the block where it is ready (by identity since step 3: the notes go on; after the duck when
 * the edit is heard). Until then the running graph plays on bit for bit, and the sets made meanwhile reach it at once and the new graph
 * from its first block. The engines here compile the patch form (`PatchForm`); the plans are the same as the worklet's.
 */

const RATE = 48000
const BLOCK = 128

const tone = (waveform: number, extra: readonly PatchNode[] = []): Patch => {
  const patch = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform } },
      { id: 'env', type: 'envelope', params: { attack: 0.001, decay: 0.1, sustain: 0.8, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.3 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )
  return { ...patch, nodes: [...patch.nodes, ...extra] }
}
/** An LFO wired to nothing: a plan of one more node, which sounds the same. */
const LOOSE: PatchNode = { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }

const addInstrument = (patch: Patch, voices: VoiceSettings = defaultVoiceSettings(4), trackId = 't', noteGraph: Patch = createDefaultNoteGraph()): EngineCommand => ({
  type: 'track/add', kind: 'instrument', trackId, patch, noteGraph, fx: createDefaultFxGraph(), clips: [], volume: 1, voices,
})
const noteOn = (noteId: string, pitch: number, trackId = 't'): EngineCommand => ({ type: 'track/noteOn', trackId, note: { sourceId: 'keys', channel: 0, noteId }, pitch, velocity: 1 })

/** One block of both channels, copied. */
const block = (engine: Engine): Float32Array => {
  const left = new Float32Array(BLOCK)
  const right = new Float32Array(BLOCK)
  engine.render(left, right)
  const out = new Float32Array(2 * BLOCK)
  out.set(left)
  out.set(right, BLOCK)
  return out
}

/** Bit for bit: the same 32 bits in every frame (`toEqual` would take −0 for 0). */
const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Int32Array(a.buffer, a.byteOffset, a.length)
  const y = new Int32Array(b.buffer, b.byteOffset, b.length)
  return x.length === y.length && x.every((bits, i) => bits === y[i])
}

const loud = (samples: Float32Array): boolean => samples.some((value) => Math.abs(value) > 1e-3)

/** An engine with `commands` applied with no budget (built at once), then the budget set. */
const engineWith = (commands: readonly EngineCommand[], budget: number | null): Engine => {
  const engine = new Engine(RATE)
  for (const command of commands) engine.apply(command)
  engine.setBuildBudget(budget)
  return engine
}

/**
 * Renders `a` (with a budget) and `c` (without) block by block for `blocks` blocks, `steps[i]` applied before block `i` (to both, or
 * to one), and `atInstall` applied to `c` just before the block at whose edge `a`'s install began: installed there, or, when its
 * edit is heard, ducked from there and installed after the duck, which `c`'s build, made at once, does in step. Expects every block
 * bit for bit and returns the block of the install (−1 for none). `afterInstall` goes to both before the block after it.
 */
const lockstep = (
  a: Engine,
  c: Engine,
  blocks: number,
  steps: Readonly<Record<number, { both?: readonly EngineCommand[]; a?: readonly EngineCommand[]; c?: readonly EngineCommand[] }>>,
  atInstall: readonly EngineCommand[],
  /** To both, before the block after the install. */
  afterInstall: readonly EngineCommand[] = [],
): number => {
  let installed = -1
  let begun = -1
  for (let i = 0; i < blocks; i++) {
    if (installed >= 0 && installed === i - 1) {
      for (const command of afterInstall) {
        a.apply(command)
        c.apply(command)
      }
    }
    const step = steps[i]
    for (const command of step?.both ?? []) {
      a.apply(command)
      c.apply(command)
    }
    for (const command of step?.a ?? []) a.apply(command)
    for (const command of step?.c ?? []) c.apply(command)
    const heardA = block(a)
    if (a.building.lastInstallsBegun > 0) {
      expect(begun).toBe(-1)
      begun = i
      for (const command of atInstall) c.apply(command)
    }
    if (a.building.lastInstalls > 0) {
      expect(installed).toBe(-1)
      installed = i
    }
    const heardC = block(c)
    expect(sameBits(heardA, heardC), `block ${i}`).toBe(true)
  }
  return installed
}

describe('a budget of work per block', () => {
  it('places at most the budget a block, and builds the flagship at 32 × 4 in the blocks its units divide into, the same in two runs', () => {
    const voices: VoiceSettings = { ...defaultVoiceSettings(32), unison: { ...defaultVoiceSettings().unison, lanes: 4 } }
    const plan = compileInstrumentPlan(flagshipPatch(), { sampleRate: RATE, voiceWidth: 2 })
    // The build's steps over the running instrument, one a call at a budget of 1, and the blocks they pack into at the worklet's
    // budget, in order. Its edit is heard, so the install waits for the duck: alone, two blocks after the last of the others before
    // it. Since I4a's step 4 that is once the first voice is built (none sounds), and the other voices are built after it, from the
    // block of the install on (`steps` past the install).
    const running = instrumentFromPatch(tone(1), RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
    const probe = instrumentBuild(plan, RATE, voices, new SampleBank(), undefined, running.running())
    expect(probe.identity && probe.ducks).toBe(true)
    const steps: number[] = []
    while (!probe.ready) steps.push(probe.advance(1, true))
    const install = steps.length - 1
    while (!probe.finished) steps.push(probe.advance(1, true))
    expect(Math.max(...steps)).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
    const packed: number[] = []
    const pack = (units: number): void => {
      if (packed.length > 0 && (packed.at(-1) as number) + units <= BUILD_UNITS_PER_BLOCK) packed[packed.length - 1] = (packed.at(-1) as number) + units
      else packed.push(units)
    }
    for (const units of steps.slice(0, install)) pack(units)
    packed.push(0, steps[install] as number)
    for (const units of steps.slice(install + 1)) pack(units)
    const run = (): number[] => {
      const engine = engineWith([addInstrument(tone(1), voices)], BUILD_UNITS_PER_BLOCK)
      engine.apply({ type: 'track/setPatch', trackId: 't', patch: flagshipPatch() })
      const placed: number[] = []
      let installs = 0
      for (let i = 0; i < 1000 && engine.building.count > 0; i++) {
        block(engine)
        placed.push(engine.building.lastUnits)
        installs += engine.building.lastInstalls
      }
      expect(engine.building.count).toBe(0)
      expect(installs).toBe(1)
      return placed
    }
    const first = run()
    expect(Math.max(...first)).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
    expect(first.reduce((sum, n) => sum + n, 0)).toBe(probe.total)
    expect(first).toEqual(packed)
    expect(first.length).toBeLessThanOrEqual(Math.ceil(probe.total / BUILD_UNITS_PER_BLOCK) + 3)
    expect(run()).toEqual(first)
  })

  it('installs within a bounded number of blocks while more targets are set every block than its replay plays', () => {
    const voices: VoiceSettings = { ...defaultVoiceSettings(32), unison: { ...defaultVoiceSettings().unison, lanes: 4 } }
    const engine = engineWith([addInstrument(flagshipPatch(), voices)], BUILD_UNITS_PER_BLOCK)
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: { ...flagshipPatch(), nodes: [...flagshipPatch().nodes, LOOSE] } })
    // Twenty targets a block: every numeric parameter of the oscillators, the filter and the envelopes, a new value each time.
    const targets = flagshipPatch().nodes.flatMap((node) => ['detune', 'cutoff', 'resonance', 'attack', 'decay', 'sustain', 'release'].map((paramId) => [node.id, paramId] as const)).slice(0, 20)
    let blocks = 0
    while (engine.building.count > 0 && blocks < 3000) {
      targets.forEach(([nodeId, paramId], k) => engine.apply({ type: 'track/setParam', trackId: 't', graph: 'patch', nodeId, paramId, value: ((blocks + k) % 10) / 10 }))
      block(engine)
      blocks++
    }
    expect(engine.building.count).toBe(0)
    expect(blocks).toBeLessThan(100)
  })

  it('takes one slice a quantum, when a loop’s end splits it in two blocks too', () => {
    const engine = engineWith([addInstrument(tone(1))], BUILD_UNITS_PER_BLOCK)
    // 120 BPM at 48 kHz: 0.0123 beats is 295 frames, so the loop's end splits a 128-frame quantum every third or so.
    engine.apply({ type: 'arrangement/setLoop', loop: { from: 0, to: 0.0123 } })
    engine.apply({ type: 'arrangement/play', fromBeat: 0 })
    engine.apply({ type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(32) })
    expect(engine.building.count).toBe(1)
    for (let i = 0; i < 200 && engine.building.count > 0; i++) {
      const before = engine.building.steps
      block(engine)
      expect(engine.building.steps - before).toBe(1)
      expect(engine.building.lastUnits).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
    }
    expect(engine.building.count).toBe(0)
  })

  it('takes one slice per 128 frames of output, whatever the renders’ length', () => {
    for (const size of [97, 200, 37]) {
      const engine = engineWith([addInstrument(tone(1))], BUILD_UNITS_PER_BLOCK)
      const before = engine.building.steps
      let frames = 0
      for (let i = 0; i < 64; i++) {
        engine.render(new Float32Array(size), new Float32Array(size))
        frames += size
        // One slice at the first block, and one a 128 frames of output after it: never two inside one 128.
        const steps = engine.building.steps - before
        expect(steps, `${size} × ${i + 1}`).toBeGreaterThanOrEqual(Math.floor(frames / BLOCK))
        expect(steps, `${size} × ${i + 1}`).toBeLessThanOrEqual(1 + Math.floor(frames / BLOCK))
      }
    }
  })

  it('builds at once with no budget, as every command always has: inside the command, before the next block', () => {
    const engine = engineWith([addInstrument(tone(1))], null)
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: tone(2, [LOOSE]) })
    expect(engine.building.count).toBe(0)
    block(engine)
    expect(engine.building.lastUnits).toBe(0)
  })
})

describe('while a build is pending', () => {
  it('the running instrument plays on bit for bit, a note-on included, until the new one is installed, and its notes go on there', () => {
    const setup = [addInstrument(tone(1)), noteOn('held', 60)]
    // Two units a block: the install comes once the sounding voices are built (I4a step 4), and this one's are a few blocks of it.
    const a = engineWith(setup, 2)
    const b = engineWith(setup, 2)
    for (let i = 0; i < 4; i++) expect(sameBits(block(a), block(b))).toBe(true)
    a.apply({ type: 'track/setPatch', trackId: 't', patch: tone(2, [LOOSE]) })
    expect(a.building.count).toBe(1)
    let pending = 0
    for (let i = 0; i < 100; i++) {
      if (i === 2) {
        a.apply(noteOn('second', 67))
        b.apply(noteOn('second', 67))
      }
      const heardA = block(a)
      const heardB = block(b)
      if (a.building.lastInstalls > 0) {
        // The new instrument from this block on, its oscillators on another waveform: what it plays is not the old one's.
        expect(sameBits(heardA, heardB)).toBe(false)
        break
      }
      expect(sameBits(heardA, heardB), `pending block ${i}`).toBe(true)
      pending++
    }
    // The sounding voices' copies of a voice stage of six nodes, the automation and the install: more than a few blocks' 2 units.
    expect(pending).toBeGreaterThan(3)
    // The other voices are built after the install (I4a step 4).
    expect(a.building.count).toBe(1)
    // The notes went on through the install (ADR-0010 rule 3; until I4a's step 3 the install ended them, and this was silent).
    expect(loud(block(a))).toBe(true)
    while (a.building.count > 0) block(a)
    a.apply(noteOn('later', 60))
    expect(loud(block(a))).toBe(true)
  })

  it('the track’s notes go on through the install: an arpeggiator holding a chord plays on', () => {
    const arp = noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'arp', type: 'arpeggiator', params: { gate: 0.5 } }, { id: 'out', type: 'noteOut' }], ['in.out>arp.in', 'arp.out>out.in'])
    const setup = [addInstrument(tone(1), defaultVoiceSettings(4), 't', arp), noteOn('c', 60), noteOn('e', 64), noteOn('g', 67)]
    const a = engineWith(setup, 8)
    const c = engineWith(setup, null)
    for (let i = 0; i < 200; i++) expect(sameBits(block(a), block(c))).toBe(true)
    const edit: EngineCommand = { type: 'track/setPatch', trackId: 't', patch: tone(2, [LOOSE]) }
    const installed = lockstep(a, c, 400, { 0: { a: [edit] } }, [edit])
    // Installed once the sounding voice is built (I4a step 4), its other voices after.
    expect(installed).toBeGreaterThan(0)
    // Until I4a's step 3 the install ended the chord, and nothing sounded after it: now the arpeggiator plays on.
    let sounding = 0
    for (let i = 0; i < 200; i++) if (loud(block(a))) sounding++
    expect(sounding).toBeGreaterThan(50)
  })

  it('is, with the sets made during it, the same as building at once at its install’s edge with those sets after: a knob and a sample', () => {
    const sampleA = { id: 'a'.repeat(64), sampleRate: RATE, channels: [new Float32Array(RATE).fill(0.5)] }
    const sampleB = { id: 'b'.repeat(64), sampleRate: RATE, channels: [new Float32Array(RATE).fill(-0.25)] }
    const patch = createSamplerPatch(sampleA.id)
    const sampler = patch.nodes.find((node) => node.type === 'sampler')!.id
    const gain = patch.nodes.find((node) => node.type === 'gain')!.id
    const edited: Patch = { ...patch, nodes: [...patch.nodes, LOOSE] }
    const setup: EngineCommand[] = [{ type: 'sample/add', sample: sampleA }, { type: 'sample/add', sample: sampleB }, addInstrument(patch), noteOn('one', 60)]
    // Two units a block: the install, once the sounding voice is built (I4a step 4), comes after the sets.
    const a = engineWith(setup, 2)
    const c = engineWith(setup, null)
    const knob: EngineCommand = { type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: gain, paramId: 'gain', value: 0.2 }
    const sample: EngineCommand = { type: 'track/setSample', trackId: 't', nodeId: sampler, sampleId: sampleB.id }
    const installed = lockstep(
      a,
      c,
      40,
      {
        1: { a: [{ type: 'track/setPatch', trackId: 't', patch: edited }] },
        // Heard on the running graph at once: both engines take them.
        2: { both: [knob] },
        3: { both: [sample, noteOn('two', 64)] },
      },
      // C builds at the edge, then takes the sets made during A's build, before the new graph's first block. Its plan names the
      // sample it plays by then, B, as the app's would: a plan naming A would switch it to A under a dip (ADR-0010 rule 3).
      [{ type: 'track/setPatch', trackId: 't', patch: { ...edited, nodes: edited.nodes.map((node) => (node.id === sampler ? { ...node, sampleId: sampleB.id } : node)) } }, knob, sample],
    )
    expect(installed).toBeGreaterThan(3)
    // And the new graph does play them: a note on it is sample B's, at the knob's level, not what its plan holds.
    const unset = engineWith(setup, null)
    unset.apply({ type: 'track/setPatch', trackId: 't', patch: edited })
    a.apply(noteOn('three', 60))
    unset.apply(noteOn('three', 60))
    const heard = block(a)
    expect(sameBits(heard, block(unset))).toBe(false)
    expect(heard.slice(32, BLOCK).every((value) => value < 0)).toBe(true)
  })

  it('a second edit replaces it: only the latest plan is installed, as built at once at that edge', () => {
    const setup = [addInstrument(tone(1)), noteOn('held', 60)]
    const a = engineWith(setup, 8)
    const c = engineWith(setup, null)
    let installs = 0
    const second = tone(0, [LOOSE, { ...LOOSE, id: 'loose2' }])
    const installed = lockstep(
      a,
      c,
      40,
      {
        0: { a: [{ type: 'track/setPatch', trackId: 't', patch: tone(2, [LOOSE]) }] },
        // Before the first is installed: since I4a's step 4 that is once the sounding voice is built, at block 1's edge.
        1: { a: [{ type: 'track/setPatch', trackId: 't', patch: second }], both: [noteOn('more', 64)] },
      },
      [{ type: 'track/setPatch', trackId: 't', patch: second }],
    )
    expect(installed).toBeGreaterThan(2)
    for (let i = 0; i < 4; i++) {
      block(a)
      installs += a.building.lastInstalls
    }
    expect(installs).toBe(0)
  })

  it('a structural change of the voices is built and installed the same way', () => {
    const setup = [addInstrument(tone(1)), noteOn('held', 60)]
    // Two units a block: the install, once the sounding voice is built (I4a step 4), comes after the note-on.
    const a = engineWith(setup, 2)
    const c = engineWith(setup, null)
    const glide = { mode: 'always', time: 0.2, unit: 'seconds' } as const
    const voices: EngineCommand = { type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(8) }
    // A glide set during the build: on the running pool (still four voices) at once, and on the new one from its install.
    const glideNow: EngineCommand = { type: 'track/setVoices', trackId: 't', voices: { ...defaultVoiceSettings(4), glide } }
    const glideNew: EngineCommand = { type: 'track/setVoices', trackId: 't', voices: { ...defaultVoiceSettings(8), glide } }
    const installed = lockstep(a, c, 40, { 1: { a: [voices] }, 3: { a: [glideNew], c: [glideNow], both: [noteOn('next', 72)] } }, [glideNew])
    expect(installed).toBeGreaterThan(3)
  })

  it('an insert graph and the master are built the same way, their tails playing on until the install', () => {
    const delay = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.01, feedback: 0.8, mix: 0.5 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>echo.in', 'echo.out>out.in'],
    )
    const master = noteGraphFrom(
      [{ id: 'in', type: 'masterIn' }, { id: 'gain', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>gain.in', 'gain.out>out.in'],
    )
    const setup: EngineCommand[] = [
      addInstrument(tone(1)),
      { type: 'track/setFx', trackId: 't', graph: delay },
      { type: 'master/setFx', graph: master },
      noteOn('held', 60),
    ]
    const off: EngineCommand = { type: 'track/noteOff', trackId: 't', note: { sourceId: 'keys', channel: 0, noteId: 'held' } }
    for (const [edit, knob] of [
      [{ type: 'track/setFx', trackId: 't', graph: { ...delay, nodes: [...delay.nodes, LOOSE] } }, { type: 'track/setParam', trackId: 't', graph: 'fx', nodeId: 'echo', paramId: 'mix', value: 0.9 }],
      [{ type: 'master/setFx', graph: { ...master, nodes: [...master.nodes, LOOSE] } }, { type: 'master/setParam', nodeId: 'gain', paramId: 'gain', value: 0.25 }],
    ] as Array<[EngineCommand, EngineCommand]>) {
      const a = engineWith(setup, 2)
      const c = engineWith(setup, null)
      const installed = lockstep(a, c, 30, { 1: { a: [edit] }, 2: { both: [off, knob] } }, [edit, knob])
      expect(installed, edit.type).toBeGreaterThan(2)
    }
  })

  it('a layout is taken with the insert graph it comes with, when that is installed', () => {
    const a = engineWith([addInstrument(tone(1)), { type: 'master/setFx', graph: createDefaultMasterGraph() }, noteOn('held', 60)], 1)
    const c = engineWith([addInstrument(tone(1)), { type: 'master/setFx', graph: createDefaultMasterGraph() }, noteOn('held', 60)], null)
    const mono: EngineCommand = { type: 'track/setLayout', trackId: 't', layout: 'mono', graph: createDefaultFxGraph() }
    const installed = lockstep(a, c, 12, { 1: { a: [mono] } }, [mono])
    expect(installed).toBeGreaterThan(1)
  })
})

describe('the lanes of an instrument built over several blocks', () => {
  it('start at the unison set during the build, not at the one it started with: as built at once at the install’s edge', () => {
    const unison = { ...defaultVoiceSettings().unison, lanes: 3, blend: 0.7, spread: 0.5 }
    const voices: VoiceSettings = { ...defaultVoiceSettings(8), unison }
    // Half the worklet's budget: the install, once the first voice is built (I4a step 4), comes after the set.
    const a = engineWith([addInstrument(flagshipPatch(), voices)], BUILD_UNITS_PER_BLOCK / 2)
    const c = engineWith([addInstrument(flagshipPatch(), voices)], null)
    const edit: EngineCommand = { type: 'track/setPatch', trackId: 't', patch: { ...flagshipPatch(), nodes: [...flagshipPatch().nodes, LOOSE] } }
    const wider: EngineCommand = { type: 'track/setVoices', trackId: 't', voices: { ...voices, unison: { ...unison, blend: 0.1, spread: 1 } } }
    // A note right after the install, while a ramp from the build's lanes would still run: one, on the voice built before the install
    // (since I4a step 4 the others are built after it, and a second note would steal it until they are).
    const installed = lockstep(a, c, 60, { 1: { a: [edit] }, 2: { both: [wider] } }, [edit], [noteOn('chord', 60)])
    expect(installed).toBeGreaterThan(2)
    expect(installed).toBeLessThan(50)
  })
})

describe('a new track', () => {
  it('a note sent with its add plays from the block the track starts in: a small graph, built in the first block, as at once', () => {
    const add = addInstrument(tone(1), defaultVoiceSettings(2))
    const a = engineWith([], BUILD_UNITS_PER_BLOCK)
    const c = engineWith([], null)
    for (const engine of [a, c]) {
      engine.apply(add)
      engine.apply(noteOn('with', 60))
    }
    let heard = false
    for (let i = 0; i < 20; i++) {
      const out = block(a)
      if (i === 0) expect(a.building.lastInstalls).toBe(2)
      expect(sameBits(out, block(c)), `block ${i}`).toBe(true)
      heard ||= loud(out)
    }
    expect(heard).toBe(true)
  })

  it('added in the plan form to a strict engine that renders (the held-notes audio spec), it plays the notes sent once it is installed', () => {
    const engine = new Engine(RATE, { strict: true })
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    for (let i = 0; i < 20; i++) block(engine)
    const plans: EngineCommand[] = []
    new PatchForm(RATE, new SampleBank(), (command) => plans.push(command)).apply(addInstrument(tone(1), defaultVoiceSettings(8), 'held'))
    for (const command of plans) engine.apply(structuredClone(command))
    // Its two graphs take two quanta at the worklet's budget; a note sent before they are installed is not played (ADR-0010 rule 2).
    let blocks = 0
    while (engine.building.count > 0) {
      block(engine)
      blocks++
    }
    expect(blocks).toBe(2)
    engine.apply(noteOn('a', 60, 'held'))
    engine.apply({ ...noteOn('a', 60, 'held'), note: { sourceId: 'other', channel: 0, noteId: 'a' } } as EngineCommand)
    let heard = false
    for (let i = 0; i < 20; i++) heard ||= loud(block(engine))
    expect(heard).toBe(true)
  })

  it('a launch while it is held starts on its boundary, in phase with the scene: the notes after its start are heard on time', () => {
    const BEAT = 24000
    const voices: VoiceSettings = { ...defaultVoiceSettings(32), unison: { ...defaultVoiceSettings().unison, lanes: 4 } }
    const clip = { ...createClip('beats', 4, [0, 1, 2, 3].map((beat) => createNote(60, beat, 0.5))), id: 'beats' }
    const firstLoud = (budget: number | null): number => {
      const engine = engineWith([{ type: 'transport/setTempo', bpm: 120 }, { type: 'transport/play' }], budget)
      // To beat 3.95, then the track added and its scene launched: the launch waits for beat 4.
      for (let i = 0; i < Math.round((3.95 * BEAT) / BLOCK); i++) block(engine)
      engine.apply({ ...addInstrument(flagshipPatch(), voices), clips: [clip] } as EngineCommand)
      engine.apply({ type: 'scene/launch', scene: 0 })
      for (let i = 0; i < 2000; i++) if (loud(block(engine))) return i
      return -1
    }
    const atOnce = firstLoud(null)
    // Four units a block: since I4a's step 4 the instrument is installed once its first voice is built, the others after, and at the
    // worklet's budget the track started before beat 4.
    const sliced = firstLoud(4)
    // At once the first note, on beat 4, is heard about 0.05 beats on; in slices the track starts during it (not heard) and the
    // second, on beat 5, is: a beat later, to the block. Without the launch kept in phase it would wait for the bar after the start.
    expect(atOnce).toBeGreaterThan(5)
    expect(atOnce).toBeLessThan(15)
    expect(Math.abs(sliced - (atOnce + BEAT / BLOCK))).toBeLessThanOrEqual(1)
  })

  it('an audio track held over a clip’s start joins it where it is, faded in, with no step from silence', () => {
    const SAMPLE = { id: 'd'.repeat(64), sampleRate: RATE, channels: [new Float32Array(RATE * 2).fill(0.5)] }
    const audio = { id: 'a', name: 'a', sampleId: SAMPLE.id, lengthBeats: 4, loop: true, warp: 'repitch' as const, gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 }
    const delay = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>echo.in', 'echo.out>out.in'],
    )
    const engine = engineWith([{ type: 'sample/add', sample: SAMPLE }, { type: 'transport/play' }], 1)
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'au', fx: delay, clips: [audio], volume: 1 })
    engine.apply({ type: 'clip/launch', trackId: 'au', clipId: 'a' })
    const left = new Float32Array(BLOCK)
    let previous = 0
    let largestStep = 0
    let started = -1
    for (let i = 0; i < 100; i++) {
      engine.render(left, new Float32Array(BLOCK))
      for (let f = 0; f < BLOCK; f++) {
        largestStep = Math.max(largestStep, Math.abs((left[f] as number) - previous))
        previous = left[f] as number
      }
      if (started < 0 && engine.building.count === 0) started = i
    }
    expect(started).toBeGreaterThan(3)
    expect(engine.status().tracks.au?.playingClipId).toBe('a')
    expect(previous).toBeGreaterThan(0.1)
    // A 5 ms fade (240 frames) from silence to the clip's 0.5: about 0.0021 a frame, where joining with no fade steps by 0.5.
    expect(largestStep).toBeLessThan(0.0025)
  })

  it('a first build that fails in a slice removes the track, as an add that fails, and counts the failure', () => {
    const engine = engineWith([], 8)
    const definition = nodeDefinitions.find((d) => d.type === 'lfo') as NodeDefinition
    const create = vi.spyOn(definition, 'create').mockImplementation(() => {
      throw new Error('create threw')
    })
    engine.apply(addInstrument(tone(1, [LOOSE])))
    for (let i = 0; i < 30; i++) block(engine)
    create.mockRestore()
    expect(engine.building.failures).toBe(1)
    expect(engine.building.count).toBe(0)
    expect((engine as unknown as { tracks: Map<string, unknown> }).tracks.has('t')).toBe(false)
    expect(engine.status().tracks.t).toBeUndefined()
  })
})

describe('a graph with nothing running', () => {
  it('a new track is held whole until all its graphs are installed: a note between the two installs makes no sound and is not played', () => {
    const delay = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.01, feedback: 0.2, mix: 0.5 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>echo.in', 'echo.out>out.in'],
    )
    const engine = engineWith([], 8)
    engine.apply({ ...addInstrument(tone(1)), fx: delay } as EngineCommand)
    let installs = 0
    let between = false
    for (let i = 0; i < 100 && engine.building.count > 0; i++) {
      expect(loud(block(engine)), `block ${i}`).toBe(false)
      installs += engine.building.lastInstalls
      if (installs === 1 && !between) {
        // The instrument is installed, the insert graph not yet.
        between = true
        engine.apply(noteOn('between', 60))
      }
    }
    expect(between).toBe(true)
    expect(installs).toBe(2)
    for (let i = 0; i < 20; i++) expect(loud(block(engine)), `after, block ${i}`).toBe(false)
    engine.apply(noteOn('later', 60))
    expect(loud(block(engine))).toBe(true)
  })


  it('a track added while the engine renders is silent until its first build is installed, and the notes before are not played', () => {
    const a = engineWith([], 8)
    const b = engineWith([], 8)
    a.apply(addInstrument(tone(1)))
    a.apply(noteOn('early', 60))
    let silent = 0
    for (let i = 0; i < 100 && a.building.count > 0; i++) {
      expect(sameBits(block(a), block(b))).toBe(true)
      silent++
    }
    expect(silent).toBeGreaterThan(3)
    // Installed: the early note was not played, so the track is silent until a note comes.
    expect(loud(block(a))).toBe(false)
    a.apply(noteOn('late', 60))
    expect(loud(block(a))).toBe(true)
  })

  it('a build that throws where it starts (no budget) leaves nothing pending, and keeps no set for it', () => {
    const engine = engineWith([addInstrument(tone(1))], null)
    const definition = nodeDefinitions.find((d) => d.type === 'lfo') as NodeDefinition
    const create = vi.spyOn(definition, 'create').mockImplementation(() => {
      throw new Error('create threw')
    })
    expect(() => engine.apply({ type: 'track/setPatch', trackId: 't', patch: tone(2, [LOOSE]) })).toThrow('create threw')
    create.mockRestore()
    for (let i = 0; i < 100; i++) engine.apply({ type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: i / 100 })
    const runtime = (engine as unknown as { tracks: Map<string, { pendingInstrument: unknown; keptPatch: { count: number } }> }).tracks.get('t')!
    expect(runtime.pendingInstrument).toBeNull()
    expect(runtime.keptPatch.count).toBe(0)
    expect(engine.building.count).toBe(0)
    // The running instrument plays on.
    engine.apply(noteOn('held', 60))
    expect(loud(block(engine))).toBe(true)
  })

  it('a track removed while its build is pending is never installed', () => {
    const engine = engineWith([], 8)
    engine.apply(addInstrument(tone(1)))
    block(engine)
    expect(engine.building.count).toBeGreaterThan(0)
    engine.apply({ type: 'track/remove', trackId: 't' })
    expect(engine.building.count).toBe(0)
    for (let i = 0; i < 20; i++) {
      expect(loud(block(engine))).toBe(false)
      expect(engine.building.lastInstalls).toBe(0)
    }
  })
})
