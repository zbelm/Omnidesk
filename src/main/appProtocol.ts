import { extname, resolve, sep } from 'node:path'

/**
 * The app's own UI is served from a private `omni-app://app/` scheme instead of `file://`.
 * Release builds turn off Electron's "file protocol extra privileges" fuse (so a page loaded from disk cannot read other
 * local files); without those privileges `file://` pages cannot even load their own ES modules, and this scheme is the proper replacement.
 */
export const APP_SCHEME = 'omni-app'
export const APP_HOST = 'app'
export const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8'
}
export const mimeFor = (file: string) => MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'

/**
 * Maps a request URL to a file inside `root`, or null if the URL is not ours / is not a plain file path.
 * Only the exact host, no query-driven behaviour, no traversal, no encoded separators, no NUL, no dotfiles.
 */
export function resolveAppFile(root: string, rawUrl: string): string | null {
  let u: URL
  try { u = new URL(rawUrl) } catch { return null }
  if (u.protocol !== `${APP_SCHEME}:` || u.hostname !== APP_HOST) return null
  let rel: string
  try { rel = decodeURIComponent(u.pathname) } catch { return null }
  if (rel === '/' || rel === '') rel = '/index.html'
  if (rel.includes('\0') || rel.includes('\\') || rel.includes('..') || rel.split('/').some((p) => p.startsWith('.'))) return null
  const base = resolve(root)
  const full = resolve(base, '.' + rel)
  if (!full.toLowerCase().startsWith((base.endsWith(sep) ? base : base + sep).toLowerCase())) return null
  return full
}

/** True for pages that may call the app's IPC: the dev server in development, otherwise only our own app origin. */
export function makeTrustedCheck(opts: { devUrl?: string | null }): (url: string) => boolean {
  return (url) => {
    if (opts.devUrl) return url.startsWith(opts.devUrl)
    try { const u = new URL(url); return u.protocol === `${APP_SCHEME}:` && u.hostname === APP_HOST } catch { return false }
  }
}
