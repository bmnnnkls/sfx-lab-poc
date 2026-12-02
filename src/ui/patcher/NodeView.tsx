import { type Subject, runAction } from '@state'
import { Icon } from '../shared/icon'
import type { MenuEntry } from '../shared/menu'
import { ActionMenu, ContextMenu, useActionContext } from '../shared/menu'
import { InPlaceRename } from '../shared/RenameField'
import { ACTIVE_PARAM, type NodeShape, type PatchNode, type PortRef, controlKindFor, nodePower } from '@core'
import { nodeTooltip, portTooltip } from '../shared/tooltip/tooltip-text'
import { HEADER_HEIGHT, MODULE_FOOTER_HEIGHT, NODE_WIDTH, PORT_ROW_HEIGHT, PREVIEW_AREA_HEIGHT, liveWidgetHeight } from './geometry'
import styles from './Patcher.module.css'
import { type ParamChange, ControlWidget, isSettable } from '../panel/ControlWidget'
import { IndicatorFace } from '../shared/indicators/IndicatorFace'
import { NodePreview } from './previews/NodePreview'
import type { Preview } from './previews'
import { useNodeDrag } from './use-node-drag'
import { type PowerLook, choiceParam } from './power-look'
import { RoutingChoice, type Watched } from './RoutingChoice'
import type { IconName } from '../shared/icon'

interface NodeViewProps {
  zoom: number
  node: PatchNode
  shape: NodeShape
  /** What the node is called here: its name, or its type numbered when alike. */
  title: string
  /** Parameters a wire is driving, with what drives each: their sockets show it. */
  driven: ReadonlyMap<string, string>
  /** Whether its sockets can take a route (not in a note graph, nor inside a note module): their tooltips say what a wire does there. */
  routes: boolean
  /** What the card shows of the part's state (`data-power`, and what its tooltip says): from the engine's status where it has one, else the stored power. */
  look: PowerLook
  /** Where the status speaks for this card: the owner watched and the graph (absent inside a module and in a note graph). */
  watched?: Watched
  /** A picture of what the node does with its settings, when it has one (`previews/`); `moving` when a moving signal drives a setting. */
  picture?: { preview: Preview; moving: boolean }
  /** Sets values on the node: a control's widget on the card writes its own value, as it does on the panel and in the property editor. */
  onSetParams(changes: readonly ParamChange[]): void
  /** Where an indicator card gets its live value: the track the engine reports it under (absent inside a module). */
  readoutTrack?: string
  /** Runs once on the mix of all voices (effects), rather than once per voice. */
  shared: boolean
  selected: boolean
  /** What its menu acts on: the selection when the card is selected, otherwise the card alone. */
  subject: Extract<Subject, { kind: 'nodes' }>
  /** A use of a module: its footer opens its inside or makes this use an independent copy. */
  moduleUse: boolean
  /**
   * Which parameter sockets the card draws, for a node that has any: the `wired` ones only, all of them because its
   * own toggle is on (`shown`), or all because the toolbar's Sockets is on (`all`, which the card's toggle can't undo).
   */
  sockets?: 'wired' | 'shown' | 'all'
  onToggleSockets(): void
  /** The right-click menu of an input: create a knob, disconnect. Empty for none (the port then has no menu). */
  inputMenu(portId: string): readonly MenuEntry[]
  /** `additive` is true when Shift/Ctrl/Cmd was held, to add to or remove from the selection. */
  onSelect(additive: boolean): void
  onMove(x: number, y: number): void
  onWireStart(from: PortRef): void
  onWireEnd(to: PortRef): void
}

/**
 * A card is a title, its sockets and, where it helps, a small picture of what the node does with its settings. What a node is
 * set to lives in the property editor (select the
 * card), so a patch reads as wiring. Cards show only state that matters at a glance (shared, a fixed channel count, module).
 */
