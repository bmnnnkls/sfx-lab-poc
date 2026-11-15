import { CC_NAMES, type RoutePolarity } from '@core'
import { Icon } from '../shared/icon'
import { formatParam, fromSlider, snapToStep, toSlider } from '../shared/param-scale'
import { paramTooltip } from '../shared/tooltip/tooltip-text'
import { NumberField } from './NumberField'
import { type PropertyRow, clampToSpec, showsSlider } from './property-rows'
import { type WireRow, depthFromShown, depthUnit, shownDepth } from './route-rows'
import styles from './PropertyEditor.module.css'

const SLIDER_RESOLUTION = 1000

/** What the list of a parameter's wires can do to one of them, by its id. */
export interface WireActions {
  /** A route (`true`) or a binding (`false`). */
  onRoute(wireId: string, route: boolean): void
  /** A route's depth in units of the parameter's travel, from -1 to 1. */
  onDepth(wireId: string, depth: number): void
  /** A route's polarity, or `undefined` for its source's own. */
  onPolarity(wireId: string, polarity: RoutePolarity | undefined): void
  onRemove(wireId: string): void
}

interface ParamRowProps {
  row: PropertyRow
  canUnwire?: boolean
  onChange(value: number): void
  onCreateControl(display: 'knob' | 'slider'): void
  onUnwire(): void
  onWire: WireActions
}

const POLARITY_LABELS: Record<RoutePolarity, string> = { unipolar: 'Unipolar', bipolar: 'Bipolar' }

/** The wires into a routed parameter: each with its role, and for a route its depth in the parameter's unit and its polarity. */
const WireList = ({ row, onWire }: { row: PropertyRow; onWire: WireActions }) => {
  const { spec, wires } = row
  const unit = depthUnit(spec)
  return (
    <ul className={styles.wireList} aria-label={`Wires into ${spec.label}`}>
      {wires.map((wire: WireRow) => (
        <li key={wire.id} className={styles.wireItem} data-wire={wire.id} data-wire-role={wire.route ? 'route' : 'binding'}>
          <span className={styles.wireSource}>{wire.source}</span>
          <label className={styles.wireRole} data-tooltip="A route adds to the parameter's value. Off, the wire sets it and the parameter's own value is ignored.">
            <input
              type="checkbox"
              checked={wire.route}
              disabled={!wire.routable && !wire.route}
              aria-label={`Route from ${wire.source} into ${spec.label}`}
              onChange={(event) => onWire.onRoute(wire.id, event.target.checked)}
            />
            Route
          </label>
          {wire.route && !wire.routable ? (
            <span className={styles.wireWarning} role="note" data-tooltip="The parameters of a note graph and of a note module are set, not modulated: make this route a binding, or remove it.">
              Not applied here: no routes in this graph
            </span>
          ) : wire.route ? (
            <>
              <NumberField
                className={styles.number}
                label={`Depth of ${wire.source} on ${spec.label}`}
                value={shownDepth(spec, wire.depth)}
                onChange={(shown) => onWire.onDepth(wire.id, depthFromShown(spec, shown))}
              />
              <span className={styles.unit} data-tooltip={unit.kind === 'octaves' ? 'Octaves: the parameter moves by this much when the source reaches its end.' : 'How far the parameter moves when the source reaches its end.'}>
                {unit.label}
              </span>
              <select
                className={styles.wirePolarity}
                aria-label={`Polarity of ${wire.source} on ${spec.label}`}
                value={wire.polarity ?? ''}
                onChange={(event) => onWire.onPolarity(wire.id, event.target.value === '' ? undefined : (event.target.value as RoutePolarity))}
              >
                <option value="">{`Auto (${wire.autoPolarity ?? 'raw'})`}</option>
                {(Object.keys(POLARITY_LABELS) as RoutePolarity[]).map((polarity) => (
                  <option key={polarity} value={polarity}>
                    {POLARITY_LABELS[polarity]}
                  </option>
                ))}
              </select>
              {wire.ignoredInNotes && (
                <span className={styles.wireNote} role="note" data-tooltip="This route plays where the module is used in a sound graph, and a note graph that uses the module reads it as no wire.">
                  Ignored where this module is used in a note graph
                </span>
              )}
              {wire.pitchSource && (
                <span className={styles.wireWarning} role="note" data-tooltip="A pitch is a note number, added raw. To follow the keyboard, use the parameter's key tracking.">
                  Pitch source: added raw
                </span>
              )}
            </>
          ) : (
            <span className={styles.unit}>Sets the value</span>
          )}
          <button type="button" onClick={() => onWire.onRemove(wire.id)} aria-label={`Remove wire from ${wire.source} into ${spec.label}`} data-tooltip="Remove this wire.">
            Remove
          </button>
        </li>
      ))}
    </ul>
  )
}

