import { type Command, useLayoutStore } from '@state'
import { LAYOUT_PRESETS } from '../layout/default-layout'
import { getTheme, nextTheme, setTheme, THEME_NAMES, THEMES, isTheme } from '../theme/theme'
import { groupToFocus, tabButtonId, viewOfElement } from '../layout/group-focus'
import { focusedElement, openDialog, showDialog } from './dialogs'
import { deleteNamedLayout, layoutNames } from './layout-names'

/** The tab button of the group to move the focus to; none when no group shows. */
const groupTab = (delta: 1 | -1): HTMLElement | null => {
  const target = groupToFocus(useLayoutStore.getState(), viewOfElement(document.activeElement), delta)
  return target ? document.getElementById(tabButtonId(target)) : null
}

/** F6 and Shift+F6: the focus to the next or previous tab group's open tab, the panel and sidebars included. */
const focusGroup = (delta: 1 | -1): Command => ({
  id: delta === 1 ? 'layout.focus-next-group' : 'layout.focus-previous-group',
  category: 'Layout',
  title: delta === 1 ? 'Focus next group' : 'Focus previous group',
  applies: () => groupTab(delta) !== null,
  run: () => groupTab(delta)?.focus(),
})

/** The commands that need `ui`: they move the DOM focus, open dialogs or read the named layouts. */
export const UI_COMMANDS: readonly Command[] = [
  focusGroup(1),
  focusGroup(-1),
  {
    id: 'palette.show',
    category: 'Help',
    title: 'Show all commands',
    // Its key again closes it, so the browser never gets ⌘K (Firefox's web search) while it is open.
    takesFocus: true,
    run: (context) => {
      const open = openDialog()
      if (open?.kind !== 'palette') return showDialog({ kind: 'palette', context, returnTo: focusedElement() })
      showDialog(null)
      open.returnTo?.focus({ preventScroll: true })
    },
  },
  ...LAYOUT_PRESETS.map(({ id, title }): Command => ({
    id: `layout.preset.${id}`,
    category: 'Layout',
    title: `${title} layout`,
    run: () => useLayoutStore.getState().loadPreset(id),
  })),
  {
    id: 'layout.load',
    category: 'Layout',
    title: 'Load layout',
    // Names change and go, so no key can be set on one.
    bindable: false,
    applies: () => layoutNames().length > 0,
    choices: () => layoutNames().map((name) => ({ id: name, title: name })),
    run: (_context, name) => {
      if (name !== undefined) useLayoutStore.getState().loadLayout(name)
    },
  },
  {
    id: 'layout.save-as',
    category: 'Layout',
    title: 'Save layout as…',
    takesFocus: true,
    run: () => showDialog({ kind: 'save-layout' }),
  },
  {
    id: 'layout.delete',
    category: 'Layout',
    title: 'Delete layout',
    danger: true,
    bindable: false,
    applies: () => layoutNames().length > 0,
    choices: () => layoutNames().map((name) => ({ id: name, title: name })),
    run: (_context, name) => {
      if (name !== undefined) deleteNamedLayout(name)
    },
  },
  {
    id: 'help.shortcuts',
    category: 'Help',
    title: 'Keyboard shortcuts',
    takesFocus: true,
    run: () => showDialog({ kind: 'shortcuts' }),
  },
  {
    id: 'file.export-audio',
    category: 'File',
    title: 'Export audio (WAV)…',
    takesFocus: true,
    run: () => showDialog({ kind: 'export-audio' }),
  },
  {
    id: 'file.tuning',
    category: 'File',
    title: 'Project tuning…',
    tooltip: 'The reference pitch, or a Scala tuning file, for the keys of this project',
    takesFocus: true,
    run: () => showDialog({ kind: 'tuning' }),
  },
  {
    id: 'file.quality',
    category: 'File',
    title: 'Sound quality…',
    tooltip: 'Normal, or High: oscillators and filters at twice the sample rate, for more CPU',
    takesFocus: true,
    run: () => showDialog({ kind: 'quality' }),
  },
  {
    id: 'view.theme',
    category: 'View',
    title: 'Theme',
    tooltip: 'Kept in this browser',
    choices: () => THEMES.map((theme) => ({ id: theme, title: THEME_NAMES[theme], checked: getTheme() === theme })),
    run: (_context, choice) => {
      if (isTheme(choice)) setTheme(choice)
    },
  },
  {
    id: 'view.theme.next',
    category: 'View',
    title: 'Next theme',
    label: () => `Next theme (${THEME_NAMES[nextTheme()]})`,
    run: () => setTheme(nextTheme()),
  },
]
