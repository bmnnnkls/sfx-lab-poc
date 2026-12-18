import { useRef, useState } from 'react'
import { parseNumber } from './property-rows'

interface NumberFieldProps {
  value: number
  label: string
  disabled?: boolean
  /** Called with every value the text parses to, as it is typed; with `onRelease`, once, when the field is left or Enter pressed. */
  onChange(value: number): void
  /** Commit when the field is left (or Enter pressed), not as it is typed: for a `structural` parameter, whose change rebuilds the graph. */
  onRelease?: boolean
  className?: string
}

/** What a stored number looks like in a field: six significant digits, no trailing zeros. */
const written = (value: number): string => String(Number(value.toPrecision(6)))

/**
 * A text field for a number. Half-typed text ("-", "0.") is kept as typed and not committed; every complete number is,
 * as it is typed, so the sound follows (with `onRelease`, only the number in the field when it is left or Enter pressed).
 * Leaving the field (or Escape) puts back the stored value in its plain form; Escape commits nothing.
 */
export const NumberField = ({ value, label, disabled, onChange, onRelease = false, className }: NumberFieldProps) => {
  const [draft, setDraft] = useState<string | null>(null)
  /** The text typed since the field was entered, read on leaving it (`onRelease`); null after Escape. */
  const typed = useRef<string | null>(null)
  return (
    <input
      type="text"
      inputMode="decimal"
      className={className}
      aria-label={label}
      disabled={disabled}
      value={draft ?? written(value)}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => {
        setDraft(event.target.value)
        typed.current = event.target.value
        const parsed = parseNumber(event.target.value)
        if (parsed !== undefined && !onRelease) onChange(parsed)
      }}
      onBlur={() => {
        const parsed = onRelease && typed.current !== null ? parseNumber(typed.current) : undefined
        typed.current = null
        setDraft(null)
        if (parsed !== undefined) onChange(parsed)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        else if (event.key === 'Escape') {
          typed.current = null
          setDraft(null)
          event.currentTarget.blur()
        }
        event.stopPropagation()
      }}
    />
  )
}
