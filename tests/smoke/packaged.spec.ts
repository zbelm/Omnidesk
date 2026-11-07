import { test, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Smoke test of the PACKAGED app: the real OmniDesk.exe (hardened fuses, asar, no test seams).
 * Playwright's Electron driver needs the Node inspector, which the release build deliberately disables, and Playwright's
 * generic CDP attach stalls on Electron, so this talks to the renderer over Chromium's debugging port with a tiny CDP client.
 *   OMNIDESK_EXE=<path to OmniDesk.exe> npm run smoke
 */
const EXE = process.env['OMNIDESK_EXE'] ?? resolve(__dirname, '../../release/win-unpacked/OmniDesk.exe')
const FAKE_AGENT = resolve(__dirname, '../fixtures/fake-agent.cjs')
const userData = process.env["OMNIDESK_SMOKE_DATA"] ?? mkdtempSync(join(tmpdir(), "omni-smoke-"))
const proj = mkdtempSync(join(tmpdir(), 'omni-smoke-proj-'))
let port = 9533
let child: ChildProcess | null = null
let startupMs = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------ minimal CDP client (renderer page only)
let ws: WebSocket | null = null
let nextId = 1
const waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>()
function send(method: string, params: object = {}): Promise<any> {
  const id = nextId++
  return new Promise((res, rej) => { waiting.set(id, { res, rej }); ws!.send(JSON.stringify({ id, method, params })) })
}
const exprOf = (fn: Function, arg: unknown) => `(${fn.toString()})(${JSON.stringify(arg ?? null)})`
/** Runs fn in the renderer (like Playwright's page.evaluate). Promises are awaited; errors are thrown here. */
async function ev<T = any, A = undefined>(fn: (a: A) => T | Promise<T>, arg?: A, contextId?: number): Promise<Awaited<T>> {
  const r = await send('Runtime.evaluate', { expression: exprOf(fn, arg), awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: false, ...(contextId ? { contextId } : {}) })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const poll = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> => {
  const t0 = Date.now(); let v = await read()
  while (!ok(v) && Date.now() - t0 < ms) { await sleep(150); v = await read() }
  return v
}
/** Evaluates inside the out-of-process sandboxed iframe whose URL starts with the prefix (it is its own CDP target). */
async function frameEv<T>(prefix: string, fn: () => T): Promise<T | undefined> {
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]
  const t = list.find((x) => x.type === 'iframe' && x.url.startsWith(prefix))
  if (!t) return undefined
  const sock = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => { sock.onopen = () => res(); sock.onerror = () => rej(new Error('CDP connection to the frame failed')) })
  const reply = await new Promise<any>((res) => {
    sock.onmessage = (m) => { const d = JSON.parse(String(m.data)); if (d.id === 1) res(d) }
    sock.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: exprOf(fn, undefined), returnByValue: true, allowUnsafeEvalBlockedByCSP: false } }))
  })
  sock.close()
  return reply.result?.result?.value as T
}
const omni = (channel: string, input?: unknown): Promise<any> =>
  ev(async (a: { c: string; i: unknown }) => window.omni.invoke(a.c as never, a.i as never), { c: channel, i: input })

