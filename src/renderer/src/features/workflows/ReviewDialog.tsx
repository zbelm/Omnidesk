import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, FilePlus2, FileMinus2, FilePen, Check, X } from 'lucide-react'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button } from '@/components/ui'
import type { ChannelOutput } from '@shared/contract'

type ReviewData = ChannelOutput<'runs:review'>
type RFile = ReviewData['files'][number]

const CONFLICT_TEXT: Record<NonNullable<RFile['conflict']>, string> = {
  'modified-in-project': 'You changed this file in your project after the agent started.',
  'exists-in-project': 'A different file with this name already exists in your project.',
  'deleted-in-project': 'You deleted this file from your project after the agent started.'
}

/** Per-file diff review. Nothing is applied until you choose it, and a file that changed under the agent needs an explicit overwrite. */
export function ReviewDialog({ stepId, onClose, onChanged }: { stepId: string; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<ReviewData | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [overwrite, setOverwrite] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      const d = await call('runs:review', { stepId })
      setData(d)
      setCurrent((c) => (c && d.files.some((f) => f.path === c) ? c : d.files.find((f) => f.decision === 'pending')?.path ?? d.files[0]?.path ?? null))
      setPicked((p) => new Set([...p].filter((x) => d.files.some((f) => f.path === x && f.decision === 'pending'))))
      setError('')
    } catch (e) { setError(errMsg(e)) }
  }
  useEffect(() => { void load() }, [stepId]) // eslint-disable-line react-hooks/exhaustive-deps

  const pending = useMemo(() => (data?.files ?? []).filter((f) => f.decision === 'pending'), [data])
  const file = data?.files.find((f) => f.path === current) ?? null
  const clean = pending.filter((f) => !f.conflict)

  const toggle = (p: string) => setPicked((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n })

  async function act(approve: string[], reject: string[]) {
    setBusy(true); setError(''); setNotice('')
    try {
      const r = await call('runs:applyReview', { stepId, approve, reject, overwrite: approve.filter((p) => overwrite.has(p)) })
      if (r.applied.length) setNotice(`Applied ${r.applied.length} file(s) to your project.`)
      if (r.skipped.length) setError(r.skipped.map((s) => `${s.path}: ${s.reason}`).join(' · ') + ' — not applied.')
      setPicked(new Set())
      onChanged()
      if (r.finished) { onClose(); return }
      await load()
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-6 no-drag" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Review changes" onMouseDown={(e) => e.stopPropagation()} className="w-full max-w-[1100px] h-[82vh] rounded-xl border border-line bg-panel shadow-2xl flex flex-col">
        <div className="px-5 py-3 border-b border-line flex items-center gap-2">
          <h2 className="text-[15px] font-semibold flex-1">Review changes from “{data?.step.name ?? '…'}”</h2>
          <span className="text-[12px] text-muted">{pending.length} of {data?.files.length ?? 0} awaiting your decision</span>
          <Button variant="ghost" onClick={onClose} aria-label="Close review"><X size={15} /></Button>
        </div>
        <div className="flex-1 min-h-0 flex">
          <div className="w-[320px] shrink-0 border-r border-line overflow-y-auto" data-testid="review-files">
            {(data?.files ?? []).map((f) => (
              <div key={f.path} data-file={f.path} className={cn('flex items-start gap-2 px-3 py-2 border-b border-line cursor-pointer', f.path === current ? 'bg-raised' : 'hover:bg-raised/60')} onClick={() => setCurrent(f.path)}>
                <input type="checkbox" aria-label={`Select ${f.path}`} className="mt-1" disabled={f.decision !== 'pending'} checked={picked.has(f.path)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(f.path)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {f.status === 'added' ? <FilePlus2 size={13} className="text-ok shrink-0" /> : f.status === 'deleted' ? <FileMinus2 size={13} className="text-danger shrink-0" /> : <FilePen size={13} className="text-warn shrink-0" />}
                    <span className="font-mono text-[12px] truncate">{f.path}</span>
                  </div>
                  <div className="flex gap-1 mt-0.5 flex-wrap">
                    <Badge>{f.status}</Badge>
                    {f.decision === 'approved' && <Badge tone="ok"><Check size={10} />applied</Badge>}
                    {f.decision === 'rejected' && <Badge tone="danger">rejected</Badge>}
                    {f.conflict && <Badge tone="warn"><AlertTriangle size={10} />conflict</Badge>}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="flex-1 min-w-0 flex flex-col">
            {file ? (
              <>
                {file.conflict && file.decision === 'pending' && (
                  <div role="alert" data-testid="conflict-banner" className="px-4 py-2 bg-warn/10 border-b border-line text-[12px] flex items-center gap-3">
                    <AlertTriangle size={14} className="text-warn shrink-0" />
                    <span className="flex-1">{CONFLICT_TEXT[file.conflict]} It will <strong>not</strong> be applied unless you choose to overwrite.</span>
                    <label className="flex items-center gap-1.5 shrink-0"><input type="checkbox" checked={overwrite.has(file.path)} onChange={(e) => setOverwrite((s) => { const n = new Set(s); if (e.target.checked) n.add(file.path); else n.delete(file.path); return n })} />Overwrite my version</label>
                  </div>
                )}
                <Diff patch={file.patch} />
              </>
            ) : <div className="m-auto text-faint">No files.</div>}
          </div>
        </div>
        {(error || notice) && <div role={error ? 'alert' : 'status'} className={cn('px-5 py-2 text-[12px] border-t border-line', error ? 'text-danger' : 'text-ok')}>{error || notice}</div>}
        <div className="px-5 py-3 border-t border-line flex items-center gap-2">
          <Button variant="ghost" className="text-danger" disabled={busy || pending.length === 0} onClick={() => void act([], pending.map((f) => f.path))}>Reject all</Button>
          <div className="flex-1" />
          <Button disabled={busy || picked.size === 0} onClick={() => void act([], [...picked])}>Reject selected</Button>
          <Button disabled={busy || picked.size === 0} onClick={() => void act([...picked], [])}>Apply selected</Button>
          <Button variant="primary" disabled={busy || clean.length === 0} onClick={() => void act(clean.map((f) => f.path), [])}>Apply all without conflicts ({clean.length})</Button>
        </div>
      </div>
    </div>
  )
}

function Diff({ patch }: { patch: string }) {
  const lines = patch.split('\n')
  return (
    <pre data-testid="diff" className="flex-1 overflow-auto p-3 font-mono text-[12px] leading-relaxed">
      {lines.map((l, i) => (
        <div key={i} className={cn('whitespace-pre-wrap break-all px-1', l.startsWith('+') && !l.startsWith('+++') && 'bg-ok/10 text-ok', l.startsWith('-') && !l.startsWith('---') && 'bg-danger/10 text-danger', l.startsWith('@@') && 'text-accent', (l.startsWith('diff ') || l.startsWith('index ') || l.startsWith('---') || l.startsWith('+++')) && 'text-faint')}>{l || ' '}</div>
      ))}
    </pre>
  )
}
