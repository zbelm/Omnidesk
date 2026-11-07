import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createAgents } from '../../src/main/services/agents'
import { claudeAdapter } from '../../src/main/agents/claude'
import { geminiAdapter } from '../../src/main/agents/gemini'
import { codexAdapter } from '../../src/main/agents/codex'
import { validateApprovedCommand, validateModelName } from '../../src/main/agents/types'
import { resolveSpawnTarget, parseVersion, agentEnv, findOnPath } from '../../src/main/agents/spawn'
import type { AgentPush, AgentEvent } from '../../src/shared/agents'

const FAKE = resolve(__dirname, '../fixtures/fake-agent.cjs')
const fixture = (n: string) => readFileSync(resolve(__dirname, '../fixtures', n), 'utf8').split(/\r?\n/).filter(Boolean)
const parseAll = (a: { parseLine(l: string): AgentEvent[] }, lines: string[]) => lines.flatMap((l) => a.parseLine(l))
const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).$client

describe('claude adapter (real captured output)', () => {
  const ev = parseAll(claudeAdapter, fixture('claude-real.jsonl'))
  it('extracts session, text and result and ignores plugin/hook noise', () => {
    expect(ev.map((e) => e.type)).toEqual(['session', 'text', 'result'])
    expect(ev[0]).toMatchObject({ type: 'session', externalId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(ev[1]).toEqual({ type: 'text', text: 'pong' })
    expect(ev[2]).toMatchObject({ type: 'result', ok: true, text: 'pong' })
    expect((ev[2] as { costUsd?: number }).costUsd).toBeGreaterThan(0)
  })
  it('never throws on garbage', () => {
    for (const l of ['', 'not json', '{', '[1,2]', '{"type":"assistant"}', '{"type":"assistant","message":{"content":"x"}}', 'null']) expect(() => claudeAdapter.parseLine(l)).not.toThrow()
  })
  it('maps tool use, tool results and permission denials', () => {
    const e = claudeAdapter.parseLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } }] } }))
    expect(e[0]).toEqual({ type: 'tool', id: 'a', name: 'Bash', input: '{"command":"ls"}' })
    expect(claudeAdapter.parseLine(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: 'out' }], is_error: true }] } }))[0]).toEqual({ type: 'tool_result', id: 'a', ok: false, output: 'out' })
    const r = claudeAdapter.parseLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', permission_denials: [{ tool_name: 'Bash' }] }))
    expect(r[0]).toMatchObject({ type: 'notice', level: 'warn' }); expect(r[1]).toMatchObject({ type: 'result', ok: true })
  })
  it('permission levels map to the verified flags', () => {
    const o = { model: undefined, approvedCommands: ['npm test', 'git status'], cwd: 'C:/p' }
    expect(claudeAdapter.headlessArgs({ ...o, permission: 'read-only' })).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan'])
    expect(claudeAdapter.headlessArgs({ ...o, permission: 'read-write' })).toContain('acceptEdits')
    const ex = claudeAdapter.headlessArgs({ ...o, permission: 'execute' })
    expect(ex).toEqual(expect.arrayContaining(['acceptEdits', '--allowedTools', 'Bash(npm test)', 'PowerShell(git status)']))
    expect(claudeAdapter.headlessArgs({ ...o, permission: 'full' })).toContain('--dangerously-skip-permissions')
    expect(claudeAdapter.headlessArgs({ ...o, permission: 'read-only', model: 'opus', resumeId: 'abc' })).toEqual(expect.arrayContaining(['--model', 'opus', '--resume', 'abc']))
  })
  it('the prompt is never part of the arguments', () => {
    for (const a of [claudeAdapter, geminiAdapter, codexAdapter]) {
      const args = a.headlessArgs({ permission: 'read-only', approvedCommands: [], cwd: 'C:/p' })
      expect(args.join(' ')).not.toMatch(/SECRET-PROMPT/)
    }
  })
})

