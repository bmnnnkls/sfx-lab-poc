import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setDormancyDefault } from './plan-dormancy'
import {
  BLOCK,
  type Cell,
  bypassCells,
  controlCells,
  exitCells,
  flattenedShape,
  graphShape,
  heard,
  installCells,
  largestDifference,
  limitCells,
  readerCells,
  renderCell,
  secondDifference,
  stageCells,
  switchlessCells,
} from './use-differential-fixtures'

/*
 * The differential test of module uses as scopes (I4b step 4's check; ADR-0008 rules 3, 4, 13 to 18; REPORT-i4b-module-boundaries
 * section 8). Each cell renders a patch U, whose use is switched by its `active`, and the oracle G (`oracleOf`): U's flat patch with every
 * use gone and a plain *Gain* after each output of the use on the wires that leave it (innermost use first), before each sink and *Send*
 * inside it, and on a pair's dry path, those gains switched on the use's schedule by the committed node switch of steps 2 and 3. A node's
 * fade and a use's are the same raised cosine from the same block edge, so the two agree within 1e-6 through the fade and the off period.
 *
 * What makes them comparable: the sources are outside the use and the nodes inside are stateless (gains, a control), so a use that stops
 * and wakes plays as one whose nodes ran on, the wake included (a binding inside the use reads its source inside it, which stops and wakes
 * with it, so it renders as in G: every cell is compared over the whole render). A use with a node inside that keeps its input in its
 * state (a filter, a delay) takes two fades: such modules are left out of the 1e-6 grid (only the stated limit's member has one, held to
 * its limit).
 *
 * Families: the control (a node's own switch, and a `whenInactive` install on it, against the same gains: the oracle holds where the code
 * is committed), the readers in one insert graph (kind × inside or outside, at every level × nesting 0 to 2 × the level switched × blocks
 * of 128, 37, and 1 for nesting 0), sinks and *Sends* inside uses (fed from every level, in an insert graph and an instrument's voices),
 * points written by a math node or a control, readers in a later stage of an instrument, bypass, installs at each quarter of the fade, and
 * the Design's two stated limits (no cut, G outside the fade). Every cell's switch must be heard in G. `DIFF_REPORT=1` prints every cell's
 * figure.
 *
 * A failing cell is a defect at the boundary, not the oracle's (the control family checks the oracle on committed code); none is skipped.
 *
 * Rendered with the dormancy walks off (`setDormancyDefault('static')`, the default put back after the file's tests): the oracle tests the
 * boundary, not the walks. With them a source outside the use whose every reader is inside the off use, or behind G's off gains, stops too
 * (ADR-0008 rule 7), and an oscillator before an off use that takes two fades (a node inside keeps its input) freezes a fade later in U than
 * in its explicit-gain twin G, so it wakes at another phase. `dormancy-differential.test.ts` holds the walks over the same cells.
 */

beforeAll(() => setDormancyDefault('static'))
afterAll(() => setDormancyDefault('walk'))

const TOLERANCE = 1e-6
/** The click bound of `module-scopes.test.ts`: the largest second difference on the 110 Hz sine at −20 dBFS. */
const CLICK = -60

const families: ReadonlyArray<readonly [string, () => Cell[]]> = [
  ['the oracle against a node\'s own switch (the control)', controlCells],
  ['readers in one insert graph', readerCells],
  ['what leaves the graph from inside uses (sinks and Sends)', exitCells],
  ['points written by a node with no switch of its own', switchlessCells],
  ['readers in a later stage', stageCells],
  ['bypass', bypassCells],
  ['installs during the use\'s fade', installCells],
  ['the stated limits', limitCells],
]

const report = (line: string): void => {
  if (process.env.DIFF_REPORT === '1') process.stdout.write(`${line}\n`)
}

describe('the cells\' patches', () => {
  it('flatten to the cell\'s flat graph: U\'s uses hold exactly the graph G is built from', () => {
    for (const [, cells] of families) {
      for (const cell of cells()) expect(flattenedShape(cell), `${cell.family}: ${cell.name}`).toEqual(graphShape(cell.flat))
    }
  })
})

for (const [family, cells] of families) {
  describe(family, () => {
    for (const cell of cells()) {
      it(cell.name, () => {
        const { u, g, still } = renderCell(cell)
        const difference = largestDifference(cell, u, g)
        const click = cell.limit === true ? secondDifference(u.out, 2 * BLOCK) : undefined
        const effect = heard(g, still)
        report(`${cell.family}\t${cell.name}\t${difference.value.toExponential(3)}\t${difference.where}@${difference.at}\theard ${effect.toExponential(2)}${click === undefined ? '' : `\tclick ${click.toFixed(1)} dBFS`}`)
        // The switch is heard in G, so a cell where neither side switched could not pass.
        expect(effect, 'what the switch does to G').toBeGreaterThan(1e-3)
        expect(difference.value, `U against G, largest at ${difference.where} frame ${difference.at}`).toBeLessThanOrEqual(TOLERANCE)
        if (click !== undefined) expect(click, 'the largest second difference').toBeLessThan(CLICK)
      })
    }
  })
}
