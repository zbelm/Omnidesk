import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  Plus, Search, Pin, PinOff, Trash2, Send, Square, RefreshCw, Paperclip, X, Download, KeyRound, ShieldAlert, Copy, Check, Settings2, Pencil
} from 'lucide-react'
import { useApp } from '@/store/app'
import { useChat, type Conversation, type MessageView, type OutgoingAttachment } from '@/store/chat'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Markdown } from '@/components/Markdown'
import { Badge, Button, Dialog, EmptyState, IconButton, Textarea, Field } from '@/components/ui'
import { readAttachments } from '@/lib/attachments'
import type { ChannelOutput } from '@shared/contract'
import type { ProviderId } from '@shared/types'

export function ChatView() {
  const chat = useChat()
  const { settings, go } = useApp()
  const configured = chat.providers.filter((p) => p.configured)

  useEffect(() => {
    void chat.loadProviders(); void chat.loadList()
    return window.omni.onChatEvent((ev) => useChat.getState().applyEvent(ev))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (chat.providers.length > 0 && configured.length === 0) {
    return (
      <EmptyState
        icon={<KeyRound size={20} />} title="Connect a provider to start chatting"
        body="Add an Anthropic, OpenAI or Gemini API key. Keys are encrypted on this machine and never shown again."
        action={<Button variant="primary" onClick={() => go('settings')}>Open provider settings</Button>}
      />
    )
  }
  return (
    <div className="h-full flex">
      <ConversationList defaultProvider={settings.defaultProvider} />
      <div className="flex-1 min-w-0 flex flex-col"><ChatPane /></div>
    </div>
  )
}

function ConversationList({ defaultProvider: _d }: { defaultProvider: ProviderId }) {
  const { conversations, activeId, open, setQuery, query, updateOther, remove } = useChat()
  const [renaming, setRenaming] = useState<Conversation | null>(null)
  const [title, setTitle] = useState('')
  return (
    <div className="w-[260px] shrink-0 border-r border-line flex flex-col">
      <div className="p-3 space-y-2">
        <Button variant="primary" className="w-full" onClick={() => void open(null)}><Plus size={14} />New chat</Button>
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-2.5 text-faint" />
          <input aria-label="Search conversations" value={query} onChange={(e) => void setQuery(e.target.value)} placeholder="Search…"
            className="w-full h-8 rounded-md bg-bg border border-line pl-8 pr-2 text-[13px] outline-none focus:border-accent" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-2 space-y-0.5">
        {conversations.length === 0 && <p className="px-2 py-3 text-faint">{query ? 'No matches.' : 'No conversations yet.'}</p>}
        {conversations.map((c) => (
          <div key={c.id} className={cn('group rounded-md px-2.5 py-1.5 cursor-pointer flex items-center gap-1', c.id === activeId ? 'bg-raised' : 'hover:bg-raised/60')}
            onClick={() => void open(c.id)}>
            <div className="flex-1 min-w-0">
              <div className="truncate flex items-center gap-1">{c.pinned && <Pin size={11} className="text-accent shrink-0" />}<span className="truncate">{c.title}</span></div>
              <div className="text-[11px] text-faint truncate">{c.provider} · {c.model}</div>
            </div>
            <div className="hidden group-hover:flex">
              <IconButton label={c.pinned ? 'Unpin' : 'Pin'} className="size-6" onClick={(e) => { e.stopPropagation(); void updateOther(c.id, { pinned: !c.pinned }) }}>{c.pinned ? <PinOff size={12} /> : <Pin size={12} />}</IconButton>
              <IconButton label="Rename" className="size-6" onClick={(e) => { e.stopPropagation(); setRenaming(c); setTitle(c.title) }}><Pencil size={12} /></IconButton>
              <IconButton label="Delete" className="size-6" onClick={(e) => { e.stopPropagation(); if (confirm(`Delete "${c.title}"?`)) void remove(c.id) }}><Trash2 size={12} /></IconButton>
            </div>
          </div>
        ))}
      </div>
      <Dialog open={!!renaming} onClose={() => setRenaming(null)} title="Rename conversation"
        footer={<><Button variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
          <Button variant="primary" disabled={!title.trim()} onClick={async () => { if (renaming) await updateOther(renaming.id, { title }); setRenaming(null) }}>Rename</Button></>}>
        <input aria-label="Conversation title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className="w-full h-8 rounded-md bg-bg border border-line px-2.5 outline-none focus:border-accent" />
      </Dialog>
    </div>
  )
}

const selectCls = 'h-8 rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent max-w-[240px]'

function ChatPane() {
  const chat = useChat()
  const { projects, settings } = useApp()
  const { active, messages, streamingId, providers, models, modelError } = chat
  const configured = providers.filter((p) => p.configured)

  const [draftProvider, setDraftProvider] = useState<ProviderId>(() => (configured.find((p) => p.id === settings.defaultProvider) ?? configured[0])?.id ?? settings.defaultProvider)
  const [draftModel, setDraftModel] = useState('')
  const provider = active?.provider ?? draftProvider
  const model = active?.model ?? draftModel
  const [promptOpen, setPromptOpen] = useState(false)
  const [assistants, setAssistants] = useState<ChannelOutput<'assistants:list'>>([])
  const [draftAssistant, setDraftAssistant] = useState<string | null>(null)
  const assistantId = active ? active.assistantId : draftAssistant
  useEffect(() => { void call('assistants:list', { projectId: active?.projectId ?? null }).then(setAssistants).catch(() => setAssistants([])) }, [active?.projectId, active?.id])

  useEffect(() => { if (configured.length && !configured.some((p) => p.id === draftProvider)) setDraftProvider(configured[0].id) }, [configured, draftProvider])
  useEffect(() => { if (providers.find((p) => p.id === provider)?.configured) void chat.loadModels(provider) }, [provider, providers]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = models[provider] ?? []
  useEffect(() => {
    if (!active && list.length && !list.some((m) => m.id === draftModel)) setDraftModel(localStorage.getItem(`lastModel:${provider}`) && list.some((m) => m.id === localStorage.getItem(`lastModel:${provider}`)) ? (localStorage.getItem(`lastModel:${provider}`) as string) : list[0].id)
  }, [list, active, draftModel, provider])

  async function changeProvider(p: ProviderId) {
    if (active) { const l = models[p] ?? (await call('providers:models', { provider: p }).catch(() => [])); await chat.update({ provider: p, model: l[0]?.id ?? '' }) } else { setDraftProvider(p); setDraftModel('') }
  }
  async function changeModel(m: string) {
    localStorage.setItem(`lastModel:${provider}`, m)
    if (active) await chat.update({ model: m }); else setDraftModel(m)
  }
  /** Choosing an assistant applies its preferred provider/model (if it has one) and adds its instructions and skills to every request. */
  async function pickAssistant(id: string | null) {
    const a = assistants.find((x) => x.id === id)
    const pref = a?.provider && a.model ? { provider: a.provider, model: a.model } : null
    if (active) await chat.update({ assistantId: id, ...(pref ?? {}) })
    else { setDraftAssistant(id); if (pref) { setDraftProvider(pref.provider); setDraftModel(pref.model) } }
  }
  async function submit(text: string, attachments: OutgoingAttachment[]) {
    if (!model) return
    if (!active) await chat.create(provider, model, null, draftAssistant)
    await useChat.getState().send(text, attachments)
  }

  const selectedModel = list.find((m) => m.id === model)
  const project = projects.find((p) => p.id === active?.projectId)

  return (
    <>
      <div className="h-11 shrink-0 border-b border-line flex items-center gap-2 px-4">
        <select aria-label="Provider" className={selectCls} value={provider} onChange={(e) => void changeProvider(e.target.value as ProviderId)}>
          {configured.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <select aria-label="Model" className={selectCls} value={model} onChange={(e) => void changeModel(e.target.value)} disabled={list.length === 0}>
          {list.length === 0 && <option value="">{modelError[provider] ? 'Models unavailable' : 'Loading models…'}</option>}
          {list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select aria-label="Assistant" className={selectCls} value={assistantId ?? ''} onChange={(e) => void pickAssistant(e.target.value || null)}>
          <option value="">No assistant</option>
          {assistants.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {active && (
          <select aria-label="Project context" className={selectCls} value={active.projectId ?? ''} onChange={(e) => void chat.update({ projectId: e.target.value || null })}>
            <option value="">No project</option>
            {projects.filter((p) => !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <div className="flex-1" />
        {active && <>
          <IconButton label="System instructions" onClick={() => setPromptOpen(true)}><Settings2 size={15} /></IconButton>
          <IconButton label="Export as Markdown" onClick={() => void call('chat:export', { id: active.id })}><Download size={15} /></IconButton>
        </>}
      </div>
      {modelError[provider] && <div role="alert" className="px-4 py-2 text-[12px] text-danger bg-danger/10 border-b border-line">Could not load models: {modelError[provider]}</div>}

      {!active ? (
        <div className="flex-1 grid place-items-center text-center p-8">
          <div className="space-y-2 max-w-md">
            <h2 className="text-[16px] font-semibold">What are we working on?</h2>
            <p className="text-muted">API chat with {providers.find((p) => p.id === provider)?.label}. This is separate from the official claude.ai / ChatGPT / Gemini experiences in Native platforms.</p>
          </div>
        </div>
      ) : <MessageList messages={messages} streamingId={streamingId} />}

      {chat.error && <div role="alert" className="px-4 py-2 text-[12px] text-danger">{chat.error}</div>}
      <Composer
        providerLabel={providers.find((p) => p.id === provider)?.label ?? provider}
        visionUnsupported={selectedModel?.vision === false}
        projectName={project?.name}
        streaming={!!streamingId} disabled={!model}
        onSend={submit} onStop={() => void chat.stop()}
      />
      {active && <PromptDialog open={promptOpen} onClose={() => setPromptOpen(false)} value={active.systemPrompt} onSave={(v) => chat.update({ systemPrompt: v })} />}
    </>
  )
}

function PromptDialog({ open, onClose, value, onSave }: { open: boolean; onClose: () => void; value: string; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(value)
  useEffect(() => { if (open) setV(value) }, [open, value])
  return (
    <Dialog open={open} onClose={onClose} title="System instructions"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={async () => { await onSave(v); onClose() }}>Save</Button></>}>
      <Field label="Sent with every request in this conversation" hint="Project instructions (if a project is selected) are added before this.">
        <Textarea value={v} onChange={(e) => setV(e.target.value)} className="min-h-40 font-mono text-[12px]" />
      </Field>
    </Dialog>
  )
}

function MessageList({ messages, streamingId }: { messages: MessageView[]; streamingId: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [messages])
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  return (
    <div ref={ref} className="flex-1 overflow-y-auto" onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 80 }}>
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-6">
        {messages.map((m) => <Message key={m.id} m={m} isLast={m.id === lastAssistant?.id} busy={!!streamingId} />)}
      </div>
    </div>
  )
}

function Message({ m, isLast, busy }: { m: MessageView; isLast: boolean; busy: boolean }) {
  const chat = useChat()
  const [copied, setCopied] = useState(false)
  if (m.role === 'user') {
    return (
      <div className="flex justify-end" data-role="user">
        <div className="max-w-[85%] rounded-xl bg-raised border border-line px-3.5 py-2.5 space-y-2">
          {m.attachments.length > 0 && <div className="flex flex-wrap gap-1.5">{m.attachments.map((a, i) => <Badge key={i}><Paperclip size={10} />{a.name}</Badge>)}</div>}
          <p className="whitespace-pre-wrap">{m.content}</p>
        </div>
      </div>
    )
  }
  return (
    <div data-role="assistant" className="space-y-2">
      {m.content ? <Markdown>{m.content}</Markdown> : m.status === 'streaming' ? <span className="text-faint">Thinking…</span> : null}
      {m.status === 'error' && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-danger text-[12px]">
          <ShieldAlert size={14} /><span className="flex-1">{m.error}</span>
          <Button className="h-6 text-[11px]" onClick={() => void chat.regenerate(m.id)}><RefreshCw size={11} />Retry</Button>
        </div>
      )}
      {m.status === 'stopped' && <div className="text-[12px] text-warn">Stopped</div>}
      {m.status !== 'streaming' && (
        <div className="flex items-center gap-1 text-faint">
          <IconButton label="Copy response" className="size-6" onClick={async () => { await navigator.clipboard.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>{copied ? <Check size={12} /> : <Copy size={12} />}</IconButton>
          {isLast && !busy && m.status !== 'error' && <IconButton label="Regenerate" className="size-6" onClick={() => void chat.regenerate(m.id)}><RefreshCw size={12} /></IconButton>}
          {m.outputTokens != null && <span className="text-[11px] ml-1">{m.inputTokens ?? 0} in · {m.outputTokens} out · {m.model}</span>}
        </div>
      )}
    </div>
  )
}

function Composer(props: { providerLabel: string; visionUnsupported: boolean; projectName?: string; streaming: boolean; disabled: boolean; onSend: (t: string, a: OutgoingAttachment[]) => Promise<void>; onStop: () => void }) {
  const [text, setText] = useState('')
  const [atts, setAtts] = useState<OutgoingAttachment[]>([])
  const [err, setErr] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const bytes = useMemo(() => atts.reduce((n, a) => n + a.data.length, 0), [atts])

  async function addFiles(files: FileList | File[]) {
    const r = await readAttachments(atts, files)
    setErr(r.error)
    setAtts(r.next)
  }
  function onDrop(e: DragEvent) { e.preventDefault(); void addFiles(e.dataTransfer.files) }
  async function send() {
    const t = text; const a = atts
    if ((!t.trim() && a.length === 0) || props.streaming) return
    setText(''); setAtts([])
    await props.onSend(t, a)
  }
  const hasImage = atts.some((a) => a.kind === 'image')

  return (
    <div className="shrink-0 p-4 pt-2" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className="max-w-3xl mx-auto rounded-xl border border-line bg-panel focus-within:border-accent transition-colors">
        {atts.length > 0 && (
          <div className="flex flex-wrap gap-1.5 p-2 pb-0">
            {atts.map((a, i) => <Badge key={i}><Paperclip size={10} />{a.name}<button aria-label={`Remove ${a.name}`} className="cursor-pointer" onClick={() => setAtts(atts.filter((_, j) => j !== i))}><X size={10} /></button></Badge>)}
          </div>
        )}
        <textarea
          aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Message… (Enter to send, Shift+Enter for a new line)"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }}
          className="w-full resize-none bg-transparent px-3.5 py-3 outline-none text-[13px] max-h-48"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }} />
          <IconButton label="Attach files" onClick={() => fileRef.current?.click()}><Paperclip size={15} /></IconButton>
          <span className="text-[11px] text-faint flex-1 truncate">
            {atts.length > 0
              ? `Sending ${atts.length} file${atts.length > 1 ? 's' : ''} (${Math.round(bytes / 1024)} KB) to ${props.providerLabel}`
              : props.projectName ? `Project instructions from "${props.projectName}" are sent to ${props.providerLabel}` : ''}
          </span>
          {props.streaming
            ? <Button onClick={props.onStop}><Square size={13} />Stop</Button>
            : <Button variant="primary" disabled={props.disabled || (!text.trim() && atts.length === 0)} onClick={() => void send()}><Send size={13} />Send</Button>}
        </div>
      </div>
      {(err || (hasImage && props.visionUnsupported)) && (
        <p role="alert" className="max-w-3xl mx-auto mt-1.5 text-[12px] text-warn">{err || 'The selected model does not support image input.'}</p>
      )}
    </div>
  )
}

export { errMsg }
