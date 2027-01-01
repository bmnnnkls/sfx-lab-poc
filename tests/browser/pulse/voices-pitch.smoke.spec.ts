import type { Page } from '@playwright/test'
import { type Patch, addNode, createDemoProject, createNode, drawWire, parseProject, serializeProject } from '../../../src/core'
import { test, expect, expectSaved, openView, viewRoot } from '../support/fixtures'

/*
 * The Voices popover in the patch editor's toolbar (ADR-0007 rule 1), the unit a pitch is shown in (ADR-0003 "Pitch": the UI shows
 * others, the signal does not change), and the colour of a wire from what its source carries (ADR-0003 "Meaning").
 */

const withPatch = (patch?: Patch) => {
  const demo = createDemoProject()
  return { ...demo, tracks: demo.tracks.map((track) => (track.kind === 'instrument' && track.name === 'Bass' && patch ? { ...track, patch } : track)) }
}

const card = (patch: Patch, type: string, id: string, x: number, y: number): Patch => addNode(patch, { ...createNode(type, x, y), id })

const start = async (page: Page, project = withPatch()) => {
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(project))
  await page.goto('/')
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const instrument = await openView(page, 'Instrument')
  await instrument.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Graph', exact: true }).click()
  return instrument
}

const savedBass = async (page: Page) => {
  const saved = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!saved.ok) throw new Error(saved.error)
  const bass = saved.project.tracks.find((track) => track.name === 'Bass')
  if (bass?.kind !== 'instrument') throw new Error('Bass is not an instrument')
  return bass
}

test('the Voices popover sets the mode, the lanes and the count, shows the count the cap allows, and a reload keeps them', async ({ page }) => {
  const instrument = await start(page)
  const open = instrument.getByRole('button', { name: /^Voices/ })
  await open.click()
  const popover = instrument.getByRole('dialog', { name: 'Voices', exact: true })
  await expect(popover).toBeVisible()
  const priority = popover.getByRole('combobox', { name: 'Voice priority', exact: true })
  await expect(priority).toBeDisabled()

  await popover.getByRole('combobox', { name: 'Voice mode', exact: true }).selectOption('mono')
  await expect(priority).toBeEnabled()
  await priority.selectOption('low')

  // 8 lanes leave room for 16 voices; the count asked for is lowered to it, and the field shows what the project holds.
  await popover.getByRole('textbox', { name: 'Unison lanes', exact: true }).fill('8')
  await popover.getByRole('textbox', { name: 'Unison lanes', exact: true }).press('Enter')
  await expect(popover.getByTestId('voices-cap')).toHaveAttribute('data-cap', '16')
  await expect(popover.getByTestId('voices-cap')).toContainText('16 voices at most with 8 lanes')
  await popover.getByRole('textbox', { name: 'Voice count', exact: true }).fill('32')
  await popover.getByRole('textbox', { name: 'Voice count', exact: true }).press('Enter')
  await expect(popover.getByRole('textbox', { name: 'Voice count', exact: true })).toHaveValue('16')
  await expect(open).toHaveText('Voices · 16')

  await popover.getByRole('combobox', { name: 'Glide mode', exact: true }).selectOption('always')
  await popover.getByRole('combobox', { name: 'Glide unit', exact: true }).selectOption('perOctave')

  await expectSaved(page)
  await expect.poll(async () => (await savedBass(page)).voices).toMatchObject({ count: 16, mode: 'mono', priority: 'low', glide: { mode: 'always', unit: 'perOctave' }, unison: { lanes: 8 } })

  // Escape closes it from inside it and gives the focus back to the button.
  await popover.getByRole('combobox', { name: 'Glide unit', exact: true }).focus()
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(open).toBeFocused()

  await page.reload()
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const reloaded = await openView(page, 'Instrument')
  await reloaded.getByRole('button', { name: 'Voices · 16', exact: true }).click()
  await expect(reloaded.getByRole('combobox', { name: 'Voice mode', exact: true })).toHaveValue('mono')
  await expect(reloaded.getByRole('textbox', { name: 'Unison lanes', exact: true })).toHaveValue('8')
})

test('a pitch row shows its value as a note name with cents, Hz or the note number, and the choice outlives a reload', async ({ page }) => {
  const instrument = await start(page, withPatch(card({ nodes: [], connections: [] }, 'oscillator', 'osc', 40, 40)))
  await instrument.getByTestId('node-osc').locator('[data-header]').click()
  const properties = instrument.getByTestId('properties')
  const field = properties.getByRole('textbox', { name: 'Pitch value', exact: true })
  const unit = properties.getByRole('combobox', { name: 'Pitch unit', exact: true })
  const row = properties.locator('[data-param="pitch"]')

  await expect(unit).toHaveValue('name')
  await expect(field).toHaveValue('57')
  await expect(row).toContainText('A3')

  await unit.selectOption('hz')
  await expect(field).toHaveValue('220')
  // Typing in Hz sets the pitch, which the saved patch holds as a note number: 440 Hz is 69.
  await field.fill('440')
  await field.press('Enter')
  await expectSaved(page)
  await expect.poll(async () => (await savedBass(page)).patch.nodes.find((node) => node.id === 'osc')?.params.pitch).toBeCloseTo(69, 6)

  await unit.selectOption('name')
  await expect(field).toHaveValue('69')
  await expect(row).toContainText('A4')

  await unit.selectOption('note')
  await expect(row).not.toContainText('A4')
  await page.reload()
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const reloaded = await openView(page, 'Instrument')
  await reloaded.getByTestId('node-osc').locator('[data-header]').click()
  await expect(reloaded.getByTestId('properties').getByRole('combobox', { name: 'Pitch unit', exact: true })).toHaveValue('note')
})

