import type { NoteEvent, NoteIdentity, NoteScope } from './types'

export const noteKey = (event: { readonly pitch: number; readonly identity?: NoteIdentity }): string =>
  event.identity ? JSON.stringify([event.identity.source, event.identity.channel, event.identity.id, event.identity.path ?? []]) : String(event.pitch)

/** Whether two values of a note's key are the same in its JSON (`noteKey`): a finite number by value, every non-finite one as `null`. */
const sameKeyPart = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'string' && typeof b === 'string') return a === b
  if (typeof a === 'number' && typeof b === 'number') return Number.isFinite(a) ? a === b : !Number.isFinite(b)
  return JSON.stringify([a]) === JSON.stringify([b])
}

const NO_PATH: readonly (string | number)[] = []

/** Whether two identities are the same note, as `noteKey` compares them, without building the keys. */
export const sameNote = (a: NoteIdentity, b: NoteIdentity): boolean => {
  if (a === b) return true
  if (!sameKeyPart(a.source, b.source) || !sameKeyPart(a.channel, b.channel) || !sameKeyPart(a.id, b.id)) return false
  const left = a.path ?? NO_PATH, right = b.path ?? NO_PATH
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) if (!sameKeyPart(left[i], right[i])) return false
  return true
}

export const inNoteScope = (identity: NoteIdentity | undefined, scope?: NoteScope): boolean =>
  !scope || (!!identity && identity.source === scope.source && (scope.channel === undefined || identity.channel === scope.channel))

/** Deterministic child identity for transformed and generated events. */
export const childIdentity = (identity: NoteIdentity | undefined, child: string | number): { identity?: NoteIdentity } =>
  identity ? { identity: { ...identity, path: [...(identity.path ?? []), child] } } : {}

export const eventInScope = (event: NoteEvent, scope?: NoteScope): boolean =>
  event.kind !== 'allOff' && inNoteScope(event.identity, scope)
