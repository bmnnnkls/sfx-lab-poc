import { type Point, type Preview, type Shape, type Values, MARGIN, MID, PREVIEW_HEIGHT, PREVIEW_WIDTH, clamp, round } from './types'

/** The routing nodes' ports (ADR-0008 rule 11): eight on the many side, the chosen one joined to the one on the other side. */
const PORTS = 8
const SIDE = 10
const LEFT = SIDE
const RIGHT = PREVIEW_WIDTH - SIDE
/** A port's height: eight spread from the top margin to the bottom one. */
const portY = (k: number): number => round(MARGIN + (k * (PREVIEW_HEIGHT - 2 * MARGIN)) / (PORTS - 1))

/** The choice an index makes: rounded, held to the eight ports; one that is not a number is the first. */
const chosen = (index: number | undefined): number => Math.round(clamp(index ?? 0, 0, PORTS - 1))

/** Eight dots on `many`'s side, one on the other, and a line from the chosen dot to the one. */
const fan = (index: number | undefined, many: 'left' | 'right'): Preview => {
  const k = chosen(index)
  const manyX = many === 'left' ? LEFT : RIGHT
  const oneX = many === 'left' ? RIGHT : LEFT
  const shapes: Shape[] = []
  for (let p = 0; p < PORTS; p++) shapes.push({ kind: 'dot', x: manyX, y: portY(p), tone: p === k ? 'main' : 'dim' })
  shapes.push({ kind: 'dot', x: oneX, y: MID, tone: 'main' })
  shapes.push({ kind: 'line', points: [[manyX, portY(k)], [oneX, MID]], tone: 'main' })
  return { shapes }
}

/** The audio selector: eight inputs on the left, the one its index chooses joined to the output. */
export const audioSelectorPreview = (values: Values): Preview => fan(values.index, 'left')

/** The audio router: the input on the left joined to the one of eight outputs its index chooses. */
export const audioRouterPreview = (values: Values): Preview => fan(values.index, 'right')

/** Points of the crossfader's gain curves. */
const CURVE_POINTS = 32

/**
 * The crossfader: its two equal-power gains across the position (A's falling, B's rising, dim), and where the position is: a line
 * across them, with a dot on each curve.
 */
export const crossfaderPreview = (values: Values): Preview => {
  const position = clamp(values.position ?? 0.5, 0, 1)
  const top = MARGIN
  const bottom = PREVIEW_HEIGHT - MARGIN
  const x = (p: number): number => round(LEFT + p * (RIGHT - LEFT))
  const y = (gain: number): number => round(bottom - gain * (bottom - top))
  const curve = (gain: (p: number) => number): Point[] => Array.from({ length: CURVE_POINTS + 1 }, (_, i) => [x(i / CURVE_POINTS), y(gain(i / CURVE_POINTS))] as Point)
  const a = (p: number): number => Math.cos((Math.PI / 2) * p)
  const b = (p: number): number => Math.sin((Math.PI / 2) * p)
  return {
    shapes: [
      { kind: 'line', points: curve(a), tone: 'dim' },
      { kind: 'line', points: curve(b), tone: 'dim' },
      { kind: 'line', points: [[x(position), top], [x(position), bottom]], tone: 'main' },
      { kind: 'dot', x: x(position), y: y(a(position)), tone: 'main' },
      { kind: 'dot', x: x(position), y: y(b(position)), tone: 'main' },
    ],
  }
}

/** The audio switch: its input and its output, joined while it is on; off, the line is broken and its moving part lifted. */
export const audioSwitchPreview = (values: Values): Preview => {
  const on = (values.on ?? 1) >= 0.5
  const pivot = round(LEFT + (RIGHT - LEFT) * 0.4)
  const reach = round(LEFT + (RIGHT - LEFT) * 0.6)
  const lift = round(MID - (RIGHT - LEFT) * 0.12)
  return {
    shapes: [
      { kind: 'line', points: [[LEFT, MID], [pivot, MID]], tone: 'main' },
      { kind: 'line', points: [[pivot, MID], [reach, on ? MID : lift]], tone: on ? 'main' : 'dim' },
      { kind: 'line', points: [[reach, MID], [RIGHT, MID]], tone: on ? 'main' : 'dim' },
      { kind: 'dot', x: LEFT, y: MID, tone: 'main' },
      { kind: 'dot', x: RIGHT, y: MID, tone: on ? 'main' : 'dim' },
    ],
  }
}