async function launch(): Promise<void> {
  port += 1
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('OMNIDESK_') || k === 'ELECTRON_RUN_AS_NODE') delete env[k]   // nothing that enables test seams
  const t0 = Date.now()
  child = spawn(EXE, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' })
  let wsUrl = ''
  for (let i = 0; i < 200 && !wsUrl; i++) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]
      wsUrl = list.find((t) => t.type === 'page' && t.url.startsWith('omni-app:'))?.webSocketDebuggerUrl ?? ''
    } catch { /* not up yet */ }
    if (!wsUrl) await sleep(150)
  }
  expect(wsUrl, 'the app window never appeared').not.toBe('')
  ws = new WebSocket(wsUrl)
  await new Promise<void>((res, rej) => { ws!.onopen = () => res(); ws!.onerror = () => rej(new Error('CDP connection failed')) })
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: { message: string } }
    if (d.id && waiting.has(d.id)) { const w = waiting.get(d.id)!; waiting.delete(d.id); d.error ? w.rej(new Error(d.error.message)) : w.res(d.result) }
  }
  await send('Runtime.enable'); await send('Page.enable')
  await poll(() => ev(() => !!document.querySelector('aside')), Boolean, 30_000)
  startupMs = Date.now() - t0
}
async function quit(): Promise<void> {
  try { ws?.close() } catch { /* already closed */ }
  ws = null
  const c = child; child = null
  if (c?.pid) await new Promise<void>((res) => { spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' }).once('exit', () => setTimeout(res, 2500)) })
}

test.beforeAll(async () => {
  expect(existsSync(EXE), `OmniDesk.exe not found at ${EXE}`).toBe(true)
  await launch()
})
test.afterAll(async () => { await quit() })

test('starts, shows the app shell, and reports what it is', async () => {
  console.log(`startup (process start → shell visible): ${startupMs} ms`)
  expect(startupMs).toBeLessThan(20_000)
  const info = await omni('app:info')
  expect(info.version).toBe('0.1.0'); expect(info.platform).toBe('win32'); expect(info.userData.toLowerCase()).toBe(userData.toLowerCase())
  expect(await ev(() => [...document.querySelectorAll('aside button')].map((b) => b.textContent?.trim()))).toEqual(expect.arrayContaining(['Model comparison', 'AI workspace', 'Agents', 'Workflows']))
  expect(await ev(() => document.title)).toBe('OmniDesk')
})

test('renderer is isolated and the baked-in CSP blocks inline script and eval', async () => {
  const r = await ev(async () => {
    const violations: string[] = []
    document.addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective))
    ;(window as unknown as { injected?: boolean }).injected = false
    const s = document.createElement('script'); s.textContent = 'window.injected = true'; document.head.appendChild(s)
    let evalError = ''
    try { eval('1+1') /* intentional: this test proves the CSP refuses eval */ } catch (e) { evalError = (e as Error).name }
    await new Promise((res) => setTimeout(res, 150))
    return {
      bridge: Object.keys(window.omni).sort(), require: typeof (window as never as { require?: unknown }).require, process: typeof (window as never as { process?: unknown }).process,
      cspMeta: !!document.querySelector('meta[http-equiv="Content-Security-Policy"]'), injected: (window as unknown as { injected: boolean }).injected, violations, evalError
    }
  })
  expect(r.bridge).toEqual(['invoke', 'onAgentEvent', 'onChatEvent', 'onCompareEvent', 'onFilesEvent', 'onNativeEvent', 'onWorkflowEvent'])
  expect(r.require).toBe('undefined'); expect(r.process).toBe('undefined')
  expect(r.cspMeta).toBe(true); expect(r.injected).toBe(false); expect(r.violations.some((v) => v.startsWith('script-src'))).toBe(true); expect(r.evalError).toBe('EvalError')
  await expect(omni('nope')).rejects.toThrow(/Unknown channel/)
})

test('database, migrations and encrypted key storage work in the packaged build', async () => {
  expect((await omni('secrets:status')).encryptionAvailable).toBe(true)                  // Windows DPAPI via safeStorage
  const created = await omni('projects:create', { name: 'Smoke', directory: proj, instructions: 'be nice' })
  expect(created.name).toBe('Smoke')
  await omni('secrets:set', { provider: 'openai', value: 'sk-smoke-not-real' })
  const list = await omni('providers:list')
  expect(list.find((p: { id: string }) => p.id === 'openai').configured).toBe(true)
  expect(JSON.stringify(list)).not.toContain('sk-smoke-not-real')
  // tables from the latest migrations exist and are queryable
  expect(await omni('compare:list')).toEqual([])
  expect(await omni('chat:list')).toEqual([])
  expect(Array.isArray(await omni('assistants:list'))).toBe(true)
})

