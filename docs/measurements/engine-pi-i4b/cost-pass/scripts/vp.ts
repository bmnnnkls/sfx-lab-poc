// voice pair with many trials: node ... vp.ts <root> <trials>
const root = process.argv[2] as string, T = Number(process.argv[3] ?? 31)
const h = await import(`${root}/tests/harness/cpu-dormancy.ts`)
const cases = [new h.VoicePairCase('with', h.voicePairPatch(true)), new h.VoicePairCase('without', h.voicePairPatch(false)), new h.VoicePairCase('local', h.voicePairPatch(true, false))]
for (const c of cases) c.run(3000)
const N = 150
const t = cases.map(() => [] as number[])
for (let k = 0; k < T; k++) for (const j of (k % 2 ? [2, 1, 0] : [0, 1, 2])) { const s = performance.now(); cases[j].run(N); t[j]!.push((performance.now() - s) * 1000 / N) }
const med = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1]!
const q = (x: number[], p: number) => [...x].sort((a, b) => a - b)[Math.floor(p * (x.length - 1))]!
const d = (a: number, b: number) => { const x = t[a]!.map((v, i) => v - t[b]![i]!); return `${med(x).toFixed(2)} [${q(x, .25).toFixed(2)}..${q(x, .75).toFixed(2)}]` }
console.log(t.map(med).map((x) => x.toFixed(1)).join(' '), '| with-without', d(0, 1), '| local-without', d(2, 1))
