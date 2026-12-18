import { CHANNEL_SCOPE, NO_SCOPE, type NoteEvents, SOURCE_SCOPE } from './note-events'
import { ROOT_PATH_HI, ROOT_PATH_LO } from './note-path'
import type { NoteEvent, NoteIdentity, NoteScope } from './types'

/*
 * Identities compared, on rows (the engine) and on objects (the tests and tools). Two identities are the same note when every field
 * is (I4a decision 17); a note without one (a legacy caller's) is matched by its pitch, and never with one that has an identity.
 */

/** Whether row `a` of `left` and row `b` of `right` are the same note: both identified with every field equal, or neither and the same pitch. */
export const sameRow = (left: NoteEvents, a: number, right: NoteEvents, b: number): boolean => {
  const identified = left.identified[a] as number
  if (identified !== right.identified[b]) return false
  if (identified === 0) return left.pitch[a] === right.pitch[b]
  return (
    left.source[a] === right.source[b] &&
    left.channel[a] === right.channel[b] &&
    left.origin[a] === right.origin[b] &&
    left.place[a] === right.place[b] &&
    left.pathHi[a] === right.pathHi[b] &&
    left.pathLo[a] === right.pathLo[b]
  )
}

/**
 * Whether a note whose identity flag is `identified` and whose source and channel are `source` and `channel` is in a scope (`scope` one
 * of `NO_SCOPE`, `SOURCE_SCOPE`, `CHANNEL_SCOPE`, with `scopeSource` and `scopeChannel`): everything is in no scope, and only an
 * identified note in a source's.
 */
export const inScope = (identified: number, source: number, channel: number, scope: number, scopeSource: number, scopeChannel: number): boolean =>
  scope === NO_SCOPE || (identified === 1 && source === scopeSource && (scope === SOURCE_SCOPE || channel === scopeChannel))

/** Whether row `row` of `list` (a note) is in the scope of row `scopeRow` of `scopes` (an everything-off). */
export const rowInScope = (list: NoteEvents, row: number, scopes: NoteEvents, scopeRow: number): boolean =>
  inScope(list.identified[row] as number, list.source[row] as number, list.channel[row] as number, scopes.identified[scopeRow] as number, scopes.source[scopeRow] as number, scopes.channel[scopeRow] as number)

/** A scope as its kind (`NO_SCOPE`, `SOURCE_SCOPE`, `CHANNEL_SCOPE`). */
export const scopeKind = (scope?: NoteScope): number => (scope === undefined ? NO_SCOPE : scope.channel === undefined ? SOURCE_SCOPE : CHANNEL_SCOPE)

/** A key that is the same for two events exactly when they are the same note (for the tests and tools; allocates). */
export const noteKey = (event: { readonly pitch: number; readonly identity?: NoteIdentity }): string =>
  event.identity
    ? JSON.stringify([event.identity.source, event.identity.channel, event.identity.origin, event.identity.place, event.identity.pathHi ?? ROOT_PATH_HI, event.identity.pathLo ?? ROOT_PATH_LO])
    : String(event.pitch)

/** Whether two identities are the same note (a path left out is the root's). */
export const sameNote = (a: NoteIdentity, b: NoteIdentity): boolean =>
  a === b ||
  (a.source === b.source &&
    a.channel === b.channel &&
    a.origin === b.origin &&
    a.place === b.place &&
    (a.pathHi ?? ROOT_PATH_HI) === (b.pathHi ?? ROOT_PATH_HI) &&
    (a.pathLo ?? ROOT_PATH_LO) === (b.pathLo ?? ROOT_PATH_LO))

export const inNoteScope = (identity: NoteIdentity | undefined, scope?: NoteScope): boolean =>
  !scope || (!!identity && identity.source === scope.source && (scope.channel === undefined || identity.channel === scope.channel))

export const eventInScope = (event: NoteEvent, scope?: NoteScope): boolean =>
  event.kind !== 'allOff' && inNoteScope(event.identity, scope)
