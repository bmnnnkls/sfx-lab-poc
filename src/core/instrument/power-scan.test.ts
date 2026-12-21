import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM } from '../dsp'
import { Engine } from '../engine'
import { type ModuleDefinition, type Patch, type PatchConnection, createDefaultFxGraph, createDefaultNoteGraph, flattenScopes, noteGraphFrom, powerNodeKey } from '../patch'
import { type VoiceSettings, defaultVoiceSettings } from '../project'
import type { RunningNode, RunningStage } from './executor'
import { PART_BYPASS, PART_IDLE, PART_OFF, PART_RUNNING, PART_SLEEPING, PART_UNFED, PART_UNHEARD, PART_UNREAD, switchOn } from './power'
import { REASON_ASLEEP, REASON_DORMANT, REASON_GATED, REASON_UNHEARD, SKIP_WORK as CLEAR } from './suspend'
import { FRESH, OFF, RUNNING, type RunningSwitch, SILENT_QUIET, SWITCH_HUSH, SWITCH_STATE, hushOf } from './switch'

/*
 * The read of the power states (`power.ts`) looks at a copy's byte of reasons before its switches, because that is cheaper.
 * This file holds it to the plain scan it replaced, kept here as `plainScan`: for every voice node, the two must give the same code.
 * The states come from play (notes, steals, releases, switches, installs) and from scrambling what the read looks at.
 */

const RATE = 48000
const BLOCK = 128
/** `suspend.ts`'s own bit for a stopped node, which it does not export. */
const STOPPED = 16

// ---------------------------------------------------------------------------------------------------------------------------------
// The plain scan

interface SeenVoice {
  readonly active: boolean
  readonly released: boolean
  readonly laneStages: readonly RunningStage[]
}

/** The deliberate mistakes the states must be able to show. */
type Mistake = 'none' | 'a lane skipped' | 'only the newest voice' | 'released voices left out' | 'no voices looked at'

/** Node `n` in one copy, as the read did it before: its switch, the uses around it, then its byte. `bypassed`: per use, whether it bypasses. */
const plainCopy = (stage: RunningStage, n: number, bypassed: ReadonlySet<string>): number => {
  const node = stage.nodes[n] as RunningNode
  const sw = node.switch
  if (sw !== null && !switchOn(node, sw)) return sw.spec.bypass ? PART_BYPASS : PART_OFF
  const scopes = stage.scopes
  const around = scopes?.around[n]
  if (scopes !== null && around !== null && around !== undefined)
    for (const s of around) {
      const use = scopes.nodes[s] as RunningNode
      if (!switchOn(use, scopes.switches[s] as RunningSwitch)) return bypassed.has(use.id) ? PART_BYPASS : PART_OFF
    }
  const byte = n < stage.reasons.length ? (stage.reasons[n] as number) : 0
  if ((byte & REASON_UNHEARD) !== 0) return PART_UNHEARD
  if ((byte & REASON_DORMANT) !== 0) return PART_UNREAD
  if ((byte & REASON_ASLEEP) !== 0) return sw !== null && hushOf(sw) === SILENT_QUIET ? PART_SLEEPING : PART_UNFED
  return PART_RUNNING
}

/** The voice nodes' codes while a voice sounds, every copy read in full for a node dormant or stopped in the newest. */
const plainScan = (voices: readonly SeenVoice[], newest: number, bypassed: ReadonlySet<string>, mistake: Mistake = 'none'): number[] => {
  const lead = (voices[newest] as SeenVoice).laneStages[0] as RunningStage
  return lead.nodes.map((_, n) => {
    const code = plainCopy(lead, n, bypassed)
    if (code !== PART_UNREAD && code !== PART_UNFED && code !== PART_SLEEPING) return code
    if (mistake === 'no voices looked at') return code
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as SeenVoice
      if (!voice.active) continue
      if (mistake === 'only the newest voice' && v !== newest) continue
      if (mistake === 'released voices left out' && voice.released) continue
      for (let l = 0; l < voice.laneStages.length; l++) {
        if (mistake === 'a lane skipped' && l === voice.laneStages.length - 1 && l > 0) continue
        if (plainCopy(voice.laneStages[l] as RunningStage, n, bypassed) === PART_RUNNING) return PART_RUNNING
      }
    }
    return code
  })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The graphs

