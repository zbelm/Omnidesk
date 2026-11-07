import { describe, it, expect, beforeEach } from 'vitest'
import { resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'
import { createAudit } from '../../src/main/services/audit'
import { createChat } from '../../src/main/services/chat'
import { createCompare } from '../../src/main/services/compare'
import type { ModelInfo, ProviderAdapter, StreamRequest } from '../../src/main/providers/types'
import type { ProviderId } from '../../src/shared/types'
import { comparisonToJson, comparisonToMarkdown, type ComparePush } from '../../src/shared/compare'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const img = { kind: 'image' as const, name: 'a.png', mime: 'image/png', data: 'QUJD' }
const doc = { kind: 'text' as const, name: 'n.md', mime: 'text/markdown', data: 'hello' }

type Behavior = (req: StreamRequest, signal: AbortSignal) => AsyncIterable<any>
const LABEL: Record<ProviderId, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini' }

let db: Db
let behaviors: Record<ProviderId, Behavior>
let seen: Record<ProviderId, StreamRequest[]>
let keys: Record<ProviderId, string | null>
let models: Record<ProviderId, ModelInfo[]>
let pushes: ComparePush[]
const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): any[] } } }).$client

const say = (text: string, ms = 0): Behavior => async function* (_r, signal) {
  for (const w of text.split(' ')) {
    if (signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
    yield { type: 'delta', text: w + ' ' }
    if (ms) await sleep(ms)
  }
  yield { type: 'usage', inputTokens: 4, outputTokens: text.split(' ').length }
}
/** Waits until aborted, like a request that is still in flight. */
const hang: Behavior = async function* (_r, signal) {
  yield { type: 'delta', text: 'partial ' }
  await new Promise<void>((res) => signal.addEventListener('abort', () => res()))
  const e = new Error('aborted'); e.name = 'AbortError'; throw e
}
const fail = (status: number): Behavior => async function* () { const e: any = new Error('boom'); e.status = status; throw e }

function adapterFor(id: ProviderId): ProviderAdapter {
  return {
    id, label: LABEL[id], capabilities: { streaming: true, systemPrompt: true, imageInput: id !== 'gemini', textFiles: true },
    listModels: async () => models[id],
    stream: (req, _k, signal) => { seen[id].push(req); return behaviors[id](req, signal) }
  }
}

let chat: ReturnType<typeof createChat>
let compare: ReturnType<typeof createCompare>
let systemCalls: { projectId: string | null; assistantId: string | null; systemPrompt: string }[]

beforeEach(() => {
  db = openDb(':memory:', resolve(__dirname, '../../drizzle'))
  behaviors = { anthropic: say('alpha answer'), openai: say('beta answer'), gemini: say('gamma answer') }
  seen = { anthropic: [], openai: [], gemini: [] }
  keys = { anthropic: 'k', openai: 'k', gemini: 'k' }
  models = {
    anthropic: [{ id: 'a-vis', name: 'A', vision: true, contextWindow: 1 }, { id: 'a-text', name: 'A text', vision: false, contextWindow: 1 }],
    openai: [{ id: 'o-1', name: 'O', vision: true, contextWindow: 1 }, { id: 'o-unknown', name: 'O?', vision: null, contextWindow: 1 }],
    gemini: [{ id: 'g-1', name: 'G', vision: true, contextWindow: 1 }]
  }
  pushes = []; systemCalls = []
  const audit = createAudit(db)
  chat = createChat({ db, audit, getAdapter: adapterFor, getKey: (id) => keys[id], emit: () => {} })
  compare = createCompare({
    db, audit, getAdapter: adapterFor, getKey: (id) => keys[id], getModels: async (id) => models[id],
    systemText: (s) => { systemCalls.push(s); return chat.systemText(s) }, importExchange: (i) => chat.importExchange(i), emit: (p) => pushes.push(p)
  })
})

async function settled(id: string, ms = 5000) {
  const t0 = Date.now()
  for (;;) {
    const v = compare.get(id)
    if (v.results.every((r) => r.status !== 'running')) return v
    if (Date.now() - t0 > ms) throw new Error('timed out: ' + v.results.map((r) => `${r.model}:${r.status}`).join(','))
    await sleep(10)
  }
}
const two = [{ provider: 'anthropic' as const, model: 'a-vis' }, { provider: 'openai' as const, model: 'o-1' }]
const byModel = (v: ReturnType<typeof compare.get>) => Object.fromEntries(v.results.map((r) => [r.model, r]))

describe('model comparison', () => {
  it('sends the same prompt to every model and each streams, saves tokens and timing on its own', async () => {
    const { id } = await compare.start({ prompt: 'Explain tides', attachments: [], targets: [...two, { provider: 'gemini', model: 'g-1' }] })
    const v = await settled(id)
    expect(v.title).toBe('Explain tides')
    const r = byModel(v)
    expect([r['a-vis'].content, r['o-1'].content, r['g-1'].content]).toEqual(['alpha answer ', 'beta answer ', 'gamma answer '])
    expect(v.results.map((x) => x.status)).toEqual(['complete', 'complete', 'complete'])
    expect(v.results.map((x) => x.position)).toEqual([0, 1, 2])
    for (const x of v.results) { expect(x.outputTokens).toBe(2); expect(x.inputTokens).toBe(4); expect(x.firstTokenAt!).toBeGreaterThanOrEqual(x.startedAt!); expect(x.endedAt!).toBeGreaterThanOrEqual(x.firstTokenAt!) }
    for (const p of ['anthropic', 'openai', 'gemini'] as const) expect(seen[p].map((q) => q.messages[0].text)).toEqual(['Explain tides'])
    expect(seen.anthropic[0].model).toBe('a-vis'); expect(seen.openai[0].model).toBe('o-1')
    // usage is recorded for each provider, like chat
    expect(raw(db).prepare('select provider, input_tokens as i from usage_records order by provider').all()).toHaveLength(3)
    expect(pushes.some((p) => p.type === 'delta')).toBe(true)
  })

  it('runs the panes at the same time: a slow model does not hold up the fast ones', async () => {
    behaviors.anthropic = say('slow one two three', 60)
    const { id } = await compare.start({ prompt: 'q', attachments: [], targets: two })
    await sleep(120)
    const mid = byModel(compare.get(id))
    expect(mid['o-1'].status).toBe('complete')       // fast one is already done…
    expect(mid['a-vis'].status).toBe('running')      // …while the slow one is still streaming
    expect(mid['a-vis'].content).toMatch(/^slow /)   // and reading a running pane returns its text so far (not the once-a-second database copy)
    expect('slow one two three '.startsWith(mid['a-vis'].content)).toBe(true)
    expect((await settled(id)).results.every((r) => r.status === 'complete')).toBe(true)
  })

  it('one model failing does not affect the others, and the error is readable', async () => {
    behaviors.openai = fail(429)
    const v = await settled((await compare.start({ prompt: 'q', attachments: [], targets: two })).id)
    const r = byModel(v)
    expect(r['a-vis'].status).toBe('complete'); expect(r['a-vis'].content).toBe('alpha answer ')
    expect(r['o-1'].status).toBe('error'); expect(r['o-1'].error).toMatch(/Rate limit/); expect(r['o-1'].endedAt).not.toBeNull()
  })

  it('a model with no API key is "not run" with the reason; the others still answer', async () => {
    keys.openai = null
    const v = await settled((await compare.start({ prompt: 'q', attachments: [], targets: two })).id)
    const r = byModel(v)
    expect(r['o-1'].status).toBe('skipped'); expect(r['o-1'].error).toMatch(/No OpenAI API key/)
    expect(seen.openai).toHaveLength(0)
    expect(r['a-vis'].status).toBe('complete')
  })

  it('images: a model that cannot see them is not run (never silently sent the text alone); unknown vision runs with a note', async () => {
    const v = await settled((await compare.start({
      prompt: 'what is this', attachments: [img],
      targets: [{ provider: 'anthropic', model: 'a-text' }, { provider: 'openai', model: 'o-unknown' }, { provider: 'gemini', model: 'g-1' }, { provider: 'openai', model: 'o-1' }]
    })).id)
    const r = byModel(v)
    expect(r['a-text'].status).toBe('skipped'); expect(r['a-text'].error).toMatch(/does not accept images/)
    expect(r['g-1'].status).toBe('skipped'); expect(r['g-1'].error).toMatch(/do not accept images/)   // provider-level: no image input at all
    expect(r['o-unknown'].status).toBe('complete'); expect(r['o-unknown'].note).toMatch(/not known/)
    expect(r['o-1'].status).toBe('complete'); expect(r['o-1'].note).toBeNull()
    expect(seen.anthropic).toHaveLength(0); expect(seen.gemini).toHaveLength(0)
    expect(seen.openai[0].messages[0].attachments).toEqual([img])                                         // attachments really are sent
  })

  it('text attachments are fine for every model', async () => {
    const v = await settled((await compare.start({ prompt: 'summarise', attachments: [doc], targets: [{ provider: 'anthropic', model: 'a-text' }, { provider: 'gemini', model: 'g-1' }] })).id)
    expect(v.results.map((r) => r.status)).toEqual(['complete', 'complete'])
    expect(v.attachments).toEqual([{ kind: 'text', name: 'n.md', mime: 'text/markdown', size: 5 }])        // metadata only; never the contents
  })

  it('uses the same system text a chat would (project, assistant, own instructions), once per request', async () => {
    raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','','C:/x','Use React',0,1,1)").run()
    const v = await settled((await compare.start({ prompt: 'q', attachments: [], targets: two, projectId: 'p', systemPrompt: 'Be brief' })).id)
    expect(v.projectId).toBe('p'); expect(v.systemPrompt).toBe('Be brief')
    for (const p of ['anthropic', 'openai'] as const) expect(seen[p][0].system).toBe('Project "Site" instructions:\nUse React\n\nBe brief')
    expect(systemCalls).toHaveLength(2)
    // no system text at all -> the field is omitted, not an empty string
    const v2 = await settled((await compare.start({ prompt: 'q2', attachments: [], targets: two })).id)
    expect(v2.results.every((r) => r.status === 'complete')).toBe(true)
    expect(seen.anthropic[1].system).toBeUndefined()
  })

  it('validates the request: 2–6 distinct models, and something to send', async () => {
    await expect(compare.start({ prompt: 'q', attachments: [], targets: [two[0]] })).rejects.toThrow(/at least 2/)
    const seven = Array.from({ length: 7 }, (_, i) => ({ provider: 'openai' as const, model: `m${i}` }))
    await expect(compare.start({ prompt: 'q', attachments: [], targets: seven })).rejects.toThrow(/At most 6/)
    await expect(compare.start({ prompt: 'q', attachments: [], targets: [two[0], two[0]] })).rejects.toThrow(/selected twice/)
    await expect(compare.start({ prompt: '  ', attachments: [], targets: two })).rejects.toThrow(/Write a prompt/)
    expect(compare.list()).toEqual([])                                                                     // nothing half-created
  })

  it('stop ends one pane (keeping its partial text) or all of them; finished panes are unaffected', async () => {
    behaviors.anthropic = hang; behaviors.gemini = hang
    const { id } = await compare.start({ prompt: 'q', attachments: [], targets: [...two, { provider: 'gemini', model: 'g-1' }] })
    await sleep(60)
    const a = compare.get(id).results[0]
    compare.stop(id, a.id)
    await sleep(60)
    let r = byModel(compare.get(id))
    expect(r['a-vis'].status).toBe('stopped'); expect(r['a-vis'].content).toBe('partial ')
    expect(r['o-1'].status).toBe('complete')
    expect(r['g-1'].status).toBe('running')
    compare.stop(id)
    r = byModel(await settled(id))
    expect(r['g-1'].status).toBe('stopped'); expect(r['o-1'].status).toBe('complete')
  })

  it('retry re-runs only that pane (e.g. after adding the missing key) and leaves the rest alone', async () => {
    keys.openai = null
    const { id } = await compare.start({ prompt: 'q', attachments: [], targets: two })
    let v = await settled(id)
    expect(byModel(v)['o-1'].status).toBe('skipped')
    const before = seen.anthropic.length
    keys.openai = 'k'
    await compare.retry(byModel(v)['o-1'].id)
    v = await settled(id)
    expect(byModel(v)['o-1'].status).toBe('complete'); expect(byModel(v)['o-1'].error).toBeNull()
    expect(seen.anthropic).toHaveLength(before)                                                           // the other model was not asked again
  })

  it('retry of a failed pane clears the old error and text', async () => {
    let n = 0
    behaviors.openai = async function* () { n++; if (n === 1) { yield { type: 'delta', text: 'half ' }; const e: any = new Error('x'); e.status = 503; throw e } yield { type: 'delta', text: 'whole ' } }
    const { id } = await compare.start({ prompt: 'q', attachments: [], targets: two })
    let r = byModel(await settled(id))['o-1']
    expect(r.status).toBe('error'); expect(r.content).toBe('half ')                                       // partial text is kept on failure
    await compare.retry(r.id)
    r = byModel(await settled(id))['o-1']
    expect(r.status).toBe('complete'); expect(r.content).toBe('whole '); expect(r.error).toBeNull()
  })

  it('"Continue in chat" turns one answer into a normal conversation with the same model and context', async () => {
    raw(db).prepare("insert into projects (id,name,description,directory,instructions,archived,created_at,updated_at) values ('p','Site','','C:/x','',0,1,1)").run()
    const { id } = await compare.start({ prompt: 'Explain tides', attachments: [doc], targets: two, projectId: 'p', systemPrompt: 'Be brief' })
    const v = await settled(id)
    const pick = byModel(v)['o-1']
    const { id: convoId } = compare.continueInChat(pick.id)
    const g = chat.get(convoId)
    expect(g.conversation).toMatchObject({ provider: 'openai', model: 'o-1', projectId: 'p', systemPrompt: 'Be brief', title: 'Explain tides' })
    expect(g.messages.map((m) => [m.role, m.content, m.status])).toEqual([['user', 'Explain tides', 'complete'], ['assistant', 'beta answer ', 'complete']])
    expect(g.messages[0].attachments).toEqual([{ kind: 'text', name: 'n.md', mime: 'text/markdown', size: 5 }])
    expect(g.messages[1]).toMatchObject({ model: 'o-1', inputTokens: 4, outputTokens: 2 })
    // and the conversation really continues from that answer
    chat.send(convoId, 'and why?', [])
    for (let i = 0; i < 200 && chat.isRunning(convoId); i++) await sleep(5)
    const sent = seen.openai.at(-1)!.messages
    expect(sent.map((m) => [m.role, m.text])).toEqual([['user', 'Explain tides'], ['assistant', 'beta answer '], ['user', 'and why?']])
  })

  it('"Continue in chat" refuses answers that are not there yet, or never were', async () => {
    behaviors.anthropic = hang; behaviors.openai = fail(500)
    const { id } = await compare.start({ prompt: 'q', attachments: [], targets: two })
    await sleep(60)
    const r = byModel(compare.get(id))
    expect(() => compare.continueInChat(r['a-vis'].id)).toThrow(/finish|stop/i)
    expect(() => compare.continueInChat(r['o-1'].id)).toThrow(/no answer/)
    compare.stop(id); await settled(id)
    expect(() => compare.continueInChat(byModel(compare.get(id))['a-vis'].id)).not.toThrow()              // a stopped answer with text can be continued
  })

  it('exports Markdown and JSON with every model, its status, timing and tokens (and no attachment contents)', async () => {
    behaviors.openai = fail(429)
    const { id } = await compare.start({ prompt: 'Explain ```code``` fences', attachments: [doc], targets: two, systemPrompt: 'Be brief' })
    const v = await settled(id)
    const md = compare.exportAs(id, 'markdown')
    expect(md.suggestedName).toBe('Explain code fences.md')
    expect(md.text.split('\n')[0]).toBe('# Explain ```code``` fences')
    expect(md.text).toContain('## System instructions'); expect(md.text).toContain('Be brief')
    expect(md.text).toContain('> attachment: n.md'); expect(md.text).not.toContain('hello')
    expect(md.text).toContain('| anthropic · a-vis | Done |'); expect(md.text).toContain('| openai · o-1 | Failed |')
    expect(md.text).toContain('alpha answer'); expect(md.text).toContain('_Failed: Rate limit')
    expect(md.text).toContain('````\nExplain ```code``` fences\n````')                                    // the prompt's own backticks cannot break the fence
    const js = JSON.parse(compare.exportAs(id, 'json').text)
    expect(js.results.map((r: any) => [r.provider, r.model, r.status])).toEqual([['anthropic', 'a-vis', 'complete'], ['openai', 'o-1', 'error']])
    expect(js.results[0]).toMatchObject({ content: 'alpha answer ', outputTokens: 2 }); expect(typeof js.results[0].totalMs).toBe('number')
    expect(js.attachments).toEqual([{ kind: 'text', name: 'n.md', mime: 'text/markdown', size: 5 }])
    expect(JSON.stringify(js)).not.toContain('"data"')
    // pure functions agree with the service
    expect(comparisonToMarkdown(v, new Date(0))).toContain('1970-01-01T00:00:00.000Z'); expect(JSON.parse(comparisonToJson(v, new Date(0))).exportedAt).toBe('1970-01-01T00:00:00.000Z')
  })

  it('history: list, get, delete (stops anything running), and recovery after a crash', async () => {
    const a = await compare.start({ prompt: 'first', attachments: [], targets: two }); await settled(a.id)
    await sleep(2)
    behaviors.anthropic = hang
    const b = await compare.start({ prompt: 'second', attachments: [], targets: two }); await sleep(40)
    expect(compare.list().map((c) => c.title)).toEqual(['second', 'first'])
    expect(compare.list()[0].results.map((r) => r.status)).toEqual(['running', 'complete'])
    const runningId = compare.get(b.id).results[0].id
    expect(compare.isRunning(runningId)).toBe(true)
    compare.delete(b.id)
    await sleep(40)
    expect(compare.isRunning(runningId)).toBe(false)
    expect(() => compare.get(b.id)).toThrow(/not found/)
    expect(raw(db).prepare('select count(*) as n from comparison_results').all()[0].n).toBe(2)             // cascade removed b's rows only
    // simulate a crash: a row stuck as "running" becomes "stopped" on the next start
    raw(db).prepare("update comparison_results set status='running' where comparison_id = ?").run(a.id)
    compare.recoverInterrupted()
    expect(compare.get(a.id).results.map((r) => r.status)).toEqual(['stopped', 'stopped'])
  })

  it('audit records which models and how much data left the machine, never the prompt', async () => {
    await settled((await compare.start({ prompt: 'SECRET-PROMPT-TEXT', attachments: [doc], targets: two })).id)
    const rows = raw(db).prepare("select detail from audit_logs where action = 'compare.start'").all() as { detail: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0].detail).toContain('anthropic/a-vis, openai/o-1'); expect(rows[0].detail).toContain('1 attachment(s) · 5 chars')
    expect(JSON.stringify(raw(db).prepare('select detail from audit_logs').all())).not.toContain('SECRET-PROMPT-TEXT')
  })
})
