/**
 * Makes `src/storage/fixtures/local-storage-main.json`: every localStorage key the build on `main` at <commit> (default
 * `534bcfa`, the merge of PR #10 and the last on `main` before catalog and bundle 3) writes on an ordinary first
 * visit (the page opened, nothing clicked), with its value. That build's whole tree is read through `git archive` into
 * `$TMPDIR/sfx-main-app-<commit>/` (once), built with this checkout's packages, served by `vite preview` and opened in
 * Playwright's Chromium. The page's `crypto.getRandomValues` (flexlayout's node ids) and `Math.random` are seeded, so
 * the file is the same on every run.
 * The visitor spec (`old-site-visitor.smoke.spec.ts`) seeds these keys beside the project and the catalog.
 *
 * It overwrites `src/storage/fixtures/local-storage-main.json` under the current directory, and takes `node_modules` and
 * the git repository from there too, so run it from the repository root.
 *
 * Run (Chromium needs the Bash sandbox off): node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/capture-main-visit-storage.ts [<commit>] [<port>]
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const commit = process.argv[2] ?? '534bcfa'
const port = Number(process.argv[3] ?? 4177)
const root = join(process.env.TMPDIR ?? tmpdir(), `sfx-main-app-${commit}`)
const vite = join(process.cwd(), 'node_modules/.bin/vite')
if (!existsSync(join(root, 'dist/index.html'))) {
  mkdirSync(root, { recursive: true })
  execFileSync('tar', ['-x', '-C', root], { input: execFileSync('git', ['archive', commit], { maxBuffer: 1 << 30 }) })
  if (!existsSync(join(root, 'node_modules'))) symlinkSync(realpathSync(join(process.cwd(), 'node_modules')), join(root, 'node_modules'))
  execFileSync(vite, ['build', root, '--config', join(root, 'vite.config.ts')], { stdio: 'inherit', env: { ...process.env, BASE_PATH: '/' } })
}

const waitForServer = async (url: string, server: ChildProcess) => {
  for (let tries = 0; tries < 100; tries++) {
    if (server.exitCode !== null) throw new Error(`vite preview exited with ${server.exitCode}`)
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${url} did not answer`)
}

const url = `http://127.0.0.1:${port}/`
const server = spawn(vite, ['preview', root, '--config', join(root, 'vite.config.ts'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore' })
const browser = await chromium.launch()
try {
  await waitForServer(url, server)
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    // The same generator as the library fixtures' script, for both random sources.
    let state = 0x2545f491
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0)
    Math.random = () => next() / 2 ** 32
    crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
      if (array) { const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength); for (let i = 0; i < bytes.length; i++) bytes[i] = next() >>> 24 }
      return array
    }
  })
  await page.goto(url)
  await page.getByLabel('Project name').waitFor()
  // The layout and the graph editor's settings are written in effects after the first render, the layout at once.
  await page.waitForTimeout(2000)
  if (errors.length > 0) throw new Error(`the visit raised: ${errors.join('; ')}`)
  const stored = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map((key) => [key, localStorage.getItem(key)])))
  writeFileSync(join(process.cwd(), 'src/storage/fixtures/local-storage-main.json'), `${JSON.stringify(stored, null, 1)}\n`)
  console.log(`${commit}: ${Object.keys(stored).join(', ')}`)
} finally {
  await browser.close()
  server.kill()
}
