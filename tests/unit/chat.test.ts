import { describe, it, expect, beforeEach } from 'vitest'
import { resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createChat } from '../../src/main/services/chat'
import { createProviders } from '../../src/main/services/providers'
import type { ProviderAdapter, StreamRequest } from '../../src/main/providers/types'
import { describeProviderError } from '../../src/main/providers/types'
import { toAnthropicMessages } from '../../src/main/providers/anthropic'
import { toOpenAIMessages, isChatModel } from '../../src/main/providers/openai'
import { toGeminiContents } from '../../src/main/providers/gemini'
import type { ChatStreamEvent } from '../../src/shared/chat'

const img = { kind: 'image' as const, name: 'a.png', mime: 'image/png', data: 'QUJD' }
const txt = { kind: 'text' as const, name: 'n.md', mime: 'text/markdown', data: 'hello' }

function fakeAdapter(behavior: (req: StreamRequest, signal: AbortSignal) => AsyncIterable<any>): ProviderAdapter & { seen: StreamRequest[] } {
  const seen: StreamRequest[] = []
  return {
    seen, id: 'anthropic', label: 'Anthropic',
    capabilities: { streaming: true, systemPrompt: true, imageInput: true, textFiles: true },
    listModels: async () => [{ id: 'm1', name: 'M1', vision: true, contextWindow: 100 }],
    stream: (req, _k, signal) => { seen.push(req); return behavior(req, signal) }
  }
}

let db: Db
const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).$client
beforeEach(() => { db = openDb(':memory:', resolve(__dirname, '../../drizzle')) })

function setup(adapter: ProviderAdapter, key: string | null = 'k') {
  const events: ChatStreamEvent[] = []
  const chat = createChat({ db, audit: createAudit(db), getAdapter: () => adapter, getKey: () => key, emit: (e) => events.push(e) })
  const waitDone = async (conversationId: string) => { for (let i = 0; i < 200 && chat.isRunning(conversationId); i++) await new Promise((r) => setTimeout(r, 5)) }
  return { chat, events, waitDone }
}

