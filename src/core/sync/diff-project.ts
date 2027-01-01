import { compileAutomation, compileTimelineAutomation } from '../automation'
import { projectWithControlValues } from '../control'
import { ACTIVE_PARAM, ACTIVE_SPEC, findNodeDefinition, instanceMeaning, meaningPolarity } from '../dsp'
import type { EngineCommand, EngineSettings } from '../engine'
import type { Quality } from '../dsp'
import { type GraphPlan, type InstrumentPlan, compileGraphPlan, compileInstrumentPlan, instrumentWidth, rebuildsInstrument, voiceWidthOf } from '../instrument'
import { type EngineNoteGraph, type ModuleLibrary, type Patch, type PatchConnection, type PatchNode, type SampleChannels, type ScopedPatch, type UseScope, engineNoteGraph, flattenScopes, playedChannels, routeDepth, routeTail, switchesOf } from '../patch'
import { type AudioTrack, type BusGroup, type ChannelRoute, type EndLayout, type InsertOwner, type InstrumentTrack, type Project, type SendLevels, type Track, type VoiceSettings, activeArrangementLoop, sameVoiceSettings, qualityOf, busGroups, endLayoutOf, mixRouting, panOf, resolveTuning, sameResolvedTuning, insertWidths, tableOfResolved, trackBendRange, tuningTableFor } from '../project'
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

/** The ids of a node's `structural` parameters, which only a build sets. */
const structuralIds = (node: PatchNode): ReadonlySet<string> => new Set(findNodeDefinition(node.type)?.params.filter((spec) => spec.structural === true).map((spec) => spec.id))

const NO_IDS: ReadonlySet<string> = new Set()

/**
 * The polarity class of a route's source where it decides the route's conversion: a route with a set polarity converts its source
 * from the polarity of the source's meaning (`routeShape` in `instrument/plan.ts`), and a control node's output means `unipolar` or
 * `bipolar` by its stored range (`instanceMeaning`, ADR-0003), so a range edit across a class is a change of the compiled route. A
 * route that names no polarity reads its source as it is, whatever the class, so it holds nothing here and a range edit stays a value.
 */
const routeClass = (wire: PatchConnection, nodes: ReadonlyMap<string, PatchNode>): readonly [] | readonly [string | null] => {
  if (wire.role !== 'route' || routeTail(wire)[1] == null) return []
  const from = nodes.get(wire.from.node)
  const definition = from && findNodeDefinition(from.type)
  const port = definition?.outputs.find((candidate) => candidate.id === wire.from.port)
  return [from && definition && port ? meaningPolarity(instanceMeaning(definition, port, from.params)) : null]
}

/**
 * Identity of a patch's wiring, ignoring params, routes' depths and canvas positions; a node's channel override is part of it
 * (a change rebuilds the graph, ADR-0010 and ADR-0006 rule 6), and so is what it is built with (`builtWith`) and what it does while
 * it is switched off (`whenInactive`, ADR-0008 rule 2; its `active` is a value). A route's id is part of it, since `setRouteDepth`
 * finds the engine's route by it: a route drawn again with a new id rebuilds the graph; and so is its source's polarity class where
 * the route converts it (`routeClass`).
 */
const structureOf = (patch: Patch, samples: SampleChannels, scopes: readonly UseScope[] = []): string => {
  const nodes = new Map(patch.nodes.map((node) => [node.id, node]))
  return JSON.stringify([
    patch.nodes.map((node) => [node.id, node.type, node.channels ?? null, node.trackId ?? null, node.tuningId ?? null, node.whenInactive ?? null, ...builtWith(node, samples)]),
    patch.connections.map((wire) => [wire.from.node, wire.from.port, wire.to.node, wire.to.port, ...routeTail(wire), ...(wire.role === 'route' ? [wire.id] : []), ...routeClass(wire, nodes)]),
    // A use's scope as the plan compiles it (I4b decision 4): its `whenInactive`, the wires into its socket and its pairs; its `active` is a value.
    ...(scopes.length === 0 ? [] : [scopes.map((scope) => [scope.id, scope.whenInactive ?? null, scope.sockets.map((wire) => [wire.from.node, wire.from.port]), scope.bypass.map((pair) => [pair.input, pair.output])])]),
  ])
}

