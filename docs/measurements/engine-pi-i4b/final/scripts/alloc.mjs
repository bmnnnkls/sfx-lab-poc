const S=process.argv[2]
const m=p=>{const j=require(p);return new Map(j.alloc.map(r=>[r.id,r]))}
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const t=m(S+'/run-1/cpu-alloc.json'),a=m(S+'/i4a-run-1/cpu-alloc.json')
const f=x=>x===undefined?'-':x.toFixed(3)
console.log('id | I4a | tree | trials(tree) | collections')
for(const [id,r] of t){const q=a.get(id);const tb=r.bytesPerBlock,ab=q?.bytesPerBlock
 if(!id.startsWith('alloc/node/')||tb>0||(ab??0)>0) { if(tb!==ab||process.argv[3]==='all') console.log(id,'|',f(ab),'|',f(tb),'|',r.trials.map(x=>x.toFixed(2)).join('/'),'|',r.collections)}}
for(const [id] of a) if(!t.has(id)) console.log('ONLY I4a',id)
console.log('tree nodes rows',[...t.keys()].filter(i=>i.startsWith('alloc/node/')).length,'nonzero',[...t].filter(([i,r])=>i.startsWith('alloc/node/')&&r.bytesPerBlock>0).length)
console.log('tree collections>0',[...t].filter(([i,r])=>r.collections>0).map(x=>x[0]))
