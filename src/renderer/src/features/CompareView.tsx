import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Columns2, Copy, Download, KeyRound, MessageSquarePlus, Paperclip, Plus, RefreshCw, RotateCcw, Square, Trash2, X } from 'lucide-react'
import { useApp } from '@/store/app'
import { useChat, type OutgoingAttachment } from '@/store/chat'
import { useCompare, type CompareDraft } from '@/store/compare'
import { call } from '@/lib/api'
import { cn } from '@/lib/cn'
import { readAttachments } from '@/lib/attachments'
import { Markdown } from '@/components/Markdown'
import { Badge, Button, EmptyState, IconButton, Textarea } from '@/components/ui'
import { MAX_PANES, MIN_PANES, STATUS_LABEL, seconds, timing, type CompareResultView, type ComparisonView, type ResultStatus } from '@shared/compare'
import type { ChannelOutput } from '@shared/contract'
import type { ProviderId } from '@shared/types'

const selectCls = 'h-8 rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent min-w-0'
const TONE: Record<ResultStatus, 'neutral' | 'ok' | 'warn' | 'danger'> = { running: 'neutral', complete: 'ok', error: 'danger', stopped: 'warn', skipped: 'warn' }

export function CompareView() {
  const chat = useChat()
  const cmp = useCompare()
  const { go } = useApp()
  const configured = chat.providers.filter((p) => p.configured)

  useEffect(() => { void chat.loadProviders(); void cmp.loadList() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  if (chat.providers.length > 0 && configured.length === 0) {
    return (
      <EmptyState
        icon={<KeyRound size={20} />} title="Connect a provider to compare models"
        body="Comparison sends one prompt to several models through their APIs. Add at least one API key; two or more providers give the most interesting comparisons."
        action={<Button variant="primary" onClick={() => go('settings')}>Open provider settings</Button>}
      />
    )
  }
  return (
    <div className="h-full flex">
      <History />
      <div className="flex-1 min-w-0 flex flex-col">
        {cmp.active ? <Comparison v={cmp.active} /> : <NewComparison key={cmp.draft ? 'draft' : 'new'} draft={cmp.draft} />}
      </div>
    </div>
  )
}

function History() {
  const { items, activeId, open, remove } = useCompare()
  return (
    <div className="w-[260px] shrink-0 border-r border-line flex flex-col">
      <div className="p-3"><Button variant="primary" className="w-full" onClick={() => { useCompare.setState({ draft: null }); void open(null) }}><Plus size={14} />New comparison</Button></div>
      <div className="flex-1 overflow-y-auto px-2 space-y-0.5" aria-label="Past comparisons">
        {items.length === 0 && <p className="px-2 py-3 text-faint">No comparisons yet.</p>}
        {items.map((c) => (
          <div key={c.id} data-comparison={c.title} className={cn('group rounded-md px-2.5 py-1.5 cursor-pointer flex items-center gap-1', c.id === activeId ? 'bg-raised' : 'hover:bg-raised/60')} onClick={() => void open(c.id)}>
            <div className="flex-1 min-w-0">
              <div className="truncate">{c.title}</div>
              <div className="text-[11px] text-faint truncate">{c.results.length} models · {c.results.filter((r) => r.status === 'running').length ? 'running…' : new Date(c.createdAt).toLocaleString()}</div>
            </div>
            <div className="hidden group-hover:flex">
              <IconButton label="Delete comparison" className="size-6" onClick={(e) => { e.stopPropagation(); if (confirm(`Delete "${c.title}"?`)) void remove(c.id) }}><Trash2 size={12} /></IconButton>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

interface Slot { key: number; provider: ProviderId; model: string }
let slotKey = 0

function NewComparison({ draft }: { draft: CompareDraft | null }) {
  const chat = useChat()
  const cmp = useCompare()
  const { projects, activeProjectId } = useApp()
  const providers = chat.providers
  const [slots, setSlots] = useState<Slot[]>(() => (draft?.targets ?? []).map((t) => ({ key: slotKey++, ...t })))
  const [prompt, setPrompt] = useState(draft?.prompt ?? '')
  const [system, setSystem] = useState(draft?.systemPrompt ?? '')
  const [projectId, setProjectId] = useState<string | null>(draft?.projectId ?? null)
  const [assistantId, setAssistantId] = useState<string | null>(draft?.assistantId ?? null)
  const [atts, setAtts] = useState<OutgoingAttachment[]>([])
  const [attErr, setAttErr] = useState('')
  const [assistants, setAssistants] = useState<ChannelOutput<'assistants:list'>>([])
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const label = (id: ProviderId) => providers.find((p) => p.id === id)?.label ?? id
  const isConfigured = (id: ProviderId) => !!providers.find((p) => p.id === id)?.configured

  // Load the model lists for every provider in use.
  const used = useMemo(() => [...new Set(slots.map((s) => s.provider))], [slots])
  useEffect(() => { for (const p of used) if (isConfigured(p) && !chat.models[p] && !chat.modelError[p]) void chat.loadModels(p) }, [used, providers]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void call('assistants:list', { projectId }).then(setAssistants).catch(() => setAssistants([])) }, [projectId])

  // First visit: start with two different models so the screen is useful at once.
  const configured = providers.filter((p) => p.configured)
  useEffect(() => {
    if (draft || slots.length > 0 || configured.length === 0) return
    const firstProvider = configured[0].id
    for (const p of configured.slice(0, 2)) if (!chat.models[p.id]) void chat.loadModels(p.id)
    const ready = configured.slice(0, 2).every((p) => chat.models[p.id]?.length)
    if (!ready) return
    if (configured.length >= 2) setSlots(configured.slice(0, 2).map((p) => ({ key: slotKey++, provider: p.id, model: chat.models[p.id]![0].id })))
    else { const l = chat.models[firstProvider]!; if (l.length >= 2) setSlots(l.slice(0, 2).map((m) => ({ key: slotKey++, provider: firstProvider, model: m.id }))) }
  }, [providers, chat.models]) // eslint-disable-line react-hooks/exhaustive-deps

  const visionOf = (s: Slot) => chat.models[s.provider]?.find((m) => m.id === s.model)?.vision
  const hasImage = atts.some((a) => a.kind === 'image')
  const flag = (s: Slot): { text: string; blocking: boolean } | null => {
    if (!isConfigured(s.provider)) return { text: `No ${label(s.provider)} key — this model will not run.`, blocking: true }
    if (slots.some((o) => o.key !== s.key && o.provider === s.provider && o.model === s.model)) return { text: 'Selected twice.', blocking: true }
    if (!s.model) return { text: 'Choose a model.', blocking: true }
    if (hasImage && providers.find((p) => p.id === s.provider)?.capabilities.imageInput === false) return { text: 'Does not accept images — will not run.', blocking: false }
    if (hasImage && visionOf(s) === false) return { text: 'Does not accept images — will not run.', blocking: false }
    if (hasImage && visionOf(s) == null) return { text: 'Image support unknown.', blocking: false }
    return null
  }
  const blocked = slots.some((s) => flag(s)?.blocking)
  const canRun = slots.length >= MIN_PANES && !blocked && (prompt.trim().length > 0 || atts.length > 0) && !busy
  const recipients = [...new Set(slots.filter((s) => isConfigured(s.provider)).map((s) => label(s.provider)))]
  const bytes = atts.reduce((n, a) => n + a.data.length, 0)

  function setSlot(key: number, patch: Partial<Slot>) { setSlots((l) => l.map((s) => (s.key === key ? { ...s, ...patch } : s))) }
  async function changeProvider(s: Slot, p: ProviderId) {
    const list = chat.models[p] ?? (isConfigured(p) ? await call('providers:models', { provider: p }).catch(() => []) : [])
    setSlot(s.key, { provider: p, model: list[0]?.id ?? '' })
  }
  async function addSlot() {
    const next = configured.find((p) => !slots.some((s) => s.provider === p.id)) ?? configured[0]
    if (!next) return
    const list = chat.models[next.id] ?? await call('providers:models', { provider: next.id }).catch(() => [])
    const model = list.find((m) => !slots.some((s) => s.provider === next.id && s.model === m.id))?.id ?? list[0]?.id ?? ''
    setSlots((l) => [...l, { key: slotKey++, provider: next.id, model }])
  }
  async function addFiles(files: FileList | File[]) {
    const r = await readAttachments(atts, files)
    setAttErr(r.error); setAtts(r.next)
  }
  async function run() {
    setBusy(true)
    await cmp.start({ prompt, attachments: atts, targets: slots.map((s) => ({ provider: s.provider, model: s.model })), systemPrompt: system.trim() ? system : undefined, projectId, assistantId })
    setBusy(false)
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-5">
        <div>
          <h2 className="text-[16px] font-semibold flex items-center gap-2"><Columns2 size={16} />Compare models</h2>
          <p className="text-muted mt-1">Send one prompt to several models and read the answers side by side. Each model is called through its own API with the same text{' '}— nothing else is shared between them.</p>
        </div>

        <fieldset className="space-y-2 border-0 p-0 m-0 min-w-0">
          <legend className="text-[12px] font-medium text-muted p-0 mb-1.5">Models ({slots.length} of {MAX_PANES})</legend>
          {slots.length === 0 && <p className="text-faint text-[12px]">Loading models…</p>}
          {slots.map((s, i) => {
            const list = chat.models[s.provider] ?? []
            const f = flag(s)
            return (
              <div key={s.key} data-testid="slot" className="flex items-center gap-2 flex-wrap">
                <select aria-label={`Provider ${i + 1}`} className={cn(selectCls, 'w-36')} value={s.provider} onChange={(e) => void changeProvider(s, e.target.value as ProviderId)}>
                  {providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.configured ? '' : ' (no key)'}</option>)}
                </select>
                <select aria-label={`Model ${i + 1}`} className={cn(selectCls, 'w-64')} value={s.model} onChange={(e) => setSlot(s.key, { model: e.target.value })}>
                  {!list.some((m) => m.id === s.model) && <option value={s.model}>{s.model || (chat.modelError[s.provider] ? 'Models unavailable' : 'Loading…')}</option>}
                  {list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <IconButton label={`Remove model ${i + 1}`} onClick={() => setSlots((l) => l.filter((x) => x.key !== s.key))}><X size={14} /></IconButton>
                {f && <span role="status" className={cn('text-[12px] flex items-center gap-1', f.blocking ? 'text-danger' : 'text-warn')}><AlertTriangle size={12} />{f.text}</span>}
              </div>
            )
          })}
          <Button variant="ghost" disabled={slots.length >= MAX_PANES || configured.length === 0} onClick={addSlot}><Plus size={13} />Add model</Button>
        </fieldset>

        <div className="rounded-xl border border-line bg-panel focus-within:border-accent transition-colors">
          {atts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 p-2 pb-0">
              {atts.map((a, i) => <Badge key={i}><Paperclip size={10} />{a.name}<button aria-label={`Remove ${a.name}`} className="cursor-pointer" onClick={() => setAtts(atts.filter((_, j) => j !== i))}><X size={10} /></button></Badge>)}
            </div>
          )}
          <textarea aria-label="Prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} placeholder="What do you want to ask every model?"
            className="w-full resize-y bg-transparent px-3.5 py-3 outline-none text-[13px] max-h-72" />
          <div className="flex items-center gap-1 px-2 pb-2">
            <input ref={fileRef} type="file" multiple hidden aria-label="Attach files input" onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }} />
            <IconButton label="Attach files" onClick={() => fileRef.current?.click()}><Paperclip size={15} /></IconButton>
            <span className="text-[11px] text-faint flex-1 truncate" data-testid="disclosure">
              {recipients.length === 0 ? '' : `Your prompt${atts.length ? ` and ${atts.length} file${atts.length > 1 ? 's' : ''} (${Math.round(bytes / 1024)} KB)` : ''} will be sent to ${recipients.join(', ')}.`}
            </span>
          </div>
        </div>
        {attErr && <p role="alert" className="text-[12px] text-warn">{attErr}</p>}

        <details className="text-[13px]" open={!!(system || projectId || assistantId)}>
          <summary className="cursor-pointer text-muted select-none">Context shared with every model (optional)</summary>
          <div className="mt-2 space-y-3">
            <div className="flex gap-2 flex-wrap">
              <select aria-label="Assistant" className={cn(selectCls, 'w-56')} value={assistantId ?? ''} onChange={(e) => setAssistantId(e.target.value || null)}>
                <option value="">No assistant</option>
                {assistants.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <select aria-label="Project context" className={cn(selectCls, 'w-56')} value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value || null)}>
                <option value="">No project</option>
                {projects.filter((p) => !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === activeProjectId ? ' (current)' : ''}</option>)}
              </select>
            </div>
            <Textarea aria-label="System instructions" value={system} onChange={(e) => setSystem(e.target.value)} className="min-h-20 font-mono text-[12px]" placeholder="System instructions sent to every model (optional)" />
            <p className="text-[11px] text-faint">A project adds its instructions (not its files); an assistant adds its instructions and skills. Models are never given tools in a comparison.</p>
          </div>
        </details>

        {cmp.error && <p role="alert" className="text-[12px] text-danger">{cmp.error}</p>}
        <div className="flex items-center gap-3">
          <Button variant="primary" disabled={!canRun} onClick={() => void run()}><Columns2 size={14} />Compare {slots.length || ''} models</Button>
          {slots.length < MIN_PANES && <span className="text-[12px] text-faint">Choose at least {MIN_PANES} models.</span>}
        </div>
      </div>
    </div>
  )
}