describe('codex adapter (real captured error stream + documented success events)', () => {
  it('turns the real failure stream into a warning, an error and a failed result', () => {
    const ev = parseAll(codexAdapter, fixture('codex-real-error.jsonl'))
    expect(ev.map((e) => e.type)).toEqual(['session', 'notice', 'notice', 'result'])
    expect(ev[2]).toMatchObject({ level: 'error', text: expect.stringContaining('not supported') })
    expect(ev[3]).toMatchObject({ type: 'result', ok: false, text: expect.stringContaining('not supported') })
  })
  it('maps messages, commands, file changes and completion', () => {
    const L = (o: unknown) => JSON.stringify(o)
    expect(codexAdapter.parseLine(L({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'hi' } }))).toEqual([{ type: 'text', text: 'hi' }])
    expect(codexAdapter.parseLine(L({ type: 'item.started', item: { id: 'c', type: 'command_execution', command: 'ls' } }))).toEqual([{ type: 'tool', id: 'c', name: 'command', input: 'ls' }])
    expect(codexAdapter.parseLine(L({ type: 'item.completed', item: { id: 'c', type: 'command_execution', exit_code: 1, aggregated_output: 'x' } }))[0]).toMatchObject({ ok: false, output: 'x' })
    expect(codexAdapter.parseLine(L({ type: 'item.completed', item: { id: 'f', type: 'file_change', status: 'completed', changes: [{ kind: 'update', path: 'a.ts' }] } }))[0]).toMatchObject({ name: 'file_change', input: 'update a.ts' })
    expect(codexAdapter.parseLine(L({ type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 4 } }))[0]).toMatchObject({ ok: true, inputTokens: 3, outputTokens: 4 })
  })
  it('sandbox mapping, and full access uses the explicit bypass flag', () => {
    const o = { approvedCommands: [], cwd: 'C:/p' }
    expect(codexAdapter.headlessArgs({ ...o, permission: 'read-only' })).toEqual(['exec', '--json', '--skip-git-repo-check', '-C', 'C:/p', '--sandbox', 'read-only', '-'])
    expect(codexAdapter.headlessArgs({ ...o, permission: 'read-write' })).toContain('workspace-write')
    expect(codexAdapter.headlessArgs({ ...o, permission: 'full' })).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(codexAdapter.headlessArgs({ ...o, permission: 'read-write', resumeId: 'T1' })).toEqual(['exec', 'resume', 'T1', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-'])
  })
})

describe('gemini adapter (event shapes read from the CLI source; not run authenticated)', () => {
  it('maps init, assistant messages, tools, errors and results', () => {
    const L = (o: unknown) => JSON.stringify(o)
    expect(geminiAdapter.parseLine(L({ type: 'init', session_id: 's1', model: 'm' }))).toEqual([{ type: 'session', externalId: 's1', model: 'm' }])
    expect(geminiAdapter.parseLine(L({ type: 'message', role: 'user', content: 'hello' }))).toEqual([])
    expect(geminiAdapter.parseLine(L({ type: 'message', role: 'assistant', content: 'hi', delta: true }))).toEqual([{ type: 'text', text: 'hi' }])
    expect(geminiAdapter.parseLine(L({ type: 'tool_use', tool_name: 'read_file', tool_id: 't', parameters: { path: 'a' } }))[0]).toMatchObject({ name: 'read_file', input: '{"path":"a"}' })
    expect(geminiAdapter.parseLine(L({ type: 'tool_result', tool_id: 't', status: 'error', error: { message: 'nope' } }))[0]).toMatchObject({ ok: false, output: 'nope' })
    expect(geminiAdapter.parseLine(L({ type: 'error', severity: 'warning', message: 'w' }))[0]).toMatchObject({ level: 'warn' })
    expect(geminiAdapter.parseLine(L({ type: 'result', status: 'error', error: { message: 'bad auth' } }))[0]).toMatchObject({ ok: false, text: 'bad auth' })
    expect(geminiAdapter.parseLine(L({ type: 'result', status: 'success', stats: { input_tokens: 5 } }))[0]).toMatchObject({ ok: true, inputTokens: 5 })
  })
  it('approval modes', () => {
    const o = { approvedCommands: ['git status'], cwd: 'C:/p' }
    expect(geminiAdapter.headlessArgs({ ...o, permission: 'read-only' })).toEqual(['-p', ' ', '-o', 'stream-json', '--skip-trust', '--approval-mode', 'plan'])
    expect(geminiAdapter.headlessArgs({ ...o, permission: 'read-write' })).toContain('auto_edit')
    expect(geminiAdapter.headlessArgs({ ...o, permission: 'execute' })).toEqual(expect.arrayContaining(['--allowed-tools', 'run_shell_command(git status)']))
    expect(geminiAdapter.headlessArgs({ ...o, permission: 'full' })).toContain('yolo')
  })
})

