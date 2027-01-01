import { useEffect } from 'react'
import { create } from 'zustand'

/** One view's request: a record of its own, so closing the view removes that entry and no other of the same owner. */
interface Watch {
  readonly owner: string
}

/**
 * The requests of the views that show an owner's (a track's or a group's id, `master`) modulated parameters, in the order they
 * opened. The engine reports one owner (`engine/watchParams`): the last asked for, and none once every view has closed.
 */
export const useWatchStore = create<{ readonly watches: readonly Watch[] }>(() => ({ watches: [] }))

/** The owner the engine should report: the one asked for last, null for none. */
export const watchedOwner = (state: { readonly watches: readonly Watch[] }): string | null => state.watches[state.watches.length - 1]?.owner ?? null

/** Asks for `owner`'s modulated parameters; the function it returns takes back that request, and only that one. */
export const watchOwner = (owner: string): (() => void) => {
  const watch: Watch = { owner }
  useWatchStore.setState((state) => ({ watches: [...state.watches, watch] }))
  return () => useWatchStore.setState((state) => (state.watches.includes(watch) ? { watches: state.watches.filter((entry) => entry !== watch) } : state))
}

/** Asks for `owner`'s modulated parameters while the calling view is open (null: none, as for a note graph, which has no routes). */
export const useWatchParams = (owner: string | null): void => {
  useEffect(() => (owner === null ? undefined : watchOwner(owner)), [owner])
}
