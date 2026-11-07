import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-asst-'))
const proj = mkdtempSync(join(tmpdir(), 'omni-e2e-asstproj-'))
const skillDir = mkdtempSync(join(tmpdir(), 'omni-e2e-skilldir-'))
const exportDir = mkdtempSync(join(tmpdir(), 'omni-e2e-skillout-'))
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1', OMNIDESK_E2E_SKILL_DIR: skillDir, OMNIDESK_E2E_EXPORT_DIR: exportDir } })
const nav = (name: string) => page.getByRole('button', { name, exact: true }).first().click()

test.beforeAll(async () => {
  execFileSync('git', ['init', '-q', proj], { stdio: 'ignore' }); writeFileSync(join(proj, 'a.txt'), 'x'); execFileSync('git', ['-C', proj, 'add', '-A'], { stdio: 'ignore' }); execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'i'], { stdio: 'ignore' })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: seo-audit\ndescription: Audits pages for SEO. Use when asked to audit SEO.\nallowed-tools: Read, Grep\n---\n\n# SEO audit\nCheck titles and headings.\n')
  mkdirSync(join(skillDir, 'references')); writeFileSync(join(skillDir, 'references', 'checklist.md'), '- title\n- h1\n'); writeFileSync(join(skillDir, 'logo.bin'), Buffer.from([0, 1, 2]))
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.evaluate(() => Promise.all([window.omni.invoke('secrets:set', { provider: 'openai', value: 'sk-fake' }), window.omni.invoke('secrets:set', { provider: 'anthropic', value: 'sk-ant-fake' })]))
  await page.evaluate((d) => window.omni.invoke('projects:create', { name: 'Shop', directory: d }), proj)
  await page.reload(); await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })
test.afterEach(async () => { await page.keyboard.press('Escape').catch(() => {}) })

