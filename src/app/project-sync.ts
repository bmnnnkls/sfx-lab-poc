import type { AudioHost } from '@audio'
import { type Project, controlTargetKey, compileAutomation, compileTimelineAutomation, diffProject, projectWithControlValues, resolveControlTarget } from '@core'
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
  const sendDiff = (prev: Parameters<typeof diffProject>[0], next: Parameters<typeof diffProject>[1]) => {
    for (const command of diffProject(prev, next, false)) host.send(command)
  }

  let projection = projectWithControlValues(useProjectStore.getState().project, useControlStore.getState().overrides)
  sendDiff(null, projection)
  // Both sources the engine plays automation from: the session's clips and slots, and the arrangement's timeline.
  const configure = (project: Project) => ({ type: 'automation/configure' as const, tracks: compileAutomation(project), timeline: compileTimelineAutomation(project) })
  let automationProject = useProjectStore.getState().project
  let automationConfig = JSON.stringify(configure(automationProject))
  host.send(configure(automationProject))
  const refresh = () => {
    const next = projectWithControlValues(useProjectStore.getState().project, useControlStore.getState().overrides)
    sendDiff(projection, next)
    projection = next
    if (automationProject === useProjectStore.getState().project) return
    automationProject = useProjectStore.getState().project
    const config = configure(automationProject)
    const signature = JSON.stringify(config)
    if (signature !== automationConfig) { automationConfig = signature; host.send(config) }
  }
  let overrideRevision = 0
  let lastOverrides = useControlStore.getState().overrides
  const stopControls = useControlStore.subscribe((state) => {
    if (state.overrides === lastOverrides) return
    lastOverrides = state.overrides
    refresh()
    host.send({ type: 'automation/overrides', values: state.overrides, revision: ++overrideRevision })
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
    stopProject()
    stopControls()
    stopStatus()
    stopFailure()
    useControlStore.setState({ playback: [] })
  }
}
