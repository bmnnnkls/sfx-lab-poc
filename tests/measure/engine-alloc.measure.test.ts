import { describe, expect, it, vi } from 'vitest'
// The registry first (mocked below, with the latent node): the harness's modules build patches as they load.
import '../../src/core/dsp'
import { NOISE_BYTES, type SiteReport, bentScene, bentStillScene, forkDifference, formatSites, lateProbeScenes, liveArpScene, measureAllocations, newestScene, probeScenes, routedScene, setsScene, sitesMode, telemetryScene, unisonScene } from '../harness/alloc'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { takeReportAsync } from '../harness/report'

// The node with a latency that `scene/switch-bypass` switches (`latent-node.ts`): added to the registry for this file.
vi.mock('../../src/core/dsp/registry', async (importOriginal) => (await import('../harness/latent-node')).withLatentNode(await importOriginal<typeof import('../../src/core/dsp/registry')>(), (await import('../../src/core/dsp/active')).ACTIVE_SPEC))

/*
 * The engine PI's allocation probe: the bytes each node type and some scenes allocate per 128-frame block in steady state,
 * and the collections that follow (ADR-0013 rule 4). Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run measure -- tests/measure/engine-alloc.measure.test.ts
 * Scenes: Low Light's Drop, a pool that steals voices, a lane on a node parameter. Then every node type alone, then the late
 * scenes: Drop with no note event in its windows (`noNotesScene`), the arrangement, session audio clips and a count-in, each
 * with no note event in its windows. The count-in reads 0. (Until I3b step 3 the arrangement and the session audio clips carried the Note node's
 * remainder, about 32 B per held voice per block while the pitch wheel or pressure held a fraction; the voice's facts are a typed array
 * since.) And a clocked arpeggiator holding a chord, whose steps are note events. Last, every node type again with every
 * numeric parameter under a curve at once (`node/<type>/curve`, `cpu-modulation.ts`'s `curvedCases`), which must read 0 as the
 * plain node rows do. Then the routed scene (`routedScene`: routes and bindings from LFOs and Perlins ramping every block, a lane
 * on a routed parameter), with no note event in its windows, which must read 0; and the sets scene (`setsScene`: knobs, preset
 * recalls, route depths, the strip and the master set from outside every block, ramping), which must read 0 too; and the newest scene
 * (`newestScene`: voices read into the shared stage's sockets, the newest copied, an idle instrument's held), which must read 0; and the telemetry
 * scene (`telemetryScene`: a watched instrument whose effective values are read after every block), which must read 0. Last, the
 * channel rows (`node/<type>/4`, `graph/lifted-4`, `graph/downmix`), which must read 0; and after them the bent scene (`bentScene`: a
 * held chord and a note-on every beat under a moving wheel, pressure and CC 74) and its twin at rest, which must read the same: the
 * note events' bytes and nothing beyond them. Last of all the inputs the node rows leave unconnected, wired (`node/oscillator/fm`,
 * `cpu-nodes.ts`'s `wiredCases`), which must read 0; and after them the unison scene (`unisonScene`: the flagship voice at four
 * spread lanes, a held chord and *bent*'s clip notes), which must read *bent-still*'s note events and nothing beyond, and its twin
 * with the voices set from outside every few blocks (*unison-sets*), which reads the note events and what a set boxes. After them, live
 * notes through an arpeggiator and an echo (`liveArpScene`: a keyboard's presses, releases and pedal on a cycle), which must read 0,
 * and its twin with the chord held from the start and no command in a window (*live-arp-held*). After the switch, dormancy and sleep
 * scenes (I4b), the routing nodes alone (plain, at two channels, under a curve, at four channels; left out of the rows above, so every
 * row keeps its place) and the routing scene (`routingScene`: velocity layers, a router, a switch, a crossfader and a selector under a
 * fast LFO, I4b step 8), which must read 0. After the power scenes, the oscillator with its `pm` and its `sync` wired and at `high`
 * (`node/oscillator/pm`, `/sync`, `/high`, the rest of `wiredCases`, I5 step 5), and the filter with its drive, at `res` 1 and at `high`
 * (`node/filter/drive`, `/res`, `/high`, `cpu-nodes.ts`'s `filterCases`, I5 step 6), which must read 0. Then the DSP kit's helpers
 * alone as their cost rows run them (`alloc/kit/<name>`, `cpu-kit.ts`'s `kitCases`, I5 step 2 on), which must read 0. Last of all the
 * envelope with its curves at ±1 and with `velocity` on a ramping velocity, at full rate and in block mode (`node/envelope/curves=1`,
 * `/curves=-1`, `/velocity-ramp`, `/velocity-ramp/block`, `cpu-nodes.ts`'s `envelopeCases`, I5 step 7), which must read 0; and after
 * them the LFO's smooth shape, one-shot, a fade and block mode (`node/lfo/smooth`, `/one-shot`, `/fade`, `/block`, `cpu-nodes.ts`'s
 * `lfoCases`, I5 step 8), which must read 0; and after them the comb with its pick position and a pitch gliding on a buffer
 * (`node/comb/position`, `/glide`, `cpu-nodes.ts`'s `combCases`, I5 step 9), which must read 0; and after them the oscillator as a
 * saw and as a pulse at width 0.5 (`node/oscillator/saw`, `/pulse`, `cpu-nodes.ts`'s `waveformCases`, I5 step 12), which must read 0;
 * and last a track's mute and its sends' fades on two strips alone (`strip/mute-fade`, `alloc.ts`'s `stripMuteFadeCase`, I5 step 13),
 * which must read 0.
 * Since I4a step 6 note events are rows of reused lists with numeric identities, which allocate nothing in a range. A few scenes still
 * read a byte or two a block from paths that run once a note and stay at a lower tier (the parameter table and the Note node in a
 * block a note splits) and from the commands of the live scene, the state the owner accepted (BACKLOG X24).
 * docs/dev/verification.md. About 4 minutes.
 * With ALLOC_SITES=1 the scenes and the five worst nodes are sampled once more by V8's heap profiler, and the top twenty
 * stacks and the top twenty functions of each are printed and written to the JSON as `sites`. ALLOC_SITES=noinline does the same with
 * the optimiser's inlining off for the whole run (the rows too): what is attributed to a function depends on what was inlined into it.
 * Prints one JSON object { sites?, caseOrder, noiseBytes, inlining, note, environment, loadBefore, loadAfter, baseline, alloc }; with
 * MEASURE_OUT_DIR=<folder> it also writes the same JSON to <folder>/cpu-alloc.json (the helper's name for the section).
 * Allocation does not depend on the load of the machine, so two runs agree on a busy one; the runner matters all the same (the
 * module runner of the default config allocates for itself), so it runs under vitest.measure.config.ts like the others.
 * Rows are measured before any site is sampled, so ALLOC_SITES does not change them. The fork tests at the end check that a scene
 * rendered again on a second engine is sample for sample the same, which the chunked pass of a collecting window relies on.
 * The scene rows are the arbiter; the clean node list is conditional on the harness inputs and the order of the cases.
 * Skipped in the normal suite.
 */

