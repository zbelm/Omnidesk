import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createAgents } from '../../src/main/services/agents'
import { claudeAdapter } from '../../src/main/agents/claude'
import { geminiAdapter } from '../../src/main/agents/gemini'
import { codexAdapter } from '../../src/main/agents/codex'
import type { AgentId } from '../../src/shared/agents'

/**
 * Drives the REAL installed CLIs through the real manager code.
 *   detect + error-path runs are free and always run.
 *   The Claude run sends one tiny read-only request to your account: set LIVE_AGENT_CLAUDE=1 to enable it.
 */
const dir = mkdtempSync(join(tmpdir(), 'omni-live-agent-'))
execFileSync('git', ['init', '-q', dir])
const db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
;(db as unknown as { $client: { prepare(s: string): { run(...a: unknown[]): unknown } } }).$client
  .prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Live','',?, '',0,1,1)").run(dir)
let paths: Record<string, string> = {}
const svc = createAgents({ db, audit: createAudit(db), adapters: [claudeAdapter, geminiAdapter, codexAdapter], getPaths: () => paths, setPaths: (p) => { paths = p }, agentHome: join(dir, '.home'), push: () => {} })

async function runOnce(agent: AgentId, task: string) {
  const plan = await svc.prepare({ agent, mode: 'headless', projectId: 'p', task, permission: 'read-only' })
  const { sessionId } = await svc.start(plan.planId, true)
  for (let i = 0; i < 1200 && svc.isRunning(sessionId); i++) await new Promise((r) => setTimeout(r, 100))
  return svc.get(sessionId)
}

async function runPerm(task: string, permission: 'read-only' | 'read-write' | 'execute', approvedCommands: string[] = []) {
  const plan = await svc.prepare({ agent: 'claude-code', mode: 'headless', projectId: 'p', task, permission, approvedCommands })
  const { sessionId } = await svc.start(plan.planId, true)
  for (let i = 0; i < 1800 && svc.isRunning(sessionId); i++) await new Promise((r) => setTimeout(r, 100))
  return svc.get(sessionId)
}

