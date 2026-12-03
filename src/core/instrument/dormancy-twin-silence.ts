import { ACTIVE_PARAM } from '../dsp'
import { RATE, type TwinCell, type TwinEvent, allCells, at, factsOf, flatGraph, node, setAt, tailFramesOf } from './dormancy-twin-fixtures'
import type { CellNode, Nested } from './use-differential-fixtures'

/*
 * The twin's cells for the stop by silence (I4b step 7: forward dormancy on the buffers' silent state, and sleep): an insert graph whose
 * input falls quiet and returns, the same behind a part switched off, parameters that move while a node counts, the tail turned up and
 * down, nodes never fed, a shared effect after voices that end, the "never" rules, modulators behind a sleeping node, installs, the scan's
 * threshold. Timings are in blocks of 128 frames, scaled to the cell's block length (`at`); the input's spans are in frames, so a cell is
 * the same signal at every block length.
 */

/** The edges of a gated input, in frames: a raised cosine, so what arrives after a quiet stretch starts from silence. */
const EDGE = 240

/**
 * The 110 Hz sine at −20 dBFS inside each `[on, off)` span of 128-frame blocks, with raised-cosine edges inside the span, and `floor` (a
 * constant) at every frame: outside the spans the input is `floor` exactly, so a block there is quiet when |floor| < 1e-5.
 */
export const gated = (spans: ReadonlyArray<readonly [number, number]>, floor = 0) => (n: number): number => {
  let level = 0
  for (const [on, off] of spans) {
    const a = on * 128
    const b = off * 128
    if (n >= a && n < b) level = Math.max(level, 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, (n - a) / EDGE, (b - n) / EDGE)))
  }
  return Math.fround(0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * level + floor)
}

/** A part's tail at its stored values, in blocks of 128 frames, rounded up (0 with none declared; Infinity at the cap). */
export const tail128 = (type: string, params: Record<string, number>): number => {
  const def = factsOf(type).def
  return Math.ceil(tailFramesOf(type, Float64Array.from(def.params.map((param) => params[param.id] ?? param.default)), 1) / 128)
}

type Part = readonly [label: string, type: string, params: Record<string, number>]

const REVERB: Part = ['a reverb', 'reverb', { size: 0.2 }]
const LONG_DELAY: Part = ['a delay of 50 ms, feedback 0.5', 'delay', { time: 0.05, feedback: 0.5, mix: 1 }]
const SHORT_DELAY: Part = ['a delay of 3 ms, feedback 0.5', 'delay', { time: 0.003, feedback: 0.5, mix: 1 }]
const GAP_DELAY: Part = ['a delay of 20 ms, no feedback', 'delay', { time: 0.02, feedback: 0, mix: 1 }]
const TEN_DELAY: Part = ['a delay of 10 ms, feedback 0.5', 'delay', { time: 0.01, feedback: 0.5, mix: 1 }]
const FILTER: Part = ['a resonant filter', 'filter', { cutoff: 800, resonance: 12 }]
const LOW_FILTER: Part = ['a filter at 300 Hz, resonance 20', 'filter', { cutoff: 300, resonance: 20 }]
const GAIN: Part = ['a gain', 'gain', { gain: 0.8 }]
const COMPRESSOR: Part = ['a compressor', 'compressor', { threshold: -40, ratio: 10 }]

/** The same with a release of 5 ms: from −20 dBFS it lets go in under 50 blocks (reading 25), where `COMPRESSOR` (120 ms) takes over 1000. */
const FAST_COMPRESSOR: Part = ['a compressor with a release of 5 ms', 'compressor', { threshold: -40, ratio: 10, release: 5 }]
const LET_GO_ROOM = 60
/** The kind of the cells whose input is back before their compressor has let go: silence never stops it. */
export const HOLDING = 'back before it has let go'
/** The kind of the cells whose compressor `x` runs on until it has let go and stops inside the silence (reading 25). */
export const LETS_GO = 'stops once it has let go'

/** The parts of the plain cells: each kind of tail (a decay, a gap with feedback, a gap alone, a ring, none). */
const PARTS: readonly Part[] = [REVERB, LONG_DELAY, SHORT_DELAY, GAP_DELAY, FILTER, GAIN, COMPRESSOR]

/** The block the input falls quiet at, or the feeder is switched off at. */
const QUIET_AT = 20

interface Shape {
  readonly family: string
  readonly name: string
  readonly nodes: readonly CellNode[]
  readonly wires: readonly string[]
  /** In blocks of 128 frames. */
  readonly blocks: number
  readonly events?: ReadonlyArray<readonly [block: number, node: string, value: number, param?: string]>
  readonly more?: (t: (block: number) => number, frames: number) => readonly TwinEvent[]
  readonly input?: (n: number) => number
  readonly kinds: readonly string[]
  readonly versions?: readonly Nested[]
  readonly sameAs?: string
  readonly forgets?: true
}

const cellOf = (shape: Shape, frames: number): TwinCell => {
  const t = (block: number): number => at(block, frames)
  return {
    family: shape.family,
    name: `${shape.name}, blocks of ${frames}`,
    graph: 'fx',
    versions: [flatGraph(shape.nodes, shape.wires), ...(shape.versions ?? [])],
    frames,
    blocks: t(shape.blocks),
    events: [...(shape.events ?? []).map(([block, id, value, param]) => setAt(t(block), id, value, param ?? ACTIVE_PARAM)), ...(shape.more?.(t, frames) ?? [])],
    ...(shape.input === undefined ? {} : { input: shape.input }),
    kinds: shape.kinds,
    ...(shape.sameAs === undefined ? {} : { sameAs: `${shape.sameAs}, blocks of ${frames}` }),
    ...(shape.forgets === undefined ? {} : { forgets: shape.forgets }),
  }
}

/** How long the input stays quiet (or the feeder off) for a part with a tail of `tail` blocks: inside its count, soon after it, long after. */
const gapsFor = (tail: number): number[] => [...(tail >= 6 ? [Math.floor(tail / 2)] : []), tail + 6, tail + 40]

/** A compressor at the default release is back, in every plain cell, before it has let go. */
const holding = (type: string): string[] => (type === 'compressor' ? [HOLDING] : [])

const IN = node('in', 'trackIn')
const OUT = node('o', 'trackOut')

/**
 * An insert graph whose input falls quiet and returns (rule 9: the entry scan, a quiet cause): each part alone on the track's path (its
 * entry node has no other reader: reading 10), back inside its count (it never stops), soon after it and long after; with the dry signal
 * beside it; chains; and a sum of the quiet entry and a source that is switched off (quiet wins).
 */
