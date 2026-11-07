import { create } from 'zustand'
import { call, errMsg } from '@/lib/api'
import type { ChannelInput, ChannelOutput } from '@shared/contract'
import type { ChatStreamEvent } from '@shared/chat'
import type { ProviderId } from '@shared/types'

export type Conversation = ChannelOutput<'chat:list'>[number]
export type MessageView = ChannelOutput<'chat:get'>['messages'][number]
export type ProviderStatus = ChannelOutput<'providers:list'>[number]
export type ModelEntry = ChannelOutput<'providers:models'>[number]

export type OutgoingAttachment = NonNullable<ChannelInput<'chat:send'>['attachments']>[number]

interface ChatState {
  conversations: Conversation[]
  query: string
  activeId: string | null
  active: Conversation | null
  messages: MessageView[]
  streamingId: string | null // message id currently streaming
  providers: ProviderStatus[]
  models: Partial<Record<ProviderId, ModelEntry[]>>
  modelError: Partial<Record<ProviderId, string>>
  error: string
  loadProviders: () => Promise<void>
  loadModels: (p: ProviderId, refresh?: boolean) => Promise<void>
  loadList: () => Promise<void>
  setQuery: (q: string) => Promise<void>
  open: (id: string | null) => Promise<void>
  create: (provider: ProviderId, model: string, projectId?: string | null, assistantId?: string | null) => Promise<void>
  update: (patch: { title?: string; pinned?: boolean; provider?: ProviderId; model?: string; systemPrompt?: string; projectId?: string | null; assistantId?: string | null }) => Promise<void>
  updateOther: (id: string, patch: { title?: string; pinned?: boolean }) => Promise<void>
  remove: (id: string) => Promise<void>
  send: (text: string, attachments: OutgoingAttachment[]) => Promise<void>
  regenerate: (messageId: string) => Promise<void>
  stop: () => Promise<void>
  applyEvent: (ev: ChatStreamEvent) => void
}

// Streaming deltas arrive very fast; coalesce them into one state update per animation frame.
const pending = new Map<string, string>()
let rafId = 0

export const useChat = create<ChatState>((set, get) => {
  const flush = () => {
    rafId = 0
    if (pending.size === 0) return
    const batch = new Map(pending)
    pending.clear()
    set((s) => ({ messages: s.messages.map((m) => (batch.has(m.id) ? { ...m, content: m.content + batch.get(m.id) } : m)) }))
  }
  const refreshActive = async () => {
    const id = get().activeId
    if (!id) return
    const r = await call('chat:get', { id })
    set({ active: r.conversation, messages: r.messages, streamingId: r.messages.find((m) => m.status === 'streaming')?.id ?? null })
  }

  return {
    conversations: [], query: '', activeId: null, active: null, messages: [], streamingId: null,
    providers: [], models: {}, modelError: {}, error: '',

    async loadProviders() { set({ providers: await call('providers:list') }) },
    async loadModels(p, refresh) {
      try {
        const list = await call('providers:models', { provider: p, refresh })
        set((s) => ({ models: { ...s.models, [p]: list }, modelError: { ...s.modelError, [p]: undefined } }))
      } catch (e) {
        set((s) => ({ modelError: { ...s.modelError, [p]: errMsg(e) } }))
      }
    },
    async loadList() { set({ conversations: await call('chat:list', { query: get().query || undefined }) }) },
    async setQuery(query) { set({ query }); await get().loadList() },

    async open(id) {
      if (!id) { set({ activeId: null, active: null, messages: [], streamingId: null }); return }
      set({ activeId: id, error: '' })
      await refreshActive()
    },
    async create(provider, model, projectId, assistantId) {
      const c = await call('chat:create', { provider, model, projectId: projectId ?? null, assistantId: assistantId ?? null })
      await get().loadList()
      await get().open(c.id)
    },
    async update(patch) {
      const id = get().activeId
      if (!id) return
      const c = await call('chat:update', { id, ...patch })
      set({ active: c })
      await get().loadList()
    },
    async updateOther(id, patch) {
      await call('chat:update', { id, ...patch })
      await get().loadList()
      if (id === get().activeId) await refreshActive()
    },
    async remove(id) {
      await call('chat:delete', { id })
      if (get().activeId === id) await get().open(null)
      await get().loadList()
    },
    async send(text, attachments) {
      const id = get().activeId
      if (!id) return
      set({ error: '' })
      try {
        await call('chat:send', { conversationId: id, text, attachments })
        await refreshActive()
        await get().loadList()
      } catch (e) { set({ error: errMsg(e) }) }
    },
    async regenerate(messageId) {
      const id = get().activeId
      if (!id) return
      set({ error: '' })
      try {
        await call('chat:regenerate', { conversationId: id, messageId })
        await refreshActive()
      } catch (e) { set({ error: errMsg(e) }) }
    },
    async stop() {
      const id = get().activeId
      if (id) await call('chat:stop', { conversationId: id })
    },

    applyEvent(ev) {
      if (ev.conversationId !== get().activeId) { if (ev.type !== 'delta') void get().loadList(); return }
      if (ev.type === 'delta') {
        pending.set(ev.messageId, (pending.get(ev.messageId) ?? '') + ev.text)
        if (!rafId) rafId = requestAnimationFrame(flush)
        return
      }
      flush()
      // Terminal event: reload the persisted message so the UI shows exactly what was saved.
      void refreshActive().then(() => get().loadList())
    }
  }
})
