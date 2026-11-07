import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Uses the offline stub provider (OMNIDESK_E2E=1) so the full pipeline runs without network or real keys.
let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-chat-'))
const notes = join(mkdtempSync(join(tmpdir(), 'omni-e2e-files-')), 'notes.txt')

const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1' } })
const send = async (text: string) => { await page.getByLabel('Message').fill(text); await page.getByRole('button', { name: 'Send' }).click() }

test.beforeAll(async () => {
  writeFileSync(notes, 'some notes')
  app = await launch(); page = await app.firstWindow()
  await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })

test('chat asks you to connect a provider first', async () => {
  await page.getByRole('button', { name: 'AI workspace' }).click()
  await expect(page.getByText('Connect a provider to start chatting')).toBeVisible()
})

test('save a key, test the connection', async () => {
  await page.getByRole('button', { name: 'Open provider settings' }).click()
  await page.getByText('Providers', { exact: true }).click()
  const row = page.locator('[data-provider="anthropic"]')
  await expect(row.getByText('Not connected')).toBeVisible()
  await row.getByPlaceholder('Paste API key…').fill('sk-ant-fake-for-test')
  await row.getByRole('button', { name: 'Save' }).click()
  await expect(row.getByText('Key saved — not tested')).toBeVisible()
  await row.getByRole('button', { name: 'Test connection' }).click()
  await expect(row.getByText('Connected', { exact: true })).toBeVisible()
  await expect(row.getByText('Connected — 2 models available')).toBeVisible()
  const list = await page.evaluate(() => window.omni.invoke('providers:list'))
  expect(JSON.stringify(list)).not.toContain('sk-ant-fake-for-test')
})

test('streamed reply, markdown code block with copy, and attachment disclosure', async () => {
  await page.getByRole('button', { name: 'AI workspace' }).click()
  await expect(page.getByLabel('Model')).toHaveValue('anthropic-stub-1')
  await send('hello there')
  await expect(page.locator('[data-role="assistant"]').first()).toContainText('Echo from Anthropic: hello there')
  await expect(page.getByText(/5 in · \d+ out/)).toBeVisible()

  await send('RAW:Here:\n\n```ts\nconst a = 1\n```\n\n- item one')
  const last = page.locator('[data-role="assistant"]').last()
  await expect(last.locator('pre')).toContainText('const a = 1')
  await expect(last.getByRole('button', { name: 'Copy code' })).toBeVisible()
  await expect(last.locator('li')).toHaveText('item one')

  await page.locator('input[type=file]').setInputFiles(notes)
  await expect(page.getByText('Sending 1 file')).toBeVisible()
  await expect(page.getByText(/to Anthropic/)).toBeVisible()
  await send('summarise')
  await expect(page.locator('[data-role="assistant"]').last()).toContainText('[attachments: notes.txt]')
  await page.screenshot({ path: 'test-results/chat.png' })
})

test('provider failure shows a friendly error and Retry; Stop interrupts a slow reply', async () => {
  await send('FAIL please')
  const alert = page.getByRole('alert').filter({ hasText: 'Rate limit' })
  await expect(alert).toBeVisible()
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible()

  await page.getByRole('button', { name: 'New chat' }).click()
  await send('SLOW one two three four five six seven eight nine ten eleven twelve')
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
})

test('regenerate, search, pin, rename, and delete conversations', async () => {
  await page.getByRole('button', { name: 'New chat' }).click()
  await send('quokka facts')
  await expect(page.locator('[data-role="assistant"]').first()).toContainText('quokka facts')
  await page.getByRole('button', { name: 'Regenerate' }).click()
  await expect(page.locator('[data-role="assistant"]').first()).toContainText('Echo from Anthropic: quokka facts')

  await page.getByLabel('Search conversations').fill('quokka')
  await expect(page.getByText('quokka facts').first()).toBeVisible()
  await expect(page.getByText('hello there')).toHaveCount(0)
  await page.getByLabel('Search conversations').fill('')

  const item = page.locator('div.group', { hasText: 'quokka facts' }).first()
  await item.hover(); await item.getByRole('button', { name: 'Pin' }).click()
  await item.hover(); await item.getByRole('button', { name: 'Rename' }).click()
  await page.getByLabel('Conversation title').fill('Marsupials')
  await page.getByRole('button', { name: 'Rename', exact: true }).last().click()
  await expect(page.getByText('Marsupials')).toBeVisible()
})

test('conversations and usage persist across restart', async () => {
  await app.close(); app = await launch(); page = await app.firstWindow()
  await page.getByRole('button', { name: 'AI workspace' }).click()
  await expect(page.getByText('Marsupials')).toBeVisible()
  await page.getByText('Marsupials').click()
  await expect(page.locator('[data-role="assistant"]').first()).toContainText('quokka facts')
  const usage = await page.evaluate(() => window.omni.invoke('usage:summary'))
  expect(usage[0].requests).toBeGreaterThan(2)
})

test('deleting a conversation removes it', async () => {
  const item = page.locator('div.group', { hasText: 'Marsupials' }).first()
  page.once('dialog', (d) => d.accept())
  await item.hover(); await item.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Marsupials')).toHaveCount(0)
})
