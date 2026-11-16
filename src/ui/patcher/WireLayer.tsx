import type { NodeShape, Patch, PortRef, ShapePort } from '@core'
import { type Point, portPosition, wirePath } from './geometry'
import { depthTag } from './route-rows'
import styles from './Patcher.module.css'

interface WireLayerProps {
  patch: Patch
  /** What each card draws (`visibleShape`): wire ends are placed by their row in it. */
  shapes: ReadonlyMap<string, NodeShape>
  /** A wire currently being dragged from an output port to the pointer. */
  pending: { from: PortRef; pointer: Point } | null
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
 * Notes and control wires are drawn differently from sound, and so is sound of more than one channel where the output's node
 * says so (a declared count or a channel override: `ShapePort.channels`).
 */
const wireClass = (port: ShapePort | undefined): string =>
  port?.kind === 'notes'
    ? styles.noteWire ?? ''
    : port?.kind === 'control'
      ? styles.controlWire ?? ''
      : (port?.channels ?? 1) > 1
        ? styles.wideWire ?? ''
        : ''

export const WireLayer = ({ patch, shapes, pending, onDisconnect }: WireLayerProps) => {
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
        return (
          <g key={connection.id}>
            <path d={path} className={`${styles.wire} ${route ? styles.routeWire : wireClass(outputOf(shapes, connection.from))}`} />
            <path
              d={path}
              className={styles.wireHit}
              onClick={() => onDisconnect(connection.id)}
              data-testid={`wire-${connection.id}`}
              data-role={route ? 'route' : 'binding'}
            >
              <title>Click to disconnect</title>
            </path>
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
