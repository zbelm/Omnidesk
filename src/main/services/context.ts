import { readFileSync, statSync } from 'node:fs'
import { resolveInside } from './pathGuard'

/**
 * The single place that turns "project + selected files + earlier outputs" into text for a model.
 * Everything that leaves the machine for an API step goes through here, so disclosure and limits are consistent.
 */
export const LIMITS = { fileChars: 100_000, totalFileChars: 300_000, outputChars: 20_000, totalOutputChars: 80_000 }

export interface ProjectLike { name: string; directory: string; instructions: string }
export interface SharedFile { path: string; chars: number; truncated: boolean; content: string }
export interface UpstreamOutput { stepName: string; role: string; executor: string; output: string }

export function readSharedFiles(project: ProjectLike, relPaths: string[]): SharedFile[] {
  const files: SharedFile[] = []
  let total = 0
  for (const rel of relPaths) {
    const abs = resolveInside(project.directory, rel) // throws if it escapes the project
    const st = statSync(abs)
    if (!st.isFile()) throw new Error(`${rel} is not a file`)
    let content = readFileSync(abs, 'utf8')
    if (content.includes('\u0000')) throw new Error(`${rel} looks like a binary file; only text files can be shared`)
    let truncated = false
    const room = Math.min(LIMITS.fileChars, LIMITS.totalFileChars - total)
    if (room <= 0) { content = ''; truncated = true } else if (content.length > room) { content = content.slice(0, room); truncated = true }
    total += content.length
    files.push({ path: rel.replace(/\\/g, '/'), chars: content.length, truncated, content })
  }
  return files
}

export function clipOutput(s: string, max = LIMITS.outputChars): string {
  return s.length > max ? s.slice(0, max) + `\n… (output truncated, ${s.length - max} more characters)` : s
}

export interface PromptParts {
  role: string
  roleGuidance: string
  instructions: string
  project: ProjectLike
  upstream: UpstreamOutput[]
  files: SharedFile[]
  /** Agents can open files themselves inside their working folder, so they get paths, not contents. */
  filesAsPathsOnly: boolean
  /** An assistant's identity, instructions and enabled skills (already assembled by the assistants service). */
  extraSystem?: string
}

/** System-level context (who you are, what the project is). Separate from the task so API providers can use a system prompt. */
export function buildSystem(p: Pick<PromptParts, 'role' | 'roleGuidance' | 'project' | 'extraSystem'>): string {
  const parts = [`You are working as the "${p.role}" in a multi-step workflow on the project "${p.project.name}".`]
  if (p.roleGuidance.trim()) parts.push(p.roleGuidance.trim())
  if (p.extraSystem?.trim()) parts.push(p.extraSystem.trim())
  if (p.project.instructions.trim()) parts.push(`Project instructions:\n${p.project.instructions.trim()}`)
  return parts.join('\n\n')
}

export function buildTask(p: PromptParts): string {
  const parts: string[] = []
  if (p.filesAsPathsOnly) parts.push(`You are working inside a copy of the project "${p.project.name}". ${buildSystem(p)}`)
  parts.push(`Your task:\n${p.instructions.trim()}`)
  let budget = LIMITS.totalOutputChars
  for (const u of p.upstream) {
    const out = clipOutput(u.output, Math.min(LIMITS.outputChars, budget))
    budget -= out.length
    parts.push(`Output from the earlier step "${u.stepName}" (${u.role}, ${u.executor}):\n<<<\n${out || '(no output)'}\n>>>`)
  }
  if (p.files.length) {
    if (p.filesAsPathsOnly) parts.push(`These files are especially relevant (paths relative to the project folder):\n${p.files.map((f) => `- ${f.path}`).join('\n')}`)
    else for (const f of p.files) parts.push(`File ${f.path}${f.truncated ? ' (truncated)' : ''}:\n<<<\n${f.content}\n>>>`)
  }
  return parts.join('\n\n')
}
