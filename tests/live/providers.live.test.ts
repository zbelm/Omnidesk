import { describe, it, expect } from 'vitest'
import { anthropicAdapter } from '../../src/main/providers/anthropic'
import { openaiAdapter } from '../../src/main/providers/openai'
import { geminiAdapter } from '../../src/main/providers/gemini'
import { describeProviderError, type ProviderAdapter } from '../../src/main/providers/types'

/**
 * Live checks against the real provider endpoints.
 *  - With a deliberately INVALID key: proves SDK wiring, network path and error mapping.
 *  - With real keys in ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY: also lists models and streams a reply.
 */
const cases: [ProviderAdapter, string, string, string][] = [
  [anthropicAdapter, 'ANTHROPIC_API_KEY', 'sk-ant-invalid-key-for-wiring-test', 'claude-haiku-4-5'],
  [openaiAdapter, 'OPENAI_API_KEY', 'sk-invalid-key-for-wiring-test', 'gpt-4o-mini'],
  [geminiAdapter, 'GEMINI_API_KEY', 'AIzaInvalidKeyForWiringTest0000000000000', 'gemini-2.5-flash']
]

for (const [adapter, env, fake, model] of cases) {
  describe(adapter.label, () => {
    it('rejects an invalid key with a friendly message', async () => {
      let msg = ''
      try { await adapter.listModels(fake) } catch (e) { msg = describeProviderError(e) }
      console.log(`[${adapter.id}] invalid-key listModels ->`, msg)
      expect(msg).toMatch(/Invalid API key|API key not valid|rejected|Access denied/i)
      expect(msg).not.toContain(fake)
    })
    it('rejects an invalid key when streaming', async () => {
      let msg = ''
      try { for await (const _ of adapter.stream({ model, messages: [{ role: 'user', text: 'hi' }] }, fake, new AbortController().signal)) { /* drain */ } } catch (e) { msg = describeProviderError(e) }
      console.log(`[${adapter.id}] invalid-key stream ->`, msg)
      expect(msg).toMatch(/Invalid API key|API key not valid|rejected|Access denied/i)
    })
    const real = process.env[env]
    it.skipIf(!real)('lists models and streams a real reply (needs a real key)', async () => {
      const models = await adapter.listModels(real as string)
      expect(models.length).toBeGreaterThan(0)
      let text = ''
      for await (const ev of adapter.stream({ model: models[0].id, messages: [{ role: 'user', text: 'Reply with the single word: pong' }] }, real as string, new AbortController().signal)) {
        if (ev.type === 'delta') text += ev.text
      }
      expect(text.length).toBeGreaterThan(0)
    })
  })
}
