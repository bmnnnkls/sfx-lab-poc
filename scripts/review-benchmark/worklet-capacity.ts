/** Opt-in production-bundle trace. Run with the TS loader, against a built preview on :4173 (PW_PORT picks another). */
import { chromium } from '@playwright/test'
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import os from 'node:os'
import { engineNoteGraph, noteGraphFrom } from '../../src/core/patch/index.ts'
import { execFileSync } from 'node:child_process'
import { relative, resolve } from 'node:path'
import { exampleProjects } from '../../src/core/examples/index.ts'
import { serializeProject } from '../../src/core/persistence/index.ts'
import { SWAP_CHORD, SWAP_TRACK, swapCommands } from './swap-edits.ts'
import { attribute } from './trace-attribution.ts'

const seconds = Number(process.env.CAPACITY_SECONDS ?? 60)
if (!Number.isFinite(seconds) || seconds < 1 || seconds > 1800) throw Error('Capture duration must be 1–1800 seconds')
const initialLoad = os.loadavg()
const harnessSHA256 = createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex')
const activity = process.env.CAPACITY_ACTIVITY ?? 'interactive'
const diagnostics = process.env.CAPACITY_DIAGNOSTICS === '1'
// Diagnostic A/B only: avoid changing the actual Engine instance shape with an own render hook.
const prototypeHook = process.env.CAPACITY_PROTOTYPE_HOOK === '1'
// `swap` (I4a step 4): structural edits posted while a scene plays, the 80-node voice at 32 voices added and then edited every
// CAPACITY_SWAP_EDIT_MS (200 by default; `swap-edits.ts`). `held`, its control: the same track added and its chord held, no edit after.
if (!['interactive', 'steady', 'arrangement', 'swap', 'held'].includes(activity)) throw Error('Unknown activity mode')
const SWAP_EDIT_MS = Number(process.env.CAPACITY_SWAP_EDIT_MS ?? 200)
if (!Number.isFinite(SWAP_EDIT_MS) || SWAP_EDIT_MS < 50) throw Error('CAPACITY_SWAP_EDIT_MS is at least 50')
const adding = activity === 'swap' || activity === 'held'
// CAPACITY_SWAP_NOTES: how many of the swap track's chord the `swap` and `held` activities hold (its first n, 1 to 4; 4 by default,
// `SWAP_CHORD`): the held 80-node voice is what brings the callback near the quantum, so fewer notes leave the control room.
const SWAP_NOTES = Number(process.env.CAPACITY_SWAP_NOTES ?? SWAP_CHORD.length)
if (!Number.isInteger(SWAP_NOTES) || SWAP_NOTES < 1 || SWAP_NOTES > SWAP_CHORD.length) throw Error(`CAPACITY_SWAP_NOTES is 1 to ${SWAP_CHORD.length}`)
const scenario = process.env.CAPACITY_SCENARIO ?? 'low-notes'
// CAPACITY_CAMPAIGN=pi-i0 is the engine PI safety-net convention: the report goes to
// docs/measurements/engine-pi-i0/worklet-<scenario>-scene-<n>/. The trace stays beside the report, where trace-outliers.ts
// looks for it, and is gitignored there. CAPACITY_CAMPAIGN=pi-i4a (I4a step 4) puts it in
// docs/measurements/engine-pi-i4a/worklet/<activity>-<scenario>-scene-<n>/run-<CAPACITY_RUN>/, the trace gitignored there too.
const campaign = process.env.CAPACITY_CAMPAIGN
if (campaign !== undefined && campaign !== 'pi-i0' && campaign !== 'pi-i4a') throw Error('Unknown campaign')
const run = process.env.CAPACITY_RUN ?? '1'
const port = Number(process.env.PW_PORT ?? 4173)
let project = exampleProjects[scenario.startsWith('glass') ? 1 : 0]!.create()
// CAPACITY_SCENE picks the scene to launch, by 1-based number as the UI shows it or by name (case-insensitive), against the
// scenario's project. Unset or empty, the scenario decides as before: scene 1 for the arrangement activity, otherwise Storm
// for glass and Drop for the Low Light scenarios. The arrangement activity walks every scene itself, so it refuses a choice.
const sceneRequest = process.env.CAPACITY_SCENE || undefined
if (sceneRequest !== undefined && activity === 'arrangement') throw Error('CAPACITY_SCENE cannot be combined with the arrangement activity, which starts at scene 1')
const sceneIndex = (): number => {
  if (sceneRequest === undefined) return activity === 'arrangement' ? 0 : scenario.startsWith('glass') ? 4 : 6
  const byNumber = /^\d+$/.test(sceneRequest) ? Number(sceneRequest) - 1 : -1
  const index = byNumber >= 0 ? byNumber : (project.sceneNames ?? []).findIndex(name => name.toLowerCase() === sceneRequest.toLowerCase())
  if (!Number.isInteger(index) || index < 0 || index >= project.sceneCount) throw Error(`Unknown scene '${sceneRequest}' (1-${project.sceneCount}: ${(project.sceneNames ?? []).join(', ')})`)
  return index
}
const launchScene = sceneIndex()
// The folder names a period other than 200 ms and a chord other than four notes, so sets of runs don't collide.
const activityName = `${activity === 'swap' && SWAP_EDIT_MS !== 200 ? `swap-${SWAP_EDIT_MS}ms` : activity}${adding && SWAP_NOTES !== SWAP_CHORD.length ? `-${SWAP_NOTES}notes` : ''}`
// CAPACITY_SET names a further set of runs of the pi-i4a campaign on a scene that already has one (step 4's sixteen runs on scene 7
// stay as they are): its folders end in `-<set>`, `<activity>-<scenario>-scene-<n>-<set>/run-<n>/`.
const set = process.env.CAPACITY_SET || undefined
if (set !== undefined && !/^[a-z0-9-]+$/.test(set)) throw Error('CAPACITY_SET is lower-case letters, digits and hyphens')
const output = process.env.CAPACITY_OUTPUT ?? (campaign === 'pi-i0' ? `docs/measurements/engine-pi-i0/worklet-${scenario}-scene-${launchScene + 1}` : campaign === 'pi-i4a' ? `docs/measurements/engine-pi-i4a/worklet/${activityName}-${scenario}-scene-${launchScene + 1}${set === undefined ? '' : `-${set}`}/run-${run}` : 'docs/measurements/f1-fix/worklet')
mkdirSync(output, { recursive: true })
// Relative to the repository root when the trace is inside it, absolute otherwise (a report folder in $TMPDIR).
const repositoryRoot = resolve(import.meta.dirname, '../..')
const traceRelative = relative(repositoryRoot, resolve(output, 'trace.json.gz'))
const traceFile = traceRelative.startsWith('..') ? resolve(output, 'trace.json.gz') : traceRelative
// Recorded before the bundle is touched; dist/ is ignored, so the shim never shows here, and this campaign's earlier
// reports are left out. Without git (CAPACITY_REVISION set outside a checkout) the dirty state is unknown, not an error.
const git = (...args: string[]) => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
const commit = process.env.CAPACITY_REVISION ?? git('rev-parse', 'HEAD')?.trim() ?? null
const status = git('status', '--porcelain', '--', '.', ':!docs/measurements/engine-pi-i0/worklet-*', ':!docs/measurements/engine-pi-i4a/worklet')
const dirty = status === null ? null : status.split('\n').filter(Boolean)
if (scenario.includes('notes')) {
  const track = project.tracks.find(t => t.id === 'stab')!
  if (track.kind !== 'instrument') throw Error('missing stab')
  const continuous = scenario.includes('continuous')
  const outputNode = track.noteGraph.nodes.find(node => node.type === 'noteOut')!
  const velocity = noteGraphFrom([{ id: 'capacity_velocity', type: 'velocity' }], []).nodes[0]!
  const noteGraph = !continuous ? track.noteGraph : { ...track.noteGraph, nodes: [...track.noteGraph.nodes, velocity], connections: [
    ...track.noteGraph.connections.map(wire => wire.to.node === outputNode.id ? { ...wire, to: { node: velocity.id, port: 'in' } } : wire),
    { id: 'capacity_velocity_out', from: { node: velocity.id, port: 'out' }, to: { node: outputNode.id, port: 'in' } },
  ] }
  const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: track.id }, domain: 'notes' as const, path: [], nodeId: continuous ? velocity.id : 'ng_key', nodeType: continuous ? 'velocity' : 'scaleLock', paramId: continuous ? 'scale' : 'root' }
  project = { ...project, tracks: project.tracks.map(t => t !== track ? t : { ...track, noteGraph, clips: track.clips.map(c => c && ({ ...c, automation: [{ id: 'capacity', enabled: true, target, points: continuous ? Array.from({ length: 5 }, (_,i)=>({ id: `p${i}`, beat: c.lengthBeats * i / 4, value: i % 2 ? 0 : .5, interpolation: 'linear' as const })) : [{ id: 'a', beat: 0, value: 9 / 11, interpolation: 'linear' as const }, ...(scenario.includes('moving') ? [{ id: 'b', beat: 4, value: 0, interpolation: 'linear' as const }] : [])] }] })) }) }
}
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
const bundlePath = 'dist/assets/' + readdirSync('dist/assets').find(n => /^engine-processor.*\.js$/.test(n))!
const originalBundle = readFileSync(bundlePath, 'utf8')
try {
  const page = await browser.newPage()
  const bundles: Record<string, string> = {}
  // The probe is confined to this capture. Original production bytes are hashed before injection.
  {
    const body = originalBundle
    bundles[bundlePath] = createHash('sha256').update(body).digest('hex')
    const shim = `const nativeRegister=globalThis.registerProcessor;
      globalThis.registerProcessor=(name,Processor)=>nativeRegister(name,class extends Processor {
        constructor(...args){super(...args);this.frames=0;this.firstState=null;this.quanta=new Set();this.nonfinite=0;this.peak=0;this.jump=0;this.previous=[0,0];
          this.port.postMessage({kind:'capacity-probe',rate:sampleRate,performance:typeof performance,preparation:typeof this.prepare==='function'});
          if(${diagnostics}){const status=this.engine.status.bind(this.engine);this.engine.status=()=>{console.timeStamp('F1:status:start');const result=status();console.timeStamp('F1:status:end');return result}} 
          if(typeof this.prepare==='function'){const prepare=this.prepare.bind(this);this.prepare=()=>{const before={audioTime:currentTime,noteBeat:this.engine.noteBeat,transportBeat:this.engine.transport.positionBeats,renderedFrames:this.frames};console.timeStamp('F1:prepare:start');prepare();console.timeStamp('F1:prepare:end');this.port.postMessage({kind:'capacity-prepared',before,after:{audioTime:currentTime,noteBeat:this.engine.noteBeat,transportBeat:this.engine.transport.positionBeats,renderedFrames:this.frames},prepared:this.prepared})}}
          this.port.addEventListener('message',({data})=>{if(data.kind==='capacity-report')this.port.postMessage({kind:'capacity-report',firstState:this.firstState,frames:this.frames,quanta:[...this.quanta],nonfinite:this.nonfinite,peak:this.peak,jump:this.jump,rate:sampleRate})});this.port.start();
          const render=this.engine.render.bind(this.engine);const measuredRender=(l,r)=>{if(!this.firstState){this.firstState={tracks:this.engine.tracks.size,playing:this.engine.transport.playing,automation:this.engine.automation.configured};
              if(${diagnostics}){const wrap=(object,key,label)=>{const fn=object[key].bind(object);object[key]=(...args)=>{if(this.frames)return fn(...args);console.timeStamp('F1:detail:'+label+':start');const value=fn(...args);console.timeStamp('F1:detail:'+label+':end');return value}};
                for(const key of ['collectEvents','planNoteComponents','mixSegment','processMaster','mixTracks','scheduleTracks'])wrap(this.engine,key,key);
                for(const [id,track] of this.engine.tracks)for(const key of ['schedule','mixInto'])wrap(track,key,id+':'+key);
              }}console.timeStamp('F1:engine:start');render(l,r);console.timeStamp('F1:engine:end');if(${adding}&&this.engine.building.lastUnits>0)console.timeStamp('F1:build:'+this.engine.building.lastUnits+':'+this.engine.building.lastInstalls);this.frames+=l.length;this.quanta.add(l.length);
            for(let channel=0;channel<2;channel++){const signal=channel?r:l;for(let i=0;i<signal.length;i++){const value=signal[i];if(!Number.isFinite(value))this.nonfinite++;this.peak=Math.max(this.peak,Math.abs(value));this.jump=Math.max(this.jump,Math.abs(value-this.previous[channel]));this.previous[channel]=value}}};
          if(${prototypeHook}){const actual=this.engine;const prototype=Object.getPrototypeOf(actual);const original=prototype.render;prototype.render=function(l,r){return this===actual?measuredRender(l,r):original.call(this,l,r)}}else this.engine.render=measuredRender;
          if(${adding}&&this.engine.builds){const builds=this.engine.builds;const step=builds.step.bind(builds);builds.step=()=>{console.timeStamp('F1:slice:start');const installed=step();console.timeStamp('F1:slice:end');return installed}}
          if(${diagnostics || adding}){const apply=this.engine.apply.bind(this.engine);this.engine.apply=(command)=>{const marked=${diagnostics}||command.plan!==undefined||command.fxPlan!==undefined;if(marked)console.timeStamp('F1:command:'+command.type+':start');apply(command);if(marked)console.timeStamp('F1:command:'+command.type+':end')}}
          for(let i=0;i<1000;i++){console.timeStamp('F1:overhead:start');console.timeStamp('F1:overhead:end')}
        }
        process(i,o){console.timeStamp('F1:callback:start');const result=super.process(i,o);console.timeStamp('F1:callback:end');return result}
      });\n`
    writeFileSync(bundlePath, shim + body)
  }
  await page.addInitScript(saved => {
    localStorage.setItem('sfxlab:project', saved)
    const Native = AudioWorkletNode
    ;(window as any).__capacity = { statuses: 0, clockAnchors: 0, probes: [], report: null, latestStatus: null, preparation: [], readyAfterNodeMs: null, firstStatusAfterNodeMs: null }
    window.AudioWorkletNode = class extends Native {
      constructor(c: BaseAudioContext, n: string, o?: AudioWorkletNodeOptions) {
        super(c, n, o)
        const createdAt = performance.now()
        ;(window as any).__capacityContext = c
        ;(window as any).__capacityReport = () => this.port.postMessage({ kind: 'capacity-report' })
        // A plan's maps arrive as `{ '@map': entries }` (`swap-edits.ts`'s `encodeMaps`; `page.evaluate` drops a `Map`).
        const decode = (value: any): any => {
          if (Array.isArray(value)) return value.map(decode)
          if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value
          if (Array.isArray(value['@map'])) return new Map(value['@map'].map(([key, entry]: [unknown, unknown]) => [key, decode(entry)]))
          return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decode(entry)]))
        }
        ;(window as any).__capacityCommand = (command: unknown) => this.port.postMessage({ kind: 'command', command: decode(command) })
        this.port.addEventListener('message', ({ data }) => {
          if (data.kind === 'status') { (window as any).__capacity.firstStatusAfterNodeMs ??= performance.now() - createdAt; (window as any).__capacity.statuses++; (window as any).__capacity.latestStatus = data.status }
          if (data.kind === 'clock') (window as any).__capacity.clockAnchors++
          if (data.kind === 'ready') (window as any).__capacity.readyAfterNodeMs = performance.now() - createdAt
          if (data.kind === 'capacity-prepared') (window as any).__capacity.preparation.push(data)
          if (data.kind === 'capacity-report') (window as any).__capacity.report = data
          if (data.kind === 'capacity-probe') (window as any).__capacity.probes.push(data)
        })
        this.port.start()
      }
    }
  }, serializeProject(project))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.console,disabled-by-default-audio' + (diagnostics ? ',v8,disabled-by-default-v8.compile' : ''), transferMode: 'ReturnAsStream' })
  await page.goto(`http://127.0.0.1:${port}`)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.waitForFunction(() => (window as any).__capacity.probes.length > 0, undefined, { timeout: 10000 })
  await page.evaluate(scene => (window as any).__capacityCommand({ type: 'scene/launch', scene }), launchScene)
  const editedTrack = project.tracks.find(t => t.kind === 'instrument')!
  if (editedTrack.kind !== 'instrument') throw Error('missing instrument')
  const graphEdit = { type: 'track/setNoteGraph', trackId: editedTrack.id, graph: engineNoteGraph(editedTrack.noteGraph, project.modules) }
  // Status traffic stays active. Exercise launches/stops, tempo, scalar edits and graph updates.
  const sceneCount = project.tracks.reduce((n,t) => Math.max(n,t.kind === 'return' ? 0 : t.clips.length),0)
  const sceneBeats = Array.from({ length: sceneCount }, (_, scene) => Math.max(4, ...project.tracks.map(t => t.kind === 'return' ? 0 : t.clips[scene]?.lengthBeats ?? 0)))
  const firstScene = launchScene
  const scenes: { scene: number; requestedBeat: number; minimumPatternBeats: number }[] = [{ scene: firstScene, requestedBeat: 0, minimumPatternBeats: sceneBeats[firstScene]! }]
  const start = Date.now()
  let nextSceneBeat = sceneBeats[0]! + 4, scene = 0, edits = 0, lastEdit = start, tails = false
  // The swap activity: two seconds of the scene, then the track added and its chord launched, then an edit every SWAP_EDIT_MS to the
  // end; the held activity the same, with no edit.
  const swapLog: { atSeconds: number; kind: string; commands: string[] }[] = []
  if (adding) {
    const rate = await page.evaluate(() => (window as any).__capacity.probes[0].rate as number)
    const count = activity === 'held' ? 0 : Math.max(0, Math.floor(((seconds - 2) * 1000) / SWAP_EDIT_MS) - 1)
    const swap = swapCommands(project, launchScene, rate, count, SWAP_NOTES)
    await page.waitForTimeout(2000)
    await page.evaluate((commands) => { for (const command of commands) (window as any).__capacityCommand(command) }, swap.add)
    swapLog.push({ atSeconds: (Date.now() - start) / 1000, kind: 'add', commands: (swap.add as { type: string }[]).map((command) => command.type) })
    for (let index = 0; index < swap.edits.length && Date.now() - start < seconds * 1000 - SWAP_EDIT_MS; index++) {
      await page.waitForTimeout(SWAP_EDIT_MS)
      const commands = swap.edits[index]!
      await page.evaluate((commands) => { for (const command of commands) (window as any).__capacityCommand(command) }, commands)
      swapLog.push({ atSeconds: (Date.now() - start) / 1000, kind: swap.kinds[index]!, commands: (commands as { type: string }[]).map((command) => command.type) })
      edits++
    }
    await page.waitForTimeout(Math.max(0, seconds * 1000 - (Date.now() - start)))
  }
  while (!adding && Date.now() - start < seconds * 1000) {
    await page.waitForTimeout(Math.max(0, Math.min(activity === 'arrangement' ? 1000 : 5000, seconds * 1000 - (Date.now() - start))))
    if (activity === 'steady') continue
    if (activity === 'arrangement') {
      const beat = await page.evaluate(() => (window as any).__capacity.latestStatus?.beat ?? 0)
      if (!tails && seconds >= 90 && Date.now() - start >= (seconds - 10) * 1000) {
        await page.evaluate(scene => (window as any).__capacityCommand({ type: 'scene/launch', scene }), sceneCount)
        tails = true
        scenes.push({ scene: sceneCount, requestedBeat: beat, minimumPatternBeats: 0 })
      } else if (!tails && beat >= nextSceneBeat) {
        scene = (scene + 1) % sceneCount
        await page.evaluate(scene => (window as any).__capacityCommand({ type: 'scene/launch', scene }), scene)
        scenes.push({ scene, requestedBeat: beat, minimumPatternBeats: sceneBeats[scene]! })
        nextSceneBeat = Math.ceil(beat / 4) * 4 + Math.ceil(sceneBeats[scene]! / 4) * 4 + 4
      }
      if (Date.now() - lastEdit < 5000) continue
      lastEdit = Date.now()
      await page.evaluate(({ graphEdit, index }) => {
        const send = (window as any).__capacityCommand
        send(graphEdit); send({ type: 'master/setVolume', volume: .8 + (index % 2) * .1 })
      }, { graphEdit, index: edits++ })
      continue
    }
    await page.evaluate(({ index, graphEdit, sceneCount }) => {
      const send = (window as any).__capacityCommand
      send({ type: 'transport/setTempo', bpm: [120, 240, 40][index % 3] })
      send({ type: 'master/setVolume', volume: 0.8 + (index % 2) * 0.1 })
      send(graphEdit)
      if (index % 3 === 1) send({ type: 'track/stop', trackId: graphEdit.trackId })
      if (index % 3 === 2) send({ type: 'scene/launch', scene: Math.floor(index / 3) % sceneCount })
    }, { index: edits++, graphEdit, sceneCount: sceneCount })
  }
  await page.evaluate(() => (window as any).__capacityReport())
  await page.waitForFunction(() => (window as any).__capacity.report !== null, undefined, { timeout: 10000 })
  const traffic = await page.evaluate(() => (window as any).__capacity)
  // The context's own count of the frames it had to fill for want of audio, where Chromium has it (`playoutStats`); null where not.
  const playout = await page.evaluate(() => {
    const context = (window as any).__capacityContext
    const stats = context?.playoutStats ?? context?.playbackStats
    if (!stats) return null
    const out: Record<string, unknown> = {}
    for (const key in stats) if (typeof stats[key] !== 'function') out[key] = stats[key]
    return out
  })
  if (!traffic.report?.frames || !traffic.report.quanta.length) throw Error('Empty worklet capture')
  const complete = new Promise<any>(resolve => cdp.once('Tracing.tracingComplete', resolve))
  await cdp.send('Tracing.end')
  const { stream, dataLossOccurred } = await complete
  let trace = ''
  for (;;) { const part = await cdp.send('IO.read', { handle: stream }); trace += part.data; if (part.eof) break }
  await cdp.send('IO.close', { handle: stream })
  writeFileSync(`${output}/trace.json.gz`, gzipSync(trace))
  const events = JSON.parse(trace).traceEvents
  const durations = (label: string) => {
    const starts = new Map<string, number>()
    const intervals: { start: number; end: number; ms: number; pid: number; tid: number }[] = []
    for (const e of events) {
      const message = e.args?.data?.message
      const key = `${e.pid}:${e.tid}`
      if (message === `F1:${label}:start`) starts.set(key, e.ts)
      if (message === `F1:${label}:end` && starts.has(key)) {
        const start = starts.get(key)!
        intervals.push({ start, end: e.ts, ms: (e.ts - start) / 1000, pid: e.pid, tid: e.tid }); starts.delete(key)
      }
    }
    const budget = Math.min(...traffic.report.quanta) / traffic.report.rate * 1000
    const summary = (values: number[]) => {
      values.sort((a,b)=>a-b)
      return { count: values.length, p50: values[Math.floor(values.length * .5)], p95: values[Math.floor(values.length * .95)], p99: values[Math.floor(values.length * .99)], max: values.at(-1), overQuantum: values.filter(v=>v>budget).length }
    }
    const first = intervals[0]?.start ?? 0
    const overruns = intervals.filter(i => i.ms > budget).map(i => ({
      relativeSeconds: (i.start - first) / 1e6, ms: i.ms,
      overlappingGC: events.filter((e: any) => e.pid === i.pid && e.tid === i.tid && ['MinorGC', 'MajorGC'].includes(e.name) && e.ts < i.end && e.ts + (e.dur ?? 0) > i.start).map((e: any) => ({ name: e.name, ms: e.dur / 1000 })),
    }))
    return { ...summary(intervals.map(i=>i.ms)), first: intervals[0]?.ms, afterFirstTwoSeconds: summary(intervals.filter(i=>i.start-first>=2e6).map(i=>i.ms)), overruns }
  }
  // The gaps between callback starts (I4a step 4): a callback that starts late, after a long one or after time the audio thread spent
  // elsewhere (a collection between two callbacks), leaves a gap; the device's buffer covers about two quanta.
  const quantumMs = Math.min(...traffic.report.quanta) / traffic.report.rate * 1000
  const callbackGaps = (() => {
    const starts = events.filter((e: any) => e.args?.data?.message === 'F1:callback:start').sort((a: any, b: any) => a.ts - b.ts)
    const first = starts[0]?.ts ?? 0
    const gaps: { relativeSeconds: number; ms: number; start: number; end: number; pid: number; tid: number }[] = []
    for (let i = 1; i < starts.length; i++) {
      const [a, b] = [starts[i - 1], starts[i]]
      if (a.pid !== b.pid || a.tid !== b.tid) continue
      gaps.push({ relativeSeconds: (b.ts - first) / 1e6, ms: (b.ts - a.ts) / 1000, start: a.ts, end: b.ts, pid: b.pid, tid: b.tid })
    }
    const values = gaps.map((gap) => gap.ms).sort((a, b) => a - b)
    const limitMs = 2 * quantumMs
    const over = gaps.filter((gap) => gap.ms > limitMs).map((gap) => ({
      relativeSeconds: gap.relativeSeconds, ms: gap.ms,
      overlappingGC: events.filter((e: any) => e.pid === gap.pid && e.tid === gap.tid && ['MinorGC', 'MajorGC'].includes(e.name) && e.ts < gap.end && e.ts + (e.dur ?? 0) > gap.start).map((e: any) => ({ name: e.name, ms: e.dur / 1000 })),
      builds: events.filter((e: any) => e.pid === gap.pid && e.tid === gap.tid && typeof e.args?.data?.message === 'string' && e.args.data.message.startsWith('F1:build:') && e.ts >= gap.start && e.ts <= gap.end).map((e: any) => e.args.data.message.slice('F1:build:'.length)),
    }))
    // The first two seconds are the start of playback (the first callbacks, the scene's launch), before any activity: told apart.
    const later = gaps.filter((gap) => gap.relativeSeconds >= 2).map((gap) => gap.ms).sort((a, b) => a - b)
    return {
      count: values.length, limitMs, p50: values[Math.floor(values.length * 0.5)], p99: values[Math.floor(values.length * 0.99)], max: values.at(-1), overTwoQuanta: over.length,
      afterFirstTwoSeconds: { count: later.length, p99: later[Math.floor(later.length * 0.99)], max: later.at(-1), overTwoQuanta: over.filter((gap) => gap.relativeSeconds >= 2).length },
      over,
    }
  })()
  // What the swap activity's structural commands and builds left in the trace: the commands seen by the worklet, the blocks a build
  // placed units in, and the callbacks with build work against those without.
  const swapTrace = !adding ? null : (() => {
    const marks = (prefix: string) => events.filter((e: any) => typeof e.args?.data?.message === 'string' && e.args.data.message.startsWith(prefix))
    const builds = marks('F1:build:')
    return { track: SWAP_TRACK, editMs: SWAP_EDIT_MS, notes: SWAP_NOTES, posted: swapLog, commandsSeen: marks('F1:command:').length, buildBlocks: builds.length, installs: builds.reduce((n: number, e: any) => n + Number(e.args.data.message.split(':')[3] ?? 0), 0) }
  })()
  // What each long callback and each late callback start holds: the build units of its block, the commands handled, the collections
  // (`trace-attribution.ts`).
  const attribution = attribute(events, quantumMs)
  const engineTimes = durations('engine')
  const callbackTimes = durations('callback')
  // The check of I4a step 4 (the swap activity): the device's underruns, read from the context's own count (`playoutStats`), so it
  // passes when the context had to fill no frame for want of audio and is null where the browser has no such count. The callbacks
  // over the quantum and the gaps between callback starts over two quanta (after the first two seconds, where the activity starts)
  // stand beside it, read against the `held` control's, with the whole run's counts and the callbacks over the quantum that the
  // build's slice accounts for (those with a slice in their block that would have been under the quantum without it).
  const check = {
    quantumMs,
    pass: playout === null ? null : playout.underrunEvents === 0,
    underruns: playout === null ? null : { events: playout.underrunEvents, duration: playout.underrunDuration },
    callbacksOverQuantum: callbackTimes.afterFirstTwoSeconds.overQuantum,
    callbacksOverQuantumFromSlices: (attribution?.callbacks.overQuantum ?? []).filter((c: any) => c.buildUnits > 0 && c.withoutSliceMs !== null && c.withoutSliceMs < quantumMs).length,
    gapsOverTwoQuanta: callbackGaps.afterFirstTwoSeconds.overTwoQuanta,
    wholeRun: { callbacksOverQuantum: callbackTimes.overQuantum, gapsOverTwoQuanta: callbackGaps.overTwoQuanta },
  }
  const report = { scenario, scene: { index: launchScene, number: launchScene + 1, name: project.sceneNames?.[launchScene] ?? null, requested: sceneRequest ?? null }, campaign: campaign ?? null, set: set ?? null, run, seconds, activity, check, swap: swapTrace, attribution, playout, diagnostics, hookMode: prototypeHook ? 'prototype' : 'instance', scenes, harnessSHA256, renderedAudioSeconds: traffic.report.frames / traffic.report.rate, initialLoad, finalLoad: os.loadavg(), dataLossOccurred, cpu: os.cpus()[0]?.model, machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, platform: os.platform(), release: os.release(), arch: os.arch(), memoryGB: Math.round(os.totalmem() / 2 ** 30), node: process.version }, dirty: dirty && dirty.length > 0, dirtyFiles: dirty, traceFile, elapsed: (Date.now()-start)/1000, browser: browser.version(), commit, bundles, traffic, edits, preparation: { ...durations('prepare'), audioDeadlineApplies: false }, engine: engineTimes, callback: { ...callbackTimes, firstCallbackBaselineMs: 3.265 }, callbackGaps, overhead: durations('overhead'), eventNames: [...new Set(events.map((e:any)=>e.name))] }
  writeFileSync(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { writeFileSync(bundlePath, originalBundle); await browser.close() }
