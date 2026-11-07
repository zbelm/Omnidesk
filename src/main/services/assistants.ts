import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Db } from '../db'
import { assistants, assistantSkills, conversations, projects, skills, workflowSteps } from '../db/schema'
import type { PermissionLevel, ProviderId } from '@shared/types'
import { normalizeTools, permissionCap, PROJECT_ACCESS, type AssistantTool, type ProjectAccess, type Scope } from '@shared/assistants'
import { LIMITS, parseSkillMd, serializeSkillMd, validateSkillName } from '@shared/skills'
import type { Audit } from './audit'

const SKILL_CONTEXT_CHARS = 40_000

const parseJson = <T>(s: string, fallback: T): T => { try { return JSON.parse(s) as T } catch { return fallback } }
const looksBinary = (b: Buffer) => { const n = Math.min(b.length, 8192); for (let i = 0; i < n; i++) if (b[i] === 0) return true; return false }

export interface SkillInput { id?: string; name: string; description: string; body: string; scope: Scope; projectId: string | null; enabled: boolean; extra?: Record<string, string>; resources?: Record<string, string> }
export interface AssistantInput {
  id?: string; name: string; description: string; instructions: string; provider: ProviderId | null; model: string | null
  allowedTools: string[]; projectAccess: ProjectAccess; scope: Scope; projectId: string | null; skillIds: string[]
}

export interface AssistantContext {
  /** Text added to the model's system prompt (identity, instructions and enabled skills). */
  system: string
  includeProjectInstructions: boolean
  includeProjectFiles: boolean
  permissionCap: PermissionLevel
  provider: ProviderId | null
  model: string | null
  skills: { id: string; name: string }[]
  skipped: { name: string; reason: string }[]
}