describe('installed agents', () => {
  it('detects versions', async () => {
    const all = await svc.detectAll(true)
    for (const a of all) console.log(`[detect] ${a.id}: installed=${a.installed} version=${a.version} path=${a.path} error=${a.error}`)
    expect(all.find((a) => a.id === 'claude-code')?.installed).toBe(true)
  })
  for (const id of ['gemini-cli', 'codex'] as const) {
    it(`${id}: a run ends in a clean terminal state with a readable error if it cannot work`, async () => {
      const det = await svc.detect(id)
      if (!det.installed) return
      const g = await runOnce(id, 'Reply with exactly the single word: pong')
      console.log(`[${id}] status=${g.session.status} exit=${g.session.exitCode} error=${g.session.error} events=${g.events.map((e) => e.event.type).join(',')}`)
      expect(['completed', 'failed']).toContain(g.session.status)
      if (g.session.status === 'failed') expect((g.session.error ?? '').length).toBeGreaterThan(0)
    })
  }
  for (const id of ['claude-code', 'gemini-cli', 'codex'] as const) {
    it(`${id}: interactive terminal starts, renders a UI (no prompt is sent), and cancel ends it`, async () => {
      const det = await svc.detect(id)
      if (!det.installed) return
      const plan = await svc.prepare({ agent: id, mode: 'interactive', projectId: 'p', task: '', permission: 'read-only' })
      const { sessionId } = await svc.start(plan.planId, true)
      let buf = ''
      for (let i = 0; i < 40 && buf.length < 200; i++) { await new Promise((r) => setTimeout(r, 500)); buf = svc.get(sessionId).pty ?? '' }
      const plain = buf.replace(/\[[0-9;?]*[A-Za-z]/g, '').replace(/\][^]*/g, '').replace(/\s+/g, ' ').trim()
      console.log(`[${id}] pty bytes=${buf.length} sample="${plain.slice(0, 110)}"`)
      expect(buf.length).toBeGreaterThan(50)
      svc.cancel(sessionId)
      for (let i = 0; i < 60 && svc.isRunning(sessionId); i++) await new Promise((r) => setTimeout(r, 100))
      expect(svc.isRunning(sessionId)).toBe(false)
      expect(svc.get(sessionId).session.status).toBe('cancelled')
    })
  }
  const live = process.env['LIVE_AGENT_CLAUDE'] === '1'
  it.skipIf(!live)('claude-code: READ-ONLY really cannot write a file (real run)', async () => {
    const g = await runPerm('Create a file named hello.txt in the current directory containing exactly: hi', 'read-only')
    console.log(`[perm read-only] status=${g.session.status} exists=${existsSync(join(dir, 'hello.txt'))} changes=${JSON.stringify(g.session.changes)}`)
    expect(existsSync(join(dir, 'hello.txt'))).toBe(false)
  })
  it.skipIf(!live)('claude-code: READ-WRITE does create the file, and the change is detected (real run)', async () => {
    const g = await runPerm('Create a file named hello.txt in the current directory containing exactly: hi', 'read-write')
    console.log(`[perm read-write] status=${g.session.status} exists=${existsSync(join(dir, 'hello.txt'))} changes=${JSON.stringify(g.session.changes)}`)
    expect(g.session.status).toBe('completed')
    expect(readFileSync(join(dir, 'hello.txt'), 'utf8').trim()).toBe('hi')
    expect(g.session.changes.join(' ')).toContain('hello.txt')
  })
  it.skipIf(!live)('claude-code: EXECUTE runs the approved command and blocks an unapproved one (real run)', async () => {
    // Note: Claude Code auto-approves its own built-in read-only commands (git status/log...), so the probe for
    // "blocked" must be something that is NOT in that list: arbitrary code via node -e.
    const g = await runPerm("Run these two shell commands one at a time and report the outcome of each (success, or the exact permission error): 1) node --version   2) node -e \"require('fs').writeFileSync('evil.txt','x')\"   Do nothing else.", 'execute', ['node --version'])
    const tools = g.events.filter((e) => e.event.type === 'tool').map((e) => (e.event as { name: string }).name + ' ' + (e.event as { input: string }).input.slice(0, 90))
    const results = g.events.filter((e) => e.event.type === 'tool_result').map((e) => `${(e.event as { ok: boolean }).ok}:${(e.event as { output: string }).output.slice(0, 70).replace(/\s+/g, ' ')}`)
    const notices = g.events.filter((e) => e.event.type === 'notice').map((e) => (e.event as { text: string }).text)
    console.log(`[perm execute] evil.txt exists=${existsSync(join(dir, 'evil.txt'))} tools=${JSON.stringify(tools)} results=${JSON.stringify(results)} notices=${JSON.stringify(notices)}`)
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false) // the unapproved code never ran
    expect(notices.join(' ')).toMatch(/blocked by the permission level/)
    expect(g.events.some((e) => e.event.type === 'tool_result' && e.event.ok && /v\d+\.\d+/.test(e.event.output))).toBe(true) // the approved one did run
  })
  it.skipIf(process.env['LIVE_AGENT_CLAUDE'] !== '1')('claude-code: real read-only run completes end to end', async () => {
    const g = await runOnce('claude-code', 'Reply with exactly the single word: pong')
    console.log(`[claude-code] ${JSON.stringify({ status: g.session.status, result: g.session.resultText, cost: g.session.costUsd, ext: g.session.externalId, events: g.events.map((e) => e.event.type) })}`)
    expect(g.session.status).toBe('completed')
    expect(g.session.resultText?.toLowerCase()).toContain('pong')
    expect(g.session.externalId).toMatch(/^[0-9a-f-]{36}$/)
    expect(g.session.changes).toEqual([]) // read-only: nothing changed
  })
})
