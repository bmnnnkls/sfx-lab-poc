import type { NoteEvents } from './note-events'

/**
 * A note's path (I4a decision 17): 64 bits, two 32-bit halves in a row's `pathHi` and `pathLo`, into which a note effect mixes a token
 * for each child it makes, so the children of one note are told apart and from it. A note from a clip, a region or a key starts at
 * the root path; a token is a few 32-bit words, its kind first (`TOKEN_ROUTE` …), and the kind fixes how many follow.
 *
 * Each word goes into each half by `h ← f(h ⊕ w)`, `f` a bijection of 32-bit integers (the high half: Murmur3's finaliser; the low half:
 * the word first multiplied by an odd constant, then the "lowbias32" finaliser, so the two halves mix differently). What holds exactly,
 * in each half: one token on two different parents gives two different children (for a fixed token each half's update is a bijection
 * of the state), and two tokens of one kind on one parent that differ in one word only give two different children (an interval's
 * index, a route's output, an echo's repeat at one beat, and the graph a route leaves: two effects at the same place in two tracks' note
 * graphs differ only in their graph's number, so one note through both, joined again in a third track, is two notes there). Tokens that
 * differ in more than one word can share a half: `mixRoute(g, 1, x)` and `mixRoute(g, 2, 0)` share the high half when `x` is the two
 * high halves' difference after the node's word; the low half, mixed with another multiplier and finaliser, differs then, and both halves
 * coincide only by chance, about 2⁻⁶⁴ (arpeggio steps and echo repeats differ in their beat's two words). A child equals its parent only
 * when the parent is a fixed point of the token's update in both halves, a chance of the same order. Two notes get the same path for
 * certain only when they are the same note that came by routes through the same effects of the same graphs, or through none: then
 * they are one note, which a merger keeps once (one voice, and its note-off ends it). A route token must name everything that tells
 * two such routes apart: a node's number alone repeats in every graph built in the same order, and a node's id repeats in a duplicated
 * track, so the token holds the graph's number, unique in an engine (`NoteGraph.owner`). Only notes with the same source, channel,
 * origin and place can share an identity at all (those are exact), that is the descendants of one note, so the chance over any
 * session is negligible; the shipped content's renders are swept for it (`tests/golden/note-identity.golden.test.ts`, which sees the
 * notes that reach an instrument, not one a merger took for another), and the paths for the tokens the effects make
 * (`note-path.test.ts`). Nothing here reads a clock or a random source (ADR-0012). The root's halves are below 2³⁰, so a value held in
 * a constant is a small integer on every V8 (one with pointer compression too).
 */
export const ROOT_PATH_HI = 0x2a09e667
export const ROOT_PATH_LO = 0x3b67ae85

/** A token's kind: the route out of an effect (its graph's number, its node's number in that graph, the output's index). */
export const TOKEN_ROUTE = 1
/** A mapping effect's child (the interval's index among the notes it maps one note to). */
export const TOKEN_INTERVAL = 2
/** An arpeggiator's step (its beat). */
export const TOKEN_ARP = 3
/** An echo's repeat (its number, the beat of the note it repeats). */
export const TOKEN_ECHO = 4

/** A token's words, filled here and mixed in by `mixWords`: no 32-bit value crosses a call (one outside a small integer's range is boxed). */
const WORDS = new Int32Array(4)
/** A beat's two 32-bit halves, read through the same bytes. */
const BEAT = new Float64Array(1)
const BEAT_WORDS = new Int32Array(BEAT.buffer)

/** Mixes `WORDS[0 … count − 1]` into row `row`'s path, in place. */
const mixWords = (list: NoteEvents, row: number, count: number): void => {
  let hi = list.pathHi[row] as number
  let lo = list.pathLo[row] as number
  for (let i = 0; i < count; i++) {
    const word = WORDS[i] as number
    let x = hi ^ word
    x ^= x >>> 16
    x = Math.imul(x, 0x85ebca6b)
    x ^= x >>> 13
    x = Math.imul(x, 0xc2b2ae35)
    x ^= x >>> 16
    hi = x | 0
    let y = lo ^ Math.imul(word, 0x9e3779b1)
    y ^= y >>> 16
    y = Math.imul(y, 0x7feb352d)
    y ^= y >>> 15
    y = Math.imul(y, 0x846ca68b)
    y ^= y >>> 16
    lo = y | 0
  }
  list.pathHi[row] = hi
  list.pathLo[row] = lo
}

/** Puts `beats[at]`'s two halves into `WORDS[first]` and `WORDS[first + 1]`; −0 as 0, as the beat's text always read. */
const beatWords = (beats: Float64Array, at: number, first: number): void => {
  const beat = beats[at] as number
  BEAT[0] = beat === 0 ? 0 : beat
  WORDS[first] = BEAT_WORDS[0] as number
  WORDS[first + 1] = BEAT_WORDS[1] as number
}

/**
 * The route a row takes out of an effect: the note graph `graph` it is in (`NoteGraph.owner`), the effect's node `node` (its number in
 * that graph) and its output `output`.
 */
export const mixRoute = (list: NoteEvents, row: number, graph: number, node: number, output: number): void => {
  WORDS[0] = TOKEN_ROUTE
  WORDS[1] = graph
  WORDS[2] = node
  WORDS[3] = output
  mixWords(list, row, 4)
}

/** A mapping effect's child `index` (the interval's place among the notes one note-on maps to). */
export const mixInterval = (list: NoteEvents, row: number, index: number): void => {
  WORDS[0] = TOKEN_INTERVAL
  WORDS[1] = index
  mixWords(list, row, 2)
}

/** An arpeggiator's step at `beats[at]`. */
export const mixArp = (list: NoteEvents, row: number, beats: Float64Array, at: number): void => {
  WORDS[0] = TOKEN_ARP
  beatWords(beats, at, 1)
  mixWords(list, row, 3)
}

/** An echo's repeat `repeat` of the note at `beats[at]`. */
export const mixEcho = (list: NoteEvents, row: number, repeat: number, beats: Float64Array, at: number): void => {
  WORDS[0] = TOKEN_ECHO
  WORDS[1] = repeat
  beatWords(beats, at, 2)
  mixWords(list, row, 4)
}
