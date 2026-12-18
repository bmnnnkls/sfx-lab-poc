import { type InstrumentTrack, GLIDE_MODES, GLIDE_UNITS, VOICE_MODES, VOICE_PRIORITIES, type VoiceSettings } from '@core'
import { useProjectStore } from '@state'
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { NumberField } from './NumberField'
import { type TrackTuningValue, VOICE_LIMITS, capNote, tuningChoiceOf, tuningValueOf, voiceCap } from './voices-model'
import styles from './VoicesPopover.module.css'

const MODE_LABELS: Record<VoiceSettings['mode'], string> = { poly: 'Poly', mono: 'Mono', legato: 'Legato' }
const PRIORITY_LABELS: Record<VoiceSettings['priority'], string> = { last: 'Last note', low: 'Lowest note', high: 'Highest note' }
const GLIDE_LABELS: Record<VoiceSettings['glide']['mode'], string> = { off: 'Off', always: 'Always', legato: 'Legato only' }
const UNIT_LABELS: Record<VoiceSettings['glide']['unit'], string> = { seconds: 'Seconds', perOctave: 'Per octave' }

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className={styles.field} data-tooltip={hint}>
    <span>{label}</span>
    {children}
  </label>
)

interface NumberProps {
  label: string
  value: number
  min: number
  max: number
  disabled?: boolean
  onCommit(value: number): void
}

/** A number typed in and held to its range when it is left or Enter is pressed, so a half-typed count does not rebuild the voices. */
const Num = ({ label, value, min, max, disabled, onCommit }: NumberProps) => (
  <NumberField className={styles.number} label={label} value={value} disabled={disabled} onRelease onChange={(next) => onCommit(Math.min(max, Math.max(min, next)))} />
)

/**
 * *Voices* in the patch editor's toolbar: how an instrument track plays its notes (ADR-0007 rule 1), and the tuning it plays them in.
 * Every change goes through the store, which sanitizes it (the count is lowered when lanes times count would pass the cap), and the
 * fields show what came back.
 */
