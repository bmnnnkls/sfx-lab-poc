import {
  type BusGroup,
  type ControlOwner,
  type EndLayout,
  controlTargetForGraphParam,
  type ModuleLibrary,
  type NodeDomain,
  type Patch,
  type PortRef,
  type PatchTarget,
  type Track,
  type TrackGraph,
  addNode,
  boundParams,
  containsModule,
  createControlFor,
  createModuleUse,
  createNode,
  describeNode,
  disconnect,
  drawWire,
  endLayoutOf,
  moduleDomain,
  moveNode,
  setNodeParam,
  exampleModules,
  graphEnds,
  wireWidths,
  findExampleModule,
  randomizeParams,
  canPin,
  isPinned,
  routesIgnoredInNotes,
  sourceMeaning,
  wiringDomain,
} from '@core'
import { type Subject, canvasKey, flatUseId, graphKey, livePath, runAction, useGraphViewStore, useProjectSelect, useProjectStore, useWatchParams } from '@state'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useControlGesture } from '../controls/use-control-gesture'
import { PanelView } from '../panel/PanelView'
import { Icon } from '../shared/icon'
import { type MenuEntry, useActionContext } from '../shared/menu'
import { useStoredState } from '../shared/use-stored-state'
import { ModuleBar } from './ModuleBar'
import { ModuleInterface } from './ModuleInterface'
import { type Catalog, buildCatalog } from './node-catalog'
import { PatchCanvas, type PatchCanvasHandle } from './PatchCanvas'
import { QuickAdd } from './QuickAdd'
import { NODE_WIDTH, type Point } from './geometry'
import { paletteFor } from './palette'
import { RandomizeBar } from './RandomizeBar'
import { VoicesPopover } from './VoicesPopover'
import { PropertyEditor } from './PropertyEditor'
import { wireKey } from './wire-key'
import { centredOn, freeSpot } from './placement'
import { targetInput } from './wire-drop'
import styles from './Patcher.module.css'

type PatchEdit = (patch: Patch, modules: ModuleLibrary) => Patch

const SUFFIX: Record<TrackGraph, string> = { patch: '', fx: ' effects', notes: ' notes' }

const graphOf = (track: Track, graph: TrackGraph): Patch =>
  graph === 'fx' || track.kind !== 'instrument' ? track.fx : graph === 'notes' ? track.noteGraph : track.patch

/**
 * The layouts the Layout select lists (ADR-0006 rule 5): mono and stereo can be chosen; the others are in the engine's tables but
 * no graph runs at them yet, so they show, disabled, as "later".
 */
const LAYOUT_OPTIONS: readonly { value: string; label: string; later?: true }[] = [
  { value: 'mono', label: 'Mono' },
  { value: 'stereo', label: 'Stereo' },
  { value: 'quad', label: 'Quad', later: true },
  { value: '5.1', label: '5.1', later: true },
  { value: '7.1', label: '7.1', later: true },
  { value: '7.1.4', label: '7.1.4', later: true },
]

const isEndLayout = (value: string): value is EndLayout => value === 'mono' || value === 'stereo'

const isFlag = (value: unknown): value is boolean => typeof value === 'boolean'

const TOP_LEVEL: readonly string[] = []

type View = 'graph' | 'panel'
const isView = (value: unknown): value is View => value === 'graph' || value === 'panel'

interface GraphEditorProps {
  /** The track whose graph is edited, a group with a bus (its bus's graph), or `master` for the master bus's. */
  owner: Track | 'master' | BusGroup
  /**
   * `patch`: the instrument's sound patch. `fx`: the track's insert graph (any track). `notes`: the note graph
   * between the clips and the instrument.
   */
  graph: TrackGraph
  /** Shown beside the canvas (the notes tab puts its preview here). */
  aside?: ReactNode
}

/**
 * Node editor for one track's sound patch or note graph, or (one level at a time) the inside of a module it uses.
 * Both kinds of graph share everything: selecting, wiring, grouping into modules, editing modules in place.
 */
