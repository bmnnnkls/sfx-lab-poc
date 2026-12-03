// what the copies of the flagship (and Low Light 6's uses) hold: listens, switches, scopes
const root = process.argv[2] as string
const { Instrument, compileInstrumentPlan, createNonFiniteCount } = await import(`${root}/src/core/instrument/index.ts`)
const { flagshipPatch } = await import(`${root}/tests/harness/patches.ts`)
const { SampleBank } = await import(`${root}/src/core/sample/index.ts`)
const plan = compileInstrumentPlan(flagshipPatch(), { sampleRate: 48000, voiceWidth: 2 })
const i = new Instrument(plan, 48000, { count: 8, unison: { lanes: 4, detune: 12, spread: 0.5, blend: 1 } }, new SampleBank(), undefined, undefined, createNonFiniteCount())
const c = i.running().copies[0]![0]!
const l = c.nodes.filter((n: any) => n.listens)
console.log('voice nodes', c.nodes.length, 'switches', c.switches.length, 'listening', l.length, 'sources', l.map((n: any) => n.listens.at.length), 'tails', c.switches.filter((n: any) => n.switch.tailAt.length).length, 'inputs', c.switches.filter((n: any) => n.switch.inputs).length, 'holds', c.holds.length, 'sums', c.nodes.reduce((a: number, n: any) => a + n.sums.length, 0), 'block nodes', c.blockNodes, 'tables', c.nodes.reduce((a: number, n: any) => a + n.tables.length, 0))
