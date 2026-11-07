import { useCallback, useEffect, useState } from 'react'
import { Download, FolderInput, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useApp } from '@/store/app'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, EmptyState, Field, Input, Textarea } from '@/components/ui'
import { validateSkillName } from '@shared/skills'
import type { ChannelOutput } from '@shared/contract'

type Skill = ChannelOutput<'skills:list'>[number]
interface Draft { id?: string; name: string; description: string; body: string; scope: 'global' | 'project'; projectId: string | null; enabled: boolean; resourceNames: string[]; source?: 'user' | 'imported' }
const selectCls = 'h-8 w-full rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'
const blank = (): Draft => ({ name: '', description: '', body: '', scope: 'global', projectId: null, enabled: true, resourceNames: [] })

/** Reusable instruction packages in the familiar SKILL.md format. Local to OmniDesk; not the same thing as Claude Skills in the web app. */
export function SkillsView() {
  const { projects, activeProjectId } = useApp()
  const [skills, setSkills] = useState<Skill[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const usable = projects.filter((p) => !p.archived)

  const load = useCallback(async () => setSkills(await call('skills:list')), [])
  useEffect(() => { void load() }, [load])

  const open = (s: Skill) => { setDraft({ id: s.id, name: s.name, description: s.description, body: s.body, scope: s.scope, projectId: s.projectId, enabled: s.enabled, resourceNames: s.resourceNames, source: s.source }); setDirty(false); setError(''); setNotice('') }
  const patch = (p: Partial<Draft>) => { setDraft((d) => (d ? { ...d, ...p } : d)); setDirty(true) }
  const nameProblem = draft && draft.name ? validateSkillName(draft.name) : null

  async function save() {
    if (!draft) return
    setError(''); setNotice('')
    try {
      const s = await call('skills:save', { id: draft.id, name: draft.name, description: draft.description, body: draft.body, scope: draft.scope, projectId: draft.scope === 'project' ? draft.projectId : null, enabled: draft.enabled })
      await load(); open(s); setNotice('Saved.')
    } catch (e) { setError(errMsg(e)) }
  }
  async function toggle(s: Skill, enabled: boolean) {
    try { await call('skills:setEnabled', { id: s.id, enabled }); await load(); if (draft?.id === s.id) setDraft({ ...draft, enabled }) } catch (e) { setError(errMsg(e)) }
  }
  async function remove() {
    if (!draft?.id || !confirm(`Delete the skill "${draft.name}"? Assistants that use it stop including it.`)) return
    try { await call('skills:delete', { id: draft.id }); setDraft(null); await load() } catch (e) { setError(errMsg(e)) }
  }
  async function importFolder() {
    setError(''); setNotice('')
    const scope = draft?.scope ?? 'global'
    try {
      const r = await call('skills:import', { scope, projectId: scope === 'project' ? draft?.projectId ?? activeProjectId : null })
      if (r.skill) { await load(); open(r.skill); setNotice(`Imported "${r.skill.name}"${r.skipped.length ? `. Skipped: ${r.skipped.join(', ')}` : ''}.`) }
    } catch (e) { setError(errMsg(e)) }
  }
  async function exportSkill() {
    if (!draft?.id) return
    setError(''); setNotice('')
    try { const r = await call('skills:export', { id: draft.id }); if (r.path) setNotice(`Exported ${r.files} file(s) to ${r.path}`) } catch (e) { setError(errMsg(e)) }
  }

  return (
    <div className="h-full flex">
      <aside className="w-[290px] shrink-0 border-r border-line flex flex-col">
        <div className="p-3 space-y-2">
          <Button variant="primary" className="w-full" onClick={() => { setDraft({ ...blank(), projectId: null }); setDirty(true); setError(''); setNotice('') }}><Plus size={14} />New skill</Button>
          <Button className="w-full" onClick={() => void importFolder()}><FolderInput size={14} />Import a skill folder…</Button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 space-y-0.5" data-testid="skill-list">
          {skills.length === 0 && <p className="px-2 py-3 text-faint">No skills yet.</p>}
          {skills.map((s) => (
            <div key={s.id} data-skill={s.name} className={cn('rounded-md px-2.5 py-2 cursor-pointer flex items-center gap-2', draft?.id === s.id ? 'bg-raised' : 'hover:bg-raised/60')} onClick={() => open(s)}>
              <div className="min-w-0 flex-1">
                <div className={cn('font-medium truncate', !s.enabled && 'text-faint line-through')}>{s.name}</div>
                <div className="text-[11px] text-faint truncate">{s.scope === 'global' ? 'Global' : `Project: ${projects.find((p) => p.id === s.projectId)?.name ?? '?'}`}{s.source === 'imported' ? ' · imported' : ''}</div>
              </div>
              <label className="flex items-center" onClick={(e) => e.stopPropagation()} title={s.enabled ? 'Enabled' : 'Disabled'}>
                <input type="checkbox" role="switch" aria-label={`${s.name} enabled`} checked={s.enabled} onChange={(e) => void toggle(s, e.target.checked)} />
              </label>
            </div>
          ))}
        </div>
      </aside>

      <div className="flex-1 min-w-0 overflow-y-auto">
        {!draft ? (
          <EmptyState icon={<Sparkles size={20} />} title="Teach your assistants reusable know-how"
            body="A skill is a SKILL.md file: a name, a description of when to use it, and step-by-step instructions. Assign skills to assistants, or import ones you already have."
            action={<Button variant="primary" onClick={() => { setDraft(blank()); setDirty(true) }}><Plus size={14} />New skill</Button>} />
        ) : (
          <div className="max-w-3xl mx-auto p-6 space-y-4">
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-semibold flex-1">{draft.id ? draft.name : 'New skill'}</h2>
              {draft.source === 'imported' && <Badge>imported</Badge>}
              {draft.id && <Button variant="ghost" onClick={() => void exportSkill()}><Download size={14} />Export…</Button>}
              {draft.id && <Button variant="ghost" className="text-danger" onClick={() => void remove()}><Trash2 size={14} />Delete</Button>}
            </div>
            <Field label="Name" hint="Lowercase letters, digits and hyphens, e.g. code-review. This is the folder name when exported.">
              <Input aria-label="Skill name" value={draft.name} onChange={(e) => patch({ name: e.target.value })} className="font-mono" placeholder="code-review" />
            </Field>
            {nameProblem && <p role="alert" className="text-[12px] text-warn -mt-2">{nameProblem}</p>}
            <Field label="Description" hint="What it does and WHEN to use it (max 1,024 characters).">
              <Textarea aria-label="Skill description" value={draft.description} onChange={(e) => patch({ description: e.target.value })} className="min-h-16" />
            </Field>
            <Field label="Instructions (Markdown)">
              <Textarea aria-label="Skill instructions" value={draft.body} onChange={(e) => patch({ body: e.target.value })} className="min-h-64 font-mono text-[12px]" placeholder={'# Steps\n1. …'} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Available in">
                <select aria-label="Skill scope" className={selectCls} value={draft.scope} onChange={(e) => patch({ scope: e.target.value as 'global' | 'project', projectId: e.target.value === 'project' ? draft.projectId ?? activeProjectId ?? usable[0]?.id ?? null : null })}>
                  <option value="global">Everywhere (global)</option><option value="project">One project only</option>
                </select>
              </Field>
              {draft.scope === 'project' && (
                <Field label="Project">
                  <select aria-label="Skill project" className={selectCls} value={draft.projectId ?? ''} onChange={(e) => patch({ projectId: e.target.value || null })}>
                    {usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
              )}
            </div>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />Enabled (disabled skills are never sent to a model)</label>
            {draft.resourceNames.length > 0 && (
              <div className="text-[12px] text-muted"><div className="font-medium mb-1">Supporting files kept from the imported folder (exported again with the skill; not sent to models)</div>
                <ul className="font-mono text-[11px] text-faint">{draft.resourceNames.map((r) => <li key={r}>{r}</li>)}</ul></div>
            )}
            {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
            {notice && <p role="status" className="text-ok text-[12px] break-all">{notice}</p>}
            <div className="flex gap-2"><Button variant="primary" disabled={!dirty || !draft.name || !draft.description.trim() || !!nameProblem} onClick={() => void save()}>Save skill</Button></div>
          </div>
        )}
        {!draft && (error || notice) && <p role={error ? 'alert' : 'status'} className={cn('px-6 text-[12px]', error ? 'text-danger' : 'text-ok')}>{error || notice}</p>}
      </div>
    </div>
  )
}
