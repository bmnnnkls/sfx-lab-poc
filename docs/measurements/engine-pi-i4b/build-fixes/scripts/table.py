import json,sys
S=sys.argv[1]
runs=['i4a-1','i4a-2','base-1','base-2','tree-1','tree-2']
def load(r,f): return json.load(open(f'{S}/{r}/{f}.json'))
for r in runs:
    e=load(r,'cpu-builds'); print(r,e['environment'].get('commit'),e['environment'].get('dirtyFiles'),'baseline',e['baseline'],[round(x,2) for x in e['loadBefore']])
print('\nkeys of a slice row:',[k for k in load('tree-1','cpu-build-slices')['build-slices'][0] if k!='trials'])
print('\n%-46s'%'builds, ms (heap MB)',*['%16s'%r for r in runs])
for i,b in enumerate(load('tree-1','cpu-builds')['builds']):
    print('%-46s'%b['id'],*['%7.2f (%5.2f)  '%((lambda x:(x['median'],x['heapBytes']/1e6))(next(y for y in load(r,'cpu-builds')['builds'] if y['id']==b['id']))) for r in runs])
print('\nslices: every p99 field')
for b in load('tree-1','cpu-build-slices')['build-slices']:
    fs=[k for k in b if 'p99' in k.lower()]
    for f in fs:
        vals=[]
        for r in runs:
            y=[y for y in load(r,'cpu-build-slices')['build-slices'] if y['id']==b['id']]
            v=y[0].get(f) if y else None
            vals.append('%16s'%('%.3f'%v if isinstance(v,(int,float)) else v))
        print('%-46s'%(b['id']+' '+f),*vals)
print('\ngarbage, heap MB')
for b in load('tree-1','cpu-build-garbage')['build-garbage']:
    print('%-58s'%b['id'],*['%8.2f'%(next(y for y in load(r,'cpu-build-garbage')['build-garbage'] if y['id']==b['id'])['heapBytes']/1e6) for r in runs])
