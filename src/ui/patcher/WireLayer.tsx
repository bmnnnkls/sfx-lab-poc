import { type ModuleLibrary, type NodeShape, type Patch, type PortMeaning, type PortRef, type ShapePort, type WireWidth, sourceMeaning } from '@core'
import { type Point, portPosition, wirePath } from './geometry'
import { depthTag } from './route-rows'
import styles from './Patcher.module.css'

interface WireLayerProps {
  patch: Patch
  /** What each card draws (`visibleShape`): wire ends are placed by their row in it. */
  shapes: ReadonlyMap<string, NodeShape>
  /**
   * What each wire carries and whether it is downmixed where it ends (`wireWidths`, from the counts the engine compiles with). Where
   * it has no entry, or the map is absent (a note graph, and the inside of a module, where what reaches it is not known), a wire is drawn by its output's declared count (`ShapePort.channels`).
   */
  widths?: ReadonlyMap<string, WireWidth>
  /** A wire currently being dragged from an output port to the pointer. */
  pending: { from: PortRef; pointer: Point } | null
  /** The module definitions, which a wire from a module use is followed through to what it carries. */
  modules?: ModuleLibrary
  onDisconnect(connectionId: string): void
}

const portPoint = (
  patch: Patch,
  shapes: ReadonlyMap<string, NodeShape>,
  ref: PortRef,
  direction: 'inputs' | 'outputs',
): Point | null => {
  const node = patch.nodes.find((candidate) => candidate.id === ref.node)
  const shape = shapes.get(ref.node)
  return node && shape ? portPosition(node, shape, direction, ref.port) : null
}

/** The output a wire starts at, which says what it carries. */
const outputOf = (shapes: ReadonlyMap<string, NodeShape>, ref: PortRef): ShapePort | undefined =>
  shapes.get(ref.node)?.outputs.find((port) => port.id === ref.port)

/**
 * Notes and control wires are drawn differently from sound, and so is sound of more than one channel: by what the patch's counts
 * say (`channels`: an auto node carrying two, a stereo *Downmix*, a *Track in* that two reach), else where the output's node alone
 * says so (a declared count or a channel override: `ShapePort.channels`).
 */
const wireClass = (port: ShapePort | undefined, channels: number | undefined): string =>
  port?.kind === 'notes'
    ? styles.noteWire ?? ''
    : port?.kind === 'control'
      ? styles.controlWire ?? ''
      : (channels ?? port?.channels ?? 1) > 1
        ? styles.wideWire ?? ''
        : ''

/**
 * The colour a wire takes from what its source carries (ADR-0003 "Meaning"): audio, pitch, gates and triggers, the modulation
 * colour for bipolar, unipolar and phase, notes, and a plain value. A wire of notes is notes whatever the port declares.
 */
export const carriesClass = (meaning: PortMeaning | undefined, notes: boolean): string => {
  if (notes) return styles.carriesNotes ?? ''
  switch (meaning) {
    case 'audio':
      return styles.carriesAudio ?? ''
    case 'pitch':
      return styles.carriesPitch ?? ''
    case 'gate':
    case 'trigger':
      return styles.carriesGate ?? ''
    case 'bipolar':
    case 'unipolar':
    case 'phase':
      return styles.carriesMod ?? ''
    case 'value':
      return styles.carriesControl ?? ''
    default:
      return ''
  }
}

export const WireLayer = ({ patch, shapes, widths, pending, modules = [], onDisconnect }: WireLayerProps) => {
  const pendingStart = pending ? portPoint(patch, shapes, pending.from, 'outputs') : null

  return (
    <svg className={styles.wires}>
      {patch.connections.map((connection) => {
        const from = portPoint(patch, shapes, connection.from, 'outputs')
        const to = portPoint(patch, shapes, connection.to, 'inputs')
        if (!from || !to) return null
        const path = wirePath(from, to)
        // A route adds to a parameter and is drawn as one, whatever its source carries: dashed in the modulation colour, its depth at the socket.
        const route = connection.role === 'route'
        const width = widths?.get(connection.id)
        const source = outputOf(shapes, connection.from)
        const meaning = route ? 'bipolar' : sourceMeaning(patch, connection.from, modules)
        return (
          <g key={connection.id} className={carriesClass(meaning, source?.kind === 'notes')} data-carries={source?.kind === 'notes' ? 'notes' : meaning}>
            <path d={path} className={`${styles.wire} ${route ? styles.routeWire : wireClass(source, width?.channels)}`} />
            <path
              d={path}
              className={styles.wireHit}
              onClick={() => onDisconnect(connection.id)}
              data-testid={`wire-${connection.id}`}
              data-role={route ? 'route' : 'binding'}
            >
              <title>Click to disconnect</title>
            </path>
            {width?.downmix && (
              <g
                className={styles.downmixMark}
                transform={`translate(${to.x - 14} ${to.y})`}
                data-testid={`downmix-${connection.id}`}
                data-from={width.channels}
                data-into={width.into}
              >
                <title>{`Downmixed: ${width.channels} channels into ${width.into}`}</title>
                <circle r={5} />
                <path d="M -2.5 -2 L 2.5 0 L -2.5 2" />
              </g>
            )}
            {route && (
              <text className={styles.depthTag} x={to.x - 10} y={to.y - 6} data-testid={`depth-${connection.id}`}>
                {depthTag(connection.depth)}
              </text>
            )}
          </g>
        )
      })}
      {pending && pendingStart && (
        <path d={wirePath(pendingStart, pending.pointer)} className={`${styles.wire} ${styles.pending}`} />
      )}
    </svg>
  )
}
