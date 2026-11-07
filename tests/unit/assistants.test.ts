import { describe, it, expect, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createAssistants, type AssistantInput, type AssistantsService } from '../../src/main/services/assistants'
import { createChat } from '../../src/main/services/chat'
import { createWorkflowStore } from '../../src/main/services/workflows'
import { createAgents } from '../../src/main/services/agents'
import { createOrchestrator } from '../../src/main/orchestrator/engine'
import { claudeAdapter } from '../../src/main/agents/claude'
import type { ProviderAdapter, StreamRequest } from '../../src/main/providers/types'
import { normalizeTools, permissionCap, ASSISTANT_TEMPLATES } from '../../src/shared/assistants'
import { parseSkillMd } from '../../src/shared/skills'
import type { StepDef } from '../../src/shared/workflows'

const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).$client
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let db: Db
let svc: AssistantsService
let dir: string

const skill = (name: string, over: Record<string, unknown> = {}) => ({ name, description: `Does ${name}.`, body: `# ${name}\nSteps for ${name}.`, scope: 'global' as const, projectId: null, enabled: true, ...over })
const assistant = (over: Partial<AssistantInput> = {}): AssistantInput => ({ name: 'Helper', description: 'Helps.', instructions: 'Be helpful.', provider: null, model: null, allowedTools: [], projectAccess: 'instructions', scope: 'global', projectId: null, skillIds: [], ...over })

beforeEach(() => {
  db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
  svc = createAssistants(db, createAudit(db))
  dir = mkdtempSync(join(tmpdir(), 'omni-skill-'))
  raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','',?,'Use React.',0,1,1)").run(dir)
  raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('q','Other','',?,'',0,1,1)").run(mkdtempSync(join(tmpdir(), 'omni-skill2-')))
})

describe('skills', () => {
  it('validates, enforces unique names per scope, and supports enable/disable/delete', () => {
    expect(() => svc.saveSkill(skill('Bad Name'))).toThrow(/lowercase/)
    expect(() => svc.saveSkill(skill('ok', { description: '  ' }))).toThrow(/description/)
    expect(() => svc.saveSkill(skill('ok', { scope: 'project', projectId: null }))).toThrow(/Choose a project/)
    expect(() => svc.saveSkill(skill('ok', { scope: 'global', projectId: 'p' }))).toThrow(/cannot belong/)
    const a = svc.saveSkill(skill('code-review'))
    expect(() => svc.saveSkill(skill('code-review'))).toThrow(/already exists/)
    expect(svc.saveSkill(skill('code-review', { scope: 'project', projectId: 'p' })).scope).toBe('project') // same name, different scope: fine
    expect(svc.saveSkill({ ...skill('code-review'), id: a.id, description: 'Updated' }).description).toBe('Updated')
    expect(svc.setSkillEnabled(a.id, false).enabled).toBe(false)
    svc.deleteSkill(a.id); expect(svc.listSkills().map((s) => s.id)).not.toContain(a.id)
  })
  it('lists global skills plus only the current project\'s skills', () => {
    svc.saveSkill(skill('g')); svc.saveSkill(skill('pp', { scope: 'project', projectId: 'p' })); svc.saveSkill(skill('qq', { scope: 'project', projectId: 'q' }))
    expect(svc.listSkills('p').map((s) => s.name).sort()).toEqual(['g', 'pp'])
    expect(svc.listSkills('q').map((s) => s.name).sort()).toEqual(['g', 'qq'])
    expect(svc.listSkills().length).toBe(3)
  })
})

