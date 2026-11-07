import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import { asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { agentEvents, agentSessions, projects } from '../db/schema'
import type { AgentEvent, AgentId, AgentMode, AgentPush, AgentStatus } from '@shared/agents'
import { FULL_ACCESS_PHRASE, MAX_TASK_CHARS, PERMISSION_LABEL } from '@shared/agents'
import type { PermissionLevel } from '@shared/types'
import type { Audit } from './audit'
import type { AgentAdapter } from '../agents/types'
import { validateApprovedCommand, validateModelName } from '../agents/types'
import { agentEnv, detectExecutable, killTree, resolveSpawnTarget, type DetectResult } from '../agents/spawn'

const MAX_RUNNING = 8
const PLAN_TTL_MS = 10 * 60 * 1000
const PTY_BUFFER_MAX = 200_000
const PTY_STORE_MAX = 300_000
const DETECT_TTL_MS = 60_000

export interface EndInfo { status: AgentStatus; resultText: string | null; error: string | null; costUsd: number | null; inputTokens: number | null; outputTokens: number | null }

export interface Plan {
  planId: string
  agent: AgentId
  label: string
  mode: AgentMode
  cwd: string
  projectId: string | null
  permission: PermissionLevel
  permissionLabel: string
  command: string
  task: string
  taskChars: number
  model: string | null
  approvedCommands: string[]
  capabilities: string[]
  warnings: string[]
  disclosure: string
  requiresPhrase: boolean
  resumeSessionId: string | null
}

interface StoredPlan extends Plan { expires: number; externalResumeId: string | null; execPath: string }

interface Runtime {
  child?: ChildProcessWithoutNullStreams
  pty?: { write(d: string): void; resize(c: number, r: number): void; kill(): void; pid: number }
  ptyBuffer: string
  seq: number
  cancelled: boolean
  lastText: string
  gotResult: boolean
  resultOk: boolean
  lastError: string
  stderrTail: string
  gitBefore: string[] | null
}

export interface AgentsDeps {
  db: Db
  audit: Audit
  adapters: AgentAdapter[]
  getPaths: () => Record<string, string>
  setPaths: (p: Record<string, string>) => void
  agentHome: string
  push: (p: AgentPush) => void
}

export function createAgents(deps: AgentsDeps) {
  const { db, audit } = deps
  const adapterOf = (id: AgentId): AgentAdapter => {
    const a = deps.adapters.find((x) => x.id === id)
    if (!a) throw new Error(`Unknown agent: ${id}`)
    return a
  }
  const detectCache = new Map<AgentId, { at: number; r: DetectResult }>()
  const plans = new Map<string, StoredPlan>()
  const runtimes = new Map<string, Runtime>()

  async function detect(id: AgentId, force = false): Promise<DetectResult> {
    const c = detectCache.get(id)
    if (!force && c && Date.now() - c.at < DETECT_TTL_MS) return c.r
    const r = await detectExecutable(adapterOf(id).command, deps.getPaths()[id])
    detectCache.set(id, { at: Date.now(), r })
    return r
  }

  const sessionRow = (id: string) => {
    const s = db.select().from(agentSessions).where(eq(agentSessions.id, id)).get()
    if (!s) throw new Error('Session not found')
    return s
  }
  const view = (s: typeof agentSessions.$inferSelect) => {
    const p = s.projectId ? db.select().from(projects).where(eq(projects.id, s.projectId)).get() : null
    let changes: string[] = []
    try { changes = JSON.parse(s.changes) as string[] } catch { /* corrupt, show none */ }
    return {
      id: s.id, agent: s.agent as AgentId, mode: s.mode as AgentMode, projectId: s.projectId, projectName: p?.name ?? null, cwd: s.cwd,
      permission: s.permission as PermissionLevel, task: s.task, model: s.model, status: s.status as AgentStatus, externalId: s.externalId,
      command: s.command, parentId: s.parentId, startedAt: s.startedAt, endedAt: s.endedAt, exitCode: s.exitCode, error: s.error,
      resultText: s.resultText, costUsd: s.costUsd, inputTokens: s.inputTokens, outputTokens: s.outputTokens, changes
    }
  }

  function record(sessionId: string, rt: Runtime, event: AgentEvent): void {
    const seq = ++rt.seq
    db.insert(agentEvents).values({ sessionId, seq, at: Date.now(), type: event.type, data: JSON.stringify(event) }).run()
    deps.push({ kind: 'event', sessionId, seq, event })
    if (event.type === 'session' && event.externalId) db.update(agentSessions).set({ externalId: event.externalId }).where(eq(agentSessions.id, sessionId)).run()
    else if (event.type === 'text') rt.lastText = event.text
    else if (event.type === 'notice' && event.level === 'error') rt.lastError = event.text
    else if (event.type === 'result') {
      rt.gotResult = true; rt.resultOk = event.ok
      if (!event.ok) rt.lastError = event.text || rt.lastError
      db.update(agentSessions).set({
        resultText: event.text || rt.lastText || null, costUsd: event.costUsd ?? null, inputTokens: event.inputTokens ?? null, outputTokens: event.outputTokens ?? null
      }).where(eq(agentSessions.id, sessionId)).run()
    }
  }

  async function gitStatus(cwd: string): Promise<string[] | null> {
    return new Promise((res) => {
      execFile('git', ['-C', cwd, 'status', '--porcelain', '--untracked-files=all'], { timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => {
        res(err ? null : String(out).split(/\r?\n/).filter(Boolean))
      })
    })
  }

  async function finish(sessionId: string, rt: Runtime, exitCode: number | null): Promise<void> {
    let status: AgentStatus
    let error: string | null = null
    const interactive = sessionRow(sessionId).mode === 'interactive'
    if (rt.cancelled) status = 'cancelled'
    else if (interactive) { status = exitCode === 0 || exitCode === null ? 'completed' : 'failed'; if (status === 'failed') error = `Exited with code ${exitCode}` }
    else if (rt.gotResult && rt.resultOk) status = 'completed'
    else {
      status = 'failed'
      error = rt.lastError || rt.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ') || (exitCode != null ? `The agent exited with code ${exitCode} without producing a result.` : 'The agent stopped unexpectedly.')
    }
    const after = rt.gitBefore ? await gitStatus(sessionRow(sessionId).cwd) : null
    const changes = after && rt.gitBefore ? after.filter((l) => !rt.gitBefore!.includes(l)) : []
    db.update(agentSessions).set({ status, error, exitCode, endedAt: Date.now(), changes: JSON.stringify(changes) }).where(eq(agentSessions.id, sessionId)).run()
    if (interactive && rt.ptyBuffer) {
      db.insert(agentEvents).values({ sessionId, seq: ++rt.seq, at: Date.now(), type: 'pty', data: JSON.stringify({ transcript: rt.ptyBuffer.slice(-PTY_STORE_MAX) }) }).run()
    }
    runtimes.delete(sessionId)
    audit.log('agent', 'agent.finish', `${sessionId} ${status}${error ? ': ' + error.slice(0, 200) : ''}`)
    deps.push({ kind: 'status', sessionId, status, exitCode, error })
    const waiters = endWaiters.get(sessionId)
    if (waiters) { endWaiters.delete(sessionId); const info = endInfo(sessionId); for (const w of waiters) w(info) }
  }

  const endWaiters = new Map<string, ((i: EndInfo) => void)[]>()
  function endInfo(sessionId: string): EndInfo {
    const s = sessionRow(sessionId)
    return { status: s.status as AgentStatus, resultText: s.resultText, error: s.error, costUsd: s.costUsd, inputTokens: s.inputTokens, outputTokens: s.outputTokens }
  }

  function displayCommand(adapter: AgentAdapter, args: string[], mode: AgentMode, promptChars: number): string {
    const q = (a: string) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)
    return `${adapter.command} ${args.map(q).join(' ')}${mode === 'headless' ? `   ← prompt (${promptChars} chars) is sent on stdin` : ''}`.trim()
  }

  function runHeadless(sessionId: string, rt: Runtime, adapter: AgentAdapter, file: string, args: string[], plan: StoredPlan): void {
    const child = spawn(file, args, { cwd: plan.cwd, env: agentEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    rt.child = child
    let buf = ''
    let stray = 0
    const handleLine = (line: string) => {
      if (!line.trim()) return
      const events = adapter.parseLine(line)
      if (events.length === 0 && !line.trim().startsWith('{') && stray < 100) {
        stray++
        record(sessionId, rt, { type: 'notice', level: 'info', text: line.trim().slice(0, 500) })
      }
      for (const ev of events) record(sessionId, rt, ev)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, i)); buf = buf.slice(i + 1) }
    })
    let errLines = 0
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => {
      rt.stderrTail = (rt.stderrTail + d).slice(-4000)
      if (errLines < 40) for (const l of d.split(/\r?\n/)) if (l.trim() && errLines++ < 40) record(sessionId, rt, { type: 'notice', level: 'warn', text: l.trim().slice(0, 500) })
    })
    child.on('error', (e) => { rt.lastError = e.message })
    child.on('close', (code) => { if (buf.trim()) handleLine(buf); void finish(sessionId, rt, code) })
    // The task goes to stdin, never into the command line, so it can never be interpreted as arguments or shell syntax.
    child.stdin.on('error', () => { /* process exited before reading; handled by close */ })
    child.stdin.end(plan.task)
  }

  async function runPty(sessionId: string, rt: Runtime, file: string, args: string[], plan: StoredPlan): Promise<void> {
    const nodePty = await import('@lydell/node-pty')
    const env = agentEnv({ TERM: 'xterm-256color' }); delete env['NO_COLOR']
    const p = nodePty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: plan.cwd, env: env as Record<string, string> })
    rt.pty = p
    p.onData((d: string) => {
      rt.ptyBuffer = (rt.ptyBuffer + d).slice(-PTY_BUFFER_MAX)
      deps.push({ kind: 'pty', sessionId, data: d })
    })
    p.onExit(({ exitCode }: { exitCode: number }) => { void finish(sessionId, rt, exitCode) })
  }

  function cancel(sessionId: string): void {
    const rt = runtimes.get(sessionId)
    if (!rt) return
    rt.cancelled = true
    audit.log('user', 'agent.cancel', sessionId)
    const pid = rt.child?.pid ?? rt.pty?.pid
    if (rt.pty) { try { rt.pty.kill() } catch { /* already exited */ } }
    if (pid) killTree(pid)
  }

  return {
    detect,
    async detectAll(force = false) {
      return Promise.all(deps.adapters.map(async (a) => ({
        id: a.id, label: a.label, provider: a.provider, loginHint: a.loginHint, supportsResume: a.supportsResume, ...(await detect(a.id, force))
      })))
    },
    async setPath(id: AgentId, path: string | null): Promise<DetectResult> {
      const paths = { ...deps.getPaths() }
      if (path) {
        if (!isAbsolute(path)) throw new Error('Use an absolute path.')
        if (!existsSync(path) || !statSync(path).isFile()) throw new Error('That file does not exist.')
        if (!['.exe', '.cmd', '.bat', '.js', '.mjs', '.cjs'].includes(extname(path).toLowerCase())) throw new Error('Choose an .exe, .cmd, .bat or .js file.')
        paths[id] = path
      } else delete paths[id]
      deps.setPaths(paths)
      audit.log('user', 'agent.setPath', `${id}: ${path ?? '(auto-detect)'}`)
      return detect(id, true)
    },

    /** Builds what WILL run and what it is allowed to do. Nothing starts until `start` confirms this exact plan. */
    async prepare(input: {
      agent: AgentId; mode: AgentMode; projectId: string | null; task: string; permission: PermissionLevel
      model?: string; approvedCommands?: string[]; resumeSessionId?: string
    }): Promise<Plan> {
      const adapter = adapterOf(input.agent)
      const det = await detect(input.agent)
      if (!det.installed || !det.path) throw new Error(`${adapter.label} is not installed or not found. ${det.error ?? ''}`.trim())

      let cwd = deps.agentHome
      let projectId: string | null = null
      if (input.projectId) {
        const p = db.select().from(projects).where(eq(projects.id, input.projectId)).get()
        if (!p) throw new Error('Project not found')
        if (!existsSync(p.directory) || !statSync(p.directory).isDirectory()) throw new Error('The project folder no longer exists.')
        cwd = realpathSync(p.directory); projectId = p.id
      } else if (input.mode === 'headless') throw new Error('Choose a project: headless agents always work inside one project folder.')
      else mkdirSync(deps.agentHome, { recursive: true })

      const task = input.task.trim()
      if (input.mode === 'headless') {
        if (!task) throw new Error('Describe the task.')
        if (task.length > MAX_TASK_CHARS) throw new Error(`Task is too long (limit ${MAX_TASK_CHARS.toLocaleString()} characters).`)
      }
      const model = input.model?.trim() || null
      if (model && !validateModelName(model)) throw new Error('Model name contains unsupported characters.')
      const approved = (input.approvedCommands ?? []).map((c) => c.trim()).filter(Boolean)
      if (approved.length > 20) throw new Error('At most 20 approved commands.')
      for (const c of approved) if (!validateApprovedCommand(c)) throw new Error(`"${c}" is not an allowed command pattern (letters, digits, spaces and . _ : - / * only).`)

      let externalResumeId: string | null = null
      if (input.resumeSessionId) {
        if (!adapter.supportsResume) throw new Error(`${adapter.label} sessions cannot be continued automatically.`)
        const prev = sessionRow(input.resumeSessionId)
        if (prev.agent !== input.agent || !prev.externalId) throw new Error('That session cannot be continued.')
        if (realpathSync(prev.cwd).toLowerCase() !== cwd.toLowerCase()) throw new Error('A session can only be continued in its original project folder.')
        externalResumeId = prev.externalId
      }

      const buildOpts = { permission: input.permission, model: model ?? undefined, approvedCommands: approved, cwd, resumeId: externalResumeId ?? undefined }
      const args = input.mode === 'headless' ? adapter.headlessArgs(buildOpts) : adapter.interactiveArgs(buildOpts)

      const warnings: string[] = []
      const writes = input.permission !== 'read-only'
      if (writes) {
        const busy = [...runtimes.keys()].map((id) => sessionRow(id)).filter((s) => s.cwd.toLowerCase() === cwd.toLowerCase() && s.permission !== 'read-only')
        if (busy.length) warnings.push(`${busy.length} other agent session(s) that can write are already running in this folder. They may overwrite each other's changes.`)
        if ((await gitStatus(cwd)) === null) warnings.push('This folder is not a git repository, so there is no easy way to undo the agent\'s changes.')
      }
      if (input.permission === 'execute' && approved.length === 0 && input.agent !== 'codex') warnings.push('No commands are approved, so this behaves like Read & write.')
      if (input.permission === 'full') warnings.push('Full access removes every safety check. Only use it in a folder you could afford to lose.')
      if (input.mode === 'interactive') warnings.push('In a terminal session you type to the agent yourself; the level above sets its starting permissions.')

      const stored: StoredPlan = {
        planId: randomUUID(), agent: input.agent, label: adapter.label, mode: input.mode, cwd, projectId, permission: input.permission,
        permissionLabel: PERMISSION_LABEL[input.permission], command: displayCommand(adapter, args, input.mode, task.length), task,
        taskChars: task.length, model, approvedCommands: approved, capabilities: adapter.capabilities(input.permission, approved), warnings,
        disclosure: `${adapter.label} will send your ${input.mode === 'headless' ? 'task and ' : ''}the files it reads in "${cwd}" to ${adapter.provider}.`,
        requiresPhrase: input.permission === 'full', resumeSessionId: input.resumeSessionId ?? null,
        expires: Date.now() + PLAN_TTL_MS, externalResumeId, execPath: det.path
      }
      plans.set(stored.planId, stored)
      for (const [k, v] of plans) if (v.expires < Date.now()) plans.delete(k)
      const { expires: _e, externalResumeId: _x, execPath: _p, ...plan } = stored
      return plan
    },

    /** Starts the exact plan the user confirmed. Plans are single-use and expire. */
    async start(planId: string, confirmed: boolean, phrase?: string): Promise<{ sessionId: string }> {
      const plan = plans.get(planId)
      if (!plan || plan.expires < Date.now()) throw new Error('This review has expired. Please start again.')
      if (!confirmed) throw new Error('Not confirmed.')
      if (plan.requiresPhrase && phrase !== FULL_ACCESS_PHRASE) throw new Error(`Type ${FULL_ACCESS_PHRASE} to confirm full access.`)
      if (runtimes.size >= MAX_RUNNING) throw new Error(`At most ${MAX_RUNNING} agent sessions can run at once.`)
      plans.delete(planId)

      const adapter = adapterOf(plan.agent)
      const target = resolveSpawnTarget(plan.execPath)
      const opts = { permission: plan.permission, model: plan.model ?? undefined, approvedCommands: plan.approvedCommands, cwd: plan.cwd, resumeId: plan.externalResumeId ?? undefined }
      const args = [...target.prefixArgs, ...(plan.mode === 'headless' ? adapter.headlessArgs(opts) : adapter.interactiveArgs(opts))]

      const sessionId = randomUUID()
      db.insert(agentSessions).values({
        id: sessionId, agent: plan.agent, mode: plan.mode, projectId: plan.projectId, cwd: plan.cwd, permission: plan.permission, task: plan.task,
        model: plan.model, status: 'running', command: plan.command, parentId: plan.resumeSessionId, startedAt: Date.now()
      }).run()
      audit.log('user', 'agent.start', `${plan.agent} ${plan.mode} level=${plan.permission} cwd=${plan.cwd} approved=${plan.approvedCommands.length}`)

      const rt: Runtime = { ptyBuffer: '', seq: 0, cancelled: false, lastText: '', gotResult: false, resultOk: false, lastError: '', stderrTail: '', gitBefore: null }
      runtimes.set(sessionId, rt)
      rt.gitBefore = plan.permission === 'read-only' ? null : await gitStatus(plan.cwd)

      try {
        if (plan.mode === 'headless') runHeadless(sessionId, rt, adapter, target.file, args, plan)
        else await runPty(sessionId, rt, target.file, args, plan)
      } catch (e) {
        db.update(agentSessions).set({ status: 'failed', error: (e as Error).message, endedAt: Date.now() }).where(eq(agentSessions.id, sessionId)).run()
        runtimes.delete(sessionId)
        deps.push({ kind: 'status', sessionId, status: 'failed', error: (e as Error).message })
        throw e
      }
      return { sessionId }
    },

    /**
     * Used by the workflow engine. The user already reviewed and confirmed the whole run (levels, data, files), so there is no
     * per-session plan here, but the same validation applies and "full access" is never available to a workflow.
     */
    async startForWorkflow(spec: { agent: AgentId; task: string; permission: PermissionLevel; approvedCommands: string[]; model: string | null; projectId: string | null; cwd: string }): Promise<{ sessionId: string }> {
      if (spec.permission === 'full') throw new Error('Workflows cannot use full access.')
      const adapter = adapterOf(spec.agent)
      const det = await detect(spec.agent)
      if (!det.installed || !det.path) throw new Error(`${adapter.label} is not installed or not found.`)
      if (spec.model && !validateModelName(spec.model)) throw new Error('Model name contains unsupported characters.')
      for (const c of spec.approvedCommands) if (!validateApprovedCommand(c)) throw new Error(`"${c}" is not an allowed command pattern.`)
      if (!existsSync(spec.cwd) || !statSync(spec.cwd).isDirectory()) throw new Error('The working folder does not exist.')
      const target = resolveSpawnTarget(det.path)
      const opts = { permission: spec.permission, model: spec.model ?? undefined, approvedCommands: spec.approvedCommands, cwd: spec.cwd }
      const args = [...target.prefixArgs, ...adapter.headlessArgs(opts)]
      const sessionId = randomUUID()
      db.insert(agentSessions).values({
        id: sessionId, agent: spec.agent, mode: 'headless', projectId: spec.projectId, cwd: spec.cwd, permission: spec.permission, task: spec.task,
        model: spec.model, status: 'running', command: displayCommand(adapter, args.slice(target.prefixArgs.length), 'headless', spec.task.length), startedAt: Date.now()
      }).run()
      audit.log('workflow', 'agent.start', `${spec.agent} headless level=${spec.permission} cwd=${spec.cwd} approved=${spec.approvedCommands.length}`)
      const rt: Runtime = { ptyBuffer: '', seq: 0, cancelled: false, lastText: '', gotResult: false, resultOk: false, lastError: '', stderrTail: '', gitBefore: null }
      runtimes.set(sessionId, rt)
      try { runHeadless(sessionId, rt, adapter, target.file, args, { task: spec.task, cwd: spec.cwd } as StoredPlan) } catch (e) {
        db.update(agentSessions).set({ status: 'failed', error: (e as Error).message, endedAt: Date.now() }).where(eq(agentSessions.id, sessionId)).run()
        runtimes.delete(sessionId)
        throw e
      }
      return { sessionId }
    },
    /** Resolves when a session has ended (immediately if it already has). */
    waitForEnd(sessionId: string): Promise<EndInfo> {
      if (!runtimes.has(sessionId)) return Promise.resolve(endInfo(sessionId))
      return new Promise((res) => { const l = endWaiters.get(sessionId) ?? []; l.push(res); endWaiters.set(sessionId, l) })
    },

    input(sessionId: string, data: string): void {
      const rt = runtimes.get(sessionId)
      if (!rt?.pty) throw new Error('That session is not running a terminal.')
      rt.pty.write(data)
    },
    resize(sessionId: string, cols: number, rows: number): void {
      runtimes.get(sessionId)?.pty?.resize(cols, rows)
    },
    cancel,
    killAll(): void { for (const id of [...runtimes.keys()]) cancel(id) },

    list() {
      return db.select().from(agentSessions).orderBy(desc(agentSessions.startedAt)).limit(200).all().map(view)
    },
    get(id: string) {
      const s = sessionRow(id)
      const rows = db.select().from(agentEvents).where(eq(agentEvents.sessionId, id)).orderBy(asc(agentEvents.seq)).all()
      let transcript: string | null = null
      const events: { seq: number; at: number; event: AgentEvent }[] = []
      for (const r of rows) {
        if (r.type === 'pty') { try { transcript = (JSON.parse(r.data) as { transcript: string }).transcript } catch { /* ignore */ } continue }
        try { events.push({ seq: r.seq, at: r.at, event: JSON.parse(r.data) as AgentEvent }) } catch { /* skip corrupt row */ }
      }
      const rt = runtimes.get(id)
      return { session: view(s), events: events.slice(-2000), pty: rt ? rt.ptyBuffer : transcript }
    },
    delete(id: string): void {
      if (runtimes.has(id)) throw new Error('Cancel the running session before deleting it.')
      db.delete(agentSessions).where(eq(agentSessions.id, id)).run()
      audit.log('user', 'agent.delete', id)
    },
    isRunning: (id: string) => runtimes.has(id),

    /** Anything left "running" by a crash or quit is closed out on startup. */
    recoverInterrupted(): void {
      db.update(agentSessions).set({ status: 'failed', error: 'OmniDesk closed while this session was running.', endedAt: Date.now() }).where(eq(agentSessions.status, 'running')).run()
    }
  }
}
export type AgentsService = ReturnType<typeof createAgents>
