import type { Locator, Page } from '@playwright/test'
import { type Patch, addNode, createDemoProject, createNode, parseProject, serializeProject } from '../../../src/core'
import { test, expect, openView, viewRoot } from '../support/fixtures'

/*
 * Drawing modulation routes by hand (ADR-0004 rule 8): a wire from an LFO into a parameter's socket is a route, a wire from a
 * knob a binding; the property editor lists a routed parameter's wires with their depth and polarity, and they survive a reload.
 */

/** The Bass track's patch holds three cards, apart enough that every port is on screen: an LFO, a knob and a filter. */
const project = () => {
  const demo = createDemoProject()
  const card = (type: string, id: string, x: number, y: number) => ({ ...createNode(type, x, y), id })
  const patch: Patch = ['lfo,lfo,20,20', 'control,knob,20,230', 'filter,filter,320,20'].reduce((made, spec) => {
    const [type, id, x, y] = spec.split(',')
    return addNode(made, card(type!, id!, Number(x), Number(y)))
  }, { nodes: [], connections: [] } as Patch)
  return { ...demo, tracks: demo.tracks.map((track) => (track.kind === 'instrument' && track.name === 'Bass' ? { ...track, patch } : track)) }
}

/** What the saved project holds for Bass's wires, as the autosave wrote them. */
const savedWires = async (page: Page) => {
  const saved = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!saved.ok) throw new Error(saved.error)
  const bass = saved.project.tracks.find((track) => track.name === 'Bass')
  return bass?.kind === 'instrument' ? bass.patch.connections.map(({ from, to, role, depth, polarity }) => ({ from: `${from.node}.${from.port}`, to: `${to.node}.${to.port}`, role, depth, polarity })) : []
}

/** The canvas's wires by their role: the hit path of each carries it (the property editor's list of wires says its own, `data-wire-role`). */
const wiresOf = (view: Locator, role: 'route' | 'binding') => view.locator(`[data-testid^="wire-"][data-role="${role}"]`)

/** A wire dragged from one port to another, as a hand does: down on the output, across, up on the input. */
const draw = async (page: Page, from: Locator, to: Locator) => {
  const start = await from.boundingBox()
  const end = await to.boundingBox()
  if (!start || !end) throw new Error('a port isn\'t showing')
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2 + 24, start.y + start.height / 2 + 24, { steps: 5 })
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 15 })
  await page.mouse.up()
}

/** The Instrument view on Bass's graph with every socket showing, and the filter selected so its properties are listed. */
const showFilter = async (page: Page) => {
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const instrument = await openView(page, 'Instrument')
  await instrument.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Graph', exact: true }).click()
  await instrument.getByRole('checkbox', { name: 'Sockets', exact: true }).check()
  await instrument.getByTestId('node-filter').locator('[data-header]').click()
  return { instrument, properties: instrument.getByTestId('properties') }
}