describe('chat service', () => {
  it('streams, persists the reply and usage, and titles the conversation', async () => {
    const a = fakeAdapter(async function* () { yield { type: 'usage', inputTokens: 3 }; yield { type: 'delta', text: 'Hel' }; yield { type: 'delta', text: 'lo' }; yield { type: 'usage', outputTokens: 2 } })
    const { chat, events, waitDone } = setup(a)
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    chat.send(c.id, 'Say hello please', [])
    await waitDone(c.id)
    const g = chat.get(c.id)
    expect(g.messages.map((m) => [m.role, m.content, m.status])).toEqual([['user', 'Say hello please', 'complete'], ['assistant', 'Hello', 'complete']])
    expect(g.messages[1].inputTokens).toBe(3); expect(g.messages[1].outputTokens).toBe(2)
    expect(g.conversation.title).toBe('Say hello please')
    expect(events.filter((e) => e.type === 'delta')).toHaveLength(2)
    expect(events.at(-1)?.type).toBe('done')
    expect(chat.usageSummary()).toEqual([{ provider: 'anthropic', requests: 1, inputTokens: 3, outputTokens: 2 }])
  })

  it('reports a clear error with no key and does not call the provider', async () => {
    const a = fakeAdapter(async function* () { yield { type: 'delta', text: 'x' } })
    const { chat, waitDone } = setup(a, null)
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    chat.send(c.id, 'hi', []); await waitDone(c.id)
    const m = chat.get(c.id).messages[1]
    expect(m.status).toBe('error'); expect(m.error).toMatch(/No Anthropic API key/)
    expect(a.seen).toHaveLength(0)
  })

  it('maps provider errors, keeps partial text, and retry succeeds', async () => {
    let calls = 0
    const a = fakeAdapter(async function* () {
      calls++
      if (calls === 1) { yield { type: 'delta', text: 'partial' }; const e: any = new Error('x'); e.status = 429; throw e }
      yield { type: 'delta', text: 'fixed' }
    })
    const { chat, waitDone } = setup(a)
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    chat.send(c.id, 'go', []); await waitDone(c.id)
    let m = chat.get(c.id).messages[1]
    expect(m.status).toBe('error'); expect(m.error).toMatch(/Rate limit/); expect(m.content).toBe('partial')
    chat.regenerate(c.id, m.id); await waitDone(c.id)
    m = chat.get(c.id).messages[1]
    expect(m.status).toBe('complete'); expect(m.content).toBe('fixed'); expect(m.error).toBeNull()
    // the failed attempt is not replayed to the model as history
    expect(a.seen[1].messages.map((x) => x.role)).toEqual(['user'])
  })

  it('stop aborts the stream and marks the message stopped', async () => {
    const a = fakeAdapter(async function* (_r, signal) {
      yield { type: 'delta', text: 'one ' }
      await new Promise((res) => setTimeout(res, 30))
      if (signal.aborted) { const e = new Error('abort'); e.name = 'AbortError'; throw e }
      await new Promise((res) => setTimeout(res, 2000))
    })
    const { chat, events, waitDone } = setup(a)
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    chat.send(c.id, 'slow', []); await new Promise((r) => setTimeout(r, 10)); chat.stop(c.id); await waitDone(c.id)
    const m = chat.get(c.id).messages[1]
    expect(m.status).toBe('stopped'); expect(m.content).toBe('one ')
    expect(events.at(-1)?.type).toBe('stopped')
  })

  it('rejects concurrent sends in one conversation and empty messages', async () => {
    const a = fakeAdapter(async function* (_r, signal) { await new Promise((r) => setTimeout(r, 50)); if (signal.aborted) return; yield { type: 'delta', text: 'x' } })
    const { chat, waitDone } = setup(a)
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    expect(() => chat.send(c.id, '   ', [])).toThrow(/empty/)
    chat.send(c.id, 'a', [])
    expect(() => chat.send(c.id, 'b', [])).toThrow(/already streaming/)
    await waitDone(c.id)
  })

  it('includes project instructions and system prompt, and records a disclosure audit entry (without content)', async () => {
    const a = fakeAdapter(async function* () { yield { type: 'delta', text: 'ok' } })
    const audit = createAudit(db)
    const chat = createChat({ db, audit, getAdapter: () => a, getKey: () => 'k', emit: () => {} })
    raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','','C:/x','Use React',0,1,1)").run()
    const c = chat.create({ provider: 'anthropic', model: 'm1', projectId: 'p', systemPrompt: 'Be brief' })
    chat.send(c.id, 'secret-prompt-text', [txt])
    for (let i = 0; i < 100 && chat.isRunning(c.id); i++) await new Promise((r) => setTimeout(r, 5))
    expect(a.seen[0].system).toContain('Use React'); expect(a.seen[0].system).toContain('Be brief')
    const entry = audit.list().find((e) => e.action === 'chat.send')!
    expect(entry.detail).toContain('1 attachment'); expect(entry.detail).not.toContain('secret-prompt-text'); expect(entry.detail).not.toContain('hello')
  })

  it('searches titles and message bodies, pins, and exports markdown', async () => {
    const a = fakeAdapter(async function* () { yield { type: 'delta', text: 'purple elephants' } })
    const { chat, waitDone } = setup(a)
    const c1 = chat.create({ provider: 'anthropic', model: 'm1', title: 'Alpha' })
    const c2 = chat.create({ provider: 'anthropic', model: 'm1', title: 'Beta' })
    chat.send(c1.id, 'hi', []); await waitDone(c1.id)
    expect(chat.list('elephants').map((c) => c.id)).toEqual([c1.id])
    expect(chat.list('Beta').map((c) => c.id)).toEqual([c2.id])
    chat.update(c2.id, { pinned: true })
    expect(chat.list()[0].id).toBe(c2.id)
    expect(chat.exportMarkdown(c1.id)).toContain('purple elephants')
    chat.delete(c1.id)
    expect(chat.list().map((c) => c.id)).toEqual([c2.id])
  })

  it('recovers messages left streaming after a crash', () => {
    const { chat } = setup(fakeAdapter(async function* () {}))
    const c = chat.create({ provider: 'anthropic', model: 'm1' })
    raw(db).prepare("insert into messages (id,conversation_id,role,content,status,created_at) values ('x',?,'assistant','part','streaming',1)").run(c.id)
    chat.recoverInterrupted()
    expect(chat.get(c.id).messages[0].status).toBe('stopped')
  })
})

