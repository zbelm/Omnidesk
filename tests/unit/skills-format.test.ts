import { describe, it, expect } from 'vitest'
import { parseSkillMd, serializeSkillMd, validateSkillName } from '../../src/shared/skills'

describe('SKILL.md parsing', () => {
  it('reads name, description and body, with CRLF and a BOM', () => {
    const p = parseSkillMd('﻿---\r\nname: code-review\r\ndescription: Reviews code. Use when asked to review.\r\n---\r\n\r\n# Steps\r\n1. Read it\r\n')
    expect(p).toMatchObject({ name: 'code-review', description: 'Reviews code. Use when asked to review.', errors: [] })
    expect(p.body).toBe('# Steps\n1. Read it')
  })
  it('handles quoted values, folded blocks and keeps unknown keys', () => {
    const p = parseSkillMd('---\nname: seo\ndescription: >\n  Audits pages\n  for SEO issues.\nallowed-tools: Read, Grep\nlicense: "MIT"\n---\nBody')
    expect(p.description).toBe('Audits pages for SEO issues.')
    expect(p.extra).toEqual({ 'allowed-tools': 'Read, Grep', license: 'MIT' })
    expect(parseSkillMd('---\nname: a\ndescription: "Has: a colon # and quotes \\"x\\""\n---\nb').description).toBe('Has: a colon # and quotes "x"')
    expect(parseSkillMd("---\nname: a\ndescription: 'it''s fine'\n---\nb").description).toBe("it's fine")
  })
  it('reports clear problems instead of guessing', () => {
    expect(parseSkillMd('no front matter').errors[0]).toMatch(/front-matter/)
    expect(parseSkillMd('---\nname: Bad Name\ndescription: x\n---\nb').errors.join(' ')).toMatch(/lowercase/)
    expect(parseSkillMd('---\nname: ok\n---\nb').errors.join(' ')).toMatch(/description/)
    expect(parseSkillMd('---\nname: ok\ndescription: ' + 'x'.repeat(1025) + '\n---\nb').errors.join(' ')).toMatch(/at most 1024/)
  })
  it('validates names', () => {
    for (const ok of ['a', 'code-review', 'a1-b2']) expect(validateSkillName(ok)).toBeNull()
    for (const bad of ['', 'Code', 'a_b', '-a', 'a-', 'a--b', 'a b', 'x'.repeat(65)]) expect(validateSkillName(bad)).not.toBeNull()
  })
  it('round-trips, quoting values that need it, and never loses extra keys', () => {
    const src = { name: 'qa-checks', description: 'Run QA: smoke tests # and more', body: '# Title\n\nSteps.', extra: { 'allowed-tools': 'Read, Bash(npm test)' } }
    const text = serializeSkillMd(src)
    const back = parseSkillMd(text)
    expect(back).toMatchObject({ name: 'qa-checks', description: 'Run QA: smoke tests # and more', body: '# Title\n\nSteps.', errors: [] })
    expect(back.extra).toEqual(src.extra)
  })
})