test('a wire from an LFO is a route with a depth and a polarity, a wire from a knob a binding; both survive a reload', async ({ page }) => {
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(project()))
  await page.goto('/')
  const { instrument, properties } = await showFilter(page)

  // The LFO's output into the cutoff socket: a route, drawn dashed with its depth, at half the travel.
  await draw(page, instrument.getByTestId('out-lfo-out'), instrument.getByTestId('in-filter-param:cutoff'))
  await expect(wiresOf(instrument, 'route')).toHaveCount(1)
  await expect(wiresOf(instrument, 'binding')).toHaveCount(0)
  await expect(instrument.locator('[data-testid^="depth-"]')).toHaveText('+50%')

  // The knob's parameter is still its own: the row keeps its field and slider, and lists the wire.
  const cutoff = properties.locator('[data-param="cutoff"]')
  await expect(cutoff).toHaveAttribute('data-driven', 'false')
  await expect(cutoff.getByRole('slider', { name: 'Cutoff', exact: true })).toBeEnabled()
  await expect(cutoff).not.toContainText('Driven by')
  const wires = cutoff.getByRole('list', { name: 'Wires into Cutoff' })
  const role = wires.getByRole('checkbox', { name: /^Route from LFO.* into Cutoff$/ })
  const depth = wires.getByRole('textbox', { name: /^Depth of LFO.* on Cutoff$/ })
  const polarity = wires.getByRole('combobox', { name: /^Polarity of LFO.* on Cutoff$/ })
  await expect(role).toBeChecked()
  // Half the travel of 20 Hz to 20 kHz, in octaves (log2(1000) / 2).
  await expect(depth).toHaveValue('4.98289')
  await expect(wires).toContainText('oct')
  await expect(polarity).toHaveValue('')

  // Off, the wire is a binding: the parameter is driven by the LFO, as a wire into a socket always was.
  await role.uncheck()
  await expect(wiresOf(instrument, 'binding')).toHaveCount(1)
  await expect(cutoff).toHaveAttribute('data-driven', 'true')
  await expect(cutoff).toContainText('Driven by LFO')
  await expect(cutoff.getByRole('slider', { name: 'Cutoff', exact: true })).toBeDisabled()
  await expect(wires.getByRole('textbox')).toHaveCount(0)
  await expect(instrument.locator('[data-testid^="depth-"]')).toHaveCount(0)
  // And on again: a route at half the travel.
  await role.check()
  await expect(wiresOf(instrument, 'route')).toHaveCount(1)
  await expect(cutoff).toHaveAttribute('data-driven', 'false')
  await expect(depth).toHaveValue('4.98289')

  // Two octaves, and only ever above: a unipolar route. (2 octaves of 9.966 is 0.2007 of the travel, 20%.)
  await depth.fill('2')
  await polarity.selectOption({ label: 'Unipolar' })
  await expect(instrument.locator('[data-testid^="depth-"]')).toHaveText('+20%')
  const octaves = 2 / Math.log2(1000)
  await expect.poll(async () => (await savedWires(page)).find((wire) => wire.role === 'route')).toMatchObject({ from: 'lfo.out', to: 'filter.param:cutoff', polarity: 'unipolar' })
  expect((await savedWires(page)).find((wire) => wire.role === 'route')?.depth).toBeCloseTo(octaves, 6)

  // The knob's output into the resonance socket: a binding, so the row is driven and has no list of wires.
  await draw(page, instrument.getByTestId('out-knob-out'), instrument.getByTestId('in-filter-param:resonance'))
  const resonance = properties.locator('[data-param="resonance"]')
  await expect(resonance).toHaveAttribute('data-driven', 'true')
  await expect(resonance).toContainText('Driven by Control')
  await expect(resonance.getByRole('list')).toHaveCount(0)
  await expect(wiresOf(instrument, 'route')).toHaveCount(1)
  await expect(wiresOf(instrument, 'binding')).toHaveCount(1)
  await expect.poll(async () => (await savedWires(page)).map((wire) => wire.role ?? 'binding').sort()).toEqual(['binding', 'route'])

  // After a reload the route is as it was left: its depth, its polarity, and the tag at its socket; the binding is still one.
  await page.reload()
  const again = await showFilter(page)
  await expect(wiresOf(again.instrument, 'route')).toHaveCount(1)
  await expect(wiresOf(again.instrument, 'binding')).toHaveCount(1)
  await expect(again.instrument.locator('[data-testid^="depth-"]')).toHaveText('+20%')
  const reloaded = again.properties.locator('[data-param="cutoff"]').getByRole('list', { name: 'Wires into Cutoff' })
  await expect(reloaded.getByRole('checkbox', { name: /^Route from LFO.* into Cutoff$/ })).toBeChecked()
  await expect(reloaded.getByRole('textbox', { name: /^Depth of LFO.* on Cutoff$/ })).toHaveValue('2')
  await expect(reloaded.getByRole('combobox', { name: /^Polarity of LFO.* on Cutoff$/ })).toHaveValue('unipolar')
  await expect(again.properties.locator('[data-param="resonance"]')).toContainText('Driven by Control')
})
