import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronRight, Info, Terminal, XCircle } from 'lucide-react'
import { Markdown } from '@/components/Markdown'
import { cn } from '@/lib/cn'
import type { AgentSession, TimelineEntry } from '@/store/agents'

/** Tool calls are shown as one collapsible row, with their result attached underneath. */
interface Row { key: string; entry: TimelineEntry; result?: Extract<TimelineEntry['event'], { type: 'tool_result' }> }

function buildRows(events: TimelineEntry[]): Row[] {
  const rows: Row[] = []
  const byTool = new Map<string, Row>()
  for (const e of events) {
    if (e.event.type === 'tool_result') {
      const r = byTool.get(e.event.id)
      if (r) { r.result = e.event; continue }
    }
    const row: Row = { key: `${e.seq}`, entry: e }
    rows.push(row)
    if (e.event.type === 'tool') byTool.set(e.event.id, row)
  }
  return rows
}

export function Transcript({ session, events }: { session: AgentSession; events: TimelineEntry[] }) {
  const rows = useMemo(() => buildRows(events), [events])
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [rows.length, session.status])

  return (
    <div ref={ref} className="flex-1 overflow-y-auto" onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 80 }}>
      <div className="max-w-3xl mx-auto px-6 py-5 space-y-3">
        <div className="rounded-lg border border-line bg-raised/40 p-3 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-faint">Task</div>
          <p className="whitespace-pre-wrap text-[13px]">{session.task || '(interactive terminal)'}</p>
        </div>
        {rows.map((r) => <RowView key={r.key} row={r} />)}
        {session.status === 'running' && <div className="text-faint text-[12px] flex items-center gap-2"><span className="size-1.5 rounded-full bg-accent animate-pulse" />Working…</div>}
        {session.status !== 'running' && <Outcome session={session} />}
      </div>
    </div>
  )
}

function RowView({ row }: { row: Row }) {
  const ev = row.entry.event
  const [open, setOpen] = useState(false)
  if (ev.type === 'text') return <div data-kind="text"><Markdown>{ev.text}</Markdown></div>
  if (ev.type === 'session') return <div className="text-[11px] text-faint font-mono">session {ev.externalId.slice(0, 8)}{ev.model ? ` · ${ev.model}` : ''}</div>
  if (ev.type === 'notice') {
    const tone = ev.level === 'error' ? 'text-danger' : ev.level === 'warn' ? 'text-warn' : 'text-muted'
    const Icon = ev.level === 'error' ? XCircle : ev.level === 'warn' ? AlertTriangle : Info
    return <div data-kind="notice" className={cn('flex gap-2 text-[12px]', tone)}><Icon size={13} className="mt-0.5 shrink-0" /><span className="whitespace-pre-wrap break-words min-w-0">{ev.text}</span></div>
  }
  if (ev.type === 'tool') {
    const res = row.result
    return (
      <div data-kind="tool" className="rounded-md border border-line bg-panel">
        <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left cursor-pointer" aria-expanded={open}>
          <ChevronRight size={13} className={cn('text-faint transition-transform', open && 'rotate-90')} />
          <Terminal size={13} className="text-accent shrink-0" />
          <span className="font-mono text-[12px] font-medium">{ev.name}</span>
          <span className="font-mono text-[12px] text-faint truncate flex-1">{ev.input}</span>
          {res ? (res.ok ? <CheckCircle2 size={13} className="text-ok shrink-0" /> : <XCircle size={13} className="text-danger shrink-0" />) : <span className="size-1.5 rounded-full bg-accent animate-pulse" />}
        </button>
        {open && (
          <div className="border-t border-line p-2.5 space-y-2">
            <pre className="font-mono text-[11px] whitespace-pre-wrap break-words text-muted">{ev.input}</pre>
            {res && <pre className={cn('font-mono text-[11px] whitespace-pre-wrap break-words max-h-64 overflow-auto', res.ok ? 'text-fg' : 'text-danger')}>{res.output || '(no output)'}</pre>}
          </div>
        )}
      </div>
    )
  }
  return null // tool_result (attached to its tool) and result (shown in <Outcome/>)
}

function Outcome({ session }: { session: AgentSession }) {
  const ok = session.status === 'completed'
  const cancelled = session.status === 'cancelled'
  return (
    <div data-kind="outcome" className={cn('rounded-lg border p-3 space-y-2', ok ? 'border-ok/40 bg-ok/5' : cancelled ? 'border-warn/40 bg-warn/5' : 'border-danger/40 bg-danger/5')}>
      <div className="flex items-center gap-2 font-medium">
        {ok ? <CheckCircle2 size={15} className="text-ok" /> : cancelled ? <AlertTriangle size={15} className="text-warn" /> : <XCircle size={15} className="text-danger" />}
        {ok ? 'Finished' : cancelled ? 'Cancelled' : 'Failed'}
        <span className="text-[12px] text-faint font-normal ml-auto">
          {session.endedAt ? `${Math.max(1, Math.round((session.endedAt - session.startedAt) / 1000))}s` : ''}
          {session.costUsd != null ? ` · $${session.costUsd.toFixed(2)}` : ''}
          {session.inputTokens != null || session.outputTokens != null ? ` · ${session.inputTokens ?? 0} in / ${session.outputTokens ?? 0} out` : ''}
        </span>
      </div>
      {!ok && session.error && <p role="alert" className="text-[12px] text-danger whitespace-pre-wrap">{session.error}</p>}
      {session.changes.length > 0 && (
        <div>
          <div className="text-[12px] text-muted mb-1">Files changed in the project ({session.changes.length}) — git status, best effort:</div>
          <ul className="font-mono text-[11px] space-y-0.5 max-h-40 overflow-auto">{session.changes.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
      )}
    </div>
  )
}