describe('skill folders: import and export', () => {
  const makeFolder = () => {
    const f = mkdtempSync(join(tmpdir(), 'omni-sk-src-'))
    writeFileSync(join(f, 'SKILL.md'), '---\nname: seo-audit\ndescription: Audits pages for SEO. Use when asked to audit SEO.\nallowed-tools: Read, Grep\n---\n\n# SEO audit\nCheck titles and headings.\n')
    mkdirSync(join(f, 'references')); writeFileSync(join(f, 'references', 'checklist.md'), '- title\n- h1\n')
    writeFileSync(join(f, 'notes.txt'), 'extra notes'); writeFileSync(join(f, 'logo.bin'), Buffer.from([0, 1, 2]))
    mkdirSync(join(f, '.hidden')); writeFileSync(join(f, '.hidden', 'x.md'), 'no'); mkdirSync(join(f, 'node_modules')); writeFileSync(join(f, 'node_modules', 'y.md'), 'no')
    return f
  }
  it('imports SKILL.md with supporting text files, skipping binaries and hidden folders', () => {
    const r = svc.importSkillFolder(makeFolder(), 'global', null)
    expect(r.skill).toMatchObject({ name: 'seo-audit', source: 'imported', enabled: true, extra: { 'allowed-tools': 'Read, Grep' } })
    expect(r.skill.body).toContain('Check titles'); expect(r.skill.resourceNames.sort()).toEqual(['notes.txt', 'references/checklist.md'])
    expect(r.skipped).toEqual(['logo.bin (binary)'])
  })
  it('gives clear errors for a missing SKILL.md, bad front matter and duplicates', () => {
    expect(() => svc.importSkillFolder(mkdtempSync(join(tmpdir(), 'omni-empty-')), 'global', null)).toThrow(/no SKILL.md/)
    const bad = mkdtempSync(join(tmpdir(), 'omni-bad-')); writeFileSync(join(bad, 'SKILL.md'), 'just text')
    expect(() => svc.importSkillFolder(bad, 'global', null)).toThrow(/front-matter/)
    const f = makeFolder(); svc.importSkillFolder(f, 'global', null)
    expect(() => svc.importSkillFolder(f, 'global', null)).toThrow(/already exists/)
    expect(svc.importSkillFolder(f, 'project', 'p').skill.scope).toBe('project')                   // allowed once per scope
  })
  it('export → import round-trips losslessly, and export never overwrites or escapes', () => {
    const imported = svc.importSkillFolder(makeFolder(), 'global', null).skill
    const out = mkdtempSync(join(tmpdir(), 'omni-sk-out-'))
    const e = svc.exportSkill(imported.id, out)
    expect(e.files).toBe(3)
    expect(parseSkillMd(readFileSync(join(e.path, 'SKILL.md'), 'utf8'))).toMatchObject({ name: 'seo-audit', extra: { 'allowed-tools': 'Read, Grep' }, errors: [] })
    expect(readFileSync(join(e.path, 'references', 'checklist.md'), 'utf8')).toBe('- title\n- h1\n')
    expect(() => svc.exportSkill(imported.id, out)).toThrow(/already exists/)                       // second export to the same place
    // round trip into a fresh database
    const db2 = openDb(':memory:', resolve(__dirname, '../../drizzle')); const svc2 = createAssistants(db2, createAudit(db2))
    const again = svc2.importSkillFolder(e.path, 'global', null).skill
    expect([again.name, again.description, again.body, again.resourceNames.sort()]).toEqual([imported.name, imported.description, imported.body, imported.resourceNames.sort()])
    // hostile resource names stored in the database are ignored on export
    raw(db).prepare("update skills set resources = ? where id = ?").run(JSON.stringify({ '../escape.txt': 'x', 'ok/fine.md': 'y' }), imported.id)
    const out2 = mkdtempSync(join(tmpdir(), 'omni-sk-out2-')); const e2 = svc.exportSkill(imported.id, out2)
    expect(existsSync(join(out2, 'escape.txt'))).toBe(false); expect(existsSync(join(e2.path, 'ok', 'fine.md'))).toBe(true)
  })
})

