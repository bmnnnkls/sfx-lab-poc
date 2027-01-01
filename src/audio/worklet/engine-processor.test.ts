import { afterEach, expect, it, vi } from 'vitest'
import type { WorkletMessage, HostMessage } from '../protocol'
import { RecordingClock } from '../recording-clock'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); vi.doUnmock('./prepare-engine') })
it('anchors tempo/transport changes at quantum start and periodic beat status at quantum end', async () => {
  const messages: WorkletMessage[] = []
  class Shell {
    port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) }
  }
  let Processor: new () => Shell & { engine: import('@core').Engine; process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.stubGlobal('sampleRate', 8000); vi.stubGlobal('currentTime', 10)
  vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const processor = new Processor(), output = [[new Float32Array(128), new Float32Array(128)]]
  processor.port.onmessage({ data: { kind: 'command', command: { type: 'transport/play' } } })
  processor.port.onmessage({ data: { kind: 'prepare' } })
  messages.length = 0
  const fullStatus = vi.spyOn(processor.engine, 'status')
  const clockSnapshot = vi.spyOn(processor.engine, 'clock')
  processor.process([], output)
  expect(clockSnapshot).toHaveBeenCalledTimes(1)
  expect(fullStatus).toHaveBeenCalledTimes(1)
  expect(messages[0]).toMatchObject({ kind: 'clock', audioTime: 10, clock: { beat: 0, tempo: 120, playing: true } })
  expect(messages[1]).toMatchObject({ audioTime: 10.016, status: { beat: 0.032, tempo: 120 } })
  vi.stubGlobal('currentTime', 10.016)
  processor.port.onmessage({ data: { kind: 'command', command: { type: 'transport/setTempo', bpm: 60 } } })
  processor.process([], output)
  expect(fullStatus).toHaveBeenCalledTimes(2)
  expect(messages[2]).toMatchObject({ kind: 'clock', audioTime: 10.016, clock: { beat: 0.032, tempo: 60 } })
  const clock = new RecordingClock()
  for (const message of messages) {
    if (message.kind === 'clock') clock.update(message.clock, message.audioTime)
    else if (message.kind === 'status') clock.update(message.status, message.audioTime!)
  }
  expect(clock.beat(10.012)).toBeCloseTo(0.024)
  expect(clock.beat(10.024)).toBeCloseTo(0.04)
})

