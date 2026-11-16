import type { Locator, Page } from '@playwright/test'
import { type InstrumentTrack, type ModuleDefinition, type Patch, createDemoProject, noteGraphFrom, parseProject, serializeProject, setGroupBus, setGroupLayout } from '../../../src/core'
import { test, expect, expectSaved, openView, viewRoot } from '../support/fixtures'

/*
 * The Layout select in the graph editor's toolbar (ADR-0006 rule 5), the wires drawn by their width with a downmix marker where a
 * wider signal meets a narrower input or end (rule 3), and the strip's pan shown inert into a mono bus (I3a step 7).
 */

/** The Bass track's insert graph: Track in -> Pan -> a filter fixed at one channel -> Track out, and the Pan straight to Track out too. */
const fx = (): Patch => {
  const graph = noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'pan', type: 'pan' }, { id: 'flt', type: 'filter' }, { id: 'out', type: 'trackOut' }],
    ['in.out>pan.in', 'pan.out>flt.in', 'flt.out>out.in', 'pan.out>out.in'],
  )
  return { ...graph, nodes: graph.nodes.map((node) => (node.id === 'flt' ? { ...node, channels: 1 } : node)) }
}

const project = () => {
  const demo = createDemoProject()
  return { ...demo, tracks: demo.tracks.map((track) => (track.name === 'Bass' ? { ...track, fx: fx() } : track)) }
}

/** What the autosave wrote for Bass's layout (never `stereo`: the default is not saved). */
const bassLayout = async (page: Page) => {
  const saved = parseProject((await page.evaluate(() => localStorage.getItem('sfxlab:project')))!)
  if (!saved.ok) throw new Error(saved.error)
  return saved.project.tracks.find((track) => track.name === 'Bass')?.layout
}

const showEffects = async (page: Page): Promise<Locator> => {
  await viewRoot(page, 'Session').getByRole('button', { name: 'Bass', exact: true }).click()
  const effects = await openView(page, 'Effects')
  await effects.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Graph', exact: true }).click()
  return effects
}

test('the Layout select sets a track’s layout in one undoable edit that a reload keeps; the master’s is fixed at stereo', async ({ page }) => {
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(project()))
  await page.goto('/')
  const effects = await showEffects(page)
  const layout = effects.getByRole('combobox', { name: 'Layout', exact: true })
  await expect(layout).toHaveValue('stereo')
  // Mono and Stereo can be chosen; the layouts after them are shown, disabled, as "later".
  await expect(layout.getByRole('option')).toHaveText(['Mono', 'Stereo', 'Quad (later)', '5.1 (later)', '7.1 (later)', '7.1.4 (later)'])
  for (const later of ['Quad (later)', '5.1 (later)', '7.1 (later)', '7.1.4 (later)']) await expect(layout.getByRole('option', { name: later, exact: true })).toHaveAttribute('disabled', '')

  await layout.selectOption('mono')
  await expect(layout).toHaveValue('mono')
  await expectSaved(page)
  await expect.poll(() => bassLayout(page)).toBe('mono')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(layout).toHaveValue('stereo')
  await expectSaved(page)
  await expect.poll(() => bassLayout(page)).toBeUndefined()
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(layout).toHaveValue('mono')

  await expectSaved(page)
  await expect.poll(() => bassLayout(page)).toBe('mono')
  await page.reload()
  const reloaded = await showEffects(page)
  await expect(reloaded.getByRole('combobox', { name: 'Layout', exact: true })).toHaveValue('mono')

  // The master's output is stereo only: shown, fixed.
  await viewRoot(page, 'Session').getByText('Master', { exact: true }).first().click()
  const master = await openView(page, 'Effects')
  const masterLayout = master.getByRole('combobox', { name: 'Layout', exact: true })
  await expect(masterLayout).toHaveValue('stereo')
  await expect(masterLayout).toBeDisabled()
})