describe('assistants', () => {
  it('tool normalisation and permission caps (assistants can never grant full access)', () => {
    expect(normalizeTools(['run-commands'])).toEqual(['read-files', 'write-files', 'run-commands'])
    expect(normalizeTools(['write-files', 'bogus'])).toEqual(['read-files', 'write-files'])
    expect([permissionCap([]), permissionCap(['read-files']), permissionCap(['write-files']), permissionCap(['run-commands'])]).toEqual(['read-only', 'read-only', 'read-write', 'execute'])
    expect(ASSISTANT_TEMPLATES.map((t) => t.name)).toEqual(expect.arrayContaining(['Senior React Developer', 'UI/UX Designer', 'Code Reviewer', 'SEO Specialist', 'Website Copywriter', 'Business Researcher', 'QA Engineer', 'Project Manager']))
  })
  it('validates, normalises tools, and keeps skills scoped correctly', () => {
    expect(() => svc.saveAssistant(assistant({ name: ' ' }))).toThrow(/name/)
    expect(() => svc.saveAssistant(assistant({ provider: 'openai', model: null }))).toThrow(/both a provider and a model/)
    const g = svc.saveSkill(skill('g')); const pq = svc.saveSkill(skill('pq', { scope: 'project', projectId: 'q' }))
    expect(() => svc.saveAssistant(assistant({ skillIds: [pq.id] }))).toThrow(/specific to one project/)
    expect(() => svc.saveAssistant(assistant({ scope: 'project', projectId: 'p', skillIds: [pq.id] }))).toThrow(/different project/)
    const a = svc.saveAssistant(assistant({ allowedTools: ['run-commands'], skillIds: [g.id], provider: 'openai', model: 'gpt-x' }))
    expect(a).toMatchObject({ allowedTools: ['read-files', 'write-files', 'run-commands'], permissionCap: 'execute', skillIds: [g.id], provider: 'openai' })
    expect(svc.listAssistants('p').map((x) => x.id)).toContain(a.id)
    svc.deleteAssistant(a.id); expect(svc.listAssistants()).toEqual([])
    expect(svc.listSkills().map((s) => s.id)).toContain(g.id)                                       // deleting an assistant keeps its skills
  })
  it('builds context from instructions plus ENABLED, VISIBLE skills only, and reports what was skipped', () => {
    const on = svc.saveSkill(skill('alpha')); const off = svc.saveSkill(skill('beta', { enabled: false }))
    const mine = svc.saveSkill(skill('gamma', { scope: 'project', projectId: 'p' }))
    const a = svc.saveAssistant(assistant({ scope: 'project', projectId: 'p', instructions: 'Review hard.', skillIds: [on.id, off.id, mine.id] }))
    const inP = svc.buildContext(a.id, 'p')
    expect(inP.system).toContain('acting as the assistant "Helper"'); expect(inP.system).toContain('Review hard.'); expect(inP.system).toContain('Skill "alpha"'); expect(inP.system).toContain('Skill "gamma"'); expect(inP.system).not.toContain('beta')
    expect(inP.skills.map((s) => s.name)).toEqual(['alpha', 'gamma']); expect(inP.skipped).toEqual([{ name: 'beta', reason: 'disabled' }])
    const elsewhere = svc.buildContext(a.id, 'q')                                                  // project skill is not visible in another project
    expect(elsewhere.skills.map((s) => s.name)).toEqual(['alpha']); expect(elsewhere.skipped.map((s) => s.name).sort()).toEqual(['beta', 'gamma'])
    svc.setSkillEnabled(off.id, true); expect(svc.buildContext(a.id, 'p').system).toContain('Skill "beta"')
  })
  it('project access flags and the size budget', () => {
    const none = svc.saveAssistant(assistant({ projectAccess: 'none' })); const files = svc.saveAssistant(assistant({ name: 'F', projectAccess: 'instructions+files' }))
    expect(svc.buildContext(none.id, 'p')).toMatchObject({ includeProjectInstructions: false, includeProjectFiles: false })
    expect(svc.buildContext(files.id, 'p')).toMatchObject({ includeProjectInstructions: true, includeProjectFiles: true })
    const ids = [1, 2, 3].map((i) => svc.saveSkill(skill(`big-${i}`, { body: 'x'.repeat(15_000) })).id)   // 40k budget: two fit, the third does not
    const big = svc.buildContext(svc.saveAssistant(assistant({ name: 'Big', skillIds: ids })).id, null)
    expect(big.skills).toHaveLength(2); expect(big.skipped[0].reason).toMatch(/size limit/)
  })
})

