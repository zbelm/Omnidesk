import { GoogleGenAI } from '@google/genai'
import type { ProviderAdapter, StreamEvent, ModelInfo, ChatMessage } from './types'
import { textAttachmentBlock } from './types'

type Part = { text: string } | { inlineData: { mimeType: string; data: string } }

export function toGeminiContents(messages: ChatMessage[]): { role: 'user' | 'model'; parts: Part[] }[] {
  return messages.map((m) => {
    const parts: Part[] = []
    for (const a of m.attachments ?? []) {
      parts.push(a.kind === 'image' ? { inlineData: { mimeType: a.mime, data: a.data } } : { text: textAttachmentBlock(a) })
    }
    parts.push({ text: m.text || '(see attachments)' })
    return { role: m.role === 'assistant' ? 'model' : 'user', parts }
  })
}

export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  label: 'Google Gemini',
  capabilities: { streaming: true, systemPrompt: true, imageInput: true, textFiles: true },

  async listModels(apiKey): Promise<ModelInfo[]> {
    const ai = new GoogleGenAI({ apiKey })
    const out: ModelInfo[] = []
    const pager = await ai.models.list({ config: { pageSize: 100 } })
    for await (const m of pager) {
      if (!m.name || !m.supportedActions?.includes('generateContent')) continue
      out.push({
        id: m.name.replace(/^models\//, ''),
        name: m.displayName ?? m.name,
        vision: null,
        contextWindow: m.inputTokenLimit ?? null
      })
    }
    return out
  },

  async *stream(req, apiKey, signal): AsyncIterable<StreamEvent> {
    const ai = new GoogleGenAI({ apiKey })
    const stream = await ai.models.generateContentStream({
      model: req.model,
      contents: toGeminiContents(req.messages),
      config: { systemInstruction: req.system || undefined, abortSignal: signal }
    })
    for await (const chunk of stream) {
      if (chunk.text) yield { type: 'delta', text: chunk.text }
      const u = chunk.usageMetadata
      if (u) yield { type: 'usage', inputTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount }
    }
  }
}
