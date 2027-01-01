// I5 step 10: the runs of `run-pairs.sh` side by side, as Markdown tables.
//
//   node show-pairs.mjs <out folder> [<section> ...]
//
// Reads <out>/<n>-<label>/cpu-<section>.json for each run (the sections by default: nodes, presets, scenes, modulation, alloc), and
// prints per section: each run's load (before and after), then every row both labels have with each run's median, the ratio of the
// second label's mean over the first's, and a flag: `>10%` when every run of the second label is more than 10% over every run of
// the first (`<10%` the other way), else nothing; then the rows only one label has. Labels are taken in the order they first appear.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const [out, ...wanted] = process.argv.slice(2)
const sections = wanted.length > 0 ? wanted : ['nodes', 'presets', 'scenes', 'modulation', 'alloc']
const runs = readdirSync(out)
  .filter((name) => /^\d+-/.test(name))
  .sort((a, b) => parseInt(a) - parseInt(b))
  .map((name) => ({ name, label: name.replace(/^\d+-/, '') }))
const labels = [...new Set(runs.map((run) => run.label))]
if (labels.length !== 2) throw new Error(`two labels expected, got ${labels.join(', ')}`)
const [first, second] = labels
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length
const fmt = (value) => (value === undefined ? '' : Math.abs(value) >= 100 ? value.toFixed(1) : Math.abs(value) >= 1 ? value.toFixed(2) : value.toFixed(3))

for (const section of sections) {
  const loaded = runs.map((run) => {
    const file = join(out, run.name, `cpu-${section}.json`)
    if (!existsSync(file)) return { ...run, rows: new Map(), load: 'missing' }
    const json = JSON.parse(readFileSync(file, 'utf8'))
    const rows = new Map((json[section] ?? []).map((row) => [row.id, row.median]))
    const load = `${json.loadBefore.map((l) => l.toFixed(1)).join('/')} → ${json.loadAfter.map((l) => l.toFixed(1)).join('/')}`
    return { ...run, rows, load }
  })
  console.log(`\n## ${section}\n`)
  for (const run of loaded) console.log(`* ${run.name}: load ${run.load}`)
  const ids = [...new Set(loaded.flatMap((run) => [...run.rows.keys()]))]
  const of = (label) => loaded.filter((run) => run.label === label)
  const both = ids.filter((id) => loaded.every((run) => run.rows.has(id)))
  console.log(`\n| row | ${loaded.map((run) => run.name).join(' | ')} | ${second}/${first} | |`)
  console.log(`|---|${loaded.map(() => '---:').join('|')}|---:|---|`)
  for (const id of both) {
    const a = of(first).map((run) => run.rows.get(id))
    const b = of(second).map((run) => run.rows.get(id))
    const ratio = mean(a) === 0 ? (mean(b) === 0 ? 1 : Infinity) : mean(b) / mean(a)
    const flag = Math.min(...b) > 1.1 * Math.max(...a) ? '>10%' : Math.max(...b) * 1.1 < Math.min(...a) ? '<10%' : ''
    console.log(`| ${id} | ${loaded.map((run) => fmt(run.rows.get(id))).join(' | ')} | ${Number.isFinite(ratio) ? ratio.toFixed(3) : 'inf'} | ${flag} |`)
  }
  for (const label of labels) {
    const only = ids.filter((id) => of(label).every((run) => run.rows.has(id)) && !loaded.every((run) => run.rows.has(id)))
    if (only.length === 0) continue
    console.log(`\nOnly in ${label} (${only.length}):\n`)
    console.log(`| row | ${of(label).map((run) => run.name).join(' | ')} |`)
    console.log(`|---|${of(label).map(() => '---:').join('|')}|`)
    for (const id of only) console.log(`| ${id} | ${of(label).map((run) => fmt(run.rows.get(id))).join(' | ')} |`)
  }
}
