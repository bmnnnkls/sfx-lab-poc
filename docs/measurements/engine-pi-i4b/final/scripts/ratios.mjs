import {readFileSync} from 'node:fs'
const O=process.argv[2]
const rows=(p)=>{const j=JSON.parse(readFileSync(p,'utf8'));const m=new Map();for(const [k,v] of Object.entries(j))if(Array.isArray(v))for(const r of v)if(r&&r.id&&typeof r.median==='number')m.set(r.id,r.median);return m}
const out={}
for(const f of ['scenes','nodes','presets','modulation']){
  const t=[1,2].map(n=>rows(`${O}/run-${n}/cpu-${f}.json`)),a=[1,2].map(n=>rows(`${O}/i4a-run-${n}/cpu-${f}.json`))
  const res=[];const onlyT=[],onlyA=[]
  for(const [id,v] of t[0]){ if(!a[0].has(id)||!t[1].has(id)||!a[1].has(id)){onlyT.push(id);continue}
    const tm=(v+t[1].get(id))/2, am=(a[0].get(id)+a[1].get(id))/2; res.push({id,t:tm,a:am,r:tm/am}) }
  for(const [id] of a[0]) if(!t[0].has(id)) onlyA.push(id)
  const gm=Math.exp(res.reduce((s,x)=>s+Math.log(x.r),0)/res.length)
  const sumT=res.reduce((s,x)=>s+x.t,0),sumA=res.reduce((s,x)=>s+x.a,0)
  const over=res.filter(x=>x.r>1.10).sort((x,y)=>y.r-x.r), under=res.filter(x=>x.r<0.90).length
  const sorted=[...res].sort((x,y)=>y.r-x.r)
  console.log(`## ${f}: ${res.length} rows matched, onlyTree ${onlyT.length}, onlyI4a ${onlyA.length}, geomean ${gm.toFixed(3)}, sum ${sumA.toFixed(4)} -> ${sumT.toFixed(4)}, >1.10: ${over.length}, <0.90: ${under}, max ${sorted[0].r.toFixed(3)} (${sorted[0].id}), min ${sorted.at(-1).r.toFixed(3)}`)
  if(onlyT.length) console.log('  onlyTree:',onlyT.join(', ').slice(0,1500))
  if(onlyA.length) console.log('  onlyI4a:',onlyA.join(', ').slice(0,500))
  if(process.argv[3]==='v'){ for(const x of over) console.log(`  OVER ${x.id} ${x.a.toFixed(4)} -> ${x.t.toFixed(4)} ${x.r.toFixed(3)}`); }
  else for(const x of over.slice(0,40)) console.log(`  OVER ${x.id} ${x.a.toFixed(4)} -> ${x.t.toFixed(4)} ${x.r.toFixed(3)}`)
  out[f]=res
}
import('node:fs').then(fs=>fs.writeFileSync(O+'/ratios.json',JSON.stringify(out)))
