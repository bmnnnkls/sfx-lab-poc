import type { Page } from '@playwright/test'
import { type EngineCommand, PatchForm, SampleBank } from '../../../src/core'

/*
 * The worklet's engine is strict (ADR-0010 rule 1): a structural command carries its graphs' plans, compiled where it is built, as the
 * host's `diffProject` does. A spec that writes commands by hand in the patch form compiles them here, at the sample rate of the app's
 * own context, with the patch form's own compiler (`PatchForm`), one per page, so a later command finds the tracks an earlier one
 * added. Playwright hands `page.evaluate` no `Map` (it arrives as `{}`), so a plan's maps travel as `{ '@map': entries }`, and the page
 * makes them maps again (`installPlanDecoder`, `window.__planCommand`) before it posts the command to the worklet.
 */

declare global {
  interface Window {
    /** A command from `inPlanForm`, its maps made again. */
    __planCommand(command: EngineCommand): EngineCommand
    /** The sample rate of the context the app's engine runs in, once its worklet node is made. */
    __engineRate?: number
  }
}

const MAP_KEY = '@map'

/** `value` with every `Map` in it as `{ '@map': entries }`; typed arrays and plain data as they are. */
const encodeMaps = (value: unknown): unknown => {
  if (value instanceof Map) return { [MAP_KEY]: [...value].map(([key, entry]) => [key, encodeMaps(entry)]) }
  if (Array.isArray(value)) return value.map(encodeMaps)
  if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodeMaps(entry)]))
  return value
}

/** Each page's compiler and what it hands on, made at the first call for the page. */
const forms = new WeakMap<Page, { readonly form: PatchForm; readonly out: EngineCommand[] }>()

/**
 * `commands` in the plan form, compiled in order at the rate of the app's context (a command that names no graph as it is), each ready
 * for `page.evaluate`: send it through `window.__planCommand` in the page. Call it once the app's engine is running.
 */
export const inPlanForm = async (page: Page, commands: readonly EngineCommand[]): Promise<EngineCommand[]> => {
  let entry = forms.get(page)
  if (!entry) {
    const rate = await page.evaluate(() => window.__engineRate)
    if (rate === undefined) throw new Error('inPlanForm: the app has made no engine yet (installPlanDecoder before goto, and start the audio first)')
    const out: EngineCommand[] = []
    entry = { form: new PatchForm(rate, new SampleBank(), (command) => out.push(command)), out }
    forms.set(page, entry)
  }
  entry.out.length = 0
  for (const command of commands) entry.form.apply(command)
  return entry.out.map((command) => encodeMaps(command) as EngineCommand)
}

/** Defines `window.__planCommand` in the page, before its scripts run, and records the rate of the context the app's engine runs in. */
export const installPlanDecoder = (page: Page) =>
  page.addInitScript(() => {
    const Original = window.AudioWorkletNode
    window.AudioWorkletNode = class extends Original {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options)
        window.__engineRate ??= context.sampleRate
      }
    }
    const decode = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(decode)
      if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value
      const record = value as Record<string, unknown>
      if (Array.isArray(record['@map'])) return new Map((record['@map'] as Array<[unknown, unknown]>).map(([key, entry]) => [key, decode(entry)]))
      return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, decode(entry)]))
    }
    window.__planCommand = (command) => decode(command) as EngineCommand
  })
