import { useEffect, useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { RotateCcw, X } from 'lucide-react'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Button } from '@/components/ui'

type Version = { id: number; at: number; size: number; source: string }
const SOURCE: Record<string, string> = { edit: 'Before your edit', agent: 'Before an agent change', restore: 'Before a restore' }

/** Earlier versions of a text file, compared with what is on screen now. Restoring first keeps the current content as a version. */
export function History({ projectId, path, current, onClose, onRestored }: { projectId: string; path: string; current: string; onClose: () => void; onRestored: () => void }) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [old, setOld] = useState('')
  const [error, setError] = useState('')

  useEffect(() => { void call('files:versions', { projectId, path }).then((v) => { setVersions(v); setSel(v[0]?.id ?? null) }).catch((e) => setError(errMsg(e))) }, [projectId, path])
  useEffect(() => { if (sel !== null) void call('files:version', { id: sel }).then((v) => setOld(v.content)).catch((e) => setError(errMsg(e))) }, [sel])

  const parts = useMemo(() => (sel === null ? [] : diffLines(old, current)), [old, current, sel])

  async function restore() {
    if (sel === null) return
    if (!confirm('Restore this version? Your current content is kept as a version too.')) return
    try { await call('files:restore', { id: sel }); onRestored() } catch (e) { setError(errMsg(e)) }
  }

  return (
    <div className="h-full flex flex-col border-l border-line" data-testid="history">
      <div className="px-3 py-2 border-b border-line flex items-center gap-2"><h3 className="font-semibold flex-1">Version history</h3><button aria-label="Close history" className="text-faint hover:text-fg cursor-pointer" onClick={onClose}><X size={15} /></button></div>
      {error && <p role="alert" className="px-3 py-2 text-danger text-[12px]">{error}</p>}
      {versions && versions.length === 0 && <p className="p-3 text-faint text-[12px]">No earlier versions yet. A version is kept every time this file is saved or replaced by an approved agent change.</p>}
      <div className="max-h-[34%] overflow-y-auto border-b border-line">
        {versions?.map((v) => (
          <button key={v.id} data-version={v.id} onClick={() => setSel(v.id)} className={cn('w-full text-left px-3 py-1.5 cursor-pointer text-[12px]', v.id === sel ? 'bg-raised' : 'hover:bg-raised/60')}>
            <div>{new Date(v.at).toLocaleString()}</div><div className="text-faint">{SOURCE[v.source] ?? v.source} · {v.size.toLocaleString()} bytes</div>
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-auto font-mono text-[11px] p-2" aria-label="Changes since this version">
        {sel !== null && parts.every((p) => !p.added && !p.removed) && <p className="text-faint p-1">Identical to the current content.</p>}
        {parts.map((p, i) => p.value.split('\n').filter((_, j, a) => j < a.length - 1 || a[j] !== '').map((l, j) => (
          <div key={`${i}-${j}`} className={cn('whitespace-pre-wrap break-all px-1', p.added && 'bg-ok/10 text-ok', p.removed && 'bg-danger/10 text-danger', !p.added && !p.removed && 'text-faint')}>{p.added ? '+ ' : p.removed ? '- ' : '  '}{l}</div>
        )))}
      </div>
      <div className="p-2 border-t border-line"><Button className="w-full" disabled={sel === null} onClick={() => void restore()}><RotateCcw size={13} />Restore this version</Button></div>
    </div>
  )
}
