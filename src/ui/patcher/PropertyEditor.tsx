import {
  delayTiming,
  controlTargetKey,
  resolveParams,
  type ControlOwner,
  type ControlDomain,
  controlTargetForGraphParam,
  resolveControlTarget,
  resolveSampleTarget,
  editSampleBinding,
  type SampleTarget,
  ACTIVE_PARAM,
  CONTROL_DISPLAYS,
  CONTROL_SIZES,
  type ControlSize,
  type ControlDisplay,
  MAX_NODE_NAME,
  MAX_UNIT,
  type ModuleLibrary,
  type NodeDomain,
  type Patch,
  type PatchNode,
  type RoutePolarity,
  describeNode,
  defaultPanelSize,
  disconnect,
  nodeTitles,
  panelItems,
  resizePanelControl,
  setPanelShow,
  type NodePower,
  nodePower,
  setNodePower,
  setNodeLocked,
  setNodeDisplay,
  setNodeName,
  setNodeParam,
  setNodeSample,
  setNodeChannels,
  setNodeTrack,
  setNodeTuning,
  setNodeUnit,
  setRoutePolarity,
  setWireRole,
  withRouteDepth,
} from '@core'
import { useProjectStore, useControlStore, editPresetProject } from '@state'
import { useControlGesture } from '../controls/use-control-gesture'
import { EffectiveValue } from '../controls/EffectiveValue'
import { useMemo } from 'react'
import { ParamRow } from './ParamRow'
import { SamplePicker } from './SamplePicker'
import { TuningPicker } from './TuningPicker'
import { TextField } from './TextField'
import { TrackPicker } from './TrackPicker'
import { drivenParams } from './visible-shape'
import { rowsOf, withControlTarget } from './property-rows'
import { wireRowsOf } from './route-rows'
import styles from './PropertyEditor.module.css'

type Edit = (change: (patch: Patch, modules: ModuleLibrary) => Patch, mergeKey?: string) => void

interface PropertyEditorProps {
  controlOwner?: ControlOwner
  controlDomain?: ControlDomain
  patch: Patch
  modules: ModuleLibrary
  selected: ReadonlySet<string>
  /** Names the graph being edited, so a drag of one slider merges into one undo step. */
  scope: string
  /** What kind of graph `patch` is, so a wire is not offered a route where it takes none (a note graph's parameters are set, and so are a note-domain module's, `wiringDomain`). Absent: not a note graph. */
  domain?: NodeDomain
  /** `patch` is the inside of a module of controls and math only: its routes play where it is used in a sound graph, and a note graph that uses it reads them as no wire, which their rows say (`routesIgnoredInNotes`). */
  routesIgnoredInNotes?: boolean
  /** The track whose graph this is (for the track picker). */
  ownerTrackId: string
  edit: Edit
  onCreateControl(nodeId: string, paramId: string, display: 'knob' | 'slider'): void
  onUnwire(nodeId: string, paramId: string): void
}

const DISPLAY_LABELS: Record<ControlDisplay, string> = { knob: 'Knob', slider: 'Slider', 'slider-horizontal': 'Slider, horizontal' }

/** The Channels select's value for auto (no override). */
const AUTO_CHANNELS = 'auto'

/** The counts the Channels select offers: 1 and 2 (ADR-0006 rule 5: only mono and stereo until spatial nodes), and a node's own count from a file when it is another. */
const channelChoices = (channels: number | undefined): number[] => (channels === undefined || channels <= 2 ? [1, 2] : [1, 2, channels])

/**
 * The settings of the selected node: its name, its switches and pickers, and one row per parameter. The cards carry
 * none of this, so the editor is where a value is set; a parameter with a wire into its socket shows by what it is driven.
 */
export const PropertyEditor = ({ patch, modules, selected, scope, domain, routesIgnoredInNotes, ownerTrackId, edit, onCreateControl, onUnwire, controlOwner, controlDomain }: PropertyEditorProps) => {
  const chosen = patch.nodes.filter((node) => selected.has(node.id))
  return (
    <aside className={styles.properties} aria-label="Properties" data-testid="properties">
      {chosen.length === 0 ? (
        <p className={styles.hint}>Select a node to see and change its settings.</p>
      ) : chosen.length > 1 ? (
        <p className={styles.hint}>{chosen.length} nodes selected. Select one to change its settings.</p>
      ) : (
        <NodeProperties
          key={chosen[0]!.id}
          node={chosen[0]!}
          controlOwner={controlOwner}
          controlDomain={controlDomain}
          patch={patch}
          modules={modules}
          scope={scope}
          domain={domain}
          routesIgnoredInNotes={routesIgnoredInNotes}
          ownerTrackId={ownerTrackId}
          edit={edit}
          onCreateControl={onCreateControl}
          onUnwire={onUnwire}
        />
      )}
    </aside>
  )
}

interface NodePropertiesProps extends Omit<PropertyEditorProps, 'selected'> {
  node: PatchNode
}

