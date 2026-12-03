// The cost at rest of the uses' checks: each Low Light instrument with uses, a held chord of 4, with its scopes and with the same flat plan without them.
const root = process.argv[2] as string
const { Instrument, compileInstrumentPlan, createNonFiniteCount } = await import(`${root}/src/core/instrument/index.ts`)
const { findExampleProject } = await import(`${root}/src/core/examples/index.ts`)
const { diffProject } = await import(`${root}/src/core/sync/index.ts`)
const { flattenScopes } = await import(`${root}/src/core/patch/index.ts`)
const { SampleBank } = await import(`${root}/src/core/sample/index.ts`)
const project = findExampleProject('low-light').create()
const bank = new SampleBank()
const T = Number(process.argv[3] ?? 41), B = 200
const q = (x: number[], p: number) => [...x].sort((a, b) => a - b)[Math.floor(p * (x.length - 1))]!
const tracks = project.tracks.filter((t: any) => t.patch && ['kick', 'clap', 'bass', 'stab', 'crash'].includes(t.id))
let total = [0, 0]
for (const t of tracks) {
  const s = flattenScopes(t.patch, project.modules ?? [])
  const make = (scoped: boolean) => new Instrument(compileInstrumentPlan(s.patch, { sampleRate: 48000, voiceWidth: 1, ...(scoped ? { scopes: s.scopes } : {}) }), 48000, 8, bank, undefined, undefined, createNonFiniteCount())
  const c = [make(true), make(false)]
  const start = (i: any) => { for (const p of [48, 55, 60, 64]) i.noteOn(p, 0.8) }
  const run = (i: any, n: number) => { start(i); const a = performance.now(); for (let k = 0; k < n; k++) i.render(128); const d = performance.now() - a; i.reset?.(); return d }
  for (const i of c) for (let k = 0; k < 20; k++) run(i, B)
  const ts = [[], []] as number[][]
  for (let k = 0; k < T; k++) for (const j of k % 2 ? [1, 0] : [0, 1]) ts[j]!.push(run(c[j], B) * 1000 / B)
  const d = ts[0]!.map((v, i) => v - ts[1]![i]!)
  total[0] += q(ts[0]!, .5); total[1] += q(ts[1]!, .5)
  console.log(t.id.padEnd(8), 'scoped', q(ts[0]!, .5).toFixed(2), 'flat', q(ts[1]!, .5).toFixed(2), 'diff', q(d, .5).toFixed(2), `[${q(d, .25).toFixed(2)}..${q(d, .75).toFixed(2)}]`)
}
console.log('total', total.map((x) => x.toFixed(1)).join(' '), ((total[0]! / total[1]! - 1) * 100).toFixed(2) + '%')
