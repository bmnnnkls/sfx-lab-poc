import type { Locator, Page } from '@playwright/test'
import { type ModuleDefinition, type Patch, addNode, connect, createDemoProject, createModuleUse, createNode, noteGraphFrom, parseProject, serializeProject } from '../../../src/core'
import { test, expect, openView, viewRoot } from '../support/fixtures'

/*
 * The power control on a card (ADR-0008 rules 1, 2, 20 and 21; I4b step 9): a click switches the part off and on, the right-click menu
 * offers Bypass where the shape has pairs, every step is one undo, and the card's `data-power` follows. A module's pairs are edited
 * in its Ports & knobs editor and saved with the project; a use of a module with no pair offers no Bypass.
 */

/** A module with one input and one output: its default pair. */
const soft: ModuleDefinition = {
  id: 'mod-soft',
  name: 'Soft',
  patch: noteGraphFrom([{ id: 'g', type: 'gain' }], []),
  inputs: [{ id: 'g:in', label: 'In', inner: { node: 'g', port: 'in' } }],
  outputs: [{ id: 'g:out', label: 'Out', inner: { node: 'g', port: 'out' } }],
  knobs: [],
}

/** A module with no input: nothing to pass on, so a use of it can only be switched off. */
const hiss: ModuleDefinition = {
  id: 'mod-hiss',
  name: 'Hiss',
  patch: noteGraphFrom([{ id: 'n', type: 'noise' }], []),
  inputs: [],
  outputs: [{ id: 'n:out', label: 'Out', inner: { node: 'n', port: 'out' } }],
  knobs: [],
}

/**
 * Bass's patch: an oscillator through a filter to the output, apart from an oscillator nothing listens to, a knob, a math node, and
 * a use each of the two modules. Spread out so that every card's header is on screen.
 */
const project = () => {
  const demo = createDemoProject()
  const card = (type: string, id: string, x: number, y: number) => ({ ...createNode(type, x, y), id })
  const cards = ['oscillator,osc,20,20', 'filter,filter,250,20', 'output,out,480,20', 'oscillator,orphan,20,230', 'control,knob,250,230', 'add,sum,480,230', 'lfo,wob,250,640', 'oscillator,gated,20,640']
  let patch = cards.reduce((made, spec) => {
    const [type, id, x, y] = spec.split(',')
    return addNode(made, card(type!, id!, Number(x), Number(y)))
  }, { nodes: [], connections: [] } as Patch)
  patch = connect(patch, { node: 'osc', port: 'out' }, { node: 'filter', port: 'in' })
  patch = connect(patch, { node: 'filter', port: 'out' }, { node: 'out', port: 'in' })
  patch = connect(patch, { node: 'wob', port: 'out' }, { node: 'gated', port: 'param:active' })
  patch = [{ ...createModuleUse(soft, 20, 440), id: 'use-soft' }, { ...createModuleUse(hiss, 250, 440), id: 'use-hiss' }, { ...createModuleUse(soft, 480, 440), id: 'use-soft2' }].reduce(addNode, patch)
  return { ...demo, modules: [soft, hiss], tracks: demo.tracks.map((track) => (track.kind === 'instrument' && track.name === 'Bass' ? { ...track, patch } : track)) }
}

/** The saved project as the autosave wrote it. */
const saved = async (page: Page) => {
  const parsed = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.project
}

const savedNode = async (page: Page, id: string) => {
  const bass = (await saved(page)).tracks.find((track) => track.name === 'Bass')
  return bass?.kind === 'instrument' ? bass.patch.nodes.find((node) => node.id === id) : undefined
}

/** The Instrument view on Bass's graph. */
const open = async (page: Page) => {
  await page.addInitScript((text) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', text) }, serializeProject(project()))
  await page.goto('/')
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const instrument = await openView(page, 'Instrument')
  await instrument.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Graph', exact: true }).click()
  return instrument
}

/** What a card's `data-power` says, `none` for a part that runs. */
const looks = (card: Locator) => async () => (await card.getAttribute('data-power')) ?? 'none'

const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).click()

test('a click switches a part off and on, the menu bypasses it, and each step undoes with the card following', async ({ page }) => {
  const instrument = await open(page)
  const card = instrument.getByTestId('node-filter')
  const power = instrument.getByTestId('power-filter')
  await expect.poll(looks(card)).not.toMatch(/^(off|bypass)$/)

  await power.click()
  await expect.poll(looks(card)).toBe('off')
  await expect.poll(async () => (await savedNode(page, 'filter'))?.params.active).toBe(0)

  await power.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bypass', exact: true }).click()
  await expect.poll(looks(card)).toBe('bypass')
  await expect.poll(async () => (await savedNode(page, 'filter'))?.whenInactive).toBe('bypass')

  await power.click()
  await expect.poll(looks(card)).not.toMatch(/^(off|bypass)$/)
  await expect.poll(async () => (await savedNode(page, 'filter'))?.params.active).toBe(1)

  // Each step is its own undo, back to a part that was never touched.
  await undo(page)
  await expect.poll(looks(card)).toBe('bypass')
  await undo(page)
  await expect.poll(looks(card)).toBe('off')
  await undo(page)
  await expect.poll(looks(card)).not.toMatch(/^(off|bypass)$/)
})

