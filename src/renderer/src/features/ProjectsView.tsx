import { useEffect, useState } from 'react'
import { FolderKanban, FolderOpen, Plus, Archive, ArchiveRestore, Trash2, File, Folder, Pencil } from 'lucide-react'
import { useApp } from '@/store/app'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, Dialog, EmptyState, Field, Input, Textarea } from '@/components/ui'
import type { Project } from '@shared/types'

export function ProjectsView() {
  const { projects, activeProjectId, setActiveProject, refreshProjects } = useApp()
  const [creating, setCreating] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const visible = projects.filter((p) => showArchived || !p.archived)
  const active = projects.find((p) => p.id === activeProjectId) ?? null

  return (
    <div className="h-full flex">
      <div className="w-[280px] shrink-0 border-r border-line flex flex-col">
        <div className="p-3 flex items-center gap-2">
          <Button variant="primary" className="flex-1" onClick={() => setCreating(true)}><Plus size={14} />New project</Button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 space-y-0.5">
          {visible.map((p) => (
            <button key={p.id} onClick={() => setActiveProject(p.id)}
              className={cn('w-full text-left rounded-md px-2.5 py-2 transition-colors cursor-pointer', p.id === activeProjectId ? 'bg-raised' : 'hover:bg-raised/60')}>
              <div className="flex items-center gap-2">
                <span className="font-medium truncate">{p.name}</span>
                {p.archived && <Badge>Archived</Badge>}
              </div>
              <div className="text-[11px] text-faint truncate font-mono">{p.directory}</div>
            </button>
          ))}
        </div>
        <label className="p-3 text-[12px] text-muted flex items-center gap-2 border-t border-line cursor-pointer">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived
        </label>
      </div>
      <div className="flex-1 min-w-0 overflow-y-auto">
        {active ? (
          <ProjectDetail key={active.id} project={active} onChanged={refreshProjects} />
        ) : projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban size={20} />} title="Create your first project"
            body="A project ties a working directory, instructions, agents and conversations together so you never re-explain context to a model."
            action={<Button variant="primary" onClick={() => setCreating(true)}><Plus size={14} />New project</Button>}
          />
        ) : (
          <EmptyState icon={<FolderKanban size={20} />} title="Select a project" body="Choose a project on the left to see its files and instructions." />
        )}
      </div>
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}

function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refreshProjects, setActiveProject } = useApp()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [directory, setDirectory] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => { if (open) { setName(''); setDescription(''); setDirectory(''); setError('') } }, [open])

  async function pick() {
    const r = await call('dialog:pickFolder')
    if (r.path) { setDirectory(r.path); if (!name) setName(r.path.split(/[\\/]/).filter(Boolean).pop() ?? '') }
  }
  async function submit() {
    setBusy(true); setError('')
    try {
      const p = await call('projects:create', { name, description, directory })
      await refreshProjects(); setActiveProject(p.id); onClose()
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title="New project"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !name.trim() || !directory} onClick={submit}>Create project</Button></>}>
      <Field label="Working directory" hint="Agents can only touch files inside this folder.">
        <div className="flex gap-2">
          <Input readOnly value={directory} placeholder="Choose a folder…" className="font-mono" />
          <Button onClick={pick}><FolderOpen size={14} />Browse</Button>
        </div>
      </Field>
      <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Restaurant website" /></Field>
      <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16" /></Field>
      {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
    </Dialog>
  )
}

function ProjectDetail({ project, onChanged }: { project: Project; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description)
  const [instructions, setInstructions] = useState(project.instructions)
  const [files, setFiles] = useState<{ name: string; isDir: boolean; size: number }[] | null>(null)
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const dirty = name !== project.name || description !== project.description || instructions !== project.instructions

  useEffect(() => {
    let live = true
    setFiles(null)
    call('projects:listFiles', { id: project.id, relPath: path })
      .then((f) => live && (setFiles(f), setError('')))
      .catch((e) => live && (setFiles([]), setError(errMsg(e))))
    return () => { live = false }
  }, [project.id, path])

  async function save() {
    try {
      await call('projects:update', { id: project.id, name, description, instructions })
      await onChanged(); setSaved(true); setTimeout(() => setSaved(false), 1500); setError('')
    } catch (e) { setError(errMsg(e)) }
  }
  async function toggleArchive() {
    try { await call('projects:archive', { id: project.id, archived: !project.archived }); await onChanged() } catch (e) { setError(errMsg(e)) }
  }
  async function remove() {
    try { await call('projects:delete', { id: project.id, confirmName }); setConfirming(false); await onChanged() } catch (e) { setError(errMsg(e)) }
  }

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2"><Pencil size={14} className="text-faint" />
            <input aria-label="Project name" value={name} onChange={(e) => setName(e.target.value)}
              className="bg-transparent text-[18px] font-semibold outline-none border-b border-transparent focus:border-accent w-full" />
          </div>
          <div className="text-[11px] text-faint font-mono mt-1 truncate">{project.directory}</div>
        </div>
        <Button variant="ghost" onClick={toggleArchive}>{project.archived ? <><ArchiveRestore size={14} />Unarchive</> : <><Archive size={14} />Archive</>}</Button>
        <Button variant="ghost" className="text-danger" onClick={() => { setConfirmName(''); setConfirming(true) }}><Trash2 size={14} />Delete</Button>
      </div>

      <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16" /></Field>
      <Field label="Project instructions" hint="Shared with every model and agent working on this project, so you only explain it once.">
        <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} className="min-h-32 font-mono text-[12px]" placeholder="Stack, conventions, goals, things to avoid…" />
      </Field>
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={!dirty || !name.trim()} onClick={save}>Save changes</Button>
        {saved && <span className="text-ok text-[12px]">Saved</span>}
        {error && <span role="alert" className="text-danger text-[12px]">{error}</span>}
      </div>

      <section className="space-y-2">
        <div className="flex items-center gap-2 text-[12px] text-muted font-medium">
          Files
          {path && <Button variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => setPath(path.split('/').slice(0, -1).join('/'))}>← Up</Button>}
          <span className="font-mono text-faint">/{path}</span>
        </div>
        <div className="rounded-lg border border-line divide-y divide-line">
          {files === null && <div className="p-3 text-faint">Loading…</div>}
          {files?.length === 0 && <div className="p-3 text-faint">This folder is empty.</div>}
          {files?.map((f) => (
            <button key={f.name} disabled={!f.isDir} onClick={() => setPath(path ? `${path}/${f.name}` : f.name)}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-raised/60 disabled:cursor-default cursor-pointer">
              {f.isDir ? <Folder size={14} className="text-accent" /> : <File size={14} className="text-faint" />}
              <span className="flex-1 truncate">{f.name}</span>
              {!f.isDir && <span className="text-[11px] text-faint">{formatSize(f.size)}</span>}
            </button>
          ))}
        </div>
      </section>

      <Dialog open={confirming} onClose={() => setConfirming(false)} title="Delete project"
        footer={<><Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button><Button variant="danger" disabled={confirmName !== project.name} onClick={remove}>Delete project</Button></>}>
        <p className="text-muted">This removes the project from OmniDesk. <strong className="text-fg">Files in your folder are not deleted.</strong> This cannot be undone.</p>
        <Field label={`Type "${project.name}" to confirm`}><Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /></Field>
      </Dialog>
    </div>
  )
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
