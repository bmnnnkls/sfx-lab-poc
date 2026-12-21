// The walk of every sounding copy at a shared switch, on the 80-node voice at 32 × 4: the voice's last node crosses into a shared gain that is toggled.
const root = process.argv[2] as string
const { Instrument, compileInstrumentPlan, createNonFiniteCount } = await import(`${root}/src/core/instrument/index.ts`)
const { walkDormancy, walkCopy, dormancyWalks } = await import(`${root}/src/core/instrument/dormancy.ts`)
const { voice80Patch } = await import(`${root}/tests/harness/patches.ts`)
const { SampleBank } = await import(`${root}/src/core/sample/index.ts`)
const base = voice80Patch()
const out = base.nodes.find((n: any) => n.type === 'output')
const into = base.connections.filter((c: any) => c.to.node === out.id)
// Each source of the Output also feeds a shared reverb -> gain -> an output of its own, so the shared stage reads the voice.
const patch = { nodes: [...base.nodes, { id: 's_rev', type: 'reverb', x: 0, y: 0, params: {} }, { id: 's_g', type: 'gain', x: 0, y: 0, params: { gain: 0.3 } }, { id: 's_out', type: 'output', x: 0, y: 0, params: {} }],
  connections: [...base.connections, ...into.map((c: any, k: number) => ({ id: `s${k}`, from: c.from, to: { node: 's_rev', port: 'in' } })), { id: 'sx', from: { node: 's_rev', port: 'out' }, to: { node: 's_g', port: 'in' } }, { id: 'sy', from: { node: 's_g', port: 'out' }, to: { node: 's_out', port: 'in' } }] }
const plan = compileInstrumentPlan(patch, { sampleRate: 48000, voiceWidth: 2 })
const i = new Instrument(plan, 48000, { count: 32, unison: { lanes: 4, detune: 12, spread: 0.5, blend: 1 } }, new SampleBank(), undefined, undefined, createNonFiniteCount())
for (let p = 0; p < 32; p++) i.noteOn(36 + p, 0.8)
for (let b = 0; b < 30; b++) i.render(128)
const run = i.running()
const copies = i.voiceNotes().flatMap((n: any) => [...run.copies[n.slot]])
const walkAll = () => { const s = performance.now(); for (const c of copies) walkDormancy(c, run.shared); return (performance.now() - s) * 1000 }
for (let k = 0; k < 300; k++) walkAll()
const on = Array.from({ length: 101 }, walkAll).sort((a, b) => a - b)
i.setParam('s_g', 'active', 0)
for (let b = 0; b < 30; b++) i.render(128)
const off = Array.from({ length: 101 }, walkAll).sort((a, b) => a - b)
console.log('voice nodes', plan.voice.nodes.length, 'outside', plan.voice.dormancy?.outside, 'copies', copies.length, 'all copies walked: on', on[50]!.toFixed(0), 'µs, shared reader off', off[50]!.toFixed(0), 'µs; per copy ns', (on[50]! * 1000 / copies.length).toFixed(0))
// Walks per toggle (counted) and the block's time.
const w = dormancyWalks()
i.setParam('s_g', 'active', 1)
for (let b = 0; b < 30; b++) i.render(128)
console.log('walks in one toggle', dormancyWalks() - w)
{
  // The block's own time, at rest, and the mean of the blocks of toggles (each toggle 10 blocks apart).
  const times: number[] = []
  for (let b = 0; b < 200; b++) { const s = performance.now(); i.render(128); times.push((performance.now() - s) * 1000) }
  times.sort((a, b) => a - b)
  const spikes: number[] = []
  let v = 0
  for (let k = 0; k < 30; k++) { i.setParam('s_g', 'active', v); v = 1 - v; let worst = 0; for (let b = 0; b < 10; b++) { const s = performance.now(); i.render(128); worst = Math.max(worst, (performance.now() - s) * 1000) } spikes.push(worst) }
  spikes.sort((a, b) => a - b)
  console.log('block at rest µs', times[100]!.toFixed(0), 'worst block of a toggle µs (median)', spikes[15]!.toFixed(0))
}
