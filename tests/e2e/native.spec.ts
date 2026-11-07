import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

// A local stand-in server plays claude.ai / chatgpt.com / gemini.google.com. The real sites are covered by the manual live smoke run.
let app: ElectronApplication
let page: Page
let server: Server
let base = ''
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-native-'))

const PAGE = (name: string) => `<!doctype html><title>Stand-in ${name}</title><body><h1>${name}</h1>
<a id="ext" href="https://example.com/out">external</a>
<a id="popup" target="_blank" href="https://example.com/popup">popup</a>
<a id="redir" href="/redirect">redirect</a>
<a id="file" href="file:///C:/Windows/win.ini">file</a>
<a id="next" href="/${name.toLowerCase()}/page2">next</a></body>`

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/redirect') { res.writeHead(302, { Location: 'https://example.org/redirected' }); return res.end() }
    const m = /^\/(claude|chatgpt|gemini)/.exec(url)
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(PAGE(m ? m[1][0].toUpperCase() + m[1].slice(1) : 'Other'))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const urls = { claude: `${base}/claude`, gemini: `${base}/gemini`, chatgpt: 'http://127.0.0.1:1/chatgpt' } // chatgpt: nothing listening -> error state
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(),
    env: { ...process.env, OMNIDESK_E2E: '1', OMNIDESK_E2E_NATIVE_URLS: JSON.stringify(urls) }
  })
  page = await app.firstWindow()
  await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close(); server.close() })

type V = { url: string; title: string; visible: boolean; bounds: { x: number; y: number; width: number; height: number }; partition: string }
const views = (): Promise<V[]> => app.evaluate(({ BrowserWindow, session }) => {
  const win = BrowserWindow.getAllWindows()[0]
  const parts = ['claude', 'chatgpt', 'gemini'].map((p) => [p, session.fromPartition(`persist:omnidesk-${p}`)] as const)
  return win.contentView.children.filter((v) => 'webContents' in v).map((v) => {
    const wc = (v as unknown as { webContents: Electron.WebContents; getVisible(): boolean; getBounds(): Electron.Rectangle })
    return { url: wc.webContents.getURL(), title: wc.webContents.getTitle(), visible: wc.getVisible(), bounds: wc.getBounds(), partition: parts.find(([, s]) => s === wc.webContents.session)?.[0] ?? '?' }
  })
})
const inView = (platform: string, js: string) => app.evaluate(({ BrowserWindow, session }, a) => {
  const win = BrowserWindow.getAllWindows()[0]
  const ses = session.fromPartition(`persist:omnidesk-${a.platform}`)
  const v = win.contentView.children.find((c) => 'webContents' in c && (c as unknown as { webContents: Electron.WebContents }).webContents.session === ses) as unknown as { webContents: Electron.WebContents }
  return v.webContents.executeJavaScript(a.js, true) // true = run with a user gesture, like a real click
}, { platform, js })
const record = () => app.evaluate(() => (globalThis as unknown as { __omni: { externalOpens: string[]; permissionPrompts: string[] } }).__omni)
const tab = (name: string) => page.getByRole('tab', { name })

