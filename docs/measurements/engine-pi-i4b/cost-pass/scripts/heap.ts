// what one flagship instrument at 32x4 holds, by constructor (two heap snapshots): node run.sh heap.ts <root>
import v8 from 'node:v8'
import vm from 'node:vm'
const root = process.argv[2] as string
v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void
const { instrumentFromPatch, createNonFiniteCount } = await import(`${root}/src/core/instrument/index.ts`)
const { flagshipPatch } = await import(`${root}/tests/harness/patches.ts`)
const { defaultVoiceSettings } = await import(`${root}/src/core/project/index.ts`)
const { SampleBank } = await import(`${root}/src/core/sample/index.ts`)
const set = (count: number, lanes: number) => ({ ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings().unison, lanes } })
const make = () => instrumentFromPatch(flagshipPatch(), 48000, set(32, 4), new SampleBank(), undefined, undefined, createNonFiniteCount())
for (let k = 0; k < 3; k++) make()
gc(); gc()
const before = process.memoryUsage()
const kept = [make(), make(), make(), make()]
gc(); gc()
const after = process.memoryUsage()
console.log('heap per instrument', Math.round((after.heapUsed - before.heapUsed) / 4), 'arrayBuffers', Math.round((after.arrayBuffers - before.arrayBuffers) / 4))
if (process.argv[3] === 'snap') {
  const chunks: string[] = []
  for await (const c of v8.getHeapSnapshot()) chunks.push(String(c))
  const s = JSON.parse(chunks.join(''))
  const F = s.snapshot.meta.node_fields, types = s.snapshot.meta.node_types[0], w = F.length
  const by = new Map<string, [number, number]>()
  for (let i = 0; i < s.nodes.length; i += w) { const k = types[s.nodes[i]] + ':' + (types[s.nodes[i]] === 'object' || types[s.nodes[i]] === 'native' || types[s.nodes[i]]==='array' ? s.strings[s.nodes[i + 1]].slice(0, 40) : ''); const e = by.get(k) ?? [0, 0]; e[0]++; e[1] += s.nodes[i + 3]; by.set(k, e) }
  for (const [k, [n, b]] of [...by].sort((x, y) => y[1][1] - x[1][1]).slice(0, 22)) console.log(k.padEnd(46), String(n).padStart(8), (b / 1e6).toFixed(2), 'MB')
}
if (kept.length !== 4) throw 1
