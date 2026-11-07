import { describe, it, expect, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createFiles, kindOf, looksBinary, LIMITS, type FilesService } from '../../src/main/services/files'
import { createPreviews, createWatcher, PREVIEW_CSP } from '../../src/main/services/previews'

const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).$client
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let db: Db
let root: string
let files: FilesService
const dirOf = () => root

beforeEach(() => {
  db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
  root = mkdtempSync(join(tmpdir(), 'omni-files-'))
  raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','',?,'',0,1,1)").run(root)
  raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p2','Other','',?,'',0,1,1)").run(mkdtempSync(join(tmpdir(), 'omni-files2-')))
  files = createFiles(db, createAudit(db), dirOf)
  writeFileSync(join(root, 'a.txt', ), 'hello\n'); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src', 'main.ts'), 'export const x = 1\n')
  mkdirSync(join(root, '.git')); mkdirSync(join(root, 'node_modules')); mkdirSync(join(root, '.omnidesk'))
})

describe('listing and reading', () => {
  it('lists folders first, hides .git / node_modules / .omnidesk, and refuses escapes', () => {
    const names = files.list('p').map((e) => e.name)
    expect(names).toEqual(['src', 'a.txt'])
    expect(files.list('p', 'src').map((e) => e.name)).toEqual(['main.ts'])
    expect(() => files.list('p', '..')).toThrow(/escapes/)
    expect(() => files.list('p', '.git')).toThrow(/\.git/)
    expect(() => files.read('p', '../x.txt')).toThrow(/escapes/)
  })
  it('classifies text, images, pdf, binary and oversize files', () => {
    expect(files.read('p', 'a.txt')).toMatchObject({ kind: 'text', text: 'hello\n' })
    writeFileSync(join(root, 'p.png'), Buffer.from([137, 80, 78, 71, 0, 1])); expect(files.read('p', 'p.png')).toMatchObject({ kind: 'image', mime: 'image/png', base64: expect.any(String) })
    writeFileSync(join(root, 'd.pdf'), Buffer.from('%PDF-1.4')); expect(files.read('p', 'd.pdf')).toMatchObject({ kind: 'pdf' })
    writeFileSync(join(root, 'x.bin'), Buffer.from([1, 0, 2])); expect(files.read('p', 'x.bin')).toMatchObject({ kind: 'binary' })
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(LIMITS.text + 1)); expect(files.read('p', 'big.txt')).toMatchObject({ tooLarge: true })
    expect(files.read('p', 'big.txt').text).toBeUndefined()
  })
  it('kind and binary detection helpers', () => {
    expect([kindOf('a.html'), kindOf('b.md'), kindOf('c.png'), kindOf('d.pdf'), kindOf('e.json'), kindOf('f.ts'), kindOf('g.exe')]).toEqual(['html', 'markdown', 'image', 'pdf', 'data', 'code', 'other'])
    expect(looksBinary(Buffer.from([65, 0, 66]))).toBe(true); expect(looksBinary(Buffer.from('plain'))).toBe(false)
  })
})

