import { describe, it, expect, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitWorktree, dirtyPaths, hasCommits, initWithBaseline, isInsideRepo, snapshotCommit, worktreeAdd, worktreeRemove } from '../../src/main/orchestrator/git'
import { applyFiles, reviewFiles } from '../../src/main/orchestrator/review'
import { buildSystem, buildTask, clipOutput, LIMITS, readSharedFiles } from '../../src/main/services/context'

const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const write = (dir: string, rel: string, content: string | Buffer) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), content) }
// This machine has core.autocrlf=true, so text is compared with line endings normalised (a dedicated test covers CRLF behaviour).
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8').replace(/\r\n/g, '\n')

let repo: string
let wt: string
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'omni-git-'))
  wt = mkdtempSync(join(tmpdir(), 'omni-wt-'))
  sh(repo, 'init', '-q')
  sh(repo, 'config', 'user.name', 'T'); sh(repo, 'config', 'user.email', 't@t')
  write(repo, 'a.txt', 'line1\nline2\n'); write(repo, 'sub/b.txt', 'bee\n'); write(repo, 'gone.txt', 'delete me\n')
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init')
})

/** Starts an "agent": snapshot the project, make a worktree, return helpers. */
async function startAgent(name: string) {
  const base = await snapshotCommit(repo)
  const dir = join(wt, name)
  await worktreeAdd(repo, dir, `omni/${name}`, base)
  return { base, dir, finish: () => commitWorktree(dir, base, `agent ${name}`) }
}

describe('snapshot + worktree isolation', () => {
  it("captures uncommitted work without touching the user's repo state", async () => {
    write(repo, 'a.txt', 'line1\nline2\nWIP edit\n'); write(repo, 'untracked.txt', 'new\n')
    const state = () => ({ head: sh(repo, 'rev-parse', 'HEAD'), status: sh(repo, 'status', '--porcelain'), index: sh(repo, 'ls-files', '--stage'), userBranches: sh(repo, 'branch', '--list').split('\n').filter((l) => !l.includes('omni/')).join('|') })
    const before = state()
    const a = await startAgent('one')
    expect(read(a.dir, 'a.txt')).toContain('WIP edit')        // the agent sees the user's uncommitted work
    expect(read(a.dir, 'untracked.txt')).toBe('new\n')
    expect(state()).toEqual(before)                           // HEAD, index, status and the user's branches are untouched
    expect(sh(repo, 'branch', '--list', 'omni/*')).toContain('omni/one') // only the agent's own branch is new
  })

  it('agent edits stay in the worktree until applied', async () => {
    const a = await startAgent('one')
    write(a.dir, 'a.txt', 'CHANGED\n')
    expect(read(repo, 'a.txt')).toBe('line1\nline2\n')
    expect(await a.finish()).toBeTruthy()
  })

  it('works on a folder that is not a repo yet, via an explicit baseline', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'omni-plain-'))
    write(plain, 'x.txt', 'x')
    expect(await isInsideRepo(plain)).toBe(false)
    await initWithBaseline(plain)
    expect(await isInsideRepo(plain)).toBe(true); expect(await hasCommits(plain)).toBe(true)
    expect(sh(plain, 'log', '--format=%s')).toBe('OmniDesk baseline')
    expect(await dirtyPaths(plain)).toEqual([])
  })

  it('cleans up worktree and branch', async () => {
    const a = await startAgent('gone')
    await worktreeRemove(repo, a.dir, 'omni/gone')
    expect(existsSync(a.dir)).toBe(false)
    expect(sh(repo, 'branch', '--list', 'omni/*')).toBe('')
  })
})

