import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Stub API providers (OMNIDESK_E2E=1) + a fake coding agent: the whole orchestration pipeline runs for real, offline.
const FAKE = resolve(__dirname, '../fixtures/fake-agent.cjs')
let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-wf-'))
const proj = mkdtempSync(join(tmpdir(), 'omni-e2e-wfproj-'))
const plain = mkdtempSync(join(tmpdir(), 'omni-e2e-wfplain-'))
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1' } })

const node = (name: string) => page.locator(`[data-node="${name}"]`)
const dialog = () => page.getByRole('dialog')
// Leave and re-enter so the list reloads (definitions saved over IPC are not pushed to an already-mounted list).
const goWorkflows = async () => { await page.getByRole('button', { name: 'Projects' }).first().click(); await page.getByRole('button', { name: 'Workflows' }).first().click() }

type Step = { id: string; name: string; kind: 'api' | 'agent'; instructions: string; permission?: string; role?: string; dependsOn?: string[]; provider?: string; sharedFiles?: string[] }
async function saveWorkflow(projectId: string, name: string, steps: Step[], mode: 'sequential' | 'parallel' = 'sequential') {
  const def = {
    name, description: '', projectId, mode, maxParallel: 3,
    steps: steps.map((s) => ({
      id: s.id, name: s.name, role: s.role ?? 'Custom', kind: s.kind, provider: s.kind === 'api' ? (s.provider ?? 'openai') : null, model: s.kind === 'api' ? `${s.provider ?? 'openai'}-stub-1` : null,
      agent: s.kind === 'agent' ? 'claude-code' : null, instructions: s.instructions, permission: s.permission ?? 'read-only', approvedCommands: [], dependsOn: s.dependsOn ?? [], sharedFiles: s.sharedFiles ?? []
    }))
  }
  return page.evaluate((d) => window.omni.invoke('workflows:save', d as never), def)
}
async function openAndRun(name: string, opts: { gitInit?: boolean } = {}) {
  await goWorkflows()
  await page.locator(`[data-workflow="${name}"]`).click()
  await page.getByRole('button', { name: 'Run…' }).click()
  await expect(dialog().getByTestId('run-consent')).toBeVisible()
  if (opts.gitInit) await dialog().getByRole('checkbox').check()
  await dialog().getByRole('button', { name: 'Run workflow' }).click()
}

test.beforeAll(async () => {
  execFileSync('git', ['init', '-q', proj]); sh(proj, 'config', 'user.name', 'T'); sh(proj, 'config', 'user.email', 't@t')
  writeFileSync(join(proj, 'a.txt'), 'original\n'); sh(proj, 'add', '-A'); sh(proj, 'commit', '-q', '-m', 'init')
  writeFileSync(join(plain, 'x.txt'), 'x')
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  // Safety: pin EVERY agent to the fake before any test can run; API providers are the offline stub in this mode.
  for (const agent of ['claude-code', 'gemini-cli', 'codex'] as const) await page.evaluate(([a, f]) => window.omni.invoke('agents:setPath', { agent: a as 'codex', path: f }), [agent, FAKE])
  await page.evaluate(() => window.omni.invoke('secrets:set', { provider: 'openai', value: 'sk-fake-for-e2e' }))
  await page.evaluate(([a, b]) => Promise.all([window.omni.invoke('projects:create', { name: 'Restaurant', directory: a }), window.omni.invoke('projects:create', { name: 'Plain', directory: b })]), [proj, plain])
  await page.reload(); await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })
test.afterEach(async () => { await page.keyboard.press('Escape').catch(() => {}) })