describe('saving, change detection and version history', () => {
  it('saves atomically, snapshots the previous content, and returns the new mtime', () => {
    const r1 = files.read('p', 'a.txt')
    const w = files.write('p', 'a.txt', 'v2\n', { expectedMtime: r1.mtime })
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v2\n'); expect(w.mtime).toBeGreaterThan(0)
    const v = files.versions('p', 'a.txt'); expect(v).toHaveLength(1); expect(v[0]).toMatchObject({ source: 'edit', size: 6 })
    expect(files.version(v[0].id).content).toBe('hello\n')
    expect(existsSync(join(root, '.omnidesk-tmp'))).toBe(false)
  })
  it('refuses to overwrite a file that changed on disk after it was opened, unless forced', async () => {
    const opened = files.read('p', 'a.txt')
    await sleep(20); writeFileSync(join(root, 'a.txt'), 'changed elsewhere\n')
    expect(() => files.write('p', 'a.txt', 'mine\n', { expectedMtime: opened.mtime })).toThrow(/CHANGED_ON_DISK/)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('changed elsewhere\n')
    files.write('p', 'a.txt', 'mine\n', { expectedMtime: opened.mtime, force: true })
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('mine\n')
    expect(files.version(files.versions('p', 'a.txt')[0].id).content).toBe('changed elsewhere\n') // even the forced-over content is kept
  })
  it('restore brings back an old version and snapshots what it replaced; identical content is not re-snapshotted', () => {
    files.write('p', 'a.txt', 'v2\n'); files.write('p', 'a.txt', 'v3\n')
    const vs = files.versions('p', 'a.txt'); expect(vs.map((v) => files.version(v.id).content)).toEqual(['v2\n', 'hello\n'])
    const r = files.restore(vs[1].id)
    expect(readFileSync(join(root, r.path), 'utf8')).toBe('hello\n')
    expect(files.version(files.versions('p', 'a.txt')[0].id)).toMatchObject({ content: 'v3\n', source: 'restore' })
    files.write('p', 'a.txt', 'hello\n'); files.write('p', 'a.txt', 'again\n')
    const dup = files.versions('p', 'a.txt').filter((v) => files.version(v.id).content === 'hello\n')
    expect(dup.length).toBeLessThanOrEqual(2)
  })
  it(`keeps only the newest ${LIMITS.versionsPerFile} versions per file`, () => {
    for (let i = 0; i < LIMITS.versionsPerFile + 8; i++) files.write('p', 'a.txt', `rev ${i}\n`)
    expect(files.versions('p', 'a.txt')).toHaveLength(LIMITS.versionsPerFile)
  })
  it('snapshotBeforeApply keeps what an approved agent change is about to replace', () => {
    files.snapshotBeforeApply('p', ['a.txt', 'missing.txt', '../escape'])
    expect(files.versions('p', 'a.txt')[0]).toMatchObject({ source: 'agent' })
  })
  it('never writes into .git or outside the project, and rejects oversize content', () => {
    expect(() => files.write('p', '.git/config', 'x')).toThrow(/\.git/)
    expect(() => files.write('p', '../evil.txt', 'x')).toThrow(/escapes/)
    expect(() => files.write('p', 'big.txt', 'x'.repeat(LIMITS.text + 1))).toThrow(/too large/)
  })
})

describe('search', () => {
  it('finds filenames and content lines, skipping hidden folders', () => {
    writeFileSync(join(root, 'node_modules', 'dep.js'), 'hello from dep')
    const hits = files.search('p', 'hello')
    expect(hits.map((h) => `${h.path}${h.line ? ':' + h.line : ''}`)).toEqual(['a.txt:1'])
    expect(files.search('p', 'main').map((h) => h.path)).toEqual(['src/main.ts'])
    expect(files.search('p', '   ')).toEqual([])
  })
})

describe('artifacts and export', () => {
  it('registers a project file as an artifact once, and reports when it goes missing', () => {
    const id = files.addArtifact('p', 'src/main.ts', 'Main')
    expect(files.addArtifact('p', 'src\\main.ts')).toBe(id)
    expect(files.listArtifacts('p')[0]).toMatchObject({ name: 'Main', kind: 'code', exists: true, source: 'user' })
    expect(() => files.addArtifact('p', 'nope.txt')).toThrow(/does not exist/)
    writeFileSync(join(root, 'src', 'main.ts'), ''); execFileSync('node', ['-e', `require('fs').rmSync(${JSON.stringify(join(root, 'src', 'main.ts'))})`])
    expect(files.listArtifacts('p')[0].exists).toBe(false)
    files.removeArtifact(id); expect(files.listArtifacts('p')).toEqual([])
  })
  it('creates a Markdown artifact from text under .omnidesk, keeps it out of git, and never clobbers', () => {
    execFileSync('git', ['init', '-q', root])
    const a = files.createFromText('p', 'Research Notes!', '# Notes')
    const b = files.createFromText('p', 'Research Notes!', '# Notes 2')
    expect(a.path).toBe('.omnidesk/artifacts/research-notes.md'); expect(b.path).toBe('.omnidesk/artifacts/research-notes-2.md')
    expect(readFileSync(join(root, a.path), 'utf8')).toBe('# Notes')
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).not.toContain('.omnidesk')
    expect(files.listArtifacts('p').map((x) => x.kind)).toEqual(['markdown', 'markdown'])
  })
  it('exports artifacts into a folder without overwriting anything', () => {
    files.addArtifact('p', 'a.txt'); const ids = files.listArtifacts('p').map((a) => a.id)
    const out = mkdtempSync(join(tmpdir(), 'omni-out-'))
    writeFileSync(join(out, 'a.txt'), 'precious')
    expect(files.exportArtifacts(ids, out)).toBe(1)
    expect(readFileSync(join(out, 'a.txt'), 'utf8')).toBe('precious'); expect(readFileSync(join(out, 'a (2).txt'), 'utf8')).toBe('hello\n')
  })
  it('copyOut copies one file and refuses folders', () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'omni-out-')), 'copy.txt')
    files.copyOut('p', 'a.txt', dest); expect(readFileSync(dest, 'utf8')).toBe('hello\n')
    expect(() => files.copyOut('p', 'src', dest)).toThrow(/Not a file/)
  })
})