/**
 * The two sides of a diff: the project's modules and its samples (`SampleInfo` by id), before and after; and the engine's settings,
 * with which every structural command carries its graphs' plans (the plan form, ADR-0010 rule 1), or none, with which it carries flat
 * patches (the patch form, for an engine in the same process made to compile them).
 */
interface Sides {
  readonly before: ModuleLibrary
  readonly after: ModuleLibrary
  readonly samplesBefore: SampleChannels
  readonly samplesAfter: SampleChannels
  readonly settings?: EngineSettings
  /**
   * The quality the engine holds the graphs at, and the one they are to be at (the settings' override, else the project's): when
   * they differ, a graph that holds a node declaring `oversampling` is sent again (ADR-0011 rule 3). Absent before: no quality moved.
   */
  readonly qualityBefore?: Quality
}

/** Whether a flat patch holds a node whose definition declares `oversampling`: one that reads the project's quality. */
const readsQuality = (patch: Patch): boolean => patch.nodes.some((node) => findNodeDefinition(node.type)?.oversampling !== undefined)



/** The quality a plan is compiled with (`PlanSettings.quality`), when the settings name one. */
const qualityField = (settings: EngineSettings): { readonly quality?: Quality } => (settings.quality === undefined ? {} : { quality: settings.quality })

/** An instrument's plan, compiled for its voices (`voiceWidthOf`) as the engine builds it. */
const instrumentPlanOf = (flat: ScopedPatch, voices: VoiceSettings, samples: SampleChannels, settings: EngineSettings): InstrumentPlan =>
  compileInstrumentPlan(flat.patch, { sampleRate: settings.sampleRate, ...qualityField(settings), samples, voiceWidth: voiceWidthOf(voices), ...scopesOf(flat) })

/** An insert graph's plan, compiled for what its owner hands it and its owner's layout (`insertWidths`). */
const insertPlanOf = (flat: ScopedPatch, owner: InsertOwner, samples: SampleChannels, settings: EngineSettings): GraphPlan => {
  const { input, output } = insertWidths(owner)
  return compileGraphPlan(flat.patch, { sampleRate: settings.sampleRate, ...qualityField(settings), samples, ...scopesOf(flat) }, input, output)
}

/** A plan's scopes (`PlanSettings.scopes`), absent with no use: a patch without one compiles as it always did. */
const scopesOf = (flat: ScopedPatch): { readonly scopes?: readonly UseScope[] } => (flat.scopes.length === 0 ? {} : { scopes: flat.scopes })

/** `make()`, worked out once, the first time it is asked for. */
const once = <T>(make: () => T): (() => T) => {
  let made: { readonly value: T } | undefined
  return () => (made ??= { value: make() }).value
}

/** The structural command that replaces a graph, given the graph flattened with its scopes: in the plan form or the patch form. */
type Replace = (flat: ScopedPatch) => EngineCommand

/**
 * Module uses are expanded first (`flattenScopes`): the engine plays the flat patch, each use a scope beside it (its switch, its boundary
 * and its pairs, I4b decision 4). A knob on a module then reaches the engine as an ordinary parameter change of an inner node, a use's
 * `active` as a value on its flat id, and editing a module's definition updates every track that uses it.
 *
 * A replace is followed by the value commands between the two graphs (`valueCommands`, kept parts only). The install by identity gives
 * a kept node the new plan's value only where it differs from the running plan's (I4a decision 10, row 281 of the decisions table;
 * `Automation.share`), and the running plan is the one last built, not what was set since: after a knob turn, a recall or an edit whose
 * plan stores the last build's value would keep the knob's value (I6 decision 17, row 407, the plan's step 5a). Sent after the replace,
 * the values are sets made while the build is pending, which the engine keeps through the install (I4a decision 6), so the graph plays
 * what a fresh build of the project plays.
 */
