import type { Page } from '@playwright/test'
import { parseProject } from '../../../src/core'
import { test, expect, expectSaved, openFileMenu } from '../support/fixtures'

/*
 * File ▸ Sound quality… (ADR-0011 rule 3): the project's setting, Normal or High, one undo step, kept across a reload; and the export
 * dialog's *Export at high quality*, off by default.
 */

const saved = async (page: Page) => {
  const parsed = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.project
}

const openQuality = async (page: Page) => {
  await openFileMenu(page)
  await page.getByRole('menuitem', { name: 'Sound quality…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sound quality', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

test('the sound quality dialog sets High, undoes in one step, and keeps the choice across a reload', async ({ page }) => {
  await page.goto('/?starter')
  let dialog = await openQuality(page)
  await expect(dialog.getByRole('radio', { name: 'Normal', exact: true })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'High', exact: true })).not.toBeChecked()

  await dialog.getByRole('radio', { name: 'High', exact: true }).check()
  await expect(dialog.getByRole('radio', { name: 'High', exact: true })).toBeChecked()
  await expectSaved(page)
  await expect.poll(async () => (await saved(page)).quality).toBe('high')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toBeHidden()

  // One undo step: back to Normal, which the file holds as no field at all.
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await saved(page)).quality).toBeUndefined()
  dialog = await openQuality(page)
  await expect(dialog.getByRole('radio', { name: 'Normal', exact: true })).toBeChecked()

  await dialog.getByRole('radio', { name: 'High', exact: true }).check()
  await expect.poll(async () => (await saved(page)).quality).toBe('high')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()

  await page.reload()
  dialog = await openQuality(page)
  await expect(dialog.getByRole('radio', { name: 'High', exact: true })).toBeChecked()
})

test('the export dialog offers Export at high quality, unticked', async ({ page }) => {
  await page.goto('/?starter')
  await openFileMenu(page)
  await page.getByRole('menuitem', { name: 'Export audio (WAV)…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Export audio', exact: true })
  const high = dialog.getByRole('checkbox', { name: 'Export at high quality', exact: true })
  await expect(high).not.toBeChecked()
  await high.check()
  await expect(high).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Normalize to -1 dBFS', exact: true })).not.toBeChecked()
})
