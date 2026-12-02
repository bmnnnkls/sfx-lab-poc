import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM, MAX_BLOCK_FRAMES } from '../dsp'
import { PART_BYPASS, PART_IDLE, PART_OFF, PART_RUNNING, PART_SLEEPING, PART_UNFED, PART_UNHEARD, PART_UNREAD, createNonFiniteCount, instrumentFromPatch } from '../instrument'
import { type ModuleDefinition, type Patch, type PatchConnection, createDefaultFxGraph, createDefaultNoteGraph, flattenScopes, noteGraphFrom, powerNodeKey } from '../patch'
import { defaultVoiceSettings } from '../project'
import { SampleBank } from '../sample'
import { Engine } from './engine'
import { POWER_BYPASS, POWER_IDLE, POWER_OFF, POWER_RUNNING, POWER_SLEEPING, POWER_UNFED, POWER_UNHEARD, POWER_UNREAD, type PowerStatus } from './power-report'

/*
 * The per-node state of the watched owner's graphs in the status (I4b decision 24; ADR-0008 rule 21): a code per node and per module
 * use of the owner's patch and insert graph, under keys sent once per revision. Read only: a watched engine renders what an unwatched
 * one does.
 */

const RATE = 48000
const BLOCK = 128

const render = (engine: Engine, blocks = 1): void => {
  for (let i = 0; i < blocks; i++) engine.render(new Float32Array(BLOCK), new Float32Array(BLOCK))
}

/** The engine's report, copied: the record it hands out is the same object every time. */
const snapshot = (engine: Engine): { owner: string; revision: number; keys: readonly string[] | undefined; codes: number[] } | undefined => {
  const report: PowerStatus | undefined = engine.power()
  return report && { owner: report.owner, revision: report.revision, keys: report.keys, codes: [...report.codes] }
}

/** Watches `owner` and keeps the keys of each revision, so a part's code can be looked up after the keys stop coming. */
const watcher = (engine: Engine, owner: string): { readonly code: (domain: 'patch' | 'fx', id: string) => number; readonly keys: () => readonly string[] } => {
  engine.apply({ type: 'engine/watchParams', owner })
  let keys: readonly string[] = []
  const read = (): PowerStatus => {
    const report = engine.power() as PowerStatus
    if (report.keys !== undefined) keys = report.keys
    return report
  }
  return {
    code: (domain, id) => {
      const report = read()
      const at = keys.indexOf(powerNodeKey(domain, id))
      if (at < 0) throw new Error(`no key for ${domain} ${id}`)
      return report.codes[at] as number
    },
    keys: () => {
      read()
      return keys
    },
  }
}

type Spec = { id: string; type: string; params?: Record<string, number>; whenInactive?: 'bypass' }

const OUTPUT_ONLY = (): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], [])

/** A pluck: an oscillator at the note's pitch through an envelope's gain to the output. */
const PLUCK_NODES: Spec[] = [
  { id: 'note', type: 'note' },
  { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
  { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.05, sustain: 0.5, release: 0.02 } },
  { id: 'amp', type: 'gain', params: { gain: 0.3 } },
  { id: 'out', type: 'output' },
]
const PLUCK_WIRES = ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in']

const addInstrument = (engine: Engine, options: { trackId?: string; patch?: Patch; patchScopes?: ReturnType<typeof flattenScopes>['scopes']; fx?: Patch; fxScopes?: ReturnType<typeof flattenScopes>['scopes']; voices?: number } = {}): void =>
  engine.apply({
    type: 'track/add',
    kind: 'instrument',
    trackId: options.trackId ?? 't',
    patch: options.patch ?? noteGraphFrom(PLUCK_NODES, PLUCK_WIRES),
    noteGraph: createDefaultNoteGraph(),
    fx: options.fx ?? createDefaultFxGraph(),
    ...(options.patchScopes === undefined ? {} : { patchScopes: options.patchScopes }),
    ...(options.fxScopes === undefined ? {} : { fxScopes: options.fxScopes }),
    clips: [],
    volume: 1,
    voices: defaultVoiceSettings(options.voices ?? 4),
  })

const noteOn = (engine: Engine, id: string, pitch: number, velocity = 1, trackId = 't'): void =>
  engine.apply({ type: 'track/noteOn', trackId, note: { sourceId: 'test', channel: 0, noteId: id }, pitch, velocity })
const noteOff = (engine: Engine, id: string, _pitch: number, trackId = 't'): void =>
  engine.apply({ type: 'track/noteOff', trackId, note: { sourceId: 'test', channel: 0, noteId: id } })

/** Renders until `done` holds, at most `limit` blocks; returns the blocks rendered. */
const renderUntil = (engine: Engine, done: () => boolean, limit: number): number => {
  for (let b = 0; b < limit; b++) {
    if (done()) return b
    render(engine)
  }
  return done() ? limit : -1
}

describe('the codes', () => {
  it('are the instrument layer\'s, one for one', () => {
    expect([POWER_RUNNING, POWER_OFF, POWER_BYPASS, POWER_UNHEARD, POWER_UNREAD, POWER_UNFED, POWER_SLEEPING, POWER_IDLE]).toEqual([PART_RUNNING, PART_OFF, PART_BYPASS, PART_UNHEARD, PART_UNREAD, PART_UNFED, PART_SLEEPING, PART_IDLE])
    expect(new Set([POWER_RUNNING, POWER_OFF, POWER_BYPASS, POWER_UNHEARD, POWER_UNREAD, POWER_UNFED, POWER_SLEEPING, POWER_IDLE]).size).toBe(8)
  })
})

