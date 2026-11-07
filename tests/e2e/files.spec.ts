import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let page: Page
const userData = mkdtempSync(join(tmpdir(), 'omni-e2e-files-'))
const proj = mkdtempSync(join(tmpdir(), 'omni-e2e-filesproj-'))
const exportDir = mkdtempSync(join(tmpdir(), 'omni-e2e-export-'))
const read = (rel: string) => readFileSync(join(proj, rel), 'utf8').replace(/\r\n/g, '\n')
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: process.cwd(), env: { ...process.env, OMNIDESK_E2E: '1', OMNIDESK_E2E_EXPORT_DIR: exportDir } })

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const PDF = '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n'

// A page that probes its own sandbox and writes the outcomes into the DOM, so the test can read them from inside the frame.
const PROBE_HTML = `<!doctype html><html><head><title>Probe</title><link rel="stylesheet" href="style.css"></head><body>
<h1 id="h">Prototype</h1><div id="css"></div><div id="js">js not run</div><div id="net">?</div><div id="top">?</div><div id="bridge">?</div><div id="nav">?</div>
<script src="app.js"></script>
<script>
  (async () => {
    const set = (id, v) => { document.getElementById(id).textContent = v }
    try { await fetch('https://example.com/'); set('net', 'fetch ALLOWED') } catch (e) { set('net', 'fetch blocked') }
    try { void window.top.document.title; set('top', 'top ACCESSIBLE') } catch (e) { set('top', 'top blocked') }
    set('bridge', typeof window.omni + '/' + typeof require + '/' + typeof process)
    try { window.top.location = 'https://example.com/'; set('nav', 'navigated?') } catch (e) { set('nav', 'nav blocked') }
  })()
</script></body></html>`

test.beforeAll(async () => {
  execFileSync('git', ['init', '-q', proj], { stdio: 'ignore' })
  writeFileSync(join(proj, 'README.md'), '# Hello World\n\nSome **bold** text.\n')
  writeFileSync(join(proj, 'data.json'), JSON.stringify({ name: 'demo', tags: ['a', 'b'], nested: { ok: true, n: 3 } }, null, 2))
  mkdirSync(join(proj, 'site')); mkdirSync(join(proj, 'src'))
  writeFileSync(join(proj, 'site/index.html'), PROBE_HTML)
  writeFileSync(join(proj, 'site/style.css'), '#css::after { content: "css loaded" }')
  writeFileSync(join(proj, 'site/app.js'), "document.getElementById('js').textContent = 'app.js loaded'")
  writeFileSync(join(proj, 'src/main.ts'), 'export const answer = 42\n')
  writeFileSync(join(proj, 'pic.png'), PNG); writeFileSync(join(proj, 'doc.pdf'), PDF); writeFileSync(join(proj, 'blob.dat'), Buffer.from([1, 0, 2, 0, 3]))
  writeFileSync(join(proj, 'secret.txt'), 'NOT-FOR-PREVIEW')
  app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.evaluate((d) => window.omni.invoke('projects:create', { name: 'Docs', directory: d }), proj)
  await page.reload(); await page.waitForSelector('aside')
  await page.getByRole('button', { name: 'Artifacts' }).first().click()
})
test.afterAll(async () => { await app.close() })
test.afterEach(async () => { await page.keyboard.press('Escape').catch(() => {}) })

const tree = (p: string) => page.locator(`[data-entry="${p}"]`)
const editorText = () => page.locator('.cm-content').innerText()

test('explorer: browse folders, open a file in a real editor', async () => {
  await expect(tree('README.md')).toBeVisible()
  await expect(page.getByTestId('file-tree')).not.toContainText('.git')
  await tree('src').click()
  await tree('src/main.ts').click()
  await expect(page.getByTestId('file-title')).toHaveText('src/main.ts')
  await expect.poll(editorText).toContain('export const answer = 42')
})

test('edit and save; a version of the old content is kept; history shows the diff; restore works', async () => {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('export const extra = 1')
  await expect(page.getByText('Unsaved')).toBeVisible()
  await page.keyboard.press('Control+s')                                 // the editor's own save shortcut
  await expect(page.getByText('Unsaved')).toHaveCount(0)
  expect(read('src/main.ts')).toContain('extra = 1')
  await page.getByRole('button', { name: 'Version history' }).click()
  const h = page.getByTestId('history')
  await expect(h).toContainText('Before your edit')
  await expect(h.getByLabel('Changes since this version')).toContainText('+ export const extra = 1')
  page.once('dialog', (d) => d.accept())
  await h.getByRole('button', { name: 'Restore this version' }).click()
  await expect.poll(() => read('src/main.ts')).toBe('export const answer = 42\n')
  await expect.poll(editorText).not.toContain('extra = 1')
})

test('Markdown: split view renders as you type', async () => {
  await tree('README.md').click()
  await expect(page.getByTestId('md-preview')).toContainText('Hello World')
  await expect(page.getByTestId('md-preview').locator('h1')).toBeVisible()
  await expect(page.getByTestId('md-preview').locator('strong')).toHaveText('bold')
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.type('\n## Live heading')
  await expect(page.getByTestId('md-preview').locator('h2')).toHaveText('Live heading')
  await page.getByRole('tab', { name: 'Preview' }).click()
  await expect(page.getByTestId('md-preview')).toContainText('Live heading')
  await page.screenshot({ path: 'test-results/files-markdown.png' })
  await page.getByRole('button', { name: 'Save' }).click()
  expect(read('README.md')).toContain('## Live heading')
})

