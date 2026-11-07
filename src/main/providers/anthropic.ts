import Anthropic from '@anthropic-ai/sdk'
import type { ProviderAdapter, StreamEvent, ModelInfo, ChatMessage } from './types'
import { textAttachmentBlock } from './types'

type MediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: MediaType; data: string } }

export function toAnthropicMessages(messages: ChatMessage[]): { role: 'user' | 'assistant'; content: string | Block[] }[] {
  return messages.map((m) => {
    if (!m.attachments?.length) return { role: m.role, content: m.text }
    const blocks: Block[] = []
    for (const a of m.attachments) {
      if (a.kind === 'image') {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mime as MediaType, data: a.data } })
      } else blocks.push({ type: 'text', text: textAttachmentBlock(a) })
    }
    blocks.push({ type: 'text', text: m.text || '(see attachments)' })
    return { role: m.role, content: blocks }
  })
}

export const anthropicAdapter: ProviderAdapter = {
  id: 'anthropic',
  label: 'Anthropic',
  capabilities: { streaming: true, systemPrompt: true, imageInput: true, textFiles: true },

  async listModels(apiKey, signal): Promise<ModelInfo[]> {
    const client = new Anthropic({ apiKey })
    const out: ModelInfo[] = []
    for await (const m of client.models.list({ limit: 100 }, { signal })) {
      out.push({
        id: m.id,
        name: m.display_name ?? m.id,
        vision: m.capabilities?.image_input?.supported ?? null,
        contextWindow: m.max_input_tokens ?? null
      })
    }
    return out
  },

  async *stream(req, apiKey, signal): AsyncIterable<StreamEvent> {
    const client = new Anthropic({ apiKey })
    const stream = await client.messages.create(
      {
        model: req.model,
        max_tokens: 8192,
        system: req.system || undefined,
        messages: toAnthropicMessages(req.messages) as Anthropic.MessageParam[],
        stream: true
      },
      { signal }
    )
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
        yield { type: 'delta', text: ev.delta.text }
      } else if (ev.type === 'message_start') {
        yield { type: 'usage', inputTokens: ev.message.usage.input_tokens }
      } else if (ev.type === 'message_delta') {
        yield { type: 'usage', outputTokens: ev.usage.output_tokens }
      }
    }
  }
}
