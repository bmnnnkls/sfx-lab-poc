import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Environment, type LoadAverage, isBaseline, readEnvironment, readLoad } from './environment'
import type { MeasuredRow } from './timing'

/*
 * What a measure file does with its rows: put the environment and the load around them, print the JSON, and write it to
 * `cpu-<section>.json` in `MEASURE_OUT_DIR` when that is set (vitest's own output shares the console, so the file is the
 * clean copy). One file per section, because each measure file runs in its own process.
 */

/** `<dir>/cpu-<section>.json`. */
export const reportPath = (dir: string, section: string): string => join(dir, `cpu-${section}.json`)

/** Writes the JSON text to `reportPath(dir, section)`, creating the folder; returns the path. */
export const writeReport = (dir: string, section: string, json: string): string => {
  mkdirSync(dir, { recursive: true })
  const path = reportPath(dir, section)
  writeFileSync(path, json)
  return path
}

/** The report around `rows`: `extra` first, so a key of it that is also one of the fixed ones cannot replace it. */
const reportOf = <Row extends MeasuredRow>(section: string, environment: Environment, loadBefore: LoadAverage, loadAfter: LoadAverage, rows: Row[], extra: Record<string, unknown>) => ({
  ...extra,
  environment,
  loadBefore,
  loadAfter,
  baseline: isBaseline(loadBefore, loadAfter, environment.cores, environment.runner),
  [section]: rows,
})

/** Prints the JSON and, with `MEASURE_OUT_DIR`, writes it. */
const publish = (section: string, report: object): void => {
  const json = `${JSON.stringify(report, null, 2)}\n`
  process.stdout.write(json)
  const dir = process.env.MEASURE_OUT_DIR
  if (dir) writeReport(dir, section, json)
}

/**
 * Runs `measure` between two readings of the load average and reports `{ environment, loadBefore, loadAfter, baseline, [section]: rows, ...extra }`.
 * `extra` is for facts about the run that are not rows (a list of what was left out and why); a function is called after
 * `measure`, for facts it finds out.
 */
export const takeReport = <Row extends MeasuredRow>(section: string, sampleRate: number, blockSize: number, measure: () => Row[], extra: Record<string, unknown> | (() => Record<string, unknown>) = {}): Row[] => {
  const environment = readEnvironment(sampleRate, blockSize)
  const loadBefore = readLoad()
  const rows = measure()
  const loadAfter = readLoad()
  publish(section, reportOf(section, environment, loadBefore, loadAfter, rows, typeof extra === 'function' ? extra() : extra))
  return rows
}

/** `takeReport` for a measurement that awaits (the allocation probe waits for the collector's notices). */
export const takeReportAsync = async <Row extends MeasuredRow>(section: string, sampleRate: number, blockSize: number, measure: () => Promise<Row[]>, extra: Record<string, unknown> | (() => Record<string, unknown>) = {}): Promise<Row[]> => {
  const environment = readEnvironment(sampleRate, blockSize)
  const loadBefore = readLoad()
  const rows = await measure()
  const loadAfter = readLoad()
  publish(section, reportOf(section, environment, loadBefore, loadAfter, rows, typeof extra === 'function' ? extra() : extra))
  return rows
}
