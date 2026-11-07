import { useEffect, useState } from 'react'
import { Trash2, ArrowUp, ArrowDown } from 'lucide-react'
import { call } from '@/lib/api'
import { Button, Field, FieldGroup, Input, Textarea } from '@/components/ui'
import { PERMISSION_LABEL, type AgentId } from '@shared/agents'
import { ROLE_PRESETS, type StepDef, type WorkflowMode } from '@shared/workflows'
import { permissionRank } from '@shared/assistants'
import type { PermissionLevel, ProviderId } from '@shared/types'
import type { ProviderStatus } from '@/store/chat'

const selectCls = 'h-8 w-full rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'
const AGENTS: { id: AgentId; label: string }[] = [{ id: 'claude-code', label: 'Claude Code' }, { id: 'gemini-cli', label: 'Gemini CLI' }, { id: 'codex', label: 'Codex' }]
const LEVELS: PermissionLevel[] = ['read-only', 'read-write', 'execute']

/** Edits one step. Every change goes straight back to the draft; saving and validation happen at workflow level. */
export function StepEditor({ step, others, prevName, mode, providers, index, count, projectId, onChange, onRemove, onMove }: {
  step: StepDef; others: StepDef[]; prevName?: string; mode: WorkflowMode; providers: ProviderStatus[]; index: number; count: number; projectId: string
  onChange: (s: StepDef) => void; onRemove: () => void; onMove: (dir: -1 | 1) => void
}) {
  const [models, setModels] = useState<{ id: string; name: string }[]>([])
  const [modelErr, setModelErr] = useState('')
  const [assistants, setAssistants] = useState<{ id: string; name: string; provider: ProviderId | null; model: string | null; permissionCap: PermissionLevel }[]>([])
  const set = (patch: Partial<StepDef>) => onChange({ ...step, ...patch })
  useEffect(() => { void call('assistants:list', { projectId }).then(setAssistants).catch(() => setAssistants([])) }, [projectId])
  const assistant = assistants.find((a) => a.id === step.assistantId) ?? null
  const cap: PermissionLevel = assistant?.permissionCap ?? 'execute'

  /** Picking an assistant limits what the step may do, and fills in its preferred model for API steps. */
  function setAssistant(id: string) {
    const a = assistants.find((x) => x.id === id) ?? null
    if (!a) return set({ assistantId: null })
    const clamp = permissionRank(step.permission) > permissionRank(a.permissionCap) ? a.permissionCap : step.permission
    set({ assistantId: a.id, permission: step.kind === 'agent' ? clamp : step.permission, ...(step.kind === 'api' && !step.model && a.provider && a.model ? { provider: a.provider, model: a.model } : {}) })
  }

  useEffect(() => {
    if (step.kind !== 'api' || !step.provider) { setModels([]); return }
    let live = true
    setModelErr('')
    call('providers:models', { provider: step.provider }).then((m) => live && setModels(m)).catch((e: Error) => live && (setModels([]), setModelErr(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))))
    return () => { live = false }
  }, [step.kind, step.provider])

  function setRole(role: string) {
    const preset = ROLE_PRESETS.find((r) => r.id === role)
    set({ role, ...(preset && step.kind === 'agent' && role !== 'Custom' ? { permission: preset.permission } : {}) })
  }
  function setKind(kind: 'api' | 'agent') {
    if (kind === 'api') set({ kind, agent: null, provider: step.provider ?? providers.find((p) => p.configured)?.id ?? 'anthropic', permission: 'read-only', approvedCommands: [] })
    else set({ kind, provider: null, model: null, agent: step.agent ?? 'claude-code' })
  }

  return (
    <div className="space-y-3" data-testid="step-editor">
      <div className="flex items-center gap-1">
        <h3 className="text-[13px] font-semibold flex-1">Step {index + 1}</h3>
        {mode === 'sequential' && <>
          <Button variant="ghost" className="h-7 px-2" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move step up"><ArrowUp size={13} /></Button>
          <Button variant="ghost" className="h-7 px-2" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move step down"><ArrowDown size={13} /></Button>
        </>}
        <Button variant="ghost" className="h-7 px-2 text-danger" onClick={onRemove} aria-label="Remove step"><Trash2 size={13} /></Button>
      </div>

      <Field label="Name"><Input aria-label="Step name" value={step.name} onChange={(e) => set({ name: e.target.value })} placeholder="Research the restaurant" /></Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Role">
          <select aria-label="Role" className={selectCls} value={ROLE_PRESETS.some((r) => r.id === step.role) ? step.role : 'Custom'} onChange={(e) => setRole(e.target.value)}>
            {ROLE_PRESETS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </Field>
        <Field label="Runs on">
          <select aria-label="Executor type" className={selectCls} value={step.kind} onChange={(e) => setKind(e.target.value as 'api' | 'agent')}>
            <option value="agent">Coding agent (works on files)</option>
            <option value="api">AI model via API (text only)</option>
          </select>
        </Field>
      </div>

      <Field label="Assistant (optional)" hint={assistant ? `Adds its instructions and skills. Limits this step to: ${PERMISSION_LABEL[assistant.permissionCap]}.` : 'A saved role with instructions and skills.'}>
        <select aria-label="Assistant" className={selectCls} value={step.assistantId ?? ''} onChange={(e) => setAssistant(e.target.value)}>
          <option value="">No assistant</option>
          {assistants.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>

      {step.kind === 'api' ? (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Provider">
            <select aria-label="Provider" className={selectCls} value={step.provider ?? ''} onChange={(e) => set({ provider: e.target.value as ProviderId, model: null })}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.configured ? '' : ' (no key)'}</option>)}
            </select>
          </Field>
          <Field label="Model">
            <select aria-label="Model" className={selectCls} value={step.model ?? ''} onChange={(e) => set({ model: e.target.value })}>
              <option value="">{modelErr ? 'Models unavailable' : models.length ? 'Choose a model…' : 'Loading…'}</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          {modelErr && <p role="alert" className="col-span-2 text-danger text-[12px]">{modelErr}</p>}
        </div>
      ) : (
        <>
          <Field label="Agent">
            <select aria-label="Agent" className={selectCls} value={step.agent ?? ''} onChange={(e) => set({ agent: e.target.value as AgentId })}>
              {AGENTS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </Field>
          <Field label="Permission" hint={step.permission === 'read-only' ? 'Works directly in your project but cannot change it.' : 'Works in an isolated copy; you approve each file before it reaches your project.'}>
            <select aria-label="Permission" className={selectCls} value={step.permission} onChange={(e) => set({ permission: e.target.value as PermissionLevel })}>
              {LEVELS.map((l) => <option key={l} value={l} disabled={permissionRank(l) > permissionRank(cap)}>{PERMISSION_LABEL[l]}{permissionRank(l) > permissionRank(cap) ? ' (not allowed by the assistant)' : ''}</option>)}
            </select>
          </Field>
          {step.permission === 'execute' && (
            <Field label="Approved commands (one per line)" hint="e.g. npm test · npm run build:* — letters, digits, spaces and . _ : - / * only.">
              <Textarea aria-label="Approved commands" className="min-h-16 font-mono text-[12px]" value={step.approvedCommands.join('\n')} onChange={(e) => set({ approvedCommands: e.target.value.split('\n').map((c) => c.trim()).filter(Boolean) })} />
            </Field>
          )}
        </>
      )}

      <Field label="Instructions" hint="What this step should do. Outputs of the steps it depends on are added automatically.">
        <Textarea aria-label="Instructions" className="min-h-28" value={step.instructions} onChange={(e) => set({ instructions: e.target.value })} />
      </Field>

      {mode === 'parallel' && others.length > 0 && (
        <FieldGroup label="Waits for">
          <div className="space-y-1">
            {others.map((o) => (
              <label key={o.id} className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={step.dependsOn.includes(o.id)} onChange={(e) => set({ dependsOn: e.target.checked ? [...step.dependsOn, o.id] : step.dependsOn.filter((d) => d !== o.id) })} />
                {o.name || 'Untitled step'}
              </label>
            ))}
            <p className="text-[11px] text-faint">Steps with nothing to wait for start immediately (up to the parallel limit).</p>
          </div>
        </FieldGroup>
      )}
      {mode === 'sequential' && index > 0 && <p className="text-[12px] text-faint">Runs after "{prevName || 'the step before it'}" and receives its output.</p>}

      <Field label="Share files (one per line)" hint="Paths inside the project. API steps receive their text; agents are told which files matter.">
        <Textarea aria-label="Shared files" className="min-h-14 font-mono text-[12px]" value={step.sharedFiles.join('\n')} onChange={(e) => set({ sharedFiles: e.target.value.split('\n').map((c) => c.trim()).filter(Boolean) })} />
      </Field>
    </div>
  )
}
