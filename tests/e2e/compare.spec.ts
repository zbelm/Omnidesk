import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Offline stub providers (OMNIDESK_E2E=1): the whole comparison pipeline — IPC, DB, parallel streams, UI — runs for real, without network or keys.
let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-cmp-'))
const exportDir = mkdtempSync(join(tmpdir(), 'omni-e2e-cmpout-'))
const files = mkdtempSync(join(tmpdir(), 'omni-e2e-cmpfiles-'))
const png = join(files, 'pic.png')
const notes = join(files, 'notes.txt')
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1', OMNIDESK_E2E_EXPORT_DIR: exportDir } })

const pane = (provider: string, model?: string) => page.locator(`[data-testid="compare-pane"][data-provider="${provider}"]${model ? `[data-model="${model}"]` : ''}`)
const goCompare = async () => { await page.getByRole('button', { name: 'Model comparison', exact: true }).first().click() }
// Every test starts from a freshly loaded Compare screen (a form left half-filled by an earlier test must not leak in).
const fresh = async () => { await page.reload(); await page.waitForSelector('aside'); await goCompare() }
const prompt = () => page.getByLabel('Prompt', { exact: true })
const run = () => page.getByRole('button', { name: /^Compare \d+ models$/ })
const keys = async (...providers: string[]) => { for (const p of providers) await page.evaluate((x) => window.omni.invoke('secrets:set', { provider: x as 'openai', value: 'sk-fake-' + x }), p) }

test.beforeAll(async () => {
  writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
  writeFileSync(notes, 'some notes')
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })

test('asks you to connect a provider first', async () => {
  await goCompare()
  await expect(page.getByText('Connect a provider to compare models')).toBeVisible()
})

