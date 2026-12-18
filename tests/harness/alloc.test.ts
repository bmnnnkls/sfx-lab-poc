import { describe, expect, it, vi } from 'vitest'
import { AudioTrackRuntime } from '../../src/core/engine/audio-track-runtime'
import { TrackRuntime } from '../../src/core/engine/track-runtime'
import { planStages } from '../../src/core/instrument/stages'
import { dormancyOf } from '../../src/core/instrument/dormancy'
import type { RunningStage } from '../../src/core/instrument/executor'
import { switchState } from '../../src/core/instrument/switch'
import { effectiveParamKey, powerNodeKey } from '../../src/core/patch'
import { POWER_BYPASS, POWER_IDLE, POWER_OFF, POWER_RUNNING, POWER_SLEEPING, POWER_UNHEARD, POWER_UNREAD, type PowerStatus } from '../../src/core/engine/power-report'
import type { Engine } from '../../src/core/engine/engine'
import { DROP, type SceneRun, type Window, allocRow, arpScene, stereoVoiceCase, arrangementScene, automationScene, countInScene, DORMANCY_CYCLE, dormancyScene, downmixGraphCase, exampleScene, liftedGraphCase, measureWindow, newestPatch, newestScene, noNotesScene, sessionAudioScene, stealScene, sleepScene, switchScene, telemetryScene, unisonScene, useSwitchScene, ROUTING_CYCLE, isRoutingCase, routingScene, POWER_OWNER, powerScene, STRIP_MUTE_CYCLE, stripMuteFadeCase } from './alloc'

// The node with a latency that `scene/switch-bypass` switches (`latent-node.ts`): added to the registry for this file.
vi.mock('../../src/core/dsp/registry', async (importOriginal) => (await import('../harness/latent-node')).withLatentNode(await importOriginal<typeof import('../../src/core/dsp/registry')>(), (await import('../../src/core/dsp/active')).ACTIVE_SPEC))

/*
 * The probe against code whose allocation is known. The measure file renders the engine; this renders almost nothing
 * (the last test, 60 blocks of two one-track projects). What an array costs in bytes depends on the V8 version (an array of 1 000
 * numbers read 8 310 bytes on Node 22 where Node 24 read under 8 200), and whether a window collects depends on the size of
 * the young generation, so nothing here asserts a size or a collection count that the allocator does not force: the tests compare
 * one allocator with another (twice as many arrays a block reads twice the bytes) and with what the elements alone must take.
 */

/** Keeps the allocated arrays reachable, so that the optimiser cannot drop them. */
let sink: unknown

/** Code is measured warm, as the harness measures it: the interpreter boxes numbers that optimised code keeps in registers. */
const warm = (run: (blocks: number) => void): ((blocks: number) => void) => {
  run(3000)
  return run
}

/** A block that makes `arrays` arrays of 100 numbers: 800 bytes of elements each, and a header whose size the V8 version decides. */
const allocator = (arrays: number): ((blocks: number) => void) =>
  warm((blocks) => {
    for (let i = 0; i < blocks; i++) for (let j = 0; j < arrays; j++) sink = new Array(100).fill(i)
  })

const perBlock = (window: Window): number => window.bytes / window.measuredBlocks

