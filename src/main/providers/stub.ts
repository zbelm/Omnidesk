import type { ProviderAdapter } from './types'

/**
 * Deterministic offline adapter used ONLY when OMNIDESK_E2E=1 (automated tests).
 * It lets the whole chat pipeline (IPC, DB, streaming, stop, retry) be tested without network or real keys.
 * It is never reachable in a normal run.
 *
 * Test hooks in the prompt text: FAIL (every provider fails), FAIL@<provider> (only that one fails),
 * SLOW (every provider is slow), SLOW@<provider> (only that one is slow), RAW:<text> (reply with exactly <text>).
 */
export function stubAdapter(base: ProviderAdapter): ProviderAdapter {
  return {
    ...base,
    async listModels() {
      return [
        { id: `${base.id}-stub-1`, name: `${base.label} Stub`, vision: true, contextWindow: 1000 },
        { id: `${base.id}-stub-text`, name: `${base.label} Stub (text only)`, vision: false, contextWindow: 1000 }
      ]
    },
    async *stream(req, _key, signal) {
      const last = req.messages[req.messages.length - 1]
      const text = last?.text ?? ''
      if (text.includes('FAIL@') ? text.includes(`FAIL@${base.id}`) : text.includes('FAIL')) { const e = new Error('Stub failure') as Error & { status: number }; e.status = 429; throw e }
      const slow = text.includes('SLOW@') ? text.includes(`SLOW@${base.id}`) : text.includes('SLOW')
      const att = last?.attachments?.map((a) => a.name).join(',') ?? ''
      const reply = text.startsWith('RAW:') ? text.slice(4) : `Echo from ${base.label}: ${text}${att ? ` [attachments: ${att}]` : ''}${req.system ? ` [system: ${req.system.length} chars]` : ''}`
      yield { type: 'usage', inputTokens: 5 }
      for (const word of reply.split(' ')) {
        if (signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
        yield { type: 'delta', text: word + ' ' }
        await new Promise((r) => setTimeout(r, slow ? 150 : 5))
      }
      yield { type: 'usage', outputTokens: reply.split(' ').length }
    }
  }
}