const withUse = (patch: Patch, use: { id: string; moduleId: string; params?: Record<string, number>; whenInactive?: 'bypass' }, wires: ReadonlyArray<readonly [string, string, string, string]>): Patch => ({
  nodes: [...patch.nodes, { id: use.id, type: 'module', moduleId: use.moduleId, x: 0, y: 0, params: use.params ?? {}, ...(use.whenInactive === undefined ? {} : { whenInactive: use.whenInactive }) }],
  connections: [...patch.connections, ...wires.map(([from, fromPort, to, toPort], k): PatchConnection => ({ id: `${use.id}-w${k}`, from: { node: from, port: fromPort }, to: { node: to, port: toPort } }))],
})

const INNER: ModuleDefinition = {
  id: 'scan-inner',
  name: 'Inner',
  patch: noteGraphFrom([{ id: 'f', type: 'filter', params: { cutoff: 1500 } }], []),
  inputs: [{ id: 'in', label: 'In', inner: { node: 'f', port: 'in' } }],
  outputs: [{ id: 'out', label: 'Out', inner: { node: 'f', port: 'out' } }],
  knobs: [],
}
const OUTER: ModuleDefinition = {
  id: 'scan-outer',
  name: 'Outer',
  patch: withUse(noteGraphFrom([{ id: 'g', type: 'gain' }], []), { id: 'in', moduleId: INNER.id }, [['g', 'out', 'in', 'in']]),
  inputs: [{ id: 'in', label: 'In', inner: { node: 'g', port: 'in' } }],
  outputs: [{ id: 'out', label: 'Out', inner: { node: 'in', port: 'out' } }],
  knobs: [],
}
const MODULES = [INNER, OUTER]

/**
 * Two velocity layers on a selector, each oscillator in a filter; layer A's filter in nested uses. An oscillator switched by the lane
 * (on above 0, so a lane has it on and another off) with a filter after it; an oscillator wired to nothing; an LFO read only by a filter
 * stored off; a use bypassed while inactive. `variant` is the node ids' suffix, so an install keeps some nodes and makes others.
 */
const layered = (variant: string): Patch => {
  const base = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'oscA', type: 'oscillator', params: { waveform: 1 } },
      { id: 'fA', type: 'filter', params: { cutoff: 1200 } },
      { id: `oscB${variant}`, type: 'oscillator', params: { waveform: 0 } },
      { id: 'fB', type: 'filter', params: { cutoff: 800 } },
      { id: 'sel', type: 'audioSelector' },
      { id: 'zero', type: 'constant', params: { value: 0 } },
      { id: 'above', type: 'compare' },
      { id: 'laneOsc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'laneF', type: 'filter', params: { cutoff: 900 } },
      { id: 'lone', type: 'oscillator' },
      { id: 'lfo', type: 'lfo' },
      { id: 'mute', type: 'filter', params: { [ACTIVE_PARAM]: 0 } },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.6, release: 0.03 } },
      { id: 'amp', type: 'gain', params: { gain: 0.1 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.velocity>sel.param:index', 'note.pitch>oscA.param:pitch', `note.pitch>oscB${variant}.param:pitch`,
      `oscB${variant}.out>fB.in`, 'fB.out>sel.in2', 'sel.out>amp.in',
      'note.lane>above.a', 'zero.out>above.b', `above.out>laneOsc.param:${ACTIVE_PARAM}`, 'laneOsc.out>laneF.in', 'laneF.out>amp.in',
      'lfo.out>mute.param:cutoff', 'amp.out>mute.in', 'mute.out>out.in',
      'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in',
    ],
  )
  const nested = withUse(base, { id: 'u', moduleId: OUTER.id }, [['oscA', 'out', 'u', 'in'], ['u', 'out', 'fA', 'in'], ['fA', 'out', 'sel', 'in']])
  return withUse(nested, { id: 'w', moduleId: INNER.id, whenInactive: 'bypass' }, [['amp', 'out', 'w', 'in'], ['w', 'out', 'out', 'in']])
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The engine, and the comparison

