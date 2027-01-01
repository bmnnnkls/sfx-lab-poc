import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test, expect } from '../support/fixtures'

/*
 * What the built worklet's global scope offers (I4a step 2): whether `performance.now` is there. The build budget counts work, not
 * time, because the scope has no clock (I4a decision 3); the processor reads `typeof performance.now` when it has prepared and posts it
 * with its `ready` message. The spec records the answer: in the list reporter's output, as an attachment, and in
 * `test-results/worklet-scope.json`. Either answer passes; the ledger says which one Chromium gave.
 */

declare global {
  interface Window {
    __workletScope?: { performanceNow?: string }
  }
}

test('the worklet scope says whether it has performance.now', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const Original = window.AudioWorkletNode
    window.AudioWorkletNode = class extends Original {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options)
        this.port.addEventListener('message', ({ data }) => {
          if (data.kind === 'ready') window.__workletScope = { performanceNow: data.performanceNow }
        })
        this.port.start()
      }
    }
  })
  await page.goto('/')
  // The context, and the worklet with it, starts at the first gesture.
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__workletScope?.performanceNow)).toMatch(/^(function|undefined)$/)
  const performanceNow = await page.evaluate(() => window.__workletScope!.performanceNow!)
  const answer = { browser: page.context().browser()?.version() ?? 'unknown', performanceNow }
  console.log(`worklet scope: typeof performance.now is '${performanceNow}' (Chromium ${answer.browser})`)
  const json = `${JSON.stringify(answer, null, 2)}\n`
  for (const path of [testInfo.outputPath('worklet-scope.json'), 'test-results/worklet-scope.json']) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, json)
  }
  await testInfo.attach('worklet-scope', { body: JSON.stringify(answer), contentType: 'application/json' })
})
