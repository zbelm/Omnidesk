import { describe, it, expect } from 'vitest'
import { resolve, sep } from 'node:path'
import { APP_URL, makeTrustedCheck, mimeFor, resolveAppFile } from '../../src/main/appProtocol'

const root = resolve('C:/app/out/renderer')
const inside = (rel: string) => resolve(root, rel)

describe('omni-app:// (the app serves its own UI, not file://)', () => {
  it('maps normal asset URLs to files inside the renderer folder', () => {
    expect(resolveAppFile(root, APP_URL)).toBe(inside('index.html'))
    expect(resolveAppFile(root, 'omni-app://app/')).toBe(inside('index.html'))
    expect(resolveAppFile(root, 'omni-app://app/assets/index-AbC123.js')).toBe(inside('assets/index-AbC123.js'))
    expect(resolveAppFile(root, 'omni-app://app/assets/inter%20latin.woff2?v=1#x')).toBe(inside('assets/inter latin.woff2'))
  })

  it('refuses traversal, encoded separators, dotfiles, NUL bytes and other hosts or schemes', () => {
    const bad = [
      'omni-app://app/assets/%2e%2e%2f%2e%2e%2fpackage.json',
      'omni-app://app/assets%5c..%5cx.js', 'omni-app://app/.env', 'omni-app://app/assets/.hidden/x.js', 'omni-app://app/a%00.js',
      'omni-app://evil/index.html', 'omni-app://app.evil.com/index.html', 'file:///C:/Windows/win.ini', 'https://app/index.html', 'omni-preview://app/index.html', 'not a url', '', 'omni-app://app/%E0%A4%A'
    ]
    for (const u of bad) expect(resolveAppFile(root, u), u).toBeNull()
  })

  it('URL dot-segments are collapsed by the URL parser and still land inside the root', () => {
    expect(resolveAppFile(root, 'omni-app://app/../secret.txt')).toBe(inside('secret.txt'))
    expect(resolveAppFile(root, 'omni-app://app/assets/../../main/index.js')).toBe(inside('main/index.js'))
    expect(resolveAppFile(root, 'omni-app://app/%2e%2e/main/index.js')).toBe(inside('main/index.js'))   // %2e%2e is a dot-segment too
  })

  it('never returns a path outside the root, whatever the input', () => {
    const base = root.toLowerCase() + sep
    for (const u of ['omni-app://app/a/b/c.js', 'omni-app://app//etc/passwd', 'omni-app://app/C:/Windows/win.ini', 'omni-app://app/x/./y.js']) {
      const f = resolveAppFile(root, u)
      if (f) expect(f.toLowerCase().startsWith(base)).toBe(true)
    }
  })

  it('knows content types, with a safe default', () => {
    expect(mimeFor('a.js')).toContain('text/javascript'); expect(mimeFor('a.css')).toContain('text/css'); expect(mimeFor('A.WOFF2')).toBe('font/woff2')
    expect(mimeFor('x.exe')).toBe('application/octet-stream')
  })

  it('only the app origin (or the dev server while developing) may call the IPC', () => {
    const prod = makeTrustedCheck({ devUrl: null })
    expect(prod('omni-app://app/index.html')).toBe(true)
    for (const u of ['file:///C:/x/index.html', 'omni-app://evil/index.html', 'omni-preview://abc/index.html', 'https://claude.ai/', 'http://localhost:5173/', 'about:blank', '', 'omni-app:/app/x']) expect(prod(u), u).toBe(false)
    const dev = makeTrustedCheck({ devUrl: 'http://localhost:5173' })
    expect(dev('http://localhost:5173/')).toBe(true); expect(dev('http://localhost:5174/')).toBe(false); expect(dev('omni-app://app/index.html')).toBe(false)
  })
})
