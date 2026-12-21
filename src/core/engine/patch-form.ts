import { type GraphPlan, type InstrumentPlan, type PlanSettings, compileGraphPlan, compileInstrumentPlan, instrumentWidth, rebuildsInstrument, voiceWidthOf } from '../instrument'
import { ACTIVE_PARAM } from '../dsp'
import { type Patch, type UseScope, createDefaultMasterGraph, setNodeParam, setNodeSample, withRouteDepth } from '../patch'
import { DEFAULT_END_LAYOUT, type EndLayout, type InsertOwner, type VoiceSettings, insertWidths } from '../project'
import type { SampleLookup } from '../sample'
import type { EngineCommand } from './commands'

/*
 * The patch form of the structural commands (ADR-0010 rule 1, the I4a plan's decision 1), compiled where the command is applied, for
 * an engine in the same process made to compile: the tests' and the tools' commands written by hand. This is the one module of the
 * engine that compiles a patch (`tests/architecture.test.ts`); the worklet's engine is strict and never comes here but for its own
 * default master, compiled once in its constructor.
 */

/** The plan of the master graph an engine starts with (`createDefaultMasterGraph`), compiled once in its constructor, before any block. */
export const defaultMasterPlan = (sampleRate: number): GraphPlan => {
  const { input, output } = insertWidths({ kind: 'master' })
  return compileGraphPlan(createDefaultMasterGraph(), { sampleRate }, input, output)
}

/** What the patch form keeps of a track to compile its later commands: what `diffProject` knows from the project. */
interface Kept {
  readonly kind: 'instrument' | 'audio' | 'return' | 'group'
  layout: EndLayout
  /** An instrument's voices, its width (`instrumentWidth`) and its flat patch with the values and samples set since (undefined when it came as a plan). */
  voices: VoiceSettings | null
  width: number
  patch: Patch | undefined
  /** The insert graph's flat patch with the values and samples set since; undefined when it came as a plan. */
  fx: Patch | undefined
  /** Each patch's module uses (`UseScope`), their `active` as set since; empty for none. */
  patchScopes: readonly UseScope[]
  fxScopes: readonly UseScope[]
}

const NO_SCOPES: readonly UseScope[] = []

/** `scopes` with use `id`'s `active` set to `value`, or as they are when none has that id. */
const withActive = (scopes: readonly UseScope[], id: string, value: number): readonly UseScope[] =>
  scopes.some((scope) => scope.id === id) ? scopes.map((scope) => (scope.id === id ? { ...scope, active: value } : scope)) : scopes

/**
 * Turns the patch form of each structural command into the plan form, and hands every command on (`emit`) in order: a track added
 * from patches, a patch, an insert graph or a layout set, the master's graph set, and a change of voices that rebuilds the instrument
 * (`rebuildsInstrument`), which it compiles from the patch it keeps, with the values and samples set on it since. When an
 * instrument's width changes, the insert graph's plan follows at the new width (as `diffProject` sends it). A track built from plans
 * keeps no patch: a command that would need one throws.
 */
export class PatchForm {
  private readonly tracks = new Map<string, Kept>()

  constructor(
    private readonly sampleRate: number,
    /** The engine's samples: what each sampler plays is compiled from their channel counts (`sample/setChannels`). */
    private readonly samples: SampleLookup,
    private readonly emit: (command: EngineCommand) => void,
  ) {}

  apply(command: EngineCommand): void {
    switch (command.type) {
      case 'track/add':
        this.add(command)
        return
      case 'track/remove':
        this.tracks.delete(command.trackId)
        break
      case 'track/setPatch':
        if (command.plan === undefined) {
          this.setPatch(command.trackId, command.patch, command.scopes ?? NO_SCOPES)
          return
        }
        this.planned(command.trackId, command.plan)
        break
      case 'track/setVoices':
        if (this.setVoices(command)) return
        break
      case 'track/setFx': {
        const kept = this.tracks.get(command.trackId)
        if (command.plan === undefined) {
          const known = this.known(command.type, command.trackId)
          known.fxScopes = command.scopes ?? NO_SCOPES
          this.emit({ type: 'track/setFx', trackId: command.trackId, plan: this.fxPlan(command.graph, known) })
          known.fx = command.graph
          return
        }
        if (kept) kept.fx = undefined
        break
      }
      case 'track/setLayout': {
        if (command.plan === undefined) {
          const known = this.known(command.type, command.trackId)
          known.layout = command.layout
          known.fxScopes = command.scopes ?? NO_SCOPES
          this.emit({ type: 'track/setLayout', trackId: command.trackId, layout: command.layout, plan: this.fxPlan(command.graph, known) })
          known.fx = command.graph
          return
        }
        const kept = this.tracks.get(command.trackId)
        if (kept) {
          kept.layout = command.layout
          kept.fx = undefined
        }
        break
      }
      case 'master/setFx':
        if (command.plan === undefined) {
          this.emit({ type: 'master/setFx', plan: this.graphPlan(command.graph, { kind: 'master' }, command.scopes ?? NO_SCOPES) })
          return
        }
        break
      case 'track/setParam':
        this.keepParam(command.trackId, command.nodeId, command.paramId, command.value, command.graph)
        break
      case 'track/setRouteDepth':
        this.keepDepth(command.trackId, command.wireId, command.depth, command.graph)
        break
      case 'track/setSample':
        this.keepSample(command.trackId, command.nodeId, command.sampleId)
        break
    }
    this.emit(command)
  }

