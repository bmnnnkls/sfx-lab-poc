import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { test, expect, libraryPanel, openView, treeRow } from '../support/fixtures'

/**
 * What the build on `main` leaves in a browser, made with its code: the project and the catalog by
 * `scripts/make-v2-library-fixtures.ts`, the keys an ordinary visit writes by `scripts/capture-main-visit-storage.ts`.
 */
const fixture = (name: string) => readFile(new URL(`../../../src/storage/fixtures/${name}`, import.meta.url), 'utf8')

const SEED_PAGE = '/old-site-storage'
/** What the Library writes in the old catalog's place: `emptyLibrary()` at catalog version 3. */
const EMPTY_CATALOG_V3 = { version: 3, folders: [], items: [], revisions: [], samples: [] }

/**
 * Stores what main's build stores, from a page of the app's origin that runs no app, so nothing reads the storage or
 * opens the database before it is all there: the keys of an ordinary visit (the layout, the graph editor's view, that
 * the visitor was welcomed), the autosave under `sfxlab:project`, and the catalog under `current` in main's database
 * (version 3, its three stores).
 */
const seedOldSite = async (page: Page, visit: Record<string, string>, project: string, catalog: unknown) => {
  await page.route(`**${SEED_PAGE}`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Old site</title>' }))
  await page.goto(SEED_PAGE)
  await page.evaluate(async ({ visit, project, catalog }) => {
    for (const [key, value] of Object.entries(visit)) localStorage.setItem(key, value)
    localStorage.setItem('sfxlab:project', project)
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('sfxlab', 3)
      request.onupgradeneeded = () => { for (const store of ['samples', 'catalog', 'sample-edits']) request.result.createObjectStore(store) }
      request.onsuccess = () => {
        const tx = request.result.transaction('catalog', 'readwrite')
        tx.objectStore('catalog').put(catalog, 'current')
        tx.oncomplete = () => { request.result.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
      request.onerror = () => reject(request.error)
    })
  }, { visit, project, catalog })
  await page.unroute(`**${SEED_PAGE}`)
}

const storedCatalog = (page: Page, key: string) => page.evaluate((key) => new Promise<unknown>((resolve, reject) => {
  const request = indexedDB.open('sfxlab')
  request.onsuccess = () => {
    const read = request.result.transaction('catalog').objectStore('catalog').get(key)
    read.onsuccess = () => { request.result.close(); resolve(read.result) }
    read.onerror = () => reject(read.error)
  }
  request.onerror = () => reject(request.error)
}), key)

const slot = (page: Page, key: string) => page.evaluate((key) => localStorage.getItem(key), key)

test('a visitor of the old site: the v15 project is refused and kept, the v2 library set aside, and the app opens', async ({ page }) => {
  const project = await fixture('project-v15-main.json')
  const catalog = JSON.parse(await fixture('catalog-v2-main.json')) as unknown
  const visit = JSON.parse(await fixture('local-storage-main.json')) as Record<string, string>
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await seedOldSite(page, visit, project, catalog)

  await page.goto('/')
  // The app opens: the workbench is there.
  await expect(page.getByLabel('Project name')).toBeVisible()
  await expect(await openView(page, 'Session')).toBeVisible()

  // The refusal, where a failed load is shown: a toast that stays until it is dismissed.
  const refusal = page.getByRole('status').filter({ hasText: 'Your saved project could not be read' })
  await expect(refusal).toHaveText(
    'Your saved project could not be read (The file was saved by an older version of SFX Lab (format v15); this version reads v16 only.). A copy was kept; starting with the demo project.',
  )
  await expect(refusal).not.toContainText(/release/i)

  // The project is the demo project, not the visitor's.
  await expect(page.getByLabel('Project name')).toHaveValue('Demo project')

  // The refused text is kept as it was, under the quarantine key; the backup slot and the current one are empty.
  expect(await slot(page, 'sfxlab:corrupt')).toBe(project)
  expect(await slot(page, 'sfxlab:backup')).toBeNull()
  expect(await slot(page, 'sfxlab:project')).toBeNull()

  // The catalog is set aside when the Library first reads it: the Factory, and nothing of the old catalog.
  await openView(page, 'Library')
  const panel = libraryPanel(page)
  await expect(treeRow(panel, 'Factory')).toHaveAccessibleName('Factory, 50 items')
  await expect(treeRow(panel, 'My library')).toHaveAccessibleName('My library')
  await expect(treeRow(panel, 'Main synth')).toHaveCount(0)
  await expect(treeRow(panel, 'Main')).toHaveCount(0)
  // The tree can show an empty library before the read's transaction is done: wait for what it writes.
  await expect.poll(() => storedCatalog(page, 'pre-v3')).toEqual(catalog)
  await expect.poll(() => storedCatalog(page, 'current')).toEqual(EMPTY_CATALOG_V3)
  expect(pageErrors).toEqual([])

  // A reload finds no saved project: the app opens on the flagship example, as with no saved project, with no
  // refusal and no welcome (main's visit was welcomed), and what was kept stays.
  await page.reload()
  await expect(page.getByLabel('Project name')).toHaveValue('Low Light')
  await expect(page.getByRole('status').filter({ hasText: 'could not be read' })).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Welcome' })).toHaveCount(0)
  expect(await slot(page, 'sfxlab:welcomed')).toBe('1')
  expect(await slot(page, 'sfxlab:corrupt')).toBe(project)
  expect(await slot(page, 'sfxlab:backup')).toBeNull()
  expect(await storedCatalog(page, 'pre-v3')).toEqual(catalog)
  expect(await storedCatalog(page, 'current')).toEqual(EMPTY_CATALOG_V3)
  expect(pageErrors).toEqual([])
})