describe('the power report in the status', () => {
  it('is absent while nothing is watched, present beside the effective values while an owner is, and absent again after', () => {
    const engine = new Engine(RATE)
    addInstrument(engine)
    render(engine, 2)
    expect(engine.power()).toBeUndefined()
    expect('power' in engine.status()).toBe(false)
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    const status = engine.status()
    expect('power' in status && 'effective' in status).toBe(true)
    engine.apply({ type: 'engine/watchParams', owner: null })
    render(engine)
    expect(engine.power()).toBeUndefined()
    expect('power' in engine.status()).toBe(false)
    // An owner that is gone has neither.
    engine.apply({ type: 'engine/watchParams', owner: 'gone' })
    expect('power' in engine.status() || 'effective' in engine.status()).toBe(false)
  })

  it('keys every node of the patch and the insert graph by its flat id, then every module use, the patch\'s first; keys only in the first report of a revision; a plain record that clones', () => {
    const LEVEL: ModuleDefinition = {
      id: 'power-level',
      name: 'Level',
      patch: noteGraphFrom([{ id: 'g', type: 'gain' }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'g', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
      knobs: [],
    }
    const fx: Patch = withUse(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], []), { id: 'u', moduleId: LEVEL.id }, [['in', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']])
    const scoped = flattenScopes(fx, [LEVEL])
    const engine = new Engine(RATE)
    addInstrument(engine, { fx: scoped.patch, fxScopes: scoped.scopes })
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    const first = structuredClone(engine.status().power)!
    const patchIds = PLUCK_NODES.map((node) => node.id)
    expect([...first.keys!].sort()).toEqual([...patchIds.map((id) => powerNodeKey('patch', id)), ...['in', 'out', 'u/g', 'u'].map((id) => powerNodeKey('fx', id))].sort())
    // The patch's keys first, then the insert graph's nodes, then its use.
    expect(first.keys!.slice(0, patchIds.length).every((key) => key.startsWith('["patch"'))).toBe(true)
    expect(first.keys!.at(-1)).toBe(powerNodeKey('fx', 'u'))
    expect(first.codes).toBeInstanceOf(Uint8Array)
    expect(first.codes).toHaveLength(first.keys!.length)
    expect(first.owner).toBe('t')
    render(engine)
    const second = structuredClone(engine.status().power)!
    expect(second.keys).toBeUndefined()
    expect(second.revision).toBe(first.revision)
  })

  it('takes the master as an owner: its insert graph alone, no patch', () => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'master/setFx', graph: noteGraphFrom([{ id: 'in', type: 'masterIn' }, { id: 'f', type: 'filter', params: { [ACTIVE_PARAM]: 0 } }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>f.in', 'f.out>out.in']) })
    render(engine, 2)
    const watch = watcher(engine, 'master')
    expect(watch.keys()).toEqual(['in', 'f', 'out'].map((id) => powerNodeKey('fx', id)))
    expect(engine.power()!.owner).toBe('master')
    expect(watch.code('fx', 'f')).toBe(POWER_OFF)
    expect(watch.code('fx', 'in')).toBe(POWER_RUNNING)
  })
})

/** `patch` with a module use `use` of module `moduleId` (stored `params`, `whenInactive`) and wires `[from, fromPort, to, toPort]`. */
const withUse = (patch: Patch, use: { id: string; moduleId: string; params?: Record<string, number>; whenInactive?: 'bypass' }, wires: ReadonlyArray<readonly [string, string, string, string]>): Patch => ({
  nodes: [...patch.nodes, { id: use.id, type: 'module', moduleId: use.moduleId, x: 0, y: 0, params: use.params ?? {}, ...(use.whenInactive === undefined ? {} : { whenInactive: use.whenInactive }) }],
  connections: [...patch.connections, ...wires.map(([from, fromPort, to, toPort], k): PatchConnection => ({ id: `${use.id}-w${k}`, from: { node: from, port: fromPort }, to: { node: to, port: toPort } }))],
})

describe('the states of an insert graph\'s parts', () => {
  /** An instrument playing a held note into `fx`. */
  const playing = (fx: Patch, scopes?: ReturnType<typeof flattenScopes>['scopes']): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, { fx, ...(scopes === undefined ? {} : { fxScopes: scopes }) })
    noteOn(engine, 'a', 57)
    return engine
  }

  it('an off node, a bypassed node, an unwired oscillator, an LFO whose only reader is off, a filter after an off oscillator once its tail has passed, the rest running', () => {
    const fx = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'off', type: 'filter', params: { [ACTIVE_PARAM]: 0 } },
        { id: 'by', type: 'filter', params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' },
        { id: 'lone', type: 'oscillator' },
        { id: 'lfo', type: 'lfo', params: { rate: 2 } },
        { id: 'src', type: 'oscillator' },
        { id: 'after', type: 'filter', params: { cutoff: 2000 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>out.in', 'in.out>off.in', 'off.out>by.in', 'by.out>out.in', 'lfo.out>off.param:cutoff', 'src.out>after.in', 'after.out>out.in'],
    )
    const engine = playing(fx)
    const watch = watcher(engine, 't')
    render(engine, 2)
    expect(watch.code('fx', 'off')).toBe(POWER_OFF)
    expect(watch.code('fx', 'by')).toBe(POWER_BYPASS)
    expect(watch.code('fx', 'lone')).toBe(POWER_UNHEARD)
    expect(watch.code('fx', 'lfo')).toBe(POWER_UNREAD)
    expect(watch.code('fx', 'in')).toBe(POWER_RUNNING)
    expect(watch.code('fx', 'out')).toBe(POWER_RUNNING)
    expect([watch.code('fx', 'src'), watch.code('fx', 'after')]).toEqual([POWER_RUNNING, POWER_RUNNING])
    // The oscillator switched off: nothing arrives at the filter (ADR-0008 rule 8). It runs its tail out (and its fade's block), then is
    // dormant with the cause "stopped".
    engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'src', paramId: ACTIVE_PARAM, value: 0 })
    render(engine)
    expect([watch.code('fx', 'src'), watch.code('fx', 'after')]).toEqual([POWER_OFF, POWER_RUNNING])
    expect(renderUntil(engine, () => watch.code('fx', 'after') === POWER_UNFED, 400)).toBeGreaterThan(0)
  })

  it('a node switched off reports off from the block its fade starts (the state it fades to), and running again as it fades back on', () => {
    const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 3000 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const engine = playing(fx)
    const watch = watcher(engine, 't')
    render(engine, 3)
    expect(watch.code('fx', 'f')).toBe(POWER_RUNNING)
    engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'f', paramId: ACTIVE_PARAM, value: 0 })
    render(engine)
    expect(watch.code('fx', 'f')).toBe(POWER_OFF)
    engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'f', paramId: ACTIVE_PARAM, value: 1 })
    render(engine)
    expect(watch.code('fx', 'f')).toBe(POWER_RUNNING)
  })

  it('a reverb whose input has stopped sleeps (a quiet cause), and runs again at the next note', () => {
    const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { size: 0, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in'])
    const engine = playing(fx)
    const watch = watcher(engine, 't')
    render(engine, 10)
    expect(watch.code('fx', 'rev')).toBe(POWER_RUNNING)
    noteOff(engine, 'a', 57)
    expect(renderUntil(engine, () => watch.code('fx', 'rev') === POWER_SLEEPING, 3000)).toBeGreaterThanOrEqual(0)
    noteOn(engine, 'b', 60)
    render(engine)
    expect(watch.code('fx', 'rev')).toBe(POWER_RUNNING)
  })

  it('an audio selector\'s unselected branch is dormant (nothing listens), the selected one runs; they swap when the choice moves', () => {
    const fx = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'a', type: 'filter', params: { cutoff: 800 } },
        { id: 'b', type: 'filter', params: { cutoff: 3000 } },
        { id: 'sel', type: 'audioSelector', params: { index: 0 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>a.in', 'in.out>b.in', 'a.out>sel.in', 'b.out>sel.in2', 'sel.out>out.in'],
    )
    const engine = playing(fx)
    const watch = watcher(engine, 't')
    render(engine, 4)
    expect([watch.code('fx', 'a'), watch.code('fx', 'b'), watch.code('fx', 'sel')]).toEqual([POWER_RUNNING, POWER_UNREAD, POWER_RUNNING])
    engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'sel', paramId: 'index', value: 1 })
    // The 50 ms rule keeps both branches live while the choice is new; after it the branch left is dormant.
    expect(renderUntil(engine, () => watch.code('fx', 'a') === POWER_UNREAD, 100)).toBeGreaterThanOrEqual(0)
    expect(watch.code('fx', 'b')).toBe(POWER_RUNNING)
  })

  describe('module uses (ADR-0008 rules 13 and 18)', () => {
    /** A tone module: a filter into a gain, one audio input and one output, so it has the default pair. */
    const TONE: ModuleDefinition = {
      id: 'power-tone',
      name: 'Tone',
      patch: noteGraphFrom([{ id: 'f', type: 'filter', params: { cutoff: 1500 } }, { id: 'g', type: 'gain' }, { id: 'k', type: 'control', params: { value: 1 } }], ['f.out>g.in', 'k.out>g.param:gain']),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'f', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
      knobs: [],
    }
    /** A ring module with a Tone use inside it (`outer/inner/…`). */
    const RING: ModuleDefinition = {
      id: 'power-ring',
      name: 'Ring',
      patch: withUse(noteGraphFrom([{ id: 'pre', type: 'gain' }], []), { id: 'inner', moduleId: TONE.id }, [['pre', 'out', 'inner', 'in']]),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'pre', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'inner', port: 'out' } }],
      knobs: [],
    }
    const graph = (outer: { params?: Record<string, number>; whenInactive?: 'bypass' }): Patch =>
      withUse(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), { id: 'outer', moduleId: RING.id, ...outer }, [['in', 'out', 'outer', 'in'], ['outer', 'out', 'out', 'in']])
    const scoped = (outer: { params?: Record<string, number>; whenInactive?: 'bypass' }) => flattenScopes(graph(outer), [TONE, RING])

    it('flattens to the ids the keys carry: the members and both uses', () => {
      const { patch, scopes } = scoped({})
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 2)
      expect(watch.keys().filter((key) => key.startsWith('["fx"')).sort()).toEqual(['in', 'out', 'outer/pre', 'outer/inner/f', 'outer/inner/g', 'outer/inner/k', 'outer', 'outer/inner'].map((id) => powerNodeKey('fx', id)).sort())
      for (const id of ['outer/pre', 'outer/inner/f', 'outer/inner/g', 'outer/inner/k', 'outer', 'outer/inner']) expect(watch.code('fx', id)).toBe(POWER_RUNNING)
    })

    it('a use off: it and every member at any depth, a control among them, report off', () => {
      const { patch, scopes } = scoped({ params: { [ACTIVE_PARAM]: 0 } })
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 2)
      for (const id of ['outer', 'outer/inner', 'outer/pre', 'outer/inner/f', 'outer/inner/g', 'outer/inner/k']) expect([id, watch.code('fx', id)]).toEqual([id, POWER_OFF])
      expect(watch.code('fx', 'in')).toBe(POWER_RUNNING)
    })

    it('a use bypassed: it, the use inside it and every member at any depth report bypass (rule 18)', () => {
      const { patch, scopes } = scoped({ params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' })
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 2)
      for (const id of ['outer', 'outer/inner', 'outer/pre', 'outer/inner/f', 'outer/inner/g', 'outer/inner/k']) expect([id, watch.code('fx', id)]).toEqual([id, POWER_BYPASS])
    })

    it('a use that is on reads as its members do where none runs: every one unheard, unheard (an unwired use of a noise module)', () => {
      const NOISE: ModuleDefinition = {
        id: 'power-noise',
        name: 'Noise',
        patch: noteGraphFrom([{ id: 'n', type: 'noise' }], []),
        inputs: [],
        outputs: [{ id: 'out', label: 'Out', inner: { node: 'n', port: 'out' } }],
        knobs: [],
      }
      const { patch, scopes } = flattenScopes(withUse(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), { id: 'u', moduleId: NOISE.id }, []), [NOISE])
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 2)
      expect([watch.code('fx', 'u/n'), watch.code('fx', 'u')]).toEqual([POWER_UNHEARD, POWER_UNHEARD])
    })

    it('a use whose members have stopped reads why: nothing arrives (its control running on is left out), then asleep (a quiet cause)', () => {
      // The tone module (a filter, a gain and a control into the gain) after an oscillator: the oscillator off, the filter and the gain
      // stop with nothing arriving; the control they read runs on (rule 7), and the use reads as its parts with a power control.
      const fx = withUse(
        noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'src', type: 'oscillator' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']),
        { id: 'u', moduleId: TONE.id },
        [['src', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']],
      )
      const { patch, scopes } = flattenScopes(fx, [TONE])
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 4)
      expect(watch.code('fx', 'u')).toBe(POWER_RUNNING)
      engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'src', paramId: ACTIVE_PARAM, value: 0 })
      expect(renderUntil(engine, () => watch.code('fx', 'u/g') === POWER_UNFED, 400)).toBeGreaterThan(0)
      expect([watch.code('fx', 'u/f'), watch.code('fx', 'u/k'), watch.code('fx', 'u')]).toEqual([POWER_UNFED, POWER_RUNNING, POWER_UNFED])
      // A reverb module on the track's own input: asleep once the note has ended and its tail passed, as its use.
      const VERB: ModuleDefinition = {
        id: 'power-verb',
        name: 'Verb',
        patch: noteGraphFrom([{ id: 'r', type: 'reverb', params: { size: 0, mix: 1 } }], []),
        inputs: [{ id: 'in', label: 'In', inner: { node: 'r', port: 'in' } }],
        outputs: [{ id: 'out', label: 'Out', inner: { node: 'r', port: 'out' } }],
        knobs: [],
      }
      const verb = flattenScopes(withUse(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], []), { id: 'v', moduleId: VERB.id }, [['in', 'out', 'v', 'in'], ['v', 'out', 'out', 'in']]), [VERB])
      const sleeper = playing(verb.patch, verb.scopes)
      const look = watcher(sleeper, 't')
      render(sleeper, 10)
      expect(look.code('fx', 'v')).toBe(POWER_RUNNING)
      noteOff(sleeper, 'a', 57)
      expect(renderUntil(sleeper, () => look.code('fx', 'v/r') === POWER_SLEEPING, 3000)).toBeGreaterThan(0)
      expect(look.code('fx', 'v')).toBe(POWER_SLEEPING)
      noteOn(sleeper, 'b', 60)
      render(sleeper)
      expect(look.code('fx', 'v')).toBe(POWER_RUNNING)
    })

    it('a use on a selector\'s branch not chosen reads dormant (nothing listens), and running once it is chosen', () => {
      const fx = withUse(
        noteGraphFrom(
          [
            { id: 'in', type: 'trackIn' },
            { id: 'a', type: 'filter', params: { cutoff: 800 } },
            { id: 'sel', type: 'audioSelector', params: { index: 0 } },
            { id: 'out', type: 'trackOut' },
          ],
          ['in.out>a.in', 'a.out>sel.in', 'sel.out>out.in'],
        ),
        { id: 'u', moduleId: TONE.id },
        [['in', 'out', 'u', 'in'], ['u', 'out', 'sel', 'in2']],
      )
      const { patch, scopes } = flattenScopes(fx, [TONE])
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 4)
      expect([watch.code('fx', 'u/f'), watch.code('fx', 'u')]).toEqual([POWER_UNREAD, POWER_UNREAD])
      engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'sel', paramId: 'index', value: 1 })
      render(engine, 2)
      expect(watch.code('fx', 'u')).toBe(POWER_RUNNING)
    })

    it('an inner use switched off from outside reports off, with its members; the outer use and its own member run; switched on, all run', () => {
      const { patch, scopes } = scoped({})
      const engine = playing(patch, scopes)
      const watch = watcher(engine, 't')
      render(engine, 2)
      engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'outer/inner', paramId: ACTIVE_PARAM, value: 0 })
      render(engine)
      expect(['outer', 'outer/pre', 'outer/inner', 'outer/inner/f', 'outer/inner/g'].map((id) => watch.code('fx', id))).toEqual([POWER_RUNNING, POWER_RUNNING, POWER_OFF, POWER_OFF, POWER_OFF])
      engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'outer/inner', paramId: ACTIVE_PARAM, value: 1 })
      render(engine)
      expect(['outer/inner', 'outer/inner/f'].map((id) => watch.code('fx', id))).toEqual([POWER_RUNNING, POWER_RUNNING])
    })
  })
})

