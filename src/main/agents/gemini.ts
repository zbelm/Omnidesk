import type { AgentAdapter } from './types'
import { clip, num, obj, parseJsonLine, str, summarizeInput } from './types'
import type { AgentEvent } from '@shared/agents'

/**
 * Gemini CLI: `gemini -p " " -o stream-json`, prompt on stdin.
 * Event shapes (init/message/tool_use/tool_result/error/result) were read from the installed CLI's own source.
 */
export const geminiAdapter: AgentAdapter = {
  id: 'gemini-cli',
  label: 'Gemini CLI',
  provider: 'Google',
  command: 'gemini',
  loginHint: 'Run `gemini` in a terminal and choose a sign-in method, or set GEMINI_API_KEY.',
  supportsResume: false, // the CLI can only resume by index/"latest", which is not safe to automate across projects

  headlessArgs({ permission, model, approvedCommands }) {
    // `-p " "` switches on headless mode; the real prompt arrives on stdin and the CLI appends the flag value to it.
    // --skip-trust: without it Gemini silently downgrades the approval mode in folders it has not seen before.
    const args = ['-p', ' ', '-o', 'stream-json', '--skip-trust', ...approvalArgs(permission, approvedCommands)]
    if (model) args.push('-m', model)
    return args
  },

  interactiveArgs({ permission, model, approvedCommands }) {
    const args = ['--skip-trust', ...approvalArgs(permission, approvedCommands)]
    if (model) args.push('-m', model)
    return args
  },

  parseLine(line) {
    const j = parseJsonLine(line)
    if (!j) return []
    const out: AgentEvent[] = []
    switch (j['type']) {
      case 'init': out.push({ type: 'session', externalId: str(j['session_id']), model: str(j['model']) || undefined }); break
      case 'message':
        if (j['role'] === 'assistant' && str(j['content'])) out.push({ type: 'text', text: str(j['content']) })
        break
      case 'tool_use': out.push({ type: 'tool', id: str(j['tool_id']), name: str(j['tool_name']), input: summarizeInput(j['parameters']) }); break
      case 'tool_result': {
        const err = obj(j['error'])
        out.push({ type: 'tool_result', id: str(j['tool_id']), ok: j['status'] !== 'error', output: clip(str(j['output']) || str(err['message'])) })
        break
      }
      case 'error': out.push({ type: 'notice', level: str(j['severity']) === 'warning' ? 'warn' : 'error', text: str(j['message']) }); break
      case 'result': {
        const ok = j['status'] === 'success'
        const stats = obj(j['stats'])
        out.push({
          type: 'result', ok, text: ok ? '' : str(obj(j['error'])['message']) || 'Gemini CLI reported an error.',
          durationMs: num(stats['duration_ms']), inputTokens: num(stats['input_tokens']), outputTokens: num(stats['output_tokens'])
        })
        break
      }
    }
    return out
  },

  capabilities(level, approved) {
    switch (level) {
      case 'read-only': return ['Can read files and search the project.', 'Cannot edit files or run commands (plan mode).', 'Marks this folder as trusted for this run (Gemini CLI requirement).']
      case 'read-write': return ['Can read the project and auto-approve file edits.', 'Shell commands still need approval, which a headless run cannot give, so they are denied.', 'Marks this folder as trusted for this run.']
      case 'execute': return ['Can read and edit files in the project.', `Shell commands limited to: ${approved.length ? approved.join(' · ') : '(none yet)'}.`, 'The allow-list flag is deprecated in Gemini CLI; enforcement is best-effort.', 'Marks this folder as trusted for this run.']
      case 'full': return ['Auto-approves EVERY tool call (YOLO mode).', 'Can run any command and modify any file your Windows account can.', 'Marks this folder as trusted for this run.']
    }
  }
}

function approvalArgs(level: string, approved: string[]): string[] {
  switch (level) {
    case 'read-only': return ['--approval-mode', 'plan']
    case 'read-write': return ['--approval-mode', 'auto_edit']
    case 'execute': return ['--approval-mode', 'auto_edit', ...(approved.length ? ['--allowed-tools', ...approved.map((c) => `run_shell_command(${c})`)] : [])]
    default: return ['--approval-mode', 'yolo']
  }
}
