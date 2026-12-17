import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url))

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
    // `dormancy-twin.test.ts` keeps every cell's renders and needs about 4 GB of heap, Node's default limit (a little less on CI's
    // runner than on a larger machine, where it ran out).
    execArgv: ['--max-old-space-size=6144'],
  },
})
