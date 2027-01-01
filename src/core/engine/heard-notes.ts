import { NoteGraph } from '../notefx'
import { type ModuleLibrary, type Patch, engineNoteGraph } from '../patch'
import type { Clip } from '../project'
import { DEFAULT_BEATS_PER_BAR } from '../shared'
import { ClipLauncher, NoteEvents, noteKey, inNoteScope, type NoteIdentity, type NoteEvent } from '../session'

/** The source number the preview's clip notes carry: the preview's own engine-free run, where no other source plays. */
const PREVIEW_SOURCE = 1

/** A note as the instrument receives it: after the clip player and every MIDI effect. */
export interface HeardNote {
  readonly pitch: number
  readonly velocity: number
  /** Beats from the start of the clip's loop. */
  readonly start: number
  readonly duration: number
}

/**
 * What the instrument hears while `clip` loops through the note `graph`, for display: the same clip player and the
 * same graph the engine runs, so the preview cannot disagree with the sound. It runs two passes and
 * reports the second, so what a note leaves behind (echo repeats, an arpeggio) at the end of one pass is shown
 * where it lands in the next. Notes still sounding at the very end are cut there.
 */
export const heardNotes = (clip: Clip, graph: Patch, modules: ModuleLibrary = []): HeardNote[] => {
  const length = clip.lengthBeats
  const end = length * 2

  // Launched at beat 0, which is on every bar line, so the bar length does not matter here.
  const launcher = new ClipLauncher(DEFAULT_BEATS_PER_BAR, PREVIEW_SOURCE)
  launcher.launch(clip)
  // Numbered 0 (`NoteGraph.owner`), no track's number: it runs alone, and no other graph's notes meet its own.
  const noteGraph = new NoteGraph()
  noteGraph.sync(engineNoteGraph(graph, modules))
  // Notes taken from other tracks are not part of this preview: it shows this track's own clip through its graph.
  const events = noteGraph.process(NoteEvents.from(launcher.collectEvents(0, end)), 0, end, new Map()).toArray()

  const open = new Map<string, { pitch: number; start: number; velocity: number; identity?: NoteIdentity }>()
  const notes: HeardNote[] = []
  const close = (pitch: number, at: number, start: number, velocity: number) => {
    if (start >= length) notes.push({ pitch, velocity, start: start - length, duration: Math.max(0.01, at - start) })
  }
  const finish = (event: NoteEvent) => {
    if (event.kind === 'noteOn') {
      open.set(noteKey(event), { pitch: event.pitch, start: event.beat, velocity: event.velocity, identity: event.identity })
    } else if (event.kind === 'noteOff') {
      const note = open.get(noteKey(event))
      open.delete(noteKey(event))
      if (note) close(event.pitch, event.beat, note.start, note.velocity)
    } else {
      for (const [key, note] of open) if (inNoteScope(note.identity, event.scope)) {
        close(note.pitch, event.beat, note.start, note.velocity)
        open.delete(key)
      }
    }
  }
  for (const event of events) finish(event)
  for (const note of open.values()) close(note.pitch, end, note.start, note.velocity)

  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
}