export const VoicesPopover = ({ track }: { track: InstrumentTrack }) => {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const setVoices = useProjectStore((state) => state.setTrackVoices)
  const setTuning = useProjectStore((state) => state.setTrackTuning)
  const tunings = useProjectStore((state) => state.project.tunings) ?? []
  const voices = track.voices
  const change = (next: VoiceSettings) => setVoices(track.id, next)

  // Whether the focus goes back to the button once the popover has gone: after Escape, not after a click elsewhere.
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (open || !restoreFocus.current) return
    restoreFocus.current = false
    button.current?.focus()
  }, [open])
  const close = (withFocus: boolean) => {
    restoreFocus.current = withFocus
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || panel.current?.contains(event.target) || button.current?.contains(event.target)) return
      // A number typed and not yet committed is committed by leaving its field, as everywhere: the field goes before the panel does.
      if (document.activeElement instanceof HTMLElement && panel.current?.contains(document.activeElement)) document.activeElement.blur()
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  // Escape closes it from the popover or its button only, and does not reach for other views' Escape. Closing removes the fields, and
  // a field that goes away commits nothing (only leaving it by blur does), so the same press drops what was typed whether or not the
  // field's own Escape gets to run; the focus returns to the button once the popover is gone.
  const onEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && open) close(true)
  }

  const single = voices.mode !== 'poly'
  const tuning = tuningValueOf(track)
  const missing = track.tuning?.kind === 'scala' && !tunings.some((file) => file.id === (track.tuning as { tuningId: string }).tuningId)

  return (
    <div className={styles.host}>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-tooltip="How this instrument plays its notes: voices, mode, glide, unison and tuning."
        onKeyDown={onEscape}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        Voices · {voices.count}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label="Voices"
          className={styles.panel}
          onKeyDownCapture={onEscape}
        >
          <div className={styles.column}>
            <fieldset className={styles.group}>
              <legend>Notes</legend>
              <Field label="Count" hint="How many notes sound at once. Four more voices are kept spare for steals.">
                <Num label="Voice count" value={voices.count} {...VOICE_LIMITS.count} onCommit={(count) => change({ ...voices, count: Math.round(count) })} />
              </Field>
              <Field label="Mode" hint="Poly plays every note; mono plays one and restarts its envelopes; legato plays one and keeps them going.">
                <select aria-label="Voice mode" value={voices.mode} onChange={(event) => change({ ...voices, mode: VOICE_MODES.find((mode) => mode === event.target.value) ?? voices.mode })}>
                  {VOICE_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Priority" hint="Which held note sounds in mono and legato.">
                <select
                  aria-label="Voice priority"
                  value={voices.priority}
                  disabled={!single}
                  onChange={(event) => change({ ...voices, priority: VOICE_PRIORITIES.find((priority) => priority === event.target.value) ?? voices.priority })}
                >
                  {VOICE_PRIORITIES.map((priority) => (
                    <option key={priority} value={priority}>
                      {PRIORITY_LABELS[priority]}
                    </option>
                  ))}
                </select>
              </Field>
            </fieldset>

            <fieldset className={styles.group}>
              <legend>Glide</legend>
              <Field label="Glide" hint="The pitch slides from the last note to the next.">
                <select
                  aria-label="Glide mode"
                  value={voices.glide.mode}
                  onChange={(event) => change({ ...voices, glide: { ...voices.glide, mode: GLIDE_MODES.find((mode) => mode === event.target.value) ?? voices.glide.mode } })}
                >
                  {GLIDE_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {GLIDE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Time (s)">
                <Num label="Glide time" value={voices.glide.time} disabled={voices.glide.mode === 'off'} {...VOICE_LIMITS.glideTime} onCommit={(time) => change({ ...voices, glide: { ...voices.glide, time } })} />
              </Field>
              <Field label="Unit">
                <select
                  aria-label="Glide unit"
                  value={voices.glide.unit}
                  disabled={voices.glide.mode === 'off'}
                  onChange={(event) => change({ ...voices, glide: { ...voices.glide, unit: GLIDE_UNITS.find((unit) => unit === event.target.value) ?? voices.glide.unit } })}
                >
                  {GLIDE_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {UNIT_LABELS[unit]}
                    </option>
                  ))}
                </select>
              </Field>
            </fieldset>

          </div>
          <div className={styles.column}>
            <fieldset className={styles.group}>
              <legend>Unison</legend>
              <Field label="Lanes" hint="Copies of the voice stage per note, detuned and spread across the stereo field.">
                <Num label="Unison lanes" value={voices.unison.lanes} {...VOICE_LIMITS.lanes} onCommit={(lanes) => change({ ...voices, unison: { ...voices.unison, lanes: Math.round(lanes) } })} />
              </Field>
              <output className={styles.cap} data-testid="voices-cap" data-cap={voiceCap(voices.unison.lanes)}>
                {capNote(voices)}
              </output>
              <Field label="Detune (ct)">
                <Num label="Unison detune" value={voices.unison.detune} disabled={voices.unison.lanes === 1} {...VOICE_LIMITS.detune} onCommit={(detune) => change({ ...voices, unison: { ...voices.unison, detune } })} />
              </Field>
              <Field label="Spread (0 to 1)">
                <Num label="Unison spread" value={voices.unison.spread} disabled={voices.unison.lanes === 1} min={0} max={1} onCommit={(spread) => change({ ...voices, unison: { ...voices.unison, spread } })} />
              </Field>
              <Field label="Blend (0 to 1)" hint="The level of the outer lanes against the centre one.">
                <Num label="Unison blend" value={voices.unison.blend} disabled={voices.unison.lanes === 1} min={0} max={1} onCommit={(blend) => change({ ...voices, unison: { ...voices.unison, blend } })} />
              </Field>
            </fieldset>

            <fieldset className={styles.group}>
              <legend>Tuning</legend>
              <Field label="Tuning" hint="What a key sounds like on this track. Follow the project's, plain 12-TET (a drum kit), or one of the project's tuning files.">
                <select
                  aria-label="Track tuning"
                  value={tuning}
                  onChange={(event) => setTuning(track.id, tuningChoiceOf(event.target.value as TrackTuningValue))}
                >
                  <option value="follow">Follow project</option>
                  <option value="12tet">12-TET, {track.tuning?.kind === '12tet' ? track.tuning.a4 : 440} Hz</option>
                  {missing && <option value={tuning}>(missing file: follows project)</option>}
                  {tunings.map((file) => (
                    <option key={file.id} value={`file:${file.id}`}>
                      {file.name}
                    </option>
                  ))}
                </select>
              </Field>
            </fieldset>
          </div>
        </div>
      )}
    </div>
  )
}
