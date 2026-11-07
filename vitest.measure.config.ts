import { defineConfig } from 'vitest/config'

/*
 * The config of `npm run measure` (tests/measure, MEASURE=1 only). `npm test` keeps vite.config.ts.
 *
 * Vitest's module runner rewrites every import into a property lookup, and the engine's hot loops pay for it: about 2x
 * the ms per block of plain Node. Here the files load as native Node modules, through the loader the review benchmark
 * scripts use (it resolves the extensionless `.ts` imports), so the numbers match `examples.mjs` and plain scripts.
 * The measure files and the code they reach import by relative path, so the `@` aliases of vite.config.ts aren't needed.
 *
 * Needs Node 24 here; CI's `node-version: 22` is enough from 22.15, since the loader uses `module.registerHooks`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/measure/**/*.measure.test.ts'],
    // One file at a time: two measurements in parallel workers time each other.
    fileParallelism: false,
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', '--import', './scripts/review-benchmark/loader.mjs'],
    experimental: { viteModuleRunner: false },
  },
})
