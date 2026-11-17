import { compileAutomation, compileTimelineAutomation } from '../automation'
import { projectWithControlValues } from '../control'
import { findNodeDefinition } from '../dsp'
import type { EngineCommand } from '../engine'
import { type ModuleLibrary, type Patch, type PatchNode, type SampleChannels, engineNoteGraph, flattenPatch, playedChannels, routeDepth, routeTail } from '../patch'
import { type AudioTrack, type BusGroup, type ChannelRoute, type EndLayout, type InstrumentTrack, type Project, type SendLevels, type Track, activeArrangementLoop, sameVoiceSettings, busGroups, endLayoutOf, mixRouting, panOf, resolveTuning, sameResolvedTuning, tableOfResolved, trackBendRange, tuningTableFor } from '../project'
import { tuningDataOf, tuningTableOf } from '../tuning'

/**
 * What of a node is set when it is built, beside its type and channel override (ADR-0010 "What is a structural change"): the
 * values of its `structural` parameters (ADR-0005; a reverb's Spread, a Downmix's Layout), and for a node that plays a sample
 * the channels it plays (`playedChannels`: a sample of another played count rebuilds, one of the same is a live `setSample`,
 * decision 9 of the I3a plan). Empty for every other node.
 */
const builtWith = (node: PatchNode, samples: SampleChannels): number[] => {
  const definition = findNodeDefinition(node.type)
  if (!definition) return []
  const values = definition.params.filter((spec) => spec.structural === true).map((spec) => node.params[spec.id] ?? spec.default)
  return definition.usesSample === true ? [...values, playedChannels(node.sampleId, samples)] : values
}

/**
 * Identity of a patch's wiring, ignoring params, routes' depths and canvas positions; a node's channel override is part of it
 * (a change rebuilds the graph, ADR-0010 and ADR-0006 rule 6), and so is what it is built with (`builtWith`). A route's id is
 * part of it, since `setRouteDepth` finds the engine's route by it: a route drawn again with a new id rebuilds the graph.
 */
const structureOf = (patch: Patch, samples: SampleChannels): string =>
  JSON.stringify([
    patch.nodes.map((node) => [node.id, node.type, node.channels ?? null, node.trackId ?? null, node.tuningId ?? null, ...builtWith(node, samples)]),
    patch.connections.map((wire) => [wire.from.node, wire.from.port, wire.to.node, wire.to.port, ...routeTail(wire), ...(wire.role === 'route' ? [wire.id] : [])]),
  ])

/** The two sides of a diff: the project's modules and its samples (`SampleInfo` by id), before and after. */
interface Sides {
  readonly before: ModuleLibrary
  readonly after: ModuleLibrary
  readonly samplesBefore: SampleChannels
  readonly samplesAfter: SampleChannels
}

/**
 * The engine only knows plain nodes, so module uses are expanded first. A knob on a module then reaches the
 * engine as an ordinary parameter change of an inner node, and editing a module's definition updates every
 * track that uses it.
 */
const diffPatch = (
  /** `patch` is the instrument's sound patch, `fx` a track's insert graph, `master` the master bus's. */
  slot: 'patch' | 'fx' | 'master',
  trackId: string,
  prevPatch: Patch,
  nextPatch: Patch,
  { before: prevModules, after: nextModules, samplesBefore, samplesAfter }: Sides,
): EngineCommand[] => {
  if (prevPatch === nextPatch && prevModules === nextModules && samplesBefore === samplesAfter) return []
  const prev = flattenPatch(prevPatch, prevModules)
  const next = flattenPatch(nextPatch, nextModules)
  if (prev === next && samplesBefore === samplesAfter) return []
  if (structureOf(prev, samplesBefore) !== structureOf(next, samplesAfter)) {
    return [
      slot === 'master'
        ? { type: 'master/setFx', graph: next }
        : slot === 'fx'
          ? { type: 'track/setFx', trackId, graph: next }
          : { type: 'track/setPatch', trackId, patch: next },
    ]
  }

  // Same wiring: push only what changed so knobs, pickers and routes' depths work without rebuilding the voice.
  const commands: EngineCommand[] = []
  const depths = new Map(prev.connections.map((wire) => [wire.id, wire.depth]))
  for (const wire of next.connections) {
    if (wire.role !== 'route' || depths.get(wire.id) === wire.depth) continue
    const depth = routeDepth(wire.depth)
    commands.push(
      slot === 'master' ? { type: 'master/setRouteDepth', wireId: wire.id, depth } : { type: 'track/setRouteDepth', graph: slot, trackId, wireId: wire.id, depth },
    )
  }
  for (const node of next.nodes) {
    const before = prev.nodes.find((candidate) => candidate.id === node.id)
    for (const [paramId, value] of Object.entries(node.params)) {
      if (before?.params[paramId] !== value) {
        commands.push(
          slot === 'master'
            ? { type: 'master/setParam', nodeId: node.id, paramId, value }
            : { type: 'track/setParam', graph: slot, trackId, nodeId: node.id, paramId, value },
        )
      }
    }
    if (before?.sampleId !== node.sampleId) {
      const sampleId = node.sampleId ?? null
      commands.push(
        slot === 'master'
          ? { type: 'master/setSample', nodeId: node.id, sampleId }
          : { type: 'track/setSample', trackId, nodeId: node.id, sampleId },
      )
    }
  }
  return commands
}

