import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// A fake agent (tests/fixtures/fake-agent.cjs) stands in for Claude Code. The real CLIs are covered by the live test.
const FAKE = resolve(__dirname, '../fixtures/fake-agent.cjs')
let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-agents-'))
const projectDir = mkdtempSync(join(tmpdir(), 'omni-e2e-agentproj-'))
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd() })

const dialog = () => page.getByRole('dialog')
async function newTask(task: string, level?: string) {
  await page.getByRole('button', { name: 'New agent task' }).first().click()
  await dialog().getByLabel('Task', { exact: true }).fill(task)
  if (level) await dialog().getByRole('radio', { name: new RegExp(level) }).check()
}
async function reviewAndRun(opts: { phrase?: string } = {}) {
  await dialog().getByRole('button', { name: 'Review…' }).click()
  await expect(dialog().getByTestId('consent')).toBeVisible()
  if (opts.phrase) await dialog().getByPlaceholder('FULL ACCESS').fill(opts.phrase)
  await dialog().getByRole('button', { name: /Run agent|Open terminal/ }).click()
}

test.beforeAll(async () => {
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.evaluate((d) => window.omni.invoke('projects:create', { name: 'Agent Site', directory: d }), projectDir)
  // Safety: pin EVERY agent to the fake before any test can run, so a test failure can never fall through to a real CLI.
  for (const agent of ['claude-code', 'gemini-cli', 'codex'] as const) await page.evaluate(([a, f]) => window.omni.invoke('agents:setPath', { agent: a as 'codex', path: f }), [agent, FAKE])
  await page.reload(); await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })
test.afterEach(async () => { await page.keyboard.press('Escape').catch(() => {}) }) // a failed test must not leave a dialog open for the next one

test('Settings → Agents: detects installed agents and accepts a custom executable', async () => {
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Agents' }).last().click() // settings tab (sidebar item comes first in the DOM)
  await expect(page.locator('[data-agent="claude-code"]')).toBeVisible()
  await expect(page.locator('[data-agent="gemini-cli"]')).toBeVisible()
  await expect(page.locator('[data-agent="codex"]')).toBeVisible()
  await expect(page.locator('[data-agent="claude-code"]').getByText('Installed 9.9.9')).toBeVisible() // the fake, never the real CLI
  await page.getByLabel('Claude Code executable path').fill(FAKE)
  await page.locator('[data-agent="claude-code"]').getByRole('button', { name: 'Use' }).click()
  await expect(page.locator('[data-agent="claude-code"]').getByText('Installed 9.9.9')).toBeVisible()
  // a bad path is refused with a clear message
  await page.getByLabel('Codex executable path').fill('C:\\definitely\\missing.exe')
  await page.locator('[data-agent="codex"]').getByRole('button', { name: 'Use' }).click()
  await expect(page.locator('[data-agent="codex"]').getByRole('alert')).toContainText('does not exist')
})

test('read-only task: review screen shows exactly what will run, then streams a transcript', async () => {
  await page.getByRole('button', { name: 'Agents' }).first().click()
  await expect(page.getByText('Run a coding agent on a project')).toBeVisible()
  await newTask('ECHO hello TOOL')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  const c = dialog().getByTestId('consent')
  await expect(c).toContainText('Read-only')
  await expect(c).toContainText('Cannot edit files')
  await expect(c).toContainText('Anthropic')
  await expect(c).toContainText('claude -p --output-format stream-json')
  await expect(c).toContainText('prompt (')
  await expect(c.locator('code')).not.toContainText('ECHO hello TOOL') // the prompt is never on the command line
  await c.getByText(/Prompt that will be sent/).click()
  await expect(c.locator('pre')).toContainText('ECHO hello TOOL')
  await dialog().getByRole('button', { name: 'Run agent' }).click()

  await expect(page.locator('[data-kind="text"]').first()).toContainText('echo: ECHO hello TOOL')
  await expect(page.locator('[data-kind="tool"]')).toContainText('Read')
  await expect(page.locator('[data-kind="outcome"]')).toContainText('Finished')
  await expect(page.locator('[data-kind="outcome"]')).toContainText('$0.01')
  await page.screenshot({ path: 'test-results/agent-transcript.png' })
})

test('full access cannot start without the typed phrase, and passes the bypass flag', async () => {
  await newTask('ARGS', 'Full access')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  const run = dialog().getByRole('button', { name: 'Run agent' })
  await expect(dialog().getByTestId('consent')).toContainText('Bypasses ALL')
  await expect(run).toBeDisabled()
  await dialog().getByPlaceholder('FULL ACCESS').fill('full access')
  await expect(run).toBeDisabled()
  await dialog().getByPlaceholder('FULL ACCESS').fill('FULL ACCESS')
  await expect(run).toBeEnabled()
  await run.click()
  await expect(page.locator('[data-kind="text"]').first()).toContainText('--dangerously-skip-permissions')
})

