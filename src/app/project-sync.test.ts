import { afterEach, expect, it, vi } from 'vitest'
import type { AudioHost } from '@audio'
import { useControlStore, usePersistenceStore, useStatusStore, watchOwner } from '@state'
import { connectEngine } from './project-sync'

let disconnect: (() => void) | undefined
afterEach(() => {
  disconnect?.()
  disconnect = undefined
  useControlStore.setState({ overrides: [], playback: [] })
  useStatusStore.setState({ status: null, audioFailure: null })
})

it('keeps startup failure visible in app state and unsubscribes on disconnect', () => {
  const failureListeners = new Set<(error: Error) => void>()
  const host = {
    send: vi.fn(),
    recordingPosition: () => undefined,
    onStatus: () => () => {},
    onFailure: (listener: (error: Error) => void) => {
      failureListeners.add(listener)
      return () => failureListeners.delete(listener)
    },
  } as unknown as AudioHost
  disconnect = connectEngine(host)

  for (const listener of failureListeners) listener(new Error('prepare failed'))
  expect(useStatusStore.getState().audioFailure).toBe('Audio failed to start—reload to retry')
  usePersistenceStore.getState().notify('error', 'Another error')
  expect(useStatusStore.getState().audioFailure).toBe('Audio failed to start—reload to retry')

  disconnect()
  disconnect = undefined
  useStatusStore.getState().setAudioFailure('')
  for (const listener of failureListeners) listener(new Error('late failure'))
  expect(useStatusStore.getState().audioFailure).toBe('')
})

it('asks the engine for the watched owner\'s modulated parameters while a view shows them, and for none after', () => {
  const host = { send: vi.fn(), recordingPosition: () => undefined, onStatus: () => () => {}, onFailure: () => () => {} } as unknown as AudioHost
  const asked = () => vi.mocked(host.send).mock.calls.map(([command]) => command).filter((command) => command.type === 'engine/watchParams')
  const early = watchOwner('a')
  disconnect = connectEngine(host)
  expect(asked()).toEqual([{ type: 'engine/watchParams', owner: 'a' }]) // a view open before the engine connects
  const later = watchOwner('b')
  later()
  early()
  expect(asked()).toEqual([
    { type: 'engine/watchParams', owner: 'a' },
    { type: 'engine/watchParams', owner: 'b' },
    { type: 'engine/watchParams', owner: 'a' },
    { type: 'engine/watchParams', owner: null },
  ])
})
