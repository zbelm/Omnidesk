import type { ProviderId } from './types'

/** Model comparison: one prompt, several models, each answering on its own. */
export const MIN_PANES = 2
export const MAX_PANES = 6
export const COMPARE_EVENT_CHANNEL = 'compare:event'

export type ResultStatus = 'running' | 'complete' | 'error' | 'stopped' | 'skipped'

/** Pushed to the renderer. `delta` carries text; `status` means "re-read this comparison". Contains no secrets. */
export type ComparePush =
  | { type: 'delta'; comparisonId: string; resultId: string; text: string }
  | { type: 'status'; comparisonId: string; resultId: string }

export interface CompareResultView {
  id: string; position: number; provider: ProviderId; model: string; status: ResultStatus
  content: string; error: string | null; note: string | null
  inputTokens: number | null; outputTokens: number | null
  startedAt: number | null; firstTokenAt: number | null; endedAt: number | null
}

export interface ComparisonView {
  id: string; title: string; prompt: string; systemPrompt: string
  projectId: string | null; assistantId: string | null
  attachments: { kind: 'image' | 'text'; name: string; mime: string; size: number }[]
  createdAt: number; results: CompareResultView[]
}

export const STATUS_LABEL: Record<ResultStatus, string> = {
  running: 'Running', complete: 'Done', error: 'Failed', stopped: 'Stopped', skipped: 'Not run'
}

/** Seconds, one decimal, for display and exports. */
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

export function timing(r: Pick<CompareResultView, 'startedAt' | 'firstTokenAt' | 'endedAt'>) {
  return {
    firstTokenMs: r.startedAt != null && r.firstTokenAt != null ? r.firstTokenAt - r.startedAt : null,
    totalMs: r.startedAt != null && r.endedAt != null ? r.endedAt - r.startedAt : null
  }
}

const fence = (s: string) => {
  // Use a fence longer than any run of backticks inside the text, so a model's own code blocks cannot break the export.
  const longest = Math.max(2, ...Array.from(s.matchAll(/`+/g), (m) => m[0].length))
  return '`'.repeat(longest + 1)
}

/** A readable report of one comparison. Pure, so it is tested without the app. */
export function comparisonToMarkdown(c: ComparisonView, exportedAt = new Date()): string {
  const lines: string[] = [`# ${c.title}`, '', `_Model comparison · exported ${exportedAt.toISOString()}_`, '']
  if (c.systemPrompt.trim()) lines.push('## System instructions', '', c.systemPrompt.trim(), '')
  lines.push('## Prompt', '')
  for (const a of c.attachments) lines.push(`> attachment: ${a.name}`)
  if (c.attachments.length) lines.push('')
  const f = fence(c.prompt)
  lines.push(f, c.prompt, f, '')
  lines.push('## Summary', '', '| Model | Status | First token | Total | Tokens in / out |', '|---|---|---|---|---|')
  for (const r of c.results) {
    const t = timing(r)
    lines.push(`| ${r.provider} · ${r.model} | ${STATUS_LABEL[r.status]} | ${t.firstTokenMs != null ? seconds(t.firstTokenMs) : '—'} | ${t.totalMs != null ? seconds(t.totalMs) : '—'} | ${r.inputTokens ?? '—'} / ${r.outputTokens ?? '—'} |`)
  }
  lines.push('')
  for (const r of c.results) {
    lines.push(`## ${r.provider} · ${r.model}`, '')
    if (r.note) lines.push(`_Note: ${r.note}_`, '')
    if (r.status === 'error') lines.push(`_Failed: ${r.error ?? 'unknown error'}_`, '')
    if (r.status === 'skipped') lines.push(`_Not run: ${r.error ?? 'skipped'}_`, '')
    if (r.status === 'stopped') lines.push('_Stopped before it finished — the text below is partial._', '')
    if (r.content) lines.push(r.content, '')
    lines.push('---', '')
  }
  return lines.join('\n')
}

/** Machine-readable export. Attachment contents are never included, only their names and sizes. */
export function comparisonToJson(c: ComparisonView, exportedAt = new Date()): string {
  return JSON.stringify({
    exportedAt: exportedAt.toISOString(), id: c.id, title: c.title, prompt: c.prompt, systemPrompt: c.systemPrompt, attachments: c.attachments, createdAt: c.createdAt,
    results: c.results.map((r) => ({ ...r, ...timing(r) }))
  }, null, 2)
}
