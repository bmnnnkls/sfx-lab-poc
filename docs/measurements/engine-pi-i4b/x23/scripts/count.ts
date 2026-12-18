import { readFileSync, writeFileSync } from 'node:fs'
const ROOT = process.env.ROOT as string
const { presetCases, projectFor } = await import(`${ROOT}/tests/harness/cpu-presets.ts`)
const { diffProject } = await import(`${ROOT}/src/core/index.ts`)
const SP = process.env.SP as string // a folder holding rows43.json, with a slash at the end
const rows: string[] = JSON.parse(readFileSync(SP + 'rows43.json', 'utf8'))
const out: Record<string, unknown> = {}
for (const row of rows) {
  const part = row.split('/').at(-1) as string
  const preset = presetCases().find((c: any) => c.id === row.slice(0, row.length - part.length - 1))
  let notes = 0, read = 0, oscillators = 0, voiceNodes = 0
  for (const command of diffProject(null, projectFor(preset, 'held'), true, { sampleRate: 48000 }) as any[]) {
    const plan = command.plan
    if (command.type !== 'track/add' || plan?.voice === undefined) continue
    for (const node of plan.voice.nodes) { voiceNodes++; if (node.type === 'oscillator') oscillators++; if (node.type === 'note') { notes++; read += node.read.reduce((a: number, b: number) => a + b, 0) } }
  }
  out[row] = { notes, read, oscillators, voiceNodes }
}
writeFileSync(SP + 'counts.json', JSON.stringify(out, null, 1))
console.log(JSON.stringify(Object.fromEntries(Object.entries(out).slice(0, 3))))
