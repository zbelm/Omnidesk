import { test, _electron as electron } from '@playwright/test'
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Live smoke test against the REAL provider sites. Not part of the default suite (needs internet; sites change).
 * Uses a throwaway profile and no credentials: it only loads each home page and records what rendered.
 *   npx playwright test -c playwright.live.config.ts
 */
test('real provider sites load inside their native views', async () => {
  mkdirSync('test-results/live', { recursive: true })
  const app = await electron.launch({ args: ['.', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'omni-live-'))}`], cwd: process.cwd() })
  const page = await app.firstWindow()
  await page.waitForSelector('aside')
  await page.getByRole('button', { name: 'Native platforms' }).click()
  const report: Record<string, unknown> = {}
  for (const [tab, id] of [['Claude', 'claude'], ['ChatGPT', 'chatgpt'], ['Gemini', 'gemini']] as const) {
    await page.getByRole('tab', { name: tab }).click()
    await page.waitForTimeout(9000) // let redirects / challenges settle
    const info = await app.evaluate(async ({ BrowserWindow, session }, a) => {
      const ses = session.fromPartition(`persist:omnidesk-${a.id}`)
      const win = BrowserWindow.getAllWindows()[0]
      const v = win.contentView.children.find((c) => 'webContents' in c && (c as unknown as { webContents: Electron.WebContents }).webContents.session === ses) as unknown as { webContents: Electron.WebContents; getBounds(): Electron.Rectangle }
      const wc = v.webContents
      const img = await wc.capturePage()
      const text = await wc.executeJavaScript('document.body ? document.body.innerText.slice(0, 300) : ""')
      return { url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), ua: wc.getUserAgent(), bounds: v.getBounds(), png: img.toPNG().toString('base64'), text }
    }, { id })
    writeFileSync(`test-results/live/${id}.png`, Buffer.from(info.png, 'base64'))
    const { png: _p, ...rest } = info
    report[id] = rest
    const full = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(`test-results/live/${id}-window.png`, Buffer.from(full, 'base64'))
  }
  writeFileSync('test-results/live/report.json', JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  await app.close()
})