export const quietShapes = (short = false): Shape[] => {
  const shapes: Shape[] = []
  for (const [label, type, params] of short ? [SHORT_DELAY, GAIN] : PARTS) {
    const tail = tail128(type, params)
    for (const gap of short ? [tail + 6] : gapsFor(tail)) {
      const back = QUIET_AT + gap
      shapes.push({ family: 'quiet', name: `${label} alone, its input quiet from block ${QUIET_AT} for ${gap}`, nodes: [IN, node('x', type, params), OUT], wires: ['in.out>x.in', 'x.out>o.in'], blocks: back + 24, input: gated([[0, QUIET_AT], [back, back + 400]]), kinds: ['quiet input', 'sleep', type, ...holding(type), ...(gap < tail ? ['back inside the count'] : [])] })
    }
    if (short) continue
    const back = QUIET_AT + tail + 6
    shapes.push({ family: 'quiet', name: `${label} beside the dry signal, its input quiet from block ${QUIET_AT} for ${tail + 6}`, nodes: [IN, node('x', type, params), OUT], wires: ['in.out>o.in', 'in.out>x.in', 'x.out>o.in'], blocks: back + 24, input: gated([[0, QUIET_AT], [back, back + 400]]), kinds: ['quiet input', 'sleep', type, ...holding(type)] })
    // Quiet twice: asleep, awake, asleep again.
    const again = back + 12
    shapes.push({ family: 'quiet', name: `${label} alone, its input quiet twice`, nodes: [IN, node('x', type, params), OUT], wires: ['in.out>x.in', 'x.out>o.in'], blocks: again + tail + 30, input: gated([[0, QUIET_AT], [back, again], [again + tail + 10, again + tail + 400]]), kinds: ['quiet input', 'sleep', type, ...holding(type)] })
  }
  if (short) return shapes
  const chains: ReadonlyArray<readonly Part[]> = [[SHORT_DELAY, FILTER, GAIN], [FILTER, GAP_DELAY], [GAIN, TEN_DELAY, COMPRESSOR], [GAP_DELAY, SHORT_DELAY]]
  for (const chain of chains) {
    const tail = chain.reduce((sum, [, type, params]) => sum + tail128(type, params), 0)
    const ids = chain.map((_, k) => `x${k}`)
    for (const gap of [Math.floor(tail / 2), tail + 8, tail + 40]) {
      const back = QUIET_AT + gap
      shapes.push({
        family: 'quiet',
        name: `a chain of ${chain.map(([label]) => label).join(', ')}, its input quiet from block ${QUIET_AT} for ${gap}`,
        nodes: [IN, ...chain.map(([, type, params], k) => node(ids[k] as string, type, params)), OUT],
        wires: [`in.out>${ids[0]}.in`, ...ids.slice(1).map((id, k) => `${ids[k]}.out>${id}.in`), `${ids[ids.length - 1]}.out>o.in`],
        blocks: back + 24,
        input: gated([[0, QUIET_AT], [back, back + 400]]),
        kinds: ['quiet input', 'sleep', 'chain of sleepers', ...(gap < tail ? ['back before the whole chain has stopped'] : [])],
      })
    }
  }
  // The entry and a switched-off source summed into one input: silent when both are, and quiet since one is.
  for (const [label, type, params] of [SHORT_DELAY, FILTER, GAIN]) {
    const tail = tail128(type, params)
    const back = QUIET_AT + tail + 30
    const nodes = (stored: boolean): CellNode[] => [IN, node('osc', 'oscillator', { waveform: 0, pitch: 57, ...(stored ? { [ACTIVE_PARAM]: 0 } : {}) }), node('pre', 'gain', { gain: 0.1 }), node('x', type, params), OUT]
    const wires = ['in.out>x.in', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>o.in']
    shapes.push({ family: 'quiet', name: `${label} fed the entry and an oscillator stored off, its input quiet from block ${QUIET_AT}`, nodes: nodes(true), wires, blocks: back + 24, input: gated([[0, QUIET_AT], [back, back + 400]]), kinds: ['quiet input', 'sleep', 'a sum of a quiet entry and a stopped source'] })
    // The oscillator runs on through the quiet stretch (the node stays awake), is switched off inside it (the count starts there), and
    // comes back before the entry does (a wake by the stopped source while the other is quiet).
    shapes.push({ family: 'quiet', name: `${label} fed the entry and an oscillator switched off and on inside the quiet stretch`, nodes: nodes(false), wires, blocks: back + 60, events: [[QUIET_AT + 6, 'osc', 0], [back - 8, 'osc', 1]], input: gated([[0, QUIET_AT], [back + 20, back + 400]]), kinds: ['quiet input', 'sleep', 'a sum of a quiet entry and a stopped source'] })
  }
  return shapes
}

/**
 * The same behind a part switched off (rule 8: every input stopped): the entry runs on (the dry signal is heard), a gain `s` before the
 * part is switched off and on again; the part wakes in the block `s` is back in and takes `s`'s own fade alone.
 */
export const stoppedShapes = (short = false): Shape[] => {
  const shapes: Shape[] = []
  for (const [label, type, params] of short ? [SHORT_DELAY] : PARTS) {
    const tail = tail128(type, params)
    for (const gap of short ? [tail + 6] : gapsFor(tail)) {
      shapes.push({ family: 'stopped', name: `${label} after a gain switched off at block ${QUIET_AT}, on ${gap} later`, nodes: [IN, node('s', 'gain'), node('x', type, params), OUT], wires: ['in.out>o.in', 'in.out>s.in', 's.out>x.in', 'x.out>o.in'], blocks: QUIET_AT + gap + 24, events: [[QUIET_AT, 's', 0], [QUIET_AT + gap, 's', 1]], kinds: ['stopped silence', 'a wake by the feeder coming back', type, ...holding(type), ...(gap < tail ? ['back inside the count'] : [])] })
    }
  }
  if (short) return shapes
  // A chain behind the switch, and a part inside a use that is switched off before a gain outside it.
  shapes.push({ family: 'stopped', name: 'a chain of a short delay, a filter and a gain after a gain switched off and on', nodes: [IN, node('s', 'gain'), node('x0', SHORT_DELAY[1], SHORT_DELAY[2]), node('x1', FILTER[1], FILTER[2]), node('x2', 'gain', { gain: 0.7 }), OUT], wires: ['in.out>o.in', 'in.out>s.in', 's.out>x0.in', 'x0.out>x1.in', 'x1.out>x2.in', 'x2.out>o.in'], blocks: 130, events: [[QUIET_AT, 's', 0], [100, 's', 1]], kinds: ['stopped silence', 'a wake by the feeder coming back', 'chain of sleepers'] })
  for (const [label, type, params] of [SHORT_DELAY, FILTER]) {
    shapes.push({ family: 'stopped', name: `${label} after a gain inside a use switched off and on`, nodes: [IN, node('u/s', 'gain', { gain: 0.9 }), node('x', type, params), OUT], wires: ['in.out>o.in', 'in.out>u/s.in', 'u/s.out>x.in', 'x.out>o.in'], blocks: 110, events: [[QUIET_AT, 'u', 0], [80, 'u', 1]], kinds: ['stopped silence', 'a wake by the feeder coming back', 'in a use'] })
  }
  return shapes
}

/** The two base patches of the cells below: `x` fed the entry (quiet from `QUIET_AT` to `back`), or a gain `s` switched off over that stretch. */
const under = (cause: 'quiet' | 'stopped', back: number): Pick<Shape, 'wires' | 'input' | 'events'> & { readonly nodes: readonly CellNode[] } =>
  cause === 'quiet'
    ? { nodes: [IN, OUT], wires: ['in.out>x.in', 'x.out>o.in'], input: gated([[0, QUIET_AT], [back, back + 400]]) }
    : { nodes: [IN, node('s', 'gain'), OUT], wires: ['in.out>o.in', 'in.out>s.in', 's.out>x.in', 'x.out>o.in'], events: [[QUIET_AT, 's', 0], [back, 's', 1]] }

/**
 * A parameter of a node that counts, under each cause: moved by a running LFO on a route (under a quiet cause it never stops; under a
 * stopped one it stops by its tail as the LFO leaves it each block, and the LFO goes dormant after it); bound to a knob that holds still
 * (it stops; the knob is kept awake by a second reader, reading 9); set from outside and under a curve while it counts, the tail turned
 * up (it stops by the new tail) and down (it stops at the block after the turn the value fell in).
 */
export const parameterShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const cause of ['quiet', 'stopped'] as const) {
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep', 'a parameter while it counts']
    // A running LFO on a route. The two last tables are pinned at their range's end for half of each cycle (a route on top of a value at
    // its range's end). The delay's mix is a block-rate parameter: its held value does not change there, so it has not moved (reading 14),
    // and under a quiet cause too the delay stops once its tail has passed in such a stretch. The filter's cutoff is an audio-rate one:
    // its table hands the node a buffer while the LFO moves, pinned or not, so under a quiet cause it never stops.
    const routed: ReadonlyArray<readonly [Part, string, number, 'block' | 'audio' | false]> = [
      [LOW_FILTER, 'cutoff', 0.05, false],
      [['a delay of 10 ms, feedback 0.5, mix 0.5', 'delay', { time: 0.01, feedback: 0.5, mix: 0.5 }], 'mix', 0.2, false],
      [GAIN, 'gain', 0.1, false],
      [TEN_DELAY, 'mix', 0.2, 'block'],
      [['a filter at 20 kHz, resonance 20', 'filter', { cutoff: 20000, resonance: 20 }], 'cutoff', 0.05, 'audio'],
    ]
    for (const [[label, type, params], param, depth, pinned] of routed) {
      // The block-rate pinned table under a quiet cause: the count starts again in each pinned stretch (reading 14) and must outlast
      // its tail inside one, so the input stays quiet over more than one LFO cycle.
      // (The LFO moves the tail as it moves the value: under rule 8 the count's longest tail is past the stored one.)
      const back = QUIET_AT + tail128(type, params) + (pinned === 'block' ? 180 : 100)
      const base = under(cause, back)
      const stops = cause === 'stopped' || pinned === 'block'
      shapes.push({ family: 'parameter', name: `${label}, its ${param} routed from a running LFO${pinned !== false ? ' and pinned at its range\'s end half the time' : ''}, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`, ...base, nodes: [...base.nodes, node('x', type, params), node('l', 'lfo', { rate: 3 })], wires: [...base.wires, `l.out>x.param:${param}@${depth}`], blocks: back + 30, kinds: [...kinds, 'a running LFO on a route', ...(pinned !== false ? ['a table pinned at its range\'s end', pinned === 'audio' ? 'an audio-rate table pinned' : 'a block-rate table pinned'] : []), stops ? 'a modulator behind a sleeper' : 'awake under a moving table'] })
    }
    // A running LFO on a binding, through a range: a modulator only the node reads, which runs on while the node is stopped (reading 10),
    // so the binding never reads a source that stopped (reading 9). The filter's cutoff (audio rate) is handed a buffer; the delay's
    // feedback (block rate) changes its held value, and its tail with it, every block.
    const bound: ReadonlyArray<readonly [Part, string, number, number]> = [
      [LOW_FILTER, 'cutoff', 200, 400],
      [TEN_DELAY, 'feedback', 0.3, 0.5],
    ]
    for (const [[label, type, params], param, low, high] of bound) {
      // Back after the longest tail the range gives (the tail is kept current as the LFO moves it).
      const back = QUIET_AT + Math.max(tail128(type, { ...params, [param]: low }), tail128(type, { ...params, [param]: high })) + 40
      const base = under(cause, back)
      shapes.push({
        family: 'parameter',
        name: `${label}, its ${param} bound to a running LFO through a range, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`,
        ...base,
        nodes: [...base.nodes, node('x', type, params), node('l', 'lfo', { rate: 3 }), node('m', 'mapRange', { inMin: -1, inMax: 1, outMin: low, outMax: high })],
        wires: [...base.wires, 'l.out>m.in', `m.out>x.param:${param}`],
        blocks: back + 30,
        kinds: [...kinds, 'a running LFO on a binding', cause === 'stopped' ? 'a modulator behind a sleeper' : 'awake under a moving table'],
      })
    }
    // A knob that holds still, bound (through a range for the cutoff); a generator's gain keeps the bound source read.
    for (const [label, type, params, param, source, extra, wires] of [
      [LOW_FILTER[0], LOW_FILTER[1], LOW_FILTER[2], 'cutoff', 'm', [node('k', 'control', { value: 0.5 }), node('m', 'mapRange', { inMin: 0, inMax: 1, outMin: 100, outMax: 500 })], ['k.out>m.in']],
      [TEN_DELAY[0], TEN_DELAY[1], TEN_DELAY[2], 'feedback', 'k', [node('k', 'control', { value: 0.5 })], []],
    ] as const) {
      const back = QUIET_AT + tail128(type, params) + 30
      const base = under(cause, back)
      shapes.push({
        family: 'parameter',
        name: `${label}, its ${param} bound to a knob that holds still, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`,
        ...base,
        nodes: [...base.nodes, node('x', type, params), ...extra, node('osc2', 'oscillator', { waveform: 0, pitch: 45 }), node('g2', 'gain', { gain: 0.01 })],
        wires: [...base.wires, ...wires, `${source}.out>x.param:${param}`, 'osc2.out>g2.in', 'g2.out>o.in', `${source}.out>g2.param:gain@0.001`],
        blocks: back + 30,
        kinds: [...kinds, 'a bound knob held still'],
      })
    }
    // A set and a curve while it counts: the delay's feedback (10 ms: 26 blocks at 0.2, 58 at 0.5, 186 at 0.8), the filter's resonance,
    // the reverb's size.
    // The tails are read from the declarations (`tail128`), the longer of the two values' being the stretch the cell must outlast.
    // The last three shorten the tail mid-count, half-way between the two tails (reading 12's deadline: a shorter tail never pulls it in).
    const moves: ReadonlyArray<readonly [Part, string, number, number | 'between']> = [
      [TEN_DELAY, 'feedback', 0.8, 10],
      [TEN_DELAY, 'feedback', 0.2, 35],
      [['a filter at 300 Hz, resonance 4', 'filter', { cutoff: 300, resonance: 4 }], 'resonance', 20, 6],
      [LOW_FILTER, 'resonance', 4, 30],
      [REVERB, 'size', 0.6, 300],
      [['a reverb, size 0.6', 'reverb', { size: 0.6 }], 'size', 0.2, 700],
      [['a delay of 10 ms, feedback 0.8', 'delay', { time: 0.01, feedback: 0.8, mix: 1 }], 'feedback', 0, 'between'],
      [['a delay of 10 ms, feedback 0.8', 'delay', { time: 0.01, feedback: 0.8, mix: 1 }], 'feedback', 0.1, 'between'],
      [['a reverb, size 0.9', 'reverb', { size: 0.9 }], 'size', 0.3, 'between'],
    ]
    for (const [[label, type, params], param, to, when] of moves) {
      const from = params[param] as number
      const before = tail128(type, params)
      const now = tail128(type, { ...params, [param]: to })
      const longest = Math.max(before, now)
      const after = when === 'between' ? Math.ceil((before + now) / 2) : when
      const back = QUIET_AT + longest + 40
      const base = under(cause, back)
      const up = to > from
      shapes.push({ family: 'parameter', name: `${label}, its ${param} set to ${to} ${after} blocks into its count, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`, ...base, nodes: [...base.nodes, node('x', type, params)], events: [...(base.events ?? []), [QUIET_AT + after, 'x', to, param]], blocks: back + 30, kinds: [...kinds, 'a set while it counts', up ? 'the tail turned up' : 'the tail turned down', ...(when === 'between' ? ['a tail shortened mid-count'] : [])] })
      if (type === 'reverb') continue
      shapes.push({
        family: 'parameter',
        name: `${label}, its ${param} under a curve to ${to} from ${after} blocks into its count, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`,
        ...base,
        nodes: [...base.nodes, node('x', type, params)],
        more: (t) => [{ block: t(QUIET_AT + after), kind: 'curve', until: t(QUIET_AT + after + 12), node: 'x', param, from, to }],
        blocks: back + 30,
        kinds: [...kinds, 'a curve while it counts', up ? 'the tail turned up' : 'the tail turned down'],
      })
    }
  }
  return shapes
}