/** One parameter in the property editor: its label, a field and a slider (or a choice), reset, and what drives it. */
export const ParamRow = ({ row, onChange, onCreateControl, onUnwire, onWire, canUnwire = true }: ParamRowProps) => {
  const { spec, value, drivenBy } = row
  const driven = drivenBy !== undefined
  return (
    <div className={styles.row} data-param={spec.id} data-driven={driven} data-tooltip={paramTooltip(spec, drivenBy)}>
      <span className={styles.rowLabel}>{spec.label}</span>
      {spec.options ? (
        <select aria-label={spec.label} value={Math.round(value)} disabled={driven} onChange={(event) => onChange(Number(event.target.value))}>
          {spec.options.map((option, index) => (
            <option key={option} value={index}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <div className={styles.rowControl}>
          <NumberField className={styles.number} label={`${spec.label} value`} value={value} disabled={driven} onChange={(next) => onChange(clampToSpec(spec, next))} />
          {spec.unit && !spec.format && <span className={styles.unit}>{spec.unit}</span>}
          {spec.format === 'midiNote' && <span className={styles.unit}>{formatParam(spec, value)}</span>}
          {spec.format === 'midiCC' && CC_NAMES[Math.round(value)] && <span className={styles.unit}>{CC_NAMES[Math.round(value)]}</span>}
          {showsSlider(spec) && (
            <input
              type="range"
              className={styles.slider}
              aria-label={spec.label}
              min={0}
              max={SLIDER_RESOLUTION}
              disabled={driven}
              value={Math.round(Math.min(1, Math.max(0, toSlider(spec, Math.min(spec.max, Math.max(spec.min, value))))) * SLIDER_RESOLUTION)}
              onChange={(event) => onChange(clampToSpec(spec, snapToStep(spec, fromSlider(spec, Number(event.target.value) / SLIDER_RESOLUTION))))}
            />
          )}
        </div>
      )}
      <div className={styles.rowActions}>
        {driven ? (
          <>
            <span className={styles.drivenBy}>Driven by {drivenBy}</span>
            {canUnwire && <button type="button" onClick={onUnwire} aria-label={`Unwire ${spec.label}`} data-tooltip="Remove the wire; the parameter uses its own value again.">
              Unwire
            </button>}
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={value === row.resetTo}
              onClick={() => onChange(row.resetTo)}
              aria-label={`Reset ${spec.label}`}
              data-tooltip="Back to the default value."
            >
              <Icon name="reset" size={14} />
            </button>
            {row.hasSocket && (
              <>
                <button type="button" onClick={() => onCreateControl('knob')} aria-label={`Create knob for ${spec.label}`} data-tooltip="Add a knob wired to this parameter.">
                  Knob
                </button>
                <button type="button" onClick={() => onCreateControl('slider')} aria-label={`Create slider for ${spec.label}`} data-tooltip="Add a slider wired to this parameter.">
                  Slider
                </button>
              </>
            )}
          </>
        )}
      </div>
      {row.wires.length > 0 && <WireList row={row} onWire={onWire} />}
    </div>
  )
}
