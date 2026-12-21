import { afterEach, expect, it, vi } from 'vitest'
import type { HostMessage, WorkletMessage } from './protocol'
import { AudioHost, renderLead } from './audio-host'

afterEach(() => vi.unstubAllGlobals())
const fixture = ({ failResume = false, maxChannelCount, throwingSetter = false }: { failResume?: boolean; maxChannelCount?: number; throwingSetter?: boolean } = {}) => {
  const order: string[] = []
  const sent: HostMessage[] = []
  let contexts = 0
  class Context {
    constructor() { contexts++ }
    sampleRate = 44100
    state = 'running'
    currentTime = 0
    outputLatency = 0.032
    baseLatency = 0.005
    output: { contextTime: number; performanceTime: number } | undefined
    getOutputTimestamp() { return this.output ?? { contextTime: 0, performanceTime: 0 } }
    destination: Record<string, unknown> = throwingSetter
      ? Object.defineProperty({ maxChannelCount }, 'channelCount', { set() { throw new DOMException('too many', 'IndexSizeError') } })
      : { maxChannelCount }
    audioWorklet = { addModule: async () => { order.push('module') } }
    async suspend() { order.push('suspend'); this.state = 'suspended' }
    async resume() { order.push('resume'); if (failResume) throw new Error('resume failed'); this.state = 'running' }
    async close() { order.push('close'); this.state = 'closed' }
  }
  let node!: Node
  let context!: Context
  // Keeps the context the host made, for a test to move its clocks.
  const Tracked = class extends Context { constructor() { super(); context = this } }
  class Node {
    options: unknown
    onprocessorerror?: (event: Event) => void
    port = {
      onmessage: (_event: { data: WorkletMessage }) => {},
      postMessage: (message: HostMessage, transfer: Transferable[] = []) => {
        order.push(message.kind === 'prepare' ? 'prepare' : message.command.type)
        sent.push(structuredClone(message, { transfer: transfer as ArrayBuffer[] }))
      },
    }
    constructor(_context?: unknown, _name?: string, options?: unknown) { node = this; this.options = options }
    connect() { order.push('connect') }
  }
  vi.stubGlobal('AudioContext', Tracked); vi.stubGlobal('AudioWorkletNode', Node)
  return { order, sent, get contexts() { return contexts }, get node() { return node }, get context() { return context } }
}

it('keeps the context suspended and later commands queued until ready; transfers initial samples once', async () => {
  const f = fixture(), host = new AudioHost(), bytes = new Float32Array([.1,.2,.3])
  host.send({ type: 'sample/add', sample: { id: 'asset', sampleRate: 48000, channels: [bytes] } }, [bytes.buffer])
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  expect(bytes.byteLength).toBe(0)
  expect(f.sent[0]).toMatchObject({ kind: 'command', command: { type: 'sample/add', sample: { channels: [new Float32Array([.1,.2,.3])] } } })
  expect(f.order).toEqual(['suspend','module','sample/add','prepare'])
  expect(host.isRunning).toBe(false)
  expect(host.recordingBeat()).toBeUndefined()
  host.send({ type: 'transport/play' })
  expect(f.sent).toHaveLength(2)
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  expect(f.order).toEqual(['suspend','module','sample/add','prepare','transport/play','connect','resume'])
  expect(host.isRunning).toBe(true)
  expect(f.sent.filter(m=>m.kind === 'command' && m.command.type === 'sample/add')).toHaveLength(1)
})

it('gives the context’s sample rate when it makes the context, and queues what that sends behind what was sent before', async () => {
  const f = fixture(), host = new AudioHost(), rates: number[] = []
  host.send({ type: 'transport/metronome', on: false, level: -12 })
  host.onSampleRate((rate) => {
    rates.push(rate)
    host.send({ type: 'transport/setTempo', bpm: 97 })
  })
  expect(rates).toEqual([])
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  expect(rates).toEqual([44100])
  // Before `prepare`, so the worklet replays it through its warm-up engine.
  expect(f.order).toEqual(['suspend', 'module', 'transport/metronome', 'transport/setTempo', 'prepare'])
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  // Known from then on: a listener added later hears it at once.
  const later = vi.fn()
  host.onSampleRate(later)
  expect(later).toHaveBeenCalledExactlyOnceWith(44100)
})

