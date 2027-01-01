import { describe, expect, it } from 'vitest'
import { setProjectQuality } from '../project'
import { createDemoProject } from '../examples'
import { CURRENT_VERSION } from './format'
import { parseProject, serializeProject } from './project-file'

/** The I5 plan's step 4: the project's `quality` in a saved file (ADR-0011 rule 3, ADR-0002 rule 2: read under the same version, no bump). */

const parseOk = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

const saved = (change: (project: Record<string, any>) => void): string => {
  const project = JSON.parse(serializeProject(createDemoProject())).project
  change(project)
  return JSON.stringify({ format: 'sfx-lab-project', version: CURRENT_VERSION, project })
}

describe('a saved project\'s quality', () => {
  it('reads a file without it as normal, silently, and writes none back', () => {
    const { project, warnings } = parseOk(saved(() => undefined))
    expect(warnings).toEqual([])
    expect(project.quality).toBeUndefined()
    const written = JSON.parse(serializeProject(project))
    expect(written.version).toBe(CURRENT_VERSION)
    expect('quality' in written.project).toBe(false)
  })

  it('keeps draft, normal and high as they are, and round-trips them', () => {
    for (const quality of ['draft', 'normal', 'high'] as const) {
      const { project, warnings } = parseOk(saved((raw) => (raw.quality = quality)))
      expect(warnings).toEqual([])
      expect(project.quality).toBe(quality)
      expect(parseOk(serializeProject(project)).project.quality).toBe(quality)
    }
    const set = setProjectQuality(createDemoProject(), 'high')
    expect(parseOk(serializeProject(set)).project.quality).toBe('high')
  })

  it('drops a value that is not one of the three, with a warning', () => {
    for (const bad of ['ultra', 2, null, '', { level: 'high' }, ['high']]) {
      const { project, warnings } = parseOk(saved((raw) => (raw.quality = bad)))
      expect(project.quality, JSON.stringify(bad)).toBeUndefined()
      expect(warnings, JSON.stringify(bad)).toEqual(['The project: invalid quality dropped; it plays at normal quality'])
    }
  })

  it('takes the field away when it is set back to normal', () => {
    const base = createDemoProject()
    const high = setProjectQuality(base, 'high')
    expect(high.quality).toBe('high')
    expect(setProjectQuality(high, 'normal')).toEqual(base)
    expect('quality' in setProjectQuality(high, undefined)).toBe(false)
    expect(setProjectQuality(base, 'normal')).toBe(base)
    expect(setProjectQuality(high, 'high')).toBe(high)
    expect(setProjectQuality(base, 'ultra' as never)).toBe(base)
  })
})
