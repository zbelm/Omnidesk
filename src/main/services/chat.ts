import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, like, or, sql } from 'drizzle-orm'
import type { Db } from '../db'
import { conversations, messages, projects, usageRecords } from '../db/schema'
import type { ProviderId } from '@shared/types'
import type { ChatStreamEvent } from '@shared/chat'
import type { Attachment, ChatMessage, ProviderAdapter } from '../providers/types'
import { describeProviderError } from '../providers/types'
import type { Audit } from './audit'

export interface ChatDeps {
  db: Db
  audit: Audit
  getAdapter: (id: ProviderId) => ProviderAdapter
  getKey: (id: ProviderId) => string | null
  emit: (ev: ChatStreamEvent) => void
  /** Resolves an assistant to the text/permissions it adds. Returns null if it no longer exists. */
  assistantContext?: (assistantId: string, projectId: string | null) => { system: string; includeProjectInstructions: boolean; skills: { name: string }[] } | null
}

export function createChat({ db, audit, getAdapter, getKey, emit, assistantContext }: ChatDeps) {
  const running = new Map<string, AbortController>() // conversationId -> controller

  const convoRow = (id: string) => {
    const c = db.select().from(conversations).where(eq(conversations.id, id)).get()
    if (!c) throw new Error('Conversation not found')
    return c
  }
  const parseAtt = (s: string): Attachment[] => { try { return JSON.parse(s) as Attachment[] } catch { return [] } }
  const toView = (m: typeof messages.$inferSelect) => ({
    id: m.id, conversationId: m.conversationId, role: m.role as 'user' | 'assistant', content: m.content,
    attachments: parseAtt(m.attachments).map((a) => ({ kind: a.kind, name: a.name, mime: a.mime, size: a.data.length })),
    status: m.status as 'complete' | 'streaming' | 'error' | 'stopped', error: m.error, model: m.model,
    inputTokens: m.inputTokens, outputTokens: m.outputTokens, createdAt: m.createdAt
  })

  /** The system text for any request: project instructions (if allowed), then the assistant, then the user's own prompt. Chat and Compare share this. */
  function systemText(s: { projectId: string | null; assistantId: string | null; systemPrompt: string }): string {
    const parts: string[] = []
    const ctx = s.assistantId ? assistantContext?.(s.assistantId, s.projectId) ?? null : null
    // An assistant with project access "none" never sees project instructions, even if a project is selected.
    if (s.projectId && (!ctx || ctx.includeProjectInstructions)) {
      const p = db.select().from(projects).where(eq(projects.id, s.projectId)).get()
      if (p?.instructions.trim()) parts.push(`Project "${p.name}" instructions:\n${p.instructions.trim()}`)
    }
    if (ctx) parts.push(ctx.system)
    if (s.systemPrompt.trim()) parts.push(s.systemPrompt.trim())
    return parts.join('\n\n')
  }
  const systemFor = (c: typeof conversations.$inferSelect) => systemText(c)

  async function runStream(conversationId: string, assistantId: string): Promise<void> {
    const c = convoRow(conversationId)
    const provider = c.provider as ProviderId
    const adapter = getAdapter(provider)
    const key = getKey(provider)
    const fail = (error: string, status: 'error' | 'stopped' = 'error') => {
      db.update(messages).set({ status, error: status === 'error' ? error : null }).where(eq(messages.id, assistantId)).run()
      emit({ type: status === 'error' ? 'error' : 'stopped', conversationId, messageId: assistantId, error })
    }
    if (!key) return fail(`No ${adapter.label} API key saved. Add one in Settings → Providers.`)

    const history = db.select().from(messages)
      .where(and(eq(messages.conversationId, conversationId), sql`${messages.id} != ${assistantId}`))
      .orderBy(asc(messages.createdAt), asc(messages.id)).all()
    const chatMessages: ChatMessage[] = history
      .filter((m) => m.status === 'complete' || m.role === 'user')
      .map((m) => ({ role: m.role as 'user' | 'assistant', text: m.content, attachments: parseAtt(m.attachments) }))

    const controller = new AbortController()
    running.set(conversationId, controller)
    let content = ''
    let inTok: number | undefined
    let outTok: number | undefined
    let lastSave = Date.now()
    try {
      for await (const ev of adapter.stream({ model: c.model, system: systemFor(c), messages: chatMessages }, key, controller.signal)) {
        if (ev.type === 'delta') {
          content += ev.text
          emit({ type: 'delta', conversationId, messageId: assistantId, text: ev.text })
          if (Date.now() - lastSave > 1000) {
            db.update(messages).set({ content }).where(eq(messages.id, assistantId)).run()
            lastSave = Date.now()
          }
        } else {
          inTok = ev.inputTokens ?? inTok
          outTok = ev.outputTokens ?? outTok
        }
      }
      db.update(messages).set({ content, status: 'complete', error: null, model: c.model, inputTokens: inTok ?? null, outputTokens: outTok ?? null })
        .where(eq(messages.id, assistantId)).run()
      db.insert(usageRecords).values({ at: Date.now(), provider, model: c.model, conversationId, inputTokens: inTok ?? 0, outputTokens: outTok ?? 0 }).run()
      db.update(conversations).set({ updatedAt: Date.now() }).where(eq(conversations.id, conversationId)).run()
      emit({ type: 'done', conversationId, messageId: assistantId, inputTokens: inTok, outputTokens: outTok })
    } catch (e) {
      db.update(messages).set({ content }).where(eq(messages.id, assistantId)).run()
      if (controller.signal.aborted) fail('Stopped', 'stopped')
      else fail(describeProviderError(e))
    } finally {
      running.delete(conversationId)
    }
  }

  return {
    list(query?: string) {
      const q = query?.trim()
      const base = db.select().from(conversations)
      const rows = q
        ? base.where(or(
            like(conversations.title, `%${q}%`),
            sql`exists (select 1 from messages m where m.conversation_id = ${conversations.id} and m.content like ${'%' + q + '%'})`
          )).orderBy(desc(conversations.pinned), desc(conversations.updatedAt)).all()
        : base.orderBy(desc(conversations.pinned), desc(conversations.updatedAt)).all()
      return rows
    },
    create(input: { provider: ProviderId; model: string; systemPrompt?: string; projectId?: string | null; title?: string; assistantId?: string | null }) {
      const now = Date.now()
      const row = {
        id: randomUUID(), title: input.title ?? 'New conversation', provider: input.provider, model: input.model,
        systemPrompt: input.systemPrompt ?? '', projectId: input.projectId ?? null, assistantId: input.assistantId ?? null, pinned: false, createdAt: now, updatedAt: now
      }
      db.insert(conversations).values(row).run()
      return row
    },
    systemText,

    /**
     * Starts a conversation that already contains one finished exchange (used by "Continue in chat" from a comparison).
     * The model and settings are the ones that produced the reply, so the next message continues from exactly that.
     */
    importExchange(input: {
      provider: ProviderId; model: string; title: string; systemPrompt: string; projectId: string | null; assistantId: string | null
      prompt: string; attachments: Attachment[]; reply: string; inputTokens: number | null; outputTokens: number | null
    }) {
      const c = this.create({ provider: input.provider, model: input.model, title: input.title.slice(0, 60) || 'Comparison', systemPrompt: input.systemPrompt, projectId: input.projectId, assistantId: input.assistantId })
      const now = Date.now()
      db.insert(messages).values({ id: randomUUID(), conversationId: c.id, role: 'user', content: input.prompt, attachments: JSON.stringify(input.attachments), status: 'complete', createdAt: now }).run()
      db.insert(messages).values({
        id: randomUUID(), conversationId: c.id, role: 'assistant', content: input.reply, status: 'complete', model: input.model,
        inputTokens: input.inputTokens, outputTokens: input.outputTokens, createdAt: now + 1
      }).run()
      return c
    },

    get(id: string) {
      const c = convoRow(id)
      const msgs = db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.createdAt), asc(messages.id)).all()
      return { conversation: c, messages: msgs.map(toView), streaming: running.has(id) }
    },
    update(id: string, patch: Partial<{ title: string; pinned: boolean; provider: ProviderId; model: string; systemPrompt: string; projectId: string | null; assistantId: string | null }>) {
      convoRow(id)
      db.update(conversations).set(patch).where(eq(conversations.id, id)).run()
      return convoRow(id)
    },
    delete(id: string) {
      running.get(id)?.abort()
      db.delete(conversations).where(eq(conversations.id, id)).run()
    },
    stop(id: string) { running.get(id)?.abort() },
    isRunning: (id: string) => running.has(id),

    /** Saves the user message and starts streaming the reply in the background. */
    send(conversationId: string, text: string, attachments: Attachment[]) {
      const c = convoRow(conversationId)
      if (running.has(conversationId)) throw new Error('A response is already streaming in this conversation')
      if (!text.trim() && attachments.length === 0) throw new Error('Message is empty')
      const now = Date.now()
      const userId = randomUUID()
      db.insert(messages).values({
        id: userId, conversationId, role: 'user', content: text, attachments: JSON.stringify(attachments), status: 'complete', createdAt: now
      }).run()
      const assistantId = randomUUID()
      db.insert(messages).values({ id: assistantId, conversationId, role: 'assistant', content: '', status: 'streaming', model: c.model, createdAt: now + 1 }).run()
      const count = db.select({ n: sql<number>`count(*)` }).from(messages).where(eq(messages.conversationId, conversationId)).get()?.n ?? 0
      if (count <= 2 && c.title === 'New conversation') {
        db.update(conversations).set({ title: (text.trim() || attachments[0]?.name || 'New conversation').slice(0, 60) }).where(eq(conversations.id, conversationId)).run()
      }
      // Disclosure trail: record what category of data leaves the machine, never the content.
      audit.log('user', 'chat.send', `${c.provider}/${c.model} · ${attachments.length} attachment(s) · ${attachments.reduce((n, a) => n + a.data.length, 0)} chars · project instructions: ${c.projectId ? 'yes' : 'no'} · assistant: ${c.assistantId ? `yes (${assistantContext?.(c.assistantId, c.projectId)?.skills.length ?? 0} skills)` : 'no'}`)
      void runStream(conversationId, assistantId)
      return { userMessageId: userId, assistantMessageId: assistantId }
    },

    /** Drops the given assistant message (and anything after it) and generates it again. */
    regenerate(conversationId: string, messageId: string) {
      convoRow(conversationId)
      if (running.has(conversationId)) throw new Error('A response is already streaming in this conversation')
      const target = db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId))).get()
      if (!target || target.role !== 'assistant') throw new Error('Only assistant messages can be regenerated')
      db.delete(messages).where(and(eq(messages.conversationId, conversationId), gt(messages.createdAt, target.createdAt))).run()
      db.update(messages).set({ content: '', status: 'streaming', error: null, inputTokens: null, outputTokens: null }).where(eq(messages.id, messageId)).run()
      audit.log('user', 'chat.regenerate', conversationId)
      void runStream(conversationId, messageId)
      return { assistantMessageId: messageId }
    },

    exportMarkdown(id: string): string {
      const { conversation, messages: msgs } = this.get(id)
      const lines = [`# ${conversation.title}`, '', `_${conversation.provider} · ${conversation.model} · exported ${new Date().toISOString()}_`, '']
      for (const m of msgs) {
        lines.push(`## ${m.role === 'user' ? 'You' : 'Assistant'}`, '')
        for (const a of m.attachments) lines.push(`> attachment: ${a.name}`)
        lines.push(m.content || (m.error ? `_(error: ${m.error})_` : ''), '')
      }
      return lines.join('\n')
    },

    usageSummary() {
      return db.select({
        provider: usageRecords.provider,
        requests: sql<number>`count(*)`,
        inputTokens: sql<number>`coalesce(sum(${usageRecords.inputTokens}),0)`,
        outputTokens: sql<number>`coalesce(sum(${usageRecords.outputTokens}),0)`
      }).from(usageRecords).groupBy(usageRecords.provider).all()
    },

    /** Any message left "streaming" by a crash or quit is marked stopped on startup. */
    recoverInterrupted() {
      db.update(messages).set({ status: 'stopped' }).where(eq(messages.status, 'streaming')).run()
    }
  }
}
export type ChatService = ReturnType<typeof createChat>
