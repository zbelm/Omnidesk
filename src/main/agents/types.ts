import type { AgentEvent, AgentId } from '@shared/agents'
import type { PermissionLevel } from '@shared/types'

export interface BuildOptions {
  permission: PermissionLevel
  model?: string
  /** Already validated by `validateApprovedCommand`. */
  approvedCommands: string[]
  /** Working directory (also passed where a CLI needs it explicitly). */
  cwd: string
  /** The CLI's own session id, when continuing a previous conversation. */
  resumeId?: string
}

export interface AgentAdapter {
  id: AgentId
  label: string
  /** Name of the company/provider that receives project content the agent reads. */
  provider: string
  /** Executable name looked up on PATH. */
  command: string
  loginHint: string
  /** Whether a finished headless session can be continued with a follow-up message. */
  supportsResume: boolean

  /** Arguments for a one-shot headless run. The prompt is NEVER in args: it is written to stdin. */
  headlessArgs(o: BuildOptions): string[]
  /** Arguments for an interactive terminal session. */
  interactiveArgs(o: Omit<BuildOptions, 'resumeId'>): string[]
  /** Maps one line of the CLI's stdout to zero or more neutral events. Must never throw. */
  parseLine(line: string): AgentEvent[]
  /** Human-readable statements of what the chosen level allows, shown on the consent screen. */
  capabilities(level: PermissionLevel, approvedCommands: string[]): string[]
}

/** Commands the user pre-approves for "execute" level: plain words and simple flags only, no shell syntax. */
const APPROVED_COMMAND = /^[A-Za-z0-9][A-Za-z0-9 _.:\-/\\*]{0,120}$/
export function validateApprovedCommand(c: string): boolean {
  return APPROVED_COMMAND.test(c) && !/\s{2,}/.test(c)
}

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,99}$/
export function validateModelName(m: string): boolean {
  return MODEL_NAME.test(m)
}

/** Parses a JSON line; returns null for anything that is not a JSON object. */
export function parseJsonLine(line: string): Record<string, unknown> | null {
  const t = line.trim()
  if (!t.startsWith('{')) return null
  try {
    const v = JSON.parse(t) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch { return null }
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '')
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** One-line summary of tool input for the transcript (full JSON can be huge or contain file contents). */
export function summarizeInput(v: unknown, max = 300): string {
  let s: string
  if (typeof v === 'string') s = v
  else {
    try { s = JSON.stringify(v) ?? '' } catch { s = String(v) }
  }
  return s.length > max ? s.slice(0, max) + '…' : s
}
export function clip(s: string, max = 4000): string {
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s
}