describe('input validation and spawn helpers', () => {
  it('approved commands: plain words only, no shell syntax', () => {
    for (const ok of ['npm test', 'git status', 'npm run build:*', 'node scripts/x.js']) expect(validateApprovedCommand(ok)).toBe(true)
    for (const bad of ['', 'rm -rf /; x', 'a && b', 'a | b', 'echo $(x)', 'a > b', '"quoted"', 'a`b`', '(x)', 'a\nb', 'a  b', '-flag-first-ok?'.slice(0, 0)]) expect(validateApprovedCommand(bad)).toBe(false)
  })
  it('model names', () => {
    expect(validateModelName('claude-opus-5-5')).toBe(true); expect(validateModelName('gpt-5.1-codex')).toBe(true)
    for (const bad of ['', '--model', 'a b', 'x;y', '$(x)', '-m']) expect(validateModelName(bad)).toBe(false)
  })
  it('resolves npm .cmd shims to node + entry, with no shell involved', () => {
    const shim = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" %*'
    const t = resolveSpawnTarget('C:\\npm\\gemini.cmd', () => shim, () => 'C:\\node\\node.exe')
    expect(t.file).toBe('C:\\node\\node.exe')
    expect(t.prefixArgs).toEqual([join('C:\\npm', 'node_modules\\@google\\gemini-cli\\bundle\\gemini.js')])
    expect(resolveSpawnTarget('C:\\x\\claude.exe').prefixArgs).toEqual([])
    expect(() => resolveSpawnTarget('C:\\npm\\weird.cmd', () => 'echo hi', () => 'node')).toThrow(/unrecognised format/)
    expect(() => resolveSpawnTarget('C:\\npm\\gemini.cmd', () => shim, () => null)).toThrow(/Node.js was not found/)
    expect(() => resolveSpawnTarget('C:\\x\\run.ps1')).toThrow(/Unsupported/)
  })
  it('parses versions from each CLI banner', () => {
    expect(parseVersion('2.1.312 (Claude Code)')).toBe('2.1.312'); expect(parseVersion('codex-cli 0.167.0')).toBe('0.167.0'); expect(parseVersion('0.67.0\n')).toBe('0.67.0')
    expect(parseVersion('no digits')).toBeNull()
  })
  it('agent environment drops OmniDesk/Electron internals', () => {
    process.env['OMNIDESK_E2E'] = '1'; process.env['ELECTRON_RUN_AS_NODE'] = '1'
    const e = agentEnv()
    expect(e['OMNIDESK_E2E']).toBeUndefined(); expect(e['ELECTRON_RUN_AS_NODE']).toBeUndefined(); expect(e['NO_COLOR']).toBe('1')
    delete process.env['OMNIDESK_E2E']; delete process.env['ELECTRON_RUN_AS_NODE']
  })
  it('finds node on PATH', () => { expect(findOnPath('node').length).toBeGreaterThan(0) })
})

