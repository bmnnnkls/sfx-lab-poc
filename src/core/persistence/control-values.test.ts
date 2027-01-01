import { readFileSync } from 'node:fs'
import { CURRENT_VERSION } from './format'
import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from './project-file'

const fixture = readFileSync(new URL('./fixtures/v16-instance-values.sfxlab.json', import.meta.url), 'utf8')
const read = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

describe('v2 control value persistence', () => {
  it('round trips the v2 instance-value fixture', () => {
    const loaded = read(fixture)
    expect(loaded.warnings).toEqual([])
    expect(loaded.project.controlValues).toHaveLength(1)
    expect(read(serializeProject(loaded.project)).project).toEqual(loaded.project)
    expect(JSON.parse(serializeProject(loaded.project)).version).toBe(CURRENT_VERSION)
  })
  it('drops malformed/nonfinite entries with warnings and bounds the collection', () => {
    const raw = JSON.parse(fixture)
    const valid = raw.project.controlValues[0]
    raw.project.controlValues = [valid, { ...valid, value: 'bad' }, { ...valid, target: { ...valid.target, path: new Array(33).fill({ nodeId: 'a', moduleId: 'm' }) } }, { ...valid, target: { ...valid.target, owner: {} } }]
    const result = read(JSON.stringify(raw))
    expect(result.project.controlValues).toHaveLength(1)
    expect(result.warnings).toHaveLength(3)
    raw.project.controlValues = new Array(4097).fill(valid)
    expect(read(JSON.stringify(raw)).warnings).toContain('Only the first 4096 control values were kept')
  })
  it('adds no base values to a project that has none', () => {
    const plain = readFileSync(new URL('./fixtures/v16-minimal.sfxlab.json', import.meta.url), 'utf8')
    const loaded = read(plain)
    expect(loaded.project.controlValues).toBeUndefined()
    expect(loaded.warnings).toEqual([])
    expect(read(serializeProject(loaded.project)).project).toEqual(loaded.project)
  })
})