/**
 * Never fed: a filter with a long tail after an oscillator stored off, and one whose entry is quiet from the first frame, stop in the
 * second block, not after the tail; fed once later, they ring their tail out.
 */
export const neverFedShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const [label, type, params] = ['a filter at 200 Hz, resonance 20', 'filter', { cutoff: 200, resonance: 20 }] as const
  const tail = tail128(type, params)
  shapes.push({ family: 'never fed', name: `${label} straight after an oscillator stored off, on at block 40 and off at 60`, nodes: [IN, node('osc', 'oscillator', { waveform: 0, pitch: 57, [ACTIVE_PARAM]: 0 }), node('x', type, params), OUT], wires: ['in.out>o.in', 'osc.out>x.in', 'x.out>o.in'], blocks: 60 + tail + 30, events: [[40, 'osc', 1], [60, 'osc', 0]], kinds: ['stopped silence', 'never fed', 'sleep'] })
  // Behind a gain: the gain runs the first block, so the filter is fed by it and waits its tail out (reading 22).
  shapes.push({ family: 'never fed', name: `${label} after a gain after an oscillator stored off, on at block ${tail + 40}`, nodes: [IN, node('osc', 'oscillator', { waveform: 0, pitch: 57, [ACTIVE_PARAM]: 0 }), node('pre', 'gain', { gain: 0.1 }), node('x', type, params), OUT], wires: ['in.out>o.in', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>o.in'], blocks: tail + 70, events: [[tail + 40, 'osc', 1]], kinds: ['stopped silence', 'fed by a first block', 'sleep'] })
  shapes.push({ family: 'never fed', name: `${label} alone, its input quiet from the first frame to block 40, and again from 60`, nodes: [IN, node('x', type, params), OUT], wires: ['in.out>x.in', 'x.out>o.in'], blocks: 60 + tail + 30, input: gated([[40, 60]]), kinds: ['quiet input', 'never fed', 'sleep'] })
  shapes.push({ family: 'never fed', name: 'a chain of a filter and a short delay, its input quiet from the first frame to block 30', nodes: [IN, node('x0', type, params), node('x1', SHORT_DELAY[1], SHORT_DELAY[2]), OUT], wires: ['in.out>x0.in', 'x0.out>x1.in', 'x1.out>o.in'], blocks: 60, input: gated([[30, 400]]), kinds: ['quiet input', 'never fed', 'sleep', 'chain of sleepers'] })
  return shapes
}

/**
 * The "never" rules under a quiet input and behind a switched-off gain: a compressor whose gain reduction is routed (a read value
 * output), a delay whose tail is at the cap, a comb (a generator), a *Send* (`sideEffects`), and a part fed through a node that is off
 * and passes its bypass pair (its output is running whatever its input). The readers after them stop or not by what these write.
 */
export const neverShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const cause of ['quiet', 'stopped'] as const) {
    const back = QUIET_AT + 60
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'never']
    const withX = (name: string, x: CellNode, extra: readonly CellNode[], wires: readonly string[], kind: string): void => {
      const base = under(cause, back)
      shapes.push({ family: 'never', name: `${name}, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`, ...base, nodes: [...base.nodes, x, ...extra], wires: [...base.wires, ...wires], blocks: back + 24, kinds: [...kinds, kind] })
    }
    withX('a compressor whose gain reduction is routed to a gain', node('x', 'compressor', { threshold: -40, ratio: 10 }), [node('osc2', 'oscillator', { waveform: 0, pitch: 45 }), node('g2', 'gain', { gain: 0.01 })], ['osc2.out>g2.in', 'g2.out>o.in', 'x.gr>g2.param:gain@0.5'], 'a read value output')
    withX('a delay of 1 s, feedback 0.95 (its tail at the cap)', node('x', 'delay', { time: 1, feedback: 0.95, mix: 0.5 }), [node('y', 'gain', { gain: 0.5 })], ['x.out>y.in', 'y.out>o.in'], 'a tail at the cap')
    withX('a comb (a generator)', node('x', 'comb', { feedback: 0.9 }), [node('y', 'gain', { gain: 0.5 })], ['x.out>y.in', 'y.out>o.in'], 'a generator')
    withX('a gain read by a Send', node('x', 'gain', { gain: 0.5 }), [node('snd', 'send')], ['x.out>snd.in'], 'sideEffects')
  }
  // A filter stored off and bypassed before the part: the part's input is running through the quiet stretch, and it never stops.
  for (const [label, type, params] of [SHORT_DELAY, GAIN]) {
    const back = QUIET_AT + 60
    shapes.push({ family: 'never', name: `${label} fed through a filter stored off and bypassed, its input quiet from block ${QUIET_AT} to ${back}`, nodes: [IN, node('b', 'filter', { cutoff: 3000, [ACTIVE_PARAM]: 0 }, 'bypass'), node('x', type, params), OUT], wires: ['in.out>b.in', 'b.out>x.in', 'x.out>o.in'], blocks: back + 24, input: gated([[0, QUIET_AT], [back, back + 400]]), kinds: ['quiet input', 'never', 'a bypassed feeder passing'] })
  }
  return shapes
}