export const GraphEditor = ({ owner, graph, aside }: GraphEditorProps) => {
  const gesture = useControlGesture()
  const track = owner === 'master' || !('kind' in owner) ? undefined : owner
  const group = owner !== 'master' && !('kind' in owner) ? owner : undefined
  const masterFx = useProjectStore((state) => state.project.master.fx)
  // The id the owner has in the project and the engine; the master's graphs go by `master`.
  const ownerId = track?.id ?? group?.id ?? 'master'
  const controlOwner: ControlOwner = track ? { kind: 'track', trackId: track.id } : group ? { kind: 'group', groupId: group.id } : { kind: 'master' }
  const ownerTarget: PatchTarget = track ? { trackId: track.id, graph } : group ? { groupId: group.id } : { master: true }
  const domain = graph === 'notes' ? 'notes' : 'audio'
  // The engine reports this owner's modulated parameters while the editor is open (the note graph has no routes).
  useWatchParams(graph === 'notes' ? null : ownerId)
  const modules = useProjectStore((state) => state.project.modules)
  const store = useProjectStore.getState
  const setTrackLayout = useProjectStore((state) => state.setTrackLayout)
  const setGroupLayout = useProjectStore((state) => state.setGroupLayout)

  const context = useActionContext()
  // The sub-patch open here, kept per graph for the session, so switching tracks and back finds it open again. A
  // module use's *Open module* sets it too.
  const graphId = graphKey(ownerId, graph)
  const path = useGraphViewStore((state) => state.paths[graphId]) ?? TOP_LEVEL
  const uses = useGraphViewStore((state) => state.uses[graphId]) ?? TOP_LEVEL
  const [picked, setSelected] = useState<ReadonlySet<string>>(new Set())
  const interfaceOpen = useGraphViewStore((state) => state.moduleInterface)
  // In a narrow editor the property editor and the module's interface are a drawer over the canvas.
  const [drawerOpen, setDrawerOpen] = useState(false)
  // The node picker: where it opens (window pixels) and where the node goes (canvas coordinates).
  const [picker, setPicker] = useState<{ anchor: Point; at: Point; fromButton: boolean; from?: PortRef } | null>(null)
  const canvas = useRef<PatchCanvasHandle>(null)
  const drawerId = useId()
  const addButton = useRef<HTMLButtonElement>(null)
  // Remembered per kind of graph (instrument, effects, notes), not per track: it is a way of looking, not part of the project.
  const [view, setView] = useStoredState<View>(`sfxlab.view.${graph}`, 'graph', isView)
  // Parameter sockets are drawn only when wired, unless this is on; also a way of looking, so not in the project.
  const [showSockets, setShowSockets] = useStoredState<boolean>('sfxlab.sockets', false, isFlag)

  // A module that disappeared (undo, delete) ends the path there.
  const known = livePath(path, (id) => modules.some((module) => module.id === id))
  const definition = modules.find((module) => module.id === known.at(-1))
  const target: PatchTarget = definition ? { moduleId: definition.id } : ownerTarget
  // The graph the open module's use is in: the owner's own graph one level in, else the module above.
  const hostDefinition = known.length > 1 ? modules.find((module) => module.id === known.at(-2)) : undefined
  const host = hostDefinition ? hostDefinition.patch : track ? graphOf(track, graph) : group ? group.bus.fx : masterFx
  // The uses the open levels were entered through name the parts in the engine's flat graph (`<use>/<use>/<part>`): the host's by the
  // levels above the open one, the open module's by all of them. Where one is not known (a path set without it) the status can't be read.
  const depth = known.length
  const hostUse = depth <= 1 ? '' : flatUseId(uses, depth - 1)
  const openUse = depth === 0 ? '' : flatUseId(uses, depth)
  const hostPrefix = hostUse === undefined ? undefined : hostUse === '' ? '' : `${hostUse}/`
  const openPrefix = openUse === undefined ? undefined : openUse === '' ? '' : `${openUse}/`
  const hostWatched = useMemo(() => (depth > 0 && graph !== 'notes' && hostPrefix !== undefined ? { owner: ownerId, domain: graph, prefix: hostPrefix } : undefined), [depth, graph, ownerId, hostPrefix])
  const patch = definition ? definition.patch : track ? graphOf(track, graph) : group ? group.bus.fx : masterFx
  const scope = definition ? definition.id : `${ownerId}:${graph}`
  // Where the status speaks for the cards: the owner's own graphs, not the inside of a module (its parts' ids need the use's path) nor a note graph.
  const inModule = definition !== undefined
  const watched = useMemo(() => (graph === 'notes' || (inModule && openPrefix === undefined) ? undefined : { owner: ownerId, domain: graph, prefix: openPrefix ?? '' }), [inModule, graph, ownerId, openPrefix])
  // The width of every wire, from the counts the engine compiles with (the owner's layout, what it hands the graph, the samples' channels).
  // Inside a module there is none: a module is one definition used in many places, each handing it something else, so what reaches
  // its inputs is not known there and its wires are drawn by their ports' declared counts alone, with no downmix marks. A note graph's
  // wires carry no sound. Worked out when the structure changes, not on a drag or a knob turn, so it is keyed on `wireKey` and what
  // the ends depend on, not on object identity (a group bus's owner is a fresh object each render).
  const samples = useProjectStore((state) => state.project.samples)
  const sampleKey = samples.map((sample) => `${sample.id}:${sample.channels}`).join(',')
  const ownerKey = !track ? (group ? endLayoutOf(group.bus) : '') : `${track.kind}:${endLayoutOf(track)}:${graph === 'fx' && track.kind === 'instrument' ? wireKey(track.patch) : ''}`
  const latest = useRef({ patch, owner, samples })
  latest.current = { patch, owner, samples }
  const structure = wireKey(patch)
  const widths = useMemo(() => {
    if (graph === 'notes' || definition) return undefined
    const { patch: current, owner: who, samples: infos } = latest.current
    const played = new Map(infos.map((sample) => [sample.id, sample]))
    return wireWidths(current, modules, graphEnds({ modules, samples: infos }, who === 'master' ? 'master' : who, graph, played), played)
  }, [structure, ownerKey, sampleKey, modules, graph, definition])
  // Indicators show live values reported per track (a bus by its group's id, the master bus as `master`); a module's
  // inside has no track of its own.
  const readoutTrack = definition ? undefined : ownerId
  // The kind of graph a wire is drawn in, for the gesture, the property editor and the sockets' tooltips (ADR-0004 rule 8): a
  // note module's inside is a note graph wherever it is used, so its sockets take bindings only, as the engine bakes them; a
  // module of controls and math only takes routes like a module of sound.
  const domainOf = (current: Patch, library: ModuleLibrary): NodeDomain | undefined => wiringDomain(current, library, domain, definition)

  const enter = (next: readonly string[]) => useGraphViewStore.getState().setPath(graphId, next)
  // Another level shows nothing selected; nodes an action removed (a menu's Delete, Group) drop out of the selection.
  const level = known.join('/')
  useEffect(() => setSelected(new Set()), [level])
  const selected: ReadonlySet<string> = [...picked].every((id) => patch.nodes.some((node) => node.id === id))
    ? picked
    : new Set([...picked].filter((id) => patch.nodes.some((node) => node.id === id)))
  /** The graph as subjects name it: the track's (or the master's) graph and the module open in it. */
  const place = { target: ownerTarget, path: known }
  const selection: Subject = { kind: 'nodes', ...place, nodeIds: [...selected] }

  // *Add node…* from the canvas's menu opens the picker where the canvas was clicked.
  const addRequest = useGraphViewStore((state) => state.addRequest)
  useEffect(() => {
    if (!addRequest || addRequest.graph !== graphId) return
    useGraphViewStore.getState().requestAdd(null)
    setPicker({ anchor: canvas.current?.clientPoint(addRequest.at) ?? { x: 40, y: 40 }, at: addRequest.at, fromButton: false })
  }, [addRequest, graphId])
  const edit = (change: PatchEdit, mergeKey?: string) => {
    if (definition) store().updateModulePatch(definition.id, change, mergeKey)
    else if (group) store().updateGroupFx(group.id, change, mergeKey)
    else if (!track) store().updateMasterFx(change, mergeKey)
    else if (graph === 'notes') store().updateNoteGraph(track.id, change, mergeKey)
    else if (graph === 'fx') store().updateFx(track.id, change, mergeKey)
    else store().updatePatch(track.id, change, mergeKey)
  }

  // Modules of the other kind (sound vs notes) cannot be placed here; an empty one fits either.
  const placeable = modules.filter((module) => {
    const kind = moduleDomain(module, modules)
    return (kind === undefined || kind === domain) && !(definition && containsModule(modules, module.id, definition.id))
  })
  const title = track ? `${track.name}${SUFFIX[graph]}` : group ? `${group.name} effects` : 'Master effects'
  const crumbs = [{ label: title, path: [] as string[] }].concat(
    known.map((id, index) => ({
      label: modules.find((module) => module.id === id)?.name ?? '',
      path: known.slice(0, index + 1) as string[],
    })),
  )
  // The Pin toggle: whether this graph's panel is pinned, and whether it could be.
  const pin = { owner: controlOwner, graph }
  const pinned = useProjectSelect((project) => isPinned(project, pin), Object.is)
  const pinnable = useProjectSelect((project) => canPin(project, pin), Object.is)
  const togglePin = () => {
    if (pinned) runAction('pin.unpin', { kind: 'pin', ...pin }, context)
    else if (track) runAction('track.pin', { kind: 'track', trackId: track.id }, context, { choice: graph })
    else if (group) runAction('group.pin', { kind: 'group', groupId: group.id }, context)
    else runAction('master.pin', { kind: 'master' }, context)
  }
  const palette = paletteFor(graph, track?.kind ?? (group ? 'group' : 'master'))
  // A wire dropped on empty canvas: the picker offers only what can take it, and wires the new node in.
  const dropped = picker?.from
  const droppedNode = dropped && patch.nodes.find((node) => node.id === dropped.node)
  const droppedKind = droppedNode && describeNode(droppedNode, modules)?.outputs.find((port) => port.id === dropped.port)?.kind
  // What the dropped wire carries: a pitch lands on a pitch parameter (`targetInput`).
  const droppedMeaning = dropped && sourceMeaning(patch, dropped, modules)
  const droppedLabel = droppedNode && `${describeNode(droppedNode, modules)?.label ?? ''} ${describeNode(droppedNode, modules)?.outputs.find((port) => port.id === dropped?.port)?.label ?? ''}`.trim()
  const accepts = (shape: ReturnType<typeof describeNode>) => dropped === undefined || (shape !== undefined && targetInput(shape, droppedKind, droppedMeaning) !== undefined)
  const catalog: Catalog | null = picker
    ? buildCatalog(
        palette.filter((definition) => accepts(describeNode(createNode(definition.type, 0, 0), modules))),
        placeable.filter((module) => accepts(describeNode(createModuleUse(module, 0, 0), modules))),
        // Examples ship with the app; they are sound modules, and a dropped wire is not offered them (a use is placed, then wired by hand).
        domain === 'audio' && dropped === undefined ? exampleModules : [],
      )
    : null

  const closePicker = () => {
    if (picker?.fromButton) addButton.current?.focus()
    setPicker(null)
  }
  /** Adds what the picker chose where it was asked for, selects it and, for a dropped wire, wires it in. */
  const addFromPicker = (entry: { kind: 'node' | 'module' | 'example'; ref: string }) => {
    if (!picker) return
    const wanted = picker.from ? { x: picker.at.x + 16, y: Math.max(0, picker.at.y - 40) } : centredOn(picker.at)
    const { x, y } = freeSpot(patch, modules, wanted)
    if (entry.kind === 'example') {
      const example = findExampleModule(entry.ref)
      if (example) store().addExampleModule(target, example.definition, x, y)
      setPicker(null)
      return
    }
    const module = entry.kind === 'module' ? modules.find((candidate) => candidate.id === entry.ref) : undefined
    if (entry.kind === 'module' && !module) return
    if (module && !picker.from) {
      store().addModuleUse(target, entry.ref, x, y)
    } else {
      const node = module ? createModuleUse(module, x, y) : createNode(entry.ref, x, y)
      const from = picker.from
      edit((current, library) => {
        const added = addNode(current, node)
        const input = from && targetInput(describeNode(node, library)!, droppedKind, droppedMeaning)
        return from && input ? drawWire(added, from, { node: node.id, port: input.id }, { modules: library, domain: domainOf(added, library) }) : added
      })
      setSelected(new Set([node.id]))
    }
    setPicker(null)
  }

  /** "Create knob / slider" on a parameter: a control to the left of the node, set up from the parameter and wired in. */
  const createControl = (nodeId: string, paramId: string, display: 'knob' | 'slider') => {
    const node = patch.nodes.find((candidate) => candidate.id === nodeId)
    if (!node) return
    const at = freeSpot(patch, modules, { x: Math.max(0, node.x - NODE_WIDTH - 40), y: node.y })
    const made = createControlFor(patch, modules, nodeId, paramId, { at, display })
    if (!made) return
    edit(() => made.patch)
    setSelected(new Set([made.controlId]))
  }
  /** Removes the wires into one port (a socket may have several); `bindingsOnly` leaves the routes, which add to the parameter's own value. */
  const disconnectPort = (nodeId: string, portId: string, bindingsOnly = false) =>
    edit((current) =>
      current.connections
        .filter((connection) => connection.to.node === nodeId && connection.to.port === portId && !(bindingsOnly && connection.role === 'route'))
        .reduce((next, connection) => disconnect(next, connection.id), current),
    )
  const inputMenu = (nodeId: string, portId: string): readonly MenuEntry[] => {
    const node = patch.nodes.find((candidate) => candidate.id === nodeId)
    const port = node && describeNode(node, modules)?.inputs.find((candidate) => candidate.id === portId)
    if (!port) return []
    const wired = patch.connections.some((connection) => connection.to.node === nodeId && connection.to.port === portId)
    const entries: MenuEntry[] = []
    // A parameter that is already bound has its value; a second binding would add to it, so the menu offers no new control.
    if (port.param !== undefined && !boundParams(patch, nodeId).has(port.param)) {
      entries.push({ label: 'Create knob', onSelect: () => createControl(nodeId, port.param!, 'knob') })
      entries.push({ label: 'Create slider', onSelect: () => createControl(nodeId, port.param!, 'slider') })
    }
    if (wired) entries.push({ label: 'Disconnect', danger: true, onSelect: () => disconnectPort(nodeId, portId) })
    return entries
  }

  return (
    <div className={styles.patcher} data-editing={definition ? 'module' : 'track'} data-domain={domain} data-graph={graph}>
      <div className={styles.header}>
        {known.length > 0 && (
          <nav className={styles.breadcrumb} aria-label="Patch location">
            {crumbs.map((crumb, index) => (
              <span key={crumb.path.join('/')}>
                {index > 0 && <Icon name="chevron-right" size={14} />}
                {index === crumbs.length - 1 ? (
                  <strong className={styles.crumbCurrent}>{crumb.label}</strong>
                ) : (
                  <button className={styles.crumb} onClick={() => enter(crumb.path)}>
                    {crumb.label}
                  </button>
                )}
              </span>
            ))}
          </nav>
        )}
        {definition && (
          <ModuleBar definition={definition} interfaceOpen={interfaceOpen} host={host} watched={hostWatched} opened={uses[depth - 1] || undefined} />
        )}
        <div className={styles.toolbar}>
          {!definition && <strong>{title}</strong>}
          {!definition && graph === 'patch' && track?.kind === 'instrument' && (
            <VoicesPopover track={track} />
          )}
          {!definition && graph !== 'notes' && (
            <label
              className={styles.voices}
              title={
                owner === 'master'
                  ? 'The master’s output is stereo'
                  : `The channels of ${track ? 'this track’s' : 'this bus’s'} effects and strip: mono or stereo. A stereo signal reaching a mono end is downmixed (marked on the wire).`
              }
            >
              Layout
              <select
                value={owner === 'master' ? 'stereo' : endLayoutOf(track ?? group!.bus)}
                disabled={owner === 'master'}
                onChange={(event) => {
                  const layout = event.target.value
                  if (!isEndLayout(layout)) return
                  if (track) setTrackLayout(track.id, layout)
                  else if (group) setGroupLayout(group.id, layout)
                }}
              >
                {(owner === 'master' ? LAYOUT_OPTIONS.filter((option) => option.value === 'stereo') : LAYOUT_OPTIONS).map((option) => (
                  <option key={option.value} value={option.value} disabled={option.later === true}>
                    {option.later ? `${option.label} (later)` : option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className={styles.viewSwitch} role="group" aria-label="View">
            <button aria-pressed={view === 'graph'} onClick={() => setView('graph')} title="Nodes and wires">
              Graph
            </button>
            <button aria-pressed={view === 'panel'} onClick={() => setView('panel')} title="Knobs, sliders and XY pads for the parameters">
              Panel
            </button>
          </div>
          {view === 'graph' && (
            <button
              ref={addButton}
              aria-haspopup="listbox"
              aria-expanded={picker !== null}
              data-tooltip="Add a node. You can also double-click the canvas, or press Shift+A over it."
              onClick={() => {
                const rect = addButton.current?.getBoundingClientRect()
                setPicker({
                  anchor: { x: rect?.left ?? 40, y: (rect?.bottom ?? 40) + 4 },
                  at: canvas.current?.visibleCenter() ?? { x: 300, y: 200 },
                  fromButton: true,
                })
              }}
            >
              Add
            </button>
          )}
          {view === 'graph' && (
            <label className={styles.socketsToggle} title="Show a socket for every parameter, so a wire can drive it (a control's wire sets the value; where the parameter takes routes, any other signal's adds to it)">
              <input type="checkbox" checked={showSockets} onChange={(event) => setShowSockets(event.target.checked)} />
              Sockets
            </label>
          )}
          {view === 'graph' && (
            <button
              disabled={selected.size === 0}
              title="Turn the selected nodes into a reusable module (Shift-click or drag a box to select)"
              onClick={() => runAction('nodes.group', selection, context)}
            >
              Group into module{selected.size > 0 ? ` (${selected.size})` : ''}
            </button>
          )}
          {view === 'graph' && (
            <button
              className={styles.drawerToggle}
              aria-pressed={drawerOpen}
              aria-controls={drawerId}
              title="Show the selected node's properties over the canvas (double-click a node)"
              onClick={() => setDrawerOpen(!drawerOpen)}
            >
              Properties
            </button>
          )}
          {!definition && (
            <button
              className={styles.pinToggle}
              aria-pressed={pinned}
              disabled={!pinned && !pinnable}
              title={pinned ? 'Unpin this panel from the Pinned view' : pinnable ? 'Pin this panel to the Pinned view, to play it while you work elsewhere' : '16 panels are pinned'}
              onClick={togglePin}
            >
              Pin
            </button>
          )}
          <RandomizeBar onRoll={(seed, amount) => edit((current, library) => randomizeParams(current, library, { seed, amount }))} />
        </div>
      </div>
      <div
        {...gesture.events}
        className={styles.editorBody}
        data-has-aside={Boolean(aside) || (Boolean(definition) && interfaceOpen && view === 'graph')}
        onDoubleClick={(event) => {
          const target = event.target as Element
          if (target.closest('[data-node]') && !target.closest('button, input, select, [data-port]')) setDrawerOpen(true)
        }}
      >
        {view === 'panel' ? (
          <div className={styles.panelHost}>
            <PanelView controlOwner={definition ? undefined : controlOwner} controlDomain={graph} patch={patch} modules={modules} scope={scope} readoutTrack={readoutTrack} edit={edit} />
          </div>
        ) : (
          <PatchCanvas
            key={scope}
            ref={canvas}
            graph={place}
            viewKey={canvasKey(graphId, known)}
            patch={patch}
            modules={modules}
            selected={selected}
            showStages={graph === 'patch'}
            showSockets={showSockets}
            widths={widths}
            routes={domainOf(patch, modules) !== 'notes'}
            watched={watched}
            readoutTrack={readoutTrack}
            onSelectionChange={setSelected}
            onSetNodeParams={(id, changes) => {
              const owner = controlOwner
              const values = definition ? [] : changes.flatMap((change) => {
                const target = controlTargetForGraphParam(store().project, owner, graph, id, change.param)
                return target ? [{ target, value: change.value }] : []
              })
              if (values.length === changes.length) gesture.change(values)
              else edit(
                (current) => changes.reduce((next, change) => setNodeParam(next, id, change.param, change.value), current),
                changes.length === 1 && changes[0] ? `param:${scope}:${id}:${changes[0].param}` : `xy:${scope}:${id}:`,
              )
            }}
            onMoveNode={(id, x, y) => edit((current) => moveNode(current, id, x, y), `move:${scope}:${id}`)}
            inputMenu={inputMenu}
            onConnect={(from, to) => edit((current, library) => drawWire(current, from, to, { modules: library, domain: domainOf(current, library) }))}
            onDisconnect={(id) => edit((current) => disconnect(current, id))}
            onRequestAdd={({ anchor, at, from }) => setPicker({ anchor, at, fromButton: false, from })}
          />
        )}
        {aside && <div className={styles.aside}>{aside}</div>}
        {view === 'graph' && (
          <div id={drawerId} className={styles.drawer} data-open={drawerOpen}>
            <PropertyEditor
              patch={patch}
              modules={modules}
              selected={selected}
              scope={scope}
              domain={domainOf(patch, modules)}
              routesIgnoredInNotes={routesIgnoredInNotes(patch, modules, definition)}
              controlOwner={definition ? undefined : controlOwner}
              controlDomain={graph}
              ownerTrackId={track?.id ?? group?.id ?? ''}
              edit={edit}
              onCreateControl={createControl}
              onUnwire={(nodeId, paramId) => disconnectPort(nodeId, `param:${paramId}`, true)}
            />
            {definition && interfaceOpen && <ModuleInterface definition={definition} />}
          </div>
        )}
      </div>
      {picker && catalog && (
        <QuickAdd catalog={catalog} anchor={picker.anchor} heading={droppedLabel ? `Can take ${droppedLabel}` : undefined} onPick={addFromPicker} onClose={closePicker} />
      )}
    </div>
  )
}