it('starts when a sample-rate listener throws: its failure is its own, logged, not the start’s', async () => {
  const f = fixture(), host = new AudioHost(), failure = vi.fn()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    host.onFailure(failure)
    host.onSampleRate(() => { throw new Error('no plan') })
    const starting = host.start()
    await vi.waitFor(() => expect(f.order).toContain('prepare'))
    f.node.port.onmessage({ data: { kind: 'ready' } })
    await starting
    expect(host.isRunning).toBe(true)
    expect(failure).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith('Sample-rate listener failed', new Error('no plan'))
  } finally {
    error.mockRestore()
  }
})

it('makes preparation failure terminal after sample transfer and safely ignores later actions', async () => {
  const f = fixture(), host = new AudioHost(), failure = vi.fn(), bytes = new Float32Array([.25, .5])
  host.send({ type: 'sample/add', sample: { id: 'asset', sampleRate: 48000, channels: [bytes] } }, [bytes.buffer])
  host.onFailure(failure)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  expect(bytes.byteLength).toBe(0)
  f.node.port.onmessage({ data: { kind: 'preparation-error', message: 'fixture failed' } })
  await starting
  expect(f.order).toEqual(['suspend','module','sample/add','prepare','close'])
  expect(host.isRunning).toBe(false)
  expect(failure).toHaveBeenCalledExactlyOnceWith(new Error('fixture failed'))

  host.send({ type: 'transport/play' })
  await host.start()
  expect(f.contexts).toBe(1)
  expect(f.sent.filter((message) => message.kind === 'command')).toHaveLength(1)
  expect(f.sent.filter((message) => message.kind === 'command').map((message) => message.kind === 'command' ? message.command.type : '')).toEqual(['sample/add'])
  expect(f.order).toEqual(['suspend','module','sample/add','prepare','close'])
  expect(failure).toHaveBeenCalledTimes(1)
})

it('handles a rejected context resume as a terminal failure without rejecting start', async () => {
  const f = fixture({ failResume: true }), host = new AudioHost(), failure = vi.fn()
  host.onFailure(failure)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await expect(starting).resolves.toBeUndefined()
  expect(f.order).toEqual(['suspend','module','prepare','connect','resume','close'])
  expect(host.isRunning).toBe(false)
  expect(failure).toHaveBeenCalledExactlyOnceWith(new Error('resume failed'))
  host.send({ type: 'transport/play' })
  await host.start()
  expect(f.contexts).toBe(1)
  expect(failure).toHaveBeenCalledTimes(1)
})

it('surfaces a processor error that arrives after the host became ready', async () => {
  const f = fixture(), host = new AudioHost(), failure = vi.fn()
  host.onFailure(failure)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  f.node.onprocessorerror?.(new Event('processorerror'))
  await vi.waitFor(() => expect(f.order).toContain('close'))
  expect(host.isRunning).toBe(false)
  expect(failure).toHaveBeenCalledExactlyOnceWith(new Error('Audio engine stopped unexpectedly'))
  host.send({ type: 'transport/play' })
  expect(f.sent.filter((message) => message.kind === 'command')).toHaveLength(0)
})

it('ignores measurement/extension packets without publishing an undefined engine status', async () => {
  const f = fixture(), host = new AudioHost(), status = vi.fn()
  host.onStatus(status)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'capacity-probe' } as unknown as WorkletMessage })
  expect(status).not.toHaveBeenCalled()
  f.node.port.onmessage({ data: { kind: 'ready' } }); await starting
  f.node.port.onmessage({ data: { kind: 'capacity-report' } as unknown as WorkletMessage })
  expect(status).not.toHaveBeenCalled()
})

it('uses compact clock anchors for recording before publishing the end-of-quantum readouts', async () => {
  const f = fixture(), host = new AudioHost(), listener = vi.fn()
  host.onStatus(listener)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } }); await starting
  f.node.port.onmessage({ data: { kind: 'clock', clock: { beat: 4, tempo: 240, playing: true }, audioTime: 0 } })
  expect(host.recordingBeat()).toBe(4)
  expect(listener).not.toHaveBeenCalled()
  const status = { beat: 4 + 128 / 48000 * 4, tempo: 240, playing: true, mode: 'session' as const, peak: .5, peaks: {}, nonFinite: 0, tracks: {}, readouts: {} }
  f.node.port.onmessage({ data: { kind: 'status', status, audioTime: 128 / 48000 } })
  expect(listener).toHaveBeenCalledExactlyOnceWith(status)
  expect(host.recordingBeat()).toBeCloseTo(4)
  f.node.port.onmessage({ data: { kind: 'clock', clock: { beat: 0, tempo: 240, playing: false }, audioTime: 0 } })
  expect(host.recordingBeat()).toBeUndefined()
  expect(listener).toHaveBeenCalledTimes(1)
})