const sameClips = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a === b || (a.length === b.length && a.every((clip, index) => clip === b[index]))

/** What the note graph does, ignoring where its nodes sit on the canvas. */
const behaviourOf = (graph: Patch): string =>
  JSON.stringify([
    graph.nodes.map((node) => [node.id, node.type, node.params, node.trackId ?? null, node.bypassed ?? false]),
    graph.connections.map((wire) => [wire.from.node, wire.from.port, wire.to.node, wire.to.port, ...routeTail(wire)]),
  ])

const diffInstrumentTrack = (prev: InstrumentTrack, next: InstrumentTrack, sides: Sides): EngineCommand[] => {
  const { before, after } = sides
  const commands = diffPatch('patch', next.id, prev.patch, next.patch, sides)
  if (!sameClips(prev.clips, next.clips)) {
    commands.push({ type: 'track/setClips', trackId: next.id, clips: next.clips })
  }
  if (prev.noteGraph !== next.noteGraph || before !== after) {
    // Module uses are expanded first; the ids of expanded nodes are stable, so running nodes keep their state.
    const graph = engineNoteGraph(next.noteGraph, after)
    if (behaviourOf(engineNoteGraph(prev.noteGraph, before)) !== behaviourOf(graph)) {
      commands.push({ type: 'track/setNoteGraph', trackId: next.id, graph })
    }
  }
  if (!sameVoiceSettings(prev.voices, next.voices)) {
    commands.push({ type: 'track/setVoices', trackId: next.id, voices: next.voices })
  }
  if (trackBendRange(prev) !== trackBendRange(next)) {
    commands.push({ type: 'track/setBendRange', trackId: next.id, bendRange: trackBendRange(next) })
  }
  return commands
}

const diffAudioTrack = (prev: AudioTrack, next: AudioTrack): EngineCommand[] =>
  sameClips(prev.clips, next.clips)
    ? []
    : [{ type: 'track/setAudioClips', trackId: next.id, clips: next.clips }]

const sameSends = (a: SendLevels, b: SendLevels): boolean => {
  const keys = Object.keys(a)
  return a === b || (keys.length === Object.keys(b).length && keys.every((id) => a[id] === b[id]))
}

const diffTrack = (prev: Track, next: Track, sides: Sides): EngineCommand[] => {
  const commands =
    prev.kind === 'instrument' && next.kind === 'instrument'
      ? diffInstrumentTrack(prev, next, sides)
      : prev.kind === 'audio' && next.kind === 'audio'
        ? diffAudioTrack(prev, next)
        : []
  // A new layout rebuilds the insert graph at the new width, from the graph as it is now (before the knobs, which then reach it).
  if (endLayoutOf(prev) !== endLayoutOf(next)) commands.push({ type: 'track/setLayout', trackId: next.id, layout: endLayoutOf(next), graph: flattenPatch(next.fx, sides.after) })
  commands.push(...diffPatch('fx', next.id, prev.fx, next.fx, sides))
  if (prev.kind !== 'return' && next.kind !== 'return' && !sameSends(prev.sends, next.sends)) {
    commands.push({ type: 'track/setSends', trackId: next.id, sends: next.sends })
  }
  if (prev.volume !== next.volume) {
    commands.push({ type: 'track/setVolume', trackId: next.id, volume: next.volume })
  }
  if (panOf(prev) !== panOf(next)) commands.push({ type: 'track/setPan', trackId: next.id, pan: panOf(next) })
  return commands
}