describe('review: what changed and whether applying would overwrite anything', () => {
  it('lists added / modified / deleted files with patches, flagging binaries', async () => {
    const a = await startAgent('one')
    write(a.dir, 'a.txt', 'line1\nEDITED\n'); write(a.dir, 'new/dir/n.txt', 'hello\n'); rmSync(join(a.dir, 'gone.txt')); write(a.dir, 'bin.dat', Buffer.from([0, 1, 2, 0, 255]))
    const result = (await a.finish())!
    const files = await reviewFiles(repo, a.base, result)
    expect(files.map((f) => `${f.status}:${f.path}`)).toEqual(['modified:a.txt', 'added:bin.dat', 'deleted:gone.txt', 'added:new/dir/n.txt'])
    expect(files.find((f) => f.path === 'a.txt')!.patch).toContain('+EDITED')
    expect(files.find((f) => f.path === 'bin.dat')).toMatchObject({ binary: true, patch: '(binary file)' })
    expect(files.find((f) => f.path === 'a.txt')!.binary).toBe(false)
    expect(files.every((f) => f.conflict === null)).toBe(true)
  })

  it('no changes → no commit', async () => {
    const a = await startAgent('noop')
    expect(await a.finish()).toBeNull()
  })

  it('detects every kind of conflict with the live project', async () => {
    const a = await startAgent('one')
    write(a.dir, 'a.txt', 'agent version\n'); write(a.dir, 'added.txt', 'agent added\n'); rmSync(join(a.dir, 'gone.txt')); write(a.dir, 'sub/b.txt', 'agent bee\n')
    const result = (await a.finish())!
    // meanwhile, in the real project…
    write(repo, 'a.txt', 'user edited a\n')            // modified under the agent
    write(repo, 'added.txt', 'user also made this\n')  // same new filename
    write(repo, 'gone.txt', 'user kept and changed\n') // agent deleted, user changed
    rmSync(join(repo, 'sub/b.txt'))                    // agent modified, user deleted
    const c = Object.fromEntries((await reviewFiles(repo, a.base, result)).map((f) => [f.path, f.conflict]))
    expect(c).toEqual({ 'a.txt': 'modified-in-project', 'added.txt': 'exists-in-project', 'gone.txt': 'modified-in-project', 'sub/b.txt': 'deleted-in-project' })
  })

  it("is not a conflict when the project already holds the agent's exact version", async () => {
    const a = await startAgent('one'); write(a.dir, 'a.txt', 'same\n'); const result = (await a.finish())!
    write(repo, 'a.txt', 'same\n')
    expect((await reviewFiles(repo, a.base, result))[0].conflict).toBeNull()
  })
})