for (const rate of [8000, 44100, 48000, 96000]) it(`prepares only a throwaway engine; retains first live note, helper clock and assets at ${rate} Hz`, async () => {
  const { Engine, createEmptyProject, noteGraphFrom, diffProject } = await import('@core')
  const messages: WorkletMessage[] = []
  class Shell {
    port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) }
  }
  let Processor: new () => Shell & { engine: InstanceType<typeof Engine>; process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.stubGlobal('sampleRate', rate); vi.stubGlobal('currentTime', 10)
  vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const p = createEmptyProject(), t = p.tracks[0]!
  if (t.kind !== 'instrument') throw Error('instrument fixture')
  const noteGraph = noteGraphFrom([{ id: 'live', type: 'clipNotes' }, { id: 'v', type: 'control', params: { value: 0 } }, { id: 's', type: 'smooth', params: { time: .01 } }, { id: 'tr', type: 'transpose' }, { id: 'out', type: 'noteOut' }], ['v.out>s.in','s.out>tr.param:semitones','live.out>tr.in','tr.out>out.in'])
  const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: t.id }, domain: 'notes' as const, path: [], nodeId: 'v', nodeType: 'control', paramId: 'value' }
  const project = { ...p, tracks: [{ ...t, noteGraph, clips: [{ id: 'c', name: 'install', lengthBeats: 4, notes: [], automation: [{ id: 'l', enabled: false, target, points: [] }] }] }] }
  // The plan form, as the host sends it: the worklet's engines are strict (ADR-0010 rule 1).
  const commands = diffProject(null, project, true, { sampleRate: rate }), address = { sourceId: 'keyboard', channel: 2, noteId: 'held' }
  const asset = new Float32Array([.1,.2,.3,.4]), savedAsset = asset.slice()
  commands.push({ type: 'sample/add', sample: { id: 'asset', sampleRate: rate, channels: [asset] } }, { type: 'track/noteOn', trackId: t.id, note: address, pitch: 60, velocity: .5 })
  const processor = new Processor(), reference = new Engine(rate)
  for (const command of commands) { processor.port.onmessage({ data: { kind: 'command', command } }); reference.apply(command) }
  const allRenders = vi.spyOn(Engine.prototype, 'render')
  const before = processor.engine.status(), realRenders = () => allRenders.mock.contexts.filter(context=>context === processor.engine).length
  const output = [[new Float32Array(128).fill(3), new Float32Array(128).fill(3)]]
  processor.process([], output)
  expect(realRenders()).toBe(0); expect(output[0]![0]!.every(v=>v === 0)).toBe(true)
  processor.port.onmessage({ data: { kind: 'prepare' } })
  const primingCalls = allRenders.mock.calls.length
  expect(primingCalls).toBeGreaterThan(0)
  processor.port.onmessage({ data: { kind: 'prepare' } }) // readiness is idempotent; never renders the real engine
  expect(realRenders()).toBe(0)
  expect(allRenders).toHaveBeenCalledTimes(primingCalls)
  expect(processor.engine.status()).toEqual(before)
  expect(asset).toEqual(savedAsset)
  expect(messages.filter(m=>m.kind === 'ready')).toHaveLength(2)
  const change = { type: 'track/setParam' as const, trackId: t.id, graph: 'notes' as const, nodeId: 'v', paramId: 'value', value: 1 }
  processor.port.onmessage({ data: { kind: 'command', command: change } }); reference.apply(change)
  const { tracks, sources } = processor.engine as unknown as { tracks: Map<string, { apply(events: import('../../core/session').NoteEvents, row: number): void }>; sources: { live(sourceId: string): number } }
  const runtime = tracks.get(t.id)!
  // Every note the track runs, as an object taken when it runs (its list is reused).
  const notes: import('../../core/session').NoteEvent[] = []
  const apply = runtime.apply.bind(runtime)
  vi.spyOn(runtime, 'apply').mockImplementation((events, row) => { notes.push(events.eventAt(row)); apply(events, row) })
  for (const n of [1,97,128,173]) {
    const l = new Float32Array(n), r = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n)
    processor.process([], [[l,r]]); reference.render(a,b)
    expect(l).toEqual(a); expect(r).toEqual(b)
  }
  const on = notes.find(e=>e.kind === 'noteOn')
  // The keyboard's source number, its channel, and the track's first press (I4a decision 17).
  expect(on).toMatchObject({ kind: 'noteOn', pitch: 61, identity: { source: sources.live('keyboard'), channel: 2, origin: 1, place: 0 } })
  const off = { type: 'track/noteOff' as const, trackId: t.id, note: address }
  processor.port.onmessage({ data: { kind: 'command', command: off } }); reference.apply(off)
  const l = new Float32Array(173), r = new Float32Array(173), a = new Float32Array(173), b = new Float32Array(173)
  processor.process([], [[l,r]]); reference.render(a,b)
  expect(l).toEqual(a); expect(r).toEqual(b)
  const released = notes.find(e=>e.kind === 'noteOff')
  expect(released?.identity).toEqual(on?.identity)
  expect(released).toMatchObject({ kind: 'noteOff', pitch: 61 })
})

it('keeps the real engine silent and unadvanced after preparation fails, including duplicate requests', async () => {
  const { Engine } = await import('@core')
  const prime = vi.fn(() => { throw Error('prime failed') })
  vi.doMock('./prepare-engine', () => ({ prepareEngine: prime }))
  const messages: WorkletMessage[] = []
  class Shell { port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) } }
  let Processor: new () => Shell & { engine: InstanceType<typeof Engine>; process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.stubGlobal('sampleRate', 8000); vi.stubGlobal('currentTime', 0); vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const processor = new Processor(), render = vi.spyOn(processor.engine, 'render')
  processor.port.onmessage({ data: { kind: 'prepare' } }); processor.port.onmessage({ data: { kind: 'prepare' } })
  const l = new Float32Array(128).fill(3), r = l.slice()
  processor.process([], [[l,r]])
  expect(prime).toHaveBeenCalledTimes(1)
  expect(render).not.toHaveBeenCalled()
  expect(l.every(v=>v === 0) && r.every(v=>v === 0)).toBe(true)
  expect(messages).toEqual([{ kind: 'preparation-error', message: 'prime failed' }, { kind: 'preparation-error', message: 'prime failed' }])
})

it("stamps a loop jump with its own frame's time, so the recording clock follows it", async () => {
  const messages: WorkletMessage[] = []
  class Shell {
    port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) }
  }
  let Processor: new () => Shell & { process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.stubGlobal('sampleRate', 8000); vi.stubGlobal('currentTime', 10)
  vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const processor = new Processor(), output = [[new Float32Array(128), new Float32Array(128)]]
  const send = (command: import('@core').EngineCommand) => processor.port.onmessage({ data: { kind: 'command', command } })
  processor.port.onmessage({ data: { kind: 'prepare' } })
  // 120 bpm at 8 kHz: 4000 frames a beat, so the loop's end (0.02) is 80 frames in.
  send({ type: 'arrangement/setLoop', loop: { from: 0, to: 0.02 } })
  send({ type: 'arrangement/play', fromBeat: 0 })
  messages.length = 0
  processor.process([], output)
  const clocks = messages.filter((message) => message.kind === 'clock')
  expect(clocks[0]).toMatchObject({ audioTime: 10, clock: { beat: 0, playing: true } })
  expect(clocks[1]).toMatchObject({ audioTime: 10.01, clock: { beat: 0, playing: true } })
  const clock = new RecordingClock()
  for (const message of messages) {
    if (message.kind === 'clock') clock.update(message.clock, message.audioTime)
    else if (message.kind === 'status') clock.update(message.status, message.audioTime!)
  }
  expect(clock.beat(10.005)).toBeCloseTo(0.01)
  expect(clock.beat(10.012)).toBeCloseTo(0.004)
})