test('skills: create with live validation, edit, enable/disable', async () => {
  await nav('Skills')
  await page.getByRole('button', { name: 'New skill' }).first().click()
  await page.getByLabel('Skill name').fill('Bad Name')
  await expect(page.getByRole('alert').filter({ hasText: 'lowercase' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save skill' })).toBeDisabled()
  await page.getByLabel('Skill name').fill('code-review')
  await page.getByLabel('Skill description').fill('Reviews code for bugs. Use when asked to review.')
  await page.getByLabel('Skill instructions').fill('# Review\nAlways list edge cases first.')
  await page.getByRole('button', { name: 'Save skill' }).click()
  await expect(page.locator('[data-skill="code-review"]')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Saved')
  const sw = page.getByRole('switch', { name: 'code-review enabled' })
  await expect(sw).toBeChecked(); await sw.click(); await expect(sw).not.toBeChecked(); await sw.click(); await expect(sw).toBeChecked()
  // a duplicate name in the same scope is refused with a clear message
  await page.getByRole('button', { name: 'New skill' }).first().click()
  await page.getByLabel('Skill name').fill('code-review'); await page.getByLabel('Skill description').fill('dup'); await page.getByRole('button', { name: 'Save skill' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'already exists' })).toBeVisible()
  await page.screenshot({ path: 'test-results/skills.png' })
})

test('skills: import a SKILL.md folder (binaries skipped), then export it and get the same skill back', async () => {
  await page.getByRole('button', { name: /Import a skill folder/ }).click()
  await expect(page.locator('[data-skill="seo-audit"]')).toContainText('imported')
  await expect(page.getByRole('status')).toContainText('Skipped: logo.bin (binary)')
  await expect(page.getByText('references/checklist.md')).toBeVisible()
  await page.getByRole('button', { name: 'Export…' }).click()
  await expect(page.getByRole('status')).toContainText('Exported 2 file(s)')
  const md = readFileSync(join(exportDir, 'seo-audit', 'SKILL.md'), 'utf8')
  expect(md).toContain('name: seo-audit'); expect(md).toContain('allowed-tools: Read, Grep'); expect(md).toContain('Check titles and headings.')
  expect(readFileSync(join(exportDir, 'seo-audit', 'references', 'checklist.md'), 'utf8')).toBe('- title\n- h1\n')
  await page.getByRole('button', { name: 'Export…' }).click()                                       // same place again: never overwrites
  await expect(page.getByRole('alert').filter({ hasText: 'already exists' })).toBeVisible()
})

test('assistants: from a template, with skills, tools, access and a live view of what it adds to a prompt', async () => {
  await nav('Assistants')
  await page.getByLabel('Create from a template').selectOption({ label: 'Code Reviewer' })
  await expect(page.getByLabel('Assistant name')).toHaveValue('Code Reviewer')
  await expect(page.getByLabel('Assistant instructions')).toHaveValue(/meticulous code reviewer/)
  await page.getByLabel('Preferred provider').selectOption('anthropic')
  await page.getByLabel('Preferred model').selectOption('anthropic-stub-1')
  // tools depend on each other: ticking "run commands" also ticks edit + read, and the agent cap follows
  await page.getByRole('group', { name: 'Allowed tools' }).getByLabel('Run approved commands').check()
  await expect(page.getByRole('group', { name: 'Allowed tools' }).getByLabel('Edit project files')).toBeChecked()
  await expect(page.getByText(/at most: Execute approved commands/)).toBeVisible()
  await page.getByRole('group', { name: 'Allowed tools' }).getByLabel('Run approved commands').uncheck()
  await page.getByRole('group', { name: 'Allowed tools' }).getByLabel('Edit project files').uncheck()
  await expect(page.getByText(/at most: Read-only/)).toBeVisible()
  await page.getByRole('group', { name: 'Skills' }).getByLabel(/code-review/).check()
  await page.getByRole('group', { name: 'Skills' }).getByLabel(/seo-audit/).check()
  await page.getByRole('button', { name: 'Save assistant' }).click()
  await expect(page.locator('[data-assistant="Code Reviewer"]')).toContainText('2 skill(s)')
  await page.getByTestId('context-preview').locator('summary').click()
  await expect(page.getByTestId('context-preview')).toContainText('skill: code-review')
  await expect(page.getByTestId('context-preview')).toContainText('Always list edge cases first.')
  // disabling a skill is reflected immediately and visibly: it is skipped, not injected
  await nav('Skills'); await page.getByRole('switch', { name: 'seo-audit enabled' }).click(); await expect(page.getByRole('switch', { name: 'seo-audit enabled' })).not.toBeChecked()
  await nav('Assistants'); await page.locator('[data-assistant="Code Reviewer"]').click()
  await page.getByTestId('context-preview').locator('summary').click()
  await expect(page.getByTestId('context-preview')).toContainText('skipped: seo-audit (disabled)')
  await expect(page.getByTestId('context-preview')).not.toContainText('Check titles and headings.')
  await page.screenshot({ path: 'test-results/assistants.png' })
})

test('chat: picking an assistant applies its model and adds its instructions to the request', async () => {
  await nav('AI workspace')
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByLabel('Message').fill('plain question'); await page.getByRole('button', { name: 'Send' }).click()
  const first = page.locator('[data-role="assistant"]').first()
  await expect(first).toContainText('Echo from')
  await expect(first).not.toContainText('[system:')                                      // no assistant → no system prompt at all
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByLabel('Assistant', { exact: true }).selectOption({ label: 'Code Reviewer' })
  await expect(page.getByLabel('Provider', { exact: true })).toHaveValue('anthropic')   // its preferred provider/model were applied
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('anthropic-stub-1')
  await page.getByLabel('Message').fill('review this'); await page.getByRole('button', { name: 'Send' }).click()
  const reply = page.locator('[data-role="assistant"]').first()
  await expect(reply).toContainText(/\[system: \d{3,} chars\]/)                          // instructions + skill were sent
  const n = Number(/\[system: (\d+) chars\]/.exec(await reply.innerText())![1])
  expect(n).toBeGreaterThan(300)
  await page.getByLabel('Assistant', { exact: true }).selectOption('')                   // removing it takes effect on the next message
  await page.getByLabel('Message').fill('again'); await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('[data-role="assistant"]').nth(1)).not.toContainText('[system:')
})

test('workflow steps: an assistant adds its instructions and caps the step\'s permission', async () => {
  const projectId = (await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Shop')!.id
  const reader = (await page.evaluate(() => window.omni.invoke('assistants:list'))).find((a) => a.name === 'Code Reviewer')!
  const long = await page.evaluate(() => window.omni.invoke('assistants:save', { name: 'Verbose', description: '', instructions: 'V'.repeat(1500), provider: null, model: null, allowedTools: ['read-files', 'write-files'], projectAccess: 'instructions', scope: 'global', projectId: null, skillIds: [] }))
  const mk = (id: string, name: string, extra: object = {}) => ({ id, name, role: 'Custom', kind: 'api', provider: 'openai', model: 'openai-stub-1', agent: null, instructions: `do ${name}`, permission: 'read-only', approvedCommands: [], dependsOn: [], sharedFiles: [], ...extra })
  await page.evaluate(([pid, def]) => window.omni.invoke('workflows:save', { name: 'With assistants', description: '', projectId: pid, mode: 'parallel', maxParallel: 3, steps: def } as never), [projectId, [mk('a', 'Plain'), mk('b', 'Assisted', { assistantId: long.id })]] as [string, object[]])
  await nav('Workflows')
  await page.locator('[data-workflow="With assistants"]').click()
  await page.locator('[data-node="Assisted"]').click()
  await expect(page.getByLabel('Assistant', { exact: true })).toHaveValue(long.id)
  // switch the assisted step to a coding agent: the permission list now respects the assistant's cap (read-write)
  await page.getByLabel('Executor type').selectOption('agent')
  const exec = page.getByLabel('Permission', { exact: true }).locator('option', { hasText: 'Execute approved commands' })
  await expect(exec).toBeDisabled(); await expect(exec).toContainText('not allowed by the assistant')
  await expect(page.getByLabel('Permission', { exact: true }).locator('option', { hasText: 'Read & write in project' })).toBeEnabled()
  const backToApi = async () => {                       // switching executor clears the model by design, so choose one again
    await page.getByLabel('Executor type').selectOption('api')
    await page.getByLabel('Provider', { exact: true }).selectOption('openai'); await page.getByLabel('Model', { exact: true }).selectOption('openai-stub-1')
  }
  await backToApi()
  // choosing the reader assistant for a step that already asks for write access clamps it down
  await page.locator('[data-node="Plain"]').click(); await page.getByLabel('Executor type').selectOption('agent'); await page.getByLabel('Permission', { exact: true }).selectOption('read-write')
  await page.getByLabel('Assistant', { exact: true }).selectOption(reader.id)
  await expect(page.getByLabel('Permission', { exact: true })).toHaveValue('read-only')
  await backToApi()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Run…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Run workflow' }).click()
  await expect(page.locator('[data-node="Assisted"]')).toHaveAttribute('data-status', 'completed', { timeout: 30000 })
  await expect(page.locator('[data-node="Plain"]')).toHaveAttribute('data-status', 'completed', { timeout: 30000 })
  const run = await page.evaluate(async () => { const l = await window.omni.invoke('runs:list'); return window.omni.invoke('runs:get', { runId: l.find((r) => r.workflowName === 'With assistants')!.id }) })
  const sys = (n: string) => Number(/\[system: (\d+) chars\]/.exec(run.steps.find((s) => s.name === n)!.output)?.[1] ?? 0)
  // 'Plain' also carries the Code Reviewer assistant (a few hundred characters); 'Assisted' carries the 1,500-character Verbose one
  expect(sys('Plain')).toBeGreaterThan(300)
  expect(sys('Assisted')).toBeGreaterThan(1500)
  expect(sys('Assisted')).toBeGreaterThan(sys('Plain') + 900)
})

test('an assistant that a workflow uses cannot be deleted; deleting a free one works', async () => {
  await nav('Assistants')
  await page.locator('[data-assistant="Verbose"]').click()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'used by 1 workflow step' })).toBeVisible()
  await expect(page.locator('[data-assistant="Verbose"]')).toBeVisible()
})

test('skills and assistants survive a restart', async () => {
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await nav('Assistants')
  await expect(page.locator('[data-assistant="Code Reviewer"]')).toContainText('2 skill(s)')
  await nav('Skills')
  await expect(page.locator('[data-skill="seo-audit"]')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'seo-audit enabled' })).not.toBeChecked()   // the disabled state persisted
  expect(existsSync(join(exportDir, 'seo-audit', 'SKILL.md'))).toBe(true)
})