  /**
   * The track a patch-form command names. One this compiler was never told of (no `track/add` came through it) throws: it has no width
   * or layout to compile for, and dropping the command would leave the engine on the old graph without a word.
   */
  private known(type: string, trackId: string): Kept {
    const kept = this.tracks.get(trackId)
    if (!kept) throw new Error(`${type} on ${trackId}: no track of that id was added through this engine, so its graph cannot be compiled`)
    return kept
  }

  private settings(voices?: VoiceSettings, scopes: readonly UseScope[] = NO_SCOPES): PlanSettings {
    return { sampleRate: this.sampleRate, ...(this.samples.infos ? { samples: this.samples.infos } : {}), ...(voices ? { voiceWidth: voiceWidthOf(voices) } : {}), ...(scopes.length > 0 ? { scopes } : {}) }
  }

  private instrumentPlan(patch: Patch, voices: VoiceSettings, scopes: readonly UseScope[]): InstrumentPlan {
    return compileInstrumentPlan(patch, this.settings(voices, scopes))
  }

  private graphPlan(graph: Patch, owner: InsertOwner, scopes: readonly UseScope[]): GraphPlan {
    const { input, output } = insertWidths(owner)
    return compileGraphPlan(graph, this.settings(undefined, scopes), input, output)
  }

  private fxPlan(graph: Patch, kept: Kept): GraphPlan {
    return this.graphPlan(graph, kept.kind === 'instrument' ? { kind: 'instrument', layout: kept.layout, width: kept.width } : { kind: kept.kind, layout: kept.layout }, kept.fxScopes)
  }

  /**
   * A track added: its plans compiled from its patches, or taken as they come. The track is recorded once the engine has taken the
   * command, so one it refuses (a plan at another rate, an instrument whose insert graph came as a patch) leaves what was there.
   */
  private add(command: Extract<EngineCommand, { type: 'track/add' }>): void {
    const layout = command.layout ?? DEFAULT_END_LAYOUT
    if (command.kind === 'instrument') {
      if (command.plan !== undefined) {
        const width = instrumentWidth(command.plan)
        this.emit(command)
        this.tracks.set(command.trackId, { kind: 'instrument', layout, voices: command.voices, width, patch: undefined, fx: undefined, patchScopes: NO_SCOPES, fxScopes: NO_SCOPES })
        return
      }
      const { patch, fx, patchScopes, fxScopes, ...rest } = command
      const plan = this.instrumentPlan(patch, command.voices, patchScopes ?? NO_SCOPES)
      const kept: Kept = { kind: 'instrument', layout, voices: command.voices, width: instrumentWidth(plan), patch, fx, patchScopes: patchScopes ?? NO_SCOPES, fxScopes: fxScopes ?? NO_SCOPES }
      this.emit({ ...rest, plan, fxPlan: this.fxPlan(fx, kept) })
      this.tracks.set(command.trackId, kept)
      return
    }
    const kept: Kept = { kind: command.kind, layout, voices: null, width: 0, patch: undefined, fx: undefined, patchScopes: NO_SCOPES, fxScopes: command.fxPlan === undefined ? (command.fxScopes ?? NO_SCOPES) : NO_SCOPES }
    if (command.fxPlan !== undefined) this.emit(command)
    else {
      const { fx, fxScopes: _scopes, ...rest } = command
      this.emit({ ...rest, fxPlan: this.fxPlan(fx, kept) } as EngineCommand)
      kept.fx = fx
    }
    this.tracks.set(command.trackId, kept)
  }

