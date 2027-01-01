/**
 * The numbers of the notes' sources (I4a decision 17), one table for the engine: each track's clips and arrangement are a source,
 * numbered when the track is added, and each live source (a keyboard, a MIDI port) when a command first names it; and the presses of
 * every live source, one count for the engine. A track's notes keep
 * their source through the note graphs that take them from it (*Track notes*), so a launch's everything-off or a seek ends only that
 * track's notes wherever they are heard, as the source strings did. Numbering is command time; a lookup of a number already given
 * allocates nothing.
 */
export class NoteSources {
  private next = 1
  /** Presses counted for the whole engine: a live source's notes reach several tracks (a press on each, and taps between them). */
  private presses = 0
  private readonly clips = new Map<string, number>()
  private readonly lives = new Map<string, number>()

  /** The source of track `trackId`'s own clips and regions. */
  clip(trackId: string): number {
    let source = this.clips.get(trackId)
    if (source === undefined) {
      source = this.next++
      this.clips.set(trackId, source)
    }
    return source
  }

  /**
   * The next press's number, the `origin` of its identity: counted for the whole engine, as the live sources are numbered, so two presses
   * of one source on two tracks are two notes where one track hears the other through a tap.
   */
  press(): number {
    return ++this.presses
  }

  /** The source of the live notes and controls `sourceId` sends (`track/noteOn`, `notes/sustain`, `notes/releaseSource`). */
  live(sourceId: string): number {
    let source = this.lives.get(sourceId)
    if (source === undefined) {
      source = this.next++
      this.lives.set(sourceId, source)
    }
    return source
  }
}
