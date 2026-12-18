import { readFileSync, writeFileSync } from 'node:fs'
const ROOT = process.env.ROOT as string
const { presetCases, PresetRun } = await import(`${ROOT}/tests/harness/cpu-presets.ts`)
const { requireNodeDefinition } = await import(`${ROOT}/src/core/dsp/index.ts`)
const SP = process.env.SP as string // a folder holding rows43.json, with a slash at the end
const rows: string[] = JSON.parse(readFileSync(SP + 'rows43.json', 'utf8'))
const setup = { sampleRate: 48000, structural: new Float64Array(8), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 }
const proto = Object.getPrototypeOf(requireNodeDefinition('oscillator').create(setup))
let varying = 0, all = 0, waveBuf = 0
const pv = proto.processVarying, p = proto.process
proto.processVarying = function (...a: any[]) { varying++; return pv.apply(this, a) }
proto.process = function (...a: any[]) { all++; if (a[2].buffers[0]) waveBuf++; return p.apply(this, a) }
const out: Record<string, unknown> = {}
for (const row of rows) {
  const part = row.split('/').at(-1) as string
  const preset = presetCases().find((c: any) => c.id === row.slice(0, row.length - part.length - 1))
  const run = new PresetRun(preset, part === 'per-voice' ? 'chord' : part)
  run.render(1); varying = all = waveBuf = 0; run.render(5)
  const blocks = 5 * 375
  out[row] = { perBlock: all / blocks, varyingPerBlock: varying / blocks, waveformBuffered: waveBuf }
  console.log(row.slice(7).padEnd(40), 'oscillator calls/block', (all / blocks).toFixed(2), 'under a buffer', (varying / blocks).toFixed(2), 'waveform buffered', waveBuf)
}
writeFileSync(SP + 'varying.json', JSON.stringify(out, null, 1))
