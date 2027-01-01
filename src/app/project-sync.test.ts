import { afterEach, expect, it, vi } from 'vitest'
import type { AudioHost } from '@audio'
import { type ControlTarget, type EngineCommand, type InstrumentTrack, type Patch, type Project, createDemoProject, createEmptyProject, noteGraphFrom, setTrackVolume } from '@core'
import { useControlStore, usePersistenceStore, useProjectStore, useStatusStore, watchOwner } from '@state'
import { connectEngine } from './project-sync'

let disconnect: (() => void) | undefined
afterEach(() => {
  disconnect?.()
  disconnect = undefined
  useControlStore.setState({ overrides: [], playback: [] })
  useStatusStore.setState({ status: null, audioFailure: null })
})

it('keeps startup failure visible in app state and unsubscribes on disconnect', () => {
  const failureListeners = new Set<(error: Error) => void>()
  const host = {
    send: vi.fn(),
    recordingPosition: () => undefined,
    onStatus: () => () => {},
    onSampleRate: (listener: (rate: number) => void) => { listener(48000); return () => {} },
    onFailure: (listener: (error: Error) => void) => {
      failureListeners.add(listener)
      return () => failureListeners.delete(listener)
    },
  } as unknown as AudioHost
  disconnect = connectEngine(host)

  for (const listener of failureListeners) listener(new Error('prepare failed'))
  expect(useStatusStore.getState().audioFailure).toBe('Audio failed to start—reload to retry')
  usePersistenceStore.getState().notify('error', 'Another error')
  expect(useStatusStore.getState().audioFailure).toBe('Audio failed to start—reload to retry')

  disconnect()
  disconnect = undefined
  useStatusStore.getState().setAudioFailure('')
  for (const listener of failureListeners) listener(new Error('late failure'))
  expect(useStatusStore.getState().audioFailure).toBe('')
})

it('asks the engine for the watched owner\'s modulated parameters while a view shows them, and for none after', () => {
  const host = { send: vi.fn(), recordingPosition: () => undefined, onStatus: () => () => {}, onSampleRate: (listener: (rate: number) => void) => { listener(48000); return () => {} }, onFailure: () => () => {} } as unknown as AudioHost
  const asked = () => vi.mocked(host.send).mock.calls.map(([command]) => command).filter((command) => command.type === 'engine/watchParams')
  const early = watchOwner('a')
  disconnect = connectEngine(host)
  expect(asked()).toEqual([{ type: 'engine/watchParams', owner: 'a' }]) // a view open before the engine connects
  const later = watchOwner('b')
  later()
  early()
  expect(asked()).toEqual([
    { type: 'engine/watchParams', owner: 'a' },
    { type: 'engine/watchParams', owner: 'b' },
    { type: 'engine/watchParams', owner: 'a' },
    { type: 'engine/watchParams', owner: null },
  ])
})

it('sends the project once the host knows its sample rate, every graph as its plan compiled at that rate, and each edit after', () => {
  let giveRate: ((rate: number) => void) | undefined
  const host = {
    send: vi.fn(),
    recordingPosition: () => undefined,
    onStatus: () => () => {},
    onSampleRate: (listener: (rate: number) => void) => { giveRate = listener; return () => { giveRate = undefined } },
    onFailure: () => () => {},
  } as unknown as AudioHost
  const project = createDemoProject()
  useProjectStore.getState().resetProject(project)
  disconnect = connectEngine(host)
  const sent = () => vi.mocked(host.send).mock.calls.map(([command]) => command as EngineCommand)
  // Before the rate nothing of the project goes; an edit made meanwhile is in what goes when it comes.
  expect(sent().map((command) => command.type)).toEqual(['transport/metronome'])
  useProjectStore.getState().replaceProject(setTrackVolume(useProjectStore.getState().project, project.tracks[0]!.id, 0.25))
  expect(sent().some((command) => command.type.startsWith('track/'))).toBe(false)
  giveRate!(44100)
  const adds = sent().filter((command) => command.type === 'track/add')
  expect(adds.length).toBe(project.tracks.length)
  for (const add of adds) {
    expect(add).not.toHaveProperty('patch')
    expect(add).not.toHaveProperty('fx')
    expect(add).toHaveProperty('fxPlan')
  }
  const first = adds.find((add) => add.type === 'track/add' && add.trackId === project.tracks[0]!.id)
  expect(first).toMatchObject({ volume: 0.25 })
  const master = sent().find((command) => command.type === 'master/setFx')
  expect(master?.type === 'master/setFx' && master.plan?.stage.nodes[0]?.setups[0]?.sampleRate).toBe(44100)
  expect(sent().filter((command) => command.type === 'automation/configure')).toHaveLength(1)
  // From then on each edit goes as it is made.
  const before = sent().length
  useProjectStore.getState().replaceProject(setTrackVolume(useProjectStore.getState().project, project.tracks[0]!.id, 0.5))
  expect(sent().slice(before).filter((command) => command.type === 'track/setVolume')).toEqual([{ type: 'track/setVolume', trackId: project.tracks[0]!.id, volume: 0.5 }])
})

