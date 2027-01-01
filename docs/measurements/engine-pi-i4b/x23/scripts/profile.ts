import { writeFileSync, readFileSync } from 'node:fs'
import { Session } from 'node:inspector'
const ROOT = process.env.ROOT as string
const { presetCases, PresetRun } = await import(`${ROOT}/tests/harness/cpu-presets.ts`)
const SP = process.env.SP as string // a folder holding rows43.json, with a slash at the end
const rows: string[] = JSON.parse(readFileSync(SP + 'rows43.json', 'utf8'))
const cases = presetCases()
const session = new Session()
session.connect()
const post = (method: string, params: object = {}): Promise<any> => new Promise((done, fail) => (session as any).post(method, params, (error: unknown, value: unknown) => (error ? fail(error) : done(value))))
await post('Profiler.enable')
await post('Profiler.setSamplingInterval', { interval: 100 })
const out: Record<string, unknown> = {}
// Every case warmed first, so each profile sees the call sites as the harness does.
for (const each of cases) for (const part of ['chord', 'pattern']) { const run = new PresetRun(each, part); run.render(0.5) }
for (const row of rows) {
  const part = row.split('/').at(-1) as string
  const id = row.slice(0, row.length - part.length - 1)
  const preset = cases.find((each: { id: string }) => each.id === id)
  const run = new PresetRun(preset, part === 'per-voice' ? 'chord' : part)
  run.render(1)
  await post('Profiler.start')
  run.render(5)
  const { profile } = await post('Profiler.stop')
  const self = new Map<string, number>()
  const byId = new Map(profile.nodes.map((n: any) => [n.id, n]))
  let total = 0
  for (const s of profile.samples) {
    const f = (byId.get(s) as any).callFrame
    const name = `${f.functionName || '(anonymous)'} ${String(f.url).split('/').at(-1)}`
    self.set(name, (self.get(name) ?? 0) + 1)
    total++
  }
  out[row] = { samples: total, top: [...self].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, n]) => [name, Math.round((1000 * n) / total) / 10]), note: [...self].filter(([name]) => name.includes('note.node')).reduce((sum, [, n]) => sum + n, 0) / total }
}
writeFileSync(SP + (process.env.OUT as string), JSON.stringify(out, null, 1))
console.log(Object.keys(out).length)
