import { useProjectStore } from '@state'
import styles from './Patcher.module.css'

interface TuningPickerProps {
  tuningId: string | undefined
  onChange(tuningId: string | null): void
}

/**
 * Chooses which of the project's tuning files a Tuning node maps through (ADR-0003 "Pitch"). Files are imported in the Project's
 * tuning dialog; with none chosen the node is 12-TET at 440 Hz.
 */
export const TuningPicker = ({ tuningId, onChange }: TuningPickerProps) => {
  const tunings = useProjectStore((state) => state.project.tunings) ?? []
  const missing = tuningId !== undefined && !tunings.some((file) => file.id === tuningId)

  return (
    <div className={styles.trackPicker}>
      <select value={tuningId ?? ''} aria-label="Tuning file" onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{tunings.length === 0 ? '(12-TET, 440 Hz: no tuning files yet)' : '(12-TET, 440 Hz)'}</option>
        {/* Keep showing a choice whose file has left the project: the node plays 12-TET until another is picked. */}
        {missing && <option value={tuningId}>(missing file: 12-TET)</option>}
        {tunings.map((file) => (
          <option key={file.id} value={file.id}>
            {file.name}
          </option>
        ))}
      </select>
    </div>
  )
}