/** A host whose context is made when the test says (`giveRate`), as the first gesture makes it. */
const deferredHost = () => {
  const rate: { give?: (rate: number) => void } = {}
  const host = {
    send: vi.fn(),
    recordingPosition: () => undefined,
    onStatus: () => () => {},
    onSampleRate: (listener: (rate: number) => void) => { rate.give = listener; return () => { rate.give = undefined } },
    onFailure: () => () => {},
  } as unknown as AudioHost
  const sent = () => vi.mocked(host.send).mock.calls.map(([command]) => command as EngineCommand)
  return { host, sent, giveRate: (sampleRate: number) => rate.give!(sampleRate) }
}

/** One instrument track, `synth`, whose patch has a gain `amp`. */
const synthProject = (extra: Patch['nodes'] = []): Project => {
  const base = createEmptyProject()
  const patch = noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'amp.out>out.in'],
  )
  return { ...base, tracks: [{ ...(base.tracks[0] as InstrumentTrack), id: 'synth', patch: { ...patch, nodes: [...patch.nodes, ...extra] } }] }
}

it('sends an override set before the rate was known in the plan, and tells the engine of it once, after the tracks', () => {
  const { host, sent, giveRate } = deferredHost()
  useProjectStore.getState().resetProject(synthProject())
  disconnect = connectEngine(host)
  const amp: ControlTarget = { kind: 'graph', owner: { kind: 'track', trackId: 'synth' }, domain: 'patch', path: [], nodeId: 'amp', nodeType: 'gain', paramId: 'gain' }
  expect(useControlStore.getState().setOverride(amp, 0.7).status).toBe('available')
  expect(sent().some((command) => command.type === 'automation/overrides' || command.type === 'track/add')).toBe(false)
  giveRate(44100)
  const commands = sent()
  const add = commands.find((command) => command.type === 'track/add' && command.trackId === 'synth')
  if (add?.type !== 'track/add' || add.kind !== 'instrument') throw new Error('no instrument added')
  const node = [...add.plan!.global.nodes, ...add.plan!.voice.nodes, ...add.plan!.shared.nodes].find((each) => each.id === 'amp')!
  expect(node.values[0]).toBe(0.7)
  const overrides = commands.filter((command) => command.type === 'automation/overrides')
  expect(overrides).toHaveLength(1)
  expect(overrides[0]).toMatchObject({ revision: 2, values: [{ target: amp, value: 0.7 }] })
  expect(commands.indexOf(overrides[0]!)).toBeGreaterThan(commands.indexOf(add))
})

it('keeps the app and the host running when a graph fails to compile, and sends the whole project once it compiles again', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { host, sent, giveRate } = deferredHost()
    // A node of a type no definition has: loading drops it (`sanitizePatch`), so only a project made in code holds one.
    useProjectStore.getState().resetProject(synthProject([{ id: 'bad', type: 'no-such-node', x: 0, y: 0, params: {} }]))
    disconnect = connectEngine(host)
    expect(() => giveRate(48000)).not.toThrow()
    expect(error).toHaveBeenCalledWith('The project could not be sent to the audio engine', expect.any(Error))
    // Nothing that describes tracks goes ahead of them: no automation either.
    expect(sent().some((command) => command.type === 'track/add' || command.type === 'master/setFx' || command.type === 'automation/configure')).toBe(false)
    // The store's own update goes on; the next state that compiles is sent whole, from nothing, and its automation after it.
    expect(() => useProjectStore.getState().replaceProject(synthProject())).not.toThrow()
    const commands = sent()
    const adds = commands.filter((command) => command.type === 'track/add')
    expect(adds.map((command) => command.type === 'track/add' && command.trackId)).toEqual(['synth'])
    expect(commands.filter((command) => command.type === 'master/setFx')).toHaveLength(1)
    const configures = commands.filter((command) => command.type === 'automation/configure')
    expect(configures).toHaveLength(1)
    expect(commands.indexOf(configures[0]!)).toBeGreaterThan(commands.indexOf(adds[0]!))
  } finally {
    error.mockRestore()
  }
})
