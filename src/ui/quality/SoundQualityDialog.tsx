import { qualityOf } from '@core'
import { useProjectStore } from '@state'
import { useEffect, useRef } from 'react'
import { QUALITY_CHOICES, draftNote, pickedQuality } from './quality-model'
import styles from './SoundQualityDialog.module.css'

/**
 * *Sound quality…* (ADR-0011 rule 3): how finely the oscillators and filters are computed, for the whole project. One undo step; the
 * export plays at the same setting unless *Export at high quality* is ticked there.
 */
export const SoundQualityDialog = ({ onClose }: { onClose: () => void }) => {
  const quality = useProjectStore((state) => qualityOf(state.project))
  const setQuality = useProjectStore((state) => state.setProjectQuality)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  const picked = pickedQuality(quality)
  const note = draftNote(quality)

  return (
    <dialog ref={dialog} className={styles.dialog} aria-label="Sound quality" onCancel={(event) => { event.preventDefault(); onClose() }}>
      <div className={styles.form}>
        <h2>Sound quality</h2>

        <fieldset className={styles.group}>
          <legend>This project plays at</legend>
          {QUALITY_CHOICES.map((choice) => (
            <label key={choice.quality} className={styles.choice}>
              <input type="radio" name="sound-quality" aria-label={choice.title} checked={picked === choice.quality} onChange={() => setQuality(choice.quality)} />
              <span className={styles.title}>{choice.title}</span>
              <span className={styles.cost}>{choice.cost}</span>
            </label>
          ))}
          {note !== null && <p className={styles.hint} role="status">{note}</p>}
          <p className={styles.hint}>Changing it while the music plays restarts the oscillators and filters, with a short dip in the sound.</p>
        </fieldset>

        <div className={styles.buttons}>
          <button type="button" className={styles.primary} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  )
}