/**
 * A modulator behind a node that silence stops: an LFO into a gain's `cv` (no table: the gain stops though the LFO runs), which runs on
 * while the gain is stopped (reading 10); the same LFO read by a second, running node too; an LFO that kept a filter awake under a quiet
 * cause is switched off, and the filter stops once its table holds still.
 */
export const modulatorShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const cause of ['quiet', 'stopped'] as const) {
    const back = QUIET_AT + 40
    const base = under(cause, back)
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep', 'a modulator behind a sleeper']
    shapes.push({ family: 'modulator', name: `a gain whose cv a running LFO moves, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`, ...base, nodes: [...base.nodes, node('x', 'gain', { gain: 0.8 }), node('l', 'lfo', { rate: 3 })], wires: [...base.wires, 'l.out>x.cv'], blocks: back + 24, kinds })
    shapes.push({ family: 'modulator', name: `a gain whose cv an LFO moves that a running gain reads too, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`, ...base, nodes: [...base.nodes, node('x', 'gain', { gain: 0.8 }), node('l', 'lfo', { rate: 3 }), node('osc2', 'oscillator', { waveform: 0, pitch: 45 }), node('g2', 'gain', { gain: 0.01 })], wires: [...base.wires, 'l.out>x.cv', 'osc2.out>g2.in', 'g2.out>o.in', 'l.out>g2.param:gain@0.2'], blocks: back + 24, kinds: [...kinds, 'a modulator read elsewhere'] })
    // A filter and a short delay in series, each with its own LFO on a route: the modulators stop one after the other.
    shapes.push({ family: 'modulator', name: `a filter and a delay in series, each with an LFO on a route, ${cause === 'quiet' ? 'their input quiet' : 'their feeder off'} from block ${QUIET_AT} to ${back + 60}`, ...under(cause, back + 60), nodes: [...under(cause, back + 60).nodes, node('x', FILTER[1], FILTER[2]), node('y', SHORT_DELAY[1], SHORT_DELAY[2]), node('l1', 'lfo', { rate: 3 }), node('l2', 'lfo', { rate: 5 })], wires: [...under(cause, back + 60).wires.filter((wire) => wire !== 'x.out>o.in'), 'x.out>y.in', 'y.out>o.in', 'l1.out>x.param:cutoff@0.05', 'l2.out>y.param:mix@0.2'], blocks: back + 90, kinds: [...kinds, 'chain of sleepers', 'a running LFO on a route', ...(cause === 'quiet' ? ['awake under a moving table'] : [])] })
  }
  // The count starts once the LFO's table holds still, after its switch-off: the stretch outlasts the filter's declared tail from there.
  const off = 50
  const back = off + tail128(LOW_FILTER[1], LOW_FILTER[2]) + 30
  shapes.push({ family: 'modulator', name: `a filter kept awake by an LFO on its cutoff, the LFO switched off at block ${off}, its input quiet from block ${QUIET_AT} to ${back}`, nodes: [IN, node('x', LOW_FILTER[1], LOW_FILTER[2]), node('l', 'lfo', { rate: 3 }), OUT], wires: ['in.out>x.in', 'x.out>o.in', 'l.out>x.param:cutoff@0.05'], blocks: back + 24, events: [[off, 'l', 0]], input: gated([[0, QUIET_AT], [back, back + 400]]), kinds: ['quiet input', 'sleep', 'the LFO that kept it awake stops'] })
  return shapes
}

/**
 * The scan's threshold: outside its spans the input is a constant, under the threshold (5e-6: quiet though not zero) or over it (2e-5:
 * not quiet, nothing stops).
 */
export const thresholdShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const [label, type, params] of [SHORT_DELAY, GAIN, FILTER]) {
    for (const floor of [5e-6, 2e-5]) {
      shapes.push({ family: 'threshold', name: `${label} alone, its input at ${floor} from block ${QUIET_AT} to 80`, nodes: [IN, node('x', type, params), OUT], wires: ['in.out>x.in', 'x.out>o.in'], blocks: 104, input: gated([[0, QUIET_AT], [80, 400]], floor), kinds: ['quiet input', floor < 1e-5 ? 'under the threshold' : 'over the threshold', ...(floor < 1e-5 ? ['sleep'] : [])] })
    }
  }
  return shapes
}

/** A 100 Hz square at 0 dBFS (a half period of 240 frames) inside each `[on, off)` span of 128-frame blocks, 0 outside: it stops on a step. */
const square = (spans: ReadonlyArray<readonly [number, number]>) => (n: number): number => (spans.some(([on, off]) => n >= on * 128 && n < off * 128) ? (Math.floor(n / 240) % 2 === 0 ? 1 : -1) : 0)

/** `a` before block `at` of 128 frames, `b` from it. */
const spliced = (a: (n: number) => number, b: (n: number) => number, at: number) => (n: number): number => (n < at * 128 ? a(n) : b(n))

/** How long after a guarded cell's deadline its input stays silent, in blocks of 128 frames: room for the check to hold the node (reading 23). */
const CHECK_ROOM = 80

/**
 * Verify before stopping (reading 23): filters fed a 100 Hz square at 0 dBFS that stops (a step into the filter), under each cause, where
 * the declared tail may run out while what they hold is still over −80 dBFS: near critical damping (a bandpass at Q 0.5; an all-pass of
 * two sections at Q 0.5), and where the resonance or the mode is lowered just before the input stops (what a resonance of 20 stored rings
 * on under the tail of the values the count starts from). Each is asked the check at its deadline and stops at the first block whose
 * turn before wrote under 1e-4 everywhere. A steady 1 kHz sine at 0.99e-5 into a lowpass of 24 dB at 1 kHz, Q 20, is quiet to the scan
 * (under 1e-5) but rings at about 4e-3 there: the check keeps the filter running through it, and it stops once the sine has ended.
 * The stretch the input stays silent for is the tail the values give at the count's start, from the declarations (`tail128`), and
 * `CHECK_ROOM` more.
 */