const NO_ROUTE: ChannelRoute = { output: null, muted: false, soloed: false }

/** Mute, solo and output as the engine takes them: the effective flags and the bus, through the groups. */
const routeFields = (route: ChannelRoute) => ({ muted: route.muted, soloed: route.soloed, ...(route.output !== null && { output: route.output }) })

/** What changed in a channel's route: its effective mute and solo, and the bus it sums into. */
const diffRoute = (id: string, prev: ChannelRoute, next: ChannelRoute): EngineCommand[] => [
  ...(prev.muted !== next.muted ? [{ type: 'track/setMute' as const, trackId: id, muted: next.muted }] : []),
  ...(prev.soloed !== next.soloed ? [{ type: 'track/setSolo' as const, trackId: id, soloed: next.soloed }] : []),
  ...(prev.output !== next.output ? [{ type: 'track/setOutput' as const, trackId: id, output: next.output }] : []),
]

/** A layout as the engine takes it: only a mono one is sent, stereo being what a command without one means. */
const layoutField = (owner: { readonly layout?: EndLayout }) => (endLayoutOf(owner) === 'stereo' ? {} : { layout: endLayoutOf(owner) })

const addBusCommand = (group: BusGroup, route: ChannelRoute, modules: ModuleLibrary): EngineCommand => ({
  type: 'track/add',
  kind: 'group',
  trackId: group.id,
  fx: flattenPatch(group.bus.fx, modules),
  volume: group.bus.volume,
  pan: group.bus.pan ?? 0,
  ...layoutField(group.bus),
  sends: group.bus.sends,
  ...routeFields(route),
})

/** A bus's graph, fader, pan and sends, as a track's. */
const diffBus = (prev: BusGroup, next: BusGroup, sides: Sides): EngineCommand[] => {
  const commands: EngineCommand[] =
    endLayoutOf(prev.bus) !== endLayoutOf(next.bus) ? [{ type: 'track/setLayout', trackId: next.id, layout: endLayoutOf(next.bus), graph: flattenPatch(next.bus.fx, sides.after) }] : []
  commands.push(...diffPatch('fx', next.id, prev.bus.fx, next.bus.fx, sides))
  if (!sameSends(prev.bus.sends, next.bus.sends)) commands.push({ type: 'track/setSends', trackId: next.id, sends: next.bus.sends })
  if (prev.bus.volume !== next.bus.volume) commands.push({ type: 'track/setVolume', trackId: next.id, volume: next.bus.volume })
  if ((prev.bus.pan ?? 0) !== (next.bus.pan ?? 0)) commands.push({ type: 'track/setPan', trackId: next.id, pan: next.bus.pan ?? 0 })
  return commands
}

const addTrackCommand = (track: Track, route: ChannelRoute, modules: ModuleLibrary, tuning?: Float64Array): EngineCommand => {
  const fx = flattenPatch(track.fx, modules)
  const mix = { volume: track.volume, pan: panOf(track), ...layoutField(track), ...routeFields(route) }
  switch (track.kind) {
    case 'return':
      return { type: 'track/add', kind: 'return', trackId: track.id, fx, ...mix }
    case 'audio':
      return { type: 'track/add', kind: 'audio', trackId: track.id, fx, sends: track.sends, clips: track.clips, ...mix }
    case 'instrument':
      return {
        type: 'track/add',
        kind: 'instrument',
        trackId: track.id,
        patch: flattenPatch(track.patch, modules),
        noteGraph: engineNoteGraph(track.noteGraph, modules),
        fx,
        sends: track.sends,
        clips: track.clips,
        ...mix,
        voices: track.voices,
        bendRange: trackBendRange(track),
        // Absent for the default tuning: the instrument is built as it always was.
        ...(tuning && { tuning }),
      }
  }
}

/**
 * A `tuning/setFile` for each tuning file whose texts differ from the previous project's (every file from nothing), and a cleared one
 * for a file that left. A file that parses to no table (the sanitizer keeps none) is sent as cleared, a node playing 12-TET.
 */