export const NodeView = ({
  node,
  zoom,
  shape,
  title,
  look,
  watched,
  driven,
  routes,
  picture,
  readoutTrack,
  onSetParams,
  shared,
  selected,
  subject,
  moduleUse,
  sockets,
  onToggleSockets,
  inputMenu,
  onSelect,
  onMove,
  onWireStart,
  onWireEnd,
}: NodeViewProps) => {
  const drag = useNodeDrag(node.x, node.y, onMove, zoom)
  const rows = Math.max(shape.inputs.length, shape.outputs.length)
  // A socket shows its parameter's facts; a control's own range is the live one.
  const paramSpecOf = (paramId: string | undefined) => shape.params.find((candidate) => candidate.id === paramId)
  const context = useActionContext()
  // The card's own buttons act on it alone, whatever else is selected.
  const own: Subject = { ...subject, nodeIds: [node.id] }
  // A part with an `active` switch has the power control (ADR-0008 rule 1); a wire on its socket moves it, and the control then only shows.
  const switchable = shape.params.some((spec) => spec.id === ACTIVE_PARAM)
  const switched = driven.get(ACTIVE_PARAM)
  const stored = nodePower(node)
  const powerEntries: MenuEntry[] = [
    { label: stored === 'on' ? 'Switch off' : 'Switch on', onSelect: () => runAction('nodes.power', own, context) },
    ...(shape.bypassable ? [{ label: stored === 'bypass' ? 'Unbypass' : 'Bypass', onSelect: () => runAction('nodes.bypass', own, context) }] : []),
  ]
  const powerIcon: IconName = look.power === 'bypass' ? 'bypass' : look.power === 'dormant' ? 'dormant' : look.power === 'sleeping' ? 'sleep' : 'power'
  const powerTip =
    switched !== undefined
      ? `Switched by ${switched || 'a wire'}.${look.tip ? ` ${look.tip}` : ''}`
      : look.tip ?? (look.power === 'off' ? 'Off. Click to switch on.' : look.power === 'bypass' ? 'Bypassed: passes its input on. Click to switch on.' : 'On. Click to switch off; right-click for more.')

  return (
    <ActionMenu subject={subject}>
    <div
      className={`${styles.node} ${selected ? styles.selected : ''}`}
      style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
      data-testid={`node-${node.id}`}
      data-node={node.id}
      data-selected={selected}
      data-power={look.power}
      onPointerDown={(event) => {
        // A press on the body selects the card too, but never one on a port, button or the header (which also drags).
        if (event.target instanceof Element && !event.target.closest('[data-port], button, [data-header]')) onSelect(event.shiftKey || event.ctrlKey || event.metaKey)
      }}
    >
      <div
        className={styles.nodeHeader}
        style={{ height: HEADER_HEIGHT }}
        data-header
        // What dormant or asleep means for this card, on every card that has it, with or without a power control (rule 21).
        data-tooltip={look.tip}
        {...drag}
        onPointerDown={(event) => {
          // A press in the power control's menu (a portal, whose events bubble through React to here) is no press on the header: capturing
          // the pointer for a drag would take the menu item's click from it.
          if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return
          onSelect(event.shiftKey || event.ctrlKey || event.metaKey)
          drag.onPointerDown(event)
        }}
      >
        <span className={styles.nodeTitle} data-tooltip={[look.tip, nodeTooltip(shape)].filter(Boolean).join(' ') || undefined}>
          <InPlaceRename subject={own} name={node.name ?? title} label={`Name of ${title}`}>
            {title}
          </InPlaceRename>
          {moduleUse && <em className={styles.moduleTag}>module</em>}
          {node.channels !== undefined && shape.hasChannelOverride && (
            <em className={styles.channelsTag} data-tooltip={`Fixed at ${node.channels} channel${node.channels === 1 ? '' : 's'}, whatever reaches it.`}>
              {node.channels} ch
            </em>
          )}
          {shared && (
            <em className={styles.sharedTag} data-tooltip="Runs once on the mixed signal of all voices.">
              shared
            </em>
          )}
        </span>
        {switchable && (
          <ContextMenu entries={switched === undefined ? powerEntries : []}>
            <button
              className={styles.cardPower}
              data-testid={`power-${node.id}`}
              data-state={look.power ?? 'on'}
              aria-pressed={look.power !== 'off' && look.power !== 'bypass'}
              aria-label={`Power of ${title}`}
              data-tooltip={powerTip}
              disabled={switched !== undefined}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => runAction('nodes.power', own, context)}
            >
              <Icon name={powerIcon} size={14} />
            </button>
          </ContextMenu>
        )}
        {sockets && (
          <button
            className={styles.cardSockets}
            aria-pressed={sockets !== 'wired'}
            disabled={sockets === 'all'}
            data-tooltip={
              sockets === 'all'
                ? 'Every socket shows: Sockets is on in the toolbar.'
                : sockets === 'shown'
                  ? 'Hide the sockets nothing is wired to.'
                  : "Show a socket for each of this node's parameters, so a wire can drive it."
            }
            aria-label={`${sockets === 'wired' ? 'Show' : 'Hide'} the parameter sockets of ${title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onToggleSockets}
          >
            <Icon name="modulation" size={14} />
          </button>
        )}
        <button
          className={styles.remove}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => runAction('nodes.delete', own, context)}
          aria-label={`Remove ${title}`}
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className={styles.ports}>
        {Array.from({ length: rows }, (_, row) => {
          const input = shape.inputs[row]
          const output = shape.outputs[row]
          const menu = input ? inputMenu(input.id) : []
          const inputElement = input && (
            <span
              className={`${styles.port} ${styles.inPort} ${input.kind === 'control' ? styles.controlPort : ''}`}
              data-port
              data-testid={`in-${node.id}-${input.id}`}
              data-tooltip={portTooltip(input, paramSpecOf(input.param), input.param === undefined ? undefined : driven.get(input.param), routes) || undefined}
              onPointerUp={() => onWireEnd({ node: node.id, port: input.id })}
            >
              <i className={styles.dot} />
              {input.label}
            </span>
          )
          return (
            <div key={row} className={styles.portRow} style={{ height: PORT_ROW_HEIGHT }}>
              {inputElement ? menu.length > 0 ? <ContextMenu entries={menu}>{inputElement}</ContextMenu> : inputElement : <span />}
              {output && (
                <span
                  className={`${styles.port} ${styles.outPort} ${output.kind === 'control' ? styles.controlPort : ''}`}
                  data-port
                  data-testid={`out-${node.id}-${output.id}`}
                  data-tooltip={portTooltip(output) || undefined}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    onWireStart({ node: node.id, port: output.id })
                  }}
                >
                  {output.label}
                  <i className={styles.dot} />
                </span>
              )}
            </div>
          )
        })}
      </div>

      {choiceParam(node) !== undefined && <RoutingChoice node={node} shape={shape} watched={watched} />}
      {picture && <NodePreview preview={picture.preview} moving={picture.moving} />}
      {(() => {
        const control = controlKindFor(node, shape.panelKind)
        if (!control || !isSettable(control.kind)) return null
        // The control itself, working, where a picture would be: turn it here or on the panel, it is the same value.
        return (
          <div className={styles.liveWidget} style={{ height: liveWidgetHeight(shape) }} data-hide-labels data-testid={`widget-${node.id}`}>
            <ControlWidget kind={control.kind} horizontal={control.kind === 'slider'} node={node} shape={shape} title={title} onSet={onSetParams} />
          </div>
        )
      })()}
      {shape.indicator === true && (shape.panelKind === 'led' || shape.panelKind === 'display' || shape.panelKind === 'bar') && (
        <div className={styles.indicatorFace} style={{ height: PREVIEW_AREA_HEIGHT }}>
          <IndicatorFace node={node} kind={shape.panelKind} label={title} track={readoutTrack} showLabel={false} />
        </div>
      )}

      {moduleUse && (
        <div className={styles.moduleFooter} style={{ height: MODULE_FOOTER_HEIGHT }}>
          <button onClick={() => runAction('nodes.open-module', own, context)} title="Edit the module; every use of it changes">
            Edit
          </button>
          <button onClick={() => runAction('nodes.unlink', own, context)} title="Replace this use by an independent copy of its contents">
            Unlink
          </button>
        </div>
      )}
    </div>
    </ActionMenu>
  )
}