describe('allocation probe', () => {
  it('reads 0 bytes and no collections for code that allocates nothing', async () => {
    let total = 0
    const run = warm((blocks) => {
      for (let i = 0; i < blocks * 128; i++) total = (total + i) | 0
    })
    // The optimiser or the loader now and then puts a few hundred bytes into a window (a loaded machine more often): code that
    // allocates does it in every window, so the quietest of three is the one that counts.
    const windows = [await measureWindow(run, 1125), await measureWindow(run, 1125), await measureWindow(run, 1125)]
    expect(total).not.toBe(0)
    expect(windows.map((window) => window.blocks)).toEqual([1125, 1125, 1125])
    expect(Math.min(...windows.map((window) => Math.abs(window.bytes)))).toBe(0)
    expect(windows.map((window) => window.collections)).toEqual([0, 0, 0])
  })

  it('reads at least what the elements take, and twice as much for twice the arrays', async () => {
    const few = await measureWindow(allocator(50), 1125)
    const many = await measureWindow(allocator(100), 1125)
    expect(perBlock(few)).toBeGreaterThanOrEqual(50 * 800)
    expect(perBlock(many) / perBlock(few)).toBeGreaterThan(1.98)
    expect(perBlock(many) / perBlock(few)).toBeLessThan(2.02)
    expect(sink).toBeDefined()
  })

  it('measures a window that collects from the chunks no collection touched, and replays it when it can', async () => {
    const allocate = allocator(100)
    const chunked = await measureWindow(allocate, 1125)
    expect(chunked.collections).toBeGreaterThan(0)
    expect(chunked.measuredBlocks).toBeGreaterThan(0)
    expect(chunked.measuredBlocks).toBeLessThan(chunked.blocks)
    // Against the same allocator at half the rate, which also collects: the ratio is the allocator's, not the chunking's.
    const half = await measureWindow(allocator(50), 1125)
    expect(perBlock(chunked) / perBlock(half)).toBeGreaterThan(1.98)
    expect(perBlock(chunked) / perBlock(half)).toBeLessThan(2.02)
    // The chunked pass runs what `replay` gives it and not the runner it replaces.
    let direct = 0
    let replayed = 0
    const window = await measureWindow(
      (blocks) => {
        direct += blocks
        allocate(blocks)
      },
      1125,
      () => (blocks) => {
        replayed += blocks
        allocate(blocks)
      },
    )
    expect(window.collections).toBeGreaterThan(0)
    expect(direct).toBe(1125)
    expect(replayed).toBe(1125)
  })

  it('makes a row of the trials: the medians decide clean, the trials stay beside them', () => {
    const window = (bytes: number, collections = 0): Window => ({ blocks: 1125, measuredBlocks: 1125, bytes, arrayBufferBytes: 0, collections, rendered: 1125 })
    const row = allocRow('alloc/node/x', [window(1125 * 16), window(1125 * 16), window(1125 * 20, 1)])
    expect(row).toMatchObject({ id: 'alloc/node/x', unit: 'bytes/block', median: 16, bytesPerBlock: 16, collections: 0, clean: false })
    expect(row.trials).toEqual([16, 16, 20])
    expect(allocRow('alloc/node/y', [window(0), window(0), window(0)])).toMatchObject({ median: 0, clean: true, collectionsPerSecond: 0 })
    // One stray window does not make a clean node dirty (the row's own median says 0), and the trials still show it.
    const stray = allocRow('alloc/node/z', [window(0), window(0), window(5625, 1)])
    expect(stray).toMatchObject({ median: 0, clean: true })
    expect(stray.trials).toEqual([0, 0, 5])
    expect(allocRow('alloc/node/w', [window(0), window(5625), window(5625)]).clean).toBe(false)
    expect(allocRow('alloc/scene/s', [window(10, 6), window(10, 6), window(10, 6)]).collectionsPerSecond).toBe(2)
  })

  it('takes a scene trial as a whole number of the scene\'s loop, worked out from its longest launched clip', () => {
    // Drop: 16 beats at 125 BPM, 7.68 s. The other two: 4 beats at 120 BPM, 2 s.
    const drop = exampleScene(DROP.project, DROP.scene)
    expect([drop.loopBlocks, drop.trialBlocks]).toEqual([2880, 2880])
    for (const scene of [stealScene(), automationScene()]) expect([scene.loopBlocks, scene.trialBlocks]).toEqual([750, 1500])
  })

  it('advances a second engine to the same block, which then renders the same audio', () => {
    for (const scene of [automationScene(), stealScene()]) {
      scene.run(60)
      const fork = scene.forkAt(40)
      fork.run(20)
      expect(fork.position).toBe(60)
      expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
      expect(Math.max(...scene.lastBlock.map(Math.abs))).toBeGreaterThan(0)
    }
  })

  it('schedules no note event in the no-notes scene after its first blocks, and sounds all the same', () => {
    const scene = noNotesScene()
    expect([scene.loopBlocks, scene.trialBlocks]).toEqual([2880, 2880])
    scene.run(10)
    const applied = vi.spyOn(TrackRuntime.prototype as unknown as { apply(event: unknown): void }, 'apply')
    let loudest = 0
    for (let block = 0; block < scene.trialBlocks; block++) {
      scene.run(1)
      for (const sample of scene.lastBlock) loudest = Math.max(loudest, Math.abs(sample))
    }
    expect(applied).not.toHaveBeenCalled()
    expect(loudest).toBeGreaterThan(0.01)
    applied.mockRestore()
  }, 60_000)

  /** What a trial window of `scene` runs, after its first blocks: the note events and the audio starts and stops, and its loudest sample. */
  const windowOf = (scene: SceneRun) => {
    scene.run(10)
    const notes = vi.spyOn(TrackRuntime.prototype as unknown as { apply(event: unknown): void }, 'apply')
    const audio = vi.spyOn(AudioTrackRuntime.prototype as unknown as { apply(event: unknown): void }, 'apply')
    let loudest = 0
    for (let block = 0; block < scene.trialBlocks; block++) {
      scene.run(1)
      for (const sample of scene.lastBlock) loudest = Math.max(loudest, Math.abs(sample))
    }
    const result = { notes: notes.mock.calls.length, audio: audio.mock.calls.length, loudest }
    notes.mockRestore()
    audio.mockRestore()
    return result
  }

  it('takes the late scenes\' trials as whole numbers of the loops they declare', () => {
    // 8 beats of timeline, 4 of session clips, a bar of count-in clicks and 6 beats of arpeggio, at 120 BPM.
    expect([arrangementScene(), sessionAudioScene(), countInScene(), arpScene()].map((scene) => [scene.loopBlocks, scene.trialBlocks])).toEqual([
      [1500, 1500],
      [750, 1500],
      [750, 1500],
      [1125, 1125],
    ])
  })

  it('schedules no note event in the arrangement scene\'s window, where regions start and stop', () => {
    const window = windowOf(arrangementScene())
    expect(window.notes).toBe(0)
    // Both audio tracks' regions start and stop once a period: loopA at its start (a stop and a start), loopB a beat in and at its end.
    expect(window.audio).toBe(4)
    expect(window.loudest).toBeGreaterThan(0.01)
  })

  it('schedules no note event and no audio event in the session-audio and count-in scenes\' windows', () => {
    for (const make of [sessionAudioScene, countInScene]) {
      const window = windowOf(make())
      expect(window).toMatchObject({ notes: 0, audio: 0 })
      expect(window.loudest).toBeGreaterThan(0.01)
    }
  })

  it('keeps the count-in counting, the transport stopped, through the probe', () => {
    const scene = countInScene()
    scene.run(2000)
    const status = (scene as unknown as { engine: { status(): { playing: boolean; countIn?: { barsLeft: number } } } }).engine.status()
    expect(status.playing).toBe(false)
    expect(status.countIn?.barsLeft).toBeGreaterThan(1000)
  })

  it('runs the arpeggiator\'s steps as note events', () => {
    // 24 sixteenths in 6 beats: a note on and its note off each.
    expect(windowOf(arpScene()).notes).toBe(48)
  })

  it('advances a second engine of a late scene to the same block, which then renders the same audio', () => {
    for (const scene of [arrangementScene(), sessionAudioScene(), countInScene(), arpScene()]) {
      scene.run(300)
      const fork = scene.forkAt(200)
      fork.run(100)
      expect(fork.position).toBe(300)
      expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
    }
  })

  it('reads every voice of the newest scene into the shared stage both ways, and schedules no note event in its window', () => {
    const stages = planStages(newestPatch('nw_'))
    expect([...stages.boundaries].sort()).toEqual(['nw_env:out', 'nw_osc:out'])
    expect([...stages.newest].sort()).toEqual(['nw_env:out', 'nw_hz:out'])
    const window = windowOf(newestScene())
    expect(window).toMatchObject({ notes: 0, audio: 0 })
    expect(window.loudest).toBeGreaterThan(0.01)
  })

  it('reports the telemetry scene\'s shared and voice parameters, every one with a value, and schedules no note event in its window', () => {
    const scene = telemetryScene()
    const window = windowOf(scene)
    expect(window).toMatchObject({ notes: 0, audio: 0 })
    expect(window.loudest).toBeGreaterThan(0.01)
    const report = (scene as unknown as { engine: Engine }).engine.effective()!
    // The patch's global and shared stages (the delay makes the filter and the gain shared), then its voice stage, then the insert graph's.
    expect(report.owner).toBe('telemetry')
    const keys = [
      // In the voice stage the LFO's rate (block rate, the envelope routed into it), the oscillator's pitch (bound to the Note's) and its detune.
      ['patch', 'tm_filt', 'cutoff'], ['patch', 'tm_filt', 'res'], ['patch', 'tm_amp', 'gain'], ['patch', 'tm_lfo', 'rate'], ['patch', 'tm_osc', 'pitch'], ['patch', 'tm_osc', 'detune'],
      ['fx', 'tm_fx_filt', 'cutoff'], ['fx', 'tm_fx_gain', 'gain'],
    ] as const
    // The keys were sent in the first report, which the scene's blocks have read; ask again for them by rebuilding the report.
    expect(report.values).toHaveLength(keys.length)
    expect([...report.values].every((value) => Number.isFinite(value))).toBe(true)
    const engine = (scene as unknown as { engine: Engine }).engine
    engine.apply({ type: 'engine/watchParams', owner: null })
    engine.apply({ type: 'engine/watchParams', owner: 'telemetry' })
    expect(engine.effective()?.keys).toEqual(keys.map(([domain, node, param]) => effectiveParamKey(domain, node, param)))
  })

  it('runs the graph rows: the downmixed inputs, and the graph at four channels through the executor, its four channels sounding apart', () => {
    const downmix = downmixGraphCase()
    expect(() => downmix.run(20)).not.toThrow()
    const lifted = liftedGraphCase()
    expect(lifted.row).toMatchObject({ type: 'graph', channels: 4 })
    // Every sum of the hand plan reaches its target through the taps, never the stereo average.
    const matrices = lifted.stage.nodes.flatMap((node) => node.sums.flatMap((sum) => sum.downmix ?? [])).filter((matrix) => matrix !== null)
    expect(matrices.length).toBe(3)
    expect(matrices.every((matrix) => !matrix.average)).toBe(true)
    lifted.run(40)
    const channels = lifted.gain.map((channel) => Array.from(channel))
    expect(channels).toHaveLength(4)
    for (const channel of channels) expect(Math.max(...channel.map(Math.abs))).toBeGreaterThan(0.01)
    expect(new Set(channels.map((channel) => channel.join(','))).size).toBe(4)
  })

  it('plays the unison scene with its live sets: the flagship at four spread lanes, its two channels apart, the same on a fork', () => {
    const scene = unisonScene(true)
    expect(scene.id).toBe('scene/unison-sets')
    expect(unisonScene().id).toBe('scene/unison')
    expect(scene.trialBlocks).toBe(1500)
    const sound = scene.record(200)
    let apart = 0
    let loudest = 0
    for (let block = 0; block < 200; block++) {
      for (let i = 0; i < 128; i++) {
        const left = sound[block * 256 + i]!
        const right = sound[block * 256 + 128 + i]!
        loudest = Math.max(loudest, Math.abs(left))
        apart = Math.max(apart, Math.abs(left - right))
      }
    }
    expect(loudest).toBeGreaterThan(0.01)
    // The lanes are spread: the two channels differ.
    expect(apart).toBeGreaterThan(0.001)
    const fork = scene.forkAt(150)
    fork.run(50)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('plays the switch scene: its filter, LFO and insert delay go off and on every 20 blocks, the same on a fork', () => {
    const scene = switchScene()
    expect(scene.id).toBe('scene/switch')
    expect(scene.loopBlocks).toBe(40)
    expect(scene.trialBlocks).toBe(1160)
    const internals = (run: SceneRun) => (run as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get('switch') as unknown as {
      instrument: { running(): { copies: ReadonlyArray<ReadonlyArray<{ byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> }>> }; voiceNotes(): Array<{ slot: number }> }
      fx: { running: { running(): { stage: { byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> } } } }
    }
    const states = (): number[] => {
      const track = internals(scene)
      const slot = track.instrument.voiceNotes()[0]!.slot
      const voice = track.instrument.running().copies[slot]![0]!
      return [switchState(voice.byId.get('switch_filt')!), switchState(voice.byId.get('switch_lfo')!), switchState(track.fx.running.running().stage.byId.get('switch_fx_echo')!)]
    }
    // Block 0's set is read at its end and faded over blocks 1 and 2; the delay's set at block 5, the LFO's at 10.
    scene.run(15)
    expect(states()).toEqual([3, 3, 3])
    scene.run(25)
    expect(states()).toEqual([0, 0, 0])
    const sound = scene.record(40)
    expect(Math.max(...sound.map(Math.abs))).toBeGreaterThan(0.01)
    const fork = scene.forkAt(40)
    fork.run(40)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('plays the dormancy scene: the other layer\'s LFO dormant per voice, the insert reverb and the filter after the switched oscillator dormant and back, the same on a fork', () => {
    const scene = dormancyScene()
    expect(scene.id).toBe('scene/dormancy')
    expect(scene.loopBlocks % DORMANCY_CYCLE).toBe(0)
    const internals = (run: SceneRun) => (run as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get('dormancy') as unknown as {
      instrument: { running(): { copies: ReadonlyArray<ReadonlyArray<RunningStage>> }; voiceNotes(): Array<{ slot: number }> }
      fx: { running: { running(): { stage: RunningStage } } }
    }
    const fxState = (id: string): string => {
      const stage = internals(scene).fx.running.running().stage
      return dormancyOf(stage, stage.nodes.findIndex((node) => node.id === id))
    }
    // The gain off at block 0 (faded over 1 and 2), the reverb fading its input out over the next two, dormant then; on again at 25. The
    // oscillator off at 12 (faded over 13 and 14): the filter after it counts its tail (about 15 blocks), fades its input out, and stops.
    scene.run(10)
    expect(fxState('dormancy_fx_rev')).toBe('dormant')
    scene.run(25)
    expect([fxState('dormancy_fx_rev'), fxState('dormancy_fx_f')]).toEqual(['running', 'dormant'])
    // The held chord's voices (velocity 0.8: layer A): layer B's LFO dormant in every lane, the unwired LFO not heard.
    const track = internals(scene)
    const voice = track.instrument.running().copies[track.instrument.voiceNotes()[0]!.slot]!
    for (const lane of voice) {
      expect(dormancyOf(lane, lane.nodes.findIndex((node) => node.id === 'dormancy_lB'))).toBe('dormant')
      expect(dormancyOf(lane, lane.nodes.findIndex((node) => node.id === 'dormancy_loose'))).toBe('unheard')
    }
    const sound = scene.record(65)
    expect(Math.max(...sound.map(Math.abs))).toBeGreaterThan(0.01)
    const fork = scene.forkAt(50)
    fork.run(50)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('plays the power scene: every code of the watched owner, read after each block, one revision; the same on a fork', () => {
    const scene = powerScene()
    expect(scene.id).toBe('scene/power')
    expect(scene.loopBlocks).toBe(1500)
    const engine = (scene as unknown as { engine: Engine }).engine
    // The scene reads the report after every block, so the keys went with its first read: they are the report's own, kept for the revision.
    const keys = (): readonly string[] => (engine as unknown as { powerReport: { keys: readonly string[] } }).powerReport.keys
    const codes = (domain: 'patch' | 'fx', ids: readonly string[]): number[] => {
      const report = engine.power() as PowerStatus
      return ids.map((id) => {
        const at = keys().indexOf(powerNodeKey(domain, id))
        expect(at).toBeGreaterThanOrEqual(0)
        return report.codes[at] as number
      })
    }
    const voice = ['power_osc', 'power_mute', 'power_wob', 'power_lone', 'power_s', 'power_s/filt', 'power_s/amp']
    // The note sounds from the loop's start: the pluck runs, the filter stored off is off, the LFO only it reads dormant, the oscillator
    // wired to nothing not heard, the use and its members bypassed; the insert's echo and reverb run.
    scene.run(20)
    const revision = (engine.power() as PowerStatus).revision
    expect(engine.status().power?.owner).toBe(POWER_OWNER)
    expect(codes('patch', voice)).toEqual([POWER_RUNNING, POWER_OFF, POWER_UNREAD, POWER_UNHEARD, POWER_BYPASS, POWER_BYPASS, POWER_BYPASS])
    expect(codes('fx', ['power_fx_echo', 'power_fx_rev'])).toEqual([POWER_RUNNING, POWER_RUNNING])
    // Late in the loop the voice has ended and every tail has passed: the voice stage idle, the insert asleep.
    scene.run(1400)
    expect(codes('patch', voice)).toEqual([POWER_IDLE, POWER_OFF, POWER_IDLE, POWER_UNHEARD, POWER_BYPASS, POWER_BYPASS, POWER_BYPASS])
    expect(codes('fx', ['power_fx_echo', 'power_fx_rev'])).toEqual([POWER_SLEEPING, POWER_SLEEPING])
    // The next loop's note: all as at the start, and the keys were sent once.
    scene.run(100)
    expect(codes('patch', voice)).toEqual([POWER_RUNNING, POWER_OFF, POWER_UNREAD, POWER_UNHEARD, POWER_BYPASS, POWER_BYPASS, POWER_BYPASS])
    expect((engine.power() as PowerStatus).revision).toBe(revision)
    const fork = scene.forkAt(1500)
    fork.run(20)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('plays the routing scene: each voice runs only the layer its velocity chooses, the router\'s, the switch\'s and the crossfader\'s other branches stop and come back, the same on a fork', () => {
    const scene = routingScene()
    expect(scene.id).toBe('scene/routing')
    expect(scene.loopBlocks % ROUTING_CYCLE).toBe(0)
    const internals = (run: SceneRun) => (run as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get('routing') as unknown as {
      instrument: { running(): { copies: ReadonlyArray<ReadonlyArray<RunningStage>> }; voiceNotes(): Array<{ slot: number }> }
      fx: { running: { running(): { stage: RunningStage } } }
    }
    const fxState = (id: string): string => {
      const stage = internals(scene).fx.running.running().stage
      return dormancyOf(stage, stage.nodes.findIndex((node) => node.id === id))
    }
    // Block 0: the router to its second output, read as the scene's first block takes it (its first output's reverb never fed, so
    // stopped from the second block, its filter running); at 10 the crossfader to B (its oscillator wakes at that block's end).
    scene.run(20)
    expect([fxState('routing_fx_rev'), fxState('routing_fx_f'), fxState('routing_fx_osc'), fxState('routing_fx_d')]).toEqual(['dormant', 'running', 'running', 'running'])
    // At 30 the switch off: once its fade and its 50 ms are over (block 49), the delay after it counts its tail (69 ms: 10 ms repeats
    // at feedback 0.2, down to −80 dB) and stops.
    scene.run(60)
    expect(fxState('routing_fx_d')).toBe('dormant')
    // At 75 the router back to its first output: the reverb wakes as the move arrives; the filter it left stops once that has held.
    scene.run(20)
    expect([fxState('routing_fx_rev'), fxState('routing_fx_f')]).toEqual(['running', 'dormant'])
    // At 85 the crossfader back to A: its oscillator dormant once that has held 50 ms; the selector under the 30 Hz LFO reads both gains.
    // At 105 the switch on: the delay wakes when what it passes arrives.
    scene.run(10)
    expect([fxState('routing_fx_osc'), fxState('routing_fx_g1'), fxState('routing_fx_g2'), fxState('routing_fx_d')]).toEqual(['dormant', 'running', 'running', 'running'])
    // The held chord (velocity 0.7: input 1, layer B): layer A dormant in every lane.
    const track = internals(scene)
    const voice = track.instrument.running().copies[track.instrument.voiceNotes()[0]!.slot]!
    for (const lane of voice) expect(dormancyOf(lane, lane.nodes.findIndex((node) => node.id === 'routing_oscA'))).toBe('dormant')
    const sound = scene.record(50)
    expect(Math.max(...sound.map(Math.abs))).toBeGreaterThan(0.01)
    const fork = scene.forkAt(110)
    fork.run(50)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
    // The routing nodes' own rows, probed after every scene, are told by their type.
    expect(isRoutingCase({ id: 'node/audioSelector/curve' })).toBe(true)
    expect(isRoutingCase({ id: 'node/gain' })).toBe(false)
  })

  it('plays the sleep scenes: the return, the insert echo and the shared stage stop between the notes and wake at the next, every loop, the same on a fork', () => {
    for (const knob of [false, true]) {
      const scene = sleepScene(knob)
      expect(scene.id).toBe(knob ? 'scene/sleep-knob' : 'scene/sleep')
      expect(scene.loopBlocks).toBe(1500)
      const id = knob ? 'sleepKnob' : 'sleep'
      const prefix = knob ? 'sleepk_' : 'sleep_'
      const stageOf = (trackId: string): RunningStage => ((scene as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get(trackId) as unknown as { fx: { running: { running(): { stage: RunningStage } } } }).fx.running.running().stage
      const state = (trackId: string, node: string): string => {
        const stage = stageOf(trackId)
        return dormancyOf(stage, stage.nodes.findIndex((each) => each.id === node))
      }
      const seen = (): string[] => [state(`${id}Ret`, `${prefix}ret_rev`), state(`${id}Ret`, `${prefix}ret_wet`), state(id, `${prefix}fx_echo`), state(id, `${prefix}fx_lfo`)]
      // The note sounds from the loop's start: 40 blocks in, the echo and the return's reverb run, the knob and the LFO behind them too.
      scene.run(40)
      expect(seen()).toEqual(['running', 'running', 'running', 'running'])
      // Late in the loop every tail has passed: they sleep, and what only they read runs on (a part stopped by silence still reads it:
      // ADR-0008 rule 7).
      scene.run(1400)
      expect(seen()).toEqual(['sleeping', 'running', 'sleeping', 'running'])
      // The filter whose cutoff the LFO routes (`scene/sleep` only) stays awake under the quiet input: a table moves every block.
      if (!knob) expect(state(id, `${prefix}fx_shade`)).toBe('running')
      // The next loop's note wakes them again.
      scene.run(100)
      expect(seen()).toEqual(['running', 'running', 'running', 'running'])
      const sound = scene.record(100)
      expect(sound.reduce((most, value) => Math.max(most, Math.abs(value)), 0)).toBeGreaterThan(0.001)
      const fork = scene.forkAt(1500)
      fork.run(140)
      expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
    }
  })

  it('plays the use switch scene: its tone use goes off and on, its shade use and its insert echo into bypass and out, the same on a fork', () => {
    const scene = useSwitchScene()
    expect(scene.id).toBe('scene/switch-use')
    expect(scene.loopBlocks).toBe(40)
    const internals = (run: SceneRun) => (run as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get('switchUse') as unknown as {
      instrument: { running(): { copies: ReadonlyArray<ReadonlyArray<{ byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> }>> }; voiceNotes(): Array<{ slot: number }> }
      fx: { running: { running(): { stage: { byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> } } } }
    }
    const states = (): number[] => {
      const track = internals(scene)
      const voice = track.instrument.running().copies[track.instrument.voiceNotes()[0]!.slot]![0]!
      return [switchState(voice.byId.get('switch_use_t')!), switchState(voice.byId.get('switch_use_s')!), switchState(track.fx.running.running().stage.byId.get('switch_use_fx_e')!)]
    }
    // The tone off at block 0, the echo at 5, the shade at 10 (each read at its block's end, faded over the next two); on again 20 later.
    scene.run(15)
    expect(states()).toEqual([3, 3, 3])
    scene.run(25)
    expect(states()).toEqual([0, 0, 0])
    const sound = scene.record(40)
    expect(Math.max(...sound.map(Math.abs))).toBeGreaterThan(0.01)
    const fork = scene.forkAt(40)
    fork.run(40)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('plays the switch scene with bypass: its filter, pan, compressor, latency node and delay go into bypass and out, the same on a fork', () => {
    const scene = switchScene(true)
    expect(scene.id).toBe('scene/switch-bypass')
    expect(scene.loopBlocks).toBe(40)
    const internals = (run: SceneRun) => (run as unknown as { engine: { tracks: Map<string, TrackRuntime> } }).engine.tracks.get('switch') as unknown as {
      instrument: { running(): { copies: ReadonlyArray<ReadonlyArray<{ byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> }>> }; voiceNotes(): Array<{ slot: number }> }
      fx: { running: { running(): { stage: { byId: ReadonlyMap<string, Parameters<typeof switchState>[0]> } } } }
    }
    const states = (): number[] => {
      const track = internals(scene)
      const voice = track.instrument.running().copies[track.instrument.voiceNotes()[0]!.slot]![0]!
      const fx = track.fx.running.running().stage.byId
      return [switchState(voice.byId.get('switch_filt')!), switchState(voice.byId.get('switch_pan')!), switchState(fx.get('switch_fx_comp')!), switchState(fx.get('switch_fx_late')!), switchState(fx.get('switch_fx_echo')!)]
    }
    // Off by block 19 (the pan's set at block 15 faded over 16 and 17, the latency node's at 13 over 14 to 17 with its inputs); on
    // again by block 39.
    scene.run(19)
    expect(states()).toEqual([3, 3, 3, 3, 3])
    scene.run(21)
    expect(states()).toEqual([0, 0, 0, 0, 0])
    // Bypassed, the voice still sounds: its oscillator through the passed filter and pan, and the passed latency line.
    scene.run(15)
    const sound = scene.record(4)
    expect(Math.max(...sound.map(Math.abs))).toBeGreaterThan(0.01)
    const fork = scene.forkAt(59)
    fork.run(40)
    scene.run(40)
    expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
  })

  it('runs the stereo-voice row: four held voices whose stereo output crosses into the shared stage', () => {
    const voice = stereoVoiceCase()
    expect(voice.row).toMatchObject({ type: 'graph', stereo: true })
    expect(() => voice.run(40)).not.toThrow()
  })

  it('runs the strip mute row: two strips muted, unmuted and turned round on its cycle', () => {
    const mute = stripMuteFadeCase()
    expect(mute.id).toBe('strip/mute-fade')
    expect(mute.row).toMatchObject({ type: 'strip', stereo: true })
    expect(() => mute.run(2 * STRIP_MUTE_CYCLE)).not.toThrow()
  })
})
