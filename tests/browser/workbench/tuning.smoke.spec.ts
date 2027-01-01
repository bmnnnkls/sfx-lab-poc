import type { Page } from '@playwright/test'
import { parseProject } from '../../../src/core'
import { test, expect, expectSaved, openFileMenu, openView, viewRoot } from '../support/fixtures'

/*
 * File ▸ Project tuning… (ADR-0003 "Pitch"): the project's reference pitch and the Scala files it holds, a file that is not a tuning
 * refused with its message, and a track's own choice in its Voices popover.
 */

const FIVE = '! five.scl\nFive notes\n 5\n 9/8\n 5/4\n 4/3\n 3/2\n 2/1\n'
const BAD = '! bad.scl\nFour notes\n 4\n x\n 5/4\n 3/2\n 2/1\n'

const saved = async (page: Page) => {
  const parsed = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.project
}

const bassTuning = async (page: Page) => {
  const bass = (await saved(page)).tracks.find((track) => track.name === 'Bass')
  return bass?.kind === 'instrument' ? bass.tuning : undefined
}

test('the tuning dialog sets the reference pitch, imports a file, refuses a malformed one with its message, and a track chooses the file', async ({ page }) => {
  await page.goto('/?starter')
  await openFileMenu(page)
  await page.getByRole('menuitem', { name: 'Project tuning…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Project tuning', exact: true })
  await expect(dialog).toBeVisible()

  const reference = dialog.getByRole('textbox', { name: 'Reference pitch', exact: true })
  await expect(reference).toHaveValue('440')
  await reference.fill('432')
  await reference.press('Enter')
  await expectSaved(page)
  await expect.poll(async () => (await saved(page)).tuning).toEqual({ kind: '12tet', a4: 432 })

  const files = dialog.getByLabel('Import tuning files')
  await files.setInputFiles({ name: 'bad.scl', mimeType: 'text/plain', buffer: Buffer.from(BAD) })
  await expect(dialog.getByRole('alert')).toContainText(/bad: .*line/i)
  await expect(dialog.getByTestId('tuning-file')).toHaveCount(0)
  await files.setInputFiles({ name: 'map.kbm', mimeType: 'text/plain', buffer: Buffer.from('12\n') })
  await expect(dialog.getByRole('alert')).toContainText('.scl')

  await files.setInputFiles({ name: 'five.scl', mimeType: 'text/plain', buffer: Buffer.from(FIVE) })
  await expect(dialog.getByTestId('tuning-file')).toHaveText(/five/)
  await expect(dialog.getByRole('alert')).toHaveText('')
  await expectSaved(page)
  await expect.poll(async () => (await saved(page)).tunings?.map((file) => file.name)).toEqual(['five'])

  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toBeHidden()

  // A track's own choice: Follow project, 12-TET or the file.
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const instrument = await openView(page, 'Instrument')
  await instrument.getByRole('button', { name: /^Voices/ }).click()
  const choice = instrument.getByRole('combobox', { name: 'Track tuning', exact: true })
  await expect(choice).toHaveValue('follow')
  await choice.selectOption({ label: 'five' })
  await expectSaved(page)
  const id = (await saved(page)).tunings![0]!.id
  await expect.poll(() => bassTuning(page)).toEqual({ kind: 'scala', tuningId: id })

  // Removing the file puts the track back on the project's.
  await openFileMenu(page)
  await page.getByRole('menuitem', { name: 'Project tuning…', exact: true }).click()
  await page.getByRole('dialog', { name: 'Project tuning', exact: true }).getByRole('button', { name: 'Remove five', exact: true }).click()
  await expectSaved(page)
  await expect.poll(() => bassTuning(page)).toBeUndefined()
  await expect.poll(async () => (await saved(page)).tunings).toBeUndefined()
})
