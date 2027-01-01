// low-light's instruments that have module uses: heap one set holds, ms to build the set, µs per copy. node run.sh useheap.ts <root>
import v8 from 'node:v8'
import vm from 'node:vm'
const root = process.argv[2] as string
v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void
const { Instrument, createNonFiniteCount } = await import(`${root}/src/core/instrument/index.ts`)
const { findExampleProject } = await import(`${root}/src/core/examples/index.ts`)
const { diffProject } = await import(`${root}/src/core/sync/index.ts`)
const { SampleBank } = await import(`${root}/src/core/sample/index.ts`)
const cmds = diffProject(null, findExampleProject('low-light').create(), true, { sampleRate: 48000 })
const ins = cmds.filter((c: any) => c.type === 'track/add' && c.kind === 'instrument' && c.plan)
const uses = (p: any) => [p.global, p.voice, p.shared].reduce((a: number, s: any) => a + (s.scopes?.length ?? 0), 0)
const withUses = ins.filter((c: any) => uses(c.plan) > 0)
if (process.argv[3] === 'list') for (const c of ins) console.log(c.trackId, 'uses', uses(c.plan), 'voice uses', c.plan.voice.scopes?.length ?? 0, 'voice nodes', c.plan.voice.nodes.length)
const bank = new SampleBank()
const make = () => withUses.map((c: any) => new Instrument(c.plan, 48000, c.voices, bank, undefined, undefined, createNonFiniteCount()))
for (let k = 0; k < 30; k++) make()
const t: number[] = []
for (let k = 0; k < 60; k++) { const s = performance.now(); make(); t.push(performance.now() - s) }
t.sort((a, b) => a - b)
gc(); gc()
const b = process.memoryUsage()
const kept = Array.from({ length: 8 }, make)
gc(); gc()
const a = process.memoryUsage()
console.log('instruments', withUses.length, 'heap', Math.round((a.heapUsed - b.heapUsed) / 8), 'arrayBuffers', Math.round((a.arrayBuffers - b.arrayBuffers) / 8), 'build ms median', t[30]!.toFixed(2), 'p25', t[15]!.toFixed(2))
if (kept.length !== 8) throw 1
