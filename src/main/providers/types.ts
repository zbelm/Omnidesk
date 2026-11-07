import type { ProviderId } from '@shared/types'

export interface Attachment {
  kind: 'image' | 'text'
  name: string
  mime: string
  /** base64 for images, utf-8 text for text files */
  data: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  attachments?: Attachment[]
}

export interface ModelInfo {
  id: string
  name: string
  /** true / false when the provider tells us, null when unknown */
  vision: boolean | null
  contextWindow: number | null
}

export interface ProviderCapabilities {
  streaming: boolean
  systemPrompt: boolean
  imageInput: boolean
  textFiles: boolean
}

export interface StreamRequest {
  model: string
  system?: string
  messages: ChatMessage[]
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }

/** One adapter per provider; the UI only ever sees this shape. */
export interface ProviderAdapter {
  id: ProviderId
  label: string
  capabilities: ProviderCapabilities
  listModels(apiKey: string, signal?: AbortSignal): Promise<ModelInfo[]>
  stream(req: StreamRequest, apiKey: string, signal: AbortSignal): AsyncIterable<StreamEvent>
}

export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

/** Render a text attachment as a labelled block so the model knows where it came from. */
export function textAttachmentBlock(a: Attachment): string {
  return `<attached_file name="${a.name.replace(/"/g, "'")}">\n${a.data}\n</attached_file>`
}

/** Turn an SDK/network error into a short, user-readable message. Never includes the API key. */
export function describeProviderError(e: unknown): string {
  let err = e as { status?: number; name?: string; message?: string; code?: string }
  const raw = err?.message ?? ''
  // Gemini reports a bad key as HTTP 400 with the real reason buried in (sometimes nested) JSON.
  if (/API_KEY_INVALID|API key not valid/i.test(raw)) return 'Invalid API key (the provider rejected it).'
  if (err && typeof err === 'object') err = { ...err, message: unwrapJsonMessage(raw) }
  if (err?.name === 'AbortError' || err?.name === 'APIUserAbortError') return 'Stopped'
  switch (err?.status) {
    case 400: return `Request rejected by the provider: ${clean(err.message)}`
    case 401: return 'Invalid API key (the provider rejected it).'
    case 403: return 'Access denied for this key or model.'
    case 404: return 'Model not found, or not available to this key.'
    case 429: return 'Rate limit or quota reached. Try again later or check your plan.'
    case 500: case 502: case 503: case 529: return 'The provider is having problems right now. Try again shortly.'
  }
  if (err?.code === 'ENOTFOUND' || err?.code === 'ECONNREFUSED' || err?.code === 'ETIMEDOUT' || /fetch failed|network/i.test(err?.message ?? '')) {
    return 'Could not reach the provider. Check your internet connection.'
  }
  return clean(err?.message) || 'Unknown error'
}

/** If a message is a JSON error envelope, return the human message inside it. */
function unwrapJsonMessage(m: string): string {
  let cur = m
  for (let i = 0; i < 3; i++) {
    try {
      const j = JSON.parse(cur) as { error?: { message?: string } | string; message?: string }
      const next = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message
      if (!next || next === cur) break
      cur = next
    } catch { break }
  }
  return cur
}

function clean(m?: string): string {
  return (m ?? '').replace(/\b(sk-[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,})\b/g, '[redacted]').slice(0, 400)
}
