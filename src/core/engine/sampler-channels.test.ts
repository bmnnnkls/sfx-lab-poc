import { describe, expect, it } from 'vitest'
import { createNonFiniteCount, instrumentFromPatch } from '../instrument'
import { Instrument } from '../instrument'
import { setNodeSample } from '../patch'
import { type InstrumentTrack, type Project, addSamplerTrack, addSamples, createEmptyProject, setTrackPatch } from '../project'
import { SampleBank, type SampleData, type SampleInfo, toMono } from '../sample'
import { diffProject } from '../sync'
import { renderProject } from './bounce'
import type { EngineCommand } from './commands'

/*
 * The sampler’s played channels (ADR-0006; I3a step 5, decision 9): its output has its sample's played count, worked out when the
 * plan is compiled from the project's samples (`SampleInfo.channels`: two for exactly two, one for any other count, a file of
 * more than two being kept as their average), which `diffProject` sends the engine first
 * (`sample/setChannels`). A stereo sample plays its two channels through the track; a change of the node's sample to one of
 * the same played count is a live `setSample`, to one of another count a rebuild.
 */

const RATE = 48000
const FRAMES = 4800

const sampleOf = (id: string, channels: readonly Float32Array[]): SampleData => ({ id, sampleRate: RATE, channels })
const infoOf = (sample: SampleData, channels = sample.channels.length): SampleInfo => ({ id: sample.id, name: sample.id.slice(0, 4), extension: 'wav', durationSeconds: FRAMES / RATE, sampleRate: RATE, channels, bytes: 0 })

const LEFT = Float32Array.from({ length: FRAMES }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 300 * i) / RATE))
const RIGHT = Float32Array.from({ length: FRAMES }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 700 * i) / RATE))
const STEREO = sampleOf('a'.repeat(64), [LEFT, RIGHT])
const MONO = sampleOf('b'.repeat(64), [LEFT])
const OTHER_STEREO = sampleOf('c'.repeat(64), [RIGHT, LEFT])
/** A file of six channels as the decoder keeps it (`keepChannels` in `audio/decode-audio.ts`): their average, one channel. */
const SIX = sampleOf('d'.repeat(64), [toMono([LEFT, RIGHT, ...[200, 500, 900, 1300].map((hz) => Float32Array.from({ length: FRAMES }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / RATE)))])])

/** A project of one sampler track playing `sample` (its info saying `channels`), with every other sample listed too. */
const projectOf = (sample: SampleData, channels?: number): Project => {
  const infos = [infoOf(STEREO), infoOf(MONO), infoOf(OTHER_STEREO), infoOf(SIX, 6)].map((info) => (info.id === sample.id && channels !== undefined ? { ...info, channels } : info))
  return addSamplerTrack(addSamples(createEmptyProject(), infos), infos.find((info) => info.id === sample.id)!)
}

const trackOf = (project: Project) => project.tracks.at(-1) as InstrumentTrack
const samplerOf = (project: Project) => trackOf(project).patch.nodes.find((node) => node.type === 'sampler')!

const bounced = (project: Project) => renderProject(project, [STEREO, MONO, OTHER_STEREO, SIX], { scope: { kind: 'clip', trackId: trackOf(project).id, clipId: trackOf(project).clips[0]!.id }, sampleRate: RATE })

/** The instrument alone, its sample bank given the project's channel counts as the engine's is by `sample/setChannels`. */
const instrumentOf = (project: Project): Instrument => {
  const bank = new SampleBank()
  for (const sample of [STEREO, MONO, OTHER_STEREO, SIX]) bank.set(sample)
  for (const command of diffProject(null, project)) if (command.type === 'sample/setChannels') bank.setChannels(command.sampleId, command.channels)
  return instrumentFromPatch(trackOf(project).patch, RATE, 1, bank, undefined, undefined, createNonFiniteCount())
}

