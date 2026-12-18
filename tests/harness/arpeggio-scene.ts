import { createClip, createDefaultNoteGraph, createNote, exampleProjects } from '../../src/core'
import type { InstrumentTrack, Note, Project } from '../../src/core'

/*
 * The CPU harness's arpeggio scene (I4a step 5, whole blocks): an arpeggio in 32nd notes on one track beside eight held pads. Before
 * I4a every note event of any track split every track's render, its insert graph and the master there; with whole blocks only the
 * arpeggio's own instrument splits its global and voice stages. Glass Rain's *Arp* plays a bar of 32nd notes, each a 64th long, so an
 * on and an off each split, through the plain note graph (its own arpeggiator left out: the clip is the arpeggio); eight copies of its
 * *Pad* each hold a four-note chord through the bar, with the project's returns and master. One scene, launched as the others are.
 */

/** The pitches the arpeggio walks, a bar of 32nd notes over and over. */
const ARPEGGIO = [60, 63, 67, 70, 72, 70, 67, 63]

/** A chord per pad, each held through the bar. */
const CHORDS = [
  [48, 55, 60, 63],
  [50, 57, 62, 65],
  [51, 58, 63, 67],
  [53, 60, 65, 68],
  [55, 62, 67, 70],
  [56, 63, 68, 72],
  [58, 65, 70, 74],
  [60, 67, 72, 75],
]

const BAR = 4

export const createArpeggioScene = (): Project => {
  const glassRain = exampleProjects.find(({ id }) => id === 'glass-rain')!.create()
  const trackOf = (id: string): InstrumentTrack => glassRain.tracks.find((track) => track.id === id) as InstrumentTrack
  const arp = trackOf('arp')
  const pad = trackOf('pad')
  const notes: Note[] = Array.from({ length: 8 * BAR }, (_, i) => createNote(ARPEGGIO[i % ARPEGGIO.length]!, i / 8, 1 / 16, 0.8))
  const arpeggio: InstrumentTrack = { ...arp, noteGraph: createDefaultNoteGraph(), clips: [{ ...createClip('32nds', BAR, notes), id: 'arpeggio-clip' }] }
  const pads = CHORDS.map((chord, n): InstrumentTrack => ({
    ...pad,
    id: `pad-${n + 1}`,
    name: `Pad ${n + 1}`,
    clips: [{ ...createClip(`chord ${n + 1}`, BAR, chord.map((pitch) => createNote(pitch, 0, BAR, 0.6))), id: `pad-${n + 1}-clip` }],
  }))
  const returns = glassRain.tracks.filter((track) => track.kind === 'return')
  return { ...glassRain, tracks: [arpeggio, ...pads, ...returns], sceneCount: 1, sceneNames: ['32nds and pads'] }
}
