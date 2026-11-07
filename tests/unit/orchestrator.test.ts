import { describe, it, expect, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createAgents } from '../../src/main/services/agents'
import { createWorkflowStore } from '../../src/main/services/workflows'
import { createOrchestrator, type Orchestrator } from '../../src/main/orchestrator/engine'
import { claudeAdapter } from '../../src/main/agents/claude'
import { geminiAdapter } from '../../src/main/agents/gemini'
import { codexAdapter } from '../../src/main/agents/codex'
import type { ProviderAdapter, StreamRequest } from '../../src/main/providers/types'
import { hasCycle, stepLevels, validateWorkflow, type StepDef, type WorkflowDef } from '../../src/shared/workflows'

const FAKE = resolve(__dirname, '../fixtures/fake-agent.cjs')
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).$client
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nl = (s: string) => s.replace(/\r\n/g, '\n')

let db: Db
let project: string
let orch: Orchestrator
let store: ReturnType<typeof createWorkflowStore>
let agents: ReturnType<typeof createAgents>
let seen: { system?: string; text: string }[]
let apiBehavior: (req: StreamRequest, signal: AbortSignal) => AsyncIterable<any>
let active = 0
let maxActive = 0
let paths: Record<string, string>
let pushes = 0

const api: ProviderAdapter = {
  id: 'openai', label: 'OpenAI', capabilities: { streaming: true, systemPrompt: true, imageInput: false, textFiles: true },
  listModels: async () => [],
  stream: (req, _k, signal) => { seen.push({ system: req.system, text: req.messages[req.messages.length - 1].text }); return apiBehavior(req, signal) }
}

const step = (id: string, over: Partial<StepDef> = {}): StepDef => ({
  id, name: id, role: 'Custom', kind: 'api', provider: 'openai', model: 'm', agent: null, instructions: `do ${id}`, permission: 'read-only', approvedCommands: [], dependsOn: [], sharedFiles: [], ...over
})
const agentStep = (id: string, instructions: string, over: Partial<StepDef> = {}) => step(id, { kind: 'agent', provider: null, model: null, agent: 'claude-code', instructions, ...over })
const wf = (steps: StepDef[], over: Partial<WorkflowDef> = {}): Omit<WorkflowDef, 'id'> => ({ name: 'WF', description: '', projectId: 'p', mode: 'parallel', maxParallel: 3, steps, ...over })

beforeEach(() => {
  db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
  project = mkdtempSync(join(tmpdir(), 'omni-orch-'))
  sh(project, 'init', '-q'); sh(project, 'config', 'user.name', 'T'); sh(project, 'config', 'user.email', 't@t')
  writeFileSync(join(project, 'a.txt'), 'original\n'); sh(project, 'add', '-A'); sh(project, 'commit', '-q', '-m', 'init')
  raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','',?,'Use React',0,1,1)").run(project)
  seen = []; active = 0; maxActive = 0; pushes = 0
  apiBehavior = async function* (req) { yield { type: 'delta', text: 'API:' + req.messages[req.messages.length - 1].text.slice(0, 40) }; yield { type: 'usage', inputTokens: 5, outputTokens: 2 } }
  paths = { 'claude-code': FAKE }
  const audit = createAudit(db)
  agents = createAgents({ db, audit, adapters: [claudeAdapter, geminiAdapter, codexAdapter], getPaths: () => paths, setPaths: (p) => { paths = p }, agentHome: join(project, '.home'), push: () => {} })
  store = createWorkflowStore(db, audit)
  orch = createOrchestrator({
    db, audit, workflows: store, agents, getAdapter: () => api, getKey: () => 'k', worktreesRoot: mkdtempSync(join(tmpdir(), 'omni-wts-')), emit: () => { pushes++ },
    getProject: (id) => ({ id, name: 'Site', directory: project, instructions: 'Use React' })
  })
})