export function createAssistants(db: Db, audit: Audit) {
  const skillRow = (id: string) => { const s = db.select().from(skills).where(eq(skills.id, id)).get(); if (!s) throw new Error('Skill not found'); return s }
  const skillView = (s: typeof skills.$inferSelect) => ({
    id: s.id, name: s.name, description: s.description, body: s.body, scope: s.scope as Scope, projectId: s.projectId, enabled: s.enabled, source: s.source as 'user' | 'imported',
    extra: parseJson<Record<string, string>>(s.extra, {}), resourceNames: Object.keys(parseJson<Record<string, string>>(s.resources, {})), createdAt: s.createdAt, updatedAt: s.updatedAt
  })
  const assistantRow = (id: string) => { const a = db.select().from(assistants).where(eq(assistants.id, id)).get(); if (!a) throw new Error('Assistant not found'); return a }
  const assistantView = (a: typeof assistants.$inferSelect) => {
    const tools = normalizeTools(parseJson<string[]>(a.allowedTools, []))
    return {
      id: a.id, name: a.name, description: a.description, instructions: a.instructions, provider: a.provider, model: a.model, allowedTools: tools, projectAccess: a.projectAccess as ProjectAccess,
      scope: a.scope as Scope, projectId: a.projectId, skillIds: db.select({ id: assistantSkills.skillId }).from(assistantSkills).where(eq(assistantSkills.assistantId, a.id)).all().map((r) => r.id),
      permissionCap: permissionCap(tools), createdAt: a.createdAt, updatedAt: a.updatedAt
    }
  }
  const assertProject = (scope: Scope, projectId: string | null) => {
    if (scope === 'project') { if (!projectId || !db.select().from(projects).where(eq(projects.id, projectId)).get()) throw new Error('Choose a project for a project-scoped item.') }
    else if (projectId) throw new Error('A global item cannot belong to a project.')
  }
  /** A skill is visible to a project when it is global or belongs to that project. */
  const visible = (s: { scope: string; projectId: string | null }, projectId: string | null) => s.scope === 'global' || (projectId !== null && s.projectId === projectId)

  const svc = {
    // ------------------------------------------------------------------ skills
    listSkills(projectId?: string | null) {
      return db.select().from(skills).orderBy(asc(skills.name)).all().filter((s) => projectId === undefined || visible(s, projectId)).map(skillView)
    },
    getSkill: (id: string) => skillView(skillRow(id)),
    saveSkill(input: SkillInput) {
      const err = validateSkillName(input.name)
      if (err) throw new Error(err)
      if (!input.description.trim()) throw new Error('A skill needs a description (what it does and when to use it).')
      if (input.description.length > LIMITS.description) throw new Error(`The description can be at most ${LIMITS.description} characters.`)
      if (input.body.length > LIMITS.body) throw new Error(`The instructions are longer than ${LIMITS.body.toLocaleString()} characters.`)
      assertProject(input.scope, input.projectId)
      const clash = db.select().from(skills).where(and(eq(skills.name, input.name), eq(skills.scope, input.scope))).all().find((s) => s.projectId === input.projectId && s.id !== input.id)
      if (clash) throw new Error(`A ${input.scope} skill named "${input.name}" already exists.`)
      const now = Date.now()
      const id = input.id ?? randomUUID()
      const existing = input.id ? db.select().from(skills).where(eq(skills.id, input.id)).get() : undefined
      const values = {
        name: input.name, description: input.description.trim(), body: input.body, scope: input.scope, projectId: input.projectId, enabled: input.enabled,
        extra: JSON.stringify(input.extra ?? parseJson(existing?.extra ?? '{}', {})), resources: input.resources ? JSON.stringify(input.resources) : existing?.resources ?? '{}', updatedAt: now
      }
      if (existing) db.update(skills).set(values).where(eq(skills.id, id)).run()
      else db.insert(skills).values({ id, ...values, source: 'user', createdAt: now }).run()
      audit.log('user', existing ? 'skill.update' : 'skill.create', input.name)
      return skillView(skillRow(id))
    },
    setSkillEnabled(id: string, enabled: boolean) {
      skillRow(id)
      db.update(skills).set({ enabled, updatedAt: Date.now() }).where(eq(skills.id, id)).run()
      audit.log('user', enabled ? 'skill.enable' : 'skill.disable', id)
      return skillView(skillRow(id))
    },
    deleteSkill(id: string) { const s = skillRow(id); db.delete(skills).where(eq(skills.id, id)).run(); audit.log('user', 'skill.delete', s.name) },

    /** Imports a folder containing SKILL.md (plus optional supporting text files). Nothing is executed. */
    importSkillFolder(dir: string, scope: Scope, projectId: string | null) {
      const root = resolve(dir)
      const mdPath = join(root, 'SKILL.md')
      if (!existsSync(mdPath) || !statSync(mdPath).isFile()) throw new Error('That folder has no SKILL.md.')
      const parsed = parseSkillMd(readFileSync(mdPath, 'utf8'))
      if (parsed.errors.length) throw new Error(parsed.errors.join(' '))
      const resources: Record<string, string> = {}
      const skipped: string[] = []
      let total = 0
      const walk = (d: string, rel: string, depth: number): void => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (e.name.startsWith('.') || e.name === 'node_modules') continue
          const r = rel ? `${rel}/${e.name}` : e.name
          const p = join(d, e.name)
          if (e.isDirectory()) { if (depth < 3) walk(p, r, depth + 1); else skipped.push(`${r}/ (too deep)`); continue }
          if (!e.isFile() || r === 'SKILL.md') continue
          if (Object.keys(resources).length >= LIMITS.resourceFiles) { skipped.push(`${r} (too many files)`); continue }
          const st = statSync(p)
          if (st.size > LIMITS.resourceChars) { skipped.push(`${r} (too large)`); continue }
          const buf = readFileSync(p)
          if (looksBinary(buf)) { skipped.push(`${r} (binary)`); continue }
          if (total + buf.length > LIMITS.totalChars) { skipped.push(`${r} (size limit)`); continue }
          total += buf.length; resources[r] = buf.toString('utf8')
        }
      }
      walk(root, '', 0)
      const saved = svc.saveSkill({ name: parsed.name, description: parsed.description, body: parsed.body, scope, projectId, enabled: true, extra: parsed.extra, resources })
      db.update(skills).set({ source: 'imported' }).where(eq(skills.id, saved.id)).run()
      audit.log('user', 'skill.import', `${parsed.name} from ${basename(root)} (${Object.keys(resources).length} supporting files, ${skipped.length} skipped)`)
      return { skill: skillView(skillRow(saved.id)), skipped }
    },

    /** Writes <dest>/<name>/SKILL.md and supporting files. Never overwrites an existing folder. */
    exportSkill(id: string, destDir: string): { path: string; files: number } {
      const s = skillRow(id)
      const out = join(resolve(destDir), s.name)
      if (existsSync(out)) throw new Error(`"${out}" already exists. Choose another folder.`)
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'SKILL.md'), serializeSkillMd({ name: s.name, description: s.description, body: s.body, extra: parseJson(s.extra, {}) }), 'utf8')
      let files = 1
      for (const [rel, content] of Object.entries(parseJson<Record<string, string>>(s.resources, {}))) {
        const target = resolve(out, rel)
        if (rel.startsWith('/') || rel.includes('..') || /^[a-zA-Z]:/.test(rel) || !target.startsWith(out)) continue // never write outside the export folder
        mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, content, 'utf8'); files++
      }
      audit.log('user', 'skill.export', `${s.name} -> ${out}`)
      return { path: out, files }
    },

    // ------------------------------------------------------------------ assistants
    listAssistants(projectId?: string | null) {
      return db.select().from(assistants).orderBy(asc(assistants.name)).all().filter((a) => projectId === undefined || visible(a, projectId)).map(assistantView)
    },
    getAssistant: (id: string) => assistantView(assistantRow(id)),
    saveAssistant(input: AssistantInput) {
      if (!input.name.trim()) throw new Error('Give the assistant a name.')
      if (!!input.provider !== !!input.model) throw new Error('Choose both a provider and a model, or neither.')
      if (!(PROJECT_ACCESS as readonly string[]).includes(input.projectAccess)) throw new Error('Unknown project access setting.')
      if (input.instructions.length > 50_000) throw new Error('Instructions are too long.')
      assertProject(input.scope, input.projectId)
      for (const sid of input.skillIds) {
        const s = skillRow(sid)
        if (input.scope === 'global' && s.scope === 'project') throw new Error(`"${s.name}" is specific to one project, so a global assistant cannot use it.`)
        if (input.scope === 'project' && s.scope === 'project' && s.projectId !== input.projectId) throw new Error(`"${s.name}" belongs to a different project.`)
      }
      const now = Date.now()
      const id = input.id ?? randomUUID()
      const tools = normalizeTools(input.allowedTools)
      const existing = input.id ? db.select().from(assistants).where(eq(assistants.id, input.id)).get() : undefined
      db.transaction((tx) => {
        const values = { name: input.name.trim(), description: input.description, instructions: input.instructions, provider: input.provider, model: input.model, allowedTools: JSON.stringify(tools), projectAccess: input.projectAccess, scope: input.scope, projectId: input.projectId, updatedAt: now }
        if (existing) tx.update(assistants).set(values).where(eq(assistants.id, id)).run()
        else tx.insert(assistants).values({ id, ...values, createdAt: now }).run()
        tx.delete(assistantSkills).where(eq(assistantSkills.assistantId, id)).run()
        for (const sid of new Set(input.skillIds)) tx.insert(assistantSkills).values({ assistantId: id, skillId: sid }).run()
      })
      audit.log('user', existing ? 'assistant.update' : 'assistant.create', input.name.trim())
      return assistantView(assistantRow(id))
    },
    /**
     * Conversations using the assistant simply become plain chats. A workflow step that uses it blocks deletion, so a saved
     * workflow never silently loses (or keeps pointing at) an assistant. (SQLite cannot add ON DELETE rules to an added column.)
     */
    deleteAssistant(id: string) {
      const a = assistantRow(id)
      const used = db.select().from(workflowSteps).where(eq(workflowSteps.assistantId, id)).all()
      if (used.length) throw new Error(`"${a.name}" is used by ${used.length} workflow step(s). Remove it from those steps first.`)
      db.transaction((tx) => {
        tx.update(conversations).set({ assistantId: null }).where(eq(conversations.assistantId, id)).run()
        tx.delete(assistants).where(eq(assistants.id, id)).run()
      })
      audit.log('user', 'assistant.delete', a.name)
    },

    /**
     * Everything an assistant adds to a request: identity + instructions + its ENABLED skills that are visible in this project.
     * Disabled or out-of-scope skills are reported as skipped, never silently injected.
     */
    buildContext(assistantId: string, projectId: string | null): AssistantContext {
      const a = assistantView(assistantRow(assistantId))
      const parts = [`You are acting as the assistant "${a.name}".${a.description ? ` ${a.description}` : ''}`]
      if (a.instructions.trim()) parts.push(a.instructions.trim())
      const included: { id: string; name: string }[] = []
      const skipped: { name: string; reason: string }[] = []
      let budget = SKILL_CONTEXT_CHARS
      const rows = a.skillIds.length ? db.select().from(skills).where(inArray(skills.id, a.skillIds)).orderBy(asc(skills.name)).all() : []
      for (const s of rows) {
        if (!s.enabled) { skipped.push({ name: s.name, reason: 'disabled' }); continue }
        if (!visible(s, projectId)) { skipped.push({ name: s.name, reason: 'belongs to a different project' }); continue }
        const block = `Skill "${s.name}" — ${s.description}\n${s.body.trim()}`
        if (block.length > budget) { skipped.push({ name: s.name, reason: 'would exceed the skill size limit' }); continue }
        budget -= block.length
        parts.push(block); included.push({ id: s.id, name: s.name })
      }
      return {
        system: parts.join('\n\n'), includeProjectInstructions: a.projectAccess !== 'none', includeProjectFiles: a.projectAccess === 'instructions+files',
        permissionCap: a.permissionCap, provider: a.provider, model: a.model, skills: included, skipped
      }
    },
    /** Highest agent permission this assistant allows (null if it no longer exists). Used when saving workflows. */
    capOf(assistantId: string): PermissionLevel | null {
      const a = db.select().from(assistants).where(eq(assistants.id, assistantId)).get()
      return a ? permissionCap(normalizeTools(parseJson<string[]>(a.allowedTools, []))) : null
    }
  }
  return svc
}
export type AssistantsService = ReturnType<typeof createAssistants>
export type { AssistantTool }
