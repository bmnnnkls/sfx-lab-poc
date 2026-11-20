import { describe, expect, it } from 'vitest'
import { GraphBuilds, type PendingBuild } from './graph-builds'

/* The engine's pending builds and their budget (ADR-0010 rule 2), on builds made of steps of given units. */

/** A build of steps of `steps` units, logging what happens to it into `log`. */
const fake = (name: string, steps: readonly number[], log: string[], fail = -1): PendingBuild & { readonly taken: number } => {
  let next = 0
  let last = 0
  return {
    get lastPlaced() {
      return last
    },
    get taken() {
      return next
    },
    advance(budget: number, alone: boolean): number {
      let placed = 0
      while (next < steps.length) {
        const units = steps[next] as number
        if (placed + units > budget && !(alone && placed === 0)) break
        last = placed
        if (next === fail) throw new Error('create threw')
        next++
        placed += units
      }
      last = placed
      return placed
    },
    get ready() {
      return next >= steps.length
    },
    install: () => log.push(`install ${name}`),
    drop: () => log.push(`drop ${name}`),
  }
}

describe('the builds of an engine', () => {
  it('with no budget, makes and installs a build where it starts', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.start(fake('a', [5, 50, 5], log), null)
    expect(log).toEqual(['install a'])
    expect(builds.count).toBe(0)
  })

  it('with a budget, places at most it a block across the builds in the order they started, and installs each when ready', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.setBudget(4)
    const a = fake('a', [1, 1, 3, 1], log)
    const b = fake('b', [1, 1], log)
    builds.start(a, null)
    builds.start(b, null)
    expect(builds.step()).toBe(1)
    // a takes two, its 3 doesn't fit; b takes its two and is installed.
    expect(builds.lastUnits).toBe(4)
    expect(log).toEqual(['install b'])
    expect(builds.step()).toBe(1)
    expect(builds.lastUnits).toBe(4)
    expect(log).toEqual(['install b', 'install a'])
    expect(builds.count).toBe(0)
    expect(builds.step()).toBe(0)
    expect(builds.lastUnits).toBe(0)
  })

  it('lets a step bigger than the budget go alone, at the start of a block', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.setBudget(4)
    builds.start(fake('a', [2, 9, 1], log), null)
    builds.step()
    expect(builds.lastUnits).toBe(2)
    builds.step()
    expect(builds.lastUnits).toBe(9)
    builds.step()
    expect(builds.lastUnits).toBe(1)
    expect(log).toEqual(['install a'])
  })

  it('drops the build a new one replaces, and one removed, without installing them', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.setBudget(1)
    const first = fake('first', [1, 1, 1], log)
    builds.start(first, null)
    builds.step()
    builds.start(fake('second', [1, 1], log), first)
    expect(log).toEqual(['drop first'])
    const third = fake('third', [1], log)
    builds.start(third, null)
    builds.remove(third)
    for (let i = 0; i < 5; i++) builds.step()
    expect(log).toEqual(['drop first', 'drop third', 'install second'])
  })

  it('drops a build whose step throws and counts it, and the others go on', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.setBudget(10)
    builds.start(fake('bad', [1, 1, 1], log, 1), null)
    builds.start(fake('good', [1, 1], log), null)
    builds.step()
    expect(builds.failures).toBe(1)
    expect(log).toEqual(['drop bad', 'install good'])
    // The step bad placed before it threw was work done in the block.
    expect(builds.lastUnits).toBe(1 + 2)
  })

  it('with no budget, forgets a build that throws where it starts, and the error goes on', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    expect(() => builds.start(fake('bad', [1, 1], log, 1), null)).toThrow('create threw')
    expect(log).toEqual(['drop bad'])
  })

  it('holds a build whose install waits at its gate (a duck fading), budget or not, and installs it at a later edge', () => {
    /** A build of `steps` whose install says no to the first `asks` advances that reach it. */
    const gated = (name: string, steps: readonly number[], log: string[], asks: number): PendingBuild => {
      const inner = fake(name, steps, log)
      let asked = 0
      let waiting = false
      return {
        get lastPlaced() {
          return inner.lastPlaced
        },
        advance(budget: number, alone: boolean): number {
          const placed = inner.advance(budget, alone)
          if (inner.ready && asked < asks) {
            asked++
            waiting = true
          } else if (inner.ready) waiting = false
          return placed
        },
        get ready() {
          return inner.ready && !waiting
        },
        get waiting() {
          return waiting
        },
        install: inner.install,
        drop: inner.drop,
      }
    }
    // No budget: made where it starts, then held; installed by the step after its gate opens.
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.start(gated('a', [3, 3], log, 2), null)
    expect(log).toEqual([])
    expect(builds.count).toBe(1)
    builds.step()
    expect(log).toEqual([])
    builds.step()
    expect(log).toEqual(['install a'])
    expect(builds.lastInstalls).toBe(1)
    // A budget: its install begins (the gate's first no) at one edge, and it is installed at a later one.
    builds.setBudget(4)
    builds.start(gated('b', [2, 2], log, 1), null)
    builds.step()
    expect(builds.lastInstallsBegun).toBe(1)
    expect(builds.lastInstalls).toBe(0)
    builds.step()
    expect(builds.lastInstallsBegun).toBe(0)
    expect(builds.lastInstalls).toBe(1)
    expect(log).toEqual(['install a', 'install b'])
  })

  it('counts the fallbacks its owners report', () => {
    const builds = new GraphBuilds()
    builds.fallback()
    expect(builds.fallbacks).toBe(1)
  })

  it('with the budget taken away, builds every pending build at the next block', () => {
    const log: string[] = []
    const builds = new GraphBuilds()
    builds.setBudget(1)
    builds.start(fake('a', [1, 1, 1, 1], log), null)
    builds.setBudget(null)
    builds.step()
    expect(builds.lastUnits).toBe(4)
    expect(log).toEqual(['install a'])
  })
})
