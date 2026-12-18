import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { type Project, createDemoProject, encodeWavChannels, exampleProjects } from '../../src/core'
import { createFactoryCatalog } from '../../src/core/examples/factory'
import { presetCases, referenceCases } from './cpu-presets'
import { fingerprint } from './golden'
import {
  type Manifest,
  type ReferenceRender,
  PHRASE_BARS,
  SCENE_BARS,
  REFERENCE_MAX_TAIL,
  decodeWavFloat,
  fingerprintFromJson,
  fingerprintPath,
  fingerprintToJson,
  EMPTY_SCENE,
  isStochastic,
  isStochasticNode,
  manifestEntry,
  peakDb,
  phraseProjectFor,
  readFingerprint,
  readFingerprintFile,
  readManifest,
  readWav,
  referenceRenders,
  renderReference,
  skippedReferences,
  rendersDir,
  sha256,
  wavBytes,
  wavPath,
  writeFingerprint,
  writeManifest,
  writeWav,
} from './references'

const scratch = mkdtempSync(join(tmpdir(), 'sfx-references-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** The flagship reference voice playing the phrase for a bar: small, and not one of the set. */
const small = (): ReferenceRender => ({
  id: 'test/flagship-bar',
  group: 'factory',
  options: { scene: 0, bars: 1, maxTail: 0, sampleRate: 48000, bitDepth: 32, normalize: false },
  stochastic: false,
  project: () => phraseProjectFor(referenceCases().find((candidate) => candidate.id === 'preset/reference/flagship')!),
})

describe('the reference set', () => {
  const set = referenceRenders()
  const ids = set.map((render) => render.id)
  const inGroup = (group: string) => set.filter((render) => render.group === group)

  it('has a unique id for every render, which is also its path', () => {
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:[-/][a-z0-9]+)*$/)
  })

  it('covers each scene of Low Light (8), Glass Rain (6) and the demo project (3 of 4), named by number and name', () => {
    expect(inGroup('low-light')).toHaveLength(8)
    expect(inGroup('glass-rain')).toHaveLength(6)
    expect(inGroup('demo')).toHaveLength(3)
    expect(ids).toContain('low-light/scene-7-drop')
    expect(ids).toContain('glass-rain/scene-5-storm')
    expect(inGroup('low-light').map((render) => render.options.scene)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('covers each Starters track alone and each Factory item, as the CPU harness builds them', () => {
    expect(inGroup('starters')).toHaveLength(8)
    expect(ids).toContain('starters/fm-bell')
    expect(ids).toContain('starters/widener')
    expect(inGroup('factory')).toHaveLength(36)
    expect(ids).toContain('factory/keys-and-synths/pad')
    expect(ids).toContain('factory/effects/returns/hall-low-light')
    expect(ids.some((id) => id.startsWith('preset/'))).toBe(false)
  })

  it('leaves the Factory\'s note-effect and clip items out: 26 instruments and 10 audio effects are renders, the other 14 of its 50 items are not', () => {
    const catalog = createFactoryCatalog()
    expect(catalog.items).toHaveLength(50)
    const factory = presetCases().filter((preset) => preset.source === 'factory')
    expect(factory.filter((preset) => preset.kind === 'instrument')).toHaveLength(26)
    expect(factory.filter((preset) => preset.kind === 'effect')).toHaveLength(10)
    expect(inGroup('factory')).toHaveLength(36)
    expect(catalog.items.length - factory.length).toBe(14)
  })

  it('leaves out the scenes in which nothing plays, and says so: the demo project\'s fourth, an empty scene', () => {
    expect(EMPTY_SCENE).toBe('an empty scene')
    expect(skippedReferences()).toEqual([{ id: 'demo/scene-4', reason: 'an empty scene' }])
    expect(ids).not.toContain('demo/scene-4')
    // Every scene that stays has something to play: 17 scenes and 44 phrase renders.
    expect(set).toHaveLength(61)
  })

  it('renders a scene for 4 bars and a phrase for 6, each with up to 4 s of tail, at 48 kHz, 32-bit float, not normalized', () => {
    expect(SCENE_BARS).toBe(4)
    expect(PHRASE_BARS).toBe(6)
    expect(REFERENCE_MAX_TAIL).toBe(4)
    for (const render of set) {
      const bars = ['low-light', 'glass-rain', 'demo'].includes(render.group) ? 4 : 6
      expect(render.options, render.id).toMatchObject({ bars, maxTail: 4, sampleRate: 48000, bitDepth: 32, normalize: false })
    }
  })

  it('plays the whole reference phrase on the one track of a Factory or Starters render, in scene 1 only', () => {
    for (const render of [...inGroup('starters'), ...inGroup('factory')]) {
      const project = render.project()
      const clips = project.tracks.flatMap((track) => (track.kind === 'instrument' ? track.clips : [])).filter((clip) => clip !== null)
      expect(clips.map((clip) => clip.id), render.id).toEqual(['phrase-clip-phrase'])
    }
  })
})

describe('which renders are stochastic', () => {
  const set = referenceRenders()
  const stochastic = (id: string) => set.find((render) => render.id === id)?.stochastic

  it('is a node with a seed (noise, random, perlin, geiger), an LFO on its random shape or an arpeggiator on its random pattern', () => {
    for (const type of ['noise', 'random', 'perlin', 'geiger']) expect(isStochasticNode(type, { seed: 1 }), type).toBe(true)
    expect(isStochasticNode('lfo', { shape: 4 })).toBe(true)
    expect(isStochasticNode('lfo', { shape: 5 })).toBe(true) // smooth (I5 step 8)
    expect(isStochasticNode('lfo', { shape: 0 })).toBe(false)
    expect(isStochasticNode('lfo', {})).toBe(false)
    // The LFO's own seed (I5 step 8) is read by its random shapes only: another shape stays exact, whatever its seed.
    expect(isStochasticNode('lfo', { shape: 1, seed: 7 })).toBe(false)
    expect(isStochasticNode('arpeggiator', { pattern: 4 })).toBe(true)
    expect(isStochasticNode('arpeggiator', { pattern: 1 })).toBe(false)
    for (const type of ['oscillator', 'filter', 'envelope', 'gain', 'reverb', 'output']) expect(isStochasticNode(type, {}), type).toBe(false)
  })

  it('marks the renders whose patches hold one, and not the others', () => {
    expect(stochastic('factory/textures/wind')).toBe(true)
    expect(stochastic('factory/keys-and-synths/pluck')).toBe(true) // a perlin node
    expect(stochastic('starters/noise-sweep')).toBe(true)
    expect(stochastic('factory/drums/kick')).toBe(true) // its click is noise
    expect(stochastic('factory/drums/hat')).toBe(true)
    expect(stochastic('factory/bass/sub')).toBe(false)
    expect(stochastic('factory/bass/bass')).toBe(false)
    expect(stochastic('starters/basic-synth')).toBe(false)
    expect(set.filter((render) => render.group === 'demo').map((render) => render.stochastic)).toEqual([false, false, false])
  })

  /** A node as a patch holds it. */
  const node = (type: string, params: Record<string, number> = {}, extra: Record<string, unknown> = {}) => ({ id: `${type}-${Object.keys(extra).length}`, type, x: 0, y: 0, params, ...extra })
  const patch = (...nodes: unknown[]) => ({ nodes, connections: [] })
  const track = (id: string, clips: (object | null)[], ...nodes: unknown[]) => ({ kind: 'instrument', id, clips, patch: patch(...nodes), fx: patch(), noteGraph: patch(), sends: {} })
  const project = (tracks: unknown[], modules: unknown[] = []) => ({ master: { fx: patch() }, modules, tracks }) as unknown as Project
  const clip = { id: 'clip' }

  it('looks only at what plays in the scene: a noise node on a track with no clip there does not count', () => {
    // Scene 0 plays the sine, scene 1 the noisy track.
    const both = project([track('sine', [clip, null], node('oscillator')), track('hiss', [null, clip], node('noise', { seed: 1 }))])
    expect(isStochastic(both, 0)).toBe(false)
    expect(isStochastic(both, 1)).toBe(true)
    // A track that is idle in the scene still counts when it reads another track's notes.
    const feeds = project([track('sine', [clip, null], node('oscillator')), track('arp', [null, null], node('noise', { seed: 1 }), node('trackNotes', {}, { trackId: 'sine' }))])
    expect(isStochastic(feeds, 0)).toBe(true)
  })

  it('follows the modules that play, and no others, however deep', () => {
    const noisy = { id: 'inner', patch: patch(node('noise', { seed: 1 })) }
    const outer = { id: 'outer', patch: patch(node('module', {}, { moduleId: 'inner' })) }
    const unrelated = { id: 'unrelated', patch: patch(node('oscillator')) }
    // The track uses only the outer module, which uses the noisy one.
    expect(isStochastic(project([track('t', [clip], node('module', {}, { moduleId: 'outer' }))], [noisy, outer, unrelated]), 0)).toBe(true)
    // The noisy module exists but nothing that plays uses it.
    expect(isStochastic(project([track('t', [clip], node('module', {}, { moduleId: 'unrelated' }))], [noisy, outer, unrelated]), 0)).toBe(false)
    // Used only by a track that is idle in the scene.
    expect(isStochastic(project([track('t', [clip], node('oscillator')), track('u', [null], node('module', {}, { moduleId: 'outer' }))], [noisy, outer]), 0)).toBe(false)
  })

  it('finds the real cases: Low Light\'s clap has no random node of its own but uses the noise-hit module, its bass uses none', () => {
    const lowLight = exampleProjects.find((example) => example.id === 'low-light')!.create()
    const only = (id: string): Project => ({ ...lowLight, tracks: lowLight.tracks.filter((candidate) => candidate.id === id || candidate.kind === 'return') })
    expect(isStochastic(only('clap'), 1)).toBe(true)
    expect(isStochastic(only('bass'), 1)).toBe(false)
    expect(isStochastic(createDemoProject(), 0)).toBe(false)
  })
})

describe('a reference render', () => {
  it('is the same bytes every time, and is audible and finite', () => {
    const first = renderReference(small())
    const bytes = wavBytes(first)
    expect(sha256(wavBytes(renderReference(small())))).toBe(sha256(bytes))
    expect(first.left.length).toBe(first.bodyFrames)
    expect(Array.from(first.left).every(Number.isFinite)).toBe(true)
    expect(peakDb([first.left, first.right])).toBeGreaterThan(-60)
    expect(peakDb([new Float32Array(10)])).toBe(-200)
  })

  it('goes through a 32-bit float WAV file unchanged', () => {
    const result = renderReference(small())
    const bytes = wavBytes(result)
    const decoded = decodeWavFloat(bytes)
    expect(decoded.sampleRate).toBe(48000)
    expect(decoded.channels).toHaveLength(2)
    expect(decoded.channels[0]).toEqual(result.left)
    expect(decoded.channels[1]).toEqual(result.right)
    const file = join(scratch, 'abc', 'test', 'flagship-bar.wav')
    writeWav(file, bytes)
    expect(sha256(readWav(file)!)).toBe(sha256(bytes))
    expect(readWav(join(scratch, 'missing.wav'))).toBeNull()
  })

  it('reads only the float WAVs it writes', () => {
    expect(() => decodeWavFloat(encodeWavChannels([new Float32Array(4)], 48000, 16))).toThrow('32-bit float')
    expect(() => decodeWavFloat(new Uint8Array(20))).toThrow('Not a WAV')
  })
})

describe('the files around the set', () => {
  it('finds the renders folder in $SFX_RENDERS_DIR, else in renders/ at the repository root, wherever the run starts', () => {
    const inRepository = resolve(import.meta.dirname, '../..', 'renders')
    expect(rendersDir({ SFX_RENDERS_DIR: '/somewhere/renders' })).toBe('/somewhere/renders')
    expect(rendersDir({})).toBe(inRepository)
    expect(rendersDir({ SFX_RENDERS_DIR: '' })).toBe(inRepository)
    expect(wavPath('abc1234', 'low-light/scene-1-intro', '/r')).toBe('/r/abc1234/low-light/scene-1-intro.wav')
  })

  it('keeps a fingerprint as base64 Int16 in a small envelope, and gives it back unchanged', () => {
    const print = fingerprint([renderReference(small()).left, renderReference(small()).right], 48000)
    const json = fingerprintToJson(print)
    const file = JSON.parse(json)
    expect(Object.keys(file)).toEqual(['version', 'sampleRate', 'window', 'hop', 'bands', 'channels', 'frames', 'data'])
    expect(file).toMatchObject({ version: 1, sampleRate: 48000, window: 4096, hop: 2048, channels: 2, frames: print.frames })
    expect(file.bands).toHaveLength(28)
    expect(file.bands.slice(0, 3)).toEqual([40, 50, 63])
    // Channel-major, little-endian Int16: the first value is the first channel's first column's first band.
    const bytes = Buffer.from(file.data, 'base64')
    expect(bytes.length).toBe(2 * print.frames * 28 * 2)
    expect(bytes.readInt16LE(0)).toBe(print.channels[0]?.[0])
    expect(bytes.readInt16LE(print.frames * 28 * 2)).toBe(print.channels[1]?.[0])
    expect(fingerprintFromJson(json)).toEqual(print)
    writeFingerprint('test/flagship-bar', print, scratch)
    expect(readFingerprint('test/flagship-bar', scratch)).toEqual(print)
    expect(readFingerprintFile('fingerprints/test/flagship-bar.json', scratch)).toEqual(print)
    expect(fingerprintPath('test/flagship-bar')).toBe('fingerprints/test/flagship-bar.json')
    expect(() => fingerprintFromJson(json.replace('"hop":2048', '"hop":1024'))).toThrow('other settings')
    expect(() => fingerprintFromJson(json.replace(`"frames":${print.frames}`, `"frames":${print.frames + 1}`))).toThrow('not as long')
  })

  it('takes about 210 KB per minute of stereo', () => {
    // Ten seconds, times six: the size depends on the length only.
    const ten = 10 * 48000
    const size = 6 * fingerprintToJson(fingerprint([new Float32Array(ten), new Float32Array(ten)], 48000)).length
    expect(size).toBeGreaterThan(200_000)
    expect(size).toBeLessThan(220_000)
  })

  it('writes the manifest and reads it back, and says there is none when there is none', () => {
    const file = join(scratch, 'engine-pi-i0', 'references.json')
    expect(readManifest(file)).toBeNull()
    const render = small()
    const result = renderReference(render)
    const manifest: Manifest = { version: 1, commit: 'abc1234', renders: [manifestEntry(render, result, wavBytes(result))], skipped: [{ id: 'demo/scene-4', reason: 'an empty scene' }] }
    expect(manifest.renders[0]).toMatchObject({ id: 'test/flagship-bar', stochastic: false, frames: result.left.length, fingerprint: 'fingerprints/test/flagship-bar.json' })
    expect(manifest.renders[0]?.sha256).toMatch(/^[0-9a-f]{64}$/)
    writeManifest(manifest, file)
    expect(readManifest(file)).toEqual(manifest)
    writeWav(join(scratch, 'not-a-manifest.json'), new TextEncoder().encode('{"version":2}'))
    expect(() => readManifest(join(scratch, 'not-a-manifest.json'))).toThrow('not a reference manifest')
  })
})
