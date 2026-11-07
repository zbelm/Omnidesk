import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { runSteps, usageRecords, workflowEvents, workflowRuns } from '../db/schema'
import type { AgentId } from '@shared/agents'
import { PERMISSION_LABEL } from '@shared/agents'
import type { ProviderId } from '@shared/types'
import { MAX_PARALLEL, roleGuidance, stepCanWrite, validateWorkflow, type ReviewFileState, type ReviewState, type RunStatus, type StepDef, type StepStatus, type WorkflowDef, type WorkflowPush } from '@shared/workflows'
import type { Audit } from '../services/audit'
import type { AgentsService } from '../services/agents'
import type { WorkflowStore } from '../services/workflows'
import { buildSystem, buildTask, clipOutput, readSharedFiles, type UpstreamOutput } from '../services/context'
import { describeProviderError, type ProviderAdapter } from '../providers/types'
import { validateApprovedCommand } from '../agents/types'
import { commitWorktree, dirtyPaths, hasCommits, initWithBaseline, isInsideRepo, isRepoRoot, snapshotCommit, worktreeAdd, worktreeRemove } from './git'
import { applyFiles, reviewFiles, type ReviewFile } from './review'

const BAD: StepStatus[] = ['failed', 'cancelled', 'skipped', 'rejected']
const OUTPUT_CAP = 200_000

export interface ProjectInfo { id: string; name: string; directory: string; instructions: string }

export interface OrchestratorDeps {
  db: Db
  audit: Audit
  workflows: WorkflowStore
  getProject: (id: string) => ProjectInfo
  agents: Pick<AgentsService, 'startForWorkflow' | 'waitForEnd' | 'cancel' | 'detect'>
  getAdapter: (id: ProviderId) => ProviderAdapter
  getKey: (id: ProviderId) => string | null
  worktreesRoot: string
  emit: (p: WorkflowPush) => void
  /** Called just before approved files overwrite existing ones, so their previous content can be kept as a version. */
  beforeApply?: (projectId: string, paths: string[]) => void
  /** Resolves an assistant for a project (null if it no longer exists). */
  assistantContext?: (assistantId: string, projectId: string | null) => AssistantCtx | null
}

export interface AssistantCtx { system: string; includeProjectInstructions: boolean; includeProjectFiles: boolean; permissionCap: StepDef['permission']; skills: { name: string }[] }

export interface RunPlanStep {
  id: string; name: string; role: string; executor: string; permission: string; permissionLabel: string; writes: boolean
  dataSent: string; sharedFiles: { path: string; chars: number; truncated: boolean }[]
}
export interface RunPlan {
  planId: string; workflowId: string; workflowName: string; projectDir: string; mode: string; maxParallel: number
  steps: RunPlanStep[]; warnings: string[]; blockers: string[]; needsGitInit: boolean; dirtyCount: number
}
interface StoredPlan { plan: RunPlan; def: WorkflowDef; expires: number }

interface Ctx { paused: boolean; cancelled: boolean; running: Map<string, () => void>; ticking: boolean; again: boolean }

