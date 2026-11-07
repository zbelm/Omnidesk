import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

const b64ToBytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

/**
 * Runs the project's own page inside a sandboxed frame: scripts may run, but in an opaque origin with no network
 * (CSP `connect-src 'none'`), no popups, no forms, no top navigation, and no access to OmniDesk or other projects.
 * `refreshKey` forces a reload after the file is saved.
 */
export function HtmlPreview({ projectId, path, refreshKey }: { projectId: string; path: string; refreshKey: number }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { let live = true; call('files:previewUrl', { projectId, path }).then((r) => live && setUrl(r.url)).catch((e) => live && setError(errMsg(e))); return () => { live = false } }, [projectId, path])
  if (error) return <p role="alert" className="p-4 text-danger">{error}</p>
  if (!url) return <p className="p-4 text-faint">Loading preview…</p>
  return (
    <iframe key={`${url}#${refreshKey}`} title="Sandboxed preview" data-testid="html-preview" src={url} sandbox="allow-scripts" referrerPolicy="no-referrer"
      className="w-full h-full bg-white border-0" />
  )
}

export function ImagePreview({ base64, mime, name }: { base64: string; mime: string; name: string }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([b64ToBytes(base64) as BlobPart], { type: mime })), [base64, mime])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return (
    <div className="h-full overflow-auto grid place-items-center p-4 bg-[repeating-conic-gradient(var(--raised)_0%_25%,transparent_0%_50%)] [background-size:16px_16px]">
      <img src={url} alt={name} data-testid="image-preview" className="max-w-full max-h-full object-contain" />
    </div>
  )
}

/** Renders PDF pages onto canvases with pdf.js (no embedded viewer, so the strict CSP stays intact). */
export function PdfPreview({ base64 }: { base64: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ pages: number; error?: string } | null>(null)
  useEffect(() => {
    let live = true
    const el = host.current
    if (!el) return
    el.replaceChildren()
    setState(null)
    ;(async () => {
      try {
        const doc = await pdfjs.getDocument({ data: b64ToBytes(base64) }).promise
        const shown = Math.min(doc.numPages, 30)
        for (let n = 1; n <= shown && live; n++) {
          const page = await doc.getPage(n)
          const viewport = page.getViewport({ scale: 1.3 })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width; canvas.height = viewport.height
          canvas.className = 'mx-auto mb-3 shadow bg-white max-w-full'
          canvas.dataset.page = String(n)
          el.appendChild(canvas)
          await page.render({ canvas, viewport }).promise
        }
        if (live) setState({ pages: doc.numPages })
      } catch (e) { if (live) setState({ pages: 0, error: (e as Error).message }) }
    })()
    return () => { live = false }
  }, [base64])
  return (
    <div className="h-full overflow-auto p-4 bg-raised/40" data-testid="pdf-preview">
      {state?.error && <p role="alert" className="text-danger">Could not render this PDF: {state.error}</p>}
      {state && state.pages > 30 && <p className="text-faint text-center mb-2">Showing the first 30 of {state.pages} pages.</p>}
      <div ref={host} />
    </div>
  )
}

export function JsonTree({ text }: { text: string }) {
  const parsed = useMemo(() => { try { return { ok: true as const, value: JSON.parse(text) as unknown } } catch (e) { return { ok: false as const, error: (e as Error).message } } }, [text])
  if (!parsed.ok) return <p role="alert" className="p-4 text-danger font-mono text-[12px]">Not valid JSON: {parsed.error}</p>
  return <div className="p-3 font-mono text-[12px] overflow-auto h-full" data-testid="json-tree"><Node k={null} v={parsed.value} depth={0} /></div>
}

function Node({ k, v, depth }: { k: string | null; v: unknown; depth: number }) {
  const [open, setOpen] = useState(depth < 2)
  const isObj = v !== null && typeof v === 'object'
  const label = k !== null ? <span className="text-accent">{k}: </span> : null
  if (!isObj) return <div className="pl-4">{label}<span className={cn(typeof v === 'string' ? 'text-ok' : typeof v === 'number' ? 'text-warn' : 'text-muted')}>{JSON.stringify(v)}</span></div>
  const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v as Record<string, unknown>)
  return (
    <div className="pl-4">
      <button onClick={() => setOpen(!open)} className="cursor-pointer inline-flex items-center gap-0.5 hover:text-fg text-muted" aria-expanded={open}>
        <ChevronRight size={12} className={cn('transition-transform', open && 'rotate-90')} />{label}<span>{Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}}`}</span>
      </button>
      {open && entries.map(([ek, ev]) => <Node key={ek} k={ek} v={ev} depth={depth + 1} />)}
    </div>
  )
}
