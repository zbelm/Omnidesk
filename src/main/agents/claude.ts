import type { AgentAdapter } from './types'
import { clip, num, obj, parseJsonLine, str, summarizeInput } from './types'
import type { AgentEvent } from '@shared/agents'

/** Claude Code: `claude -p --output-format stream-json --verbose`, prompt on stdin. Flags verified against claude 2.1.x --help. */
export const claudeAdapter: AgentAdapter = {
  id: 'claude-code',
  label: 'Claude Code',
  provider: 'Anthropic',
  command: 'claude',
  loginHint: 'Run `claude` in a terminal once and sign in (/login), or use the terminal button here.',
  supportsResume: true,

  headlessArgs({ permission, model, approvedCommands, resumeId }) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose']
    args.push(...permissionArgs(permission, approvedCommands))
    if (model) args.push('--model', model)
    if (resumeId) args.push('--resume', resumeId)
    return args
  },

  interactiveArgs({ permission, model, approvedCommands }) {
    const args = permissionArgs(permission, approvedCommands)
    if (model) args.push('--model', model)
    return args
  },

  parseLine(line) {
    const j = parseJsonLine(line)
    if (!j) return []
    const out: AgentEvent[] = []
    switch (j['type']) {
      case 'system':
        // Only "init" matters. Hooks, UI panes and status ticks are noise from the user's own plugins.
        if (j['subtype'] === 'init') out.push({ type: 'session', externalId: str(j['session_id']), model: str(j['model']) || undefined })
        break
      case 'assistant': {
        for (const b of arr(obj(j['message'])['content'])) {
          const blk = obj(b)
          if (blk['type'] === 'text' && str(blk['text'])) out.push({ type: 'text', text: str(blk['text']) })
          else if (blk['type'] === 'tool_use') out.push({ type: 'tool', id: str(blk['id']), name: str(blk['name']), input: summarizeInput(blk['input']) })
        }
        break
      }
      case 'user': {
        const content = obj(j['message'])['content']
        for (const b of arr(content)) {
          const blk = obj(b)
          if (blk['type'] === 'tool_result') out.push({ type: 'tool_result', id: str(blk['tool_use_id']), ok: blk['is_error'] !== true, output: clip(toolText(blk['content'])) })
        }
        break
      }
      case 'result': {
        const ok = j['is_error'] !== true && j['subtype'] === 'success'
        const usage = obj(j['usage'])
        const denials = arr(j['permission_denials'])
        if (denials.length) {
          const names = [...new Set(denials.map((d) => str(obj(d)['tool_name'])).filter(Boolean))]
          out.push({ type: 'notice', level: 'warn', text: `${denials.length} tool call(s) were blocked by the permission level${names.length ? ` (${names.join(', ')})` : ''}.` })
        }
        out.push({
          type: 'result', ok, text: str(j['result']) || (ok ? '' : `Claude Code ended with: ${str(j['subtype']) || 'error'}`),
          costUsd: num(j['total_cost_usd']), durationMs: num(j['duration_ms']),
          inputTokens: num(usage['input_tokens']), outputTokens: num(usage['output_tokens'])
        })
        break
      }
    }
    return out
  },

  capabilities(level, approved) {
    const builtin = 'Claude Code still runs its own built-in read-only commands (for example git status or git log) without asking.'
    switch (level) {
      case 'read-only': return ['Can read files and search the project.', 'Cannot edit files (plan mode).', builtin]
      case 'read-write': return ['Can read the project and create/edit files inside it.', 'Other shell commands are blocked (none are approved).', builtin]
      case 'execute': return ['Can read and edit files in the project.', `Can also run these approved commands: ${approved.length ? approved.join(' · ') : '(none yet)'}.`, 'Any other command is blocked.', builtin]
      case 'full': return ['Bypasses ALL of Claude Code’s permission checks.', 'Can run any command and modify any file your Windows account can, inside or outside the project.']
    }
  }
}

function permissionArgs(level: string, approved: string[]): string[] {
  switch (level) {
    case 'read-only': return ['--permission-mode', 'plan']
    case 'read-write': return ['--permission-mode', 'acceptEdits']
    case 'execute': {
      const tools = approved.flatMap((c) => [`Bash(${c})`, `PowerShell(${c})`])
      return ['--permission-mode', 'acceptEdits', ...(tools.length ? ['--allowedTools', ...tools] : [])]
    }
    default: return ['--dangerously-skip-permissions']
  }
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
function toolText(c: unknown): string {
  if (typeof c === 'string') return c
  return arr(c).map((b) => str(obj(b)['text'])).filter(Boolean).join('\n')
}
