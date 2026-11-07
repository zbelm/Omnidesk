import { useCallback, useEffect, useState } from 'react'
import { Plus, Trash2, UserRound, Wand2 } from 'lucide-react'
import { useApp } from '@/store/app'
import { useChat } from '@/store/chat'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, EmptyState, Field, FieldGroup, Input, Textarea } from '@/components/ui'
import { ACCESS_LABEL, ASSISTANT_TEMPLATES, ASSISTANT_TOOLS, PROJECT_ACCESS, TOOL_LABEL, normalizeTools, permissionCap, type AssistantTool, type ProjectAccess } from '@shared/assistants'
import { PERMISSION_LABEL } from '@shared/agents'
import type { ProviderId } from '@shared/types'
import type { ChannelOutput } from '@shared/contract'

type Assistant = ChannelOutput<'assistants:list'>[number]
type Skill = ChannelOutput<'skills:list'>[number]
type Ctx = ChannelOutput<'assistants:context'>
interface Draft { id?: string; name: string; description: string; instructions: string; provider: ProviderId | null; model: string | null; allowedTools: AssistantTool[]; projectAccess: ProjectAccess; scope: 'global' | 'project'; projectId: string | null; skillIds: string[] }
const selectCls = 'h-8 w-full rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'
const blank = (): Draft => ({ name: '', description: '', instructions: '', provider: null, model: null, allowedTools: [], projectAccess: 'instructions', scope: 'global', projectId: null, skillIds: [] })

