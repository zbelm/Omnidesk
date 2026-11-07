import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveInside } from '../services/pathGuard'
import { blobId, changedFiles, filePatch, readBlob, workingId, type ChangedFile } from './git'

export type ConflictKind = 'modified-in-project' | 'exists-in-project' | 'deleted-in-project'

export interface ReviewFile extends ChangedFile {
  /** Set when the live project no longer matches what the agent started from, so applying would overwrite someone else's work. */
  conflict: ConflictKind | null
  patch: string
}

const GIT_DIR = /(^|\/)\.git(\/|$)/

/**
 * Lists what an agent changed (base → result) and, for each file, whether the project has moved underneath it.
 * `base` is the snapshot the agent started from; the project is compared to it right now.
 */
export async function reviewFiles(projectDir: string, base: string, result: string): Promise<ReviewFile[]> {
  const files = await changedFiles(projectDir, base, result)
  const out: ReviewFile[] = []
  for (const f of files) {
    if (GIT_DIR.test(f.path)) continue
    out.push({ ...f, conflict: await conflictFor(projectDir, base, result, f), patch: f.binary ? '(binary file)' : await filePatch(projectDir, base, result, f.path) })
  }
  return out
}

export async function conflictFor(projectDir: string, base: string, result: string, f: ChangedFile): Promise<ConflictKind | null> {
  const now = await workingId(projectDir, f.path)
  const was = await blobId(projectDir, base, f.path)
  const target = f.status === 'deleted' ? null : await blobId(projectDir, result, f.path)
  if (now === target) return null // already identical to the agent's version (or already gone): nothing to overwrite
  if (f.status === 'added') return now === null ? null : 'exists-in-project'
  if (now === null) return 'deleted-in-project'
  return now === was ? null : 'modified-in-project'
}

export interface ApplyReport { applied: string[]; skipped: { path: string; reason: string }[] }

/**
 * Writes the chosen files into the project. A file whose project copy changed since the agent started is
 * SKIPPED unless the caller explicitly lists it in `overwrite` — nothing is ever replaced silently.
 */
export async function applyFiles(projectDir: string, base: string, result: string, paths: string[], overwrite: ReadonlySet<string>): Promise<ApplyReport> {
  const all = new Map((await changedFiles(projectDir, base, result)).map((f) => [f.path, f]))
  const report: ApplyReport = { applied: [], skipped: [] }
  for (const path of paths) {
    const f = all.get(path)
    if (!f) { report.skipped.push({ path, reason: 'not part of this agent\'s changes' }); continue }
    if (GIT_DIR.test(path)) { report.skipped.push({ path, reason: 'refusing to touch .git' }); continue }
    const conflict = await conflictFor(projectDir, base, result, f)
    if (conflict && !overwrite.has(path)) { report.skipped.push({ path, reason: describeConflict(conflict) }); continue }
    let abs: string
    try { abs = resolveInside(projectDir, path) } catch (e) { report.skipped.push({ path, reason: (e as Error).message }); continue }
    if (f.status === 'deleted') {
      if (existsSync(abs)) rmSync(abs, { force: true })
    } else {
      const blob = await readBlob(projectDir, result, path)
      if (!blob) { report.skipped.push({ path, reason: 'could not read the agent\'s version' }); continue }
      mkdirSync(dirname(abs), { recursive: true })
      const tmp = join(dirname(abs), `.omnidesk-${process.pid}-${Date.now()}.tmp`)
      writeFileSync(tmp, blob)
      renameSync(tmp, abs)
    }
    report.applied.push(path)
  }
  return report
}

export function describeConflict(c: ConflictKind): string {
  switch (c) {
    case 'modified-in-project': return 'changed in your project since the agent started'
    case 'exists-in-project': return 'a different file with this name already exists in your project'
    case 'deleted-in-project': return 'deleted from your project since the agent started'
  }
}
