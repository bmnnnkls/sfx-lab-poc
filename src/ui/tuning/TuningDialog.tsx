import { DEFAULT_A4, MAX_A4, MIN_A4 } from '@core'
import { useProjectStore } from '@state'
import { useEffect, useRef, useState } from 'react'
import { NumberField } from '../patcher/NumberField'
import { type ChosenFile, clampA4, pairTuningFiles } from './tuning-model'
import styles from './TuningDialog.module.css'

/**
 * *Project tuning…*: what the project's keys sound like (ADR-0003 "Pitch"): 12-TET at a reference pitch for A4, or one of the Scala
 * files the project holds. A file is imported from a `.scl` (and its `.kbm`); one that is not a tuning is refused with the message
 * that names the line. A track can choose its own in its *Voices* popover.
 */
export const TuningDialog = ({ onClose }: { onClose: () => void }) => {
  const choice = useProjectStore((state) => state.project.tuning)
  const files = useProjectStore((state) => state.project.tunings) ?? []
  const setTuning = useProjectStore((state) => state.setProjectTuning)
  const importTuning = useProjectStore((state) => state.importTuning)
  const removeTuning = useProjectStore((state) => state.removeTuning)
  const [problem, setProblem] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  const a4 = choice?.kind === '12tet' ? choice.a4 : DEFAULT_A4
  const value = choice?.kind === 'scala' && files.some((file) => file.id === choice.tuningId) ? `file:${choice.tuningId}` : '12tet'

  const choose = async (list: FileList | null) => {
    if (!list || list.length === 0) return
    const read = await Promise.all([...list].map(async (file): Promise<ChosenFile> => ({ name: file.name, text: await file.text() })))
    const chosen = pairTuningFiles(read)
    if (typeof chosen === 'string') return setProblem(chosen)
    const result = importTuning(chosen.name, chosen.scl, chosen.kbm)
    if (!result.ok) return setProblem(`${chosen.name}: ${result.error}`)
    setProblem(null)
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-label="Project tuning" onCancel={(event) => { event.preventDefault(); onClose() }}>
      <div className={styles.form}>
        <h2>Project tuning</h2>

        <fieldset className={styles.group}>
          <legend>Keys sound as</legend>
          <label className={styles.row}>
            <span>Tuning</span>
            <select
              aria-label="Project tuning"
              value={value}
              onChange={(event) => setTuning(event.target.value === '12tet' ? { kind: '12tet', a4 } : { kind: 'scala', tuningId: event.target.value.slice('file:'.length) })}
            >
              <option value="12tet">12-TET</option>
              {files.map((file) => (
                <option key={file.id} value={`file:${file.id}`}>
                  {file.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.row}>
            <span>A4 (Hz)</span>
            <NumberField
              className={styles.number}
              label="Reference pitch"
              value={a4}
              disabled={value !== '12tet'}
              onRelease
              onChange={(next) => setTuning({ kind: '12tet', a4: clampA4(next) })}
            />
          </label>
          <p className={styles.hint}>The reference is {MIN_A4} to {MAX_A4} Hz (440 is the usual). A track can choose its own tuning in its Voices menu.</p>
        </fieldset>

        <fieldset className={styles.group}>
          <legend>Tuning files</legend>
          {files.length === 0 && <p className={styles.hint}>No files yet. Import a Scala scale (.scl), with its keyboard mapping (.kbm) if it has one.</p>}
          <ul className={styles.files} aria-label="Tuning files">
            {files.map((file) => (
              <li key={file.id} data-testid="tuning-file">
                <span>{file.name}{file.kbm !== undefined ? ' (with mapping)' : ''}</span>
                <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeTuning(file.id)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <label className={styles.import}>
            <span>Import</span>
            <input
              type="file"
              aria-label="Import tuning files"
              accept=".scl,.kbm"
              multiple
              onChange={(event) => {
                const input = event.target
                void choose(input.files).finally(() => { input.value = '' })
              }}
            />
          </label>
          <p className={styles.problem} role="alert">{problem}</p>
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