it("stamps the start after a count-in with its own frame's time, and the clock runs through the count-in", async () => {
  const messages: WorkletMessage[] = []
  class Shell {
    port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) }
  }
  let Processor: new () => Shell & { process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.resetModules()
  vi.stubGlobal('sampleRate', 8000); vi.stubGlobal('currentTime', 10)
  vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const processor = new Processor(), output = [[new Float32Array(128), new Float32Array(128)]]
  const send = (command: import('@core').EngineCommand) => processor.port.onmessage({ data: { kind: 'command', command } })
  processor.port.onmessage({ data: { kind: 'prepare' } })
  // 97 bpm at 8 kHz: a bar is 19793.8 frames, so the start is frame 19794, 82 frames into the 155th call.
  send({ type: 'transport/setTempo', bpm: 97 })
  send({ type: 'transport/countIn', bars: 1, then: { type: 'transport/play' } })
  messages.length = 0
  for (let call = 0; call < 170; call++) {
    vi.stubGlobal('currentTime', 10 + (call * 128) / 8000)
    processor.process([], output)
  }
  const start = 10 + 19794 / 8000
  expect(messages.filter((message) => message.kind === 'clock').at(-1)).toMatchObject({ audioTime: start, clock: { beat: 0, playing: true } })
  const clock = new RecordingClock()
  for (const message of messages) {
    if (message.kind === 'clock') clock.update(message.clock, message.audioTime)
    else if (message.kind === 'status') clock.update(message.status, message.audioTime!)
  }
  const beat = 60 / 97
  expect(clock.beat(10)).toBeCloseTo(-4)
  expect(clock.beat(start - beat / 8)).toBeCloseTo(-1 / 8, 3)
  expect(clock.beat(start + beat)).toBeCloseTo(1, 3)
})

it('builds every graph at once until prepared, then in slices within the budget; its ready message says whether the scope has performance.now', async () => {
  const { BUILD_UNITS_PER_BLOCK, createEmptyProject, diffProject, defaultVoiceSettings } = await import('@core')
  const messages: WorkletMessage[] = []
  class Shell {
    port = { onmessage: (_event: { data: HostMessage }) => {}, postMessage: (message: WorkletMessage) => messages.push(message) }
  }
  let Processor: new () => Shell & { engine: import('@core').Engine; process(input: Float32Array[][], output: Float32Array[][]): boolean } = undefined!
  vi.stubGlobal('sampleRate', 48000); vi.stubGlobal('currentTime', 0)
  vi.stubGlobal('AudioWorkletProcessor', Shell)
  vi.stubGlobal('registerProcessor', (_name: string, factory: typeof Processor) => { Processor = factory })
  await import('./engine-processor')
  const processor = new Processor()
  const send = (command: import('@core').EngineCommand) => processor.port.onmessage({ data: { kind: 'command', command } })
  const project = createEmptyProject()
  const track = project.tracks[0]!
  if (track.kind !== 'instrument') throw Error('instrument fixture')
  // The host's plan form; before prepare the track is built inside its command.
  for (const command of diffProject(null, project, true, { sampleRate: 48000 })) send(command)
  expect(processor.engine.building.count).toBe(0)
  processor.port.onmessage({ data: { kind: 'prepare' } })
  expect(messages.find((message) => message.kind === 'ready')).toEqual({ kind: 'ready', performanceNow: typeof globalThis.performance?.now })
  // After it, more voices than a block's budget is built across blocks while the running instrument plays on.
  const more = { ...project, tracks: [{ ...track, voices: defaultVoiceSettings(32) }] }
  for (const command of diffProject(project, more, true, { sampleRate: 48000 })) send(command)
  expect(processor.engine.building.count).toBe(1)
  const output = [[new Float32Array(128), new Float32Array(128)]]
  let blocks = 0
  while (processor.engine.building.count > 0 && blocks < 1000) {
    processor.process([], output)
    expect(processor.engine.building.lastUnits).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
    blocks++
  }
  expect(blocks).toBeGreaterThan(1)
  expect(processor.engine.building.count).toBe(0)
})