describe('the voice stage (decision 24)', () => {
  /** Two velocity layers, an oscillator through a filter each, chosen by an audio selector bound to the note's velocity (0.3 layer A, 0.8 layer B). */
  const layers = (): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'oscA', type: 'oscillator', params: { waveform: 0 } },
        { id: 'fA', type: 'filter', params: { cutoff: 1200 } },
        { id: 'oscB', type: 'oscillator', params: { waveform: 0 } },
        { id: 'fB', type: 'filter', params: { cutoff: 800 } },
        { id: 'sel', type: 'audioSelector' },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.02 } },
        { id: 'amp', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.velocity>sel.param:index', 'note.pitch>oscA.param:pitch', 'oscA.out>fA.in', 'fA.out>sel.in', 'note.pitch>oscB.param:pitch', 'oscB.out>fB.in', 'fB.out>sel.in2', 'sel.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )

  it('while no voice sounds a voice node is idle; a stored-off voice node reads off, as in a copy (its own switch first)', () => {
    const engine = new Engine(RATE)
    const patch = noteGraphFrom(
      [...PLUCK_NODES, { id: 'mute', type: 'filter', params: { [ACTIVE_PARAM]: 0 } }],
      [...PLUCK_WIRES, 'amp.out>mute.in', 'mute.out>out.in'],
    )
    addInstrument(engine, { patch })
    const watch = watcher(engine, 't')
    render(engine, 2)
    for (const id of ['osc', 'env', 'amp', 'out']) expect([id, watch.code('patch', id)]).toEqual([id, POWER_IDLE])
    expect(watch.code('patch', 'mute')).toBe(POWER_OFF)
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect(['osc', 'amp', 'mute'].map((id) => watch.code('patch', id))).toEqual([POWER_RUNNING, POWER_RUNNING, POWER_OFF])
    noteOff(engine, 'a', 60)
    expect(renderUntil(engine, () => watch.code('patch', 'osc') === POWER_IDLE, 200)).toBeGreaterThanOrEqual(0)
  })

  it('a layer node runs while any sounding copy runs it, and is dormant only once none does: by the newest voice\'s cause', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, { patch: layers() })
    const watch = watcher(engine, 't')
    // Layer A's voice first, then layer B's, the newest.
    noteOn(engine, 'a', 57, 0.3)
    noteOn(engine, 'b', 64, 0.8)
    render(engine, 6)
    // Dormant in the newest voice (its selector does not read layer A), running in the older one: running.
    for (const id of ['oscA', 'fA', 'oscB', 'fB', 'sel']) expect([id, watch.code('patch', id)]).toEqual([id, POWER_RUNNING])
    // Layer A's voice ends: no sounding copy runs layer A, and the newest says why (nothing listens).
    noteOff(engine, 'a', 57)
    expect(renderUntil(engine, () => watch.code('patch', 'oscA') !== POWER_RUNNING, 200)).toBeGreaterThanOrEqual(0)
    expect([watch.code('patch', 'oscA'), watch.code('patch', 'fA'), watch.code('patch', 'oscB')]).toEqual([POWER_UNREAD, POWER_UNREAD, POWER_RUNNING])
  })

  it('a voice node off in the newest voice reports off, though an older voice runs it; a filter after it, fed in no copy, is dormant with nothing arriving', () => {
    // A layer switched by velocity: the oscillator's `active` bound to a compare of the velocity (on above 0.5), into a filter; a second
    // oscillator always on keeps every voice sounding.
    const patch = noteGraphFrom(
      [
        ...PLUCK_NODES,
        { id: 'half', type: 'constant', params: { value: 0.5 } },
        { id: 'loud', type: 'compare' },
        { id: 'layer', type: 'oscillator', params: { waveform: 0 } },
        { id: 'lf', type: 'filter', params: { cutoff: 1000 } },
      ],
      [...PLUCK_WIRES, 'note.velocity>loud.a', 'half.out>loud.b', `loud.out>layer.param:${ACTIVE_PARAM}`, 'note.pitch>layer.param:pitch', 'layer.out>lf.in', 'lf.out>amp.in'],
    )
    const engine = new Engine(RATE)
    addInstrument(engine, { patch })
    const watch = watcher(engine, 't')
    noteOn(engine, 'loud', 57, 0.9)
    render(engine, 3)
    noteOn(engine, 'soft', 64, 0.2)
    render(engine, 3)
    expect(watch.code('patch', 'layer')).toBe(POWER_OFF)
    expect(watch.code('patch', 'lf')).toBe(POWER_RUNNING)
    noteOff(engine, 'loud', 57)
    expect(renderUntil(engine, () => watch.code('patch', 'lf') === POWER_UNFED, 400)).toBeGreaterThanOrEqual(0)
    expect(watch.code('patch', 'layer')).toBe(POWER_OFF)
  })

  it('a voice node its plan does not hear reads unheard, with no voice as with one (rule 7: dormant from its creation); so does a use of such nodes', () => {
    const NOISE: ModuleDefinition = {
      id: 'power-voice-noise',
      name: 'Noise',
      patch: noteGraphFrom([{ id: 'n', type: 'noise' }], []),
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'n', port: 'out' } }],
      knobs: [],
    }
    const { patch, scopes } = flattenScopes(withUse(noteGraphFrom([...PLUCK_NODES, { id: 'lone', type: 'oscillator' }], PLUCK_WIRES), { id: 'u', moduleId: NOISE.id }, []), [NOISE])
    const engine = new Engine(RATE)
    addInstrument(engine, { patch, patchScopes: scopes })
    const watch = watcher(engine, 't')
    render(engine, 2)
    expect(['lone', 'u/n', 'u', 'osc'].map((id) => watch.code('patch', id))).toEqual([POWER_UNHEARD, POWER_UNHEARD, POWER_UNHEARD, POWER_IDLE])
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect(['lone', 'u/n', 'u', 'osc'].map((id) => watch.code('patch', id))).toEqual([POWER_UNHEARD, POWER_UNHEARD, POWER_UNHEARD, POWER_RUNNING])
  })

  it('a voice node stored off and not heard reads off with no voice as with one: its own switch first, as in a copy', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, { patch: noteGraphFrom([...PLUCK_NODES, { id: 'lone', type: 'oscillator', params: { [ACTIVE_PARAM]: 0 } }], PLUCK_WIRES) })
    const watch = watcher(engine, 't')
    render(engine, 2)
    expect(watch.code('patch', 'lone')).toBe(POWER_OFF)
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect(watch.code('patch', 'lone')).toBe(POWER_OFF)
    noteOff(engine, 'a', 60)
    expect(renderUntil(engine, () => watch.code('patch', 'osc') === POWER_IDLE, 200)).toBeGreaterThanOrEqual(0)
    expect(watch.code('patch', 'lone')).toBe(POWER_OFF)
  })

  it('a voice-stage use stored off whose members are not heard: the use and its member read off with no voice as with one', () => {
    const NOISE: ModuleDefinition = {
      id: 'power-off-noise',
      name: 'Noise',
      patch: noteGraphFrom([{ id: 'n', type: 'noise' }], []),
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'n', port: 'out' } }],
      knobs: [],
    }
    const { patch, scopes } = flattenScopes(withUse(noteGraphFrom(PLUCK_NODES, PLUCK_WIRES), { id: 'u', moduleId: NOISE.id, params: { [ACTIVE_PARAM]: 0 } }, []), [NOISE])
    const engine = new Engine(RATE)
    addInstrument(engine, { patch, patchScopes: scopes })
    const watch = watcher(engine, 't')
    render(engine, 2)
    // The member inside the off use, and the off use whose every member is not heard.
    expect([watch.code('patch', 'u/n'), watch.code('patch', 'u')]).toEqual([POWER_OFF, POWER_OFF])
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect([watch.code('patch', 'u/n'), watch.code('patch', 'u')]).toEqual([POWER_OFF, POWER_OFF])
  })

  it('a use on a layer reads running while any sounding copy runs one of its members, and the newest voice\'s cause once none does', () => {
    const LAYER: ModuleDefinition = {
      id: 'power-layer',
      name: 'Layer',
      patch: noteGraphFrom([{ id: 'f', type: 'filter', params: { cutoff: 1200 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'f', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'f', port: 'out' } }],
      knobs: [],
    }
    // Layer A's filter as a use: oscA → use → the selector's first input.
    const base = layers()
    const fx = withUse({ nodes: base.nodes.filter((node) => node.id !== 'fA'), connections: base.connections.filter((wire) => wire.from.node !== 'fA' && wire.to.node !== 'fA') }, { id: 'ua', moduleId: LAYER.id }, [['oscA', 'out', 'ua', 'in'], ['ua', 'out', 'sel', 'in']])
    const { patch, scopes } = flattenScopes(fx, [LAYER])
    const engine = new Engine(RATE)
    addInstrument(engine, { patch, patchScopes: scopes })
    const watch = watcher(engine, 't')
    noteOn(engine, 'a', 57, 0.3)
    noteOn(engine, 'b', 64, 0.8)
    render(engine, 6)
    expect([watch.code('patch', 'ua/f'), watch.code('patch', 'ua')]).toEqual([POWER_RUNNING, POWER_RUNNING])
    noteOff(engine, 'a', 57)
    expect(renderUntil(engine, () => watch.code('patch', 'ua/f') !== POWER_RUNNING, 200)).toBeGreaterThanOrEqual(0)
    expect([watch.code('patch', 'ua/f'), watch.code('patch', 'ua')]).toEqual([POWER_UNREAD, POWER_UNREAD])
  })

  it('a switch still to be read (a voice just started) reads as its first block will: the curve automation draws on it, not its stored value', () => {
    // The instrument itself: a note handed to it starts its voice at once, its switches to be read in its next block (the engine's live
    // notes start in the block that plays them).
    const instrument = instrumentFromPatch(noteGraphFrom(PLUCK_NODES, PLUCK_WIRES), RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())
    const keys: string[] = []
    instrument.powerKeys('patch', keys)
    const codes = new Uint8Array(keys.length)
    const osc = keys.indexOf(powerNodeKey('patch', 'osc'))
    const read = (): number => {
      instrument.readPower(codes, 0)
      return codes[osc] as number
    }
    // Automation holds the oscillator's `active` at 0 in every block; its stored value is 1.
    const off = new Float64Array(MAX_BLOCK_FRAMES)
    const block = (): void => {
      instrument.clearAutomation()
      instrument.setAutomationCurve('osc', ACTIVE_PARAM, off)
      instrument.render(BLOCK)
    }
    block()
    block()
    instrument.noteOn(60)
    expect(read()).toBe(POWER_OFF)
    block()
    expect(read()).toBe(POWER_OFF)
    // A switch with no curve still to be read: its value.
    instrument.clearAutomation()
    instrument.noteOn(64)
    expect(read()).toBe(POWER_RUNNING)
  })

  it('a node not heard is read from the newest voice alone, not from every copy (the plan is every copy\'s)', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, { patch: noteGraphFrom([...PLUCK_NODES, { id: 'lone', type: 'oscillator' }], PLUCK_WIRES), voices: 8 })
    const watch = watcher(engine, 't')
    for (let k = 0; k < 8; k++) noteOn(engine, `n${k}`, 48 + k)
    render(engine, 2)
    expect(watch.code('patch', 'lone')).toBe(POWER_UNHEARD)
    // The instrument's voices, each one's `active` counted as the read looks at it: every node but the one not heard runs in the newest
    // voice, so a read that does not scan the copies for it looks at none.
    const instrument = (engine as unknown as { tracks: Map<string, { instrument: { voices: Array<{ readonly active: boolean }> } }> }).tracks.get('t')!.instrument
    const real = instrument.voices
    expect(real.filter((voice) => voice.active)).toHaveLength(8)
    let looks = 0
    instrument.voices = real.map((voice) => new Proxy(voice, { get: (target, key) => (key === 'active' && looks++, Reflect.get(target, key, target)) }))
    try {
      expect(watch.code('patch', 'lone')).toBe(POWER_UNHEARD)
    } finally {
      instrument.voices = real
    }
    expect(looks).toBe(0)
  })

  it('a use whose members are in the voice stage: by its switch at rest with no voice (bypassed here), then by its switch in the newest voice', () => {
    const DRIVE: ModuleDefinition = {
      id: 'power-drive',
      name: 'Drive',
      patch: noteGraphFrom([{ id: 'f', type: 'filter', params: { cutoff: 2500 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'f', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'f', port: 'out' } }],
      knobs: [],
    }
    const base = noteGraphFrom(PLUCK_NODES, PLUCK_WIRES.filter((wire) => wire !== 'amp.out>out.in'))
    const { patch, scopes } = flattenScopes(withUse(base, { id: 'd', moduleId: DRIVE.id, params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' }, [['amp', 'out', 'd', 'in'], ['d', 'out', 'out', 'in']]), [DRIVE])
    const engine = new Engine(RATE)
    addInstrument(engine, { patch, patchScopes: scopes })
    const watch = watcher(engine, 't')
    render(engine, 2)
    expect([watch.code('patch', 'd'), watch.code('patch', 'd/f')]).toEqual([POWER_BYPASS, POWER_BYPASS])
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect([watch.code('patch', 'd'), watch.code('patch', 'd/f')]).toEqual([POWER_BYPASS, POWER_BYPASS])
    engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'd', paramId: ACTIVE_PARAM, value: 1 })
    render(engine)
    expect([watch.code('patch', 'd'), watch.code('patch', 'd/f')]).toEqual([POWER_RUNNING, POWER_RUNNING])
    // The note ends: the use on at rest, so idle with its member.
    noteOff(engine, 'a', 60)
    expect(renderUntil(engine, () => watch.code('patch', 'd/f') === POWER_IDLE, 200)).toBeGreaterThanOrEqual(0)
    expect(watch.code('patch', 'd')).toBe(POWER_IDLE)
  })
})

