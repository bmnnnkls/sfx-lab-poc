import { createDefaultFxGraph, createDefaultNoteGraph, noteGraphFrom, type EngineCommand, type Patch } from '../../../src/core'
import { test, expect } from '../support/fixtures'
import { installAudioTap, listen } from '../support/audio-tap'
import { inPlanForm, installPlanDecoder } from '../support/plan-form'
import { defaultVoiceSettings } from '../../../src/core'

const patch: Patch = {
  nodes: [
    { id: 'note', type: 'note', x: 0, y: 0, params: {} },
    { id: 'osc', type: 'oscillator', x: 0, y: 0, params: { waveform: 0 } },
    { id: 'gain', type: 'gain', x: 0, y: 0, params: { gain: 0.2 } },
    { id: 'out', type: 'output', x: 0, y: 0, params: {} },
  ],
  connections: [
    { id: 'pitch', from: { node: 'note', port: 'pitch' }, to: { node: 'osc', port: 'param:pitch' } },
    { id: 'gate', from: { node: 'note', port: 'gate' }, to: { node: 'gain', port: 'cv' } },
    { id: 'sound', from: { node: 'osc', port: 'out' }, to: { node: 'gain', port: 'in' } },
    { id: 'out', from: { node: 'gain', port: 'out' }, to: { node: 'out', port: 'in' } },
  ],
}

// Portable simulated input at the real worklet's public, serializable command boundary. No browser MIDI API.
test('stopped worklet holds notes, sustains, runs note effects and cancels owned generated events', async ({ page }) => {
  await installAudioTap(page)
  await installPlanDecoder(page)
  await page.goto('/?starter')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await page.waitForFunction(() => !!window.__sendEngineCommand)
  // The worklet's engine is strict: the track's graphs go as plans, compiled at the rate of the app's context.
  const send = async (commands: EngineCommand[]) => page.evaluate((commands) => {
    for (const command of commands) window.__sendEngineCommand(window.__planCommand(command))
  }, await inPlanForm(page, commands))
  await send([{ type: 'track/add', kind: 'instrument', trackId: 'held', patch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(8) }])
  // A track added while the engine renders is built in slices and plays no note until its graphs are installed (ADR-0010 rule 2):
  // two quanta for this one. Without a wait the note-ons can reach the worklet in the add's own quantum and are not played. Nothing
  // reports a pending build or an install to the page, so the wait is in audio time: three status reports after the add (one every
  // 1/30 s of rendered audio; the first may have been on its way already), so at least one whole interval, 1600 frames or 12 quanta,
  // was rendered with it applied.
  const statuses = await page.evaluate(() => window.__engineStatuses)
  await page.waitForFunction((from) => window.__engineStatuses >= from + 3, statuses)
  const a = { sourceId: 'keyboard', channel: 0, noteId: 'a' }
  const b = { sourceId: 'other', channel: 0, noteId: 'a' }
  await send([
    { type: 'track/noteOn', trackId: 'held', note: a, pitch: 60, velocity: 1 },
    { type: 'track/noteOn', trackId: 'held', note: b, pitch: 60, velocity: 1 },
  ])
  await page.waitForTimeout(1000) // Discard starter release tails; held input must outlast the 0.3-second audition.
  expect(Math.max(...(await listen(page)).peak)).toBeGreaterThan(0.05)
  await send([
    { type: 'notes/sustain', sourceId: 'keyboard', channel: 0, down: true },
    { type: 'track/noteOff', trackId: 'held', note: a },
    { type: 'track/noteOff', trackId: 'held', note: b },
  ])
  await page.waitForTimeout(300)
  expect(Math.max(...(await listen(page)).peak)).toBeGreaterThan(0.05)
  await send([{ type: 'notes/releaseSource', sourceId: 'keyboard' }])
  await page.waitForTimeout(300)
  expect(Math.max(...(await listen(page)).peak)).toBeLessThan(0.0001)

  const graph = noteGraphFrom([
    { id: 'c', type: 'clipNotes' },
    { id: 't', type: 'transpose', params: { semitones: 12 } },
    { id: 'a', type: 'arpeggiator' },
    { id: 'e', type: 'echo' },
    { id: 'o', type: 'noteOut' },
  ], ['c.out>t.in', 't.out>a.in', 'a.out>e.in', 'e.out>o.in'])
  await send([
    { type: 'track/setNoteGraph', trackId: 'held', graph },
    { type: 'track/noteOn', trackId: 'held', note: { ...a, noteId: 'chord-c' }, pitch: 60, velocity: 1 },
    { type: 'track/noteOn', trackId: 'held', note: { ...a, noteId: 'chord-e' }, pitch: 64, velocity: 1 },
  ])
  expect(Math.max(...(await listen(page)).peak)).toBeGreaterThan(0.05)
  await send([{ type: 'notes/panic' }])
  await page.waitForTimeout(300)
  expect(Math.max(...(await listen(page)).peak)).toBeLessThan(0.0001)
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
})