/** A seeded generator (mulberry32): the same states every run. */
const rng = (seed: number) => {
  let a = seed
  return (): number => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Seen {
  readonly voices: readonly SeenVoice[]
  readonly pool: { newest(): number }
  powerKeys(domain: 'patch', into: string[]): void
  readPower(into: Uint8Array, offset: number): number
  readonly shared: RunningStage
  readonly global: RunningStage
}
const instrumentOf = (engine: Engine): Seen => (engine as unknown as { tracks: Map<string, { instrument: Seen }> }).tracks.get('t')!.instrument

/** Per mistake, how many comparisons it would have failed; per code, how many times the scan gave it. */
const caught: Record<Mistake, number> = { none: 0, 'a lane skipped': 0, 'only the newest voice': 0, 'released voices left out': 0, 'no voices looked at': 0 }
const seen: Record<number, number> = {}
let compared = 0

/** The codes the instrument gives now against the plain scan's; `where` names the state in a failure. */
const compare = (instrument: Seen, where: string): void => {
  const keys: string[] = []
  instrument.powerKeys('patch', keys)
  const codes = new Uint8Array(keys.length)
  instrument.readPower(codes, 0)
  const newest = instrument.pool.newest()
  if (newest < 0) return
  const voice = instrument.voices[newest] as SeenVoice
  const bypassed = new Set<string>()
  for (const stage of [instrument.global, instrument.shared, voice.laneStages[0] as RunningStage])
    stage.scopes?.switches.forEach((sw, s) => sw.spec.bypass && bypassed.add((stage.scopes!.nodes[s] as RunningNode).id))
  const first = instrument.global.nodes.length + instrument.shared.nodes.length
  const wanted = plainScan(instrument.voices, newest, bypassed)
  expect([where, ...codes.subarray(first, first + wanted.length)]).toEqual([where, ...wanted])
  wanted.forEach((code) => (seen[code] = (seen[code] ?? 0) + 1))
  compared++
  for (const mistake of ['a lane skipped', 'only the newest voice', 'released voices left out', 'no voices looked at'] as const)
    if (plainScan(instrument.voices, newest, bypassed, mistake).some((code, n) => code !== wanted[n])) caught[mistake]++
}

const settings = (count: number, lanes: number): VoiceSettings => ({ ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings(count).unison, lanes } })

const start = (count: number, lanes: number): Engine => {
  const engine = new Engine(RATE)
  const flat = flattenScopes(layered(''), MODULES)
  engine.apply({
    type: 'track/add', kind: 'instrument', trackId: 't', patch: flat.patch, patchScopes: flat.scopes, noteGraph: createDefaultNoteGraph(),
    fx: createDefaultFxGraph(), clips: [], volume: 1, voices: settings(count, lanes),
  })
  return engine
}
const render = (engine: Engine, blocks = 1): void => {
  for (let b = 0; b < blocks; b++) engine.render(new Float32Array(BLOCK), new Float32Array(BLOCK))
}