test('build a three-step workflow in the UI: API research → agent implementer → agent reviewer', async () => {
  await goWorkflows()
  await expect(page.getByText('Orchestrate several AI models on one project')).toBeVisible()
  await page.getByRole('button', { name: 'New workflow' }).first().click()
  await page.getByLabel('Workflow name').fill('Build the site')
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Restaurant' })

  // step 1: research via the API
  await page.getByRole('button', { name: 'Add step' }).click()
  await page.getByLabel('Step name').fill('Research')
  await page.getByLabel('Executor type').selectOption('api')
  await page.getByLabel('Provider', { exact: true }).selectOption('openai')
  await page.getByLabel('Model', { exact: true }).selectOption('openai-stub-1')
  await page.getByLabel('Instructions').fill('Research modern restaurant sites')

  // step 2: an agent that edits files
  await page.getByRole('button', { name: 'Add step' }).click()
  await page.getByLabel('Step name').fill('Implement')
  await page.getByLabel('Role', { exact: true }).selectOption('Implementer')
  await expect(page.getByLabel('Permission', { exact: true })).toHaveValue('read-write') // the role suggests a permission
  await page.getByLabel('Instructions').fill('Build it. WRITEFILE:site/index.html:hello CATFILE:a.txt')

  // step 3: a read-only reviewer
  await page.getByRole('button', { name: 'Add step' }).click()
  await page.getByLabel('Step name').fill('Review')
  await page.getByLabel('Role', { exact: true }).selectOption('Reviewer')
  await page.getByLabel('Instructions').fill('Check it. ECHORESULT')

  await expect(page.getByTestId('graph').locator('[data-node]')).toHaveCount(3)
  // "full access" is not offered anywhere in a workflow
  const options = await page.getByLabel('Permission', { exact: true }).locator('option').allTextContents()
  expect(options.join(' ')).not.toMatch(/Full access/)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('[data-workflow="Build the site"]')).toContainText('sequential · 3 steps')
  await page.screenshot({ path: 'test-results/workflow-editor.png' })
})

test('run it: consent first, then isolated work, then YOUR review before anything reaches the project', async () => {
  await page.getByRole('button', { name: 'Run…' }).click()
  const c = dialog().getByTestId('run-consent')
  await expect(c).toContainText('Sequential'); await expect(c).toContainText('3 steps')
  await expect(c.locator('[data-step="Research"]')).toContainText('openai openai-stub-1')
  await expect(c.locator('[data-step="Research"]')).toContainText('Sends the prompt')
  await expect(c.locator('[data-step="Implement"]')).toContainText('Read & write in project')
  await expect(c.locator('[data-step="Review"]')).toContainText('Read-only')
  await expect(c).toContainText('separate copy of the project')
  await dialog().getByRole('button', { name: 'Run workflow' }).click()

  await expect(node('Research')).toHaveAttribute('data-status', 'completed')
  await expect(node('Implement')).toHaveAttribute('data-status', 'review')
  await expect(node('Review')).toHaveAttribute('data-status', 'pending')       // waiting on your decision
  await expect(page.getByTestId('review-banner')).toContainText('Nothing has reached your project yet')
  expect(existsSync(join(proj, 'site/index.html'))).toBe(false)                  // really not applied
  await page.screenshot({ path: 'test-results/workflow-run-review.png' })

  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await expect(dialog().getByTestId('review-files')).toContainText('site/index.html')
  await expect(dialog().getByTestId('diff')).toContainText('+hello')
  await page.screenshot({ path: 'test-results/workflow-review-dialog.png' })
  await dialog().getByRole('button', { name: /Apply all without conflicts \(1\)/ }).click()

  await expect(node('Review')).toHaveAttribute('data-status', 'completed')
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible()
  expect(read(join(proj, 'site/index.html'))).toBe('hello')                      // applied only after approval
  expect(sh(proj, 'log', '--oneline').split('\n')).toHaveLength(1)               // nothing committed on your behalf
  expect(sh(proj, 'branch', '--list', 'omni/*')).toBe('')                        // isolated copy cleaned up

  // outputs flowed between steps: the reviewer's prompt contains the implementer's output
  await node('Review').click()
  await expect(page.getByTestId('step-output')).toContainText('Output from the earlier step "Implement"')
  await node('Implement').click()
  await page.getByTestId('step-prompt').locator('summary').click()
  await expect(page.getByTestId('step-prompt')).toContainText('Output from the earlier step "Research" (Researcher')
  await expect(page.getByTestId('step-prompt')).toContainText('Your task:')
  await expect(page.getByTestId('timeline')).toContainText('Applied 1 file(s) to your project')
  await expect(page.getByTestId('timeline')).toContainText('Working in an isolated copy of the project')
  await page.screenshot({ path: 'test-results/workflow-run-done.png' })
})