const NodeProperties = ({ node, patch, modules, scope, domain, routesIgnoredInNotes = false, ownerTrackId, edit, onCreateControl, onUnwire, controlOwner, controlDomain }: NodePropertiesProps) => {
  const project = useProjectStore((state) => state.project)
  const overrides = useControlStore(s => s.overrides)
  const playback = useControlStore(s => s.playback)
  const gesture = useControlGesture()
  const targetFor = (param: string) => controlOwner && controlDomain ? controlTargetForGraphParam(project, controlOwner, controlDomain, node.id, param) : undefined
  const sampleTarget: SampleTarget | undefined = controlOwner && controlDomain ? { kind: 'graph', owner: controlOwner, domain: controlDomain, path: [], nodeId: node.id, nodeType: node.type } : undefined
  const sampleChoice = sampleTarget && resolveSampleTarget(project, sampleTarget)
  const shape = describeNode(node, modules)
  const titles = useMemo(() => nodeTitles(patch, modules), [patch, modules])
  // What the node would be called without a name of its own: the hint in an empty name field.
  const defaultTitle = useMemo(() => {
    const { name: _name, ...unnamed } = node
    return nodeTitles({ ...patch, nodes: patch.nodes.map((candidate) => (candidate.id === node.id ? unnamed : candidate)) }, modules).get(node.id) ?? ''
  }, [patch, modules, node])
  if (!shape) return null

  const driven = drivenParams(node.id, shape, patch, (id) => titles.get(id) ?? '')
  const rows = rowsOf(node, shape, driven, wireRowsOf(node.id, shape, patch, modules, domain, (id) => titles.get(id) ?? '', routesIgnoredInNotes))
  const timingValues = { ...resolveParams(patch, node.id).values }
  for (const paramId of ['time', 'sync', 'division']) {
    const target = targetFor(paramId)
    if (!target) continue
    const resolved = resolveControlTarget(project, target)
    const entry = [...overrides, ...playback].find(e => controlTargetKey(e.target) === controlTargetKey(target))
    if (resolved.status === 'available') timingValues[paramId] = resolved.reason?.startsWith('Driven') ? timingValues[paramId]! : entry?.value ?? resolved.baseValue
  }
  const timing = ['delay', 'pingPong'].includes(node.type) ? delayTiming(timingValues, project) : undefined
  const set = (paramId: string, value: number) => {
    const target = targetFor(paramId)
    if (target) gesture.change([{ target, value }])
    else edit((current) => setNodeParam(current, node.id, paramId, value), `param:${scope}:${node.id}:${paramId}`)
  }

  // A route's depth is a value (a command, no rebuild) and one drag of the field is one undo step; its role and polarity are structure.
  const wireActions = {
    onRoute: (wireId: string, route: boolean) => edit((current, library) => setWireRole(current, wireId, route ? 'route' : 'binding', { modules: library, domain })),
    onDepth: (wireId: string, depth: number) => edit((current) => withRouteDepth(current, wireId, depth), `depth:${scope}:${wireId}`),
    onPolarity: (wireId: string, polarity: RoutePolarity | undefined) => edit((current) => setRoutePolarity(current, wireId, polarity)),
    onRemove: (wireId: string) => edit((current) => disconnect(current, wireId)),
  }

  return (
    <div {...gesture.events} className={styles.node}>
      <div className={styles.heading}>
        <span className={styles.kind}>{shape.label}</span>
        <label className={styles.field}>
          <span>Name</span>
          <TextField
            label="Name"
            value={node.name ?? ''}
            placeholder={defaultTitle}
            maxLength={MAX_NODE_NAME}
            onCommit={(text) => edit((current) => setNodeName(current, node.id, text))}
          />
        </label>
      </div>

      <div className={styles.switches}>
        {shape.hasChannelOverride && (
          <label data-tooltip="How many channels the node runs at. Auto: as many as reach it. 1 downmixes a wider signal; 2 runs a copy per channel, a mono signal heard in both.">
            Channels
            <select
              aria-label="Channels"
              value={node.channels === undefined ? AUTO_CHANNELS : String(node.channels)}
              onChange={(event) => edit((current, library) => setNodeChannels(current, node.id, event.target.value === AUTO_CHANNELS ? undefined : Number(event.target.value), library))}
            >
              <option value={AUTO_CHANNELS}>Auto</option>
              {channelChoices(node.channels).map((count) => (
                <option key={count} value={String(count)}>
                  {count}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* The switch until the header's power control (I4b step 9): on, off, and bypass where the node has pairs (ADR-0008 rule 2). */}
        {shape.params.some((spec) => spec.id === ACTIVE_PARAM) && (
          <label data-tooltip="On, off, or bypassed: off, the part stops and is silent; bypassed, it passes its input on.">
            Power
            <select aria-label="Power" value={nodePower(node)} onChange={(event) => edit((current) => setNodePower(current, node.id, event.target.value as NodePower))}>
              <option value="on">On</option>
              <option value="off">Off</option>
              {(shape.bypassable || nodePower(node) === 'bypass') && <option value="bypass">Bypass</option>}
            </select>
          </label>
        )}
        <label data-tooltip="Randomize and Mutate leave this node's settings as they are.">
          <input type="checkbox" checked={node.locked === true} onChange={(event) => edit((current) => setNodeLocked(current, node.id, event.target.checked))} />
          Keep when randomizing
        </label>
      </div>

      {shape.usesSample && <SamplePicker sampleId={sampleChoice?.status === 'available' ? sampleChoice.sampleId ?? undefined : node.sampleId} onChange={(sampleId) => sampleTarget ? editPresetProject(p => editSampleBinding(p, { target: sampleTarget, sampleId })) : edit((current) => setNodeSample(current, node.id, sampleId))} />}
      {shape.usesTuning && <TuningPicker tuningId={node.tuningId} onChange={(tuningId) => edit((current) => setNodeTuning(current, node.id, tuningId))} />}
      {shape.usesTrack && (
        <TrackPicker pick={shape.usesTrack} ownerTrackId={ownerTrackId} trackId={node.trackId} onChange={(trackId) => edit((current) => setNodeTrack(current, node.id, trackId))} />
      )}

      {shape.panelKind === 'value' && (
        <div className={styles.group}>
          <label className={styles.field}>
            <span>Unit</span>
            <TextField label="Unit" value={node.unit ?? ''} maxLength={MAX_UNIT} placeholder="none" onCommit={(text) => edit((current) => setNodeUnit(current, node.id, 'unit', text))} />
          </label>
          <label className={styles.field}>
            <span>Display</span>
            <select
              aria-label="Display"
              value={node.display ?? 'knob'}
              onChange={(event) => edit((current) => setNodeDisplay(current, node.id, event.target.value as ControlDisplay))}
            >
              {CONTROL_DISPLAYS.map((display) => (
                <option key={display} value={display}>
                  {DISPLAY_LABELS[display]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {shape.panelKind === 'xy' && (
        <div className={styles.group}>
          {(['unit', 'unitY'] as const).map((field) => (
            <label key={field} className={styles.field}>
              <span>{field === 'unit' ? 'X unit' : 'Y unit'}</span>
              <TextField
                label={field === 'unit' ? 'X unit' : 'Y unit'}
                value={node[field] ?? ''}
                maxLength={MAX_UNIT}
                placeholder="none"
                onCommit={(text) => edit((current) => setNodeUnit(current, node.id, field, text))}
              />
            </label>
          ))}
        </div>
      )}

      {shape.panelKind !== undefined && <PanelSettings node={node} modules={modules} edit={edit} />}

      {timing && <output aria-label="Delay timing" className={styles.hint}>
        {timing.label} · {timing.seconds.toFixed(3)} s at {project.tempo} BPM
        {timing.capped && ` — Requested ${timing.requested.toFixed(3)} s exceeds capacity; capped at 8 s`}
        {driven.has('time') && ' · Time wire: preview uses its current static value'}
      </output>}
      <div className={styles.params}>
        {rows.length === 0 && <p className={styles.hint}>Nothing to set on this node.</p>}
        {rows.map((row) => {
          const target = targetFor(row.spec.id)
          const display = withControlTarget(row, target && resolveControlTarget(project, target))
          return <div key={row.spec.id}>
            <ParamRow
              row={display}
              canUnwire={node.type !== 'module' || row.drivenBy !== undefined}
              onChange={(value) => set(row.spec.id, value)}
              onCreateControl={(display) => onCreateControl(node.id, row.spec.id, display)}
              onUnwire={() => onUnwire(node.id, row.spec.id)}
              onWire={wireActions}
            />
            {target && <EffectiveValue target={target} />}
          </div>
        })}
      </div>
    </div>
  )
}

/** Where a control sits on the front panel: whether it shows, and how big. (Its place in the order is set on the panel.) */
const PanelSettings = ({ node, modules, edit }: { node: PatchNode; modules: ModuleLibrary; edit: Edit }) => {
  const item = panelItems({ nodes: [node], connections: [] }, modules)[0]
  if (!item) return null
  return (
    <div className={styles.group}>
      <label className={styles.switches} data-tooltip="Show this control on the front panel. It keeps working in the graph either way.">
        <input
          type="checkbox"
          checked={item.shown}
          onChange={(event) => edit((current, library) => setPanelShow(current, library, node.id, event.target.checked))}
        />
        Show on panel
      </label>
      <label className={styles.field}>
        <span>Size</span>
        <select
          aria-label="Panel size"
          value={item.size}
          onChange={(event) => edit((current, library) => resizePanelControl(current, library, node.id, event.target.value as ControlSize))}
        >
          {CONTROL_SIZES.map((size) => (
            <option key={size} value={size}>
              {size === defaultPanelSize(item.kind) ? `${size} (default)` : size}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
