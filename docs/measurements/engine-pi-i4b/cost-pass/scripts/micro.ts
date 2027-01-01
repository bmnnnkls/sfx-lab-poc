// What the per-node checks of a stage with uses could cost: the loop's three flag reads per node, alone.
const flags = new Uint8Array(25), T: number[] = []
let sink = 0
const loop = (n: number) => { let c = 0; for (let b = 0; b < n; b++) { for (let i = 0; i < 25; i++) { if (i > 0 && (flags[i - 1]! & 12) !== 0) c++; if (flags[i]! !== 0) c++; if ((flags[i]! & 16) !== 0) c++ } } return c }
for (let k = 0; k < 30; k++) { const a = performance.now(); sink += loop(200000); T.push((performance.now() - a) * 1e6 / 200000) }
T.sort((a, b) => a - b); console.log('ns per stage block (25 nodes), flag reads alone', T[15]!.toFixed(1), sink)