test('native PTY module loads: an interactive agent terminal runs and echoes', async () => {
  await omni('agents:setPath', { agent: 'claude-code', path: FAKE_AGENT })
  const det = await omni('agents:detect', { force: true })
  expect(det.find((d: { id: string }) => d.id === 'claude-code').installed).toBe(true)  // runs it with the system Node from PATH, as designed
  const plan = await omni('agents:prepare', { agent: 'claude-code', mode: 'interactive', projectId: null, task: '', permission: 'read-only' })
  const { sessionId } = await omni('agents:start', { planId: plan.planId, confirmed: true })
  await omni('agents:input', { sessionId, data: 'hello packaged\r' })
  const got = await poll(async () => (await omni('agents:get', { id: sessionId })).pty ?? '', (s) => s.includes('you said: hello packaged'))
  expect(got).toContain('you said: hello packaged')
  await omni('agents:input', { sessionId, data: 'exit\r' })
  const end = await poll(async () => (await omni('agents:get', { id: sessionId })).session.status, (s) => s !== 'running')
  expect(end).toBe('completed')
})

test('files are guarded, and an HTML preview is served sandboxed (no network) from the custom protocol', async () => {
  const p = (await omni('projects:list')).find((x: { name: string }) => x.name === 'Smoke')
  writeFileSync(join(proj, 'index.html'), '<!doctype html><title>t</title><body><p id="x">hello preview</p><script>fetch("https://example.com").then(()=>document.title="net-ok").catch(()=>document.title="net-blocked")</script></body>')
  await omni('files:write', { projectId: p.id, path: 'notes.txt', content: 'abc' })
  expect((await omni('files:read', { projectId: p.id, path: 'notes.txt' })).text).toBe('abc')
  await expect(omni('files:read', { projectId: p.id, path: '../outside.txt' })).rejects.toThrow()
  await expect(omni('files:read', { projectId: p.id, path: '.git/config' })).rejects.toThrow()
  const { url } = await omni('files:previewUrl', { projectId: p.id, path: 'index.html' })
  expect(url).toMatch(/^omni-preview:\/\//)
  await ev((u: string) => { const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.src = u; document.body.appendChild(f) }, url)
  const text = await poll(async () => (await frameEv('omni-preview:', () => document.getElementById('x')?.textContent)) ?? '', (s) => s === 'hello preview')
  expect(text).toBe('hello preview')
  const title = await poll(async () => (await frameEv('omni-preview:', () => document.title)) ?? '', (s) => s === 'net-blocked' || s === 'net-ok')
  expect(title).toBe('net-blocked')
})

test('provider views are listed and agents are detected', async () => {
  expect((await omni('native:list')).map((n: { id: string }) => n.id).sort()).toEqual(['chatgpt', 'claude', 'gemini'])
  expect((await omni('agents:detect')).length).toBe(3)
})

test('data survives a restart of the packaged app', async () => {
  await quit(); await launch()
  console.log(`restart startup: ${startupMs} ms`)
  expect((await omni('projects:list')).map((x: { name: string }) => x.name)).toContain('Smoke')
  expect((await omni('providers:list')).find((p: { id: string }) => p.id === 'openai').configured).toBe(true)   // the key still decrypts
  expect((await omni('audit:list', { limit: 50 })).some((a: { action: string }) => a.action === 'project.create')).toBe(true)
  // the diagnostic log was written by the packaged build, and names the build
  expect(readFileSync(join(userData, 'logs', 'omnidesk.log'), 'utf8')).toContain('INFO [app] started v0.1.0 (packaged, electron ')
  // a picture of the real window, for a human to look at
  mkdirSync(resolve(__dirname, '../../test-results'), { recursive: true })
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(resolve(__dirname, '../../test-results/smoke-packaged.png'), Buffer.from(shot.data, 'base64'))
})