async function run(def: Omit<WorkflowDef, 'id'>, opts: { gitInit?: boolean } = {}) {
  const w = store.save(def)
  const plan = await orch.prepareRun(w.id)
  const { runId } = await orch.startRun(plan.planId, true, opts.gitInit ?? false)
  return { runId, plan, w }
}
async function until(runId: string, pred: (r: ReturnType<Orchestrator['getRun']>) => boolean, ms = 20000) {
  const t0 = Date.now()
  for (;;) {
    const r = orch.getRun(runId)
    if (pred(r)) return r
    if (Date.now() - t0 > ms) throw new Error('timed out; run=' + r.run.status + ' steps=' + r.steps.map((s) => `${s.name}:${s.status}`).join(','))
    await sleep(25)
  }
}
const status = (r: ReturnType<Orchestrator['getRun']>) => Object.fromEntries(r.steps.map((s) => [s.name, s.status]))
const finished = (r: ReturnType<Orchestrator['getRun']>) => ['completed', 'failed', 'cancelled'].includes(r.run.status)

describe('definition validation', () => {
  const ok = (steps: StepDef[], mode: 'sequential' | 'parallel' = 'parallel') => validateWorkflow({ name: 'x', mode, maxParallel: 3, steps })
  it('accepts a good workflow and rejects structural problems', () => {
    expect(ok([step('a'), step('b', { dependsOn: ['a'] })])).toEqual([])
    expect(ok([step('a', { dependsOn: ['b'] }), step('b', { dependsOn: ['a'] })]).join(' ')).toMatch(/loop/)
    expect(ok([step('a', { dependsOn: ['ghost'] })]).join(' ')).toMatch(/no longer exists/)
    expect(ok([step('a', { dependsOn: ['a'] })]).join(' ')).toMatch(/itself/)
    expect(ok([step('a'), step('b', { name: 'A' })]).join(' ')).toMatch(/Two steps are named/)
    expect(ok([]).join(' ')).toMatch(/at least one step/)
    expect(ok([step('a', { instructions: ' ' })]).join(' ')).toMatch(/needs instructions/)
    expect(ok([step('a', { kind: 'agent', agent: null })]).join(' ')).toMatch(/coding agent/)
    expect(ok([step('a', { provider: null })]).join(' ')).toMatch(/provider and model/)
  })
  it('never allows full access, file access for API steps, or paths outside the project', () => {
    expect(ok([agentStep('a', 'x', { permission: 'full' })]).join(' ')).toMatch(/full access/)
    expect(ok([step('a', { permission: 'read-write' })]).join(' ')).toMatch(/API steps cannot touch files/)
    for (const bad of ['../x', '/abs', 'C:\\x', 'a/../../b']) expect(ok([step('a', { sharedFiles: [bad] })]).join(' ')).toMatch(/relative path/)
  })
  it('sequential mode must be a chain', () => {
    expect(ok([step('a'), step('b', { dependsOn: ['a'] })], 'sequential')).toEqual([])
    expect(ok([step('a'), step('b')], 'sequential').join(' ')).toMatch(/Sequential workflows run in order/)
  })
  it('detects cycles and lays steps out in levels', () => {
    expect(hasCycle([step('a'), step('b', { dependsOn: ['a'] })])).toBe(false)
    const lv = stepLevels([step('a'), step('b'), step('c', { dependsOn: ['a', 'b'] }), step('d', { dependsOn: ['c'] })])
    expect([lv.get('a'), lv.get('b'), lv.get('c'), lv.get('d')]).toEqual([0, 0, 1, 2])
  })
  it('save rejects an invalid definition without storing anything', () => {
    expect(() => store.save(wf([step('a', { dependsOn: ['a'] })]))).toThrow(/itself/)
    expect(store.list()).toEqual([])
  })
  it('save is atomic, replaces steps and round-trips', () => {
    const w = store.save(wf([step('a'), step('b', { dependsOn: ['a'], sharedFiles: ['a.txt'] })]))
    const w2 = store.save({ ...wf([step('x')]), id: w.id })
    expect(w2.steps.map((s) => s.id)).toEqual(['x']); expect(store.list()).toHaveLength(1)
    store.delete(w.id); expect(store.list()).toHaveLength(0)
  })
})