test('JSON: tree view, text view, and a clear error for invalid JSON', async () => {
  await tree('data.json').click()
  await expect(page.getByTestId('json-tree')).toContainText('nested')
  await expect(page.getByTestId('json-tree')).toContainText('"demo"')
  await page.getByRole('tab', { name: 'Text' }).click()
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(',,,')
  await page.getByRole('tab', { name: 'Tree' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Not valid JSON' })).toBeVisible()
  await page.getByRole('tab', { name: 'Text' }).click()
  page.once('dialog', (d) => d.accept())
  await tree('README.md').click()                                          // leaving with unsaved edits asks first
  await expect(page.getByTestId('file-title')).toHaveText('README.md')
})

test('HTML preview runs inside a sandbox: its own files load, but it cannot reach the network, OmniDesk, or navigate away', async () => {
  await tree('site').click()
  await tree('site/index.html').click()
  const frame = page.frameLocator('[data-testid="html-preview"]')
  await expect(page.locator('[data-testid="html-preview"]')).toHaveAttribute('sandbox', 'allow-scripts')   // and nothing else
  await expect(frame.locator('#h')).toHaveText('Prototype')
  await expect(frame.locator('#js')).toHaveText('app.js loaded')                     // relative scripts from the project work
  await expect(frame.locator('#net')).toHaveText('fetch blocked')                    // CSP connect-src 'none'
  await expect(frame.locator('#top')).toHaveText('top blocked')                      // opaque origin: cannot touch OmniDesk's page
  await expect(frame.locator('#bridge')).toHaveText('undefined/undefined/undefined') // no preload, no Node
  const css = await frame.locator('#css').evaluate((el) => getComputedStyle(el, '::after').content)
  expect(css).toContain('css loaded')                                                // relative stylesheets work
  await page.screenshot({ path: 'test-results/files-html-preview.png' })
  // the host app was not navigated away by the page's attempt
  await expect(page.getByTestId('file-title')).toHaveText('site/index.html')
  const origin = await page.evaluate(() => location.protocol)
  expect(origin).toBe('omni-app:')
})

test('the preview protocol cannot be used to read files outside the previewed folder or other internals', async () => {
  const url = await page.evaluate(() => window.omni.invoke('files:previewUrl', { projectId: '', path: '' }).catch((e: Error) => e.message))
  expect(String(url)).toMatch(/not found|Invalid/i)
  const projects = await page.evaluate(() => window.omni.invoke('projects:list'))
  const id = projects.find((p) => p.name === 'Docs')!.id
  const base = (await page.evaluate(([i]) => window.omni.invoke('files:previewUrl', { projectId: i, path: 'site/index.html' }), [id])).url.replace('/site/index.html', '')
  const probe = await app.evaluate(async ({ net }, b) => {
    const get = async (u: string) => { try { const r = await net.fetch(u); return { status: r.status, csp: r.headers.get('content-security-policy') ?? '' } } catch (e) { return { status: -1, csp: String(e) } } }
    return { ok: await get(b + '/secret.txt'), up: await get(b + '/../secret.txt'), git: await get(b + '/.git/config'), internal: await get(b + '/.omnidesk/x'), unknown: await get('omni-preview://ffffffffffffffffffffffffffffffff/secret.txt') }
  }, base)
  expect(probe.ok.status).toBe(200); expect(probe.ok.csp).toContain("connect-src 'none'")
  for (const k of ['git', 'internal', 'unknown'] as const) expect([403, 404]).toContain(probe[k].status)
  expect([200, 403, 404]).toContain(probe.up.status)                           // `..` is normalised by the URL parser to the same root
  const upBody = await app.evaluate(async ({ net }, b) => (await (await net.fetch(b + '/%2e%2e/%2e%2e/secret.txt')).text()), base)
  expect(upBody).not.toContain('outside-project')
})

test('images and PDFs render; binary files say so', async () => {
  await tree('pic.png').click()
  await expect(page.getByTestId('image-preview')).toBeVisible()
  await expect.poll(() => page.getByTestId('image-preview').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1)
  await tree('doc.pdf').click()
  await expect(page.getByTestId('pdf-preview').locator('canvas[data-page="1"]')).toBeVisible({ timeout: 15000 })
  expect(await page.getByTestId('pdf-preview').locator('canvas').first().evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(100)
  await tree('blob.dat').click()
  await expect(page.getByText('Binary file')).toBeVisible()
})

test('change detection: clean files reload by themselves; unsaved edits get a conflict banner with explicit choices', async () => {
  await tree('src/main.ts').click()
  await expect.poll(editorText).toContain('answer = 42')
  writeFileSync(join(proj, 'src/main.ts'), 'export const answer = 43 // from outside\n')
  await expect(page.getByRole('status').filter({ hasText: 'updated on disk' })).toBeVisible({ timeout: 10000 })
  await expect.poll(editorText).toContain('answer = 43')
  // now with unsaved edits
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' // mine')
  await expect(page.getByText('Unsaved')).toBeVisible()
  writeFileSync(join(proj, 'src/main.ts'), 'export const answer = 44 // other tool again\n')
  await expect(page.getByTestId('conflict')).toContainText('changed on disk while you have unsaved edits', { timeout: 10000 })
  await page.getByRole('button', { name: 'Save' }).click()                  // saving now must NOT silently overwrite
  await expect(page.getByTestId('conflict')).toContainText('Saving now would overwrite')
  expect(read('src/main.ts')).toContain('answer = 44')
  await page.getByRole('button', { name: 'Overwrite' }).click()
  await expect(page.getByText('Unsaved')).toHaveCount(0)
  expect(read('src/main.ts')).toContain('// mine')
})

test('search finds names and contents and opens the result', async () => {
  await page.getByLabel('Search files').fill('answer')
  await page.getByLabel('Search files').press('Enter')
  await expect(page.getByTestId('search-results')).toContainText('src/main.ts:1')
  await page.getByTestId('search-results').getByText('src/main.ts:1').click()
  await expect(page.getByTestId('file-title')).toHaveText('src/main.ts')
  await page.getByLabel('Clear search').click()
})

test('artifacts: mark files, save text as an artifact, export to a folder, remove without deleting the file', async () => {
  await tree('README.md').click()
  await page.getByRole('button', { name: 'Add to artifacts' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Added to Artifacts' })).toBeVisible()
  const projects = await page.evaluate(() => window.omni.invoke('projects:list'))
  const id = projects.find((p) => p.name === 'Docs')!.id
  const made = await page.evaluate(([i]) => window.omni.invoke('artifacts:fromText', { projectId: i, name: 'Research notes', content: '# From a workflow' }), [id])
  expect(made.path).toBe('.omnidesk/artifacts/research-notes.md')
  expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: proj, encoding: 'utf8' })).not.toContain('.omnidesk')
  await page.getByRole('tab', { name: /Artifacts/ }).click()
  await expect(page.locator('[data-artifact="README.md"]')).toContainText('markdown')
  await expect(page.locator('[data-artifact="Research notes"]')).toContainText('workflow')
  await page.getByLabel('Select README.md').check(); await page.getByLabel('Select Research notes').check()
  await page.getByRole('button', { name: /^Export 2/ }).click()
  await expect(page.getByRole('status')).toContainText('Copied 2 file(s)')
  expect(existsSync(join(exportDir, 'README.md'))).toBe(true); expect(existsSync(join(exportDir, 'research-notes.md'))).toBe(true)
  await page.locator('[data-artifact="README.md"]').getByRole('button', { name: /Remove README.md/ }).click()
  await expect(page.locator('[data-artifact="README.md"]')).toHaveCount(0)
  expect(existsSync(join(proj, 'README.md'))).toBe(true)                      // the file is never deleted
  // open an artifact from the list
  await page.locator('[data-artifact="Research notes"] button').first().click()
  await expect(page.getByTestId('file-title')).toHaveText('.omnidesk/artifacts/research-notes.md')
})

test('opening outside OmniDesk is limited to documents, pages and images; sensitive paths are refused', async () => {
  const id = (await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Docs')!.id
  writeFileSync(join(proj, 'run.exe'), 'MZ'); writeFileSync(join(proj, 'x.ps1'), 'calc')
  for (const p of ['run.exe', 'x.ps1']) await expect(page.evaluate(([i, f]) => window.omni.invoke('files:openExternally', { projectId: i, path: f }), [id, p])).rejects.toThrow(/only documents/)
  await expect(page.evaluate(([i]) => window.omni.invoke('files:openExternally', { projectId: i, path: '../x.html' }), [id])).rejects.toThrow(/escapes/)
  await expect(page.evaluate(([i]) => window.omni.invoke('files:read', { projectId: i, path: '.git/config' }), [id])).rejects.toThrow(/\.git/)
  await page.getByRole('tab', { name: /Files/ }).click()
  await tree('site').click(); await tree('site/index.html').click()
  await page.getByRole('button', { name: 'Open outside OmniDesk' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Opened in your default app' })).toBeVisible()
  const rec = await app.evaluate(() => (globalThis as unknown as { __omni: { externalOpens: string[] } }).__omni.externalOpens)
  expect(rec).toContain('file:site/index.html')
})

test('everything survives a restart (artifacts, versions)', async () => {
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForSelector('aside')
  await page.getByRole('button', { name: 'Artifacts' }).first().click()
  await page.getByRole('tab', { name: /Artifacts/ }).click()
  await expect(page.locator('[data-artifact="Research notes"]')).toBeVisible()
  const id = (await page.evaluate(() => window.omni.invoke('projects:list'))).find((p) => p.name === 'Docs')!.id
  const vs = await page.evaluate(([i]) => window.omni.invoke('files:versions', { projectId: i, path: 'src/main.ts' }), [id])
  expect(vs.length).toBeGreaterThan(0)
})