test('a file you changed meanwhile is flagged and only overwritten when you explicitly choose', async () => {
  const wf = await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Conflict', [
    { id: 'c1', name: 'Edit', kind: 'agent', instructions: 'WRITEFILE:a.txt:AGENT', permission: 'read-write', role: 'Implementer' }
  ])
  await openAndRun('Conflict')
  await expect(node('Edit')).toHaveAttribute('data-status', 'review')
  writeFileSync(join(proj, 'a.txt'), 'USER EDIT\n')                              // you edit the same file meanwhile
  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await expect(dialog().getByTestId('conflict-banner')).toContainText('You changed this file in your project')
  await expect(dialog().getByRole('button', { name: /Apply all without conflicts \(0\)/ })).toBeDisabled()
  await page.screenshot({ path: 'test-results/workflow-conflict.png' })
  await dialog().getByLabel('Select a.txt').check()
  await dialog().getByRole('button', { name: 'Apply selected' }).click()
  await expect(dialog().getByRole('alert').last()).toContainText('not applied')
  expect(read(join(proj, 'a.txt'))).toBe('USER EDIT\n')                           // untouched
  await dialog().getByLabel('Overwrite my version').check()
  await dialog().getByLabel('Select a.txt').check()
  await dialog().getByRole('button', { name: 'Apply selected' }).click()
  await expect(node('Edit')).toHaveAttribute('data-status', 'completed')
  expect(read(join(proj, 'a.txt'))).toBe('AGENT')
  await expect(page.getByTestId('timeline')).toContainText('You chose to overwrite 1 file(s)')
  expect(wf.steps).toHaveLength(1)
})

test('reject all: later steps are skipped, the project is untouched, and retry gives a fresh review', async () => {
  writeFileSync(join(proj, 'a.txt'), 'original\n')
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Reject me', [
    { id: 'r1', name: 'Write', kind: 'agent', instructions: 'WRITEFILE:never.txt:no', permission: 'read-write' },
    { id: 'r2', name: 'After', kind: 'api', instructions: 'summarise', dependsOn: ['r1'] }
  ])
  await openAndRun('Reject me')
  await expect(node('Write')).toHaveAttribute('data-status', 'review')
  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await dialog().getByRole('button', { name: 'Reject all' }).click()
  await expect(node('Write')).toHaveAttribute('data-status', 'rejected')
  await expect(node('After')).toHaveAttribute('data-status', 'skipped')
  await expect(page.getByText('Failed', { exact: true }).first()).toBeVisible()
  expect(existsSync(join(proj, 'never.txt'))).toBe(false)
  await node('Write').click()
  await page.getByRole('button', { name: /^Retry/ }).click()
  await expect(node('Write')).toHaveAttribute('data-status', 'review')
  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await dialog().getByRole('button', { name: /Apply all without conflicts/ }).click()
  await expect(node('After')).toHaveAttribute('data-status', 'completed')
  expect(existsSync(join(proj, 'never.txt'))).toBe(true)
})

test('pause lets the running step finish but holds the rest; resume continues', async () => {
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Pausable', [
    { id: 'p1', name: 'Slow', kind: 'api', instructions: 'SLOW a b c d e f g h i j k l m n o p q r s t u v w x y z' },
    { id: 'p2', name: 'Then', kind: 'api', instructions: 'next', dependsOn: ['p1'] }
  ])
  await openAndRun('Pausable')
  await expect(node('Slow')).toHaveAttribute('data-status', 'running')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(node('Slow')).toHaveAttribute('data-status', 'completed', { timeout: 20000 })
  await expect(page.getByText('Paused', { exact: true }).first()).toBeVisible()
  await expect(node('Then')).toHaveAttribute('data-status', 'pending')
  await page.getByRole('button', { name: 'Resume' }).click()
  // the stub provider echoes its prompt (including the upstream "SLOW" token), so this step is slow too
  await expect(node('Then')).toHaveAttribute('data-status', 'completed', { timeout: 60000 })
})

test('cancel stops a running agent and skips the rest', async () => {
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Cancellable', [
    { id: 'x1', name: 'Hang', kind: 'agent', instructions: 'SLEEP forever' },
    { id: 'x2', name: 'Never', kind: 'api', instructions: 'unreachable', dependsOn: ['x1'] }
  ])
  await openAndRun('Cancellable')
  await expect(node('Hang')).toHaveAttribute('data-status', 'running')
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Cancel run' }).click()
  await expect(node('Hang')).toHaveAttribute('data-status', 'cancelled')
  await expect(node('Never')).toHaveAttribute('data-status', 'skipped')
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible()
})

