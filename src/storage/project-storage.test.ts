import { readFileSync } from 'node:fs'
import { createDemoProject, createEmptyProject, serializeProject } from '@core'
import { CURRENT_VERSION } from '../core/persistence/format'
import { describe, expect, it } from 'vitest'
import { type KeyValueStore, createMemoryStore } from './key-value-store'
import { ProjectStorage } from './project-storage'

describe('ProjectStorage', () => {
  it('refuses an autosave below the current version with the reason, and keeps its text in quarantine', () => {
    const store = createMemoryStore()
    const old = JSON.stringify({ ...JSON.parse(serializeProject(createDemoProject())), version: CURRENT_VERSION - 1 })
    store.setItem('sfxlab:project', old)
    const storage = new ProjectStorage(store)

    expect(storage.loadCurrent()).toEqual({
      status: 'corrupt',
      error: 'The file was saved by an older version of SFX Lab (format v15); this version reads v16 only.',
    })
    expect(store.getItem('sfxlab:corrupt')).toBe(old)
    expect(store.getItem('sfxlab:project')).toBeNull()
    expect(storage.loadCurrent()).toEqual({ status: 'empty' })
  })

  it('refuses the autosave the build on main leaves, and keeps its text as it was', () => {
    // What main's autosave stores, made with its code (`scripts/make-v2-library-fixtures.ts`): the whole envelope, not one built here.
    const main = readFileSync(new URL('./fixtures/project-v15-main.json', import.meta.url), 'utf8')
    const store = createMemoryStore()
    store.setItem('sfxlab:project', main)
    const storage = new ProjectStorage(store)

    expect(storage.loadCurrent()).toEqual({
      status: 'corrupt',
      error: 'The file was saved by an older version of SFX Lab (format v15); this version reads v16 only.',
    })
    expect(store.getItem('sfxlab:corrupt')).toBe(main)
    expect(store.getItem('sfxlab:project')).toBeNull()
    expect(storage.hasBackup()).toBe(false)
    expect(storage.slotTexts()).toEqual([main])
  })

  it('reports empty storage', () => {
    expect(new ProjectStorage(createMemoryStore()).loadCurrent()).toEqual({ status: 'empty' })
  })

  it('saves and reloads the current project', () => {
    const storage = new ProjectStorage(createMemoryStore())
    const project = createDemoProject()

    expect(storage.saveCurrent(project)).toEqual({ ok: true })
    expect(storage.loadCurrent()).toEqual({ status: 'loaded', project, warnings: [] })
  })

  it('keeps the backup separate from the current project', () => {
    const storage = new ProjectStorage(createMemoryStore())
    const backup = createDemoProject()
    expect(storage.hasBackup()).toBe(false)

    storage.saveBackup(backup)
    storage.saveCurrent(createEmptyProject())

    expect(storage.hasBackup()).toBe(true)
    expect(storage.loadBackup()).toMatchObject({ status: 'loaded', project: backup })
  })

  it('quarantines unreadable data instead of losing it', () => {
    const store = createMemoryStore()
    store.setItem('sfxlab:project', '{"format":"sfx-lab-project","version":99}')
    const storage = new ProjectStorage(store)

    expect(storage.loadCurrent()).toMatchObject({ status: 'corrupt' })
    expect(store.getItem('sfxlab:corrupt')).toContain('"version":99')
    expect(storage.loadCurrent()).toEqual({ status: 'empty' })
  })

  it('reports a failed write (e.g. quota exceeded) instead of throwing', () => {
    const full: KeyValueStore = {
      ...createMemoryStore(),
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(new ProjectStorage(full).saveCurrent(createDemoProject())).toEqual({
      ok: false,
      error: 'QuotaExceededError',
    })
  })

  it('remembers that a browser has been welcomed, and never throws about it', () => {
    const store = createMemoryStore()
    expect(new ProjectStorage(store).hasWelcomed()).toBe(false)
    new ProjectStorage(store).markWelcomed()
    expect(new ProjectStorage(store).hasWelcomed()).toBe(true)

    const broken: KeyValueStore = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    }
    expect(() => new ProjectStorage(broken).markWelcomed()).not.toThrow()
    expect(new ProjectStorage(broken).hasWelcomed()).toBe(false)
  })

  it('loads what serializeProject wrote', () => {
    const store = createMemoryStore()
    store.setItem('sfxlab:project', serializeProject(createEmptyProject(), 2))
    expect(new ProjectStorage(store).loadCurrent().status).toBe('loaded')
  })
})