it('reports the output latency, and reads the render clock between the steps of currentTime', async () => {
  const f = fixture(), host = new AudioHost()
  expect(host.outputLatency()).toBe(0)
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } }); await starting
  expect(host.outputLatency()).toBeCloseTo(0.037)
  // A reading that flips for a moment doesn't move it; a lasting change does.
  const status = { beat: 0, tempo: 120, playing: false, mode: 'session' as const, peak: 0, peaks: {}, nonFinite: 0, tracks: {}, readouts: {} }
  for (let i = 0; i < 5; i++) f.node.port.onmessage({ data: { kind: 'status', status, audioTime: 0 } })
  f.context.outputLatency = 0.024
  f.node.port.onmessage({ data: { kind: 'status', status, audioTime: 0 } })
  expect(host.outputLatency()).toBeCloseTo(0.037)
  for (let i = 0; i < 10; i++) f.node.port.onmessage({ data: { kind: 'status', status, audioTime: 0 } })
  expect(host.outputLatency()).toBeCloseTo(0.029)
  // 120 BPM from beat 0 at audio time 0; currentTime has just stepped to 0.1, heard 33 ms later.
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  f.node.port.onmessage({ data: { kind: 'clock', clock: { beat: 0, tempo: 120, playing: true }, audioTime: 0 } })
  f.context.currentTime = 0.1
  f.context.output = { contextTime: 0.1 - 0.033, performanceTime: now }
  expect(host.recordingBeat()).toBeCloseTo(0.2)
  // 4 ms later currentTime hasn't moved, but the render clock has.
  now += 4
  expect(host.recordingBeat()).toBeCloseTo(0.208)
  expect(host.recordingBeat(4)).toBeCloseTo(0.2)
  // Without an output timestamp, currentTime itself.
  f.context.output = undefined
  expect(host.recordingBeat()).toBeCloseTo(0.2)
  vi.restoreAllMocks()
})

it('takes the render lead from the spread of readings, not an outlier', () => {
  // Readings spread evenly over a 5.33 ms step below a true lead of 33 ms, and one late callback 8 ms over.
  const readings = Array.from({ length: 63 }, (_, i) => 0.033 - ((i * 7) % 63) / 63 * 0.00533)
  // Within a millisecond, where the largest reading would be 8 ms off.
  expect(Math.abs(renderLead(readings) - 0.033)).toBeLessThan(0.001)
  expect(Math.abs(renderLead([...readings, 0.041]) - 0.033)).toBeLessThan(0.001)
  expect(renderLead([0.03, 0.031])).toBe(0.031)
})

it('asks the destination for two explicit, discrete channels and gives the worklet node its output channels only', async () => {
  const f = fixture({ maxChannelCount: 8 }), host = new AudioHost()
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  expect(f.node.options).toEqual({ outputChannelCount: [2] })
  expect(f.context.destination).toMatchObject({ channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete' })
  const statuses: unknown[] = []
  host.onStatus((status) => statuses.push(status))
  f.node.port.onmessage({ data: { kind: 'status', status: { playing: false } as never } })
  expect(statuses[0]).not.toHaveProperty('outputDownmix')
})

it('leaves the destination alone and reports outputDownmix when the device has fewer channels than the request', async () => {
  const f = fixture({ maxChannelCount: 1 }), host = new AudioHost()
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  expect(f.node.options).toEqual({ outputChannelCount: [2] })
  expect(f.context.destination).not.toHaveProperty('channelCount')
  const statuses: unknown[] = []
  host.onStatus((status) => statuses.push(status))
  f.node.port.onmessage({ data: { kind: 'status', status: { playing: false } as never } })
  expect(statuses[0]).toMatchObject({ outputDownmix: true })
})

it('leaves the destination alone when it has no usable maxChannelCount', async () => {
  const f = fixture({ maxChannelCount: 0 }), host = new AudioHost()
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  expect(f.context.destination).not.toHaveProperty('channelCount')
  expect(host.isRunning).toBe(true)
})

it('falls back to outputDownmix, and still starts, when the destination’s setter throws', async () => {
  const f = fixture({ maxChannelCount: 8, throwingSetter: true }), host = new AudioHost()
  const starting = host.start()
  await vi.waitFor(() => expect(f.order).toContain('prepare'))
  f.node.port.onmessage({ data: { kind: 'ready' } })
  await starting
  expect(host.isRunning).toBe(true)
  const statuses: unknown[] = []
  host.onStatus((status) => statuses.push(status))
  f.node.port.onmessage({ data: { kind: 'status', status: { playing: false } as never } })
  expect(statuses[0]).toMatchObject({ outputDownmix: true })
})
