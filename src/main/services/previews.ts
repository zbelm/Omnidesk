import { randomBytes } from 'node:crypto'
import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { extname, join } from 'node:path'
import { resolveInside } from './pathGuard'

export const PREVIEW_SCHEME = 'omni-preview'

/**
 * Applied to EVERY response of the preview protocol. Together with the iframe's `sandbox="allow-scripts"` (opaque origin,
 * no same-origin access, no top navigation, no popups, no forms) this means a previewed page can run its own scripts and
 * load its own project files, but cannot call the network, reach OmniDesk, or leave its folder.
 */
export const PREVIEW_CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "media-src 'self' data: blob:", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'self'"
].join('; ')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm'
}

export function createPreviews(projectDir: (projectId: string) => string) {
  const tokenByProject = new Map<string, string>()
  const projectByToken = new Map<string, string>()

  return {
    /** One unguessable host per project, so a previewed page cannot even address another project's files. */
    urlFor(projectId: string, rel: string): string {
      let t = tokenByProject.get(projectId)
      if (!t) { t = randomBytes(16).toString('hex'); tokenByProject.set(projectId, t); projectByToken.set(t, projectId) }
      return `${PREVIEW_SCHEME}://${t}/${rel.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')}`
    },

    handle(rawUrl: string, method = 'GET'): { status: number; headers: Record<string, string>; body: Buffer | string } {
      const headers: Record<string, string> = { 'Content-Security-Policy': PREVIEW_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
      if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers, body: 'Method not allowed' }
      try {
        const u = new URL(rawUrl)
        const projectId = projectByToken.get(u.hostname)
        if (!projectId) return { status: 404, headers, body: 'Unknown preview' }
        const rel = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
        if (/(^|[\\/])\.(git|omnidesk)([\\/]|$)/.test(rel)) return { status: 403, headers, body: 'Forbidden' }
        let file = resolveInside(projectDir(projectId), rel) // throws if it escapes the project
        if (statSync(file).isDirectory()) file = join(file, 'index.html')
        const body = readFileSync(file)
        return { status: 200, headers: { ...headers, 'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' }, body }
      } catch (e) {
        const msg = (e as Error).message
        return { status: /escapes|Absolute/.test(msg) ? 403 : 404, headers, body: /escapes|Absolute/.test(msg) ? 'Forbidden' : 'Not found' }
      }
    }
  }
}
export type PreviewsService = ReturnType<typeof createPreviews>

/** Reports (debounced) which project-relative paths changed. Used to tell the user a file changed under them. */
export function createWatcher(projectDir: (projectId: string) => string, onChange: (projectId: string, paths: string[]) => void) {
  let current: { projectId: string; w: FSWatcher } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const pending = new Set<string>()
  const stop = () => { current?.w.close(); current = null; if (timer) clearTimeout(timer); timer = null; pending.clear() }
  return {
    watch(projectId: string | null): void {
      stop()
      if (!projectId) return
      const root = projectDir(projectId)
      try {
        const w = watch(root, { recursive: true }, (_evt, filename) => {
          if (!filename) return
          const rel = String(filename).replace(/\\/g, '/')
          if (/(^|\/)(\.git|node_modules|\.omnidesk)(\/|$)/.test(rel) || /\.omnidesk-\d+-\d+\.tmp$/.test(rel)) return
          pending.add(rel)
          timer ??= setTimeout(() => { const paths = [...pending]; pending.clear(); timer = null; onChange(projectId, paths) }, 250)
        })
        w.on('error', () => stop())
        current = { projectId, w }
      } catch { /* folder not watchable: the UI just won't get live updates */ }
    },
    stop
  }
}