function Comparison({ v }: { v: ComparisonView }) {
  const cmp = useCompare()
  const chat = useChat()
  const { go } = useApp()
  const anyRunning = v.results.some((r) => r.status === 'running')
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!anyRunning) return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t) }, [anyRunning])

  async function toChat(resultId: string) {
    const id = await cmp.continueInChat(resultId)
    if (!id) return
    await chat.loadList(); await chat.open(id); go('chat')
  }

  return (
    <>
      <div className="shrink-0 border-b border-line px-4 py-2.5 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="text-[14px] font-semibold truncate flex-1 min-w-[160px]" data-testid="comparison-title">{v.title}</h2>
          {anyRunning && <Button onClick={() => void cmp.stop()}><Square size={13} />Stop all</Button>}
          <Button onClick={() => void cmp.exportAs('markdown')}><Download size={13} />Export Markdown</Button>
          <Button onClick={() => void cmp.exportAs('json')}><Download size={13} />Export JSON</Button>
          <Button onClick={() => cmp.reuse()}><RotateCcw size={13} />Use as new comparison</Button>
        </div>
        <details className="text-[12px]">
          <summary className="cursor-pointer text-muted select-none">Prompt{v.attachments.length ? ` · ${v.attachments.length} attachment${v.attachments.length > 1 ? 's' : ''}` : ''}{v.systemPrompt.trim() ? ' · system instructions' : ''}</summary>
          <div className="mt-1.5 space-y-1.5">
            {v.attachments.length > 0 && <div className="flex flex-wrap gap-1.5">{v.attachments.map((a, i) => <Badge key={i}><Paperclip size={10} />{a.name}</Badge>)}</div>}
            <pre data-testid="comparison-prompt" className="whitespace-pre-wrap font-sans max-h-40 overflow-auto bg-bg border border-line rounded p-2">{v.prompt}</pre>
            {v.systemPrompt.trim() && <pre className="whitespace-pre-wrap font-mono text-[11px] max-h-28 overflow-auto bg-bg border border-line rounded p-2">{v.systemPrompt}</pre>}
          </div>
        </details>
        {cmp.error && <p role="alert" className="text-[12px] text-danger">{cmp.error}</p>}
        {cmp.notice && <p role="status" className="text-[12px] text-ok">{cmp.notice}</p>}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))' }}>
          {v.results.map((r) => <Pane key={r.id} r={r} now={now} onChat={() => void toChat(r.id)} />)}
        </div>
      </div>
    </>
  )
}