const diffPatch = (
  /** `patch` is the instrument's sound patch, `fx` a track's insert graph, `master` the master bus's. */
  slot: 'patch' | 'fx' | 'master',
  trackId: string,
  prevPatch: Patch,
  nextPatch: Patch,
  sides: Sides,
  /** The command that replaces the graph when its structure changed. */
  replace: Replace,
  /** Replace it whatever changed: an insert graph whose instrument's width changed (its plan is compiled for that width). */
  forced = false,
): EngineCommand[] => {
  const { before: prevModules, after: nextModules, samplesBefore, samplesAfter, settings, qualityBefore } = sides
  const replaced = (prevScoped: ScopedPatch, nextScoped: ScopedPatch): EngineCommand[] => [replace(nextScoped), ...valueCommands(slot, trackId, prevScoped, nextScoped, sides, true)]
  if (forced) return replaced(flattenScopes(prevPatch, prevModules), flattenScopes(nextPatch, nextModules))
  // A change of quality is a difference between two projects: a graph that holds a node reading it is replaced, its plan carrying the
  // new setting, and the install keeps every node whose setup did not change (`install-match.ts`).
  const qualityMoved = qualityBefore !== undefined && settings?.quality !== undefined && qualityBefore !== settings.quality
  if (!qualityMoved && prevPatch === nextPatch && prevModules === nextModules && samplesBefore === samplesAfter) return []
  const prevScoped = flattenScopes(prevPatch, prevModules)
  const nextScoped = flattenScopes(nextPatch, nextModules)
  if (qualityMoved && readsQuality(nextScoped.patch)) return replaced(prevScoped, nextScoped)
  const prev = prevScoped.patch
  const next = nextScoped.patch
  if (prev === next && samplesBefore === samplesAfter) return []
  if (structureOf(prev, samplesBefore, prevScoped.scopes) !== structureOf(next, samplesAfter, nextScoped.scopes)) return replaced(prevScoped, nextScoped)
  // Same wiring: push only what changed so knobs, pickers and routes' depths work without rebuilding the voice.
  return valueCommands(slot, trackId, prevScoped, nextScoped, sides, false)
}

/**
 * The value commands that take a graph from `prevScoped` to `nextScoped`: routes' depths, parameters, samples, uses' switches. With
 * `kept`, after a replace, only for what both graphs have, a node of the same id and type, a route or a use of the same id, and no
 * structural parameter (the replace carries it): a new part is made from the plan, which stores the new value already, and a sample of
 * another played count rebuilds its node (`builtWith`), so it is no live `setSample`.
 */