export const checkShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const fade = factsOf('gain').fadeFrames
  /**
   * The last block the filter's input is not silent in: the entry's last (quiet), or the last block of the gain `s`'s fade out (stopped:
   * its switch, set before block `QUIET_AT`, is read at that block's end and fades from the next).
   */
  const lastFed = (cause: 'quiet' | 'stopped', t: (block: number) => number, frames: number): number => (cause === 'quiet' ? t(QUIET_AT) - 1 : Math.floor(((t(QUIET_AT) + 1) * frames + fade - 1) / frames))
  // The last: whether the check holds the node past its deadline under a quiet cause at every block length (under a stopped one the
  // switch's 5 ms fade softens the step: held at blocks of 128, whose last turn reaches back before the deadline, not at 37). Where the
  // resonance or the mode is lowered the declarations hold as they stand: the check is asked and finds the turn before under 1e-4.
  const filters: ReadonlyArray<readonly [string, Record<string, number>, Record<string, number>, (cause: 'quiet' | 'stopped', t: (block: number) => number, frames: number) => TwinEvent[], boolean]> = [
    [CHECKED[0], CHECKED[2], {}, () => [], true],
    ['an all-pass 24 dB at 1 kHz, Q 0.5', { mode: 7, cutoff: 1000, resonance: 0.5, slope: 1 }, {}, () => [], true],
    ['a lowpass at 20 Hz, Q 20, its resonance set to 0.707 four blocks of 128 frames before its input stops', { mode: 0, cutoff: 20, resonance: 20 }, { resonance: 0.707 }, (cause, t, frames) => [setAt(Math.ceil(((lastFed(cause, t, frames) + 1) * frames - 4 * 128) / frames), 'x', 0.707, 'resonance')], false],
    ['a lowpass at 200 Hz, Q 20, switched to notch in the last block its input is not silent in', { mode: 0, cutoff: 200, resonance: 20 }, { mode: 3 }, (cause, t, frames) => [setAt(lastFed(cause, t, frames), 'x', 3, 'mode')], false],
  ]
  for (const [label, params, then, moves, held] of filters) {
    for (const cause of ['quiet', 'stopped'] as const) {
      // The count starts from the values after the change: its tail is the one the check must outlast.
      const back = QUIET_AT + tail128('filter', { ...params, ...then }) + CHECK_ROOM
      const base = under(cause, back)
      shapes.push({
        family: 'check',
        name: `${label}, fed a 100 Hz square at 0 dBFS, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`,
        ...base,
        nodes: [...base.nodes, node('x', 'filter', params)],
        // The square stops on a step; what comes back after the quiet stretch is the gated sine, from silence (a wake by silence alone
        // has no fade). Under a stopped cause the square runs on and the gain's own fades shape it.
        input: cause === 'quiet' ? spliced(square([[0, QUIET_AT]]), gated([[back, back + 400]]), QUIET_AT) : square([[0, back + 400]]),
        more: (t, frames) => moves(cause, t, frames),
        blocks: back + 24,
        kinds: [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep', 'a check before the stop', ...(held && cause === 'quiet' ? ['held past its deadline by the check'] : [])],
      })
    }
  }
  // Quiet to the scan, loud at the filter's output: the check keeps it running through the sine, which no tail outlasts.
  const params = { mode: 0, cutoff: 1000, resonance: 20, slope: 1 }
  const tail = tail128('filter', params)
  const end = QUIET_AT + tail + CHECK_ROOM
  const back = end + tail + CHECK_ROOM
  const after = spliced((n) => Math.fround(0.99e-5 * Math.sin((2 * Math.PI * 1000 * n) / RATE)), gated([[back, back + 400]]), end)
  shapes.push({
    family: 'check',
    name: `a lowpass 24 dB at 1 kHz, Q 20, after the sine a steady 1 kHz sine at 0.99e-5 from block ${QUIET_AT} to ${end}, its input back at ${back}`,
    nodes: [IN, node('x', 'filter', params), OUT],
    wires: ['in.out>x.in', 'x.out>o.in'],
    blocks: back + 24,
    input: spliced(gated([[0, QUIET_AT]]), after, QUIET_AT),
    kinds: ['quiet input', 'sleep', 'a check before the stop', 'held past its deadline by the check', 'kept awake by the check'],
  })
  return shapes
}

/** The bandpass of the check's cells: the one the check holds past its deadline under a quiet cause at every block length. */
const CHECKED: Part = ['a bandpass 12 dB at 200 Hz, Q 0.5', 'filter', { mode: 2, cutoff: 200, resonance: 0.5, slope: 0 }]

/**
 * An install's first block stops nothing by silence (reading 24): the bandpass of `checkShapes`, its input quiet, an install that keeps
 * every node (a loose LFO added) two blocks before its deadline (it only counts) and at its deadline and each of the four blocks after
 * (the check holds it there, then stops it, then it sleeps). The deadline is the first block that starts a tail (`tailFramesOf`, from
 * its declaration) after the first all-quiet block, `QUIET_AT`'s. Each is held against the same cell with no install
 * (`checkShapes`'), named here (`checkedPlain`).
 */
export const installCheckShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const [label, type, params] = CHECKED
  const def = factsOf(type).def
  const tail = tailFramesOf(type, Float64Array.from(def.params.map((param) => params[param.id] ?? param.default)), 1)
  const back = QUIET_AT + tail128(type, params) + CHECK_ROOM
  const nodes = [IN, node('x', type, params), OUT]
  const wires = ['in.out>x.in', 'x.out>o.in']
  for (const k of [-2, 0, 1, 2, 3, 4]) {
    shapes.push({
      family: 'check',
      name: `${label}, fed a 100 Hz square at 0 dBFS, its input quiet from block ${QUIET_AT} to ${back}, an install ${k < 0 ? `${-k} blocks before` : k === 0 ? 'at' : `${k} blocks after`} its deadline`,
      nodes,
      wires,
      versions: [flatGraph([...nodes, node('loose', 'lfo')], wires)],
      input: spliced(square([[0, QUIET_AT]]), gated([[back, back + 400]]), QUIET_AT),
      more: (t, frames) => [{ block: t(QUIET_AT) + Math.ceil(tail / frames) + k, kind: 'install', version: 1 }],
      blocks: back + 24,
      kinds: ['quiet input', 'sleep', 'install', 'an install while the check is asked', k < 0 ? 'an install before the deadline' : 'an install past the deadline'],
    })
  }
  return shapes
}

/** The name of `installCheckShapes`' cell with no install, at blocks of `frames`. */
export const checkedPlain = (frames: number): string => `${CHECKED[0]}, fed a 100 Hz square at 0 dBFS, its input quiet from block ${QUIET_AT} to ${QUIET_AT + tail128(CHECKED[1], CHECKED[2]) + CHECK_ROOM}, blocks of ${frames}`

/**
 * An install while a node counts and while it sleeps: a loose LFO added (nothing the node reads changes), under each cause. The kept
 * node keeps its count and its sleep, and nothing runs because an install happened: each must render as the same cell with no install.
 */
export const installShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const [label, type, params] = TEN_DELAY
  const tail = tail128(type, params)
  for (const cause of ['quiet', 'stopped'] as const) {
    const back = QUIET_AT + tail + 60
    const base = under(cause, back)
    const nodes = [...base.nodes, node('x', type, params)]
    const plain = `${label}, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}, no install`
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep']
    shapes.push({ family: 'install by silence', name: plain, ...base, nodes, blocks: back + 30, kinds })
    for (const [when, block] of [['while it counts', QUIET_AT + 20], ['at the block it stops in', QUIET_AT + tail + 1], ['while it sleeps', QUIET_AT + tail + 30], ['at the block it wakes in', back + 1]] as const) {
      shapes.push({ family: 'install by silence', name: `${label}, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}, an install ${when}`, ...base, nodes, versions: [flatGraph([...nodes, node('loose', 'lfo')], base.wires)], more: (t) => [{ block: t(block), kind: 'install', version: 1 }], blocks: back + 30, kinds: [...kinds, 'install', `an install ${when}`], sameAs: plain })
    }
  }
  return shapes
}

/** The kind of the cells where the check alone holds a compressor, by its `gr`, which nothing reads (no instance answers `atRest`). */
export const HELD_BY_UNREAD = 'held by an unread output'
/**
 * The kind of the cells where another rule gives a compressor a turn in its silence (its own switch's fade, an install's first block, a
 * table that moved) while it still holds more than the check's level: the check is asked after that turn, and holds it.
 */
export const COUNTED_FIRST = 'a turn by another rule while it holds'
/** How long those cells' input stays silent, in blocks of 128 frames: longer than the gain reduction needs to get under the check's level. */
const REDUCTION_ROOM = 150