/** Reusable roles stored locally. They are not Gemini Gems or custom GPTs: those live in the official sites under Native platforms. */
export function AssistantsView() {
  const { projects, activeProjectId } = useApp()
  const providers = useChat((s) => s.providers)
  const [list, setList] = useState<Assistant[]>([])
  const [skills, setSkills] = useState<Skill[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const [models, setModels] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const usable = projects.filter((p) => !p.archived)

  const load = useCallback(async () => { setList(await call('assistants:list')); setSkills(await call('skills:list')) }, [])
  useEffect(() => { void load(); void useChat.getState().loadProviders() }, [load])

  useEffect(() => {
    if (!draft?.provider) { setModels([]); return }
    let live = true
    call('providers:models', { provider: draft.provider }).then((m) => live && setModels(m)).catch(() => live && setModels([]))
    return () => { live = false }
  }, [draft?.provider])

  async function open(a: Assistant) {
    setDraft({ id: a.id, name: a.name, description: a.description, instructions: a.instructions, provider: a.provider, model: a.model, allowedTools: a.allowedTools, projectAccess: a.projectAccess, scope: a.scope, projectId: a.projectId, skillIds: a.skillIds })
    setDirty(false); setError(''); setNotice('')
    try { setCtx(await call('assistants:context', { id: a.id, projectId: a.projectId ?? activeProjectId })) } catch { setCtx(null) }
  }
  const patch = (p: Partial<Draft>) => { setDraft((d) => (d ? { ...d, ...p } : d)); setDirty(true) }
  const toggleTool = (t: AssistantTool, on: boolean) => {
    if (!draft) return
    const next = new Set(draft.allowedTools); if (on) next.add(t); else next.delete(t)
    // dependencies in both directions: running commands needs editing needs reading
    if (!on && t === 'read-files') { next.delete('write-files'); next.delete('run-commands') }
    if (!on && t === 'write-files') next.delete('run-commands')
    patch({ allowedTools: normalizeTools([...next]) })
  }
  const selectable = skills.filter((s) => !draft || draft.scope === 'project' ? s.scope === 'global' || s.projectId === draft?.projectId : s.scope === 'global')

  async function save() {
    if (!draft) return
    setError(''); setNotice('')
    try {
      const a = await call('assistants:save', { ...draft, projectId: draft.scope === 'project' ? draft.projectId : null })
      await load(); await open(a); setNotice('Saved.')
    } catch (e) { setError(errMsg(e)) }
  }
  async function remove() {
    if (!draft?.id || !confirm(`Delete the assistant "${draft.name}"? Its skills are kept.`)) return
    try { await call('assistants:delete', { id: draft.id }); setDraft(null); setCtx(null); await load() } catch (e) { setError(errMsg(e)) }
  }

  const cap = draft ? permissionCap(draft.allowedTools) : 'read-only'

  return (
    <div className="h-full flex">
      <aside className="w-[290px] shrink-0 border-r border-line flex flex-col">
        <div className="p-3 space-y-2">
          <Button variant="primary" className="w-full" onClick={() => { setDraft({ ...blank() }); setDirty(true); setCtx(null); setError(''); setNotice('') }}><Plus size={14} />New assistant</Button>
          <select aria-label="Create from a template" className={selectCls} value="" onChange={(e) => {
            const t = ASSISTANT_TEMPLATES.find((x) => x.id === e.target.value); if (!t) return
            setDraft({ ...blank(), name: t.name, description: t.description, instructions: t.instructions, allowedTools: normalizeTools(t.tools), projectAccess: t.projectAccess }); setDirty(true); setCtx(null)
          }}>
            <option value="">Start from a template…</option>
            {ASSISTANT_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div className="flex-1 overflow-y-auto px-2 space-y-0.5" data-testid="assistant-list">
          {list.length === 0 && <p className="px-2 py-3 text-faint">No assistants yet.</p>}
          {list.map((a) => (
            <button key={a.id} data-assistant={a.name} onClick={() => void open(a)} className={cn('w-full text-left rounded-md px-2.5 py-2 cursor-pointer', draft?.id === a.id ? 'bg-raised' : 'hover:bg-raised/60')}>
              <div className="font-medium truncate">{a.name}</div>
              <div className="text-[11px] text-faint truncate">{a.scope === 'global' ? 'Global' : `Project: ${projects.find((p) => p.id === a.projectId)?.name ?? '?'}`} · {a.skillIds.length} skill(s) · max {PERMISSION_LABEL[a.permissionCap]}</div>
            </button>
          ))}
        </div>
      </aside>

      <div className="flex-1 min-w-0 overflow-y-auto">
        {!draft ? (
          <EmptyState icon={<UserRound size={20} />} title="Create reusable assistants"
            body="An assistant is a saved role: instructions, a preferred model, what it may touch, and the skills it uses. Pick one in chat or give one to a workflow step."
            action={<Button variant="primary" onClick={() => { setDraft(blank()); setDirty(true) }}><Wand2 size={14} />New assistant</Button>} />
        ) : (
          <div className="max-w-3xl mx-auto p-6 space-y-4">
            <div className="flex items-center gap-2"><h2 className="text-[16px] font-semibold flex-1">{draft.id ? draft.name : 'New assistant'}</h2>{draft.id && <Button variant="ghost" className="text-danger" onClick={() => void remove()}><Trash2 size={14} />Delete</Button>}</div>
            <Field label="Name"><Input aria-label="Assistant name" value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="Senior React Developer" /></Field>
            <Field label="Description"><Input aria-label="Assistant description" value={draft.description} onChange={(e) => patch({ description: e.target.value })} /></Field>
            <Field label="System instructions" hint="Added to every request this assistant makes.">
              <Textarea aria-label="Assistant instructions" value={draft.instructions} onChange={(e) => patch({ instructions: e.target.value })} className="min-h-40" />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Preferred provider">
                <select aria-label="Preferred provider" className={selectCls} value={draft.provider ?? ''} onChange={(e) => patch({ provider: (e.target.value || null) as ProviderId | null, model: null })}>
                  <option value="">No preference</option>{providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.configured ? '' : ' (no key)'}</option>)}
                </select>
              </Field>
              <Field label="Preferred model">
                <select aria-label="Preferred model" className={selectCls} disabled={!draft.provider} value={draft.model ?? ''} onChange={(e) => patch({ model: e.target.value || null })}>
                  <option value="">{draft.provider ? (models.length ? 'Choose a model…' : 'Loading…') : '—'}</option>{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </Field>
            </div>

            <FieldGroup label="Allowed tools" hint={`When this assistant is used by a coding agent, it can be given at most: ${PERMISSION_LABEL[cap]}. Assistants can never grant full access.`}>
              {ASSISTANT_TOOLS.map((t) => (
                <label key={t} className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={draft.allowedTools.includes(t)} onChange={(e) => toggleTool(t, e.target.checked)} />{TOOL_LABEL[t]}</label>
              ))}
            </FieldGroup>
            <FieldGroup label="Project access" hint="What OmniDesk adds from the selected project. A coding agent can still open files in its own working folder.">
              {PROJECT_ACCESS.map((a) => <label key={a} className="flex items-center gap-2 text-[13px]"><input type="radio" name="access" checked={draft.projectAccess === a} onChange={() => patch({ projectAccess: a })} />{ACCESS_LABEL[a]}</label>)}
            </FieldGroup>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Available in">
                <select aria-label="Assistant scope" className={selectCls} value={draft.scope} onChange={(e) => patch({ scope: e.target.value as 'global' | 'project', projectId: e.target.value === 'project' ? draft.projectId ?? activeProjectId ?? usable[0]?.id ?? null : null, skillIds: [] })}>
                  <option value="global">Everywhere (global)</option><option value="project">One project only</option>
                </select>
              </Field>
              {draft.scope === 'project' && (
                <Field label="Project"><select aria-label="Assistant project" className={selectCls} value={draft.projectId ?? ''} onChange={(e) => patch({ projectId: e.target.value || null, skillIds: [] })}>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              )}
            </div>

            <FieldGroup label="Skills" hint="Enabled skills are added to this assistant's prompt. Disabled ones are skipped.">
              <div className="rounded-md border border-line divide-y divide-line">
                {selectable.length === 0 && <p className="p-3 text-faint text-[12px]">No skills available. Create or import some in the Skills screen.</p>}
                {selectable.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                    <input type="checkbox" checked={draft.skillIds.includes(s.id)} onChange={(e) => patch({ skillIds: e.target.checked ? [...draft.skillIds, s.id] : draft.skillIds.filter((x) => x !== s.id) })} />
                    <span className="font-medium">{s.name}</span><span className="text-faint text-[12px] truncate flex-1">{s.description}</span>
                    {!s.enabled && <Badge tone="warn">disabled</Badge>}{s.scope === 'project' && <Badge>project</Badge>}
                  </label>
                ))}
              </div>
            </FieldGroup>

            {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
            {notice && <p role="status" className="text-ok text-[12px]">{notice}</p>}
            <Button variant="primary" disabled={!dirty || !draft.name.trim()} onClick={() => void save()}>Save assistant</Button>

            {ctx && !dirty && (
              <details className="rounded-lg border border-line p-3" data-testid="context-preview">
                <summary className="cursor-pointer text-[12px] font-medium">What this assistant adds to a request</summary>
                <div className="mt-2 space-y-2 text-[12px]">
                  <div className="flex flex-wrap gap-1.5">
                    <Badge tone={ctx.includeProjectInstructions ? 'ok' : 'neutral'}>{ctx.includeProjectInstructions ? 'project instructions: yes' : 'project instructions: no'}</Badge>
                    <Badge tone={ctx.includeProjectFiles ? 'ok' : 'neutral'}>{ctx.includeProjectFiles ? 'shared files: yes' : 'shared files: no'}</Badge>
                    {ctx.skills.map((s) => <Badge key={s.id} tone="ok">skill: {s.name}</Badge>)}
                    {ctx.skipped.map((s) => <Badge key={s.name} tone="warn">skipped: {s.name} ({s.reason})</Badge>)}
                  </div>
                  <pre className="font-mono text-[11px] whitespace-pre-wrap max-h-64 overflow-auto bg-bg border border-line rounded p-2">{ctx.system}</pre>
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
