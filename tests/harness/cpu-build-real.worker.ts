import { PerformanceObserver } from 'node:perf_hooks'
import { parentPort, workerData } from 'node:worker_threads'
import { measureRealSlices, withCollections } from './cpu-build-slices'

/*
 * The real plans' slice row in a thread of its own (`measureRealSlicesApart`): a V8 isolate where no build has run yet. Its heap's
 * collections are observed, so the slices one fell in can be told apart, and each is listed with its kind, its length and its slice
 * (`withCollections`).
 */

const { budget, warm } = workerData as { readonly budget: number; readonly warm: boolean }
const collections: number[] = []
const kinds: number[] = []
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    collections.push(entry.startTime, entry.startTime + entry.duration)
    kinds.push((entry as unknown as { detail?: { kind?: number } }).detail?.kind ?? 0)
  }
})
observer.observe({ entryTypes: ['gc'] })
const spans: number[] = []
const row = measureRealSlices(budget, warm, spans)
// The entries come after the work that made them: wait for the last.
setTimeout(() => {
  observer.disconnect()
  parentPort?.postMessage(withCollections(row, spans, collections, kinds))
}, 100)
