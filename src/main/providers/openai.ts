import OpenAI from 'openai'
import type { ProviderAdapter, StreamEvent, ModelInfo, ChatMessage } from './types'
import { textAttachmentBlock } from './types'

/** The /models list mixes chat models with embeddings, audio, image and moderation models. Keep only chat-capable ones. */
const NON_CHAT = /(embedding|whisper|tts|dall-e|moderation|transcribe|realtime|audio|image|davinci|babbage|search|computer-use|codex-mini|sora)/i
export function isChatModel(id: string): boolean {
  return /^(gpt-|o\d|chatgpt-)/i.test(id) && !NON_CHAT.test(id)
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export function toOpenAIMessages(system: string | undefined, messages: ChatMessage[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  const out: OpenAI.Chat.ChatCompletionMessageParam[] = []
  if (system) out.push({ role: 'system', content: system })
  for (const m of messages) {
    if (m.role === 'assistant') { out.push({ role: 'assistant', content: m.text }); continue }
    if (!m.attachments?.length) { out.push({ role: 'user', content: m.text }); continue }
    const parts: Part[] = []
    for (const a of m.attachments) {
      if (a.kind === 'image') parts.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.data}` } })
      else parts.push({ type: 'text', text: textAttachmentBlock(a) })
    }
    parts.push({ type: 'text', text: m.text || '(see attachments)' })
    out.push({ role: 'user', content: parts })
  }
  return out
}

export const openaiAdapter: ProviderAdapter = {
  id: 'openai',
  label: 'OpenAI',
  capabilities: { streaming: true, systemPrompt: true, imageInput: true, textFiles: true },

  async listModels(apiKey, signal): Promise<ModelInfo[]> {
    const client = new OpenAI({ apiKey })
    const out: ModelInfo[] = []
    for await (const m of client.models.list({ signal })) {
      if (isChatModel(m.id)) out.push({ id: m.id, name: m.id, vision: null, contextWindow: null })
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  },

  async *stream(req, apiKey, signal): AsyncIterable<StreamEvent> {
    const client = new OpenAI({ apiKey })
    const stream = await client.chat.completions.create(
      {
        model: req.model,
        messages: toOpenAIMessages(req.system, req.messages),
        stream: true,
        stream_options: { include_usage: true }
      },
      { signal }
    )
    for await (const chunk of stream) {
      const text = chunk.choices?.[0]?.delta?.content
      if (text) yield { type: 'delta', text }
      if (chunk.usage) yield { type: 'usage', inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens }
    }
  }
}
