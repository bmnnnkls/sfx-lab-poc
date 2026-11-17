import type { AudioHost } from '@audio'
import { type EngineSettings, type Project, controlTargetKey, compileAutomation, compileTimelineAutomation, diffProject, projectWithControlValues, resolveControlTarget } from '@core'
import { useControlStore, useProjectStore, useRecordSettings, useStatusStore, useWatchStore, watchedOwner, setTouchClock, reconcileTouches, cancelTouches, setRecordClock, reconcileRecords, cancelRecords } from '@state'

/** Keeps the engine mirroring the project document and feeds engine status back to the UI. */
export const connectEngine = (host: AudioHost): (() => void) => {
  setTouchClock(host.recordingPosition ? (agoMs) => host.recordingPosition(agoMs) : undefined)
  setRecordClock(host.recordingPosition ? (agoMs) => host.recordingPosition(agoMs) : undefined, host.outputLatency ? () => host.outputLatency() : undefined)
  // The click is a browser preference, not part of the project: sent apart from the diff, so a bounce never has it.
  const metronome = ({ metronome: on, metronomeLevel: level }: ReturnType<typeof useRecordSettings.getState>) => host.send({ type: 'transport/metronome', on, level })
  metronome(useRecordSettings.getState())
  const stopMetronome = useRecordSettings.subscribe((state, previous) => {
    if (state.metronome !== previous.metronome || state.metronomeLevel !== previous.metronomeLevel) metronome(state)
  })
  // The owner a view shows modulated parameters of, asked for while the view is open; not part of the project either.
  if (watchedOwner(useWatchStore.getState()) !== null) host.send({ type: 'engine/watchParams', owner: watchedOwner(useWatchStore.getState()) })
  const stopWatching = useWatchStore.subscribe((state, previous) => {
    const owner = watchedOwner(state)
    if (owner !== watchedOwner(previous)) host.send({ type: 'engine/watchParams', owner })
  })
  // The project reaches the engine once the host knows its sample rate (`onSampleRate`): every graph is sent as its plan, compiled at
  // that rate (`diffProject`'s settings, ADR-0010 rule 1). Until then the edits are followed here and nothing of the project is sent.
  let settings: EngineSettings | undefined
  let projection = projectWithControlValues(useProjectStore.getState().project, useControlStore.getState().overrides)
  // What the engine was last brought in line with (null: nothing yet). A diff that fails to build (a graph that does not compile, which
  // loading and the editor rule out) sends nothing and leaves it, so the next edit sends the whole difference again; the store's update
  // and the host's start go on.
  let sent: Project | null = null
  /** Brings the engine in line with `projection`; false when the diff failed to build (nothing sent). */
  const sendDiff = (): boolean => {
    if (!settings) return false
    try {
      const commands = diffProject(sent, projection, false, settings)
      for (const command of commands) host.send(command)
      sent = projection
      return true
    } catch (error) {
      console.error('The project could not be sent to the audio engine', error)
      return false
    }
  }

  // Both sources the engine plays automation from: the session's clips and slots, and the arrangement's timeline.
  const configure = (project: Project) => ({ type: 'automation/configure' as const, tracks: compileAutomation(project), timeline: compileTimelineAutomation(project) })
  let automationProject = useProjectStore.getState().project
  let automationConfig = configure(automationProject)
  let automationSignature = JSON.stringify(automationConfig)
  /** The automation the engine was last configured with (null: none yet). */
  let configured: string | null = null
  let overrideRevision = 0
  let lastOverrides = useControlStore.getState().overrides
  /** The overrides changed since the engine was last told of them. */
  let overridesOwed = false
  /**
   * After a diff that succeeded, what describes the tracks it sent: the automation, when it differs from what the engine has, then the
   * overrides, when they changed. Never before the tracks: the engine reads the tracks' note graphs and statuses at `automation/configure`.
   */
  const followTracks = () => {
    if (automationSignature !== configured) {
      configured = automationSignature
      host.send(automationConfig)
    }
    if (overridesOwed) {
      overridesOwed = false
      host.send({ type: 'automation/overrides', values: lastOverrides, revision: ++overrideRevision })
    }
  }
  const refresh = () => {
    projection = projectWithControlValues(useProjectStore.getState().project, useControlStore.getState().overrides)
    if (automationProject !== useProjectStore.getState().project) {
      automationProject = useProjectStore.getState().project
      automationConfig = configure(automationProject)
      automationSignature = JSON.stringify(automationConfig)
    }
    if (sendDiff()) followTracks()
  }
  const stopRate = host.onSampleRate((sampleRate) => {
    settings = { sampleRate }
    if (sendDiff()) followTracks()
  })
  const stopControls = useControlStore.subscribe((state) => {
    if (state.overrides === lastOverrides) return
    lastOverrides = state.overrides
    overridesOwed = true
    // A change before the rate is known counts, as it did when it was sent at once.
    if (!settings) overrideRevision++
    refresh()
  })
  const stopProject = useProjectStore.subscribe((state, previous) => {
    if (state.project === previous.project && state.documentEpoch === previous.documentEpoch) return
    // A replacement/reset ends live ownership; ordinary edits retain only compatible overrides.
    if (state.documentEpoch !== previous.documentEpoch) { cancelTouches(); host.send({ type: 'notes/panic' }); host.send({ type: 'transport/stop' }); useControlStore.setState({ playback: [] }) }
    const overrides = useControlStore.getState().overrides
    const retained = state.documentEpoch !== previous.documentEpoch
      ? [] : overrides.filter((entry) => {
        const result = resolveControlTarget(state.project, entry.target)
        return result.status === 'available' && result.automatable
      })
    if (retained.length !== overrides.length) useControlStore.setState({ overrides: retained })
    else refresh()
  })
  const stopStatus = host.onStatus((status) => {
    reconcileTouches(status)
    reconcileRecords(status)
    useStatusStore.getState().setStatus(status)
    useControlStore.setState({ playback: status.automation ?? [] })
    if (status.automationOverrideRevision === overrideRevision && status.automationOverrides) {
      const retained = useControlStore.getState().overrides.filter((entry) => status.automationOverrides!.some((live) => controlTargetKey(live.target) === controlTargetKey(entry.target)))
      if (retained.length !== useControlStore.getState().overrides.length) useControlStore.setState({ overrides: retained })
    }
  })
  const stopFailure = host.onFailure(() => {
    useStatusStore.getState().setAudioFailure('Audio failed to start—reload to retry')
  })

  return () => {
    cancelTouches(); setTouchClock()
    cancelRecords(); setRecordClock()
    stopMetronome()
    stopWatching()
    host.send({ type: 'engine/watchParams', owner: null })
    host.send({ type: 'notes/panic' })
    stopRate()
    stopProject()
    stopControls()
    stopStatus()
    stopFailure()
    useControlStore.setState({ playback: [] })
  }
}