const NOTE =
  'The scene rows are the arbiter. A node row is that node alone on the harness inputs, in the order of caseOrder; a node that reads clean there can still allocate in the engine (oscillator is clean alone and allocates in Drop), and the math nodes share one process, so a row depends on which cases ran before it. A byte count below noiseBytes a window reads as 0.'

describe.runIf(process.env.MEASURE)('engine allocation measure', () => {
  /** The blocks each row ran before its first trial, from the run above: the fork check starts its windows there. */
  const warmUps = new Map<string, number>()

  it('prints the bytes every node type and the scenes allocate per block', async () => {
    const mode = sitesMode(process.env.ALLOC_SITES)
    let sites: SiteReport[] = []
    let caseOrder: string[] = []
    let inlining = true
    const rows = await takeReportAsync(
      'alloc',
      SAMPLE_RATE,
      BLOCK_SIZE,
      async () => {
        const report = await measureAllocations(mode)
        sites = report.sites
        caseOrder = report.caseOrder
        inlining = report.inlining
        return report.rows
      },
      () => ({ ...(sites.length > 0 ? { sites } : {}), caseOrder, noiseBytes: NOISE_BYTES, inlining, note: NOTE }),
    )
    // stdout, as the JSON: console.log did not reach the terminal under the native runner.
    for (const report of sites) process.stdout.write(`\n${formatSites(report)}\n`)
    for (const row of rows) warmUps.set(row.id, row.warmUpBlocks ?? 0)
    expect(rows.length).toBeGreaterThan(0)
  }, 3_600_000)

  // The chunked pass of a window that collects renders it again on a second engine advanced to the same block. That is the same
  // audio only if the engine is deterministic: every sample of both channels of the three trial windows of each scene, at the
  // blocks the measured trials started at (the row's `warmUpBlocks`) and as long as they were (`trialBlocks`).
  it('renders every scene the same on a fork advanced to each trial window', () => {
    for (const scene of [...probeScenes(), ...lateProbeScenes(), routedScene(), setsScene(), newestScene(), telemetryScene(), bentScene(), bentStillScene(), unisonScene(), unisonScene(true), liveArpScene(), liveArpScene(false)]) {
      const from = warmUps.get(`alloc/${scene.id}`)
      expect(from).toBeGreaterThan(0)
      expect({ scene: scene.id, difference: forkDifference(scene, from as number) }).toEqual({ scene: scene.id, difference: 0 })
    }
  }, 3_600_000)
})