describe('the revision', () => {
  it('rises at a change of owner and at an install that rebuilds a graph, and not otherwise: not at a note, a set or a block', () => {
    const engine = new Engine(RATE)
    addInstrument(engine)
    addInstrument(engine, { trackId: 'u' })
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    const first = snapshot(engine)!
    expect(first.keys).toBeDefined()
    noteOn(engine, 'a', 60)
    engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'amp', paramId: 'gain', value: 0.2 })
    render(engine, 3)
    expect(snapshot(engine)).toMatchObject({ revision: first.revision, keys: undefined })
    // An install of a new insert graph: a new graph object, new keys.
    engine.apply({ type: 'track/setFx', trackId: 't', graph: noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in']) })
    let installed = snapshot(engine)!
    for (let b = 0; b < 50 && installed.revision === first.revision; b++) {
      render(engine)
      installed = snapshot(engine)!
    }
    expect(installed.revision).toBe(first.revision + 1)
    expect(installed.keys).toContain(powerNodeKey('fx', 'g'))
    render(engine, 2)
    expect(snapshot(engine)!.revision).toBe(installed.revision)
    // Another owner.
    engine.apply({ type: 'engine/watchParams', owner: 'u' })
    render(engine)
    const other = snapshot(engine)!
    expect([other.owner, other.revision]).toEqual(['u', installed.revision + 1])
    expect(other.keys).toBeDefined()
    // The same owner again after nothing was watched: its keys anew.
    engine.apply({ type: 'engine/watchParams', owner: null })
    engine.apply({ type: 'engine/watchParams', owner: 'u' })
    expect(snapshot(engine)!.keys).toBeDefined()
  })

  it('an owner with an empty patch reports its nodes and nothing else', () => {
    const engine = new Engine(RATE)
    const fx = createDefaultFxGraph()
    addInstrument(engine, { patch: OUTPUT_ONLY(), fx })
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    expect(snapshot(engine)!.keys).toEqual([powerNodeKey('patch', 'note'), powerNodeKey('patch', 'out'), ...fx.nodes.map((node) => powerNodeKey('fx', node.id))])
  })
})

