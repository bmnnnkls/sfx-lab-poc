/**
 * Saves the project fixtures (`src/core/persistence/fixtures/*.sfxlab.json`) again at the current version: each is read with
 * today's reader (`parseProject`) and written with today's writer as an export writes it (`serializeProject(project, 2)`), so
 * that a fixture is byte for byte what the app writes, which `fixtures.test.ts` holds. Run it when what the writer writes
 * changes on purpose, or after adding a fixture built in code. It does not cross a bump: the reader refuses a file below the
 * current version, so at a bump the fixtures are made again as that bump's plan says (ADR-0002 rule 3: no migration).
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/resave-fixtures.ts [--check] [--allow-warnings]
 *
 * `--check` writes nothing, lists the fixtures that would change and exits 1 if any would. A fixture that is refused, or
 * that reads with a warning (a repair), stops the run with exit 1 unless `--allow-warnings` is given; the warnings are
 * printed either way.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseProject, serializeProject } from '../src/core/persistence/project-file.ts'

const check = process.argv.includes('--check')
const allowWarnings = process.argv.includes('--allow-warnings')
const folder = join(process.cwd(), 'src/core/persistence/fixtures')
const names = readdirSync(folder).filter((name) => name.endsWith('.sfxlab.json')).sort()

let changed = 0
let stopped = false
for (const name of names) {
  const path = join(folder, name)
  const text = readFileSync(path, 'utf8')
  const result = parseProject(text)
  if (!result.ok) {
    console.error(`${name}: refused: ${result.error}`)
    stopped = true
    continue
  }
  for (const warning of result.warnings) console.error(`${name}: warning: ${warning}`)
  if (result.warnings.length > 0 && !allowWarnings) {
    stopped = true
    continue
  }
  const saved = serializeProject(result.project, 2)
  if (saved === text) {
    console.log(`${name}: unchanged`)
    continue
  }
  changed++
  console.log(`${name}: ${check ? 'would change' : 'saved again'} (${text.length} -> ${saved.length} bytes)`)
  if (!check) writeFileSync(path, saved)
}
console.log(`${names.length} fixtures, ${changed} ${check ? 'to save again' : 'saved again'}`)
if (stopped) {
  console.error('Stopped: a fixture was refused or read with warnings (pass --allow-warnings to save what was read)')
  process.exitCode = 1
}
if (check && changed > 0) process.exitCode = 1