describe('assistants in chat', () => {
  const adapter = (seen: StreamRequest[]): ProviderAdapter => ({
    id: 'anthropic', label: 'A', capabilities: { streaming: true, systemPrompt: true, imageInput: false, textFiles: true }, listModels: async () => [],
    stream: (req) => { seen.push(req); return (async function* () { yield { type: 'delta' as const, text: 'ok' } })() }
  })
  const setup = (seen: StreamRequest[]) => createChat({ db, audit: createAudit(db), getAdapter: () => adapter(seen), getKey: () => 'k', emit: () => {}, assistantContext: (id, pid) => { try { return svc.buildContext(id, pid) } catch { return null } } })
  const finish = async (chat: ReturnType<typeof setup>, id: string) => { for (let i = 0; i < 200 && chat.isRunning(id); i++) await sleep(5) }

  it('adds the assistant\'s instructions and skills to the system prompt, in order, with project instructions per its access', async () => {
    const seen: StreamRequest[] = []; const chat = setup(seen)
    const sk = svc.saveSkill(skill('qa-skill', { body: 'Always list edge cases.' }))
    const withProj = svc.saveAssistant(assistant({ name: 'Wp', instructions: 'ASSISTANT-RULES', skillIds: [sk.id], projectAccess: 'instructions' }))
    const noProj = svc.saveAssistant(assistant({ name: 'Np', instructions: 'ASSISTANT-RULES', projectAccess: 'none' }))
    for (const [a, expectProject] of [[withProj, true], [noProj, false]] as const) {
      const c = chat.create({ provider: 'anthropic', model: 'm', projectId: 'p', assistantId: a.id, systemPrompt: 'CONVO-NOTE' })
      chat.send(c.id, 'hi', []); await finish(chat, c.id)
      const sys = seen.at(-1)!.system ?? ''
      expect(sys).toContain('ASSISTANT-RULES'); expect(sys).toContain('CONVO-NOTE'); expect(sys.includes('Use React.')).toBe(expectProject)
      if (a === withProj) { expect(sys).toContain('Always list edge cases.'); expect(sys.indexOf('Use React.')).toBeLessThan(sys.indexOf('ASSISTANT-RULES')); expect(sys.indexOf('ASSISTANT-RULES')).toBeLessThan(sys.indexOf('CONVO-NOTE')) }
    }
    const audit = createAudit(db).list().find((e) => e.action === 'chat.send')!
    expect(audit.detail).toContain('assistant: yes'); expect(audit.detail).not.toContain('ASSISTANT-RULES')
  })
  it('a disabled skill is not sent; a deleted assistant degrades to a normal chat', async () => {
    const seen: StreamRequest[] = []; const chat = setup(seen)
    const sk = svc.saveSkill(skill('s1', { body: 'SKILL-BODY' })); const a = svc.saveAssistant(assistant({ skillIds: [sk.id] }))
    svc.setSkillEnabled(sk.id, false)
    const c = chat.create({ provider: 'anthropic', model: 'm', assistantId: a.id })
    chat.send(c.id, 'hi', []); await finish(chat, c.id); expect(seen.at(-1)!.system).not.toContain('SKILL-BODY')
    svc.deleteAssistant(a.id)                                                                // allowed: conversations just stop using it
    expect(chat.get(c.id).conversation.assistantId).toBeNull()
    chat.send(c.id, 'again', []); await finish(chat, c.id); expect(seen.at(-1)!.system ?? '').toBe('')
  })
  it('an assistant used by a workflow step cannot be deleted until it is removed from that step', () => {
    const a = svc.saveAssistant(assistant())
    const audit = createAudit(db); const store = createWorkflowStore(db, audit, (id) => svc.capOf(id))
    const wfDef = { name: 'W', description: '', projectId: 'p', mode: 'parallel' as const, maxParallel: 3, steps: [{ id: 's', name: 's', role: 'Custom', kind: 'api' as const, provider: 'openai' as const, model: 'm', agent: null, instructions: 'x', permission: 'read-only' as const, approvedCommands: [], dependsOn: [], sharedFiles: [], assistantId: a.id }] }
    const saved = store.save(wfDef)
    expect(() => svc.deleteAssistant(a.id)).toThrow(/used by 1 workflow step/)
    store.save({ ...wfDef, id: saved.id, steps: [{ ...wfDef.steps[0], assistantId: null }] })
    svc.deleteAssistant(a.id); expect(svc.listAssistants()).toEqual([])
  })
})

