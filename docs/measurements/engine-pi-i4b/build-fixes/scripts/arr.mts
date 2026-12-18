// Bytes a block of the arrangement scene alone, with or without the startup warming. node ... arr.mts <tree> <warm|cold>
const root = process.argv[2], warm = process.argv[3] === 'warm'
const { arrangementScene, measureSceneAllocation } = await import(root + '/tests/harness/alloc.ts')
if (warm) (await import(root + '/src/core/dsp/index.ts')).warmNodeCreates(48000)
const row = await measureSceneAllocation(arrangementScene())
console.log(process.argv[3], 'median', row.median.toFixed(3), 'trials', row.trials.map((x: number) => x.toFixed(2)).join(' '), 'stable', row.warmUpStable, 'warmed', row.warmUpBlocks)