test('opens the Claude view inside the window, aligned with its host area', async () => {
  await page.getByRole('button', { name: 'Native platforms' }).click()
  await expect(tab('Claude')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(async () => (await views()).find((v) => v.partition === 'claude')?.title).toBe('Stand-in Claude')
  const v = (await views()).find((x) => x.partition === 'claude')!
  expect(v.visible).toBe(true)
  const host = await page.getByTestId('native-host').boundingBox()
  expect(Math.abs(v.bounds.x - host!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(v.bounds.y - host!.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(v.bounds.width - host!.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(v.bounds.height - host!.height)).toBeLessThanOrEqual(1)
  await expect(page.getByLabel('Current address')).toContainText('/claude')
})

test('provider pages have no bridge to OmniDesk (no preload, no Node)', async () => {
  const r = await inView('claude', `({ omni: typeof window.omni, req: typeof require, proc: typeof process })`)
  expect(r).toEqual({ omni: 'undefined', req: 'undefined', proc: 'undefined' })
})

test('each provider has its own isolated storage, and views stay alive when hidden', async () => {
  await inView('claude', `localStorage.setItem('who', 'claude'); document.cookie = 'c=claude'`)
  await tab('Gemini').click()
  await expect.poll(async () => (await views()).find((v) => v.partition === 'gemini')?.title).toBe('Stand-in Gemini')
  // same origin (127.0.0.1:port), different partition -> must not see Claude's data
  expect(await inView('gemini', `localStorage.getItem('who')`)).toBeNull()
  expect(await inView('gemini', `document.cookie`)).toBe('')
  await inView('gemini', `localStorage.setItem('who', 'gemini')`)
  const vs = await views()
  expect(vs.find((v) => v.partition === 'gemini')!.visible).toBe(true)
  expect(vs.find((v) => v.partition === 'claude')!.visible).toBe(false)
  await tab('Claude').click()
  await expect.poll(async () => (await views()).find((v) => v.partition === 'claude')?.visible).toBe(true)
  expect(await inView('claude', `localStorage.getItem('who')`)).toBe('claude')
})

test('navigation allowlist: external links, popups, redirects and file: URLs never load in the view', async () => {
  const before = (await record()).externalOpens.length
  await inView('claude', `document.querySelector('#ext').click()`)
  await inView('claude', `document.querySelector('#popup').click()`)
  await inView('claude', `document.querySelector('#redir').click()`)
  await inView('claude', `document.querySelector('#file').click()`)
  await expect.poll(async () => (await record()).externalOpens.length).toBeGreaterThanOrEqual(before + 3)
  const opens = (await record()).externalOpens.slice(before)
  expect(opens).toEqual(expect.arrayContaining(['https://example.com/out', 'https://example.com/popup', 'https://example.org/redirected']))
  expect(opens.some((u) => u.startsWith('file:'))).toBe(false)
  const v = (await views()).find((x) => x.partition === 'claude')!
  expect(v.url).toBe(`${base}/claude`) // never left the provider
  expect((await views()).every((x) => x.partition !== '?')).toBe(true) // popups never spawned an extra view or window
})

test('toolbar: in-site navigation, back, forward, home, reload', async () => {
  await inView('claude', `document.querySelector('#next').click()`)
  await expect(page.getByLabel('Current address')).toContainText('/claude/page2')
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByLabel('Current address')).not.toContainText('page2')
  await page.getByRole('button', { name: 'Forward' }).click()
  await expect(page.getByLabel('Current address')).toContainText('/claude/page2')
  await page.getByRole('button', { name: 'Claude home' }).click()
  await expect(page.getByLabel('Current address')).not.toContainText('page2')
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect.poll(async () => (await views()).find((v) => v.partition === 'claude')?.title).toBe('Stand-in Claude')
})

test('sensitive permissions are denied by default and never silently granted', async () => {
  const clip = await inView('claude', `navigator.clipboard.readText().then(() => 'granted', (e) => e.name)`)
  expect(clip).toBe('NotAllowedError')
  const notif = await inView('claude', `Notification.requestPermission()`)
  expect(notif).toBe('denied')
  const geo = await inView('claude', `new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('granted'), (e) => r(e.code)))`)
  expect(geo).toBe(1) // PERMISSION_DENIED
  const r = await record()
  expect(r.permissionPrompts).toEqual(expect.arrayContaining(['claude:clipboard-read']))
})

test('"Open in your browser" hands the current page to the OS browser', async () => {
  const before = (await record()).externalOpens.length
  await page.getByRole('button', { name: 'Open in your browser' }).click()
  await expect.poll(async () => (await record()).externalOpens.length).toBe(before + 1)
  expect((await record()).externalOpens.at(-1)).toContain('/claude')
})

test('a provider that cannot load shows an error with Retry and a browser fallback', async () => {
  await tab('ChatGPT').click()
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load ChatGPT" })
  await expect(alert).toBeVisible()
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(alert.getByRole('button', { name: 'Open in browser' })).toBeVisible()
  await page.screenshot({ path: 'test-results/native-error.png' })
})

test('leaving the workspace hides every provider view', async () => {
  await page.getByRole('button', { name: 'Projects' }).click()
  await expect.poll(async () => (await views()).every((v) => !v.visible)).toBe(true)
  await page.getByRole('button', { name: 'Native platforms' }).click()
  await expect.poll(async () => (await views()).some((v) => v.visible)).toBe(true)
})

test('Settings: sign out & clear wipes only that provider and is audited', async () => {
  await inView('gemini', `localStorage.setItem('who', 'gemini')`)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Native platforms' }).last().click() // the settings tab (the sidebar item comes first in the DOM)
  await expect(page.locator('[data-native="claude"]')).toContainText('persist:omnidesk-claude')
  await page.locator('[data-native="claude"]').getByRole('button', { name: /Sign out/ }).click()
  await expect(page.getByRole('status')).toContainText('Claude session cleared')
  await expect.poll(() => inView('claude', `localStorage.getItem('who')`)).toBeNull()
  expect(await inView('gemini', `localStorage.getItem('who')`)).toBe('gemini') // untouched
  const audit = await page.evaluate(() => window.omni.invoke('audit:list', { limit: 50 }))
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['native.open', 'native.clear', 'native.external']))
})

test('the app window still cannot be navigated or given a <webview>', async () => {
  const r = await page.evaluate(() => { const w = document.createElement('webview'); document.body.appendChild(w); return typeof (w as unknown as { src?: string }).src })
  // webview tag is not enabled (webviewTag defaults false), so it is an inert unknown element
  expect(r).toBe('undefined')
})