test('parallel mode: independent steps run together and a join step waits for all of them', async () => {
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Fan out', [
    { id: 'f1', name: 'Branding', kind: 'api', instructions: 'brand' },
    { id: 'f2', name: 'Structure', kind: 'api', instructions: 'structure' },
    { id: 'f3', name: 'Merge', kind: 'api', instructions: 'merge', dependsOn: ['f1', 'f2'] }
  ], 'parallel')
  await openAndRun('Fan out')
  await expect(node('Merge')).toHaveAttribute('data-status', 'completed')
  const run = await page.evaluate(async () => { const l = await window.omni.invoke('runs:list'); return window.omni.invoke('runs:get', { runId: l.find((r) => r.workflowName === 'Fan out')!.id }) })
  const t = Object.fromEntries(run.steps.map((s) => [s.name, s]))
  expect(t['Merge'].startedAt!).toBeGreaterThanOrEqual(Math.max(t['Branding'].endedAt!, t['Structure'].endedAt!))
  expect(run.run.mode).toBe('parallel')
})

test('a project without git must be explicitly allowed to be initialised', async () => {
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Plain')!.id, 'No git', [
    { id: 'g1', name: 'Write', kind: 'agent', instructions: 'WRITEFILE:y.txt:Y', permission: 'read-write' }
  ])
  await goWorkflows()
  await page.locator('[data-workflow="No git"]').click()
  await page.getByRole('button', { name: 'Run…' }).click()
  const go = dialog().getByRole('button', { name: 'Run workflow' })
  await expect(dialog().getByTestId('run-consent')).toContainText('no git history')
  await expect(go).toBeDisabled()
  expect(existsSync(join(plain, '.git'))).toBe(false)                            // nothing touched without consent
  await dialog().getByRole('checkbox').check()
  await expect(go).toBeEnabled()
  await go.click()
  await expect(node('Write')).toHaveAttribute('data-status', 'review')
  expect(existsSync(join(plain, '.git'))).toBe(true)
  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await dialog().getByRole('button', { name: 'Reject all' }).click()
})

test('blockers stop a run before it starts (missing API key)', async () => {
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Needs key', [
    { id: 'k1', name: 'Ask', kind: 'api', instructions: 'hello', provider: 'anthropic' }
  ])
  await goWorkflows()
  await page.locator('[data-workflow="Needs key"]').click()
  await page.getByRole('button', { name: 'Run…' }).click()
  await expect(dialog().getByRole('alert').first()).toContainText('no anthropic API key')
  await expect(dialog().getByRole('button', { name: 'Run workflow' })).toBeDisabled()
})

test('the editor refuses invalid structures and says why', async () => {
  await goWorkflows()
  await page.getByRole('button', { name: 'New workflow' }).first().click()
  await page.getByLabel('Workflow name').fill('Bad')
  await page.getByRole('button', { name: 'Add step' }).click()
  await expect(page.getByLabel('Problems to fix')).toContainText('needs instructions')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Run…' })).toBeDisabled()
})

test('runs, review state and history survive a restart; the audit trail records starts and reviews', async () => {
  // leave one run waiting for review across the restart
  await saveWorkflow((await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Restaurant')!.id, 'Survivor', [
    { id: 's1', name: 'Writer', kind: 'agent', instructions: 'WRITEFILE:survived.txt:S', permission: 'read-write' }
  ])
  await openAndRun('Survivor')
  await expect(node('Writer')).toHaveAttribute('data-status', 'review')
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await goWorkflows()
  await expect(page.locator('[data-run="Build the site"]')).toBeVisible()
  await page.locator('[data-run="Survivor"]').first().click()
  await expect(node('Writer')).toHaveAttribute('data-status', 'review')
  await page.getByRole('button', { name: 'Review changes' }).first().click()
  await dialog().getByRole('button', { name: /Apply all without conflicts/ }).click()
  await expect(node('Writer')).toHaveAttribute('data-status', 'completed')
  expect(read(join(proj, 'survived.txt'))).toBe('S')
  const audit = await page.evaluate(() => window.omni.invoke('audit:list', { limit: 200 }))
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['workflow.save', 'workflow.run.start', 'workflow.review', 'workflow.gitinit']))
  expect(audit.find((a) => a.action === 'workflow.run.start' && a.detail.includes('Implement'))!.detail).toContain('claude-code:read-write')
})
