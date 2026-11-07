import { randomUUID } from 'node:crypto'
import { asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { comparisonResults, comparisons, usageRecords } from '../db/schema'
import type { ProviderId } from '@shared/types'
import { MAX_PANES, MIN_PANES, comparisonToJson, comparisonToMarkdown, type ComparePush, type ComparisonView, type CompareResultView, type ResultStatus } from '@shared/compare'
import type { Attachment, ModelInfo, ProviderAdapter } from '../providers/types'
import { describeProviderError } from '../providers/types'
import type { Audit } from './audit'

export interface CompareDeps {
  db: Db
  audit: Audit
  getAdapter: (id: ProviderId) => ProviderAdapter
  getKey: (id: ProviderId) => string | null
  /** Model list for a provider (cached by the providers service). Used only to learn whether a model accepts images. */
  getModels: (id: ProviderId) => Promise<ModelInfo[]>
  /** Project instructions + assistant + the user's own text, exactly as a chat would send them. */
  systemText: (s: { projectId: string | null; assistantId: string | null; systemPrompt: string }) => string
  emit: (p: ComparePush) => void
  /** Creates a chat conversation that already holds one finished exchange. */
  importExchange: (input: {
    provider: ProviderId; model: string; title: string; systemPrompt: string; projectId: string | null; assistantId: string | null
    prompt: string; attachments: Attachment[]; reply: string; inputTokens: number | null; outputTokens: number | null
  }) => { id: string }
}

export interface Target { provider: ProviderId; model: string }
export interface StartInput {
  prompt: string; attachments: Attachment[]; targets: Target[]; systemPrompt?: string; projectId?: string | null; assistantId?: string | null
}

type ResultRow = typeof comparisonResults.$inferSelect

const parseAtt = (s: string): Attachment[] => { try { return JSON.parse(s) as Attachment[] } catch { return [] } }

export function createCompare(deps: CompareDeps) {
  const { db, audit, getAdapter, getKey, getModels, systemText, emit } = deps
  const running = new Map<string, AbortController>() // resultId -> controller
  /** Text of running panes as of the last delta. The database copy is only saved about once a second, so reads of a running pane use this. */
  const live = new Map<string, string>()

  const comparisonRow = (id: string) => {
    const c = db.select().from(comparisons).where(eq(comparisons.id, id)).get()
    if (!c) throw new Error('Comparison not found')
    return c
  }
  const resultRow = (id: string) => {
    const r = db.select().from(comparisonResults).where(eq(comparisonResults.id, id)).get()
    if (!r) throw new Error('Result not found')
    return r
  }
  const setResult = (id: string, patch: Partial<ResultRow>) => { db.update(comparisonResults).set(patch).where(eq(comparisonResults.id, id)).run() }
  const changed = (comparisonId: string, resultId: string) => emit({ type: 'status', comparisonId, resultId })

  const resultView = (r: ResultRow): CompareResultView => ({
    id: r.id, position: r.position, provider: r.provider, model: r.model, status: r.status as ResultStatus, content: r.status === 'running' ? live.get(r.id) ?? r.content : r.content, error: r.error, note: r.note,
    inputTokens: r.inputTokens, outputTokens: r.outputTokens, startedAt: r.startedAt, firstTokenAt: r.firstTokenAt, endedAt: r.endedAt
  })

  function view(id: string): ComparisonView {
    const c = comparisonRow(id)
    const rows = db.select().from(comparisonResults).where(eq(comparisonResults.comparisonId, id)).orderBy(asc(comparisonResults.position)).all()
    return {
      id: c.id, title: c.title, prompt: c.prompt, systemPrompt: c.systemPrompt, projectId: c.projectId, assistantId: c.assistantId,
      attachments: parseAtt(c.attachments).map((a) => ({ kind: a.kind, name: a.name, mime: a.mime, size: a.data.length })),
      createdAt: c.createdAt, results: rows.map(resultView)
    }
  }

  /**
   * Decides whether a model can answer this prompt at all. A model that cannot see images is NOT sent the text
   * without them: that would silently compare different questions. It is marked "not run" with the reason instead.
   */
  async function eligibility(t: Target, attachments: Attachment[]): Promise<{ ok: true; note: string | null } | { ok: false; reason: string }> {
    const adapter = getAdapter(t.provider)
    if (!getKey(t.provider)) return { ok: false, reason: `No ${adapter.label} API key saved. Add one in Settings → Providers.` }
    if (attachments.some((a) => a.kind === 'image')) {
      if (!adapter.capabilities.imageInput) return { ok: false, reason: `${adapter.label} models in OmniDesk do not accept images.` }
      let info: ModelInfo | undefined
      try { info = (await getModels(t.provider)).find((m) => m.id === t.model) } catch { /* unknown: let the provider decide */ }
      if (info?.vision === false) return { ok: false, reason: 'This model does not accept images, so it was not run (sending the text alone would not be the same question).' }
      if (info?.vision == null) return { ok: true, note: 'It is not known whether this model accepts images; the provider decides.' }
    }
    return { ok: true, note: null }
  }

  async function stream(resultId: string): Promise<void> {
    const r = resultRow(resultId)
    const c = comparisonRow(r.comparisonId)
    const adapter = getAdapter(r.provider)
    const key = getKey(r.provider)
    const finish = (patch: Partial<ResultRow>) => { setResult(resultId, { endedAt: Date.now(), ...patch }); changed(c.id, resultId) }
    if (!key) return finish({ status: 'error', error: `No ${adapter.label} API key saved. Add one in Settings → Providers.` })

    const controller = new AbortController()
    running.set(resultId, controller)
    let content = ''
    let inTok: number | undefined
    let outTok: number | undefined
    let first: number | null = null
    let lastSave = Date.now()
    try {
      const system = systemText({ projectId: c.projectId, assistantId: c.assistantId, systemPrompt: c.systemPrompt })
      const messages = [{ role: 'user' as const, text: c.prompt, attachments: parseAtt(c.attachments) }]
      for await (const ev of adapter.stream({ model: r.model, system: system || undefined, messages }, key, controller.signal)) {
        if (ev.type === 'delta') {
          if (first == null && ev.text) { first = Date.now(); setResult(resultId, { firstTokenAt: first }) }
          content += ev.text
          live.set(resultId, content)
          emit({ type: 'delta', comparisonId: c.id, resultId, text: ev.text })
          if (Date.now() - lastSave > 1000) { setResult(resultId, { content }); lastSave = Date.now() }
        } else {
          inTok = ev.inputTokens ?? inTok
          outTok = ev.outputTokens ?? outTok
        }
      }
      db.insert(usageRecords).values({ at: Date.now(), provider: r.provider, model: r.model, conversationId: null, inputTokens: inTok ?? 0, outputTokens: outTok ?? 0 }).run()
      finish({ status: 'complete', content, error: null, inputTokens: inTok ?? null, outputTokens: outTok ?? null })
    } catch (e) {
      if (controller.signal.aborted) finish({ status: 'stopped', content, error: null, inputTokens: inTok ?? null, outputTokens: outTok ?? null })
      else finish({ status: 'error', content, error: describeProviderError(e), inputTokens: inTok ?? null, outputTokens: outTok ?? null })
    } finally {
      running.delete(resultId)
      live.delete(resultId)
    }
  }

  /** Marks the pane running (or not run) and, if it can run, starts its stream. Panes never wait for each other. */
  async function launch(resultId: string, attachments: Attachment[]): Promise<void> {
    const r = resultRow(resultId)
    const e = await eligibility({ provider: r.provider, model: r.model }, attachments)
    if (!e.ok) {
      setResult(resultId, { status: 'skipped', error: e.reason, note: null, content: '', startedAt: null, firstTokenAt: null, endedAt: Date.now() })
      changed(r.comparisonId, resultId)
      return
    }
    setResult(resultId, { status: 'running', error: null, note: e.note, content: '', inputTokens: null, outputTokens: null, startedAt: Date.now(), firstTokenAt: null, endedAt: null })
    changed(r.comparisonId, resultId)
    void stream(resultId)
  }

  return {
    async start(input: StartInput): Promise<{ id: string }> {
      const targets = input.targets
      if (targets.length < MIN_PANES) throw new Error(`Choose at least ${MIN_PANES} models to compare.`)
      if (targets.length > MAX_PANES) throw new Error(`At most ${MAX_PANES} models can be compared at once.`)
      const seen = new Set<string>()
      for (const t of targets) {
        const k = `${t.provider}/${t.model}`
        if (!t.model.trim()) throw new Error('Every model slot needs a model.')
        if (seen.has(k)) throw new Error(`${k} is selected twice. Choose different models.`)
        seen.add(k)
      }
      if (!input.prompt.trim() && input.attachments.length === 0) throw new Error('Write a prompt or attach a file.')

      const id = randomUUID()
      const now = Date.now()
      db.insert(comparisons).values({
        id, title: (input.prompt.trim() || input.attachments[0]?.name || 'Comparison').replace(/\s+/g, ' ').slice(0, 60), prompt: input.prompt,
        systemPrompt: input.systemPrompt ?? '', attachments: JSON.stringify(input.attachments), projectId: input.projectId ?? null, assistantId: input.assistantId ?? null, createdAt: now
      }).run()
      const ids = targets.map((t, i) => {
        const rid = randomUUID()
        db.insert(comparisonResults).values({ id: rid, comparisonId: id, position: i, provider: t.provider, model: t.model, status: 'running', startedAt: now }).run()
        return rid
      })
      // Disclosure trail: which providers received data and how much; never the content.
      audit.log('user', 'compare.start', `${targets.map((t) => `${t.provider}/${t.model}`).join(', ')} · ${input.attachments.length} attachment(s) · ${input.attachments.reduce((n, a) => n + a.data.length, 0)} chars · project instructions: ${input.projectId ? 'yes' : 'no'} · assistant: ${input.assistantId ? 'yes' : 'no'}`)
      await Promise.all(ids.map((rid) => launch(rid, input.attachments)))
      return { id }
    },

    list() {
      return db.select().from(comparisons).orderBy(desc(comparisons.createdAt)).all().map((c) => {
        const rs = db.select().from(comparisonResults).where(eq(comparisonResults.comparisonId, c.id)).orderBy(asc(comparisonResults.position)).all()
        return { id: c.id, title: c.title, createdAt: c.createdAt, results: rs.map((r) => ({ provider: r.provider, model: r.model, status: r.status as ResultStatus })) }
      })
    },
    get: view,

    /** Stops one pane, or every running pane of the comparison. */
    stop(comparisonId: string, resultId?: string) {
      comparisonRow(comparisonId)
      const rows = resultId ? [resultRow(resultId)] : db.select().from(comparisonResults).where(eq(comparisonResults.comparisonId, comparisonId)).all()
      for (const r of rows) if (r.comparisonId === comparisonId) running.get(r.id)?.abort()
    },

    /** Runs one pane again (after an error, a stop, or once a missing key has been added). The other panes are untouched. */
    async retry(resultId: string): Promise<void> {
      const r = resultRow(resultId)
      if (running.has(resultId)) throw new Error('This model is still running.')
      await launch(resultId, parseAtt(comparisonRow(r.comparisonId).attachments))
    },

    delete(id: string) {
      for (const r of db.select().from(comparisonResults).where(eq(comparisonResults.comparisonId, id)).all()) running.get(r.id)?.abort()
      db.delete(comparisons).where(eq(comparisons.id, id)).run()
    },

    /** Forks one answer into a normal chat conversation (same model, same settings) so the user can carry on from it. */
    continueInChat(resultId: string): { id: string } {
      const r = resultRow(resultId)
      if (running.has(resultId) || r.status === 'running') throw new Error('Wait for this answer to finish, or stop it first.')
      if (!r.content.trim() || (r.status !== 'complete' && r.status !== 'stopped')) throw new Error('This model has no answer to continue from.')
      const c = comparisonRow(r.comparisonId)
      const convo = deps.importExchange({
        provider: r.provider, model: r.model, title: c.title, systemPrompt: c.systemPrompt, projectId: c.projectId, assistantId: c.assistantId,
        prompt: c.prompt, attachments: parseAtt(c.attachments), reply: r.content, inputTokens: r.inputTokens, outputTokens: r.outputTokens
      })
      audit.log('user', 'compare.continue', `${r.provider}/${r.model}`)
      return { id: convo.id }
    },

    exportAs(id: string, format: 'markdown' | 'json'): { text: string; suggestedName: string } {
      const v = view(id)
      const base = v.title.replace(/[^\w\- ]+/g, '').trim() || 'comparison'
      audit.log('user', 'compare.export', `${format} · ${v.results.length} model(s)`)
      return format === 'markdown' ? { text: comparisonToMarkdown(v), suggestedName: `${base}.md` } : { text: comparisonToJson(v), suggestedName: `${base}.json` }
    },

    isRunning: (resultId: string) => running.has(resultId),

    /** Anything left "running" by a crash or quit is marked stopped on startup. */
    recoverInterrupted() {
      db.update(comparisonResults).set({ status: 'stopped', endedAt: Date.now() }).where(eq(comparisonResults.status, 'running')).run()
    },
    killAll() { for (const c of running.values()) c.abort() }
  }
}
export type CompareService = ReturnType<typeof createCompare>
