import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import type { Db } from '../db'
import { artifacts, fileVersions } from '../db/schema'
import type { Audit } from './audit'
import { resolveInside } from './pathGuard'

export const LIMITS = { text: 2 * 1024 * 1024, binary: 25 * 1024 * 1024, versionChars: 1024 * 1024, versionsPerFile: 30, searchFileBytes: 200 * 1024, searchResults: 200 }

const HIDDEN = new Set(['.git', 'node_modules', '.omnidesk'])
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon' }
const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.log', '.xml', '.html', '.htm', '.css', '.scss', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.sh', '.ps1', '.bat', '.sql', '.ini', '.env', '.gitignore', '.svelte', '.vue'])

export type FileKind = 'text' | 'image' | 'pdf' | 'binary'
export type ArtifactKind = 'html' | 'markdown' | 'code' | 'image' | 'pdf' | 'data' | 'other'

export const toRel = (p: string): string => p.replace(/\\/g, '/').replace(/^\/+/, '')
const isGit = (rel: string) => /(^|\/)\.git(\/|$)/.test(rel)

export function kindOf(path: string): ArtifactKind {
  const e = extname(path).toLowerCase()
  if (e === '.html' || e === '.htm') return 'html'
  if (e === '.md' || e === '.markdown') return 'markdown'
  if (IMAGE_MIME[e]) return 'image'
  if (e === '.pdf') return 'pdf'
  if (['.json', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.toml'].includes(e)) return 'data'
  if (TEXT_EXT.has(e)) return 'code'
  return 'other'
}

/** Looks at the first bytes: a NUL means binary. */
export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

export interface DirEntry { name: string; isDir: boolean; size: number; mtime: number }
export interface ReadResult {
  kind: FileKind; mime: string; size: number; mtime: number
  text?: string; base64?: string; tooLarge?: boolean
}

export function createFiles(db: Db, audit: Audit, projectDir: (projectId: string) => string) {
  const abs = (projectId: string, rel: string) => {
    const r = toRel(rel)
    if (isGit(r)) throw new Error('The .git folder is not accessible here.')
    return { rel: r, abs: resolveInside(projectDir(projectId), r) }
  }

  function snapshot(projectId: string, rel: string, content: string, source: 'edit' | 'agent' | 'restore'): void {
    if (content.length > LIMITS.versionChars) return
    const last = db.select().from(fileVersions).where(and(eq(fileVersions.projectId, projectId), eq(fileVersions.path, rel))).orderBy(desc(fileVersions.id)).limit(1).get()
    if (last && last.content === content) return // identical to the newest snapshot: nothing new to keep
    db.insert(fileVersions).values({ projectId, path: rel, content, size: Buffer.byteLength(content), source, at: Date.now() }).run()
    const old = db.select({ id: fileVersions.id }).from(fileVersions).where(and(eq(fileVersions.projectId, projectId), eq(fileVersions.path, rel))).orderBy(desc(fileVersions.id)).limit(1_000_000).offset(LIMITS.versionsPerFile).all()
    if (old.length) db.delete(fileVersions).where(inArray(fileVersions.id, old.map((o) => o.id))).run()
  }

  function atomicWrite(target: string, data: string | Buffer): void {
    mkdirSync(dirname(target), { recursive: true })
    const tmp = join(dirname(target), `.omnidesk-${process.pid}-${Date.now()}.tmp`)
    writeFileSync(tmp, data)
    renameSync(tmp, target)
  }

  /** Keeps the project's internal folder out of git without touching the user's .gitignore. */
  function excludeFromGit(root: string): void {
    const exclude = join(root, '.git', 'info', 'exclude')
    try {
      if (!existsSync(join(root, '.git'))) return
      mkdirSync(dirname(exclude), { recursive: true })
      const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
      if (!/^\.omnidesk\/?$/m.test(cur)) appendFileSync(exclude, `${cur.endsWith('\n') || cur === '' ? '' : '\n'}.omnidesk/\n`)
    } catch { /* best effort */ }
  }

  const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact'

  return {
    list(projectId: string, rel = ''): DirEntry[] {
      const { abs: dir } = abs(projectId, rel)
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => !HIDDEN.has(e.name))
        .map((e) => {
          let size = 0; let mtime = 0
          try { const st = statSync(join(dir, e.name)); size = e.isFile() ? st.size : 0; mtime = st.mtimeMs } catch { /* unreadable entry */ }
          return { name: e.name, isDir: e.isDirectory(), size, mtime }
        })
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
    },

    read(projectId: string, rel: string): ReadResult {
      const { abs: file } = abs(projectId, rel)
      const st = statSync(file)
      if (!st.isFile()) throw new Error('Not a file')
      const ext = extname(file).toLowerCase()
      const base = { size: st.size, mtime: st.mtimeMs }
      if (IMAGE_MIME[ext]) {
        if (st.size > LIMITS.binary) return { kind: 'image', mime: IMAGE_MIME[ext], ...base, tooLarge: true }
        return { kind: 'image', mime: IMAGE_MIME[ext], ...base, base64: readFileSync(file).toString('base64') }
      }
      if (ext === '.pdf') {
        if (st.size > LIMITS.binary) return { kind: 'pdf', mime: 'application/pdf', ...base, tooLarge: true }
        return { kind: 'pdf', mime: 'application/pdf', ...base, base64: readFileSync(file).toString('base64') }
      }
      if (st.size > LIMITS.text) return { kind: TEXT_EXT.has(ext) ? 'text' : 'binary', mime: 'text/plain', ...base, tooLarge: true }
      const buf = readFileSync(file)
      if (looksBinary(buf)) return { kind: 'binary', mime: 'application/octet-stream', ...base }
      return { kind: 'text', mime: 'text/plain', ...base, text: buf.toString('utf8') }
    },

    /** Saves text. If the file changed on disk since it was opened (`expectedMtime`), refuses unless `force` is set. */
    write(projectId: string, rel: string, content: string, opts: { expectedMtime?: number; force?: boolean } = {}): { mtime: number } {
      if (Buffer.byteLength(content) > LIMITS.text) throw new Error('File is too large to save here (2 MB limit).')
      const { rel: r, abs: file } = abs(projectId, rel)
      if (existsSync(file)) {
        const st = statSync(file)
        if (!st.isFile()) throw new Error('Not a file')
        if (!opts.force && opts.expectedMtime !== undefined && Math.abs(st.mtimeMs - opts.expectedMtime) > 1) {
          throw new Error('CHANGED_ON_DISK: this file changed on disk after you opened it. Reload it, or save again to overwrite.')
        }
        const before = readFileSync(file)
        if (!looksBinary(before)) snapshot(projectId, r, before.toString('utf8'), 'edit')
      }
      atomicWrite(file, content)
      audit.log('user', 'file.save', `${projectId}:${r}`)
      return { mtime: statSync(file).mtimeMs }
    },

    /** Called before approved agent changes overwrite files, so the previous content can be restored. */
    snapshotBeforeApply(projectId: string, rels: string[]): void {
      for (const rel of rels) {
        try {
          const { rel: r, abs: file } = abs(projectId, rel)
          if (!existsSync(file) || !statSync(file).isFile()) continue
          const buf = readFileSync(file)
          if (!looksBinary(buf)) snapshot(projectId, r, buf.toString('utf8'), 'agent')
        } catch { /* a file we cannot read simply gets no snapshot */ }
      }
    },

    versions(projectId: string, rel: string) {
      const { rel: r } = abs(projectId, rel)
      return db.select({ id: fileVersions.id, at: fileVersions.at, size: fileVersions.size, source: fileVersions.source }).from(fileVersions)
        .where(and(eq(fileVersions.projectId, projectId), eq(fileVersions.path, r))).orderBy(desc(fileVersions.id)).all()
    },
    version(id: number) {
      const v = db.select().from(fileVersions).where(eq(fileVersions.id, id)).get()
      if (!v) throw new Error('Version not found')
      return { id: v.id, projectId: v.projectId, path: v.path, content: v.content, at: v.at, source: v.source }
    },
    restore(id: number): { mtime: number; path: string } {
      const v = db.select().from(fileVersions).where(eq(fileVersions.id, id)).get()
      if (!v) throw new Error('Version not found')
      const { abs: file } = abs(v.projectId, v.path)
      if (existsSync(file)) { const cur = readFileSync(file); if (!looksBinary(cur)) snapshot(v.projectId, v.path, cur.toString('utf8'), 'restore') }
      atomicWrite(file, v.content)
      audit.log('user', 'file.restore', `${v.projectId}:${v.path} (version ${id})`)
      return { mtime: statSync(file).mtimeMs, path: v.path }
    },

    copyOut(projectId: string, rel: string, dest: string): void {
      const { abs: file } = abs(projectId, rel)
      if (!statSync(file).isFile()) throw new Error('Not a file')
      copyFileSync(file, dest)
      audit.log('user', 'file.export', `${projectId}:${toRel(rel)}`)
    },

    /** Filename and content search inside a project (text files only, size-capped). */
    search(projectId: string, query: string): { path: string; line?: number; text?: string }[] {
      const q = query.trim().toLowerCase()
      if (!q) return []
      const root = abs(projectId, '').abs
      const out: { path: string; line?: number; text?: string }[] = []
      const walk = (dir: string, rel: string): void => {
        if (out.length >= LIMITS.searchResults) return
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (HIDDEN.has(e.name) || out.length >= LIMITS.searchResults) continue
          const r = rel ? `${rel}/${e.name}` : e.name
          const p = join(dir, e.name)
          if (e.isDirectory()) { walk(p, r); continue }
          if (!e.isFile()) continue
          if (e.name.toLowerCase().includes(q)) out.push({ path: r })
          try {
            if (statSync(p).size > LIMITS.searchFileBytes || !TEXT_EXT.has(extname(e.name).toLowerCase())) continue
            const lines = readFileSync(p, 'utf8').split(/\r?\n/)
            for (let i = 0; i < lines.length && out.length < LIMITS.searchResults; i++) if (lines[i].toLowerCase().includes(q)) { out.push({ path: r, line: i + 1, text: lines[i].trim().slice(0, 200) }); if (out.filter((o) => o.path === r && o.line).length >= 5) break }
          } catch { /* unreadable file: skip */ }
        }
      }
      walk(root, '')
      return out
    },

    // ------------------------------------------------------------ artifacts
    listArtifacts(projectId?: string) {
      const rows = db.select().from(artifacts).orderBy(desc(artifacts.createdAt)).all().filter((a) => !projectId || a.projectId === projectId)
      return rows.map((a) => {
        let exists = false; let mtime: number | null = null
        try { const st = statSync(resolveInside(projectDir(a.projectId), a.path)); exists = st.isFile(); mtime = st.mtimeMs } catch { /* missing or project gone */ }
        return { id: a.id, projectId: a.projectId, name: a.name, path: a.path, kind: a.kind as ArtifactKind, source: a.source as 'user' | 'workflow', createdAt: a.createdAt, exists, mtime }
      })
    },
    addArtifact(projectId: string, rel: string, name?: string, source: 'user' | 'workflow' = 'user') {
      const { rel: r, abs: file } = abs(projectId, rel)
      if (!existsSync(file) || !statSync(file).isFile()) throw new Error('That file does not exist.')
      const dup = db.select().from(artifacts).where(and(eq(artifacts.projectId, projectId), eq(artifacts.path, r))).get()
      if (dup) return dup.id
      const id = randomUUID()
      db.insert(artifacts).values({ id, projectId, name: (name ?? basename(r)).trim() || basename(r), path: r, kind: kindOf(r), source, createdAt: Date.now() }).run()
      audit.log('user', 'artifact.add', `${projectId}:${r}`)
      return id
    },
    removeArtifact(id: string): void {
      db.delete(artifacts).where(eq(artifacts.id, id)).run()
      audit.log('user', 'artifact.remove', id) // the file itself is never deleted
    },
    /** Saves text (e.g. a workflow step's output) as a Markdown file under .omnidesk/artifacts and registers it. */
    createFromText(projectId: string, name: string, content: string, source: 'user' | 'workflow' = 'workflow'): { id: string; path: string } {
      const root = abs(projectId, '').abs
      excludeFromGit(root)
      let rel = `.omnidesk/artifacts/${slug(name)}.md`
      for (let n = 2; existsSync(join(root, rel)); n++) rel = `.omnidesk/artifacts/${slug(name)}-${n}.md`
      atomicWrite(join(root, rel), content)
      const id = randomUUID()
      db.insert(artifacts).values({ id, projectId, name: name.trim() || 'Artifact', path: rel, kind: 'markdown', source, createdAt: Date.now() }).run()
      audit.log('user', 'artifact.create', `${projectId}:${rel}`)
      return { id, path: rel }
    },
    /** Copies the chosen artifacts' files into a folder. Never overwrites: name clashes get a numeric suffix. */
    exportArtifacts(ids: string[], destDir: string): number {
      let copied = 0
      mkdirSync(destDir, { recursive: true })
      for (const a of db.select().from(artifacts).where(inArray(artifacts.id, ids)).all()) {
        const src = resolveInside(projectDir(a.projectId), a.path)
        if (!existsSync(src)) continue
        let target = join(destDir, basename(a.path)); const ext = extname(target); const stem = basename(target, ext)
        for (let n = 2; existsSync(target); n++) target = join(destDir, `${stem} (${n})${ext}`)
        copyFileSync(src, target); copied++
      }
      audit.log('user', 'artifact.export', `${copied} file(s)`)
      return copied
    },
    pruneOldVersions(before: number): void { db.delete(fileVersions).where(lt(fileVersions.at, before)).run() }
  }
}
export type FilesService = ReturnType<typeof createFiles>
