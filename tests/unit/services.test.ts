import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createSettings } from '../../src/main/services/settings'
import { createSecrets, type Cipher } from '../../src/main/services/secrets'
import { createProjects } from '../../src/main/services/projects'
import { resolveInside } from '../../src/main/services/pathGuard'
import { contract } from '../../src/shared/contract'

const fakeCipher = (available = true): Cipher => ({
  isAvailable: () => available,
  encrypt: (p) => Buffer.from('enc:' + Buffer.from(p).toString('base64')),
  decrypt: (d) => Buffer.from(d.toString().slice(4), 'base64').toString()
})

let db: Db
beforeEach(() => { db = openDb(':memory:', resolve(__dirname, '../../drizzle')) })

describe('settings', () => {
  it('returns defaults and persists updates', () => {
    const s = createSettings(db)
    expect(s.get().theme).toBe('dark')
    expect(s.update({ theme: 'light' }).theme).toBe('light')
    expect(s.get().theme).toBe('light')
  })
})

describe('secrets', () => {
  it('round-trips and stores only ciphertext', () => {
    const s = createSecrets(db, fakeCipher())
    s.set('provider:openai', 'sk-test-123')
    expect(s.has('provider:openai')).toBe(true)
    expect(s.get('provider:openai')).toBe('sk-test-123')
    const client = (db as unknown as { $client: { prepare(sql: string): { get(): unknown } } }).$client
    const raw = client.prepare('select ciphertext from secrets').get() as { ciphertext: Buffer }
    expect(raw.ciphertext.toString()).not.toContain('sk-test-123')
    s.delete('provider:openai')
    expect(s.has('provider:openai')).toBe(false)
  })
  it('refuses to store when encryption is unavailable', () => {
    expect(() => createSecrets(db, fakeCipher(false)).set('x', 'y')).toThrow(/unavailable/)
  })
})

describe('pathGuard', () => {
  it('allows inside paths and blocks traversal and absolute paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'omni-'))
    mkdirSync(join(root, 'a'))
    expect(resolveInside(root, 'a')).toContain('a')
    expect(() => resolveInside(root, '..')).toThrow(/escapes/)
    expect(() => resolveInside(root, 'a/../../x')).toThrow(/escapes/)
    expect(() => resolveInside(root, 'C:\\Windows')).toThrow(/Absolute/)
  })
  it('blocks a sibling directory sharing the same name prefix', () => {
    const base = mkdtempSync(join(tmpdir(), 'omni-'))
    mkdirSync(join(base, 'proj')); mkdirSync(join(base, 'proj-evil'))
    expect(() => resolveInside(join(base, 'proj'), '../proj-evil')).toThrow(/escapes/)
  })
  it('blocks symlinks that point outside the root', () => {
    const base = mkdtempSync(join(tmpdir(), 'omni-'))
    mkdirSync(join(base, 'proj')); mkdirSync(join(base, 'outside'))
    try { symlinkSync(join(base, 'outside'), join(base, 'proj', 'link'), 'junction') } catch { return }
    expect(() => resolveInside(join(base, 'proj'), 'link')).toThrow(/escapes/)
  })
})

describe('projects', () => {
  it('supports create, update, archive, listFiles and confirmed delete', () => {
    const audit = createAudit(db)
    const svc = createProjects(db, audit)
    const dir = mkdtempSync(join(tmpdir(), 'omni-'))
    writeFileSync(join(dir, 'a.txt'), 'hi'); mkdirSync(join(dir, 'sub'))
    const p = svc.create({ name: 'Site', directory: dir })
    expect(svc.list()).toHaveLength(1)
    expect(svc.update(p.id, { instructions: 'Use React' }).instructions).toBe('Use React')
    expect(svc.listFiles(p.id).map((f) => f.name)).toEqual(['sub', 'a.txt'])
    expect(() => svc.listFiles(p.id, '..')).toThrow(/escapes/)
    svc.archive(p.id, true)
    expect(svc.list()).toHaveLength(0)
    expect(svc.list(true)).toHaveLength(1)
    expect(() => svc.delete(p.id, 'wrong')).toThrow(/does not match/)
    svc.delete(p.id, 'Site')
    expect(svc.list(true)).toHaveLength(0)
    expect(audit.list().map((a) => a.action)).toContain('project.delete')
  })
  it('rejects a missing directory', () => {
    expect(() => createProjects(db, createAudit(db)).create({ name: 'x', directory: 'C:\\does\\not\\exist' })).toThrow(/does not exist/)
  })
})

describe('ipc contract', () => {
  it('rejects malformed input', () => {
    expect(contract['projects:create'].input.safeParse({ name: '', directory: 'x' }).success).toBe(false)
    expect(contract['secrets:set'].input.safeParse({ provider: 'evil', value: 'k' }).success).toBe(false)
    expect(contract['settings:update'].input.safeParse({ theme: 'neon' }).success).toBe(false)
  })
})