/**
 * The check reads every output, read or not (reading 23): a compressor whose `gr` nothing reads. It has no tail, so it stops in its first
 * silent block, unless a turn it must take delays the stop: its own switch's fade, or an install's first block. Asked after that turn,
 * its `out` is silent and its gain reduction is not: the check holds it until the reduction is gone. Each cell twice: with no instance
 * answering `atRest`, in the engine and in the twin (reading 25 would keep the compressor for longer than the check does, and hide it),
 * and as it ships, where reading 25 keeps it until its input is back.
 */
export const reductionShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const [label, type, params] = COMPRESSOR
  const back = QUIET_AT + REDUCTION_ROOM
  const x = node('x', type, params)
  for (const cause of ['quiet', 'stopped'] as const) {
    const base = under(cause, back)
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep']
    const push = (shape: Shape, asShips: readonly string[]): void => void shapes.push({ ...shape, kinds: [...shape.kinds, HOLDING, ...asShips] }, { ...shape, name: `${shape.name}, atRest not answered`, kinds: [...shape.kinds, 'held past its deadline by the check', HELD_BY_UNREAD, COUNTED_FIRST], forgets: true })
    const silent = `${label}, its gr unread, ${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}`
    // (Quiet: its input is silent a block before its own fade begins, so as it ships reading 25 gives it that block first.)
    push({ family: 'check', name: `${silent}, off with it and on 3 blocks later`, ...base, nodes: [...base.nodes, x], events: [...(base.events ?? []), [QUIET_AT, 'x', 0], [QUIET_AT + 3, 'x', 1]], blocks: back + 24, kinds: [...kinds, 'own switch while it counts'] }, cause === 'stopped' ? [COUNTED_FIRST] : [])
    // At the first block its input is silent in: the entry's, or the block after the gain `s`'s fade ends.
    const first = (t: (block: number) => number, frames: number): number => (cause === 'quiet' ? t(QUIET_AT) : t(QUIET_AT) + 1 + Math.ceil(factsOf('gain').fadeFrames / frames))
    const nodes = [...base.nodes, x]
    push({ family: 'check', name: `${silent}, an install at its first silent block`, ...base, nodes, versions: [flatGraph([...nodes, node('loose', 'lfo')], base.wires)], more: (t, frames) => [{ block: first(t, frames), kind: 'install', version: 1 }], blocks: back + 24, kinds: [...kinds, 'install'] }, [COUNTED_FIRST])
  }
  return shapes
}

/**
 * At rest (reading 25): a compressor holds its gain reduction with no tail and no reset, so it runs on in the silence, its first silent
 * block included, until it has let go, and only then stops; under each cause, in both detectors, with a sidechain, behind another one,
 * after its own switch, through installs at every point, with its threshold, ratio and release moved in the silence, with an LFO on the
 * threshold behind a stopped part, and never when its input is back first or its `gr` has a reader (`neverShapes`).
 */
export const letGoShapes = (): Shape[] => {
  const shapes: Shape[] = []
  const [label, type, params] = FAST_COMPRESSOR
  const back = QUIET_AT + 120
  const x = node('x', type, params)
  for (const cause of ['quiet', 'stopped'] as const) {
    const base = under(cause, back)
    const silent = (until: number): string => `${cause === 'quiet' ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${until}`
    const kinds = [cause === 'quiet' ? 'quiet input' : 'stopped silence', 'sleep', LETS_GO, type]
    const nodes = [...base.nodes, x]
    const push = (name: string, shape: Partial<Shape>): void => void shapes.push({ family: 'rest', name: `${label}, ${name}, ${silent(back)}`, ...base, nodes, blocks: back + 24, kinds, ...shape })
    push('alone', {})
    push('its RMS detector', { nodes: [...base.nodes, node('x', type, { ...params, detector: 1 })] })
    push('its sidechain wired to its feeder too', { wires: [...base.wires, cause === 'quiet' ? 'in.out>x.sidechain' : 's.out>x.sidechain'] })
    push('a second one behind it', { nodes: [...nodes, node('y', type, params)], wires: [...base.wires.filter((wire) => wire !== 'x.out>o.in'), 'x.out>y.in', 'y.out>o.in'] })
    // (Feeder off: its feeder's fade and its own end together, so it comes back on holding what it held, and the block of its own fade in
    // is its first silent turn. Quiet: its input is silent a block before its own fade begins, so reading 25 gives it that block first.)
    push('off with its input and on 3 blocks later', { events: [...(base.events ?? []), [QUIET_AT, 'x', 0], [QUIET_AT + 3, 'x', 1]], kinds: cause === 'stopped' ? [...kinds, COUNTED_FIRST] : kinds })
    push('off and on while it lets go', { events: [...(base.events ?? []), [QUIET_AT + 10, 'x', 0], [QUIET_AT + 30, 'x', 1]] })
    push('its threshold, ratio and release set while it lets go', { events: [...(base.events ?? []), [QUIET_AT + 10, 'x', -60, 'threshold'], [QUIET_AT + 12, 'x', 20, 'ratio'], [QUIET_AT + 14, 'x', 8, 'release']] })
    push('its detector set to RMS while it lets go', { events: [...(base.events ?? []), [QUIET_AT + 20, 'x', 1, 'detector']] })
    for (const [when, block] of [['at its first silent block', QUIET_AT + 1], ['while it lets go', QUIET_AT + 20], ['while it sleeps', QUIET_AT + 90]] as const) {
      push(`an install ${when}`, { versions: [flatGraph([...nodes, node('loose', 'lfo')], base.wires)], more: (t) => [{ block: t(block), kind: 'install', version: 1 }], kinds: [...kinds, 'install'] })
    }
    // (A feeder off for under its fade never falls silent.)
    for (const gap of [cause === 'quiet' ? 1 : 4, 8, 30]) {
      const early = under(cause, QUIET_AT + gap)
      shapes.push({ family: 'rest', name: `${label}, ${silent(QUIET_AT + gap)}`, ...early, nodes: [...early.nodes, x], blocks: QUIET_AT + gap + 24, kinds: [cause === 'quiet' ? 'quiet input' : 'stopped silence', HOLDING] })
    }
    // Under a quiet cause the moving table keeps it awake (rule 9); behind a stopped part it stops once it has let go (rule 8).
    push('an LFO on its threshold', { nodes: [...nodes, node('l', 'lfo', { rate: 3 })], wires: [...base.wires, 'l.uni>x.param:threshold@0.1'], kinds: cause === 'quiet' ? ['quiet input', 'a running LFO on a route', 'awake under a moving table'] : [...kinds, 'a running LFO on a route'] })
  }
  return shapes
}

/**
 * Silence and backward dormancy on one node (readings 2 and 18): a part asleep (its input quiet), its reader switched off and on while it
 * sleeps, the input back later (the wake has the fade: backward dormancy held since its last turn) or in the block the reader is back
 * in; and its reader switched off while it still counts.
 */
export const bothShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const [label, type, params] of [SHORT_DELAY, FILTER, GAIN]) {
    const nodes = [IN, node('x', type, params), node('g', 'gain'), OUT]
    const wires = ['in.out>x.in', 'x.out>g.in', 'g.out>o.in']
    const kinds = ['quiet input', 'sleep', 'silence and backward dormancy on one node']
    shapes.push({ family: 'both', name: `${label} asleep, its reader off at 50 and on at 70, its input back at 90`, nodes, wires, blocks: 120, events: [[50, 'g', 0], [70, 'g', 1]], input: gated([[0, QUIET_AT], [90, 400]]), kinds })
    shapes.push({ family: 'both', name: `${label} asleep, its reader off at 50, its input back at 70, its reader on at 90`, nodes, wires, blocks: 120, events: [[50, 'g', 0], [90, 'g', 1]], input: gated([[0, QUIET_AT], [70, 400]]), kinds })
    shapes.push({ family: 'both', name: `${label} counting, its reader off at 24 and on at 70, its input back at 90`, nodes, wires, blocks: 120, events: [[24, 'g', 0], [70, 'g', 1]], input: gated([[0, QUIET_AT], [90, 400]]), kinds })
  }
  return shapes
}

/**
 * The count after another absence (reading 12, the owner's rule of 2026-11-29): a part that counts, under each cause, kept from its turn
 * by its own switch or by a use around it, for less than its tail (its switch does not reset it: it resumes its line, its count starts
 * again at its first turn back, and it rings its tail out in full from there) and for longer (its switch resets it: never fed since, it
 * stops at its first all-silent turn after the switch's fade).
 */