export function createOrchestrator(deps: OrchestratorDeps) {
  const { db, audit } = deps
  const plans = new Map<string, StoredPlan>()
  const ctxs = new Map<string, Ctx>()
  const locks = new Map<string, Promise<unknown>>()

  /** One merge/snapshot at a time per project, so agents can never write into the project concurrently. */
  function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    locks.set(key, next.catch(() => undefined))
    return next
  }

  const runRow = (id: string) => { const r = db.select().from(workflowRuns).where(eq(workflowRuns.id, id)).get(); if (!r) throw new Error('Run not found'); return r }
  const stepRows = (runId: string) => db.select().from(runSteps).where(eq(runSteps.runId, runId)).orderBy(asc(runSteps.position)).all()
  const stepRow = (id: string) => { const r = db.select().from(runSteps).where(eq(runSteps.id, id)).get(); if (!r) throw new Error('Step not found'); return r }
  const arr = (s: string): string[] => { try { const v = JSON.parse(s) as unknown; return Array.isArray(v) ? (v as string[]) : [] } catch { return [] } }
  const reviewOf = (r: typeof runSteps.$inferSelect): ReviewState | null => { if (!r.review) return null; try { return JSON.parse(r.review) as ReviewState } catch { return null } }
  const ctx = (runId: string): Ctx => {
    let c = ctxs.get(runId)
    if (!c) { c = { paused: false, cancelled: runRow(runId).status === 'cancelled', running: new Map(), ticking: false, again: false }; ctxs.set(runId, c) }
    return c
  }
  const changed = (runId: string) => deps.emit({ runId })
  const log = (runId: string, runStepId: string | null, level: 'info' | 'warn' | 'error', message: string) => {
    db.insert(workflowEvents).values({ runId, runStepId, at: Date.now(), level, message }).run()
    changed(runId)
  }
  const setStep = (id: string, patch: Partial<typeof runSteps.$inferInsert>) => db.update(runSteps).set(patch).where(eq(runSteps.id, id)).run()
  const executor = (s: StepDef) => (s.kind === 'api' ? `${s.provider} ${s.model}` : agentLabel(s.agent))

  // -------------------------------------------------------------------- plan (what the user reviews before anything runs)
  async function prepareRun(workflowId: string): Promise<RunPlan> {
    const def = deps.workflows.get(workflowId)
    const errors = validateWorkflow(def, validateApprovedCommand, deps.assistantContext ? (id) => deps.assistantContext?.(id, def.projectId)?.permissionCap ?? null : undefined)
    const project = deps.getProject(def.projectId)
    const blockers: string[] = [...errors]
    const warnings: string[] = []
    if (!existsSync(project.directory)) blockers.push('The project folder no longer exists.')

    const steps: RunPlanStep[] = []
    for (const s of def.steps) {
      let files: { path: string; chars: number; truncated: boolean }[] = []
      try { files = readSharedFiles(project, s.sharedFiles).map(({ path, chars, truncated }) => ({ path, chars, truncated })) } catch (e) { blockers.push(`"${s.name}": ${(e as Error).message}`) }
      if (s.kind === 'agent' && s.agent) {
        const det = await deps.agents.detect(s.agent)
        if (!det.installed) blockers.push(`"${s.name}": ${agentLabel(s.agent)} is not installed or not found.`)
      }
      if (s.kind === 'api' && s.provider && !deps.getKey(s.provider)) blockers.push(`"${s.name}": no ${s.provider} API key is saved (Settings → Providers).`)
      const total = files.reduce((n, f) => n + f.chars, 0)
      const actx = s.assistantId ? deps.assistantContext?.(s.assistantId, def.projectId) ?? null : null
      if (actx && files.length && !actx.includeProjectFiles) {
        warnings.push(`"${s.name}": its assistant's project access does not include shared files, so ${files.length} file(s) will not be sent to it.`)
        files = []
      }
      steps.push({
        id: s.id, name: s.name, role: s.role, executor: executor(s), permission: s.permission, permissionLabel: s.kind === 'api' ? 'No file access' : PERMISSION_LABEL[s.permission], writes: stepCanWrite(s), sharedFiles: files,
        dataSent: s.kind === 'api'
          ? `Sends the prompt, the outputs of earlier steps${files.length ? ` and ${files.length} file(s) (${Math.round(total / 1024)} KB of text)` : ''} to ${s.provider}.`
          : `${agentLabel(s.agent)} sends your prompt, earlier outputs and the project files it reads to its provider.`
      })
    }

    const writers = def.steps.filter(stepCanWrite)
    let needsGitInit = false
    let dirtyCount = 0
    if (existsSync(project.directory) && writers.length) {
      const repo = await isInsideRepo(project.directory)
      if (repo && !(await isRepoRoot(project.directory))) blockers.push('The project folder must be the top level of its git repository so agents can work in isolated copies.')
      else if (!repo || !(await hasCommits(project.directory))) {
        needsGitInit = true
        warnings.push('This folder has no git history yet. To run agents in isolated copies and review their changes, OmniDesk will create a git repository here with one baseline commit (you must allow this when you start).')
      } else {
        dirtyCount = (await dirtyPaths(project.directory)).length
        if (dirtyCount) warnings.push(`${dirtyCount} uncommitted change(s) in your project are included in each agent's starting copy. Approved changes come back as uncommitted edits; nothing is committed for you.`)
      }
      warnings.push('Agents that can write work in a separate copy of the project (a git worktree). Nothing reaches your project until you approve it file by file; files you changed in the meantime are flagged, never overwritten silently.')
    }
    if (def.mode === 'parallel' && writers.length > 1) warnings.push(`${writers.length} steps can write. They work in separate copies, and if two of them change the same file the second is flagged as a conflict for you to decide.`)
    const maxPar = def.mode === 'sequential' ? 1 : Math.min(def.maxParallel, MAX_PARALLEL)

    const plan: RunPlan = { planId: randomUUID(), workflowId, workflowName: def.name, projectDir: project.directory, mode: def.mode, maxParallel: maxPar, steps, warnings, blockers, needsGitInit, dirtyCount }
    plans.set(plan.planId, { plan, def, expires: Date.now() + 10 * 60_000 })
    for (const [k, v] of plans) if (v.expires < Date.now()) plans.delete(k)
    return plan
  }

  async function startRun(planId: string, confirmed: boolean, allowGitInit: boolean): Promise<{ runId: string }> {
    const stored = plans.get(planId)
    if (!stored || stored.expires < Date.now()) throw new Error('This review has expired. Please start again.')
    if (!confirmed) throw new Error('Not confirmed.')
    const { plan, def } = stored
    if (plan.blockers.length) throw new Error(`Cannot start: ${plan.blockers[0]}`)
    if (plan.needsGitInit && !allowGitInit) throw new Error('Allow OmniDesk to create a git repository in the project folder to run write-capable agents.')
    plans.delete(planId)
    const project = deps.getProject(def.projectId)
    if (plan.needsGitInit) { await initWithBaseline(project.directory); audit.log('user', 'workflow.gitinit', project.directory) }

    const runId = randomUUID()
    db.transaction((tx) => {
      tx.insert(workflowRuns).values({ id: runId, workflowId: def.id, workflowName: def.name, projectId: def.projectId, projectDir: project.directory, mode: def.mode, maxParallel: plan.maxParallel, status: 'running', startedAt: Date.now() }).run()
      def.steps.forEach((s, i) => tx.insert(runSteps).values({
        id: randomUUID(), runId, stepId: s.id, position: i, name: s.name, role: s.role, kind: s.kind, provider: s.provider, model: s.model, agent: s.agent, instructions: s.instructions,
        permission: s.permission, approvedCommands: JSON.stringify(s.approvedCommands), dependsOn: JSON.stringify(s.dependsOn), sharedFiles: JSON.stringify(s.sharedFiles), assistantId: s.assistantId ?? null, status: 'pending'
      }).run())
    })
    audit.log('user', 'workflow.run.start', `${def.name} · ${def.mode} · ${def.steps.map((s) => `${s.name}[${s.kind === 'api' ? 'api' : s.agent}:${s.permission}]`).join(', ')}`)
    log(runId, null, 'info', `Run started (${def.mode}, ${def.steps.length} steps)`)
    schedule(runId)
    return { runId }
  }

  // -------------------------------------------------------------------- scheduling
  function schedule(runId: string): void {
    const c = ctx(runId)
    if (c.ticking) { c.again = true; return }
    c.ticking = true
    try { do { c.again = false; tick(runId, c) } while (c.again) } finally { c.ticking = false }
  }

  function tick(runId: string, c: Ctx): void {
    if (c.cancelled) { refreshStatus(runId); return }
    let rows = stepRows(runId)
    // 1. steps whose dependencies can never complete are skipped (cascades until stable)
    let moved = true
    while (moved) {
      moved = false
      const byStep = new Map(rows.map((r) => [r.stepId, r]))
      for (const r of rows) {
        if (r.status !== 'pending') continue
        const bad = arr(r.dependsOn).map((d) => byStep.get(d)).find((d) => d && BAD.includes(d.status as StepStatus))
        if (bad) { setStep(r.id, { status: 'skipped', error: `Skipped because "${bad.name}" did not complete.`, endedAt: Date.now() }); log(runId, r.id, 'warn', `Skipped (depends on "${bad.name}", which ${bad.status})`); moved = true }
      }
      if (moved) rows = stepRows(runId)
    }
    // 2. launch what is ready, up to the parallel limit
    if (!c.paused) {
      const run = runRow(runId)
      const limit = run.mode === 'sequential' ? 1 : Math.min(run.maxParallel, MAX_PARALLEL)
      const byStep = new Map(rows.map((r) => [r.stepId, r]))
      const ready = rows.filter((r) => r.status === 'pending' && !c.running.has(r.id) && arr(r.dependsOn).every((d) => byStep.get(d)?.status === 'completed'))
      for (const r of ready) {
        if (c.running.size >= limit) break
        c.running.set(r.id, () => undefined)
        setStep(r.id, { status: 'running', attempt: r.attempt + 1, startedAt: Date.now(), endedAt: null, error: null, output: '', sessionId: null, review: null })
        void executeStep(runId, r.id)
      }
    }
    refreshStatus(runId)
  }

  function refreshStatus(runId: string): void {
    const c = ctx(runId)
    const rows = stepRows(runId)
    const st = rows.map((r) => r.status as StepStatus)
    const running = st.includes('running')
    let status: RunStatus
    if (c.cancelled) status = running ? 'running' : 'cancelled'
    else if (st.every((s) => s === 'completed')) status = 'completed'
    else if (running) status = c.paused ? 'paused' : 'running'
    else if (c.paused && st.includes('pending')) status = 'paused'
    else if (st.includes('review')) status = 'review'
    else if (st.includes('pending')) status = 'review' // waiting on a step that is under review
    else status = 'failed'
    const done = status === 'completed' || status === 'failed' || status === 'cancelled'
    const prev = runRow(runId)
    if (prev.status !== status) {
      db.update(workflowRuns).set({ status, endedAt: done ? Date.now() : null }).where(eq(workflowRuns.id, runId)).run()
      log(runId, null, status === 'failed' ? 'error' : 'info', `Run ${status}`)
      if (done) audit.log('workflow', 'workflow.run.end', `${prev.workflowName} ${status}`)
    }
    changed(runId)
  }

  async function executeStep(runId: string, rsId: string): Promise<void> {
    const c = ctx(runId)
    try {
      const rs = stepRow(rsId)
      log(runId, rsId, 'info', `Started (attempt ${rs.attempt}) — ${rs.kind === 'api' ? `${rs.provider} ${rs.model}` : agentLabel(rs.agent)}`)
      if (rs.kind === 'api') await executeApi(runId, rsId, c)
      else await executeAgent(runId, rsId, c)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setStep(rsId, { status: c.cancelled ? 'cancelled' : 'failed', error: msg, endedAt: Date.now() })
      log(runId, rsId, 'error', `Failed: ${msg}`)
    } finally {
      c.running.delete(rsId)
      schedule(runId)
    }
  }

  function upstreamFor(runId: string, rs: typeof runSteps.$inferSelect): UpstreamOutput[] {
    const all = stepRows(runId)
    return arr(rs.dependsOn).map((d) => all.find((x) => x.stepId === d)).filter((x): x is typeof rs => !!x && x.status === 'completed')
      .map((x) => ({ stepName: x.name, role: x.role, executor: x.kind === 'api' ? `${x.provider} ${x.model}` : agentLabel(x.agent as AgentId), output: x.output }))
  }

  async function executeApi(runId: string, rsId: string, c: Ctx): Promise<void> {
    const rs = stepRow(rsId)
    const run = runRow(runId)
    const project = deps.getProject(run.projectId as string)
    const provider = rs.provider as ProviderId
    const key = deps.getKey(provider)
    if (!key) throw new Error(`No ${provider} API key is saved.`)
    // An assistant decides what project context it may see: instructions and/or shared files.
    const actx = rs.assistantId ? deps.assistantContext?.(rs.assistantId, run.projectId) ?? null : null
    const visibleProject = actx && !actx.includeProjectInstructions ? { ...project, instructions: '' } : project
    const files = actx && !actx.includeProjectFiles ? [] : readSharedFiles(project, arr(rs.sharedFiles))
    const system = buildSystem({ role: rs.role, roleGuidance: roleGuidance(rs.role), project: visibleProject, extraSystem: actx?.system })
    const task = buildTask({ role: rs.role, roleGuidance: '', instructions: rs.instructions, project: visibleProject, files, filesAsPathsOnly: false, upstream: upstreamFor(runId, rs) })
    setStep(rsId, { prompt: task.slice(0, 100_000) })
    const ac = new AbortController()
    c.running.set(rsId, () => ac.abort())
    if (c.cancelled) ac.abort()
    let out = ''; let inTok: number | undefined; let outTok: number | undefined; let last = Date.now()
    try {
      for await (const ev of deps.getAdapter(provider).stream({ model: rs.model as string, system, messages: [{ role: 'user', text: task }] }, key, ac.signal)) {
        if (ev.type === 'delta') {
          out += ev.text
          if (Date.now() - last > 800) { setStep(rsId, { output: out.slice(0, OUTPUT_CAP) }); changed(runId); last = Date.now() }
        } else { inTok = ev.inputTokens ?? inTok; outTok = ev.outputTokens ?? outTok }
      }
    } catch (e) {
      setStep(rsId, { output: out.slice(0, OUTPUT_CAP) })
      if (ac.signal.aborted) { setStep(rsId, { status: 'cancelled', error: 'Cancelled', endedAt: Date.now() }); log(runId, rsId, 'warn', 'Cancelled'); return }
      throw new Error(describeProviderError(e))
    }
    setStep(rsId, { status: 'completed', output: out.slice(0, OUTPUT_CAP), inputTokens: inTok ?? null, outputTokens: outTok ?? null, endedAt: Date.now() })
    db.insert(usageRecords).values({ at: Date.now(), provider, model: rs.model as string, conversationId: null, inputTokens: inTok ?? 0, outputTokens: outTok ?? 0 }).run()
    log(runId, rsId, 'info', `Completed (${out.length} characters)`)
  }

  async function executeAgent(runId: string, rsId: string, c: Ctx): Promise<void> {
    const rs = stepRow(rsId)
    const run = runRow(runId)
    const project = deps.getProject(run.projectId as string)
    const writes = stepCanWrite({ kind: 'agent', permission: rs.permission as StepDef['permission'] })
    const actx = rs.assistantId ? deps.assistantContext?.(rs.assistantId, run.projectId) ?? null : null
    const visibleProject = actx && !actx.includeProjectInstructions ? { ...project, instructions: '' } : project
    const files = actx && !actx.includeProjectFiles ? [] : readSharedFiles(project, arr(rs.sharedFiles))
    const task = buildTask({ role: rs.role, roleGuidance: roleGuidance(rs.role), instructions: rs.instructions, project: visibleProject, files, filesAsPathsOnly: true, upstream: upstreamFor(runId, rs), extraSystem: actx?.system })
    setStep(rsId, { prompt: task.slice(0, 100_000) })

    // Write-capable agents never touch the project directly: they get their own copy of it.
    let cwd = project.directory
    let review: ReviewState | null = null
    const cleanup = async () => { if (review) await worktreeRemove(project.directory, review.worktree, review.branch).catch(() => undefined) }
    if (writes) {
      const tag = `${runId.slice(0, 8)}-${rs.stepId.slice(0, 8)}-a${rs.attempt}`
      const worktree = join(deps.worktreesRoot, tag)
      const branch = `omni/${tag}`
      const base = await withLock(project.directory, async () => {
        const b = await snapshotCommit(project.directory)
        await worktreeAdd(project.directory, worktree, branch, b)
        return b
      })
      review = { base, branch, worktree, result: null, files: [] }
      setStep(rsId, { review: JSON.stringify(review) })
      cwd = worktree
      log(runId, rsId, 'info', 'Working in an isolated copy of the project')
    }
    // A cancel can arrive while the isolated copy was still being created: honour it before starting anything.
    if (c.cancelled) { await cleanup(); setStep(rsId, { status: 'cancelled', error: 'Cancelled', endedAt: Date.now() }); log(runId, rsId, 'warn', 'Cancelled before it started'); return }

    let end
    try {
      const { sessionId } = await deps.agents.startForWorkflow({
        agent: rs.agent as AgentId, task, permission: rs.permission as StepDef['permission'], approvedCommands: arr(rs.approvedCommands), model: rs.model, projectId: run.projectId, cwd
      })
      setStep(rsId, { sessionId })
      c.running.set(rsId, () => deps.agents.cancel(sessionId))
      if (c.cancelled) deps.agents.cancel(sessionId) // cancelled in the instant between "started" and "registered"
      changed(runId)
      end = await deps.agents.waitForEnd(sessionId)
    } catch (e) { await cleanup(); throw e }

    const common = { output: (end.resultText ?? '').slice(0, OUTPUT_CAP), inputTokens: end.inputTokens, outputTokens: end.outputTokens, costUsd: end.costUsd, endedAt: Date.now() }
    if (end.status !== 'completed') {
      await cleanup()
      // The user cancelled this run: a killed process may report itself as failed, but it is a cancellation either way.
      const wasCancelled = end.status === 'cancelled' || c.cancelled
      setStep(rsId, { ...common, status: wasCancelled ? 'cancelled' : 'failed', error: wasCancelled ? 'Cancelled' : end.error ?? 'The agent failed.' })
      log(runId, rsId, wasCancelled ? 'warn' : 'error', wasCancelled ? 'Cancelled' : `Failed: ${end.error ?? 'the agent failed'}`)
      if (review && !wasCancelled) log(runId, rsId, 'warn', 'Any partial changes in its isolated copy were discarded. Retry to run it again.')
      return
    }
    if (!review) { setStep(rsId, { ...common, status: 'completed' }); log(runId, rsId, 'info', 'Completed'); return }

    const result = await commitWorktree(review.worktree, review.base, `OmniDesk: ${rs.name}`)
    if (!result) { await cleanup(); setStep(rsId, { ...common, status: 'completed', review: null }); log(runId, rsId, 'info', 'Completed with no file changes'); return }
    const changes = await reviewFiles(project.directory, review.base, result)
    if (changes.length === 0) { await cleanup(); setStep(rsId, { ...common, status: 'completed', review: null }); log(runId, rsId, 'info', 'Completed with no file changes'); return }
    review = { ...review, result, files: changes.map((f): ReviewFileState => ({ path: f.path, status: f.status, binary: f.binary, decision: 'pending' })) }
    setStep(rsId, { ...common, status: 'review', review: JSON.stringify(review), endedAt: null })
    log(runId, rsId, 'info', `Finished — ${changes.length} file(s) changed. Waiting for your review.`)
  }

  // -------------------------------------------------------------------- controls
  const guardRun = (runId: string) => { const c = ctx(runId); return { c, run: runRow(runId) } }

  function pause(runId: string): void { const { c } = guardRun(runId); c.paused = true; log(runId, null, 'info', 'Paused: running steps will finish, but no new step will start'); audit.log('user', 'workflow.pause', runId); refreshStatus(runId) }
  function resume(runId: string): void { const { c } = guardRun(runId); if (c.cancelled) throw new Error('A cancelled run cannot be resumed.'); c.paused = false; log(runId, null, 'info', 'Resumed'); audit.log('user', 'workflow.resume', runId); schedule(runId) }
  function cancel(runId: string): void {
    const { c } = guardRun(runId)
    c.cancelled = true
    for (const stop of c.running.values()) stop()
    for (const r of stepRows(runId)) if (r.status === 'pending') setStep(r.id, { status: 'skipped', error: 'Run cancelled', endedAt: Date.now() })
    log(runId, null, 'warn', 'Cancelled by you')
    audit.log('user', 'workflow.cancel', runId)
    refreshStatus(runId)
  }

  /** Re-runs a step that did not complete, plus everything downstream of it that was skipped or already ran. */
  function retryStep(rsId: string): void {
    const rs = stepRow(rsId)
    const runId = rs.runId
    const c = ctx(runId)
    if (c.cancelled) throw new Error('This run was cancelled. Start a new run instead.')
    if (!BAD.includes(rs.status as StepStatus)) throw new Error('Only a failed, cancelled, skipped or rejected step can be retried.')
    const rows = stepRows(runId)
    const downstream = new Set<string>([rs.stepId])
    for (let grew = true; grew;) { grew = false; for (const r of rows) if (!downstream.has(r.stepId) && arr(r.dependsOn).some((d) => downstream.has(d))) { downstream.add(r.stepId); grew = true } }
    const affected = rows.filter((r) => downstream.has(r.stepId))
    if (affected.some((r) => r.status === 'running' || r.status === 'review')) throw new Error('A later step is still running or waiting for review. Finish or reject it first.')
    for (const r of affected) {
      if (r.status === 'pending') continue
      setStep(r.id, { status: 'pending', error: null, output: '', sessionId: null, review: null, startedAt: null, endedAt: null, costUsd: null, inputTokens: null, outputTokens: null })
    }
    const reran = affected.filter((r) => r.stepId !== rs.stepId && r.status === 'completed').length
    log(runId, rsId, 'info', `Retrying "${rs.name}"${reran ? ` (and re-running ${reran} later step(s) that had already completed)` : ''}`)
    audit.log('user', 'workflow.retry', `${runId} ${rs.name}`)
    schedule(runId)
  }

  // -------------------------------------------------------------------- review & merge
  async function getReview(rsId: string): Promise<{ step: { id: string; name: string; status: string }; files: (ReviewFile & { decision: ReviewFileState['decision'] })[] }> {
    const rs = stepRow(rsId)
    const review = reviewOf(rs)
    if (!review || !review.result) throw new Error('This step has nothing to review.')
    const project = deps.getProject(runRow(rs.runId).projectId as string)
    const decision = new Map(review.files.map((f) => [f.path, f.decision]))
    const files = await reviewFiles(project.directory, review.base, review.result)
    return { step: { id: rs.id, name: rs.name, status: rs.status }, files: files.filter((f) => decision.has(f.path)).map((f) => ({ ...f, decision: decision.get(f.path) as ReviewFileState['decision'], conflict: decision.get(f.path) === 'pending' ? f.conflict : null })) }
  }

  /** Approve, reject and/or force-overwrite individual files. Applying is serialized per project. */
  async function applyReview(rsId: string, req: { approve: string[]; reject: string[]; overwrite: string[] }): Promise<{ applied: string[]; skipped: { path: string; reason: string }[]; finished: boolean }> {
    const rs = stepRow(rsId)
    const review = reviewOf(rs)
    if (rs.status !== 'review' || !review || !review.result) throw new Error('This step is not waiting for review.')
    const run = runRow(rs.runId)
    const project = deps.getProject(run.projectId as string)
    const pending = new Set(review.files.filter((f) => f.decision === 'pending').map((f) => f.path))
    for (const p of [...req.approve, ...req.reject]) if (!pending.has(p)) throw new Error(`"${p}" is not awaiting a decision.`)

    const report = await withLock(project.directory, () => { if (run.projectId) deps.beforeApply?.(run.projectId, req.approve); return applyFiles(project.directory, review.base, review.result as string, req.approve, new Set(req.overwrite)) })
    const decided = new Map<string, ReviewFileState['decision']>()
    for (const p of report.applied) decided.set(p, 'approved')
    for (const p of req.reject) decided.set(p, 'rejected')
    review.files = review.files.map((f) => (decided.has(f.path) ? { ...f, decision: decided.get(f.path) as ReviewFileState['decision'] } : f))
    audit.log('user', 'workflow.review', `${rs.name}: applied ${report.applied.length}, rejected ${req.reject.length}, skipped ${report.skipped.length}${req.overwrite.length ? `, forced ${req.overwrite.length}` : ''}`)
    if (report.applied.length) log(rs.runId, rsId, 'info', `Applied ${report.applied.length} file(s) to your project`)
    for (const s of report.skipped) log(rs.runId, rsId, 'warn', `Not applied: ${s.path} — ${s.reason}`)
    if (req.reject.length) log(rs.runId, rsId, 'info', `Rejected ${req.reject.length} file(s)`)
    if (req.overwrite.length) log(rs.runId, rsId, 'warn', `You chose to overwrite ${req.overwrite.length} file(s) that had changed: ${req.overwrite.join(', ')}`)

    const finished = review.files.every((f) => f.decision !== 'pending')
    if (finished) {
      const approved = review.files.filter((f) => f.decision === 'approved').length
      await worktreeRemove(project.directory, review.worktree, review.branch).catch(() => undefined)
      setStep(rsId, { status: approved > 0 ? 'completed' : 'rejected', review: JSON.stringify(review), endedAt: Date.now(), error: approved > 0 ? null : 'You rejected all of this step\'s changes.' })
      log(rs.runId, rsId, approved > 0 ? 'info' : 'warn', approved > 0 ? `Review complete: ${approved} of ${review.files.length} file(s) accepted` : 'Review complete: all changes rejected')
      schedule(rs.runId)
    } else {
      setStep(rsId, { review: JSON.stringify(review) })
      changed(rs.runId)
    }
    return { ...report, finished }
  }

  async function rejectStep(rsId: string): Promise<void> {
    const review = reviewOf(stepRow(rsId))
    if (!review) throw new Error('This step has nothing to review.')
    await applyReview(rsId, { approve: [], reject: review.files.filter((f) => f.decision === 'pending').map((f) => f.path), overwrite: [] })
  }

  // -------------------------------------------------------------------- reads
  const stepView = (r: typeof runSteps.$inferSelect) => {
    const review = reviewOf(r)
    return {
      id: r.id, stepId: r.stepId, position: r.position, name: r.name, role: r.role, kind: r.kind as 'api' | 'agent', provider: r.provider as ProviderId | null, model: r.model, agent: r.agent as AgentId | null,
      permission: r.permission as StepDef['permission'], dependsOn: arr(r.dependsOn), sharedFiles: arr(r.sharedFiles), status: r.status as StepStatus, attempt: r.attempt, output: r.output, error: r.error,
      sessionId: r.sessionId, startedAt: r.startedAt, endedAt: r.endedAt, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, instructions: r.instructions, prompt: r.prompt,
      review: review ? { total: review.files.length, pending: review.files.filter((f) => f.decision === 'pending').length, approved: review.files.filter((f) => f.decision === 'approved').length, rejected: review.files.filter((f) => f.decision === 'rejected').length } : null
    }
  }
  const runView = (r: typeof workflowRuns.$inferSelect) => ({
    id: r.id, workflowId: r.workflowId, workflowName: r.workflowName, projectId: r.projectId, projectDir: r.projectDir, mode: r.mode as 'sequential' | 'parallel', maxParallel: r.maxParallel,
    status: r.status as RunStatus, startedAt: r.startedAt, endedAt: r.endedAt
  })

  function getRun(runId: string) {
    const run = runRow(runId)
    const steps = stepRows(runId)
    const names = new Map(steps.map((s) => [s.id, s.name]))
    const events = db.select().from(workflowEvents).where(eq(workflowEvents.runId, runId)).orderBy(asc(workflowEvents.id)).all()
      .map((e) => ({ id: e.id, at: e.at, level: e.level as 'info' | 'warn' | 'error', message: e.message, stepId: e.runStepId, stepName: e.runStepId ? names.get(e.runStepId) ?? null : null }))
    return { run: runView(run), steps: steps.map(stepView), events: events.slice(-500) }
  }

  async function deleteRun(runId: string): Promise<void> {
    const run = runRow(runId)
    if (run.status === 'running' || run.status === 'paused') throw new Error('Cancel the run before deleting it.')
    for (const r of stepRows(runId)) {
      const rv = reviewOf(r)
      if (rv && r.status === 'review') await worktreeRemove(run.projectDir, rv.worktree, rv.branch).catch(() => undefined)
    }
    db.delete(workflowRuns).where(eq(workflowRuns.id, runId)).run()
    ctxs.delete(runId)
    audit.log('user', 'workflow.run.delete', run.workflowName)
  }

  /** After a crash or quit: steps that were mid-flight are marked failed; steps waiting for review stay reviewable. */
  function recover(): void {
    for (const run of db.select().from(workflowRuns).all()) {
      if (run.status !== 'running' && run.status !== 'paused') continue
      for (const r of stepRows(run.id)) if (r.status === 'running') setStep(r.id, { status: 'failed', error: 'OmniDesk closed while this step was running.', endedAt: Date.now() })
      refreshStatus(run.id)
    }
  }

  function killAll(): void { for (const c of ctxs.values()) for (const stop of c.running.values()) { try { stop() } catch { /* already stopped */ } } }

  return {
    prepareRun, startRun, pause, resume, cancel, retryStep, getReview, applyReview, rejectStep, getRun, deleteRun, recover, killAll,
    listRuns(workflowId?: string) {
      return db.select().from(workflowRuns).orderBy(desc(workflowRuns.startedAt)).limit(100).all().filter((r) => !workflowId || r.workflowId === workflowId).map((r) => ({
        ...runView(r), steps: stepRows(r.id).map((s) => ({ name: s.name, status: s.status as StepStatus }))
      }))
    }
  }
}
export type Orchestrator = ReturnType<typeof createOrchestrator>

function agentLabel(a: AgentId | string | null): string {
  return a === 'claude-code' ? 'Claude Code' : a === 'gemini-cli' ? 'Gemini CLI' : a === 'codex' ? 'Codex' : String(a)
}
export { clipOutput }
