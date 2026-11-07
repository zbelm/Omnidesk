import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** All git access goes through here: argument arrays only (no shell), bounded output, explicit identity so commits never fail. */
const IDENTITY = ['-c', 'user.name=OmniDesk', '-c', 'user.email=omnidesk@localhost', '-c', 'commit.gpgsign=false']

export interface GitResult { stdout: Buffer; stderr: string }

export function git(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; maxBuffer?: number; input?: string } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, { cwd, env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'buffer', maxBuffer: opts.maxBuffer ?? 64 << 20, windowsHide: true, timeout: 120_000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`git ${args.slice(0, 3).join(' ')} failed: ${(stderr as unknown as Buffer).toString().trim() || err.message}`))
        else resolve({ stdout: stdout as unknown as Buffer, stderr: (stderr as unknown as Buffer).toString() })
      })
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })
}
const text = async (cwd: string, args: string[], opts?: Parameters<typeof git>[2]) => (await git(cwd, args, opts)).stdout.toString('utf8').trim()

export async function isInsideRepo(dir: string): Promise<boolean> {
  try { return (await text(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true' } catch { return false }
}
/** True when `dir` is itself the top level of a git repository (agent worktrees are whole-repo copies, so this matters). */
export async function isRepoRoot(dir: string): Promise<boolean> {
  try {
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return norm(await text(dir, ['rev-parse', '--show-toplevel'])) === norm(dir)
  } catch { return false }
}
export async function hasCommits(dir: string): Promise<boolean> {
  try { await git(dir, ['rev-parse', '--verify', 'HEAD']); return true } catch { return false }
}

/** `git init` + one baseline commit of the current files, so agents have something to branch from. Only called after explicit consent. */
export async function initWithBaseline(dir: string): Promise<void> {
  if (!(await isInsideRepo(dir))) await git(dir, ['init', '-q'])
  await git(dir, ['add', '-A'])
  await git(dir, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'OmniDesk baseline'])
}

/** Paths with uncommitted changes in the main working tree (what agents would NOT see if they started from HEAD). */
export async function dirtyPaths(dir: string): Promise<string[]> {
  return (await text(dir, ['status', '--porcelain', '--untracked-files=all'])).split(/\r?\n/).filter(Boolean)
}

/**
 * A commit object holding the CURRENT working-tree contents (tracked + untracked, honouring .gitignore),
 * built with a throwaway index so the user's index, branches and HEAD are never touched.
 */
export async function snapshotCommit(dir: string): Promise<string> {
  const tmp = mkdtempSync(join(tmpdir(), 'omni-idx-'))
  const env = { GIT_INDEX_FILE: join(tmp, 'index') }
  try {
    const commits = await hasCommits(dir)
    if (commits) await git(dir, ['read-tree', 'HEAD'], { env })
    await git(dir, ['add', '-A'], { env })
    const tree = await text(dir, ['write-tree'], { env })
    return await text(dir, [...IDENTITY, 'commit-tree', tree, ...(commits ? ['-p', 'HEAD'] : []), '-m', 'OmniDesk snapshot'])
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

export async function worktreeAdd(repoDir: string, path: string, branch: string, commit: string): Promise<void> {
  mkdirSync(join(path, '..'), { recursive: true })
  await git(repoDir, ['worktree', 'add', '-q', '-b', branch, path, commit])
}
export async function worktreeRemove(repoDir: string, path: string, branch: string): Promise<void> {
  try { await git(repoDir, ['worktree', 'remove', '--force', path]) } catch { if (existsSync(path)) rmSync(path, { recursive: true, force: true }) }
  try { await git(repoDir, ['worktree', 'prune']) } catch { /* nothing to prune */ }
  try { await git(repoDir, ['branch', '-D', branch]) } catch { /* branch already gone */ }
}

/** Commits whatever the agent left in its worktree and returns that commit (or null if nothing changed). */
export async function commitWorktree(worktree: string, base: string, message: string): Promise<string | null> {
  await git(worktree, ['add', '-A'])
  const status = await text(worktree, ['status', '--porcelain'])
  if (!status) return null
  await git(worktree, [...IDENTITY, 'commit', '-q', '-m', message])
  const head = await text(worktree, ['rev-parse', 'HEAD'])
  return head === base ? null : head
}

export interface ChangedFile { path: string; status: 'added' | 'modified' | 'deleted'; binary: boolean }

export async function changedFiles(dir: string, base: string, result: string): Promise<ChangedFile[]> {
  // `--name-status -z` prints "<letter> NUL <path> NUL" pairs.
  const NUL = String.fromCharCode(0)
  const out = (await git(dir, ['diff', '--name-status', '--no-renames', '-z', base, result])).stdout.toString('utf8').split(NUL).filter(Boolean)
  const files: ChangedFile[] = []
  for (let i = 0; i + 1 < out.length; i += 2) {
    const letter = out[i]
    files.push({ path: out[i + 1], status: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified', binary: false })
  }
  // `--numstat -z` records are "<added>\t<deleted>\t<path>" NUL-separated; binary files report "-" for both counts.
  const binary = new Set<string>()
  const numstat = (await git(dir, ['diff', '--numstat', '--no-renames', '-z', base, result])).stdout.toString('utf8')
  for (const rec of numstat.split(NUL)) {
    const parts = rec.split('\t')
    if (parts.length >= 3 && parts[0] === '-' && parts[1] === '-') binary.add(parts.slice(2).join('\t'))
  }
  for (const f of files) f.binary = binary.has(f.path)
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

export async function filePatch(dir: string, base: string, result: string, path: string, maxChars = 200_000): Promise<string> {
  const p = (await git(dir, ['diff', '--no-renames', '--no-color', base, result, '--', path])).stdout.toString('utf8')
  return p.length > maxChars ? p.slice(0, maxChars) + '\n… (diff truncated)' : p
}

/** The file as git would CHECK IT OUT here (so core.autocrlf and friends are honoured and line endings match the project). */
export async function readBlob(dir: string, commit: string, path: string): Promise<Buffer | null> {
  try { return (await git(dir, ['cat-file', '--filters', `${commit}:${path}`])).stdout } catch { return null }
}
export async function blobId(dir: string, commit: string, path: string): Promise<string | null> {
  try { return await text(dir, ['rev-parse', `${commit}:${path}`]) } catch { return null }
}
/** Git's id for the file as it currently is in the main working tree (applies the same line-ending rules as a commit would). */
export async function workingId(dir: string, relPath: string): Promise<string | null> {
  try { return await text(dir, ['hash-object', '--path', relPath, '--', relPath]) } catch { return null }
}
