import { afterAll, describe, expect, it, vi } from 'vitest'
import { type NoteEvent, type NoteEvents, noteKey } from '../../src/core/session'
import { TrackRuntime } from '../../src/core/engine/track-runtime'
import { SLOW } from '../../src/core/examples/test-helpers'
import { referenceRenders, renderReference } from '../harness/references'

/*
 * Note identities over the shipped content (I4a decision 17; the I4a plan's step 6): every render of the reference set (both
 * examples' scenes, the demo project's, the Starters' tracks and the Factory's items) bounced as the golden check bounces it, with
 * every note each instrument track runs taken as it runs (`TrackRuntime.apply`). On every track:
 *
 * * two different notes never share an identity: no note-on's identity is the identity of an earlier note-on on that track (a looping
 *   clip's passes, an arpeggiator's steps, an echo's repeats, a chord's notes are each their own note);
 * * a note-off ends a note that was started: its identity is a note-on's (an effect's children and the merger keep the pairs);
 * * the children of one note (the notes that share its source, channel and origin numbers, a clip note and its arpeggio steps, echo
 *   repeats and chord notes) all have different paths, the note's own among them when it is heard too (`note-path.ts`).
 *
 * Run: npm run golden (with GOLDEN=1, as the reference check).
 */

const armed = Boolean(process.env.GOLDEN)

/** What every reference render played, for the totals at the end. */
const totals = { notes: 0, families: 0, children: 0 }

describe.runIf(armed)('note identities over the shipped content', () => {
  if (!armed) return
  afterAll(() => {
    // The sweep reached notes that effects made: families of more than one note.
    expect(totals.children).toBeGreaterThan(0)
    process.stdout.write(`\nNote identities: ${totals.notes} note-ons, ${totals.families} families of more than one note, ${totals.children} notes in them, none shared.\n`)
  })

  for (const spec of referenceRenders()) {
    it(spec.id, { timeout: SLOW }, () => {
      const played = new Map<string, NoteEvent[]>()
      const original = TrackRuntime.prototype.apply
      const spy = vi.spyOn(TrackRuntime.prototype, 'apply').mockImplementation(function (this: TrackRuntime, events: NoteEvents, row: number) {
        const trackId = (this as unknown as { trackId: string }).trackId
        let notes = played.get(trackId)
        if (!notes) played.set(trackId, (notes = []))
        notes.push(events.eventAt(row))
        original.call(this, events, row)
      })
      try {
        renderReference(spec)
      } finally {
        spy.mockRestore()
      }
      for (const [trackId, notes] of played) {
        const started = new Set<string>()
        const families = new Map<string, Set<string>>()
        for (const event of notes) {
          if (event.kind === 'allOff') continue
          expect(event.identity, `${trackId}: a note without an identity`).toBeDefined()
          const key = noteKey(event)
          if (event.kind === 'noteOn') {
            expect(started.has(key), `${trackId}: a second note-on of ${key} at beat ${event.beat}`).toBe(false)
            started.add(key)
            const { source, channel, origin, place } = event.identity!
            const family = JSON.stringify([source, channel, origin, place])
            const paths = families.get(family) ?? new Set<string>()
            paths.add(JSON.stringify([event.identity!.pathHi, event.identity!.pathLo]))
            families.set(family, paths)
            totals.notes++
          } else expect(started.has(key), `${trackId}: a note-off of ${key} at beat ${event.beat} that no note-on started`).toBe(true)
        }
        for (const paths of families.values()) {
          if (paths.size < 2) continue
          totals.families++
          totals.children += paths.size
        }
      }
    })
  }
})