describe('providers service', () => {
  it('tests a connection, never reports connected without a key, and invalidates on key change', async () => {
    const a = fakeAdapter(async function* () {})
    let key: string | null = null
    const svc = createProviders({ adapters: () => [a], getAdapter: () => a, getKey: () => key, audit: createAudit(db) })
    expect((await svc.test('anthropic')).ok).toBe(false)
    key = 'k'
    const r = await svc.test('anthropic'); expect(r.ok).toBe(true); expect(r.modelCount).toBe(1)
    expect(svc.status(() => true)[0].lastTest?.ok).toBe(true)
    svc.invalidate('anthropic')
    expect(svc.status(() => true)[0].lastTest).toBeNull()
  })
  it('surfaces a friendly error when listing fails', async () => {
    const a = fakeAdapter(async function* () {}); a.listModels = async () => { const e: any = new Error('bad'); e.status = 401; throw e }
    const svc = createProviders({ adapters: () => [a], getAdapter: () => a, getKey: () => 'k', audit: createAudit(db) })
    const r = await svc.test('anthropic'); expect(r.ok).toBe(false); expect(r.message).toMatch(/Invalid API key/)
  })
})

describe('provider message mapping', () => {
  const msgs = [{ role: 'user' as const, text: 'look', attachments: [img, txt] }, { role: 'assistant' as const, text: 'ok' }]
  it('anthropic: image block + text block + prompt', () => {
    const out = toAnthropicMessages(msgs)
    const blocks = out[0].content as any[]
    expect(blocks[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } })
    expect(blocks[1].text).toContain('<attached_file name="n.md">'); expect(blocks.at(-1).text).toBe('look')
    expect(out[1]).toEqual({ role: 'assistant', content: 'ok' })
  })
  it('openai: system first, data-url images', () => {
    const out = toOpenAIMessages('sys', msgs) as any[]
    expect(out[0]).toEqual({ role: 'system', content: 'sys' })
    expect(out[1].content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } })
  })
  it('gemini: roles map to user/model and images become inlineData', () => {
    const out = toGeminiContents(msgs)
    expect(out[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: 'QUJD' } })
    expect(out[1].role).toBe('model')
  })
  it('openai model filter keeps chat models only', () => {
    expect(['gpt-4o', 'o3', 'chatgpt-4o-latest'].every(isChatModel)).toBe(true)
    expect(['text-embedding-3-small', 'whisper-1', 'dall-e-3', 'gpt-4o-realtime-preview', 'tts-1', 'gpt-image-1'].some(isChatModel)).toBe(false)
  })
})

describe('describeProviderError', () => {
  it('maps statuses and redacts key-like strings', () => {
    expect(describeProviderError({ status: 401 })).toMatch(/Invalid API key/)
    expect(describeProviderError({ status: 404 })).toMatch(/Model not found/)
    expect(describeProviderError({ message: 'fetch failed' })).toMatch(/Could not reach/)
    expect(describeProviderError({ status: 400, message: 'bad key sk-abcdef123456789 here' })).not.toContain('sk-abcdef123456789')
    expect(describeProviderError({ name: 'AbortError' })).toBe('Stopped')
    const gem = '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'
    expect(describeProviderError({ status: 400, message: gem })).toBe('Invalid API key (the provider rejected it).')
    expect(describeProviderError({ status: 400, message: '{"error":{"message":"Unsupported parameter foo"}}' })).toContain('Unsupported parameter foo')
  })
})