test('wires are drawn by their width, and a downmix is marked where a wider signal meets a narrower input or end', async ({ page }) => {
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(project()))
  await page.goto('/')
  const effects = await showEffects(page)
  const wide = effects.locator('svg path[class*="_wideWire_"]')
  const marks = effects.locator('[data-testid^="downmix-"]')
  // The mono instrument's Track in is thin; the Pan makes two channels, so both wires out of it are wide. The filter fixed at 1 downmixes.
  await expect(wide).toHaveCount(2)
  await expect(marks).toHaveCount(1)
  await expect(marks.first()).toHaveAttribute('data-from', '2')
  await expect(marks.first()).toHaveAttribute('data-into', '1')
  await expect(marks.first().locator('title')).toHaveText('Downmixed: 2 channels into 1')

  // A mono layout ends the graph at one channel: the Pan's wire into Track out is downmixed too, and its tooltip says so.
  await effects.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('mono')
  await expect(marks).toHaveCount(2)
  await expect(wide).toHaveCount(2)
  await effects.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('stereo')
  await expect(marks).toHaveCount(1)
})

test('a track’s pan is inert into a mono bus, and live into a stereo one', async ({ page }) => {
  const demo = createDemoProject()
  const grouped = { ...demo, groups: [{ id: 'drums', name: 'Drums', colour: 'red' as const }], tracks: demo.tracks.map((track) => (track.name === 'Bass' ? { ...track, groupId: 'drums' } : track)) }
  const mono = setGroupLayout(setGroupBus(grouped, 'drums', true), 'drums', 'mono')
  expect((mono.tracks.find((track) => track.name === 'Bass') as InstrumentTrack).groupId).toBe('drums')
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(mono))
  await page.goto('/')
  const mixer = await openView(page, 'Mixer')
  const bassPan = mixer.getByRole('slider', { name: 'Bass pan', exact: true })
  await expect(bassPan).toBeDisabled()
  await expect(mixer.locator('label[title*="Bass sums into a mono bus"]')).toHaveCount(1)
  // The bus sums into the master, which is stereo: its own pan works, and so does a track's that is not in the bus.
  await expect(mixer.getByRole('slider', { name: 'Drums pan', exact: true })).toBeEnabled()
  await expect(mixer.getByRole('slider', { name: 'Lead pan', exact: true })).toBeEnabled()
})

test('inside a module, wires are drawn by their ports’ declared counts: what reaches the module is not known there, so no downmix is marked', async ({ page }) => {
  const inner = noteGraphFrom([{ id: 'p', type: 'pan' }, { id: 'g', type: 'gain' }], ['p.out>g.in'])
  const module: ModuleDefinition = {
    id: 'm', name: 'Spread', patch: { ...inner, nodes: inner.nodes.map((node) => (node.id === 'g' ? { ...node, channels: 1 } : node)) },
    inputs: [{ id: 'in', label: 'In', inner: { node: 'p', port: 'in' } }], outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }], knobs: [],
  }
  const outer = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], [])
  const use = { id: 'use', type: 'module', moduleId: 'm', x: 300, y: 40, params: {} }
  const wired: Patch = { nodes: [{ ...outer.nodes[0]!, x: 20 }, { ...use, x: 300 }, { ...outer.nodes[1]!, x: 600 }], connections: [
    { id: 'a', from: { node: 'in', port: 'out' }, to: { node: 'use', port: 'in' } }, { id: 'b', from: { node: 'use', port: 'out' }, to: { node: 'out', port: 'in' } } ] }
  const demo = createDemoProject()
  const withModule = { ...demo, modules: [module], tracks: demo.tracks.map((track) => (track.name === 'Bass' ? { ...track, fx: wired } : track)) }
  await page.addInitScript((saved) => { if (!localStorage.getItem('sfxlab:project')) localStorage.setItem('sfxlab:project', saved) }, serializeProject(withModule))
  await page.goto('/')
  const effects = await showEffects(page)
  // In the track's graph the module's Pan is flattened in: the wire out of the use is one channel (the gain is fixed at 1).
  await expect(effects.locator('[data-testid^="downmix-"]')).toHaveCount(0)
  await effects.getByTestId('node-use').locator('[data-header]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open module', exact: true }).click()
  await expect(effects.getByRole('navigation', { name: 'Patch location' })).toBeVisible()
  await expect(effects.locator('[data-testid^="wire-"]')).toHaveCount(1)
  await expect(effects.locator('[data-testid^="downmix-"]')).toHaveCount(0)
  await expect(effects.locator('svg path[class*="_wideWire_"]')).toHaveCount(1)
})