export const absenceShapes = (): Shape[] => {
  const shapes: Shape[] = []
  for (const [label, type, params] of [TEN_DELAY, LOW_FILTER]) {
    const tail = tail128(type, params)
    for (const cause of ['quiet', 'stopped'] as const) {
      for (const by of ['own switch', 'use'] as const) {
        const id = by === 'use' ? 'u/x' : 'x'
        const target = by === 'use' ? 'u' : 'x'
        const off = QUIET_AT + 10
        for (const [span, on] of [['less than its tail', off + 10], ['longer than its tail', off + tail + 12]] as const) {
          const back = on + tail + 40
          const quiet = cause === 'quiet'
          shapes.push({
            family: 'absence',
            name: `${label}, ${quiet ? 'its input quiet' : 'its feeder off'} from block ${QUIET_AT} to ${back}, off by its ${by} at ${off} and on at ${on} (${span})`,
            nodes: [IN, OUT, ...(quiet ? [] : [node('s', 'gain')]), node(id, type, params)],
            wires: quiet ? [`in.out>${id}.in`, `${id}.out>o.in`] : ['in.out>o.in', 'in.out>s.in', `s.out>${id}.in`, `${id}.out>o.in`],
            blocks: back + 24,
            events: [...(quiet ? [] : ([[QUIET_AT, 's', 0], [back, 's', 1]] as const)), [off, target, 0], [on, target, 1]],
            ...(quiet ? { input: gated([[0, QUIET_AT], [back, back + 400]]) } : {}),
            kinds: [quiet ? 'quiet input' : 'stopped silence', 'sleep', by === 'use' ? 'a use while it counts' : 'own switch while it counts', span === 'less than its tail' ? 'a count restarted after another absence' : 'another absence past the tail', type],
          })
        }
      }
    }
  }
  return shapes
}

/**
 * A global producer's wake (reading 19). Only value nodes compile into the global stage (a control, a range of it), and none has a switch
 * of its own, so the producer is a control inside a use `u` (the use is per stage: the global one), read at the audio input of a gain and
 * of a filter in the voice and of a gain in the shared stage, its use switched off and on while a note sounds, and stored off and switched
 * on. Each reader stops when the control does, and sees its wake one block early: it takes one turn on the control's zeros in the block
 * the use's switch is read on in.
 */
export const globalCells = (frames: number): TwinCell[] => {
  const t = (block: number): number => at(block, frames)
  const patch = (stored: boolean): Nested =>
    flatGraph(
      [
        node('note', 'note'),
        node('osc', 'oscillator', { waveform: 0 }),
        node('env', 'envelope', { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.02 }),
        node('amp', 'gain', { gain: 0.1 }),
        node('out', 'output'),
        node('snd', 'gain', { gain: 0.5 }),
        node('d', 'delay', { time: 0.01, feedback: 0, mix: 0.5 }),
        node('after', 'gain', { gain: 0.5 }),
        node('outShared', 'output'),
        node('u/k', 'control', { value: 0.5 }),
        node('x', 'gain', { gain: 0.1 }),
        node('y', 'filter', { cutoff: 800, resonance: 4 }),
        node('yg', 'gain', { gain: 0.1 }),
        node('m', 'gain', { gain: 0.1 }),
      ],
      [
        'note.pitch>osc.param:pitch',
        'osc.out>amp.in',
        'note.gate>env.gate',
        'env.out>amp.cv',
        'amp.out>out.in',
        'amp.out>snd.in',
        'snd.out>d.in',
        'd.out>after.in',
        'after.out>outShared.in',
        'u/k.out>x.in',
        'env.out>x.cv',
        'x.out>out.in',
        'u/k.out>y.in',
        'env.out>y.param:cutoff@0.05',
        'y.out>yg.in',
        'yg.out>out.in',
        'u/k.out>m.in',
        'd.out>m.cv',
        'm.out>outShared.in',
      ],
      stored ? { u: { active: 0 } } : {},
    )
  const common = { family: 'global', graph: 'instrument' as const, frames, voices: { count: 1, lanes: 1 } }
  return [
    { ...common, name: `a global control in a use, read in the voice and the shared stage, the use off at 20 and on at 40 while a note sounds, blocks of ${frames}`, versions: [patch(false)], blocks: t(80), events: [...voiceNotes([[1, 45, 0.8], [70, 45]], t), setAt(t(20), 'u', 0), setAt(t(40), 'u', 1)], kinds: ['instrument', 'shared', 'stopped silence', 'sleep', 'a global producer\'s wake'] },
    { ...common, name: `a global control in a use stored off, read in the voice and the shared stage, the use on at 30 while a note sounds, blocks of ${frames}`, versions: [patch(true)], blocks: t(70), events: [...voiceNotes([[1, 45, 0.8], [60, 45]], t), setAt(t(30), 'u', 1)], kinds: ['instrument', 'shared', 'stopped silence', 'sleep', 'a global producer\'s wake'] },
  ]
}

const voiceNotes = (list: ReadonlyArray<readonly [number, number, number?]>, t: (block: number) => number): TwinEvent[] => list.map(([block, pitch, velocity]) => (velocity === undefined ? { block: t(block), kind: 'noteOff', pitch } : { block: t(block), kind: 'noteOn', pitch, velocity }))

/**
 * A shared-stage effect after voices that end and start again (the voice→shared boundary's target is the entry, reading 5): the effect
 * counts from the block the boundary falls quiet in, sleeps, and wakes in the first block of the next note, no block late (the voices
 * render before the shared stage); a note inside the count; two lanes; an LFO on a route to the effect (it never sleeps) and into the gain
 * after it by `cv` (that gain sleeps); an install while it sleeps, which must render as none.
 */