describe('assistants in workflows', () => {
  const step = (id: string, over: Partial<StepDef> = {}): StepDef => ({ id, name: id, role: 'Custom', kind: 'api', provider: 'openai', model: 'm', agent: null, instructions: `do ${id}`, permission: 'read-only', approvedCommands: [], dependsOn: [], sharedFiles: [], ...over })
  let seen: StreamRequest[]
  const api: ProviderAdapter = { id: 'openai', label: 'O', capabilities: { streaming: true, systemPrompt: true, imageInput: false, textFiles: true }, listModels: async () => [], stream: (req) => { seen.push(req); return (async function* () { yield { type: 'delta' as const, text: 'out' } })() } }
  let orch: ReturnType<typeof createOrchestrator>; let store: ReturnType<typeof createWorkflowStore>
  beforeEach(() => {
    seen = []; execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' }); writeFileSync(join(dir, 'notes.md'), 'PROJECT-FILE-CONTENT')
    const audit = createAudit(db)
    const agents = createAgents({ db, audit, adapters: [claudeAdapter], getPaths: () => ({}), setPaths: () => {}, agentHome: join(dir, '.h'), push: () => {} })
    store = createWorkflowStore(db, audit, (id) => svc.capOf(id))
    orch = createOrchestrator({ db, audit, workflows: store, agents, getAdapter: () => api, getKey: () => 'k', worktreesRoot: tmpdir(), emit: () => {}, getProject: (id) => ({ id, name: 'Site', directory: dir, instructions: 'Use React.' }),
      assistantContext: (id, pid) => { try { return svc.buildContext(id, pid) } catch { return null } } })
  })
  const wf = (steps: StepDef[]) => ({ name: 'W', description: '', projectId: 'p', mode: 'parallel' as const, maxParallel: 3, steps })
  const run = async (steps: StepDef[]) => {
    const w = store.save(wf(steps)); const plan = await orch.prepareRun(w.id); const { runId } = await orch.startRun(plan.planId, true, false)
    for (let i = 0; i < 400 && !['completed', 'failed'].includes(orch.getRun(runId).run.status); i++) await sleep(25)
    return { plan, runId }
  }

  it('a step\'s assistant adds its instructions and skills, and decides whether project instructions and shared files are sent', async () => {
    const sk = svc.saveSkill(skill('sk', { body: 'SKILL-BODY' }))
    const open = svc.saveAssistant(assistant({ name: 'Open', instructions: 'OPEN-RULES', skillIds: [sk.id], projectAccess: 'instructions+files' }))
    const closed = svc.saveAssistant(assistant({ name: 'Closed', instructions: 'CLOSED-RULES', projectAccess: 'none' }))
    const { plan } = await run([step('a', { assistantId: open.id, sharedFiles: ['notes.md'] }), step('b', { assistantId: closed.id, sharedFiles: ['notes.md'] })])
    const a = seen.find((r) => r.system?.includes('OPEN-RULES'))!; const b = seen.find((r) => r.system?.includes('CLOSED-RULES'))!
    expect(a.system).toContain('SKILL-BODY'); expect(a.system).toContain('Use React.'); expect(a.messages[0].text).toContain('PROJECT-FILE-CONTENT')
    expect(b.system).not.toContain('Use React.'); expect(b.messages[0].text).not.toContain('PROJECT-FILE-CONTENT')       // no files, no project instructions
    expect(plan.warnings.join(' ')).toMatch(/"b": its assistant's project access does not include shared files/)
  })
  it('an assistant caps its step\'s permission, at save time and at run time', async () => {
    const reader = svc.saveAssistant(assistant({ name: 'Reader', allowedTools: ['read-files'] })); const writer = svc.saveAssistant(assistant({ name: 'Writer', allowedTools: ['write-files'] }))
    const agentStep = (id: string, assistantId: string, permission: StepDef['permission']) => step(id, { kind: 'agent', provider: null, model: null, agent: 'claude-code', permission, assistantId })
    expect(() => store.save(wf([agentStep('x', reader.id, 'read-write')]))).toThrow(/only allows "read-only"/)
    expect(() => store.save(wf([agentStep('x', writer.id, 'execute')]))).toThrow(/only allows "read-write"/)
    expect(store.save(wf([agentStep('x', writer.id, 'read-write')])).steps[0].assistantId).toBe(writer.id)
    expect(() => store.save(wf([step('y', { assistantId: 'nope' })]))).toThrow(/no longer exists/)
    // tighten the assistant AFTER saving: the run is blocked, not silently run with more power than allowed
    const w = store.save(wf([agentStep('z', writer.id, 'read-write')]))
    svc.saveAssistant({ ...assistant({ name: 'Writer', allowedTools: ['read-files'] }), id: writer.id })
    expect((await orch.prepareRun(w.id)).blockers.join(' ')).toMatch(/only allows "read-only"/)
  })
})
