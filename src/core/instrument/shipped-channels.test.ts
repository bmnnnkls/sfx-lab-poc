import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findNodeDefinition } from '../dsp'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type Patch, createDefaultFxGraph, createDefaultGroupGraph, createDefaultMasterGraph, createDefaultNoteGraph, createDefaultPatch, createDefaultReturnGraph } from '../patch'
import { type Project, createDemoProject } from '../project'
import { diffProject } from '../sync'
import { type GraphPlan, type InstrumentPlan, type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'

/*
 * Every graph the content ships compiles to the channel counts it had before the plan worked them out per wire (I3a step 2):
 * the examples, the demo project and the Starters, as `diffProject` hands them to the engine (modules flattened), the
 * helpers of each note graph as `NoteControlGraph` compiles them, and the default graphs a new track, return, group and
 * master start from. The Factory is captured from Low Light, Glass Rain and the Starters (`factory/content.ts`), so their
 * graphs are its graphs (the plain note graph some of its items take is the Starters' own). The expectation was taken from
 * HEAD (46e5d14) before the compiler changed (`fixtures/shipped-channels.json`): per graph, the channels of every buffer in the order the plan places them, and every
 * node with more than one instance or more than one channel in its setup; none had an input that the downmix table takes.
 * Written again at I3b step 5, which rewired the content to the oscillator's `pitch` and routes on the cutoffs: 44 graphs moved,
 * each by mono buffers only (a filter's `cvAmount`, an oscillator's `frequency` and `pitchAmount` for its `pitch`, the rewire's
 * math nodes), no width and no wide node.
 */

const SETTINGS = { sampleRate: 48000 }

/** Channel counts in order, a run of one count written `count*length` (`1*45,2,1*3`). */
const runs = (counts: readonly number[]): string => {
  const parts: string[] = []
  for (let at = 0; at < counts.length; ) {
    let end = at
    while (end < counts.length && counts[end] === counts[at]) end++
    parts.push(end - at > 1 ? `${counts[at]}*${end - at}` : `${counts[at]}`)
    at = end
  }
  return parts.join(',')
}

/**
 * A plan's channel counts: every buffer's, in order (`runs`), then each wide node as `type@place×instances/setup channels layout`,
 * its place in its stage (the demo project's ids are made afresh each time), and each node with an input the downmix table
 * takes as `↓type@place`. Nothing shipped had such a wire (the patcher refused it), so none may appear.
 */
const countsOf = (plan: GraphPlan | InstrumentPlan, stages: readonly PlanStage[]): string => {
  const placed = stages.flatMap((stage) => stage.nodes.map((node, at) => ({ node, at })))
  const wide = placed
    .filter(({ node }) => node.setups.length > 1 || (node.setups[0]?.channels ?? 1) > 1)
    .map(({ node, at }) => `${node.type}@${at}×${node.setups.length}/${node.setups[0]?.channels}${String(node.setups[0]?.layout)}`)
  const downmixed = placed.filter(({ node }) => node.sums.some((sum) => sum.downmix !== undefined)).map(({ node, at }) => `↓${node.type}@${at}`)
  return [runs(plan.buffers.map((buffer) => buffer.channels)), ...wide, ...downmixed].join(' ')
}

/** A graph with every Track in fixed at two channels. */
const withTrackInAt2 = (patch: Patch): Patch => ({ ...patch, nodes: patch.nodes.map((node) => (node.type === 'trackIn' ? { ...node, channels: 2 } : node)) })

const graphCounts = (patch: Patch): string => {
  const plan = compileGraphPlan(patch, SETTINGS)
  return countsOf(plan, [plan.stage])
}

const instrumentCounts = (patch: Patch): string => {
  const plan = compileInstrumentPlan(patch, SETTINGS)
  return countsOf(plan, [plan.global, plan.voice, plan.shared])
}

/** The helpers of a note graph, as `NoteControlGraph` takes them out and compiles them. */
const helperCounts = (noteGraph: Patch): string => {
  const nodes = noteGraph.nodes.filter((node) => findNodeDefinition(node.type)?.global === true)
  const ids = new Set(nodes.map((node) => node.id))
  return graphCounts({ nodes, connections: noteGraph.connections.filter((wire) => ids.has(wire.to.node) && ids.has(wire.from.node)) })
}

/** Every graph of a project as the engine receives it, by `project/place:kind/graph`, a track's place in the commands. */
const projectCounts = (name: string, project: Project): Array<[string, string]> => {
  const found: Array<[string, string]> = []
  let track = 0
  for (const command of diffProject(null, project)) {
    if (command.type === 'master/setFx') found.push([`${name}/master/fx`, graphCounts(command.graph!)])
    if (command.type !== 'track/add') continue
    const at = `${name}/${track++}:${command.kind}`
    if (command.kind === 'instrument') {
      found.push([`${at}/patch`, instrumentCounts(command.patch!)])
      found.push([`${at}/notes`, helperCounts(command.noteGraph)])
    }
    found.push([`${at}/fx`, graphCounts(command.fx!)])
  }
  return found
}

/** Every shipped graph's channel counts, by name. */
const shippedCounts = async (): Promise<Record<string, string>> =>
  Object.fromEntries([
    ...exampleProjects.flatMap((example) => projectCounts(example.id, example.create())),
    ...projectCounts('demo', createDemoProject()),
    ...projectCounts('starters', (await loadFactoryModule()).createStarters()),
    ['default/patch', instrumentCounts(createDefaultPatch())],
    ['default/notes', helperCounts(createDefaultNoteGraph())],
    ['default/fx', graphCounts(createDefaultFxGraph())],
    // The default graph with its Track in fixed at 2, as a new audio track's was until I3a step 4 (`createDefaultFxGraph(2)`).
    ['default/fx-stereo', graphCounts(withTrackInAt2(createDefaultFxGraph()))],
    ['default/return', graphCounts(createDefaultReturnGraph())],
    ['default/group', graphCounts(createDefaultGroupGraph())],
    ['default/master', graphCounts(createDefaultMasterGraph())],
  ])

describe('the shipped graphs', () => {
  it('compile to the channel counts they had before the plan worked them out per wire', async () => {
    const counts = await shippedCounts()
    const fixture = new URL('./fixtures/shipped-channels.json', import.meta.url)
    if (process.env.WRITE_CHANNELS === '1') writeFileSync(fixture, `${JSON.stringify(counts, null, 1)}\n`)
    const expected = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, string>
    expect(Object.keys(counts).length).toBeGreaterThan(50)
    expect(counts).toEqual(expected)
  })
})
