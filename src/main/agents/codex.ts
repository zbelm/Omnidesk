import type { AgentAdapter } from './types'
import { clip, num, obj, parseJsonLine, str } from './types'
import type { AgentEvent } from '@shared/agents'

/**
 * Codex: `codex exec --json`, prompt on stdin (`-`). Events (thread.*, turn.*, item.*, error) confirmed from a real run
 * and the docs. Sandbox levels map to `--sandbox`; "full" uses the CLI's explicit bypass flag.
 */
const SANDBOX = { 'read-only': 'read-only', 'read-write': 'workspace-write', execute: 'workspace-write', full: 'danger-full-access' } as const

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  label: 'Codex',
  provider: 'OpenAI',
  command: 'codex',
  loginHint: 'Run `codex login` in a terminal (ChatGPT account or API key).',
  supportsResume: true,

  headlessArgs({ permission, model, cwd, resumeId }) {
    if (resumeId) {
      // `exec resume` has no --sandbox/-C flags: the working directory is inherited and the sandbox goes through config.
      const a = ['exec', 'resume', resumeId, '--json', '--skip-git-repo-check']
      a.push(...(permission === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['-c', `sandbox_mode="${SANDBOX[permission]}"`]))
      if (model) a.push('-m', model)
      a.push('-')
      return a
    }
    const a = ['exec', '--json', '--skip-git-repo-check', '-C', cwd]
    a.push(...(permission === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', SANDBOX[permission]]))
    if (model) a.push('-m', model)
    a.push('-')
    return a
  },

  interactiveArgs({ permission, model, cwd }) {
    const a = ['-C', cwd]
    a.push(...(permission === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', SANDBOX[permission]]))
    if (model) a.push('-m', model)
    return a
  },

  parseLine(line) {
    const j = parseJsonLine(line)
    if (!j) return []
    const out: AgentEvent[] = []
    const type = str(j['type'])
    if (type === 'thread.started') out.push({ type: 'session', externalId: str(j['thread_id']) })
    else if (type === 'item.started' || type === 'item.completed') {
      const item = obj(j['item'])
      const id = str(item['id'])
      const t = str(item['type'])
      const done = type === 'item.completed'
      if (t === 'agent_message' && done && str(item['text'])) out.push({ type: 'text', text: str(item['text']) })
      else if (t === 'command_execution') {
        if (!done) out.push({ type: 'tool', id, name: 'command', input: str(item['command']) })
        else out.push({ type: 'tool_result', id, ok: item['exit_code'] === 0 || item['status'] === 'completed', output: clip(str(item['aggregated_output'])) })
      } else if (t === 'file_change' && done) {
        const changes = Array.isArray(item['changes']) ? (item['changes'] as unknown[]).map((c) => `${str(obj(c)['kind'])} ${str(obj(c)['path'])}`).join(', ') : ''
        out.push({ type: 'tool', id, name: 'file_change', input: changes })
        out.push({ type: 'tool_result', id, ok: item['status'] !== 'failed', output: str(item['status']) })
      } else if (t === 'mcp_tool_call' && !done) out.push({ type: 'tool', id, name: `${str(item['server'])}.${str(item['tool'])}`, input: '' })
      else if (t === 'web_search' && !done) out.push({ type: 'tool', id, name: 'web_search', input: str(item['query']) })
      else if (t === 'error' && done) out.push({ type: 'notice', level: 'warn', text: str(item['message']) })
    } else if (type === 'turn.completed') {
      const u = obj(j['usage'])
      out.push({ type: 'result', ok: true, text: '', inputTokens: num(u['input_tokens']), outputTokens: num(u['output_tokens']) })
    } else if (type === 'turn.failed') out.push({ type: 'result', ok: false, text: str(obj(j['error'])['message']) || 'Codex turn failed.' })
    else if (type === 'error') out.push({ type: 'notice', level: 'error', text: str(j['message']) })
    return out
  },

  capabilities(level) {
    switch (level) {
      case 'read-only': return ['Sandbox: read-only. Can read files, cannot change anything.']
      case 'read-write': return ['Sandbox: workspace-write. Can edit files in the project folder.', 'Commands it runs stay inside that sandbox (no network).']
      case 'execute': return ['Sandbox: workspace-write. Can edit files and run commands inside the sandbox.', 'Codex has no per-command allow-list in headless mode, so the sandbox is the control.']
      case 'full': return ['Disables approvals AND the sandbox.', 'Can run any command and modify any file your Windows account can.']
    }
  }
}
