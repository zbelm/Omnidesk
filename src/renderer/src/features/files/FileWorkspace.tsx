import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, ExternalLink, File as FileIcon, Folder, FolderOpen, History as HistoryIcon, Download, Save, Search, Star, X, RefreshCw } from 'lucide-react'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Markdown } from '@/components/Markdown'
import { Badge, Button, IconButton } from '@/components/ui'
import { Editor } from './Editor'
import { HtmlPreview, ImagePreview, JsonTree, PdfPreview } from './Previews'
import { History } from './History'
import type { ChannelOutput } from '@shared/contract'
import { OPENABLE_EXTERNALLY } from '@shared/files'

type Entry = ChannelOutput<'files:list'>[number]
type FileData = ChannelOutput<'files:read'>
type Mode = 'edit' | 'split' | 'preview' | 'tree'

const extOf = (p: string) => (p.includes('.') ? '.' + (p.split('.').pop() as string).toLowerCase() : '')
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)
const parentOf = (p: string) => p.split('/').slice(0, -1).join('/')
const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

export function FileWorkspace({ projectId, initialPath, onArtifactsChanged }: { projectId: string; initialPath?: string | null; onArtifactsChanged?: () => void }) {
  const [dirs, setDirs] = useState<Record<string, Entry[]>>({})
  const [open, setOpen] = useState<Set<string>>(new Set(['']))
  const [selected, setSelected] = useState<string | null>(null)
  const [file, setFile] = useState<FileData | null>(null)
  const [draft, setDraft] = useState('')
  const [dirty, setDirty] = useState(false)
  const [mode, setMode] = useState<Mode>('edit')
  const [refreshKey, setRefreshKey] = useState(0)
  const [history, setHistory] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ path: string; line?: number; text?: string }[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState<'save' | 'external' | null>(null)
  const state = useRef({ selected, file, dirty, open })
  state.current = { selected, file, dirty, open }

  const loadDir = useCallback(async (rel: string) => {
    try { const list = await call('files:list', { projectId, path: rel }); setDirs((d) => ({ ...d, [rel]: list })) } catch (e) { setError(errMsg(e)) }
  }, [projectId])

  const openFile = useCallback(async (path: string, force = false) => {
    if (!force && state.current.dirty && !confirm('You have unsaved changes in this file. Discard them?')) return
    setError(''); setNotice(''); setConflict(null); setHistory(false)
    try {
      const f = await call('files:read', { projectId, path })
      setSelected(path); setFile(f); setDraft(f.text ?? ''); setDirty(false); setRefreshKey((k) => k + 1)
      const e = extOf(path)
      setMode(e === '.md' || e === '.markdown' ? 'split' : e === '.html' || e === '.htm' ? 'preview' : e === '.json' ? 'tree' : 'edit')
      // make sure the folders above are expanded so the file is visible in the tree
      const parts = path.split('/'); const chain: string[] = ['']
      for (let i = 1; i < parts.length; i++) chain.push(parts.slice(0, i).join('/'))
      setOpen((o) => new Set([...o, ...chain]))
      for (const c of chain) if (!state.current.open.has(c) || c === '') void loadDir(c)
    } catch (e) { setError(errMsg(e)) }
  }, [projectId, loadDir])

  // initial load + live change detection for this project
  useEffect(() => {
    setDirs({}); setOpen(new Set([''])); setSelected(null); setFile(null); setDirty(false); setResults(null)
    void loadDir('')
    void call('files:watch', { projectId })
    const off = window.omni.onFilesEvent(async (p) => {
      if (p.projectId !== projectId) return
      for (const d of state.current.open) void loadDir(d)
      const cur = state.current
      if (cur.selected && p.paths.includes(cur.selected)) {
        try {
          const f = await call('files:read', { projectId, path: cur.selected })
          if (cur.file && Math.abs(f.mtime - cur.file.mtime) > 1) {
            if (!state.current.dirty) { setFile(f); setDraft(f.text ?? ''); setRefreshKey((k) => k + 1); setNotice('This file was updated on disk, so it was reloaded.') }
            else setConflict('external')
          }
        } catch { /* deleted: the tree refresh shows it */ }
      }
    })
    return () => { off(); void call('files:watch', { projectId: null }) }
  }, [projectId, loadDir])

  useEffect(() => { if (initialPath) void openFile(initialPath, true) }, [initialPath]) // eslint-disable-line react-hooks/exhaustive-deps

  async function toggleDir(rel: string) {
    const next = new Set(open)
    if (next.has(rel)) next.delete(rel); else { next.add(rel); if (!dirs[rel]) await loadDir(rel) }
    setOpen(next)
  }

  async function save(force = false) {
    if (!selected || !file) return
    setError('')
    try {
      const r = await call('files:write', { projectId, path: selected, content: draft, expectedMtime: file.mtime, force })
      setFile({ ...file, mtime: r.mtime, size: new Blob([draft]).size, text: draft }); setDirty(false); setConflict(null); setNotice('Saved.'); setRefreshKey((k) => k + 1)
      void loadDir(parentOf(selected))
    } catch (e) {
      const m = errMsg(e)
      if (m.startsWith('CHANGED_ON_DISK')) setConflict('save'); else setError(m)
    }
  }

  async function runSearch() {
    if (!query.trim()) { setResults(null); return }
    try { setResults(await call('files:search', { projectId, query })) } catch (e) { setError(errMsg(e)) }
  }
  async function addArtifact() {
    if (!selected) return
    try { await call('artifacts:add', { projectId, path: selected }); setNotice('Added to Artifacts.'); onArtifactsChanged?.() } catch (e) { setError(errMsg(e)) }
  }
  async function exportFile() {
    if (!selected) return
    try { const r = await call('files:export', { projectId, path: selected }); if (r.path) setNotice(`Exported to ${r.path}`) } catch (e) { setError(errMsg(e)) }
  }
  async function openExternally() {
    if (!selected) return
    try { await call('files:openExternally', { projectId, path: selected }); setNotice('Opened in your default app.') } catch (e) { setError(errMsg(e)) }
  }

  const ext = selected ? extOf(selected) : ''
  const isMd = ext === '.md' || ext === '.markdown'
  const isHtml = ext === '.html' || ext === '.htm'
  const isJson = ext === '.json'
  const editable = file?.kind === 'text' && !file.tooLarge
  const canOpenExternally = !!selected && OPENABLE_EXTERNALLY.includes(ext)
  const tabs: { id: Mode; label: string }[] = useMemo(() => (isMd ? [{ id: 'edit', label: 'Edit' }, { id: 'split', label: 'Split' }, { id: 'preview', label: 'Preview' }]
    : isHtml ? [{ id: 'edit', label: 'Code' }, { id: 'preview', label: 'Preview' }, { id: 'split', label: 'Both' }]
    : isJson ? [{ id: 'tree', label: 'Tree' }, { id: 'edit', label: 'Text' }] : []), [isMd, isHtml, isJson])

  function renderTree(rel: string, depth: number): React.ReactNode {
    return (dirs[rel] ?? []).map((e) => {
      const p = join(rel, e.name)
      return (
        <div key={p}>
          <button data-entry={p} onClick={() => (e.isDir ? void toggleDir(p) : void openFile(p))} style={{ paddingLeft: 8 + depth * 14 }}
            className={cn('w-full flex items-center gap-1.5 h-7 pr-2 text-left cursor-pointer text-[13px]', selected === p ? 'bg-raised' : 'hover:bg-raised/60')}>
            {e.isDir ? <><ChevronRight size={12} className={cn('shrink-0 text-faint transition-transform', open.has(p) && 'rotate-90')} />{open.has(p) ? <FolderOpen size={14} className="text-accent shrink-0" /> : <Folder size={14} className="text-accent shrink-0" />}</>
              : <><span className="w-3 shrink-0" /><FileIcon size={14} className="text-faint shrink-0" /></>}
            <span className="truncate">{e.name}</span>
          </button>
          {e.isDir && open.has(p) && renderTree(p, depth + 1)}
        </div>
      )
    })
  }

  return (
    <div className="h-full flex min-h-0">
      <div className="w-[270px] shrink-0 border-r border-line flex flex-col min-h-0">
        <div className="p-2 relative">
          <Search size={13} className="absolute left-4 top-4 text-faint" />
          <input aria-label="Search files" value={query} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setResults(null) }} onKeyDown={(e) => e.key === 'Enter' && void runSearch()} placeholder="Search names and contents…"
            className="w-full h-8 rounded-md bg-bg border border-line pl-8 pr-2 text-[13px] outline-none focus:border-accent" />
        </div>
        <div className="flex-1 overflow-y-auto pb-3" data-testid="file-tree">
          {results ? (
            <div data-testid="search-results">
              <div className="px-3 py-1 text-[11px] text-faint flex items-center">{results.length} result(s)<button className="ml-auto cursor-pointer hover:text-fg" onClick={() => { setResults(null); setQuery('') }} aria-label="Clear search"><X size={12} /></button></div>
              {results.map((r, i) => (
                <button key={`${r.path}:${r.line ?? ''}:${i}`} onClick={() => void openFile(r.path)} className="w-full text-left px-3 py-1 hover:bg-raised/60 cursor-pointer">
                  <div className="text-[12px] truncate font-mono">{r.path}{r.line ? `:${r.line}` : ''}</div>{r.text && <div className="text-[11px] text-faint truncate">{r.text}</div>}
                </button>
              ))}
            </div>
          ) : (dirs[''] ? (dirs[''].length ? renderTree('', 0) : <p className="p-3 text-faint">This folder is empty.</p>) : <p className="p-3 text-faint">Loading…</p>)}
        </div>
      </div>

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {!selected || !file ? (
          <div className="m-auto text-center text-faint max-w-xs space-y-1">
            <p className="text-fg font-medium">Select a file</p><p>Open any file to view or edit it. Pages, images, PDFs, Markdown and JSON each get a proper preview.</p>
            {error && <p role="alert" className="text-danger">{error}</p>}
          </div>
        ) : (
          <>
            <div className="shrink-0 border-b border-line px-3 py-1.5 flex items-center gap-2 flex-wrap">
              <span className="font-mono text-[12px] truncate max-w-[40%]" title={selected} data-testid="file-title">{selected}</span>
              {dirty && <Badge tone="warn">Unsaved</Badge>}
              <span className="text-[11px] text-faint">{sizeText(file.size)}</span>
              <div className="flex-1" />
              {tabs.length > 0 && <div className="flex rounded-md border border-line overflow-hidden" role="tablist" aria-label="View">{tabs.map((t) => <button key={t.id} role="tab" aria-selected={mode === t.id} onClick={() => setMode(t.id)} className={cn('px-2.5 h-7 text-[12px] cursor-pointer', mode === t.id ? 'bg-raised text-fg' : 'text-muted hover:text-fg')}>{t.label}</button>)}</div>}
              {editable && <Button variant="primary" className="h-7" disabled={!dirty} onClick={() => void save()}><Save size={13} />Save</Button>}
              {editable && <IconButton label="Version history" className={cn('size-7', history && 'bg-raised text-fg')} onClick={() => setHistory(!history)}><HistoryIcon size={14} /></IconButton>}
              <IconButton label="Add to artifacts" className="size-7" onClick={() => void addArtifact()}><Star size={14} /></IconButton>
              <IconButton label="Export a copy" className="size-7" onClick={() => void exportFile()}><Download size={14} /></IconButton>
              {canOpenExternally && <IconButton label="Open outside OmniDesk" className="size-7" onClick={() => void openExternally()}><ExternalLink size={14} /></IconButton>}
            </div>
            {conflict && (
              <div role="alert" data-testid="conflict" className="shrink-0 px-3 py-2 bg-warn/10 border-b border-line text-[12px] flex items-center gap-3">
                <AlertTriangle size={14} className="text-warn shrink-0" />
                <span className="flex-1">{conflict === 'save' ? 'This file changed on disk after you opened it. Saving now would overwrite that change.' : 'This file changed on disk while you have unsaved edits.'}</span>
                {conflict === 'save' && <Button onClick={() => void save(true)}>Overwrite</Button>}
                <Button onClick={() => void openFile(selected, true)}><RefreshCw size={13} />Reload from disk</Button>
              </div>
            )}
            {(error || notice) && <div role={error ? 'alert' : 'status'} className={cn('shrink-0 px-3 py-1.5 text-[12px] border-b border-line', error ? 'text-danger' : 'text-ok')}>{error || notice}</div>}
            <div className="flex-1 min-h-0 flex">
              <div className="flex-1 min-w-0 min-h-0 flex">
                <Content file={file} path={selected} projectId={projectId} draft={draft} mode={mode} editable={editable} refreshKey={refreshKey} isMd={isMd} isHtml={isHtml} isJson={isJson}
                  onChange={(v) => { setDraft(v); setDirty(true); setNotice('') }} onSave={() => void save()} />
              </div>
              {history && editable && <div className="w-[320px] shrink-0 min-h-0"><History projectId={projectId} path={selected} current={draft} onClose={() => setHistory(false)} onRestored={() => void openFile(selected, true)} /></div>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Content({ file, path, projectId, draft, mode, editable, refreshKey, isMd, isHtml, isJson, onChange, onSave }: {
  file: FileData; path: string; projectId: string; draft: string; mode: Mode; editable: boolean; refreshKey: number; isMd: boolean; isHtml: boolean; isJson: boolean
  onChange: (v: string) => void; onSave: () => void
}) {
  if (file.kind === 'image' && file.base64) return <div className="flex-1 min-w-0"><ImagePreview base64={file.base64} mime={file.mime} name={path} /></div>
  if (file.kind === 'pdf' && file.base64) return <div className="flex-1 min-w-0"><PdfPreview base64={file.base64} /></div>
  if (file.tooLarge) return <Notice title="This file is too large to open here" body={`${sizeText(file.size)}. Export a copy or open it in another app.`} />
  if (file.kind === 'binary') return <Notice title="Binary file" body="There is no preview for this type of file. You can export a copy." />
  const editor = <Editor key={path} path={path} value={draft} readOnly={!editable} onChange={onChange} onSave={onSave} />
  if (isMd && mode === 'preview') return <div className="flex-1 min-w-0 overflow-auto p-6" data-testid="md-preview"><div className="max-w-3xl mx-auto"><Markdown>{draft}</Markdown></div></div>
  if (isMd && mode === 'split') return <><div className="flex-1 min-w-0 border-r border-line">{editor}</div><div className="flex-1 min-w-0 overflow-auto p-5" data-testid="md-preview"><Markdown>{draft}</Markdown></div></>
  if (isHtml && mode === 'preview') return <div className="flex-1 min-w-0"><HtmlPreview projectId={projectId} path={path} refreshKey={refreshKey} /></div>
  if (isHtml && mode === 'split') return <><div className="flex-1 min-w-0 border-r border-line">{editor}</div><div className="flex-1 min-w-0"><HtmlPreview projectId={projectId} path={path} refreshKey={refreshKey} /></div></>
  if (isJson && mode === 'tree') return <div className="flex-1 min-w-0"><JsonTree text={draft} /></div>
  return <div className="flex-1 min-w-0">{editor}</div>
}

function Notice({ title, body }: { title: string; body: string }) {
  return <div className="m-auto text-center max-w-xs space-y-1"><p className="font-medium">{title}</p><p className="text-faint">{body}</p></div>
}
