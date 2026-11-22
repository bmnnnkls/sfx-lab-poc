import { documented, withActive } from '../dsp'
import { arpeggiatorEffect } from './arpeggiator'
import { echoEffect } from './echo'
import { chordEffect, scaleLockEffect, transposeEffect, velocityEffect } from './effects'
import { noteNodeDocs } from './node-docs'
import { clipNotesNode, noteOutNode, rangeSplitNode, trackNotesNode } from './nodes'
import type { NoteNodeDefinition } from './types'

/** Every kind of node the note graph knows: where notes come from, where they go, and what happens in between. */
const plainNoteDefinitions: readonly NoteNodeDefinition[] = [
  clipNotesNode,
  trackNotesNode,
  scaleLockEffect,
  transposeEffect,
  chordEffect,
  velocityEffect,
  arpeggiatorEffect,
  echoEffect,
  rangeSplitNode,
  noteOutNode,
]

/** With their words attached, and the `active` switch appended last to the effects (`withActive`; ADR-0008 rule 1). */
export const noteNodeDefinitions: readonly NoteNodeDefinition[] = plainNoteDefinitions.map((definition) => withActive(documented(definition, noteNodeDocs[definition.type])))

const byType = new Map(noteNodeDefinitions.map((definition) => [definition.type, definition]))

export const findNoteNode = (type: string): NoteNodeDefinition | undefined => byType.get(type)