describe('the sampler’s played channels', () => {
  it('plays a stereo sample in two channels, each its own, through the track', () => {
    expect(instrumentOf(projectOf(STEREO)).output).toHaveLength(2)
    const { left, right } = bounced(projectOf(STEREO))
    let difference = 0
    for (let i = 0; i < 2000; i++) difference = Math.max(difference, Math.abs(left[i]! - right[i]!))
    expect(difference).toBeGreaterThan(0.1)
    // The left plays the sample's left channel alone: the same as a mono sample of that channel.
    expect(left.subarray(0, 4000)).toEqual(bounced(projectOf(MONO)).left.subarray(0, 4000))
  })

  it('plays a mono sample in one channel, heard in both, and a file of more than two channels as its stored average, mono', () => {
    expect(instrumentOf(projectOf(MONO)).output).toHaveLength(1)
    const mono = bounced(projectOf(MONO))
    expect(mono.left).toEqual(mono.right)
    expect(instrumentOf(projectOf(SIX)).output).toHaveLength(1)
    const six = bounced(projectOf(SIX))
    expect(six.left).toEqual(six.right)
    // The same as a mono file holding that average.
    const project = projectOf(MONO)
    expect(six.left).toEqual(renderProject(project, [sampleOf(MONO.id, SIX.channels)], { scope: { kind: 'clip', trackId: trackOf(project).id, clipId: trackOf(project).clips[0]!.id }, sampleRate: RATE }).left)
  })

  it('a sample the project lists as mono plays its mono value, even when its audio has two channels', () => {
    expect(instrumentOf(projectOf(STEREO, 1)).output).toHaveLength(1)
    const { left, right } = bounced(projectOf(STEREO, 1))
    expect(left).toEqual(right)
    // `monoAt`'s average, as the sampler always played a stereo sample: a mono sample holding it sounds the same, bit for bit.
    const average = sampleOf(MONO.id, [Float32Array.from(LEFT, (l, i) => Math.fround(Math.fround(l + RIGHT[i]!) / 2))])
    const project = projectOf(MONO)
    expect(left).toEqual(renderProject(project, [average], { scope: { kind: 'clip', trackId: trackOf(project).id, clipId: trackOf(project).clips[0]!.id }, sampleRate: RATE }).left)
  })

  it('sends each sample of more than one channel to the engine before any graph, and forgets one that left', () => {
    const commands = diffProject(null, projectOf(STEREO))
    const counts = commands.filter((command): command is Extract<EngineCommand, { type: 'sample/setChannels' }> => command.type === 'sample/setChannels')
    expect(counts.map(({ sampleId, channels }) => [sampleId, channels])).toEqual([[STEREO.id, 2], [OTHER_STEREO.id, 2], [SIX.id, 6]])
    expect(commands.findIndex((command) => command.type === 'sample/setChannels')).toBe(0)
    expect(commands.map((command) => command.type).lastIndexOf('sample/setChannels')).toBeLessThan(commands.findIndex((command) => command.type === 'master/setFx'))
    const project = projectOf(MONO)
    const without = { ...project, samples: project.samples.filter((info) => info.id !== OTHER_STEREO.id) }
    expect(diffProject(project, without).filter((command) => command.type === 'sample/setChannels')).toEqual([{ type: 'sample/setChannels', sampleId: OTHER_STEREO.id, channels: null }])
  })

  it('a change of sample of the same played count is a live setSample; of another count, a rebuild of the graph', () => {
    const project = projectOf(STEREO)
    const swap = (to: SampleData) => setTrackPatch(project, trackOf(project).id, setNodeSample(trackOf(project).patch, samplerOf(project).id, to.id))
    expect(diffProject(project, swap(OTHER_STEREO))).toEqual([{ type: 'track/setSample', trackId: trackOf(project).id, nodeId: samplerOf(project).id, sampleId: OTHER_STEREO.id }])
    expect(diffProject(project, swap(SIX)).map((command) => command.type)).toEqual(['track/setPatch'])
    expect(diffProject(project, swap(MONO)).map((command) => command.type)).toEqual(['track/setPatch'])
    expect(diffProject(swap(MONO), swap(SIX)).map((command) => command.type)).toEqual(['track/setSample'])
    expect(diffProject(swap(MONO), project).map((command) => command.type)).toEqual(['track/setPatch'])
  })

  it('a sample leaving the project rebuilds the graph whose sampler held it (one channel now), and only that', () => {
    const project = projectOf(STEREO)
    const without = { ...project, samples: project.samples.filter((info) => info.id !== STEREO.id) }
    expect(diffProject(project, without).map((command) => command.type)).toEqual(['sample/setChannels', 'track/setPatch'])
    // A loop changed on a sample: no played count changed, nothing is rebuilt.
    const looped = { ...project, samples: project.samples.map((info) => (info.id === STEREO.id ? { ...info, loop: { from: 10, to: 100 } } : info)) }
    expect(diffProject(project, looped).map((command) => command.type)).toEqual(['sample/setLoop'])
  })
})
