import { execFileSync } from 'node:child_process'
import os from 'node:os'

/*
 * What a harness run records about the machine, so two JSON files can be told apart and trusted or not.
 * A run is a baseline only when the machine was quiet (the 1-minute load average, before and after, below half the cores)
 * and the runner was the native one.
 */

/** The runner whose numbers match plain Node: vitest.measure.config.ts loads the files through the loader, natively. */
export const NATIVE_RUNNER = 'vitest-native'
/** Any other vitest run: its module runner makes the engine about 2x slower, so these numbers are never a baseline. */
export const MODULE_RUNNER = 'vitest-module-runner'

/** Native when the process was started with the review benchmark's loader (`execArgv` of vitest.measure.config.ts). */
export const detectRunner = (): string => (process.execArgv.some((arg) => arg.includes('review-benchmark/loader.mjs')) ? NATIVE_RUNNER : MODULE_RUNNER)

export interface Environment {
  readonly commit: string
  /** `git status --short` lines; empty when the tree is clean, `null` when git could not say. */
  readonly dirtyFiles: readonly string[] | null
  readonly node: string
  /** V8's version (`process.versions.v8`): what an object, an array or a closure costs, and what the optimiser inlines, depend on it. */
  readonly v8: string
  readonly cpu: string
  readonly cores: number
  readonly platform: string
  readonly arch: string
  /** How the run was taken: `NATIVE_RUNNER` (vitest.measure.config.ts) or `MODULE_RUNNER` (the default config). */
  readonly runner: string
  readonly sampleRate: number
  readonly blockSize: number
}

/** The 1, 5 and 15 minute load averages. */
export type LoadAverage = readonly [number, number, number]

/** git's output as it is, or null when git fails. */
const git = (...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

/** The status lines with their leading status space kept (" M file"): only the line ends go. */
const dirtyFiles = (): string[] | null => git('status', '--short')?.split('\n').filter(Boolean) ?? null

export const readEnvironment = (sampleRate: number, blockSize: number): Environment => ({
  commit: git('rev-parse', 'HEAD')?.trim() || 'unknown',
  dirtyFiles: dirtyFiles(),
  node: process.version,
  v8: process.versions.v8,
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  platform: os.platform(),
  arch: os.arch(),
  runner: detectRunner(),
  sampleRate,
  blockSize,
})

export const readLoad = (): LoadAverage => {
  const [one = 0, five = 0, fifteen = 0] = os.loadavg()
  return [one, five, fifteen]
}

/** True when the 1-minute load average was below half the core count both before and after the run, on the native runner. */
export const isBaseline = (before: LoadAverage, after: LoadAverage, cores: number, runner: string): boolean =>
  runner === NATIVE_RUNNER && before[0] < cores / 2 && after[0] < cores / 2
