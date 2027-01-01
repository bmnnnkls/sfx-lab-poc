import fs from 'node:fs'
const [file, ...dirs] = process.argv.slice(2)
const R = dirs.map(d => { const j = JSON.parse(fs.readFileSync(`${d}/${file}`,'utf8')); const m = new Map(); for (const v of Object.values(j)) if (Array.isArray(v)) for (const r of v) if (r && r.id) m.set(r.id, r); return m })
for (const id of R[0].keys()) console.log(id.padEnd(44), R.map(m => { const r=m.get(id); return r ? r.median.toFixed(3).padStart(9) + (r.aboveLight!==undefined ? ` (${r.aboveLight.toFixed(3)} fl ${r.floor.toFixed(3)})`:'') + (r.heapBytes? ` heap ${r.heapBytes} ab ${r.arrayBufferBytes}`:'') : '-' }).join(' | '))