export const sharedCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const t = (block: number): number => at(block, frames)
  /** The shared stage: `d` (a part that is shared by its type), then `post` where given (a part made shared by what feeds it), then a gain. */
  const patch = ([, type, params]: Part, extra: readonly CellNode[] = [], wires: readonly string[] = [], post?: Part): Nested =>
    flatGraph(
      [
        node('note', 'note'),
        node('osc', 'oscillator', { waveform: 0 }),
        node('env', 'envelope', { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.02 }),
        node('amp', 'gain', { gain: 0.1 }),
        node('out', 'output'),
        node('snd', 'gain', { gain: 0.5 }),
        node('d', type, params),
        ...(post === undefined ? [] : [node('p', post[1], post[2])]),
        node('after', 'gain', { gain: 0.5 }),
        node('outShared', 'output'),
        ...extra,
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in', 'amp.out>snd.in', 'snd.out>d.in', ...(post === undefined ? ['d.out>after.in'] : ['d.out>p.in', 'p.out>after.in']), 'after.out>outShared.in', ...wires],
    )
  const common = { family: 'shared', graph: 'instrument' as const, frames }
  const shapes: ReadonlyArray<readonly [string, Part, Part | undefined]> = [
    [TEN_DELAY[0], TEN_DELAY, undefined],
    [SHORT_DELAY[0], SHORT_DELAY, undefined],
    [COMPRESSOR[0], COMPRESSOR, undefined],
    [FAST_COMPRESSOR[0], FAST_COMPRESSOR, undefined],
    [REVERB[0], REVERB, undefined],
    ['a short delay into a resonant filter', SHORT_DELAY, FILTER],
  ]
  for (const [label, part, post] of shapes) {
    const tail = part === FAST_COMPRESSOR ? LET_GO_ROOM : tail128(part[1], part[2]) + (post === undefined ? 0 : tail128(post[1], post[2]))
    const holds = part === COMPRESSOR
    // The voice ends about 25 blocks after its note-off (its release, then 50 ms under −80 dB).
    for (const [when, again] of [['inside its count', 8 + 12 + Math.floor(tail / 2)], ['while it sleeps', 8 + 40 + tail + 20]] as const) {
      if (when === 'inside its count' && tail < 30) continue
      cells.push({ ...common, name: `${label} in the shared stage after a voice that ends, the next note ${holds ? 'before it has let go' : when}, blocks of ${frames}`, versions: [patch(part, [], [], post)], blocks: t(again + 40), voices: { count: 2, lanes: 1 }, events: voiceNotes([[1, 45, 0.8], [8, 45], [again, 52, 0.8], [again + 6, 52]], t), kinds: ['instrument', 'shared', 'sleep', 'a shared effect after voices that end', ...(holds ? [HOLDING] : when === 'while it sleeps' ? ['a voice from silence while a shared effect sleeps'] : ['a note inside the shared effect\'s count'])] })
    }
  }
  // Two lanes, two notes overlapping, then a long silence and a chord.
  cells.push({ ...common, name: `a delay in the shared stage after two voices of two lanes, a chord while it sleeps, blocks of ${frames}`, versions: [patch(TEN_DELAY)], blocks: t(230), voices: { count: 3, lanes: 2 }, events: voiceNotes([[1, 45, 0.8], [4, 52, 0.5], [10, 45], [14, 52], [180, 45, 0.8], [180, 57, 0.6], [190, 45], [190, 57]], t), kinds: ['instrument', 'shared', 'sleep', 'lanes', 'a shared effect after voices that end', 'a voice from silence while a shared effect sleeps'] })
  // An LFO on a route to the shared filter's cutoff (it never sleeps: a quiet cause, a table that moves), and into the last gain's cv.
  // The LFO's retrigger input reads the shared delay, which puts it in the shared stage (a voice's would stop with its voice); the
  // delay's output never reaches the gate's level.
  cells.push({ ...common, name: `a filter in the shared stage with an LFO on its cutoff, after a voice that ends, blocks of ${frames}`, versions: [patch(SHORT_DELAY, [node('l', 'lfo', { rate: 3 })], ['d.out>l.gate', 'l.out>p.param:cutoff@0.05'], FILTER)], blocks: t(150), voices: { count: 2, lanes: 1 }, events: voiceNotes([[1, 45, 0.8], [8, 45], [110, 52, 0.8], [116, 52]], t), kinds: ['instrument', 'shared', 'a running LFO on a route', 'awake under a moving table'] })
  cells.push({ ...common, name: `a delay in the shared stage, an LFO into the cv of the gain after it, after a voice that ends, blocks of ${frames}`, versions: [patch(SHORT_DELAY, [node('l', 'lfo', { rate: 3 })], ['d.out>l.gate', 'l.out>after.cv'])], blocks: t(150), voices: { count: 2, lanes: 1 }, events: voiceNotes([[1, 45, 0.8], [8, 45], [110, 52, 0.8], [116, 52]], t), kinds: ['instrument', 'shared', 'sleep', 'a modulator behind a sleeper'] })
  // An LFO of the voices on a route to the shared compressor's threshold: the LFO ends with the voice, so the table moves in a last block
  // and then holds still, and the stop waits a turn. The check then holds the compressor by its gain reduction (both cells as in `reductionShapes`).
  const lfoOnThreshold: TwinCell = { ...common, name: `a compressor in the shared stage, a voice's LFO on its threshold, after a voice that ends, blocks of ${frames}`, versions: [patch(['a compressor', 'compressor', { threshold: -50, ratio: 10 }], [node('l', 'lfo', { rate: 5 })], ['l.uni>d.param:threshold@0.1'])], blocks: t(240), voices: { count: 1, lanes: 1 }, events: voiceNotes([[1, 45, 0.8], [8, 45], [200, 52, 0.8], [206, 52]], t), kinds: ['instrument', 'shared', 'sleep', 'a shared effect after voices that end', COUNTED_FIRST] }
  cells.push({ ...lfoOnThreshold, kinds: [...lfoOnThreshold.kinds, HOLDING] }, { ...lfoOnThreshold, name: `${lfoOnThreshold.name}, atRest not answered`, kinds: [...lfoOnThreshold.kinds, 'held past its deadline by the check', HELD_BY_UNREAD], forgets: true })
  // An install while the shared delay sleeps (a loose LFO), then a note: as no install.
  const plain = `a delay in the shared stage asleep, no install, the next note, blocks of ${frames}`
  const events = voiceNotes([[1, 45, 0.8], [8, 45], [150, 52, 0.8], [156, 52]], t)
  cells.push({ ...common, name: plain, versions: [patch(TEN_DELAY)], blocks: t(190), voices: { count: 1, lanes: 1 }, events, kinds: ['instrument', 'shared', 'sleep', 'a voice from silence while a shared effect sleeps'] })
  cells.push({ ...common, name: `a delay in the shared stage asleep, an install, the next note, blocks of ${frames}`, versions: [patch(TEN_DELAY), patch(TEN_DELAY, [node('loose', 'lfo')], ['note.pitch>loose.param:rate'])], blocks: t(190), voices: { count: 1, lanes: 1 }, events: [...events, { block: t(120), kind: 'install', version: 1 }], kinds: ['instrument', 'shared', 'sleep', 'install', 'an install while it sleeps', 'a voice from silence while a shared effect sleeps'], sameAs: plain })
  return cells
}

/**
 * Velocity layers whose filters have no switch binding of their own (the step's case): each layer an oscillator switched by the note's
 * velocity into a filter with a long tail. In a voice from silence the other layer's filter runs the first block and is stopped from the
 * second; after a note that fed it, in the same voice, it counts its tail from the next note's first block (reading 4).
 */
export const layerCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const t = (block: number): number => at(block, frames)
  const patch = flatGraph(
    [
      node('note', 'note'),
      node('cA', 'compare'),
      node('cB', 'compare', { a: 0.5 }),
      node('oscA', 'oscillator', { waveform: 0 }),
      node('fA', 'filter', { cutoff: 300, resonance: 20 }),
      node('oscB', 'oscillator', { waveform: 0 }),
      node('fB', 'filter', { cutoff: 200, resonance: 20 }),
      node('env', 'envelope', { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.02 }),
      node('amp', 'gain', { gain: 0.1 }),
      node('out', 'output'),
    ],
    ['note.velocity>cA.a', 'note.velocity>cB.param:b', 'note.pitch>oscA.param:pitch', 'oscA.out>fA.in', 'fA.out>amp.in', 'cA.out>oscA.param:active', 'note.pitch>oscB.param:pitch', 'oscB.out>fB.in', 'fB.out>amp.in', 'cB.out>oscB.param:active', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
  )
  const common = { family: 'layers', graph: 'instrument' as const, versions: [patch], frames }
  cells.push({ ...common, name: `velocity layers with filters of their own: one soft note in a new instrument, blocks of ${frames}`, blocks: t(40), voices: { count: 1, lanes: 1 }, events: voiceNotes([[1, 45, 0.3], [30, 45]], t), kinds: ['instrument', 'velocity layers', 'never fed', 'the other layer\'s filter in a voice from silence', 'sleep'] })
  cells.push({ ...common, name: `velocity layers with filters of their own: a loud and a soft note in two voices of two lanes, blocks of ${frames}`, blocks: t(40), voices: { count: 2, lanes: 2 }, events: voiceNotes([[1, 45, 0.8], [1, 52, 0.3], [30, 45], [30, 52]], t), kinds: ['instrument', 'velocity layers', 'never fed', 'the other layer\'s filter in a voice from silence', 'lanes', 'sleep'] })
  // A soft note (layer B), the voice ended by itself, a loud note (layer A) in the same voice: B's filter, fed in the first note and
  // running when the voice ended (not reset at the start), is no longer fed at the start (reading 4): it runs one block, not its tail.
  cells.push({ ...common, name: `velocity layers with filters of their own: a soft note, the voice ended by itself, a loud note in the same voice, blocks of ${frames}`, blocks: t(240), voices: { count: 1, lanes: 1 }, events: voiceNotes([[1, 45, 0.3], [10, 45], [60, 45, 0.8], [230, 45]], t), kinds: ['instrument', 'velocity layers', 'fed cleared at a voice\'s start', 'sleep'] })
  cells.push({ ...common, name: `velocity layers with filters of their own: a loud note, the voice idle, a soft note in the same voice, blocks of ${frames}`, blocks: t(240), voices: { count: 1, lanes: 1 }, events: voiceNotes([[1, 45, 0.8], [10, 45], [60, 45, 0.3], [230, 45]], t), kinds: ['instrument', 'velocity layers', 'a count from a voice\'s start', 'sleep'] })
  return cells
}

/** Every cell for the stop by silence at blocks of 128 and 37, and a few at blocks of 1. */
export const silenceCells = (): TwinCell[] => [
  ...[128, 37].flatMap((frames) => [
    ...[...quietShapes(), ...stoppedShapes(), ...parameterShapes(), ...neverFedShapes(), ...neverShapes(), ...modulatorShapes(), ...thresholdShapes(), ...checkShapes(), ...installCheckShapes(), ...reductionShapes(), ...letGoShapes(), ...installShapes(), ...bothShapes(), ...absenceShapes()].map((shape) => cellOf(shape, frames)),
    ...sharedCells(frames),
    ...layerCells(frames),
    ...globalCells(frames),
  ]),
  ...[...quietShapes(true), ...stoppedShapes(true)].map((shape) => ({ ...cellOf(shape, 1), kinds: [...shape.kinds, 'blocks of 1'] })),
]

/** Every cell of the twin: step 6's and the stop by silence's. */
export const everyCell = (): TwinCell[] => [...allCells(), ...silenceCells()]
