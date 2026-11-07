import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Automated accessibility audit (axe-core, WCAG 2.0/2.1 A and AA rules) of every screen in both themes.
 * It cannot replace a manual screen-reader pass, but it catches contrast, naming, label and structure problems for real.
 */
let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-a11y-'))
const proj = mkdtempSync(join(tmpdir(), 'omni-e2e-a11yproj-'))
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1' } })
const nav = (name: string) => page.getByRole('button', { name, exact: true }).first().click()

const SCREENS = ['Projects', 'AI workspace', 'Agents', 'Workflows', 'Model comparison', 'Assistants', 'Skills', 'Artifacts'] as const

// Playwright's AxeBuilder opens a second page, which Electron does not support, so axe-core is injected directly.
const AXE_SOURCE = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8')

async function audit(label: string) {
  await page.evaluate(AXE_SOURCE)
  const r = await page.evaluate(() => (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null; help: string; nodes: { target: string[]; failureSummary?: string }[] }[] }> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }))
  const bad = r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} :: ${(n.failureSummary ?? '').split('\n').slice(1, 3).join(' ').slice(0, 140)}`) }))
  if (bad.length) console.log(`A11Y ${label}: ${JSON.stringify(bad, null, 1)}`)
  return bad
}

test.beforeAll(async () => {
  execFileSync('git', ['init', '-q', proj], { stdio: 'ignore' }); writeFileSync(join(proj, 'a.txt'), 'x')
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.evaluate(() => Promise.all([window.omni.invoke('secrets:set', { provider: 'openai', value: 'sk-fake' }), window.omni.invoke('secrets:set', { provider: 'anthropic', value: 'sk-ant-fake' })]))
  await page.evaluate((d) => window.omni.invoke('projects:create', { name: 'Shop', directory: d, instructions: 'Use React' }), proj)
  await page.reload(); await page.waitForSelector('aside')
})
test.afterAll(async () => { await app.close() })

for (const theme of ['dark', 'light'] as const) {
  test(`${theme} theme: no serious accessibility violations on any screen`, async () => {
    await page.evaluate((t) => window.omni.invoke('settings:update', { theme: t }), theme)
    await page.reload(); await page.waitForSelector('aside')
    const all: Record<string, ReturnType<typeof audit> extends Promise<infer T> ? T : never> = {}
    for (const s of SCREENS) {
      await nav(s)
      await page.waitForTimeout(400)
      all[s] = await audit(`${theme}/${s}`)
    }
    await nav('Settings')
    for (const tab of ['General', 'Providers', 'Native platforms', 'Agents', 'Security']) {
      await page.getByRole('main').getByRole('button', { name: tab, exact: true }).click(); await page.waitForTimeout(250)
      all[`Settings/${tab}`] = await audit(`${theme}/Settings/${tab}`)
    }
    const serious = Object.entries(all).flatMap(([screen, v]) => v.filter((x) => x.impact === 'serious' || x.impact === 'critical').map((x) => `${screen}: ${x.id} (${x.help})`))
    expect(serious).toEqual([])
    const any = Object.entries(all).flatMap(([screen, v]) => v.map((x) => `${screen}: ${x.id} [${x.impact}]`))
    expect(any).toEqual([])
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme} theme: screens in use (chat, comparison results, dialogs, workflow editor) are accessible too`, async () => {
    await page.evaluate((t) => window.omni.invoke('settings:update', { theme: t }), theme)
    await page.reload(); await page.waitForSelector('aside')
    const found: string[] = []
    const check = async (label: string) => { for (const v of await audit(`${theme}/${label}`)) found.push(`${label}: ${v.id} [${v.impact}]`) }

    if (theme === 'dark') {
      const c = await page.evaluate(() => window.omni.invoke('chat:create', { provider: 'openai', model: 'openai-stub-1' }))
      await page.evaluate((id) => window.omni.invoke('chat:send', { conversationId: id, text: 'RAW:Hello\n\n```ts\nconst a = 1\n```\n\n- one\n- two', attachments: [] }), c.id)
      await page.evaluate(() => window.omni.invoke('compare:start', { prompt: 'compare these', targets: [{ provider: 'openai', model: 'openai-stub-1' }, { provider: 'anthropic', model: 'anthropic-stub-1' }] }))
      await page.waitForTimeout(600)
    }
    await nav('AI workspace')
    await page.locator('div.cursor-pointer', { hasText: /Hello|New conversation/ }).first().click()
    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible()
    await check('chat conversation')

    await nav('Model comparison')
    await page.locator('[data-comparison]').first().click()
    await expect(page.getByTestId('compare-pane').first()).toBeVisible()
    await check('comparison results')
    await page.getByRole('button', { name: 'Use as new comparison' }).click()
    await check('comparison form')

    await nav('Projects')
    await page.getByRole('button', { name: 'New project' }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await check('new project dialog')
    await page.keyboard.press('Escape')

    await nav('Workflows')
    await page.getByRole('button', { name: 'New workflow' }).first().click()
    await page.getByRole('button', { name: 'Add step' }).click()
    await check('workflow editor')

    expect(found).toEqual([])
  })
}