const diffTuningFiles = (prev: Project | null, next: Project): EngineCommand[] => {
  if (prev?.tunings === next.tunings) return []
  const before = new Map((prev?.tunings ?? []).map((file) => [file.id, file]))
  const commands: EngineCommand[] = []
  for (const file of next.tunings ?? []) {
    const was = before.get(file.id)
    if (was?.scl === file.scl && was.kbm === file.kbm) continue
    const table = tuningTableOf(file)
    commands.push({ type: 'tuning/setFile', tuningId: file.id, data: table.ok ? tuningDataOf(table.value) : null })
  }
  const kept = new Set((next.tunings ?? []).map((file) => file.id))
  for (const id of before.keys()) if (!kept.has(id)) commands.push({ type: 'tuning/setFile', tuningId: id, data: null })
  return commands
}

/** The project's samples as the plan reads them (`SampleChannels`). */
const sampleChannels = (project: Project | null): SampleChannels => new Map((project?.samples ?? []).map((sample) => [sample.id, sample]))

/**
 * A `sample/setChannels` for each sample whose file channel count differs from what the engine holds for it after `prev`, a
 * sample it holds none for counting as one channel: every sample of more than one channel from nothing, and a cleared one for
 * such a sample that left. They come first, before any graph that plays them is compiled.
 */
const diffSampleChannels = (prev: Project | null, next: Project): EngineCommand[] => {
  if (prev?.samples === next.samples) return []
  const before = new Map((prev?.samples ?? []).map((sample) => [sample.id, sample.channels]))
  const commands: EngineCommand[] = []
  for (const sample of next.samples) {
    if ((before.get(sample.id) ?? 1) !== sample.channels) commands.push({ type: 'sample/setChannels', sampleId: sample.id, channels: sample.channels })
  }
  const kept = new Set(next.samples.map((sample) => sample.id))
  for (const [sampleId, channels] of before) if (channels !== 1 && !kept.has(sampleId)) commands.push({ type: 'sample/setChannels', sampleId, channels: null })
  return commands
}

/** Commands that bring an engine holding `prev` (null = empty) in line with `next`. */
/**
 * A `sample/setLoop` for each sample whose loop differs from the previous project's: every sample's from nothing (so a
 * loaded project clears a loop another left in the bank), and a cleared one for a looped sample that left.
 */
const diffLoops = (prev: Project | null, next: Project): EngineCommand[] => {
  if (prev?.samples === next.samples) return []
  const before = new Map((prev?.samples ?? []).map((sample) => [sample.id, sample.loop]))
  const commands: EngineCommand[] = []
  for (const sample of next.samples) {
    const was = before.get(sample.id)
    const loop = sample.loop ?? null
    if (prev && was?.from === loop?.from && was?.to === loop?.to) continue
    commands.push({ type: 'sample/setLoop', sampleId: sample.id, loop })
  }
  const kept = new Set(next.samples.map((sample) => sample.id))
  for (const [sampleId, loop] of before) if (loop && !kept.has(sampleId)) commands.push({ type: 'sample/setLoop', sampleId, loop: null })
  return commands
}