const valueCommands = (slot: 'patch' | 'fx' | 'master', trackId: string, prevScoped: ScopedPatch, nextScoped: ScopedPatch, { samplesBefore, samplesAfter }: Sides, kept: boolean): EngineCommand[] => {
  const prev = prevScoped.patch
  const next = nextScoped.patch
  const commands: EngineCommand[] = []
  // The previous graph's routes only: a wire that was a binding under the same id is a new route, which the plan makes.
  const depths = new Map(prev.connections.filter((wire) => wire.role === 'route').map((wire) => [wire.id, wire.depth]))
  for (const wire of next.connections) {
    if (wire.role !== 'route' || depths.get(wire.id) === wire.depth || (kept && !depths.has(wire.id))) continue
    const depth = routeDepth(wire.depth)
    commands.push(
      slot === 'master' ? { type: 'master/setRouteDepth', wireId: wire.id, depth } : { type: 'track/setRouteDepth', graph: slot, trackId, wireId: wire.id, depth },
    )
  }
  for (const node of next.nodes) {
    const before = prev.nodes.find((candidate) => candidate.id === node.id)
    if (kept && before?.type !== node.type) continue
    const structural = kept ? structuralIds(node) : NO_IDS
    for (const [paramId, value] of Object.entries(node.params)) {
      if (before?.params[paramId] !== value && !structural.has(paramId)) {
        commands.push(
          slot === 'master'
            ? { type: 'master/setParam', nodeId: node.id, paramId, value }
            : { type: 'track/setParam', graph: slot, trackId, nodeId: node.id, paramId, value },
        )
      }
    }
    // `active` is the one parameter a node may stop storing (an undo to before it was set, a recall): absent is on, so the engine
    // is told so, or it would keep the value it was last sent (ADR-0008 rule 1).
    if (before?.params[ACTIVE_PARAM] !== undefined && node.params[ACTIVE_PARAM] === undefined && before.params[ACTIVE_PARAM] !== ACTIVE_SPEC.default) {
      const value = ACTIVE_SPEC.default
      commands.push(
        slot === 'master'
          ? { type: 'master/setParam', nodeId: node.id, paramId: ACTIVE_PARAM, value }
          : { type: 'track/setParam', graph: slot, trackId, nodeId: node.id, paramId: ACTIVE_PARAM, value },
      )
    }
    if (before?.sampleId !== node.sampleId && !(kept && playedChannels(before?.sampleId, samplesBefore) !== playedChannels(node.sampleId, samplesAfter))) {
      const sampleId = node.sampleId ?? null
      commands.push(
        slot === 'master'
          ? { type: 'master/setSample', nodeId: node.id, sampleId }
          : { type: 'track/setSample', trackId, nodeId: node.id, sampleId },
      )
    }
  }
  // A use's `active` is a value on its flat id, as a node's is (ADR-0008 rule 12): the engine finds the use among its plan's scopes. A
  // nested use's, an outer knob's that exposes it included, is its scope's (`UseScope.active`).
  const switchesBefore = switchesOf(prevScoped.scopes)
  for (const [nodeId, value] of switchesOf(nextScoped.scopes)) {
    if (switchesBefore.get(nodeId) === value || (kept && !switchesBefore.has(nodeId))) continue
    commands.push(
      slot === 'master'
        ? { type: 'master/setParam', nodeId, paramId: ACTIVE_PARAM, value }
        : { type: 'track/setParam', graph: slot, trackId, nodeId, paramId: ACTIVE_PARAM, value },
    )
  }
  return commands
}

const sameClips = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a === b || (a.length === b.length && a.every((clip, index) => clip === b[index]))

/**
 * What the note graph does, ignoring where its nodes sit on the canvas: its values (an effect's `active` among them) and what each part
 * does while switched off (`whenInactive`), its wiring, and its uses (their switches and their pairs). A change sends the whole graph, and
 * the note graph tells a value from a rewire itself: a switch keeps every processor (ADR-0008 rule 19).
 */
const behaviourOf = (graph: EngineNoteGraph): string =>
  JSON.stringify([
    graph.nodes.map((node) => [node.id, node.type, node.params, node.trackId ?? null, node.whenInactive ?? null]),
    graph.connections.map((wire) => [wire.from.node, wire.from.port, wire.to.node, wire.to.port, ...routeTail(wire)]),
    ...(graph.uses === undefined ? [] : [graph.uses]),
  ])

/**
 * An instrument track's patch, clips, note graph, voices and bend range. In the plan form the instrument's plan is compiled once, for
 * the new voices, and carried by `track/setPatch` or, when the voices change too, by `track/setVoices` alone (one build, not two);
 * `width` says whether the instrument's width changed with it, so its insert graph is sent again at the new width (`diffTrack`).
 */