test('starts with two different models; needs at least two; flags duplicates; at most six', async () => {
  await keys('anthropic', 'openai', 'gemini')
  await page.reload(); await page.waitForSelector('aside'); await goCompare()
  await expect(page.getByTestId('slot')).toHaveCount(2)
  await expect(page.getByLabel('Provider 1', { exact: true })).toHaveValue('anthropic')
  await expect(page.getByLabel('Model 1', { exact: true })).toHaveValue('anthropic-stub-1')
  await expect(page.getByLabel('Provider 2', { exact: true })).toHaveValue('openai')
  await expect(run()).toBeDisabled()                                                      // no prompt yet
  await prompt().fill('hello')
  await expect(run()).toBeEnabled()
  await expect(page.getByTestId('disclosure')).toContainText('will be sent to Anthropic, OpenAI')

  await page.getByRole('button', { name: 'Remove model 2' }).click()
  await expect(page.getByText('Choose at least 2 models.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Compare/ })).toBeDisabled()

  await page.getByRole('button', { name: 'Add model' }).click()                           // picks a provider not yet used
  await expect(page.getByLabel('Provider 2', { exact: true })).toHaveValue('openai')
  await page.getByLabel('Provider 2', { exact: true }).selectOption('anthropic')           // now a duplicate of slot 1
  await expect(page.getByText('Selected twice.').first()).toBeVisible()
  await expect(run()).toBeDisabled()
  await page.getByLabel('Model 2', { exact: true }).selectOption('anthropic-stub-text')     // a different model of the same provider is fine
  await expect(page.getByText('Selected twice.')).toHaveCount(0)
  await expect(run()).toBeEnabled()

  for (let i = 0; i < 6; i++) if (await page.getByRole('button', { name: 'Add model' }).isEnabled()) await page.getByRole('button', { name: 'Add model' }).click()
  await expect(page.getByTestId('slot')).toHaveCount(6)
  await expect(page.getByRole('button', { name: 'Add model' })).toBeDisabled()
})

test('one prompt, three models: each streams on its own; stopping one leaves the others', async () => {
  await fresh()
  await page.getByRole('button', { name: 'Add model' }).click()
  await expect(page.getByTestId('slot')).toHaveCount(3)
  const filler = Array.from({ length: 22 }, (_, i) => `word${i}`).join(' ')
  await prompt().fill(`SLOW@anthropic Describe tides. ${filler}`)
  await run().click()

  await expect(page.getByTestId('compare-pane')).toHaveCount(3)
  await expect(pane('openai')).toHaveAttribute('data-status', 'complete')
  await expect(pane('gemini')).toHaveAttribute('data-status', 'complete')
  await expect(pane('anthropic')).toHaveAttribute('data-status', 'running')                 // the slow one is still going…
  await expect(pane('openai').getByTestId('pane-body')).toContainText('Echo from OpenAI: SLOW@anthropic Describe tides.')   // …while the others are finished and readable
  await expect(pane('gemini').getByTestId('pane-body')).toContainText('Echo from Google Gemini:')
  await expect(pane('openai').getByTestId('pane-metrics')).toContainText(/first token \d\.\ds/)
  await expect(pane('openai').getByTestId('pane-metrics')).toContainText(/total \d\.\ds/)
  await expect(pane('openai').getByTestId('pane-metrics')).toContainText(/5 in · \d+ out/)
  await expect(page.getByRole('button', { name: 'Stop all' })).toBeVisible()
  await expect(pane('anthropic').getByTestId('pane-body')).toContainText('Echo from Anthropic:')   // text arrives while still running

  await pane('anthropic').getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(pane('anthropic')).toHaveAttribute('data-status', 'stopped')
  await expect(pane('anthropic').getByText('the text above is partial')).toBeVisible()
  await expect(pane('openai')).toHaveAttribute('data-status', 'complete')
  await expect(page.getByRole('button', { name: 'Stop all' })).toHaveCount(0)
  await expect(pane('anthropic').getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(pane('openai').getByRole('button', { name: 'Retry' })).toHaveCount(0)
  await page.screenshot({ path: 'test-results/compare.png' })
})

test('a failing model shows a readable error and does not affect the others; its Retry runs only that model', async () => {
  await fresh()
  await prompt().fill('FAIL@openai why is the sky blue')
  await run().click()
  await expect(pane('anthropic')).toHaveAttribute('data-status', 'complete')
  await expect(pane('openai')).toHaveAttribute('data-status', 'error')
  await expect(pane('openai').getByRole('alert')).toContainText('Rate limit or quota reached')
  await expect(pane('anthropic').getByTestId('pane-body')).toContainText('Echo from Anthropic: FAIL@openai why is the sky blue')
  const before = await pane('anthropic').getByTestId('pane-metrics').innerText()
  await pane('openai').getByRole('button', { name: 'Retry' }).click()
  await expect(pane('openai')).toHaveAttribute('data-status', 'error')                       // still fails (same prompt) — but it was re-run…
  expect(await pane('anthropic').getByTestId('pane-metrics').innerText()).toBe(before)       // …and the other pane was left exactly as it was
})

test('a model with no key is "not run", and Retry works once the key is added', async () => {
  await page.evaluate(() => window.omni.invoke('secrets:delete', { provider: 'gemini' }))
  await page.evaluate(() => window.omni.invoke('compare:start', {
    prompt: 'keyless check', targets: [{ provider: 'anthropic', model: 'anthropic-stub-1' }, { provider: 'gemini', model: 'gemini-stub-1' }]
  }))
  await fresh()
  await page.locator('[data-comparison="keyless check"]').click()
  await expect(pane('gemini')).toHaveAttribute('data-status', 'skipped')
  await expect(pane('gemini').getByRole('status')).toContainText('Not run: No Google Gemini API key saved')
  await expect(pane('anthropic')).toHaveAttribute('data-status', 'complete')
  await keys('gemini')
  await pane('gemini').getByRole('button', { name: 'Retry' }).click()
  await expect(pane('gemini')).toHaveAttribute('data-status', 'complete')
  await expect(pane('gemini').getByTestId('pane-body')).toContainText('Echo from Google Gemini: keyless check')
})

test('images: a text-only model is flagged before you run and is not run; the rest receive the image', async () => {
  await fresh()
  await page.getByLabel('Model 1', { exact: true }).selectOption('anthropic-stub-text')
  await page.locator('input[type=file]').setInputFiles(png)
  await expect(page.getByTestId('slot').first()).toContainText('Does not accept images — will not run.')
  await expect(page.getByTestId('slot').nth(1)).not.toContainText('Does not accept')
  await expect(page.getByTestId('disclosure')).toContainText('and 1 file')
  await prompt().fill('what is in this picture')
  await run().click()
  await expect(pane('anthropic', 'anthropic-stub-text')).toHaveAttribute('data-status', 'skipped')
  await expect(pane('anthropic', 'anthropic-stub-text').getByRole('status')).toContainText('does not accept images')
  await expect(pane('openai')).toHaveAttribute('data-status', 'complete')
  await expect(pane('openai').getByTestId('pane-body')).toContainText('[attachments: pic.png]')
  await expect(pane('anthropic', 'anthropic-stub-text').getByTestId('pane-body')).not.toContainText('Echo from')
})

test('shared context reaches every model; "Continue in chat" carries one answer into a real conversation', async () => {
  await fresh()
  await page.getByText('Context shared with every model (optional)').click()
  await page.getByLabel('System instructions', { exact: true }).fill('Be brief')
  await page.locator('input[type=file]').setInputFiles(notes)
  await prompt().fill('Explain recursion')
  await run().click()
  for (const p of ['anthropic', 'openai']) {
    await expect(pane(p)).toHaveAttribute('data-status', 'complete')
    await expect(pane(p).getByTestId('pane-body')).toContainText('[attachments: notes.txt] [system: 8 chars]')
  }
  await expect(pane('openai').getByRole('button', { name: 'Continue in chat' })).toBeVisible()
  await pane('openai').getByRole('button', { name: 'Continue in chat' }).click()

  // now in the normal chat, on that exchange
  await expect(page.getByLabel('Provider', { exact: true })).toHaveValue('openai')
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('openai-stub-1')
  await expect(page.locator('[data-role="user"]')).toContainText('Explain recursion')
  await expect(page.locator('[data-role="user"]')).toContainText('notes.txt')
  await expect(page.locator('[data-role="assistant"]')).toContainText('Echo from OpenAI: Explain recursion')
  await page.getByLabel('Message').fill('and an example?')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('[data-role="assistant"]').last()).toContainText('Echo from OpenAI: and an example?')
  await expect(page.locator('[data-role="assistant"]')).toHaveCount(2)
  // the conversation kept the shared system instructions (8 chars) for the follow-up too
  await expect(page.locator('[data-role="assistant"]').last()).toContainText('[system: 8 chars]')
})

test('export: Markdown and JSON contain every model with status, timing and tokens', async () => {
  await goCompare()
  await page.locator('[data-comparison="FAIL@openai why is the sky blue"]').click()
  await expect(pane('openai')).toHaveAttribute('data-status', 'error')
  await page.getByRole('button', { name: 'Export Markdown' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved to' })).toContainText('.md')
  await page.getByRole('button', { name: 'Export JSON' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved to' })).toContainText('.json')
  const names = readdirSync(exportDir)
  const md = readFileSync(join(exportDir, names.find((n) => n.endsWith('.md'))!), 'utf8')
  expect(md).toContain('# FAIL@openai why is the sky blue')
  expect(md).toContain('| anthropic · anthropic-stub-1 | Done |')
  expect(md).toContain('| openai · openai-stub-1 | Failed |')
  expect(md).toContain('Echo from Anthropic: FAIL@openai why is the sky blue')
  expect(md).toContain('_Failed: Rate limit or quota reached')
  const js = JSON.parse(readFileSync(join(exportDir, names.find((n) => n.endsWith('.json'))!), 'utf8'))
  expect(js.results.map((r: { provider: string; status: string }) => [r.provider, r.status])).toEqual([['anthropic', 'complete'], ['openai', 'error']])
  expect(js.results[0].totalMs).toBeGreaterThanOrEqual(0)
  expect(js.results[0].outputTokens).toBeGreaterThan(0)
})

test('history survives a restart; "Use as new comparison" prefills the form; delete removes it; the audit trail has counts only', async () => {
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside'); await goCompare()
  await expect(page.locator('[data-comparison]')).toHaveCount(5)                           // every comparison made earlier in this file
  await page.locator('[data-comparison="Explain recursion"]').click()
  await expect(pane('openai').getByTestId('pane-body')).toContainText('Echo from OpenAI: Explain recursion')
  await expect(pane('openai')).toHaveAttribute('data-status', 'complete')

  await page.getByRole('button', { name: 'Use as new comparison' }).click()
  await expect(prompt()).toHaveValue('Explain recursion')
  await expect(page.getByTestId('slot')).toHaveCount(2)
  await expect(page.getByLabel('Provider 2', { exact: true })).toHaveValue('openai')
  await expect(page.getByLabel('System instructions', { exact: true })).toHaveValue('Be brief')

  page.once('dialog', (d) => d.accept())
  await page.locator('[data-comparison="keyless check"]').hover()
  await page.locator('[data-comparison="keyless check"]').getByRole('button', { name: 'Delete comparison' }).click()
  await expect(page.locator('[data-comparison="keyless check"]')).toHaveCount(0)

  const audit = await page.evaluate(() => window.omni.invoke('audit:list', { limit: 300 }))
  const starts = audit.filter((a) => a.action === 'compare.start')
  expect(starts.length).toBeGreaterThanOrEqual(5)
  expect(starts.some((a) => a.detail.includes('anthropic/anthropic-stub-1') && a.detail.includes('openai/openai-stub-1'))).toBe(true)
  expect(JSON.stringify(audit)).not.toContain('Explain recursion')                          // content is never logged
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['compare.export', 'compare.continue']))
})