function Pane({ r, now, onChat }: { r: CompareResultView; now: number; onChat: () => void }) {
  const cmp = useCompare()
  const { providers, models } = useChat()
  const [copied, setCopied] = useState(false)
  const providerLabel = providers.find((p) => p.id === r.provider)?.label ?? r.provider
  const modelName = models[r.provider]?.find((m) => m.id === r.model)?.name ?? r.model
  const t = timing(r)
  const elapsed = r.status === 'running' && r.startedAt != null ? now - r.startedAt : t.totalMs
  const firstToken = r.status === 'running' && r.startedAt != null && r.firstTokenAt != null ? r.firstTokenAt - r.startedAt : t.firstTokenMs
  const canContinue = r.content.trim().length > 0 && (r.status === 'complete' || r.status === 'stopped')

  return (
    <section data-testid="compare-pane" data-provider={r.provider} data-model={r.model} data-status={r.status} aria-label={`${providerLabel} ${r.model}`}
      className="rounded-xl border border-line bg-panel flex flex-col min-w-0 min-h-[300px]">
      <header className="px-3 py-2 border-b border-line space-y-1">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] text-faint">{providerLabel}</div>
            <div className="font-medium truncate" title={r.model}>{modelName}</div>
          </div>
          <Badge tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
        </div>
        <div className="text-[11px] text-faint flex flex-wrap gap-x-3" data-testid="pane-metrics">
          {firstToken != null && <span>first token {seconds(firstToken)}</span>}
          {elapsed != null && r.status !== 'skipped' && <span>{r.status === 'running' ? 'elapsed' : 'total'} {seconds(elapsed)}</span>}
          {(r.inputTokens != null || r.outputTokens != null) && <span>{r.inputTokens ?? '—'} in · {r.outputTokens ?? '—'} out</span>}
        </div>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 max-h-[55vh] space-y-2" data-testid="pane-body">
        {r.note && <p className="text-[12px] text-warn flex gap-1.5"><AlertTriangle size={12} className="shrink-0 mt-0.5" />{r.note}</p>}
        {r.content ? <Markdown>{r.content}</Markdown> : r.status === 'running' ? <span className="text-faint">Waiting for the first words…</span> : null}
        {r.status === 'error' && <p role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-2.5 py-2 text-danger text-[12px]">{r.error}</p>}
        {r.status === 'skipped' && <p role="status" className="rounded-md border border-warn/40 bg-warn/10 px-2.5 py-2 text-warn text-[12px]">Not run: {r.error}</p>}
        {r.status === 'stopped' && <p className="text-[12px] text-warn">Stopped{r.content ? ' — the text above is partial.' : '.'}</p>}
      </div>
      <footer className="px-2 py-2 border-t border-line flex flex-wrap gap-1">
        {r.status === 'running' && <Button className="h-7 text-[12px]" onClick={() => void cmp.stop(r.id)}><Square size={12} />Stop</Button>}
        {r.status !== 'running' && r.status !== 'complete' && <Button className="h-7 text-[12px]" onClick={() => void cmp.retry(r.id)}><RefreshCw size={12} />Retry</Button>}
        {r.content && <Button className="h-7 text-[12px]" onClick={async () => { await navigator.clipboard.writeText(r.content); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>{copied ? <Check size={12} /> : <Copy size={12} />}Copy answer</Button>}
        {canContinue && <Button className="h-7 text-[12px]" variant="primary" onClick={onChat}><MessageSquarePlus size={12} />Continue in chat</Button>}
      </footer>
    </section>
  )
}
