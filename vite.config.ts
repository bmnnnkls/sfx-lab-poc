import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/*
 * Test files CI leaves out: each needs more memory, or more of the run, than CI's runner (4 cores, 16 GB) has to spare. A local
 * `npm test` runs them, and so does the gate. Figures from 2026-12-18 on an M3 Pro (worker's peak resident size, heap at the
 * file's end, alone and in a full run) and from pull request 11's two CI runs. BACKLOG T18 says what brings each back.
 */
const CI_EXCLUDED_TESTS = [
  // 5.7 GB resident, 4.4 GB heap; 34 s alone, 54 s in a full run. On CI it took 331 s, and in the next run ran out of heap.
  'src/core/instrument/dormancy-twin.test.ts',
  // 1.9 GB resident, 1.1 GB heap; 12 s alone, 20 s in a full run. On CI 72 s and 55 s, the longest file after the twin.
  'src/core/instrument/dormancy-differential.test.ts',
]

export default defineConfig({
  // Overridden in CI so the app works when served from a sub-path (GitHub Pages).
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Keep stable framework/menu dependencies cacheable across application edits.
          // Match package boundaries and both path separators; leave the warning limit intact.
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'ui-vendor', test: /node_modules[\\/](@radix-ui|@floating-ui)[\\/]/ },
            { name: 'layout-vendor', test: /node_modules[\\/]flexlayout-react[\\/]/ },
            // The pure model, apart from the state layer, so neither passes the warning limit. The Factory library's code
            // (core/examples/factory) stays out: it is imported dynamically, and a group would pull it into this eager chunk.
            { name: 'core', test: /[\\/]src[\\/]core[\\/](?!examples[\\/]factory[\\/])/ },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@core': fromRoot('./src/core'),
      '@audio': fromRoot('./src/audio'),
      '@storage': fromRoot('./src/storage'),
      '@state': fromRoot('./src/state'),
      '@ui': fromRoot('./src/ui'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    // GitHub Actions sets `CI`. Vitest's own excludes stay.
    exclude: process.env.CI ? [...configDefaults.exclude, ...CI_EXCLUDED_TESTS] : configDefaults.exclude,
    // `dormancy-twin.test.ts` keeps every cell's renders, about 4.4 GB of heap, over Node's default limit (4.2 GB here, less on a
    // smaller machine). Under the default it still passes here, alone, but takes 71 s instead of 34.
    execArgv: ['--max-old-space-size=6144'],
  },
})
