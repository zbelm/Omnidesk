import type { PermissionLevel } from './types'

export const AGENT_IDS = ['claude-code', 'gemini-cli', 'codex'] as const
export type AgentId = (typeof AGENT_IDS)[number]

export const AGENT_EVENT_CHANNEL = 'agent:event'

export type AgentMode = 'headless' | 'interactive'
export type AgentStatus = 'running' | 'completed' | 'failed' | 'cancelled'

/** Provider-neutral transcript events. Each adapter maps its CLI's own format into these. */
export type AgentEvent =
  | { type: 'session'; externalId: string; model?: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; input: string }
  | { type: 'tool_result'; id: string; ok: boolean; output: string }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'result'; ok: boolean; text: string; costUsd?: number; durationMs?: number; inputTokens?: number; outputTokens?: number }

/** Pushed to the renderer as things happen. */
export type AgentPush =
  | { kind: 'event'; sessionId: string; seq: number; event: AgentEvent }
  | { kind: 'status'; sessionId: string; status: AgentStatus; exitCode?: number | null; error?: string | null }
  | { kind: 'pty'; sessionId: string; data: string }

export const PERMISSION_LABEL: Record<PermissionLevel, string> = {
  'read-only': 'Read-only',
  'read-write': 'Read & write in project',
  execute: 'Execute approved commands',
  full: 'Full access'
}

/** The phrase a user must type to start a session at the highest permission level. */
export const FULL_ACCESS_PHRASE = 'FULL ACCESS'
export const MAX_TASK_CHARS = 100_000