const diffInstrumentTrack = (prev: InstrumentTrack, next: InstrumentTrack, sides: Sides, plan: () => InstrumentPlan): { readonly commands: EngineCommand[]; readonly rebuilt: boolean } => {
  const { before, after, settings } = sides
  const voices = !sameVoiceSettings(prev.voices, next.voices)
  // A change of the count, the lanes or the spread across 0 builds the instrument again, from the patch as it is now.
  const rebuildsVoices = voices && rebuildsInstrument(prev.voices, next.voices)
  const replace: Replace = (flat) => (settings ? { type: 'track/setPatch', trackId: next.id, plan: plan() } : { type: 'track/setPatch', trackId: next.id, patch: flat.patch, ...scopesOf(flat) })
  const commands = diffPatch('patch', next.id, prev.patch, next.patch, sides, replace)
  // A replace comes first, its value commands after it (`diffPatch`); the same-wiring path sends no `setPatch`.
  const patched = commands[0]?.type === 'track/setPatch'
  // With the voices' command carrying the plan the replace is dropped; its value commands stay, sent before that build as the
  // same-wiring path's are when the voices alone rebuild: the running graph holds them when it installs, and the plan stores them too.
  if (patched && settings && rebuildsVoices) commands.shift()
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
  if (voices) {
    commands.push({ type: 'track/setVoices', trackId: next.id, voices: next.voices, ...(settings && rebuildsVoices && { plan: plan() }) })
  }
  if (trackBendRange(prev) !== trackBendRange(next)) {
    commands.push({ type: 'track/setBendRange', trackId: next.id, bendRange: trackBendRange(next) })
  }
  return { commands, rebuilt: patched || rebuildsVoices }
}

const diffAudioTrack = (prev: AudioTrack, next: AudioTrack): EngineCommand[] =>
  sameClips(prev.clips, next.clips)
    ? []
    : [{ type: 'track/setAudioClips', trackId: next.id, clips: next.clips }]

const sameSends = (a: SendLevels, b: SendLevels): boolean => {
  const keys = Object.keys(a)
  return a === b || (keys.length === Object.keys(b).length && keys.every((id) => a[id] === b[id]))
}

/** Who owns a track's insert graph, as `insertWidths` takes it: an instrument's with its width, worked out when it is asked for. */
const ownerOf = (track: Track | BusGroup, width: () => number): InsertOwner => {
  if ('bus' in track) return { kind: 'group', layout: endLayoutOf(track.bus) }
  return track.kind === 'instrument' ? { kind: 'instrument', layout: endLayoutOf(track), width: width() } : { kind: track.kind, layout: endLayoutOf(track) }
}

/** The command that replaces an insert graph, and the `setLayout` that rebuilds it at a new width: plans in the plan form, flat patches in the patch form. */
const replaceFx = (trackId: string, sides: Sides, owner: () => InsertOwner): Replace => (flat) =>
  sides.settings ? { type: 'track/setFx', trackId, plan: insertPlanOf(flat, owner(), sides.samplesAfter, sides.settings) } : { type: 'track/setFx', trackId, graph: flat.patch, ...scopesOf(flat) }

const setLayout = (trackId: string, layout: EndLayout, fx: Patch, sides: Sides, owner: () => InsertOwner): EngineCommand => {
  const flat = flattenScopes(fx, sides.after)
  return sides.settings ? { type: 'track/setLayout', trackId, layout, plan: insertPlanOf(flat, owner(), sides.samplesAfter, sides.settings) } : { type: 'track/setLayout', trackId, layout, graph: flat.patch, ...scopesOf(flat) }
}

