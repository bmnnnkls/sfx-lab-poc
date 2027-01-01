/**
 * What a worklet trace's long callbacks and late callback starts hold (I4a step 4): read from the marks `worklet-capacity.ts`'s shim
 * stamps on the audio thread and V8's own events there.
 *
 * - Each callback over the quantum: its render's time, its time on the thread's clock (`tts`, where the trace has it: a callback that
 *   ran long on the wall clock but not on the thread's was descheduled), the build units placed in its block (the `F1:build:<units>:
 *   <installs>` mark stamped after the render), the time of its block's slice (the `F1:slice:start`/`:end` marks around the engine's
 *   `builds.step`, in traces that have them) and the callback's time without it, the structural commands handled since the callback
 *   before it, and any collection in it.
 * - Each gap between two callback starts over two quanta: the commands handled in it, each with its handler's time (the
 *   `F1:command:<type>:start`/`:end` marks around `engine.apply`; a trace from before them has one `F1:command:<type>` mark) and the
 *   whole message event's (the `FunctionCall` around it: the plan's deserialization and the handler), the collections in it, and the
 *   cause read from those: `command`, `collection`, `both` or `none`.
 * - The callbacks of the blocks a build placed units in, and the others, side by side.
 *
 * Run alone over a capture folder: `trace-attribution.ts <folder> [<out file>]` writes `<folder>/attribution.json`, or the file given.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

interface TraceEvent { name?: string; ph?: string; pid: number; tid: number; ts: number; tts?: number; dur?: number; args?: { data?: { message?: string } } }

const messageOf = (event: TraceEvent): string | undefined => {
  const data = event.args?.data
  return data !== null && typeof data === 'object' ? data.message : undefined
}

const summary = (values: number[], limit: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return { count: sorted.length, p50: sorted[Math.floor(sorted.length * 0.5)], p99: sorted[Math.floor(sorted.length * 0.99)], max: sorted.at(-1), over: sorted.filter((value) => value > limit).length }
}

/** The attribution of a trace's events, with the quantum in ms; `fromSeconds` leaves out the start of playback. */
export const attribute = (events: readonly TraceEvent[], quantumMs: number, fromSeconds = 2) => {
  const anchor = events.find((event) => messageOf(event) === 'F1:callback:start')
  if (!anchor) return null
  const thread = events.filter((event) => event.pid === anchor.pid && event.tid === anchor.tid).sort((a, b) => a.ts - b.ts)
  const first = thread.find((event) => messageOf(event) === 'F1:callback:start')!.ts
  const seconds = (ts: number) => (ts - first) / 1e6
  const collections = thread.filter((event) => event.name === 'MajorGC' || event.name === 'MinorGC')
  const calls = thread.filter((event) => event.name === 'FunctionCall' && event.ph === 'X')
  const gcIn = (from: number, to: number) => collections.filter((event) => event.ts < to && event.ts + (event.dur ?? 0) > from).map((event) => ({ name: event.name, ms: (event.dur ?? 0) / 1000 }))
  // The callbacks, each with its render, its block's build mark and its thread time.
  interface Callback { start: number; end: number; tts?: number; ttsEnd?: number; render?: number; units: number; installs: number; slice: number | null }
  const callbacks: Callback[] = []
  // The structural commands, each with its handler's times.
  interface Command { type: string; start: number; end?: number }
  const commands: Command[] = []
  let open: Callback | null = null
  let renderStart = 0
  let sliceStart = 0
  for (const event of thread) {
    const message = messageOf(event)
    if (message === undefined) continue
    if (message === 'F1:callback:start') open = { start: event.ts, end: event.ts, tts: event.tts, units: 0, installs: 0, slice: null }
    else if (message === 'F1:callback:end' && open) {
      open.end = event.ts
      open.ttsEnd = event.tts
      callbacks.push(open)
      open = null
    } else if (message === 'F1:engine:start') renderStart = event.ts
    else if (message === 'F1:slice:start') sliceStart = event.ts
    else if (message === 'F1:slice:end' && open) open.slice = (open.slice ?? 0) + (event.ts - sliceStart) / 1000
    else if (message === 'F1:engine:end' && open) open.render = (event.ts - renderStart) / 1000
    else if (message.startsWith('F1:build:') && open) {
      const [, , units, installs] = message.split(':')
      open.units = Number(units)
      open.installs = Number(installs ?? 0)
    } else if (message.startsWith('F1:command:')) {
      const parts = message.slice('F1:command:'.length).split(':')
      if (parts.at(-1) === 'end') {
        const type = parts.slice(0, -1).join(':')
        const begun = [...commands].reverse().find((command) => command.type === type && command.end === undefined)
        if (begun) begun.end = event.ts
      } else commands.push({ type: parts.at(-1) === 'start' ? parts.slice(0, -1).join(':') : parts.join(':'), start: event.ts })
    }
  }
  const commandRecord = (command: Command) => {
    const call = calls.find((event) => event.ts <= command.start && event.ts + (event.dur ?? 0) >= command.start)
    return { type: command.type, relativeSeconds: seconds(command.start), handlerMs: command.end === undefined ? null : (command.end - command.start) / 1000, messageMs: call ? (call.dur ?? 0) / 1000 : null }
  }
  const late = callbacks.filter((callback) => seconds(callback.start) >= fromSeconds)
  const overQuantum = callbacks
    .map((callback, index) => ({ callback, index }))
    .filter(({ callback }) => (callback.end - callback.start) / 1000 > quantumMs)
    .map(({ callback, index }) => {
      const before = callbacks[index - 1]?.end ?? 0
      return {
        relativeSeconds: seconds(callback.start),
        ms: (callback.end - callback.start) / 1000,
        renderMs: callback.render ?? null,
        threadMs: callback.tts !== undefined && callback.ttsEnd !== undefined ? (callback.ttsEnd - callback.tts) / 1000 : null,
        buildUnits: callback.units,
        installs: callback.installs,
        sliceMs: callback.slice,
        withoutSliceMs: callback.slice === null ? null : (callback.end - callback.start) / 1000 - callback.slice,
        commandsBefore: commands.filter((command) => command.start >= before && command.start <= callback.start).map(commandRecord),
        collections: gcIn(callback.start, callback.end),
      }
    })
  interface Gap {
    relativeSeconds: number
    ms: number
    openingCallbackMs: number
    openingBuildUnits: number
    commands: ReturnType<typeof commandRecord>[]
    collections: ReturnType<typeof gcIn>
    cause: string
  }
  const gaps: Gap[] = []
  for (let i = 1; i < callbacks.length; i++) {
    const [a, b] = [callbacks[i - 1]!, callbacks[i]!]
    const ms = (b.start - a.start) / 1000
    if (ms <= 2 * quantumMs) continue
    const handled = commands.filter((command) => command.start > a.start && command.start < b.start).map(commandRecord)
    const gc = gcIn(a.start, b.start)
    gaps.push({
      relativeSeconds: seconds(b.start),
      ms,
      openingCallbackMs: (a.end - a.start) / 1000,
      openingBuildUnits: a.units,
      commands: handled,
      collections: gc,
      cause: handled.length > 0 && gc.length > 0 ? 'both' : handled.length > 0 ? 'command' : gc.length > 0 ? 'collection' : 'none',
    })
  }
  const time = (callback: Callback) => (callback.end - callback.start) / 1000
  return {
    fromSeconds,
    quantumMs,
    callbacks: {
      withBuild: summary(late.filter((callback) => callback.units > 0).map(time), quantumMs),
      withoutBuild: summary(late.filter((callback) => callback.units === 0).map(time), quantumMs),
      // The slices' own time, in the blocks a build placed units in, and the callbacks with that time taken out.
      slices: summary(late.flatMap((callback) => (callback.slice !== null && callback.units > 0 ? [callback.slice] : [])), quantumMs),
      withoutSlices: summary(late.map((callback) => time(callback) - (callback.slice ?? 0)), quantumMs),
      overQuantum,
    },
    gaps: {
      limitMs: 2 * quantumMs,
      over: gaps,
      afterStart: gaps.filter((gap) => gap.relativeSeconds >= fromSeconds).length,
      byCause: Object.fromEntries(['command', 'collection', 'both', 'none'].map((cause) => [cause, gaps.filter((gap) => gap.relativeSeconds >= fromSeconds && gap.cause === cause).length])),
    },
    commands: { count: commands.length, handlerMs: summary(commands.flatMap((command) => (command.end === undefined ? [] : [(command.end - command.start) / 1000])), quantumMs) },
    collections: { major: collections.filter((event) => event.name === 'MajorGC' && seconds(event.ts) >= fromSeconds).length, minor: collections.filter((event) => event.name === 'MinorGC' && seconds(event.ts) >= fromSeconds).length },
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const folder = process.argv[2]
  if (!folder) throw Error('Pass a capture folder')
  const report = JSON.parse(readFileSync(`${folder}/report.json`, 'utf8'))
  const events: TraceEvent[] = JSON.parse(gunzipSync(readFileSync(`${folder}/trace.json.gz`)).toString()).traceEvents
  const quantumMs = (Math.min(...report.traffic.report.quanta) / report.traffic.report.rate) * 1000
  const result = attribute(events, quantumMs)
  writeFileSync(process.argv[3] ?? `${folder}/attribution.json`, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify({ folder, callbacks: { withBuild: result?.callbacks.withBuild, withoutBuild: result?.callbacks.withoutBuild, over: result?.callbacks.overQuantum.length }, gaps: result?.gaps.byCause }))
}