test('the power control stands on parts with an active switch, not on a control, a math node or an end of a graph', async ({ page }) => {
  const instrument = await open(page)
  for (const id of ['osc', 'filter', 'orphan', 'use-soft', 'use-hiss']) await expect(instrument.getByTestId(`power-${id}`)).toBeVisible()
  for (const id of ['knob', 'sum', 'out']) {
    await expect(instrument.getByTestId(`node-${id}`)).toBeVisible()
    await expect(instrument.getByTestId(`power-${id}`)).toHaveCount(0)
  }
  // The property editor's own power select is gone: the control in the header stands for it.
  await instrument.getByTestId('node-filter').locator('[data-header]').click()
  await expect(instrument.getByTestId('properties').getByLabel('Power', { exact: true })).toHaveCount(0)
})

test('a part nothing listens to is dormant, and its tooltip says why', async ({ page }) => {
  const instrument = await open(page)
  // A voice-stage part has a state only while a voice sounds (the engine reports it idle before): launch Bass's clip, which plays notes.
  await viewRoot(page, 'Session').getByRole('button', { name: 'Play Root', exact: true }).click()
  const card = instrument.getByTestId('node-orphan')
  await expect.poll(looks(card), { timeout: 10_000 }).toBe('dormant')
  await expect(instrument.getByTestId('power-orphan')).toHaveAttribute('data-tooltip', /nothing listens/i)
  // A card with no power control says why too, on its header: an unwired knob is dormant as well.
  await expect.poll(looks(instrument.getByTestId('node-knob')), { timeout: 10_000 }).toBe('dormant')
  await expect(instrument.getByTestId('node-knob').locator('[data-header]')).toHaveAttribute('data-tooltip', /nothing listens/i)
  // The oscillator that feeds the filter into the output is not dormant.
  await expect.poll(looks(instrument.getByTestId('node-osc'))).not.toBe('dormant')
})

test('a part whose active socket is wired shows its state and takes no switch of its own', async ({ page }) => {
  const instrument = await open(page)
  await expect(instrument.getByTestId('power-gated')).toBeDisabled()
  await instrument.getByTestId('node-gated').locator('[data-header]').click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /^Switch o/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a use of a module with no pair offers only to switch off; the pairs of the other are edited and saved', async ({ page }) => {
  const instrument = await open(page)
  const menu = page.getByRole('menu')
  await instrument.getByTestId('power-use-hiss').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Switch off', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Bypass', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await instrument.getByTestId('power-use-soft').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Bypass', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  // Switch one of the module's two uses off, and its editor says so when entered through that use, and not through the other.
  await instrument.getByTestId('power-use-soft').click()
  await instrument.getByTestId('node-use-soft').getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(instrument.getByTestId('module-banner')).toContainText('off')
  await instrument.getByRole('navigation', { name: 'Patch location' }).getByRole('button').first().click()
  await instrument.getByTestId('node-use-soft2').getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(instrument.getByTestId('module-banner')).toHaveCount(0)
  await instrument.getByRole('navigation', { name: 'Patch location' }).getByRole('button').first().click()
  await instrument.getByTestId('node-use-soft').getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(instrument.getByTestId('module-banner')).toContainText('off')

  // The default pair is listed as the default; removing it saves an empty list, so the default stays away.
  const pairs = instrument.getByTestId('module-bypass')
  const pair = pairs.getByTestId('bypass-pair-g:in-g:out')
  await expect(pair).toContainText('default')
  await pair.getByRole('button', { name: /^Remove/ }).click()
  await expect(pair).toHaveCount(0)
  await expect.poll(async () => (await saved(page)).modules.find((module) => module.id === 'mod-soft')?.bypass).toEqual([])

  // Back in the graph the use no longer offers Bypass.
  await instrument.getByRole('navigation', { name: 'Patch location' }).getByRole('button').first().click()
  await instrument.getByTestId('power-use-soft').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Bypass', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Adding the pair again saves it, and the use offers Bypass.
  await instrument.getByTestId('node-use-soft').getByRole('button', { name: 'Edit', exact: true }).click()
  await pairs.getByRole('button', { name: 'Add pair', exact: true }).click()
  await expect(pairs.getByTestId('bypass-pair-g:in-g:out')).toBeVisible()
  await expect.poll(async () => (await saved(page)).modules.find((module) => module.id === 'mod-soft')?.bypass).toEqual([{ input: 'g:in', output: 'g:out' }])
  await instrument.getByRole('navigation', { name: 'Patch location' }).getByRole('button').first().click()
  await instrument.getByTestId('power-use-soft').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Bypass', exact: true })).toBeVisible()
})