describe('running workflows', () => {
  it('sequential: runs in order and hands each step the previous step\'s output (API â†’ agent â†’ API)', async () => {
    const { runId } = await run(wf([
      step('research', { role: 'Researcher', instructions: 'Find facts' }),
      agentStep('review', 'Review ECHORESULT', { role: 'Reviewer', dependsOn: ['research'] }),
      step('summary', { dependsOn: ['review'], instructions: 'Summarise' })
    ], { mode: 'sequential' }))
    const r = await until(runId, finished)
    expect(r.run.status).toBe('completed')
    expect(status(r)).toEqual({ research: 'completed', review: 'completed', summary: 'completed' })
    expect(r.steps[0].output).toContain('API:')
    // the agent's prompt carried step 1's output, and step 3's prompt carried the agent's output
    const agentStepRow = r.steps[1]
    expect(agentStepRow.output).toContain('ECHOED[')
    expect(agentStepRow.output).toContain('Output from the earlier step "research"')
    expect(seen[1].text).toContain('Output from the earlier step "review"')
    expect(seen[1].text).toContain('ECHOED[')
    expect(seen[0].system).toContain('"Researcher"'); expect(seen[0].system).toContain('Use React')
    expect(r.events.some((e) => e.message.startsWith('Run completed'))).toBe(true)
    expect(pushes).toBeGreaterThan(5)
  })

  it('parallel: independent steps overlap but never exceed the limit; a fan-in step waits for all of them', async () => {
    apiBehavior = async function* () { active++; maxActive = Math.max(maxActive, active); await sleep(150); active--; yield { type: 'delta', text: 'x' } }
    const { runId } = await run(wf([step('a'), step('b'), step('c'), step('join', { dependsOn: ['a', 'b', 'c'] })], { maxParallel: 2 }))
    const r = await until(runId, finished)
    expect(r.run.status).toBe('completed'); expect(maxActive).toBe(2)
    const joinStart = r.steps.find((s) => s.name === 'join')!.startedAt!
    for (const n of ['a', 'b', 'c']) expect(r.steps.find((s) => s.name === n)!.endedAt!).toBeLessThanOrEqual(joinStart)
  })

  it('sequential never overlaps even if the plan asked for more', async () => {
    apiBehavior = async function* () { active++; maxActive = Math.max(maxActive, active); await sleep(60); active--; yield { type: 'delta', text: 'x' } }
    const { runId } = await run(wf([step('a'), step('b', { dependsOn: ['a'] })], { mode: 'sequential', maxParallel: 5 }))
    await until(runId, finished); expect(maxActive).toBe(1)
  })

  it('shared files: API steps receive contents, agents receive only paths', async () => {
    writeFileSync(join(project, 'notes.md'), 'SECRET-NOTES-CONTENT\n'); sh(project, 'add', '-A'); sh(project, 'commit', '-q', '-m', 'n')
    const { runId, plan } = await run(wf([step('api', { sharedFiles: ['notes.md'] }), agentStep('ag', 'ECHORESULT', { sharedFiles: ['notes.md'] })]))
    expect(plan.steps[0].dataSent).toMatch(/1 file\(s\)/)
    const r = await until(runId, finished)
    expect(seen[0].text).toContain('SECRET-NOTES-CONTENT')
    const ag = r.steps.find((s) => s.name === 'ag')!.output
    expect(ag).toContain('- notes.md'); expect(ag).not.toContain('SECRET-NOTES-CONTENT')
  })

  it('execute-level steps pass their approved commands to the agent', async () => {
    const { runId } = await run(wf([agentStep('t', 'ARGS', { permission: 'execute', approvedCommands: ['npm test'] })]))
    const r = await until(runId, (x) => ['review', 'completed', 'failed'].includes(x.run.status))
    expect(JSON.stringify(agents.get(r.steps[0].sessionId as string).events)).toContain('Bash(npm test)')
  })

  it('a failing step fails the run and skips what depends on it; retry runs it again and continues', async () => {
    let fail = true
    apiBehavior = async function* () { if (fail) { const e: any = new Error('x'); e.status = 429; throw e } yield { type: 'delta', text: 'ok now' } }
    const { runId } = await run(wf([step('a'), step('b', { dependsOn: ['a'] }), step('c', { dependsOn: ['b'] })], { mode: 'sequential' }))
    let r = await until(runId, finished)
    expect(r.run.status).toBe('failed'); expect(status(r)).toEqual({ a: 'failed', b: 'skipped', c: 'skipped' })
    expect(r.steps[0].error).toMatch(/Rate limit/)
    fail = false
    orch.retryStep(r.steps[0].id)
    r = await until(runId, finished)
    expect(r.run.status).toBe('completed'); expect(status(r)).toEqual({ a: 'completed', b: 'completed', c: 'completed' }); expect(r.steps[0].attempt).toBe(2)
  })

  it('an agent that crashes is reported with its error', async () => {
    const { runId } = await run(wf([agentStep('boom', 'FAILHARD')]))
    const r = await until(runId, finished)
    expect(r.steps[0]).toMatchObject({ status: 'failed' }); expect(r.steps[0].error).toContain('boom: something broke')
  })

  it('pause lets the running step finish but starts nothing new; resume continues', async () => {
    apiBehavior = async function* () { await sleep(250); yield { type: 'delta', text: 'x' } }
    const { runId } = await run(wf([step('a'), step('b', { dependsOn: ['a'] })], { mode: 'sequential' }))
    await until(runId, (r) => r.steps[0].status === 'running')
    orch.pause(runId)
    let r = await until(runId, (x) => x.steps[0].status === 'completed')
    await sleep(300)
    r = orch.getRun(runId)
    expect(r.run.status).toBe('paused'); expect(r.steps[1].status).toBe('pending')
    orch.resume(runId)
    r = await until(runId, finished); expect(r.run.status).toBe('completed')
  })

  it('cancelling while an agent is still being set up (copy being created) stops it before it ever starts', async () => {
    const { runId } = await run(wf([agentStep('w', 'SLEEP WRITEFILE:x.txt:1', { permission: 'read-write' })]))
    orch.cancel(runId)                                                       // immediately: the isolated copy is not even created yet
    const r = await until(runId, finished)
    expect(r.run.status).toBe('cancelled'); expect(r.steps[0].status).toBe('cancelled')
    await sleep(500)
    expect(agents.list().filter((s) => s.status === 'running')).toEqual([]) // nothing is left running
    expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')
    expect(sh(project, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('cancel stops a running agent and its whole process tree, skips the rest, and removes its isolated copy', async () => {
    const { runId } = await run(wf([agentStep('w', 'CHILD WRITEFILE:x.txt:1', { permission: 'read-write' }), step('after', { dependsOn: ['w'] })], { mode: 'sequential' }))
    let childPid = 0
    await until(runId, (r) => { const m = /CHILDPID=(\d+)/.exec(JSON.stringify(r.steps[0].sessionId ? agents.get(r.steps[0].sessionId).events : [])); if (m) childPid = Number(m[1]); return childPid > 0 })
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    expect(alive(childPid)).toBe(true)
    orch.cancel(runId)
    const r = await until(runId, finished)
    expect(r.run.status).toBe('cancelled'); expect(status(r)).toEqual({ w: 'cancelled', after: 'skipped' })
    for (let i = 0; i < 60 && alive(childPid); i++) await sleep(50)
    expect(alive(childPid)).toBe(false)
    expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')
    expect(() => orch.resume(runId)).toThrow(/cancelled/)
  })
})

describe('isolation, review and merge', () => {
  const read = (rel: string) => nl(readFileSync(join(project, rel), 'utf8'))

  it('a write step works in its own copy; nothing reaches the project until approved; dependents wait', async () => {
    writeFileSync(join(project, 'wip.txt'), 'uncommitted\n') // user work in progress
    const { runId } = await run(wf([agentStep('impl', 'CATFILE:wip.txt WRITEFILE:src/new.ts:hello', { permission: 'read-write', role: 'Implementer' }), agentStep('rev', 'ECHORESULT', { dependsOn: ['impl'] })], { mode: 'sequential' }))
    let r = await until(runId, (x) => x.steps[0].status === 'review')
    expect(r.run.status).toBe('review'); expect(r.steps[1].status).toBe('pending')
    expect(existsSync(join(project, 'src/new.ts'))).toBe(false)               // not applied yet
    expect(JSON.stringify(agents.get(r.steps[0].sessionId as string).events)).toContain('CAT[wip.txt]=uncommitted') // the copy included the user's WIP
    expect(r.steps[0].review).toMatchObject({ total: 1, pending: 1 })
    const review = await orch.getReview(r.steps[0].id)
    expect(review.files.map((f) => `${f.status}:${f.path}`)).toEqual(['added:src/new.ts']); expect(review.files[0].patch).toContain('+hello')
    const head = sh(project, 'rev-parse', 'HEAD')

    const res = await orch.applyReview(r.steps[0].id, { approve: ['src/new.ts'], reject: [], overwrite: [] })
    expect(res).toMatchObject({ applied: ['src/new.ts'], finished: true })
    expect(read('src/new.ts')).toBe('hello')
    r = await until(runId, finished)
    expect(r.run.status).toBe('completed'); expect(status(r)).toEqual({ impl: 'completed', rev: 'completed' })
    expect(sh(project, 'rev-parse', 'HEAD')).toBe(head)                        // nothing committed for the user
    expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')                 // copy and branch are gone
    expect(sh(project, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('rejecting everything skips what depends on it, leaves the project untouched, and retry offers a fresh review', async () => {
    const { runId } = await run(wf([agentStep('impl', 'WRITEFILE:a.txt:CHANGED', { permission: 'read-write' }), step('next', { dependsOn: ['impl'] })], { mode: 'sequential' }))
    let r = await until(runId, (x) => x.steps[0].status === 'review')
    await orch.rejectStep(r.steps[0].id)
    r = await until(runId, finished)
    expect(status(r)).toEqual({ impl: 'rejected', next: 'skipped' }); expect(r.run.status).toBe('failed')
    expect(read('a.txt')).toBe('original\n'); expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')
    orch.retryStep(r.steps[0].id)
    r = await until(runId, (x) => x.steps[0].status === 'review')
    expect(r.steps[0].attempt).toBe(2)
    await orch.applyReview(r.steps[0].id, { approve: ['a.txt'], reject: [], overwrite: [] })
    r = await until(runId, finished)
    expect(r.run.status).toBe('completed'); expect(read('a.txt')).toBe('CHANGED')
  })

  it('partial approval: approved files land, rejected ones do not, step completes', async () => {
    const { runId } = await run(wf([agentStep('impl', 'WRITEFILE:keep.txt:K WRITEFILE:drop.txt:D', { permission: 'read-write' })]))
    let r = await until(runId, (x) => x.steps[0].status === 'review')
    const out = await orch.applyReview(r.steps[0].id, { approve: ['keep.txt'], reject: [], overwrite: [] })
    expect(out.finished).toBe(false)                                           // drop.txt still undecided
    expect((await orch.getReview(r.steps[0].id)).files.map((f) => `${f.path}:${f.decision}`)).toEqual(['drop.txt:pending', 'keep.txt:approved'])
    await orch.applyReview(r.steps[0].id, { approve: [], reject: ['drop.txt'], overwrite: [] })
    r = await until(runId, finished)
    expect(r.run.status).toBe('completed'); expect(existsSync(join(project, 'keep.txt'))).toBe(true); expect(existsSync(join(project, 'drop.txt'))).toBe(false)
    await expect(orch.applyReview(r.steps[0].id, { approve: [], reject: [], overwrite: [] })).rejects.toThrow(/not waiting for review/)
  })

  it('a file you changed while the agent worked is flagged, skipped, and only overwritten when you explicitly say so', async () => {
    const { runId } = await run(wf([agentStep('impl', 'WRITEFILE:a.txt:AGENT', { permission: 'read-write' })]))
    let r = await until(runId, (x) => x.steps[0].status === 'review')
    writeFileSync(join(project, 'a.txt'), 'USER EDIT\n')                      // you edit it meanwhile
    const review = await orch.getReview(r.steps[0].id)
    expect(review.files[0].conflict).toBe('modified-in-project')
    const first = await orch.applyReview(r.steps[0].id, { approve: ['a.txt'], reject: [], overwrite: [] })
    expect(first.applied).toEqual([]); expect(first.skipped[0].reason).toContain('changed in your project'); expect(first.finished).toBe(false)
    expect(read('a.txt')).toBe('USER EDIT\n')                                  // never clobbered
    r = orch.getRun(runId); expect(r.steps[0].status).toBe('review')
    expect(r.events.some((e) => e.level === 'warn' && e.message.includes('Not applied: a.txt'))).toBe(true)
    const forced = await orch.applyReview(r.steps[0].id, { approve: ['a.txt'], reject: [], overwrite: ['a.txt'] })
    expect(forced.applied).toEqual(['a.txt']); expect(read('a.txt')).toBe('AGENT')
    r = await until(runId, finished)
    expect(r.events.some((e) => e.message.includes('chose to overwrite'))).toBe(true)
  })

  it('two parallel writers on the same file: both reach review, the second to be applied is flagged', async () => {
    const { runId } = await run(wf([agentStep('one', 'WRITEFILE:a.txt:ONE', { permission: 'read-write' }), agentStep('two', 'WRITEFILE:a.txt:TWO WRITEFILE:b.txt:B', { permission: 'read-write' })]))
    const r = await until(runId, (x) => x.steps.every((s) => s.status === 'review'))
    const [one, two] = r.steps
    await orch.applyReview(one.id, { approve: ['a.txt'], reject: [], overwrite: [] })
    const rev = await orch.getReview(two.id)
    expect(Object.fromEntries(rev.files.map((f) => [f.path, f.conflict]))).toEqual({ 'a.txt': 'modified-in-project', 'b.txt': null })
    const res = await orch.applyReview(two.id, { approve: ['a.txt', 'b.txt'], reject: [], overwrite: [] })
    expect(res.applied).toEqual(['b.txt']); expect(read('a.txt')).toBe('ONE')
    expect(existsSync(join(project, 'b.txt'))).toBe(true)
  })

  it('an agent that makes no changes just completes (no review, copy removed)', async () => {
    const { runId } = await run(wf([agentStep('quiet', 'ECHORESULT', { permission: 'read-write' })]))
    const r = await until(runId, finished)
    expect(r.steps[0].status).toBe('completed'); expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')
  })

  it('deleting a run that is awaiting review cleans up its copy; a review survives a restart', async () => {
    const { runId } = await run(wf([agentStep('impl', 'WRITEFILE:z.txt:Z', { permission: 'read-write' })]))
    await until(runId, (x) => x.steps[0].status === 'review')
    expect(sh(project, 'branch', '--list', 'omni/*')).not.toBe('')
    orch.recover()                                                             // simulated restart: review state is persisted
    expect(orch.getRun(runId).steps[0].status).toBe('review')
    await expect(orch.deleteRun(runId)).resolves.toBeUndefined()
    expect(sh(project, 'branch', '--list', 'omni/*')).toBe('')
  })

  it('recover closes out steps that were mid-flight when the app quit', async () => {
    const { runId } = await run(wf([step('a'), step('b', { dependsOn: ['a'] })], { mode: 'sequential' }))
    await until(runId, finished)
    raw(db).prepare("update run_steps set status='running' where name='b'").run(); raw(db).prepare("update workflow_runs set status='running'").run()
    orch.recover()
    const r = orch.getRun(runId)
    expect(r.steps[1]).toMatchObject({ status: 'failed', error: expect.stringContaining('closed') }); expect(r.run.status).toBe('failed')
  })
})

describe('run plan, consent and git initialisation', () => {
  it('describes each step, what leaves the machine, and is single-use', async () => {
    const w = store.save(wf([step('r', { instructions: 'x' }), agentStep('i', 'y', { permission: 'read-write' })]))
    const plan = await orch.prepareRun(w.id)
    expect(plan.blockers).toEqual([])
    expect(plan.steps[0]).toMatchObject({ executor: 'openai m', permissionLabel: 'No file access', writes: false }); expect(plan.steps[0].dataSent).toContain('openai')
    expect(plan.steps[1]).toMatchObject({ executor: 'Claude Code', permissionLabel: 'Read & write in project', writes: true })
    expect(plan.warnings.join(' ')).toMatch(/separate copy/)
    await expect(orch.startRun(plan.planId, false, false)).rejects.toThrow(/Not confirmed/)
    await orch.startRun(plan.planId, true, false)
    await expect(orch.startRun(plan.planId, true, false)).rejects.toThrow(/expired/)
  })

  it('blocks a run whose agent is missing or whose provider has no key', async () => {
    paths['claude-code'] = 'C:\\definitely\\missing\\agent.exe'
    const w = store.save(wf([agentStep('i', 'y')]))
    const plan = await orch.prepareRun(w.id)
    expect(plan.blockers.join(' ')).toMatch(/Claude Code is not installed/)
    await expect(orch.startRun(plan.planId, true, false)).rejects.toThrow(/Cannot start/)
    const o2 = createOrchestrator({ db, audit: createAudit(db), workflows: store, agents, getAdapter: () => api, getKey: () => null, worktreesRoot: tmpdir(), emit: () => {}, getProject: (id) => ({ id, name: 'Site', directory: project, instructions: '' }) })
    const w2 = store.save(wf([step('a')]))
    expect((await o2.prepareRun(w2.id)).blockers.join(' ')).toMatch(/no openai API key/)
  })

  it('a folder without git needs explicit permission before OmniDesk initialises it', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'omni-nogit-')); writeFileSync(join(plain, 'x.txt'), 'x')
    raw(db).prepare("update projects set directory=? where id='p'").run(plain)
    const orch2 = createOrchestrator({ db, audit: createAudit(db), workflows: store, agents, getAdapter: () => api, getKey: () => 'k', worktreesRoot: mkdtempSync(join(tmpdir(), 'omni-wts-')), emit: () => {}, getProject: (id) => ({ id, name: 'Site', directory: plain, instructions: '' }) })
    const w = store.save(wf([agentStep('i', 'WRITEFILE:y.txt:Y', { permission: 'read-write' })]))
    const plan = await orch2.prepareRun(w.id)
    expect(plan.needsGitInit).toBe(true); expect(plan.warnings.join(' ')).toMatch(/no git history/)
    await expect(orch2.startRun(plan.planId, true, false)).rejects.toThrow(/Allow OmniDesk to create a git repository/)
    expect(existsSync(join(plain, '.git'))).toBe(false)                        // nothing was touched without consent
    const plan2 = await orch2.prepareRun(w.id)
    const { runId } = await orch2.startRun(plan2.planId, true, true)
    expect(existsSync(join(plain, '.git'))).toBe(true)
    const t0 = Date.now(); while (orch2.getRun(runId).steps[0].status !== 'review' && Date.now() - t0 < 15000) await sleep(25)
    expect(orch2.getRun(runId).steps[0].status).toBe('review')
    await orch2.rejectStep(orch2.getRun(runId).steps[0].id)
  })

  it('warns about uncommitted work, and refuses a project that is only a subfolder of a repo', async () => {
    writeFileSync(join(project, 'wip.txt'), 'x')
    const w = store.save(wf([agentStep('i', 'y', { permission: 'read-write' })]))
    expect((await orch.prepareRun(w.id)).warnings.join(' ')).toMatch(/1 uncommitted change/)
    const sub = join(project, 'sub'); mkdirSync(sub)
    const o3 = createOrchestrator({ db, audit: createAudit(db), workflows: store, agents, getAdapter: () => api, getKey: () => 'k', worktreesRoot: tmpdir(), emit: () => {}, getProject: (id) => ({ id, name: 'Site', directory: sub, instructions: '' }) })
    expect((await o3.prepareRun(w.id)).blockers.join(' ')).toMatch(/top level of its git repository/)
  })
})
