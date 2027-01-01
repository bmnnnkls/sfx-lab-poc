import {readFileSync,existsSync} from 'node:fs'
const D=process.argv[2]
const rd=f=>existsSync(`${D}/${f}`)?JSON.parse(readFileSync(`${D}/${f}`)):null
const sl=rd('cpu-build-slices.json')?.['build-slices'],b=rd('cpu-builds.json')?.builds,g=rd('cpu-build-garbage.json')?.['build-garbage']
if(!sl||!b||!g){console.log(D,'missing');process.exit()}
const f=(id)=>sl.find(r=>r.id===id)
const gi=(i)=>g.find(r=>r.id===i)
const x=(n)=>n==null?'-':n.toFixed(3)
const row=[
 x(f('build/slice/real@48')?.p99Uncollected), x(f('build/slice/real@48')?.median), x(f('build/slice/real-cold@48')?.p99Uncollected),
 x(b.find(r=>r.id==='build/flagship/32x4')?.median), x(b.find(r=>r.id==='build/flagship/16x8')?.median),
 (gi('garbage/voice80/32x1/count-32-24/allocated')?.median/1e6).toFixed(2),(gi('garbage/voice80/32x1/one-node/allocated')?.median/1e6).toFixed(2),
 (gi('garbage/voice80/32x1/count-32-24/live')?.median/1e6).toFixed(2)]
console.log(D.split('/').pop().padEnd(14),row.join('  '))
