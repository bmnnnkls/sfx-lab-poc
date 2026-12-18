// The cost of one skipped node. An insert graph with N unheard nodes, against the same without; and a voice copy's. node run.sh skip.ts <root>
const root = process.argv[2] as string
const h = await import(`${root}/tests/harness/cpu-dormancy.ts`)
const { graphOf } = await import(`${root}/tests/harness/cpu-modulation.ts`)
const N = 40, T = 61, B = 4000
const base = graphOf('filter')
const extra = (n: number) => ({ nodes: [...base.nodes, ...Array.from({ length: n }, (_, k) => ({ id: `u${k}`, type: 'oscillator', x: 0, y: 0, params: {} }))], connections: base.connections })
const cases = [new h.PairCase('with', extra(N)), new h.PairCase('without', base)]
for (const c of cases) c.run(20000)
const t = cases.map(() => [] as number[])
for (let k = 0; k < T; k++) for (const j of k % 2 ? [1, 0] : [0, 1]) { const s = performance.now(); cases[j].run(B); t[j]!.push((performance.now() - s) * 1e6 / B) }
const q = (x: number[], p: number) => [...x].sort((a, b) => a - b)[Math.floor(p * (x.length - 1))]!
const d = t[0]!.map((v, i) => (v - t[1]![i]!) / N)
console.log('ns per unheard node a block', q(d, .5).toFixed(2), `[${q(d, .25).toFixed(2)}..${q(d, .75).toFixed(2)}]`)
