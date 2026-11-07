import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-ud-'))
const projectDir = mkdtempSync(join(tmpdir(), 'omni-e2e-proj-'))

test.beforeAll(async () => {
  writeFileSync(join(projectDir, 'hello.txt'), 'hello')
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd() })
  page = await app.firstWindow()
  await page.waitForSelector('text=Create your first project')
})
test.afterAll(async () => { await app.close() })

test('renderer is isolated: no Node, only the typed bridge (invoke + chat events)', async () => {
  const r = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    keys: Object.keys(window.omni)
  }))
  expect(r.require).toBe('undefined')
  expect(r.process).toBe('undefined')
  expect(r.keys.sort()).toEqual(['invoke', 'onAgentEvent', 'onChatEvent', 'onCompareEvent', 'onFilesEvent', 'onNativeEvent', 'onWorkflowEvent'])
})

test('bridge rejects unknown channels and invalid payloads', async () => {
  await expect(page.evaluate(() => (window.omni as any).invoke('fs:readAnything', { path: 'C:/Windows/win.ini' }))).rejects.toThrow(/Unknown channel/)
  await expect(page.evaluate(() => window.omni.invoke('secrets:set', { provider: 'evil', value: 'k' } as any))).rejects.toThrow(/Invalid input/)
})

test('CSP header is applied', async () => {
  const meta = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
  expect(meta).toContain("script-src 'self'")
  expect(meta).not.toContain('unsafe-eval')
  // page.evaluate bypasses CSP (CDP), so probe enforcement with a real inline <script> element.
  const ran = await page.evaluate(() => {
    const s = document.createElement('script')
    s.textContent = 'window.__cspProbe = true'
    document.head.appendChild(s)
    return (window as unknown as { __cspProbe?: boolean }).__cspProbe === true
  })
  expect(ran).toBe(false)
})

test('project lifecycle through the UI', async () => {
  await page.evaluate((d) => window.omni.invoke('projects:create', { name: 'Demo Site', directory: d }), projectDir)
  await page.reload()
  await page.click('text=Demo Site')
  await expect(page.getByText('hello.txt')).toBeVisible()

  await page.getByPlaceholder('Stack, conventions').fill('Use React and Tailwind')
  await page.click('text=Save changes')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(page.getByText('22 chars of instructions')).toBeVisible()

  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByText('Show archived').click()
  await expect(page.getByText('Archived', { exact: true })).toBeVisible()

  await page.click('button:has-text("Delete")')
  const del = page.getByRole('button', { name: 'Delete project' })
  await expect(del).toBeDisabled()
  await page.getByRole('dialog').getByRole('textbox').fill('Demo Site')
  await del.click()
  await expect(page.getByText('Create your first project')).toBeVisible()
})

test('settings persist across restart and secrets never come back to the renderer', async () => {
  await page.click('button[aria-current], nav >> text=Projects') // noop to ensure shell ready
  await page.click('text=Settings')
  await page.locator('select').first().selectOption('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.click('text=Providers')
  await page.getByPlaceholder('Paste API key…').first().fill('sk-ant-secret-value')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByText('Key saved — not tested').first()).toBeVisible()
  const status = await page.evaluate(() => window.omni.invoke('secrets:status'))
  expect(JSON.stringify(status)).not.toContain('sk-ant-secret-value')
  await page.screenshot({ path: 'test-results/settings.png' })

  await app.close()
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd() })
  page = await app.firstWindow()
  await page.waitForSelector('aside')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect((await page.evaluate(() => window.omni.invoke('secrets:status'))).configured.anthropic).toBe(true)
})
