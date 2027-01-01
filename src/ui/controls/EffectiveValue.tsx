import { type ControlTarget, controlOwnerId, controlTargetKey, effectiveKeyOf, resolveControlTarget } from '@core'
import { useControlStore, useMidiStore, useProjectSelect, useProjectStore, useTouchStore, effectiveValueOf, finishTargetTouch, touchDestination, useStatusStore } from '@state'
import { formatParam } from '../shared/param-scale'
import { Icon } from '../shared/icon'
import styles from './controls.module.css'
/**
 * What the engine holds for a parameter a wire moves (a binding or a route), while a view watches its owner (`useWatchParams`): the
 * value the parameter has after the last block, for the newest sounding voice where it is a voice's (ADR-0004 "Voices and
 * visibility"). Absent where nothing is watched, for any other target, and while no voice sounds.
 */
const Modulated = ({ target }: { target: ControlTarget }) => {
  const key = effectiveKeyOf(target)
  const owner = controlOwnerId(target.owner) ?? 'master'
  const value = useStatusStore((state) => (key === null ? undefined : effectiveValueOf(state.effective, owner, key)))
  const spec = useProjectSelect(
    // Only a parameter the engine reports needs its spec: a mixer control or an expression lane has no key, and `Override` resolves it.
    (project) => { if (key === null) return null; const resolved = resolveControlTarget(project, target); return resolved.status === 'available' ? resolved.spec : null },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  if (value === undefined || spec === null) return null
  return <output data-testid="modulated-value" title="Value after the wires that move it">Modulated: {formatParam(spec, value)}</output>
}

/** Compact feedback for an active override and for a modulated parameter; the ordinary widget continues to display authored values. */
export const EffectiveValue = ({ target }: { target: ControlTarget }) => (
  <>
    <Modulated target={target} />
    <Override target={target} />
  </>
)

/** Compact feedback only for an active override. */
const Override = ({ target }: { target: ControlTarget }) => {
  const armed = useTouchStore((s) => s.armed)
  const recording = useTouchStore((s) => s.recording.includes(controlTargetKey(target)))
  const entry = useControlStore((state) => state.overrides.find((entry) => controlTargetKey(entry.target) === controlTargetKey(target)))
  const playback = useControlStore((state) => state.playback.find((entry) => controlTargetKey(entry.target) === controlTargetKey(target)))
  // What it shows of the project, so an edit elsewhere (another panel's knob) doesn't re-render it.
  const { resolved, mapping } = useProjectSelect(
    (project) => ({ resolved: resolveControlTarget(project, target), mapping: project.midiMappings?.find((m) => controlTargetKey(m.target) === controlTargetKey(target)) }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  // Whether Touch could record here right now: a boolean, so the status updates don't re-render this.
  const destination = useStatusStore((s) => armed && !!touchDestination(useProjectStore.getState().project, target, s.status))
  const feedback = useMidiStore((state) => state.feedback)
  if (resolved.status !== 'available' || !resolved.automatable) return null
  if (armed && !entry && !destination) return <output className={styles.idle} data-touch-idle aria-label="Touch unavailable: no active destination" title="Play a clip, an automation slot or the arrangement to record controls"><Icon name="record" size={8} /></output>
  if (!entry && playback) return <output title={`Base: ${formatParam(resolved.spec, resolved.baseValue)}`}>Read: {formatParam(resolved.spec, playback.value)}</output>
  if (!entry) return mapping ? <output title="Current control value">MIDI: {feedback[mapping.id]?.state ?? (mapping.pickup ? 'pickup' : 'ready')} · {formatParam(resolved.spec, resolved.baseValue)}</output> : null
  return <output data-testid="effective-value" title={`Base: ${formatParam(resolved.spec, resolved.baseValue)}`}>{recording ? 'Touch recording' : playback ? 'Override' : 'Effective'}: {formatParam(resolved.spec, entry.value)} <button aria-label={playback ? "Re-enable automation" : "Release override"} onClick={() => { finishTargetTouch(target); useControlStore.getState().release(target) }}>↩</button></output>
}