describe('sandboxed preview protocol', () => {
  const previews = () => createPreviews(dirOf === undefined ? () => '' : (id) => (id === 'p' ? root : raw === undefined ? '' : otherRoot()))
  const otherRoot = () => (db as unknown as { $client: { prepare(s: string): { get(...a: unknown[]): { directory: string } } } }).$client.prepare("select directory from projects where id='p2'").get().directory
  it('serves project files with a locked-down CSP, from an unguessable per-project host', () => {
    writeFileSync(join(root, 'index.html'), '<h1>hi</h1><script src="app.js"></script>'); writeFileSync(join(root, 'app.js'), 'console.log(1)')
    const p = previews(); const url = p.urlFor('p', 'index.html')
    expect(url).toMatch(/^omni-preview:\/\/[0-9a-f]{32}\/index\.html$/)
    const r = p.handle(url)
    expect(r.status).toBe(200); expect(r.headers['Content-Type']).toContain('text/html'); expect(String(r.body)).toContain('<h1>hi</h1>')
    expect(r.headers['Content-Security-Policy']).toBe(PREVIEW_CSP); expect(PREVIEW_CSP).toContain("connect-src 'none'"); expect(PREVIEW_CSP).toContain("default-src 'self'")
    expect(p.handle(url.replace('index.html', 'app.js')).headers['Content-Type']).toContain('javascript')
    expect(p.urlFor('p', 'x')).toBe(url.replace('index.html', 'x'))                  // stable per project
    expect(p.urlFor('p2', 'x').split('/')[2]).not.toBe(url.split('/')[2])             // different project, different host
  })
  it('blocks traversal, internal folders, unknown hosts and non-GET methods; every response carries the CSP', () => {
    const p = previews(); const base = p.urlFor('p', 'a.txt').replace('/a.txt', '')
    for (const bad of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%5Csecret.txt', '/.git/config', '/.omnidesk/x']) { const r = p.handle(base + bad); expect([403, 404]).toContain(r.status); expect(r.headers['Content-Security-Policy']).toBe(PREVIEW_CSP) }
    expect(p.handle('omni-preview://ffffffffffffffffffffffffffffffff/a.txt').status).toBe(404)
    expect(p.handle(base + '/a.txt', 'POST').status).toBe(405)
    expect(p.handle(base + '/a.txt').status).toBe(200)
    expect(p.handle(base + '/missing.html').status).toBe(404)
  })
  it('a directory serves its index.html', () => {
    mkdirSync(join(root, 'site')); writeFileSync(join(root, 'site', 'index.html'), 'IDX')
    const p = previews(); expect(String(p.handle(p.urlFor('p', 'site')).body)).toBe('IDX')
  })
})

describe('change watcher', () => {
  it('reports changed project paths (debounced), ignoring internal folders and temp files', async () => {
    const seen: string[][] = []
    const w = createWatcher(dirOf, (_id, paths) => seen.push(paths))
    w.watch('p')
    await sleep(100)
    writeFileSync(join(root, 'a.txt'), 'changed'); writeFileSync(join(root, '.omnidesk', 'x.md'), 'ignored'); writeFileSync(join(root, 'node_modules', 'y.js'), 'ignored')
    for (let i = 0; i < 40 && seen.length === 0; i++) await sleep(100)
    w.stop()
    const all = seen.flat()
    expect(all).toContain('a.txt'); expect(all.some((p) => p.includes('.omnidesk') || p.includes('node_modules'))).toBe(false)
  })
})
