import type { Page } from '@playwright/test'
import { type Patch, addNode, createDemoProject, createNode, serializeProject } from '../../../src/core'
import { test, expect, openView, viewRoot } from '../support/fixtures'

/*
 * A `structural` parameter (ADR-0005: read when the node is built, so a change rebuilds the graph, ADR-0010) commits once, on
 * release, not on every step of a drag or every key typed: *Reverb*'s Spread. Its slider moves freely while held and the value
 * (shown in its field) changes when it is let go; the keyboard commits each step; the field commits when it is left.
 */

/** The Bass track's patch holds one Reverb card. */
const project = () => {
  const demo = createDemoProject()
  const patch: Patch = addNode({ nodes: [], connections: [] }, { ...createNode('reverb', 40, 40), id: 'verb' })
  return { ...demo, tracks: demo.tracks.map((track) => (track.kind === 'instrument' && track.name === 'Bass' ? { ...track, patch } : track)) }
}

const showReverb = async (page: Page) => {
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const instrument = await openView(page, 'Instrument')
  await instrument.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Graph', exact: true }).click()
  await instrument.getByTestId('node-verb').locator('[data-header]').click()
  return instrument.getByTestId('properties')
}

test('a Reverb’s Spread commits on release: a drag once, at its end; a key at once; a typed value when the field is left', async ({ page }) => {
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(project()))
  await page.goto('/')
  const properties = await showReverb(page)
  const slider = properties.getByRole('slider', { name: 'Spread', exact: true })
  const field = properties.getByRole('textbox', { name: 'Spread value', exact: true })
  await expect(field).toHaveValue('0')

  // Held and dragged across: the slider follows the pointer, the value doesn't change yet.
  await slider.scrollIntoViewIfNeeded()
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 8 })
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
  await expect(slider).not.toHaveValue('0')
  await expect(field).toHaveValue('0')
  await page.mouse.up()
  await expect(field).not.toHaveValue('0')

  // The keyboard commits each step.
  await slider.focus()
  await page.keyboard.press('Home')
  await expect(field).toHaveValue('0')

  // A drag that comes back to where it started commits nothing (no `change` fires) and leaves no stale position: a value set
  // elsewhere afterwards (here the field) moves the slider.
  await slider.scrollIntoViewIfNeeded()
  const start = (await slider.boundingBox())!
  await page.mouse.move(start.x + 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width * 0.6, start.y + start.height / 2, { steps: 8 })
  await expect(slider).not.toHaveValue('0')
  await page.mouse.move(start.x + 2, start.y + start.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(field).toHaveValue('0')
  await field.fill('0.25')
  await field.press('Enter')
  await expect(slider).toHaveValue('250')
  await field.fill('0')
  await field.press('Enter')
  await expect(slider).toHaveValue('0')

  // Typing commits when the field is left, not on each key.
  await field.fill('0.5')
  await expect(field).toHaveValue('0.5')
  await expect(slider).toHaveValue('0')
  await field.press('Enter')
  await expect(slider).toHaveValue('500')
})