const diffTrack = (prev: Track, next: Track, sides: Sides): EngineCommand[] => {
  const { settings } = sides
  // The instrument's plan for the new project, compiled once whoever asks first: the patch's or the voices' command, or the insert
  // graph's plan, which is compiled for its width.
  const plan = once(() => (next.kind === 'instrument' && settings ? instrumentPlanOf(flattenScopes(next.patch, sides.after), next.voices, sides.samplesAfter, settings) : undefined))
  const owner = () => ownerOf(next, () => instrumentWidth(plan() as InstrumentPlan))
  let rebuilt = false
  let commands: EngineCommand[] = []
  if (prev.kind === 'instrument' && next.kind === 'instrument') ({ commands, rebuilt } = diffInstrumentTrack(prev, next, sides, plan as () => InstrumentPlan))
  else if (prev.kind === 'audio' && next.kind === 'audio') commands = diffAudioTrack(prev, next)
  const relaid = endLayoutOf(prev) !== endLayoutOf(next)
  // A new layout rebuilds the insert graph at the new width, from the graph as it is now (before the knobs, which then reach it).
  if (relaid) commands.push(setLayout(next.id, endLayoutOf(next), next.fx, sides, owner))
  // An instrument built again at another width has its insert graph sent again, compiled for the new width (the plan form only: an
  // engine compiling the patch form matches it itself).
  const widened =
    rebuilt && !relaid && settings !== undefined && prev.kind === 'instrument' &&
    instrumentWidth(instrumentPlanOf(flattenScopes(prev.patch, sides.before), prev.voices, sides.samplesBefore, settings)) !== instrumentWidth(plan() as InstrumentPlan)
  commands.push(...diffPatch('fx', next.id, prev.fx, next.fx, sides, replaceFx(next.id, sides, owner), widened))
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

/** An insert graph as `track/add` carries it: its plan (`fxPlan`) in the plan form, its flat patch (`fx`) in the patch form. */
const insertField = (fx: Patch, owner: () => InsertOwner, sides: Sides): { readonly fx: Patch } | { readonly fxPlan: GraphPlan } => {
  const flat = flattenScopes(fx, sides.after)
  return sides.settings ? { fxPlan: insertPlanOf(flat, owner(), sides.samplesAfter, sides.settings) } : { fx: flat.patch, ...(flat.scopes.length > 0 ? { fxScopes: flat.scopes } : {}) }
}

const addBusCommand = (group: BusGroup, route: ChannelRoute, sides: Sides): EngineCommand => ({
  type: 'track/add',
  kind: 'group',
  trackId: group.id,
  ...insertField(group.bus.fx, () => ownerOf(group, () => 0), sides),
  volume: group.bus.volume,
  pan: group.bus.pan ?? 0,
  ...layoutField(group.bus),
  sends: group.bus.sends,
  ...routeFields(route),
})

/** A bus's graph, fader, pan and sends, as a track's. */
const diffBus = (prev: BusGroup, next: BusGroup, sides: Sides): EngineCommand[] => {
  const owner = () => ownerOf(next, () => 0)
  const commands: EngineCommand[] = endLayoutOf(prev.bus) !== endLayoutOf(next.bus) ? [setLayout(next.id, endLayoutOf(next.bus), next.bus.fx, sides, owner)] : []
  commands.push(...diffPatch('fx', next.id, prev.bus.fx, next.bus.fx, sides, replaceFx(next.id, sides, owner)))
  if (!sameSends(prev.bus.sends, next.bus.sends)) commands.push({ type: 'track/setSends', trackId: next.id, sends: next.bus.sends })
  if (prev.bus.volume !== next.bus.volume) commands.push({ type: 'track/setVolume', trackId: next.id, volume: next.bus.volume })
  if ((prev.bus.pan ?? 0) !== (next.bus.pan ?? 0)) commands.push({ type: 'track/setPan', trackId: next.id, pan: next.bus.pan ?? 0 })
  return commands
}

const addTrackCommand = (track: Track, route: ChannelRoute, sides: Sides, tuning?: Float64Array): EngineCommand => {
  const modules = sides.after
  const mix = { volume: track.volume, pan: panOf(track), ...layoutField(track), ...routeFields(route) }
  switch (track.kind) {
    case 'return':
      return { type: 'track/add', kind: 'return', trackId: track.id, ...insertField(track.fx, () => ownerOf(track, () => 0), sides), ...mix }
    case 'audio':
      return { type: 'track/add', kind: 'audio', trackId: track.id, ...insertField(track.fx, () => ownerOf(track, () => 0), sides), sends: track.sends, clips: track.clips, ...mix }
    case 'instrument': {
      const scoped = flattenScopes(track.patch, modules)
      const patch = scoped.patch
      const noteGraph = engineNoteGraph(track.noteGraph, modules)
      const rest = {
        sends: track.sends,
        clips: track.clips,
        ...mix,
        voices: track.voices,
        bendRange: trackBendRange(track),
        // Absent for the default tuning: the instrument is built as it always was.
        ...(tuning && { tuning }),
      }
      const settings = sides.settings
      if (!settings) {
        const fx = flattenScopes(track.fx, modules)
        return { type: 'track/add', kind: 'instrument', trackId: track.id, patch, noteGraph, fx: fx.patch, ...(scoped.scopes.length > 0 ? { patchScopes: scoped.scopes } : {}), ...(fx.scopes.length > 0 ? { fxScopes: fx.scopes } : {}), ...rest }
      }
      // The plan form: the insert graph compiled for the instrument's width.
      const plan = instrumentPlanOf(scoped, track.voices, sides.samplesAfter, settings)
      const fxPlan = insertPlanOf(flattenScopes(track.fx, modules), ownerOf(track, () => instrumentWidth(plan)), sides.samplesAfter, settings)
      return { type: 'track/add', kind: 'instrument', trackId: track.id, plan, noteGraph, fxPlan, ...rest }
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

/**
 * Commands that bring an engine holding `prev` (null = empty) in line with `next`. Given the engine's `settings`, every structural
 * command carries its graphs' plans, compiled here (the plan form, ADR-0010 rule 1): the host and the bounce pass them, and the
 * worklet's engine takes nothing else. Without them, flat patches (the patch form), which only an engine made to compile takes.
 */
export const diffProject = (prev: Project | null, next: Project, syncAutomation = true, settings?: EngineSettings): EngineCommand[] => {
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
  // The quality the plans are compiled at: the settings' override (the bounce's), else the project's. The host passes none, so a change
  // of the project's reaches the engine as new plans for the graphs that read it (`diffPatch`).
  const qualityNow = settings && (settings.quality ?? qualityOf(next))
  const qualityBefore = settings && prev ? (settings.quality ?? qualityOf(prev)) : undefined
  const sides: Sides = {
    before: prev?.modules ?? [],
    after: next.modules,
    samplesBefore: samplesChanged ? listed : samplesAfter,
    samplesAfter,
    ...(settings && { settings: { ...settings, quality: qualityNow as Quality } }),
    ...(qualityBefore && { qualityBefore }),
  }
  const qualityMoved = qualityBefore !== undefined && qualityBefore !== qualityNow
  if (prev?.tempo !== next.tempo) commands.push({ type: 'transport/setTempo', bpm: next.tempo })
  const master: Replace = (flat) => (sides.settings ? { type: 'master/setFx', plan: insertPlanOf(flat, { kind: 'master' }, samplesAfter, sides.settings) } : { type: 'master/setFx', graph: flat.patch, ...scopesOf(flat) })
  commands.push(
    ...(prev === null
      ? [master(flattenScopes(next.master.fx, next.modules))]
      : diffPatch('master', '', prev.master.fx, next.master.fx, sides, master)),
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
      commands.push(addTrackCommand(track, routeOf(track.id), sides, track.kind === 'instrument' ? tuningTableFor(next, track) : undefined))
      continue
    }
    if (existing.kind !== track.kind) {
      commands.push({ type: 'track/remove', trackId: track.id }, addTrackCommand(track, routeOf(track.id), sides, track.kind === 'instrument' ? tuningTableFor(next, track) : undefined))
      continue
    }
    if (existing !== track || before !== next.modules || samplesChanged || qualityMoved) commands.push(...diffTrack(existing, track, sides))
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
      commands.push(addBusCommand(group, routeOf(group.id), sides))
      continue
    }
    if (existing !== group || before !== next.modules || samplesChanged || qualityMoved) commands.push(...diffBus(existing, group, sides))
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
