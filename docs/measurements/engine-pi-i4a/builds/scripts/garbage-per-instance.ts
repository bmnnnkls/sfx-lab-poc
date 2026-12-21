// Garbage per node instance of a build at 32 x 4: allocated during the build, less what the instrument keeps (the drop when it is released).
// Run from the repository root: node --expose-gc --max-semi-space-size=256 --experimental-transform-types
//   --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i4a/builds/scripts/garbage-per-instance.ts
const R = new URL('../../../../../', import.meta.url).pathname.replace(/\/$/, '')
const { compileInstrumentPlan } = await import(R + '/src/core/instrument/plan.ts')
const { Instrument, createNonFiniteCount, instrumentBuild } = await import(R + '/src/core/instrument/index.ts')
const { SampleBank } = await import(R + '/src/core/sample/index.ts')
const { flagshipPatch } = await import(R + '/tests/harness/patches.ts')
const { defaultVoiceSettings } = await import(R + '/src/core/project/index.ts')
const v8 = await import('node:v8')
const used = () => v8.getHeapStatistics().used_heap_size
const gc = () => { (globalThis as { gc: () => void }).gc(); (globalThis as { gc: () => void }).gc() }
const settings = { ...defaultVoiceSettings(32), unison: { ...defaultVoiceSettings().unison, lanes: 4 } }
const plan = compileInstrumentPlan(flagshipPatch(), { sampleRate: 48000, voiceWidth: 2 })
const samples = new SampleBank()
const instances = 136 * plan.voice.nodes.length + plan.global.nodes.length + plan.shared.nodes.length
const holder: { instrument: unknown } = { instrument: null }
const make = (): void => {
  const build = instrumentBuild(plan, 48000, settings, samples)
  while (!build.ready) build.advance(48, true)
  holder.instrument = new Instrument(plan, 48000, settings, samples, 120, undefined, createNonFiniteCount(), undefined, build)
}
const measure = (): string => {
  holder.instrument = null; gc()
  const h0 = used()
  make()
  const h1 = used()
  gc()
  const h2 = used()
  holder.instrument = null; gc()
  const h3 = used()
  const kept = h2 - h3
  return `allocated ${((h1 - h0) / instances).toFixed(0)} B, kept ${(kept / instances).toFixed(0)} B, garbage ${((h1 - h0 - kept) / instances).toFixed(0)} B per instance`
}
measure(); measure()
console.log(measure()); console.log(measure())
