import { createEmptyProject, noteGraphFrom, serializeProject, diffProject, Engine, type EngineCommand, type AudioClip } from '../../../src/core'
import { test, expect } from '../support/fixtures'
import { inPlanForm, installPlanDecoder } from '../support/plan-form'

declare global {
  interface Window {
    __tempoCapture: {
      ready: boolean
      clocks: { frame: number; bpm: number; playing: boolean; beat: number }[]
      /** `frame` is counted by the capture, quantum by quantum; `label` is the `currentFrame` its call was handed. */
      chunks: { frame: number; label: number; left: number[]; right: number[] }[]
      /** Commands the page sends itself once the capture is `after` frames past the transport's start, in order. */
      edits: { after: number; command: EngineCommand }[]
      send(command: EngineCommand): void
    }
  }
}

for (const type of ['delay', 'pingPong']) test(`${type} real stereo output follows tempo edits with running tails and matches offline`, async ({ page }) => {
  const blank = { ...createEmptyProject(), tracks: [] }
  await page.addInitScript(saved => localStorage.setItem('sfxlab:project', saved), serializeProject(blank))
  await installPlanDecoder(page)
  await page.addInitScript(() => {
    const Original = window.AudioWorkletNode
    window.AudioWorkletNode = class extends Original {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options)
        const capture: Window['__tempoCapture'] = window.__tempoCapture = { ready: false, clocks: [] as Window['__tempoCapture']['clocks'], chunks: [] as Window['__tempoCapture']['chunks'], edits: [] as Window['__tempoCapture']['edits'], send: (command: EngineCommand) => this.port.postMessage({ kind: 'command', command }) }
        this.port.addEventListener('message', ({ data }) => {
          const clock = data.kind === 'clock' ? data.clock : data.kind === 'status' ? data.status : undefined
          if (clock && typeof data.audioTime === 'number') capture.clocks.push({ frame: Math.round(data.audioTime * context.sampleRate), bpm: clock.tempo, playing: clock.playing, beat: clock.beat })
        })
        const url = URL.createObjectURL(new Blob([`
          class TempoCapture extends AudioWorkletProcessor {
            process(inputs) {
              const [left, right] = inputs[0] ?? [];
              // Counted, not read: Chromium now and then hands a call the quantum before's currentFrame (never a later
              // one) while the audio is in order. A quantum that really went missing would still show, as a jump.
              this.frame = this.frame === undefined ? currentFrame : Math.max(currentFrame, this.frame + 128);
              if (left && right) this.port.postMessage({ frame: this.frame, label: currentFrame, left: Array.from(left), right: Array.from(right) });
              return true;
            }
          }
          registerProcessor('tempo-capture', TempoCapture);
        `], { type: 'text/javascript' }))
        void context.audioWorklet.addModule(url).then(() => {
          const tap = new Original(context, 'tempo-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] }), mute = context.createGain()
          mute.gain.value = 0; this.connect(tap); tap.connect(mute); mute.connect(context.destination)
          tap.port.onmessage = ({ data }) => {
            if (capture.chunks.length < 4000) { capture.chunks.push(data); capture.ready = true }
            // The tempo edits go out from here, a message away from the render thread: a poll from the test would be
            // late by whatever the machine is busy with.
            const started = capture.edits.length > 0 ? capture.clocks.find(c => c.playing && c.beat === 0)?.frame : undefined
            while (started !== undefined && capture.edits.length > 0 && data.frame - started > capture.edits[0]!.after) capture.send(capture.edits.shift()!.command)
          }
        }).catch(error => console.error(error)).finally(() => URL.revokeObjectURL(url))
      }
    }
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__tempoCapture?.ready)).toBe(true)
  await page.getByRole('button', { name: 'Stop', exact: true }).first().click()
  await expect.poll(() => page.evaluate(() => window.__tempoCapture.clocks.at(-1)?.playing)).toBe(false)
  const data = new Float32Array(9600)
  data[0] = 0.4; data[2400] = 0.3; data[4800] = -0.2
  const clip: AudioClip = { id: 'impulse', name: 'Impulse', sampleId: 'impulse', lengthBeats: 16, loop: false, warp: 'off', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 }
  const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'echo', type, params: { sync: 1, division: type === 'delay' ? 8 : 12, feedback: 0.7, mix: 0.7 } }, { id: 'out', type: 'trackOut' }], ['in.out>echo.in', 'echo.out>out.in'])
  const stereoFx = { ...fx, nodes: fx.nodes.map(n => n.id === 'echo' && type === 'delay' ? { ...n, channels: 2 } : n) }
  const commands: EngineCommand[] = [
    { type: 'sample/add', sample: { id: 'impulse', sampleRate: 48000, channels: [data] } },
    { type: 'track/add', kind: 'audio', trackId: 'tempo', fx: stereoFx, clips: [clip], volume: 1, pan: -0.25 },
  ]
  // The worklet's engine is strict: the track's graph goes as its plan, compiled at the rate of the app's context.
  await page.evaluate(commands => {
    window.__tempoCapture.chunks = []; window.__tempoCapture.clocks = []
    window.__tempoCapture.edits = [{ after: 26400, command: { type: 'transport/setTempo', bpm: 60 } }, { after: 55200, command: { type: 'transport/setTempo', bpm: 240 } }]
    for (const command of commands) window.__tempoCapture.send(window.__planCommand(command))
    window.__tempoCapture.send({ type: 'scene/launch', scene: 0 })
  }, await inPlanForm(page, commands))
  const elapsed = () => page.evaluate(() => {
    const c = window.__tempoCapture, first = c.clocks.find(c => c.playing && c.beat === 0)
    return first ? (c.chunks.at(-1)?.frame ?? first.frame) - first.frame : 0
  })
  await expect.poll(elapsed).toBeGreaterThan(144000)
  const capture = await page.evaluate(() => ({ clocks: window.__tempoCapture.clocks, chunks: window.__tempoCapture.chunks }))
  const start = capture.clocks.find(c => c.playing && c.beat === 0)!.frame
  const changes = [60, 240].map(bpm => ({ bpm, frame: capture.clocks.find(c => c.bpm === bpm)!.frame - start }))
  expect(changes[0]!.frame).toBeGreaterThan(26400)
  expect(changes[1]!.frame).toBeGreaterThan(changes[0]!.frame)
  expect(changes[1]!.frame, 'both edits occur inside the compared window with a full tail second afterwards').toBeLessThan(96000)
  const engine = new Engine(48000)
  for (const command of [...diffProject(null, blank), ...commands, { type: 'scene/launch', scene: 0 } as const]) engine.apply(command)
  const length = 144000, left = new Float32Array(length), right = new Float32Array(length)
  let frame = 0
  for (const change of [...changes, { frame: length, bpm: 240 }]) {
    engine.render(left.subarray(frame, change.frame), right.subarray(frame, change.frame))
    engine.apply({ type: 'transport/setTempo', bpm: change.bpm }); frame = change.frame
  }
  const actualL = new Float32Array(length), actualR = new Float32Array(length)
  let filled = 0
  for (const chunk of capture.chunks.filter(c => c.frame >= start && c.frame < start + length)) {
    expect(chunk.frame - start, 'no quantum is missing from the capture').toBe(filled)
    expect([0, 128], 'a call is handed its own quantum\'s frame, or the one before').toContain(chunk.frame - chunk.label)
    const n = Math.min(chunk.left.length, length - filled)
    actualL.set(chunk.left.slice(0, n), filled); actualR.set(chunk.right.slice(0, n), filled); filled += n
  }
  expect(filled).toBe(length)
  let worst = 0, tailPeak = 0, difference = 0
  for (let i = 0; i < length; i++) {
    worst = Math.max(worst, Math.abs(actualL[i]! - left[i]!), Math.abs(actualR[i]! - right[i]!))
    if (i > 60000) tailPeak = Math.max(tailPeak, Math.abs(actualL[i]!), Math.abs(actualR[i]!))
    difference = Math.max(difference, Math.abs(actualL[i]! - actualR[i]!))
  }
  expect(actualL.every(Number.isFinite) && actualR.every(Number.isFinite), 'the complete stereo capture is finite').toBe(true)
  expect(tailPeak).toBeGreaterThan(0.001)
  expect(difference).toBeGreaterThan(0.01)
  expect(worst).toBeLessThan(0.00002)
})