test('execute level rejects shell syntax in approved commands and passes the allow-list', async () => {
  await newTask('ARGS', 'Execute approved')
  await dialog().getByLabel('Approved commands', { exact: true }).fill('npm test && rm -rf /')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  await expect(dialog().getByRole('alert')).toContainText('not an allowed command')
  await dialog().getByLabel('Approved commands', { exact: true }).fill('npm test\ngit status')
  await reviewAndRun()
  await expect(page.locator('[data-kind="text"]').first()).toContainText('Bash(npm test)')
  await expect(page.locator('[data-kind="text"]').first()).toContainText('PowerShell(git status)')
})

test('write levels warn when the folder is not a git repo', async () => {
  await newTask('ECHO x', 'Read & write')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  await expect(dialog().getByTestId('consent')).toContainText('not a git repository')
  await dialog().getByRole('button', { name: 'Back' }).click()
  await dialog().getByRole('button', { name: 'Cancel' }).click()
})

test('cancel stops a running agent', async () => {
  await newTask('SLEEP forever')
  await reviewAndRun()
  await expect(page.getByText('Working…')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('[data-kind="outcome"]')).toContainText('Cancelled')
  await expect(page.getByText('Working…')).toHaveCount(0)
})

test('a crashing agent shows a readable failure', async () => {
  await newTask('FAILHARD')
  await reviewAndRun()
  await expect(page.locator('[data-kind="outcome"]')).toContainText('Failed')
  await expect(page.locator('[data-kind="outcome"]')).toContainText('boom: something broke')
})

test('follow-up continues the same CLI session after another review', async () => {
  await newTask('ECHO first')
  await reviewAndRun()
  await expect(page.locator('[data-kind="outcome"]')).toContainText('Finished')
  await page.getByRole('button', { name: 'Follow up' }).click()
  await expect(dialog()).toContainText('Continue session')
  await expect(dialog().getByLabel('Agent', { exact: true })).toBeDisabled()
  await dialog().getByLabel('Task', { exact: true }).fill('ECHO second')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  await expect(dialog().getByTestId('consent').locator('code')).toContainText('--resume fake-session-1')
  await dialog().getByRole('button', { name: 'Run agent' }).click()
  await expect(page.locator('[data-kind="text"]').first()).toContainText('echo: ECHO second')
})

test('interactive terminal: type to the agent, see its replies, and exit', async () => {
  await page.getByRole('button', { name: 'Open terminal' }).click()
  await expect(dialog()).toContainText('Open agent terminal')
  await dialog().getByRole('button', { name: 'Review…' }).click()
  await expect(dialog().getByTestId('consent')).toContainText('Terminal')
  await dialog().getByRole('button', { name: 'Open terminal' }).click()
  const term = page.getByTestId('terminal')
  await expect(term).toContainText('fake agent ready')
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('hello world')
  await page.keyboard.press('Enter')
  await expect(term).toContainText('you said: hello world')
  await page.keyboard.type('exit'); await page.keyboard.press('Enter')
  await expect(page.locator('[data-session]').first().getByLabel('completed')).toBeVisible()
  // regression: the terminal must keep showing its output after the session ends (it used to go blank)
  await expect(term).toContainText('fake agent ready')
  await expect(term).toContainText('you said: hello world')
  await page.screenshot({ path: 'test-results/agent-terminal.png' })
})

test('sessions, transcripts and terminal history survive a restart; audit trail exists', async () => {
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.getByRole('button', { name: 'Agents' }).first().click()
  await expect(page.locator('[data-session]').first()).toBeVisible()
  const count = await page.locator('[data-session]').count()
  expect(count).toBeGreaterThanOrEqual(6)
  // the terminal session (most recent) replays its transcript
  await page.locator('[data-session]').first().click()
  await expect(page.getByTestId('terminal')).toContainText('you said: hello world')
  // a task session shows its stored transcript
  await page.locator('[data-session]', { hasText: 'ECHO hello TOOL' }).click()
  await expect(page.locator('[data-kind="text"]').first()).toContainText('echo: ECHO hello TOOL')
  const audit = await page.evaluate(() => window.omni.invoke('audit:list', { limit: 100 }))
  const starts = audit.filter((a) => a.action === 'agent.start').map((a) => a.detail)
  expect(starts.some((d) => d.includes('level=full'))).toBe(true)
  expect(starts.some((d) => d.includes('level=read-only'))).toBe(true)
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['agent.cancel', 'agent.finish', 'agent.setPath']))
})

test('deleting a finished session removes it', async () => {
  const before = await page.locator('[data-session]').count()
  await page.locator('[data-session]').first().click()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete session' }).click()
  await expect(page.locator('[data-session]')).toHaveCount(before - 1)
})