describe('read only', () => {
  it('a watched engine whose power is read after every block renders the bits of an unwatched one', () => {
    const play = (watch: boolean): Float32Array => {
      const engine = new Engine(RATE)
      const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { size: 0.1, mix: 0.5 } }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in'])
      addInstrument(engine, { fx })
      if (watch) engine.apply({ type: 'engine/watchParams', owner: 't' })
      noteOn(engine, 'a', 60)
      const left = new Float32Array(BLOCK * 300)
      for (let block = 0; block < 300; block++) {
        if (block === 20) noteOff(engine, 'a', 60)
        engine.render(left.subarray(block * BLOCK, (block + 1) * BLOCK), new Float32Array(BLOCK))
        if (watch) engine.status()
      }
      return left
    }
    expect(play(true)).toEqual(play(false))
  })

  describe('through layers, uses, a selector, steals, fades reversed and an install', () => {
    const TONE: ModuleDefinition = {
      id: 'power-ro-tone',
      name: 'Tone',
      patch: noteGraphFrom([{ id: 'f', type: 'filter', params: { cutoff: 1500 } }, { id: 'g', type: 'gain' }], ['f.out>g.in']),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'f', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
      knobs: [],
    }
    /** Velocity layers on a selector into a use bypassed while inactive. */
    const patch = (): Patch =>
      withUse(
        noteGraphFrom(
          [
            { id: 'note', type: 'note' },
            { id: 'oscA', type: 'oscillator', params: { waveform: 1 } },
            { id: 'fA', type: 'filter', params: { cutoff: 1200, resonance: 0.7 } },
            { id: 'oscB', type: 'oscillator', params: { waveform: 2 } },
            { id: 'fB', type: 'filter', params: { cutoff: 800 } },
            { id: 'sel', type: 'audioSelector' },
            { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
            { id: 'amp', type: 'gain', params: { gain: 0.1 } },
            { id: 'out', type: 'output' },
          ],
          ['note.velocity>sel.param:index', 'note.pitch>oscA.param:pitch', 'oscA.out>fA.in', 'fA.out>sel.in', 'note.pitch>oscB.param:pitch', 'oscB.out>fB.in', 'fB.out>sel.in2', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
        ),
        { id: 'd', moduleId: TONE.id, whenInactive: 'bypass' },
        [['sel', 'out', 'd', 'in'], ['d', 'out', 'amp', 'in']],
      )
    /** An insert graph with a selector, a filter, a reverb and a use. */
    const fx = (): Patch =>
      withUse(
        noteGraphFrom(
          [
            { id: 'in', type: 'trackIn' },
            { id: 'a', type: 'filter', params: { cutoff: 800 } },
            { id: 'b', type: 'filter', params: { cutoff: 3000 } },
            { id: 'sel', type: 'audioSelector', params: { index: 0 } },
            { id: 'rev', type: 'reverb', params: { size: 0.2, mix: 0.5 } },
            { id: 'sw', type: 'filter', params: { cutoff: 4000 } },
            { id: 'out', type: 'trackOut' },
          ],
          ['in.out>a.in', 'in.out>b.in', 'a.out>sel.in', 'b.out>sel.in2', 'sel.out>sw.in', 'sw.out>rev.in', 'rev.out>out.in'],
        ),
        { id: 'u', moduleId: TONE.id },
        [['in', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']],
      )
    const BLOCKS = 1500

    /** `reads`: 0 unwatched; 1 watched, the power and the status read after every block; 2 also twice a block and between a note-on and the next block. */
    const play = (reads: 0 | 1 | 2, voices: number): [Float32Array, Float32Array] => {
      const engine = new Engine(RATE)
      const p = flattenScopes(patch(), [TONE])
      const f = flattenScopes(fx(), [TONE])
      addInstrument(engine, { patch: p.patch, patchScopes: p.scopes, fx: f.patch, fxScopes: f.scopes, voices })
      const peek = (): void => {
        if (reads === 0) return
        engine.power()
        engine.status()
      }
      const between = (): void => {
        if (reads === 2) peek()
      }
      if (reads > 0) engine.apply({ type: 'engine/watchParams', owner: 't' })
      between()
      const set = (graph: 'fx' | 'patch', nodeId: string, paramId: string, value: number): void => engine.apply({ type: 'track/setParam', graph, trackId: 't', nodeId, paramId, value })
      const left = new Float32Array(BLOCK * BLOCKS)
      const right = new Float32Array(BLOCK * BLOCKS)
      for (let b = 0; b < BLOCKS; b++) {
        if (b === 0) noteOn(engine, 'a', 57, 0.3)
        if (b === 10) noteOn(engine, 'b', 64, 0.8)
        if (b === 0 || b === 10) between()
        // Three more notes: steals at four voices and at two.
        if (b === 20) for (const [id, pitch, velocity] of [['c', 67, 0.3], ['d', 70, 0.9], ['e', 72, 0.2]] as const) noteOn(engine, id, pitch, velocity)
        // A switch reversed mid-fade, the selector moved, a use switched in the patch and in the insert graph.
        if (b === 30) set('fx', 'sw', ACTIVE_PARAM, 0)
        if (b === 31) set('fx', 'sw', ACTIVE_PARAM, 1)
        if (b === 40) set('fx', 'sel', 'index', 1)
        if (b === 42) set('patch', 'd', ACTIVE_PARAM, 0)
        if (b === 43) set('patch', 'd', ACTIVE_PARAM, 1)
        if (b === 50) set('fx', 'u', ACTIVE_PARAM, 0)
        if (b === 60) for (const id of ['a', 'b', 'c', 'd', 'e']) noteOff(engine, id, 0)
        if (b === 61) set('fx', 'u', ACTIVE_PARAM, 1)
        if (b === 700) {
          noteOn(engine, 'f', 60, 0.5)
          between()
        }
        if (b === 720) noteOff(engine, 'f', 60)
        // An install of a new insert graph object.
        if (b === 900) {
          const g = flattenScopes(fx(), [TONE])
          engine.apply({ type: 'track/setFx', trackId: 't', graph: g.patch, scopes: g.scopes })
        }
        if (b === 1000) noteOn(engine, 'g', 62, 0.9)
        if (b === 1010) noteOff(engine, 'g', 62)
        engine.render(left.subarray(b * BLOCK, (b + 1) * BLOCK), right.subarray(b * BLOCK, (b + 1) * BLOCK))
        peek()
        between()
      }
      return [left, right]
    }

    for (const voices of [4, 2]) {
      it(`a watched engine read after every block, twice a block and between a note-on and its block renders the bits of an unwatched one (${voices} voices)`, () => {
        const [left, right] = play(0, voices)
        let peak = 0
        for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i] as number))
        expect(peak).toBeGreaterThan(0.01)
        for (const reads of [1, 2] as const) {
          const [l, r] = play(reads, voices)
          let worst = 0
          for (let i = 0; i < left.length; i++) worst = Math.max(worst, Math.abs((left[i] as number) - (l[i] as number)), Math.abs((right[i] as number) - (r[i] as number)))
          expect([reads, worst]).toEqual([reads, 0])
        }
      })
    }
  })
})