describe('the power read against the plain scan', () => {
  for (const lanes of [1, 3, 4])
    for (const count of [1, 2, 4, 32])
      it(`over play: notes, steals, releases, switches, uses, selectors, installs (${count} voices, ${lanes} lanes)`, () => {
        const random = rng(count * 100 + lanes)
        const engine = start(count, lanes)
        const held: string[] = []
        const switches = ['laneOsc', 'fA', 'fB', 'u', 'u/in', 'w', 'mute', 'sel', 'amp']
        let next = 0
        compare(instrumentOf(engine), 'no voice')
        for (let b = 0; b < 320; b++) {
          const roll = random()
          if (roll < 0.25) {
            const id = `n${next++}`
            held.push(id)
            engine.apply({ type: 'track/noteOn', trackId: 't', note: { sourceId: 'test', channel: 0, noteId: id }, pitch: 40 + Math.floor(random() * 40), velocity: random() < 0.5 ? 0.3 : 0.8 })
          } else if (roll < 0.4 && held.length > 0) engine.apply({ type: 'track/noteOff', trackId: 't', note: { sourceId: 'test', channel: 0, noteId: held.splice(Math.floor(random() * held.length), 1)[0] as string } })
          else if (roll < 0.6) engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: switches[Math.floor(random() * switches.length)] as string, paramId: ACTIVE_PARAM, value: random() < 0.5 ? 0 : 1 })
          else if (roll < 0.62 && b > 20) {
            const flat = flattenScopes(layered(random() < 0.5 ? '' : 'x'), MODULES)
            engine.apply({ type: 'track/setPatch', trackId: 't', patch: flat.patch, scopes: flat.scopes })
          }
          compare(instrumentOf(engine), `block ${b} before`)
          render(engine)
          compare(instrumentOf(engine), `block ${b} after`)
        }
      })

  for (const lanes of [1, 3, 4])
    for (const count of [1, 2, 8, 32])
      it(`over scrambled bytes, switches and voices (${count} voices, ${lanes} lanes)`, () => {
        const random = rng(7000 + count * 10 + lanes)
        const engine = start(count, lanes)
        for (let k = 0; k < count; k++) engine.apply({ type: 'track/noteOn', trackId: 't', note: { sourceId: 'test', channel: 0, noteId: `n${k}` }, pitch: 40 + k, velocity: k % 2 ? 0.3 : 0.8 })
        render(engine, 3)
        const instrument = instrumentOf(engine)
        const voices = instrument.voices as Array<{ active: boolean; released: boolean; laneStages: readonly RunningStage[] }>
        const newest = instrument.pool.newest()
        // A gated node's real byte also holds `STOPPED`, and `CLEAR` until its next skipped turn. The read must take neither for a reason.
        const gated = [REASON_GATED | STOPPED, REASON_GATED | STOPPED | CLEAR]
        const bytes = [0, 0, REASON_DORMANT, REASON_ASLEEP, REASON_UNHEARD, REASON_GATED, ...gated, REASON_GATED | REASON_DORMANT, REASON_DORMANT | REASON_ASLEEP, 128]
        const stops = [REASON_DORMANT, REASON_ASLEEP, REASON_ASLEEP]
        for (let round = 0; round < 60; round++) {
          // Nothing is rendered from here on, so a state no block would leave can still be read. `cold`: how likely a byte is set. In every
          // third round nearly every byte holds a reason and nearly every switch is on, so some nodes run in no copy or in one only.
          const still = round % 3 === 0
          const cold = still ? 0.995 : random()
          const choice = still ? stops : bytes
          voices.forEach((voice, v) => {
            voice.active = v === newest || random() < 0.8
            voice.released = v !== newest && random() < 0.5
            for (const stage of voice.laneStages) {
              for (let n = 0; n < stage.reasons.length; n++) stage.reasons[n] = random() < cold ? (choice[Math.floor(random() * choice.length)] as number) : 0
              for (const node of [...stage.nodes, ...(stage.scopes?.nodes ?? [])]) {
                const sw = node.switch
                if (sw === null) continue
                sw.state[SWITCH_STATE] = (still && random() < 0.95 ? RUNNING : Math.floor(random() * 4)) + (random() < 0.2 ? FRESH : 0)
                sw.state[SWITCH_HUSH] = Math.floor(random() * 3)
              }
              if (stage.scopes !== null) for (const sw of stage.scopes.switches) (sw as RunningSwitch).state[SWITCH_STATE] = random() < (still ? 0.97 : 0.7) ? RUNNING : OFF
            }
          })
          compare(instrument, `round ${round}`)
        }
      })

  it('the comparisons reach every code but idle, and each deliberate mistake would have been caught', () => {
    expect(compared).toBeGreaterThan(5000)
    for (const code of [PART_RUNNING, PART_OFF, PART_BYPASS, PART_UNHEARD, PART_UNREAD, PART_UNFED, PART_SLEEPING]) expect([code, (seen[code] ?? 0) > 100]).toEqual([code, true])
    expect(PART_IDLE in seen).toBe(false)
    for (const mistake of ['a lane skipped', 'only the newest voice', 'released voices left out', 'no voices looked at'] as const) expect([mistake, caught[mistake] > 20]).toEqual([mistake, true])
  })

  it('the keys are the nodes\' in the order the scan reads them', () => {
    const engine = start(1, 1)
    const instrument = instrumentOf(engine)
    const keys: string[] = []
    instrument.powerKeys('patch', keys)
    const stages = [...instrument.global.nodes, ...instrument.shared.nodes, ...((instrument.voices[0] as SeenVoice).laneStages[0] as RunningStage).nodes]
    expect(keys.slice(0, stages.length)).toEqual(stages.map((node) => powerNodeKey('patch', node.id)))
  })
})
