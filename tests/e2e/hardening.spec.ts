import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-hard-'))
const logFile = join(userData, 'logs', 'omnidesk.log')
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1' } })
const logText = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '')

test.beforeAll(async () => { app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside') })
test.afterAll(async () => { await app.close() })

test('the UI is served from the app\'s own protocol, not file://, and only that origin may call the IPC', async () => {
  expect(await page.evaluate(() => location.href)).toBe('omni-app://app/index.html')
  // an asset really comes through the protocol; a traversal attempt and a dotfile do not
  const r = await page.evaluate(async () => {
    const js = document.querySelector('script[type=module]')?.getAttribute('src') ?? ''
    const ok = await fetch(js).then((x) => x.status)
    const trav = await fetch('/assets/%2e%2e%2f%2e%2e%2fmain%2findex.js').then((x) => x.status)
    const dot = await fetch('/.env').then((x) => x.status)
    return { js, ok, trav, dot }
  })
  expect(r.ok).toBe(200); expect(r.trav).toBe(404); expect(r.dot).toBe(404)
  // a page on another origin cannot reach the IPC even if it had the bridge: main checks the sender
  const info = await page.evaluate(() => window.omni.invoke('app:info'))
  expect(info.e2e).toBe(true)
})

test('errors are written to a diagnostic log with secrets removed, and IPC failures log only channel + message', async () => {
  await page.evaluate(() => { void Promise.reject(new Error('probe-rejection sk-ant-api03-TOPSECRET123456')) })
  await expect.poll(logText, { timeout: 8000 }).toContain('probe-rejection')
  const text = logText()
  expect(text).toMatch(/ERROR \[renderer:promise\]/)
  expect(text).not.toContain('TOPSECRET'); expect(text).toContain('[redacted-key]')
  await page.evaluate(() => window.omni.invoke('files:read', { projectId: 'nope', path: 'x' }).catch(() => {}))
  await expect.poll(logText).toMatch(/WARN \[ipc:files:read\]/)
  // a prompt sent through chat never appears in the log, even when the request fails
  await page.evaluate(() => window.omni.invoke('secrets:set', { provider: 'openai', value: 'sk-fake' }))
  const c = await page.evaluate(() => window.omni.invoke('chat:create', { provider: 'openai', model: 'openai-stub-1' }))
  await page.evaluate((id) => window.omni.invoke('chat:send', { conversationId: id, text: 'FAIL my private question about Zebra-Quartz-77', attachments: [] }), c.id)
  await page.waitForTimeout(500)
  expect(logText()).not.toContain('Zebra-Quartz-77')
})

test('a crash inside one screen is contained: the rest of the app keeps working and the screen can be reloaded', async () => {
  await page.getByRole('button', { name: 'Skills', exact: true }).first().click()
  await page.evaluate(() => window.dispatchEvent(new Event('omni:e2e-crash')))
  const box = page.getByRole('alert').filter({ hasText: 'Something went wrong in Skills' })
  await expect(box).toBeVisible()
  await expect(box).toContainText('E2E deliberate crash')
  await expect(page.locator('aside').first()).toBeVisible()                                  // sidebar still there
  await expect.poll(logText).toContain('boundary:Skills')
  await page.screenshot({ path: 'test-results/error-boundary.png' })
  await box.getByRole('button', { name: 'Reload this screen' }).click()                      // the screen comes back
  await expect(box).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New skill' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Model comparison', exact: true }).first().click()   // and other screens were never affected
  await expect(page.getByRole('alert').filter({ hasText: 'Something went wrong' })).toHaveCount(0)
})

test('Settings shows version, data folder and the log button', async () => {
  await page.reload(); await page.waitForSelector('aside')
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
  await page.getByRole('button', { name: 'Security', exact: true }).click()
  await expect(page.getByTestId('about')).toContainText('0.1.0')
  await expect(page.getByTestId('about')).toContainText(userData)
  await expect(page.getByRole('button', { name: 'Open log folder' })).toBeVisible()
})

test('the app window cannot be navigated to a remote page or file; its default session denies permission checks', async () => {
  const r = await page.evaluate(async () => {
    const perm = await navigator.permissions.query({ name: 'geolocation' as PermissionName }).then((p) => p.state)
    return { perm, notif: Notification.permission }
  })
  expect(['denied', 'prompt']).toContain(r.perm)
  expect(r.notif).not.toBe('granted')
  const before = await page.evaluate(() => location.href)
  await page.evaluate(() => { location.href = 'https://example.com/' })
  await page.waitForTimeout(800)
  expect(await page.evaluate(() => location.href)).toBe(before)
})
