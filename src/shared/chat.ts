/** Events pushed from main to the renderer while a reply streams. Contains no secrets. */
export type ChatStreamEvent =
  | { type: 'delta'; conversationId: string; messageId: string; text: string }
  | { type: 'done'; conversationId: string; messageId: string; inputTokens?: number; outputTokens?: number }
  | { type: 'error'; conversationId: string; messageId: string; error: string }
  | { type: 'stopped'; conversationId: string; messageId: string; error?: string }

export const CHAT_EVENT_CHANNEL = 'chat:event'

export const MAX_IMAGE_BASE64 = 7_000_000 // ~5 MB of image bytes
export const MAX_TEXT_CHARS = 300_000
export const MAX_ATTACHMENTS = 6