describe('apply: never overwrite silently', () => {
  it('applies clean files and writes added/deleted/nested ones, without committing anything for the user', async () => {
    const a = await startAgent('one')
    write(a.dir, 'a.txt', 'line1\nEDITED\n'); write(a.dir, 'new/n.txt', 'hello\n'); rmSync(join(a.dir, 'gone.txt'))
    const result = (await a.finish())!
    const r = await applyFiles(repo, a.base, result, ['a.txt', 'new/n.txt', 'gone.txt'], new Set())
    expect(r.applied.sort()).toEqual(['a.txt', 'gone.txt', 'new/n.txt']); expect(r.skipped).toEqual([])
    expect(read(repo, 'a.txt')).toBe('line1\nEDITED\n'); expect(read(repo, 'new/n.txt')).toBe('hello\n'); expect(existsSync(join(repo, 'gone.txt'))).toBe(false)
    expect(sh(repo, 'log', '--oneline').split('\n')).toHaveLength(1) // the user's history is untouched; changes are just uncommitted edits
  })

  it('SKIPS a conflicting file unless explicitly told to overwrite it', async () => {
    const a = await startAgent('one'); write(a.dir, 'a.txt', 'agent\n'); write(a.dir, 'sub/b.txt', 'agent bee\n')
    const result = (await a.finish())!
    write(repo, 'a.txt', 'USER WORK\n')
    const r = await applyFiles(repo, a.base, result, ['a.txt', 'sub/b.txt'], new Set())
    expect(r.applied).toEqual(['sub/b.txt']); expect(r.skipped[0]).toMatchObject({ path: 'a.txt', reason: expect.stringContaining('changed in your project') })
    expect(read(repo, 'a.txt')).toBe('USER WORK\n')            // untouched
    const forced = await applyFiles(repo, a.base, result, ['a.txt'], new Set(['a.txt']))
    expect(forced.applied).toEqual(['a.txt']); expect(read(repo, 'a.txt')).toBe('agent\n')
  })

  it('two parallel agents editing the same file: the second is flagged, not clobbered', async () => {
    const a1 = await startAgent('first'); const a2 = await startAgent('second')
    write(a1.dir, 'a.txt', 'from first\n'); write(a2.dir, 'a.txt', 'from second\n'); write(a2.dir, 'only-second.txt', 'ok\n')
    const r1 = (await a1.finish())!; const r2 = (await a2.finish())!
    expect((await applyFiles(repo, a1.base, r1, ['a.txt'], new Set())).applied).toEqual(['a.txt'])
    const second = await reviewFiles(repo, a2.base, r2)
    expect(Object.fromEntries(second.map((f) => [f.path, f.conflict]))).toEqual({ 'a.txt': 'modified-in-project', 'only-second.txt': null })
    const res = await applyFiles(repo, a2.base, r2, ['a.txt', 'only-second.txt'], new Set())
    expect(res.applied).toEqual(['only-second.txt']); expect(read(repo, 'a.txt')).toBe('from first\n')
  })

  it("refuses paths outside the agent's changes and anything under .git", async () => {
    const a = await startAgent('one'); write(a.dir, 'a.txt', 'x\n'); const result = (await a.finish())!
    const r = await applyFiles(repo, a.base, result, ['../outside.txt', '.git/config', 'sub/b.txt'], new Set())
    expect(r.applied).toEqual([]); expect(r.skipped).toHaveLength(3)
  })

  it('preserves binary content exactly', async () => {
    const bytes = Buffer.from([0, 255, 1, 254, 0, 13, 10, 7])
    const a = await startAgent('one'); write(a.dir, 'bin.dat', bytes); const result = (await a.finish())!
    await applyFiles(repo, a.base, result, ['bin.dat'], new Set())
    expect(readFileSync(join(repo, 'bin.dat')).equals(bytes)).toBe(true)
  })

  it("applied text files follow the project's line-ending convention (autocrlf), not raw LF", async () => {
    sh(repo, 'config', 'core.autocrlf', 'true')
    const a = await startAgent('eol'); write(a.dir, 'fresh.txt', 'one\ntwo\n'); const result = (await a.finish())!
    await applyFiles(repo, a.base, result, ['fresh.txt'], new Set())
    expect(readFileSync(join(repo, 'fresh.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
    sh(repo, 'config', 'core.autocrlf', 'false')
    const b = await startAgent('eol2'); write(b.dir, 'plain.txt', 'one\ntwo\n'); const r2 = (await b.finish())!
    await applyFiles(repo, b.base, r2, ['plain.txt'], new Set())
    expect(readFileSync(join(repo, 'plain.txt'), 'utf8')).toBe('one\ntwo\n')
  })

  it('does not report false conflicts for CRLF files when autocrlf is on', async () => {
    sh(repo, 'config', 'core.autocrlf', 'true')
    write(repo, 'win.txt', 'one\r\ntwo\r\n'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'crlf')
    const a = await startAgent('crlf'); write(a.dir, 'win.txt', 'one\r\nTWO\r\n'); const result = (await a.finish())!
    const f = (await reviewFiles(repo, a.base, result)).find((x) => x.path === 'win.txt')!
    expect(f.conflict).toBeNull()
  })
})

describe('context manager', () => {
  const project = { name: 'Site', directory: '', instructions: 'Use React.' }
  it('builds a system prompt and a task with upstream outputs, wrapped and labelled', () => {
    const sys = buildSystem({ role: 'Reviewer', roleGuidance: 'Find bugs.', project })
    expect(sys).toContain('"Reviewer"'); expect(sys).toContain('Use React.'); expect(sys).toContain('Find bugs.')
    const t = buildTask({ role: 'Reviewer', roleGuidance: '', instructions: 'Review it.', project, files: [], filesAsPathsOnly: false, upstream: [{ stepName: 'Build', role: 'Implementer', executor: 'Claude Code', output: 'done X' }] })
    expect(t).toContain('Your task:\nReview it.'); expect(t).toContain('Output from the earlier step "Build" (Implementer, Claude Code)'); expect(t).toContain('done X')
  })
  it('agents get file paths, API steps get contents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omni-ctx-')); write(dir, 'src/a.ts', 'const a = 1\n')
    const files = readSharedFiles({ ...project, directory: dir }, ['src/a.ts'])
    expect(files[0]).toMatchObject({ path: 'src/a.ts', truncated: false })
    const api = buildTask({ role: 'R', roleGuidance: '', instructions: 'x', project, files, filesAsPathsOnly: false, upstream: [] })
    const agent = buildTask({ role: 'R', roleGuidance: '', instructions: 'x', project, files, filesAsPathsOnly: true, upstream: [] })
    expect(api).toContain('const a = 1'); expect(agent).not.toContain('const a = 1'); expect(agent).toContain('- src/a.ts')
  })
  it('refuses escapes, binaries and non-files; truncates large input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omni-ctx-')); write(dir, 'bin', Buffer.from([65, 0, 66])); write(dir, 'big.txt', 'x'.repeat(LIMITS.fileChars + 50)); mkdirSync(join(dir, 'd'))
    const p = { ...project, directory: dir }
    expect(() => readSharedFiles(p, ['../etc/passwd'])).toThrow(/escapes/)
    expect(() => readSharedFiles(p, ['bin'])).toThrow(/binary/)
    expect(() => readSharedFiles(p, ['d'])).toThrow(/not a file/)
    expect(readSharedFiles(p, ['big.txt'])[0]).toMatchObject({ truncated: true, chars: LIMITS.fileChars })
    expect(clipOutput('y'.repeat(30_000))).toContain('output truncated')
  })
})
