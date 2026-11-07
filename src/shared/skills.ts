/**
 * SKILL.md: a Markdown file with a small YAML front-matter block (`name`, `description`) followed by instructions.
 * This is a deliberately tiny parser: single-line values, quoted values and `>` / `|` block scalars. Unknown keys are kept
 * (so importing and re-exporting a skill does not lose fields such as `allowed-tools`).
 */
export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const LIMITS = { name: 64, description: 1024, body: 100_000, resourceFiles: 20, resourceChars: 200_000, totalChars: 600_000 }

export interface ParsedSkill { name: string; description: string; body: string; extra: Record<string, string>; errors: string[] }

export function validateSkillName(name: string): string | null {
  if (!name) return 'A skill needs a name.'
  if (name.length > LIMITS.name) return `The name can be at most ${LIMITS.name} characters.`
  if (!SKILL_NAME.test(name)) return 'Use lowercase letters, digits and single hyphens (for example "code-review").'
  return null
}

export function parseSkillMd(raw: string): ParsedSkill {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  const errors: string[] = []
  const fm = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (!fm) return { name: '', description: '', body: text.trim(), extra: {}, errors: ['SKILL.md must start with a "---" front-matter block containing name and description.'] }
  const fields: Record<string, string> = {}
  const lines = fm[1].split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/.exec(lines[i])
    if (!m) continue
    const key = m[1]
    let val = m[2].trim()
    if (val === '>' || val === '|' || val === '>-' || val === '|-') {
      const folded = val.startsWith('>')
      const block: string[] = []
      while (i + 1 < lines.length && (/^[ \t]+/.test(lines[i + 1]) || lines[i + 1] === '')) block.push(lines[++i].replace(/^[ \t]+/, ''))
      val = (folded ? block.join(' ').replace(/\s+/g, ' ') : block.join('\n')).trim()
    } else if ((val.startsWith('"') && val.endsWith('"') && val.length >= 2) || (val.startsWith("'") && val.endsWith("'") && val.length >= 2)) {
      val = val.startsWith('"') ? safeJson(val) : val.slice(1, -1).replace(/''/g, "'")
    }
    fields[key] = val
  }
  const { name = '', description = '', ...extra } = fields
  const nameErr = validateSkillName(name)
  if (nameErr) errors.push(nameErr)
  if (!description.trim()) errors.push('A skill needs a description (what it does and when to use it).')
  if (description.length > LIMITS.description) errors.push(`The description can be at most ${LIMITS.description} characters.`)
  const body = text.slice(fm[0].length).trim()
  if (body.length > LIMITS.body) errors.push(`The instructions are longer than ${LIMITS.body.toLocaleString()} characters.`)
  return { name, description, body, extra, errors }
}

function safeJson(s: string): string { try { return JSON.parse(s) as string } catch { return s.slice(1, -1) } }

const needsQuotes = (v: string) => v === '' || /^[\s>|&*!%@`#'"\-?[\]{},]|: |\s#|\n|:$|\s$/.test(v)

export function serializeSkillMd(s: { name: string; description: string; body: string; extra?: Record<string, string> }): string {
  const q = (v: string) => (needsQuotes(v) ? JSON.stringify(v) : v)
  const lines = ['---', `name: ${s.name}`, `description: ${q(s.description.replace(/\s*\n\s*/g, ' ').trim())}`]
  for (const [k, v] of Object.entries(s.extra ?? {})) if (!v.includes('\n')) lines.push(`${k}: ${q(v)}`)
  lines.push('---', '', s.body.trim(), '')
  return lines.join('\n')
}