export const diffProject = (prev: Project | null, next: Project, syncAutomation = true): EngineCommand[] => {
  const automation = syncAutomation ? compileAutomation(next) : []
  const timeline = syncAutomation ? compileTimelineAutomation(next) : undefined
  const automationChanged = syncAutomation && JSON.stringify(prev && [compileAutomation(prev), compileTimelineAutomation(prev)]) !== JSON.stringify([automation, timeline])
  prev = prev && projectWithControlValues(prev)
  next = projectWithControlValues(next)
  const commands: EngineCommand[] = [...diffSampleChannels(prev, next), ...diffTuningFiles(prev, next)]
  const samplesAfter = sampleChannels(next)
  const listed = prev?.samples === next.samples ? samplesAfter : sampleChannels(prev)
  // The graphs are looked at again for their samplers only when a sample's played count changed (one was added, or left).
  const samplesChanged = [...listed.keys(), ...samplesAfter.keys()].some((id) => playedChannels(id, listed) !== playedChannels(id, samplesAfter))
  const sides: Sides = { before: prev?.modules ?? [], after: next.modules, samplesBefore: samplesChanged ? listed : samplesAfter, samplesAfter }
  if (prev?.tempo !== next.tempo) commands.push({ type: 'transport/setTempo', bpm: next.tempo })
  commands.push(
    ...(prev === null
      ? [{ type: 'master/setFx' as const, graph: flattenPatch(next.master.fx, next.modules) }]
      : diffPatch('master', '', prev.master.fx, next.master.fx, sides)),
  )
  if ((prev?.master.volume ?? 1) !== (next.master.volume ?? 1)) {
    commands.push({ type: 'master/setVolume', volume: next.master.volume ?? 1 })
  }

  const before = prev?.modules ?? []
  const prevTracks = new Map((prev?.tracks ?? []).map((track) => [track.id, track]))
  const nextIds = new Set(next.tracks.map((track) => track.id))
  const prevBuses = new Map((prev ? busGroups(prev) : []).map((group) => [group.id, group]))
  const nextBuses = busGroups(next)
  const nextBusIds = new Set(nextBuses.map((group) => group.id))
  // A group's mute reaches its members, and a move into a bus group changes a track's output.
  const prevRoutes = prev ? mixRouting(prev) : new Map<string, ChannelRoute>()
  const nextRoutes = mixRouting(next)
  const routeOf = (id: string) => nextRoutes.get(id) ?? NO_ROUTE

  for (const id of prevTracks.keys()) {
    if (!nextIds.has(id)) commands.push({ type: 'track/remove', trackId: id })
  }
  for (const id of prevBuses.keys()) {
    if (!nextBusIds.has(id)) commands.push({ type: 'track/remove', trackId: id })
  }
  for (const track of next.tracks) {
    const existing = prevTracks.get(track.id)
    if (!existing) {
      commands.push(addTrackCommand(track, routeOf(track.id), next.modules, track.kind === 'instrument' ? tuningTableFor(next, track) : undefined))
      continue
    }
    if (existing.kind !== track.kind) {
      commands.push({ type: 'track/remove', trackId: track.id }, addTrackCommand(track, routeOf(track.id), next.modules, track.kind === 'instrument' ? tuningTableFor(next, track) : undefined))
      continue
    }
    if (existing !== track || before !== next.modules || samplesChanged) commands.push(...diffTrack(existing, track, sides))
    // The tuning a track plays by: its own, the project's, or the default; a change is a new table, whichever of them moved.
    if (existing.kind === 'instrument' && track.kind === 'instrument' && (existing.tuning !== track.tuning || prev?.tuning !== next.tuning || prev?.tunings !== next.tunings)) {
      const was = resolveTuning(prev ?? {}, existing)
      const now = resolveTuning(next, track)
      if (!sameResolvedTuning(was, now)) commands.push({ type: 'track/setTuning', trackId: track.id, tuning: tableOfResolved(now) ?? null })
    }
    commands.push(...diffRoute(track.id, prevRoutes.get(track.id) ?? NO_ROUTE, routeOf(track.id)))
  }
  for (const group of nextBuses) {
    const existing = prevBuses.get(group.id)
    if (!existing) {
      commands.push(addBusCommand(group, routeOf(group.id), next.modules))
      continue
    }
    if (existing !== group || before !== next.modules || samplesChanged) commands.push(...diffBus(existing, group, sides))
    commands.push(...diffRoute(group.id, prevRoutes.get(group.id) ?? NO_ROUTE, routeOf(group.id)))
  }
  commands.push(...diffLoops(prev, next))
  // The arrangement is small, so it is pushed whole whenever it changed (edits create new arrays).
  if (prev?.arrangement !== next.arrangement) {
    commands.push({ type: 'arrangement/set', clips: next.arrangement ?? [] })
  }
  // The loop reaches the engine only when it plays: its range with the toggle on.
  const loop = activeArrangementLoop(next)
  const looped = prev ? activeArrangementLoop(prev) : null
  if (loop?.from !== looped?.from || loop?.to !== looped?.to) commands.push({ type: 'arrangement/setLoop', loop })
  const timed = !!timeline && (timeline.owners.length > 0 || timeline.regions.length > 0)
  if (syncAutomation && automationChanged && (automation.length || timed || prev)) commands.push({ type: 'automation/configure', tracks: automation, ...(timed && { timeline }) })
  return commands
}