  /** A patch set on an instrument: its plan, and its insert graph's at the new width when the width changed. */
  private setPatch(trackId: string, patch: Patch, scopes: readonly UseScope[]): void {
    const kept = this.known('track/setPatch', trackId)
    if (kept.kind !== 'instrument' || !kept.voices) throw new Error(`track/setPatch on ${trackId}: not an instrument track`)
    const plan = this.instrumentPlan(patch, kept.voices, scopes)
    const fxPlan = this.widened(trackId, kept, plan, 'track/setPatch')
    kept.patch = patch
    kept.patchScopes = scopes
    this.emit({ type: 'track/setPatch', trackId, plan })
    if (fxPlan) this.emit({ type: 'track/setFx', trackId, plan: fxPlan })
  }

  /** A change of voices: compiled from the kept patch when it rebuilds the instrument and carries no plan (returns true, emitted). */
  private setVoices(command: Extract<EngineCommand, { type: 'track/setVoices' }>): boolean {
    const kept = this.tracks.get(command.trackId)
    if (kept?.kind !== 'instrument' || !kept.voices) return false
    const before = kept.voices
    if (command.plan !== undefined) {
      kept.voices = command.voices
      this.planned(command.trackId, command.plan)
      return false
    }
    if (!rebuildsInstrument(before, command.voices)) {
      kept.voices = command.voices
      return false
    }
    if (!kept.patch) throw new Error(`track/setVoices on ${command.trackId}: a change that rebuilds the instrument needs its plan, and its patch came as a plan`)
    const plan = this.instrumentPlan(kept.patch, command.voices, kept.patchScopes)
    const fxPlan = this.widened(command.trackId, kept, plan, 'track/setVoices')
    kept.voices = command.voices
    this.emit({ ...command, plan })
    if (fxPlan) this.emit({ type: 'track/setFx', trackId: command.trackId, plan: fxPlan })
    return true
  }

  /** An instrument's plan from the command builder: its width, and no patch kept any more. */
  private planned(trackId: string, plan: InstrumentPlan): void {
    const kept = this.tracks.get(trackId)
    if (kept?.kind !== 'instrument') return
    kept.patch = undefined
    kept.width = instrumentWidth(plan)
  }

  /** The insert graph's plan at a new instrument's width when it differs from the one the graph was compiled for; undefined when it does not. */
  private widened(trackId: string, kept: Kept, plan: InstrumentPlan, type: string): GraphPlan | undefined {
    const width = instrumentWidth(plan)
    if (width === kept.width) return undefined
    if (!kept.fx) throw new Error(`${type} on ${trackId}: the instrument's width changes, and its insert graph came as a plan; send the insert graph's plan too`)
    kept.width = width
    return this.fxPlan(kept.fx, kept)
  }

  /** What `TrackRuntime.setParamAt` and `StereoBus.setParamAt` set, kept in the patches a later command compiles. */
  private keepParam(trackId: string, nodeId: string, paramId: string, value: number, graph?: 'patch' | 'fx' | 'notes'): void {
    const kept = this.tracks.get(trackId)
    if (!kept || graph === 'notes') return
    const instrument = kept.kind === 'instrument'
    if (instrument && graph !== 'fx' && kept.patch && hasNode(kept.patch, nodeId)) kept.patch = setNodeParam(kept.patch, nodeId, paramId, value)
    if ((!instrument || graph !== 'patch') && kept.fx && hasNode(kept.fx, nodeId)) kept.fx = setNodeParam(kept.fx, nodeId, paramId, value)
    // A use's `active` is its scope's value (`UseScope.active`).
    if (paramId === ACTIVE_PARAM) {
      if (instrument && graph !== 'fx') kept.patchScopes = withActive(kept.patchScopes, nodeId, value)
      if (!instrument || graph !== 'patch') kept.fxScopes = withActive(kept.fxScopes, nodeId, value)
    }
  }

  private keepDepth(trackId: string, wireId: string, depth: number, graph: 'patch' | 'fx'): void {
    const kept = this.tracks.get(trackId)
    if (!kept) return
    if (kept.kind === 'instrument' && graph === 'patch') {
      if (kept.patch) kept.patch = withRouteDepth(kept.patch, wireId, depth)
    } else if (kept.fx) kept.fx = withRouteDepth(kept.fx, wireId, depth)
  }

  private keepSample(trackId: string, nodeId: string, sampleId: string | null): void {
    const kept = this.tracks.get(trackId)
    if (!kept) return
    if (kept.patch && hasNode(kept.patch, nodeId)) kept.patch = setNodeSample(kept.patch, nodeId, sampleId)
    if (kept.fx && hasNode(kept.fx, nodeId)) kept.fx = setNodeSample(kept.fx, nodeId, sampleId)
  }
}

const hasNode = (patch: Patch, nodeId: string): boolean => patch.nodes.some((node) => node.id === nodeId)
