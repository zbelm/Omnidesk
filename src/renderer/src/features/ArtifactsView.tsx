import { useCallback, useEffect, useState } from 'react'
import { Download, Files, FileText, Globe, Image as ImageIcon, Boxes, Trash2, Braces, FileCode2, File as FileIcon } from 'lucide-react'
import { useApp } from '@/store/app'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, EmptyState, IconButton } from '@/components/ui'
import { FileWorkspace } from './files/FileWorkspace'
import type { ChannelOutput } from '@shared/contract'

type Artifact = ChannelOutput<'artifacts:list'>[number]

const KIND_ICON = { html: Globe, markdown: FileText, code: FileCode2, image: ImageIcon, pdf: FileText, data: Braces, other: FileIcon } as const

/** Local files and previews. This is OmniDesk's own file workspace — separate from Claude Artifacts, Gemini Canvas and ChatGPT canvases, which live in their official sites. */
export function ArtifactsView() {
  const { projects, activeProjectId, setActiveProject } = useApp()
  const usable = projects.filter((p) => !p.archived)
  const projectId = usable.some((p) => p.id === activeProjectId) ? (activeProjectId as string) : usable[0]?.id ?? null
  const [tab, setTab] = useState<'files' | 'artifacts'>('files')
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => { if (projectId) setArtifacts(await call('artifacts:list', { projectId })) }, [projectId])
  useEffect(() => { void load(); setPicked(new Set()) }, [load, tab]) // also refresh when switching tabs: artifacts can be added from other screens

  if (!projectId) return <EmptyState icon={<Boxes size={20} />} title="Create a project first" body="Files and artifacts live inside a project folder." />

  async function exportPicked() {
    setError(''); setMsg('')
    try {
      const r = await call('artifacts:export', { ids: [...picked] })
      if (r.dir) setMsg(`Copied ${r.copied} file(s) to ${r.dir}`)
    } catch (e) { setError(errMsg(e)) }
  }

  return (
    <div className="h-full flex flex-col">
      <div className="shrink-0 border-b border-line px-3 h-11 flex items-center gap-3">
        <select aria-label="Project" className="h-8 rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent max-w-[220px]" value={projectId} onChange={(e) => setActiveProject(e.target.value)}>
          {usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div className="flex rounded-md border border-line overflow-hidden" role="tablist" aria-label="Section">
          <button role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')} className={cn('px-3 h-8 text-[13px] cursor-pointer flex items-center gap-1.5', tab === 'files' ? 'bg-raised text-fg' : 'text-muted hover:text-fg')}><Files size={13} />Files</button>
          <button role="tab" aria-selected={tab === 'artifacts'} onClick={() => setTab('artifacts')} className={cn('px-3 h-8 text-[13px] cursor-pointer flex items-center gap-1.5', tab === 'artifacts' ? 'bg-raised text-fg' : 'text-muted hover:text-fg')}><Boxes size={13} />Artifacts{artifacts.length > 0 && <span className="text-faint">{artifacts.length}</span>}</button>
        </div>
        <span className="text-[11px] text-faint hidden lg:inline">Local files &amp; previews — separate from Claude Artifacts, Gemini Canvas and ChatGPT canvases, which live in Native platforms.</span>
      </div>

      <div className="flex-1 min-h-0">
        {tab === 'files' ? (
          <FileWorkspace key={projectId} projectId={projectId} initialPath={openPath} onArtifactsChanged={() => void load()} />
        ) : (
          <div className="h-full overflow-y-auto p-5">
            <div className="max-w-3xl mx-auto space-y-3">
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold flex-1">Artifacts</h2>
                <Button disabled={picked.size === 0} onClick={() => void exportPicked()}><Download size={14} />Export {picked.size || ''} to a folder…</Button>
              </div>
              <p className="text-muted text-[12px]">Deliverables you marked from the Files tab, plus workflow outputs you saved. They are ordinary files in your project; removing one here never deletes the file.</p>
              {msg && <p role="status" className="text-ok text-[12px]">{msg}</p>}
              {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
              {artifacts.length === 0 && <EmptyState icon={<Boxes size={20} />} title="No artifacts yet" body="Open a file and click the star to add it, or save a workflow step's output as an artifact." />}
              {artifacts.map((a) => {
                const Icon = KIND_ICON[a.kind]
                return (
                  <div key={a.id} data-artifact={a.name} className="rounded-lg border border-line p-3 flex items-center gap-3">
                    <input type="checkbox" aria-label={`Select ${a.name}`} checked={picked.has(a.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n })} />
                    <Icon size={18} className="text-accent shrink-0" />
                    <button className="min-w-0 flex-1 text-left cursor-pointer" disabled={!a.exists} onClick={() => { setOpenPath(a.path); setTab('files') }}>
                      <div className="font-medium truncate">{a.name}</div>
                      <div className="text-[11px] text-faint font-mono truncate">{a.path}</div>
                    </button>
                    <Badge>{a.kind}</Badge>{a.source === 'workflow' && <Badge tone="ok">workflow</Badge>}{!a.exists && <Badge tone="danger">missing</Badge>}
                    <IconButton label={`Remove ${a.name} from artifacts`} onClick={async () => { await call('artifacts:remove', { id: a.id }); await load() }}><Trash2 size={14} /></IconButton>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