test('a wire takes the colour of what its source carries: pitch from Note.pitch, audio from an oscillator', async ({ page }) => {
  let patch = ['note,note,20,20', 'oscillator,osc,360,20', 'filter,filter,360,260'].reduce((made, spec) => {
    const [type, id, x, y] = spec.split(',')
    return card(made, type!, id!, Number(x), Number(y))
  }, { nodes: [], connections: [] } as Patch)
  patch = drawWire(patch, { node: 'note', port: 'pitch' }, { node: 'osc', port: 'param:pitch' })
  patch = drawWire(patch, { node: 'osc', port: 'out' }, { node: 'filter', port: 'in' })
  const instrument = await start(page, withPatch(patch))
  const wires = instrument.locator('svg path[class*="_wire_"]')
  await expect(wires).toHaveCount(2)

  const strokes = await wires.evaluateAll((paths) => paths.map((path) => ({ carries: path.parentElement?.getAttribute('data-carries'), stroke: getComputedStyle(path).stroke })))
  const token = (name: string) =>
    page.evaluate((property) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${property})`
      document.body.append(probe)
      const colour = getComputedStyle(probe).color
      probe.remove()
      return colour
    }, name)
  expect(strokes.map((wire) => wire.carries).sort()).toEqual(['audio', 'pitch'])
  expect(strokes.find((wire) => wire.carries === 'pitch')?.stroke).toBe(await token('--signal-pitch'))
  expect(strokes.find((wire) => wire.carries === 'audio')?.stroke).toBe(await token('--signal-audio'))
})

test('a number typed in the popover is dropped by Escape, which closes it, and kept by leaving with a click elsewhere', async ({ page }) => {
  const instrument = await start(page)
  const open = instrument.getByRole('button', { name: /^Voices/ })
  const lanes = () => instrument.getByRole('textbox', { name: 'Unison lanes', exact: true })
  await open.click()
  await lanes().fill('5')
  await page.keyboard.press('Escape')
  await expect(instrument.getByRole('dialog', { name: 'Voices', exact: true })).toBeHidden()
  await expect(open).toBeFocused()
  await open.click()
  await expect(lanes()).toHaveValue('1')
  await expect.poll(async () => (await savedBass(page)).voices.unison.lanes).toBe(1)

  // Left with a click on the canvas, a typed number counts as it does when a field is left anywhere else.
  await lanes().fill('4')
  await instrument.locator('[data-graph]').getByText('Scroll to pan', { exact: false }).click({ force: true })
  await expect(instrument.getByRole('dialog', { name: 'Voices', exact: true })).toBeHidden()
  await expectSaved(page)
  await expect.poll(async () => (await savedBass(page)).voices.unison.lanes).toBe(4)
})

test('with the popover open, an Escape elsewhere still reaches what has the focus: a field outside it cancels what was typed', async ({ page }) => {
  const card = addNode({ nodes: [], connections: [] }, { ...createNode('reverb', 40, 40), id: 'verb' })
  const instrument = await start(page, withPatch(card))
  await instrument.getByTestId('node-verb').locator('[data-header]').click()
  await instrument.getByRole('button', { name: /^Voices/ }).click()
  const popover = instrument.getByRole('dialog', { name: 'Voices', exact: true })
  const spread = instrument.getByTestId('properties').getByRole('textbox', { name: 'Spread value', exact: true })
  // Focus moves by script: a click on it would be a click outside, which closes the popover.
  await spread.evaluate((element: HTMLInputElement) => { element.focus(); element.select() })
  await page.keyboard.type('0.5')
  await expect(spread).toHaveValue('0.5')
  await page.keyboard.press('Escape')
  await expect(spread).toHaveValue('0')
  await expect(popover).toBeVisible()
})

test('a key is never shown in Hz: with Hz chosen on a pitch row, a sampler’s Root note offers no Hz and reads its key', async ({ page }) => {
  const patch = card(card({ nodes: [], connections: [] }, 'oscillator', 'osc', 40, 40), 'sampler', 'smp', 360, 40)
  const instrument = await start(page, withPatch(patch))
  const properties = instrument.getByTestId('properties')
  await instrument.getByTestId('node-osc').locator('[data-header]').click()
  await properties.getByRole('combobox', { name: 'Pitch unit', exact: true }).selectOption('hz')
  await expect(properties.getByRole('textbox', { name: 'Pitch value', exact: true })).toHaveValue('220')

  await instrument.getByTestId('node-smp').locator('[data-header]').click()
  const unit = properties.getByRole('combobox', { name: 'Root note unit', exact: true })
  await expect(unit.getByRole('option')).toHaveText(['Note name', 'Note number'])
  await expect(properties.getByRole('textbox', { name: 'Root note value', exact: true })).toHaveValue('60')
})