// ---------------------------------------------------------------- real process tests against the fake agent
describe('agent manager (real processes)', () => {
  let db: Db
  let pushes: AgentPush[]
  let projectDir: string
  let svc: ReturnType<typeof createAgents>
  let paths: Record<string, string>

  beforeEach(() => {
    db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
    pushes = []; paths = { 'claude-code': FAKE }
    projectDir = mkdtempSync(join(tmpdir(), 'omni-agent-'))
    raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','',?, '',0,1,1)").run(projectDir)
    svc = createAgents({
      db, audit: createAudit(db), adapters: [claudeAdapter, geminiAdapter, codexAdapter],
      getPaths: () => paths, setPaths: (p) => { paths = p }, agentHome: join(projectDir, '.agent-home'), push: (p) => pushes.push(p)
    })
  })

  const plan = (task: string, over: Record<string, unknown> = {}) => svc.prepare({ agent: 'claude-code', mode: 'headless', projectId: 'p', task, permission: 'read-only', ...over } as never)
  const run = async (task: string, over: Record<string, unknown> = {}) => { const p = await plan(task, over); const { sessionId } = await svc.start(p.planId, true, over['phrase'] as string | undefined); await waitEnd(sessionId); return svc.get(sessionId) }
  const waitEnd = async (id: string) => { for (let i = 0; i < 400 && svc.isRunning(id); i++) await new Promise((r) => setTimeout(r, 25)); if (svc.isRunning(id)) throw new Error('still running') }

  it('detects an executable, runs it, streams events and records a completed session', async () => {
    const det = await svc.detect('claude-code', true)
    expect(det).toMatchObject({ installed: true, version: '9.9.9', source: 'configured' })
    const g = await run('ECHO hello TOOL')
    expect(g.session).toMatchObject({ status: 'completed', agent: 'claude-code', externalId: 'fake-session-1', exitCode: 0, resultText: 'done', costUsd: 0.01, inputTokens: 7, outputTokens: 3 })
    expect(g.events.map((e) => e.event.type)).toEqual(['session', 'text', 'text', 'tool', 'tool_result', 'result'])
    expect(g.events[1].event).toMatchObject({ type: 'text', text: 'echo: ECHO hello TOOL' })
    expect(pushes.some((p) => p.kind === 'status' && p.status === 'completed')).toBe(true)
    expect(pushes.filter((p) => p.kind === 'event').length).toBe(6)
  })

  it('runs in the project folder, and the prompt travels on stdin so hostile text stays inert', async () => {
    const hostile = 'ECHO & calc.exe && "quoted" %PATH% $(whoami) `x` ; rm -rf / | type nul > hacked.txt'
    const g = await run(hostile)
    expect(g.events[1].event).toMatchObject({ type: 'text', text: 'echo: ' + hostile })
    const cwd = (g.events[2].event as { text: string }).text.replace('cwd=', '')
    expect(cwd.toLowerCase()).toBe(projectDir.toLowerCase().replace(/\//g, '\\'))
    expect(existsSync(join(projectDir, 'hacked.txt'))).toBe(false)
  })

  it('passes the permission-level flags to the process', async () => {
    const args = async (level: string, extra: Record<string, unknown> = {}) => {
      const g = await run('ARGS', { permission: level, ...extra })
      return JSON.parse((g.events.find((e) => e.event.type === 'text')!.event as { text: string }).text.replace('ARGS=', '')) as string[]
    }
    expect(await args('read-only')).toEqual(expect.arrayContaining(['--permission-mode', 'plan']))
    expect(await args('read-write')).toEqual(expect.arrayContaining(['acceptEdits']))
    expect(await args('execute', { approvedCommands: ['npm test'] })).toEqual(expect.arrayContaining(['--allowedTools', 'Bash(npm test)']))
    expect(await args('full', { phrase: 'FULL ACCESS' })).toContain('--dangerously-skip-permissions')
  })

  it('consent: plans describe the run, are single-use, and full access needs the typed phrase', async () => {
    const p = await plan('ECHO x', { permission: 'execute', approvedCommands: ['npm test'] })
    expect(p.command).toContain('claude -p'); expect(p.command).toContain('prompt (6 chars) is sent on stdin'); expect(p.command).not.toContain('ECHO x')
    expect(p.capabilities.join(' ')).toContain('npm test'); expect(p.disclosure).toContain('Anthropic'); expect(p.requiresPhrase).toBe(false)
    await expect(svc.start(p.planId, false)).rejects.toThrow(/Not confirmed/)
    const { sessionId } = await svc.start(p.planId, true); await waitEnd(sessionId)
    await expect(svc.start(p.planId, true)).rejects.toThrow(/expired/) // single use

    const f = await plan('ECHO x', { permission: 'full' })
    expect(f.requiresPhrase).toBe(true); expect(f.warnings.join(' ')).toMatch(/Full access/)
    await expect(svc.start(f.planId, true)).rejects.toThrow(/FULL ACCESS/)
    await expect(svc.start(f.planId, true, 'full access')).rejects.toThrow(/FULL ACCESS/)
    expect((await svc.start(f.planId, true, 'FULL ACCESS')).sessionId).toBeTruthy()
  })

  it('rejects bad input before anything runs', async () => {
    await expect(plan('')).rejects.toThrow(/Describe the task/)
    await expect(plan('x', { projectId: null })).rejects.toThrow(/Choose a project/)
    await expect(plan('x', { model: '--evil' })).rejects.toThrow(/Model name/)
    await expect(plan('x', { permission: 'execute', approvedCommands: ['a && b'] })).rejects.toThrow(/not an allowed command/)
    paths['gemini-cli'] = 'C:\\definitely\\missing\\gemini.exe' // independent of what is installed on this machine
    await expect(plan('x', { agent: 'gemini-cli' })).rejects.toThrow(/not installed|not found|does not exist/i)
    await expect(plan('x', { projectId: 'nope' })).rejects.toThrow(/Project not found/)
  })

  it('failure paths: crash with stderr, error result, noise and denied tools', async () => {
    const crash = await run('FAILHARD')
    expect(crash.session).toMatchObject({ status: 'failed', exitCode: 3 }); expect(crash.session.error).toContain('boom: something broke')
    const bad = await run('RESULTERR')
    expect(bad.session).toMatchObject({ status: 'failed' }); expect(bad.session.error).toContain('it went wrong')
    const noisy = await run('NOISE')
    expect(noisy.events.some((e) => e.event.type === 'notice' && (e.event as { text: string }).text === 'this is not json')).toBe(true)
    expect(noisy.session.status).toBe('completed')
    const denied = await run('DENIED')
    expect(denied.events.find((e) => e.event.type === 'notice')?.event).toMatchObject({ level: 'warn', text: expect.stringContaining('2 tool call(s) were blocked') })
  })

  it('cancel stops the agent AND everything it started', async () => {
    const p = await plan('CHILD'); const { sessionId } = await svc.start(p.planId, true)
    let childPid = 0
    for (let i = 0; i < 200 && !childPid; i++) { await new Promise((r) => setTimeout(r, 25)); const m = /CHILDPID=(\d+)/.exec(JSON.stringify(svc.get(sessionId).events)); if (m) childPid = Number(m[1]) }
    expect(childPid).toBeGreaterThan(0)
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    expect(alive(childPid)).toBe(true)
    svc.cancel(sessionId); await waitEnd(sessionId)
    expect(svc.get(sessionId).session.status).toBe('cancelled')
    for (let i = 0; i < 40 && alive(childPid); i++) await new Promise((r) => setTimeout(r, 50))
    expect(alive(childPid)).toBe(false)
  })

  it('detects files an agent changed in a git repo, and warns about concurrent writers', async () => {
    execFileSync('git', ['init', '-q', projectDir]); writeFileSync(join(projectDir, 'pre.txt'), 'x')
    const ro = await run('ECHO x'); expect(ro.session.changes).toEqual([])
    const w = await run('WRITE', { permission: 'read-write' })
    expect(w.session.changes.join(' ')).toContain('agent-output.txt'); expect(w.session.changes.join(' ')).not.toContain('pre.txt')
    const first = await plan('SLEEP', { permission: 'read-write' }); const s1 = await svc.start(first.planId, true)
    const second = await plan('ECHO', { permission: 'read-write' })
    expect(second.warnings.join(' ')).toMatch(/already running in this folder/)
    svc.cancel(s1.sessionId); await waitEnd(s1.sessionId)
  })

  it('warns when the folder is not a git repo and write access is requested', async () => {
    expect((await plan('x', { permission: 'read-write' })).warnings.join(' ')).toMatch(/not a git repository/)
  })

  it('continues a session via the CLI\'s own session id, only in the same project', async () => {
    const first = await run('ECHO one')
    const p = await plan('ECHO two', { resumeSessionId: first.session.id })
    expect(p.command).toContain('--resume fake-session-1')
    await expect(plan('x', { agent: 'claude-code', resumeSessionId: 'missing' })).rejects.toThrow(/Session not found/)
    await expect(svc.prepare({ agent: 'codex', mode: 'headless', projectId: 'p', task: 'x', permission: 'read-only', resumeSessionId: first.session.id })).rejects.toThrow()
  })

  it('history: list, delete, and interrupted sessions are closed out on startup', async () => {
    const g = await run('ECHO x')
    expect(svc.list().map((s) => s.id)).toContain(g.session.id)
    svc.delete(g.session.id); expect(svc.list()).toHaveLength(0)
    raw(db).prepare("insert into agent_sessions (id,agent,mode,cwd,permission,status,started_at) values ('z','claude-code','headless','c','read-only','running',1)").run()
    svc.recoverInterrupted()
    expect(svc.get('z').session).toMatchObject({ status: 'failed', error: expect.stringContaining('closed') })
  })

  it('setPath validates and can be cleared', async () => {
    await expect(svc.setPath('codex', 'relative.exe')).rejects.toThrow(/absolute/)
    await expect(svc.setPath('codex', 'C:\\nope\\missing.exe')).rejects.toThrow(/does not exist/)
    const txt = join(projectDir, 'x.txt'); writeFileSync(txt, 'x')
    await expect(svc.setPath('codex', txt)).rejects.toThrow(/Choose an/)
    expect((await svc.setPath('claude-code', null)).source).not.toBe('configured')
    mkdirSync(join(projectDir, 'd'))
  })
})
