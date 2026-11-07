import { useEffect, useState } from 'react'
import { AlertTriangle, ShieldAlert, Send, Terminal as TerminalIcon } from 'lucide-react'
import { useApp } from '@/store/app'
import { useAgents, type AgentPlan } from '@/store/agents'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, Dialog, Field, FieldGroup, Input, Textarea } from '@/components/ui'
import { FULL_ACCESS_PHRASE, PERMISSION_LABEL, type AgentId, type AgentMode } from '@shared/agents'
import { PERMISSION_LEVELS, type PermissionLevel } from '@shared/types'

const selectCls = 'h-8 w-full rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'

const LEVEL_HELP: Record<PermissionLevel, string> = {
  'read-only': 'Reads and searches. Cannot change anything.',
  'read-write': 'Can create and edit files inside the project.',
  execute: 'Edits files and runs only the commands you approve.',
  full: 'No safety checks. Can run anything your account can.'
}

export interface Preset { agent?: AgentId; mode?: AgentMode; projectId?: string | null; resumeSessionId?: string; task?: string; permission?: PermissionLevel }

/** Step 1: describe the run. Step 2: review exactly what will happen and confirm. Nothing starts before step 2. */
export function NewSessionDialog({ open, onClose, preset, onStarted }: { open: boolean; onClose: () => void; preset?: Preset; onStarted: (id: string) => void }) {
  const { projects, activeProjectId } = useApp()
  const { detect } = useAgents()
  const [agent, setAgent] = useState<AgentId>('claude-code')
  const [mode, setMode] = useState<AgentMode>('headless')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [permission, setPermission] = useState<PermissionLevel>('read-only')
  const [task, setTask] = useState('')
  const [model, setModel] = useState('')
  const [commands, setCommands] = useState('')
  const [useInstructions, setUseInstructions] = useState(true)
  const [plan, setPlan] = useState<AgentPlan | null>(null)
  const [phrase, setPhrase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const active = projects.filter((p) => !p.archived)
  useEffect(() => {
    if (!open) return
    setPlan(null); setPhrase(''); setError(''); setBusy(false)
    setAgent(preset?.agent ?? detect.find((d) => d.installed)?.id ?? 'claude-code')
    setMode(preset?.mode ?? 'headless')
    setProjectId(preset && 'projectId' in preset ? preset.projectId ?? null : activeProjectId ?? active[0]?.id ?? null)
    setPermission(preset?.permission ?? 'read-only'); setTask(preset?.task ?? ''); setModel(''); setCommands('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const info = detect.find((d) => d.id === agent)
  const project = projects.find((p) => p.id === projectId)
  const resuming = !!preset?.resumeSessionId
  const canReview = !!info?.installed && (mode === 'interactive' || (!!projectId && task.trim().length > 0))

  async function review() {
    setBusy(true); setError('')
    try {
      const body = useInstructions && project?.instructions.trim() && mode === 'headless'
        ? `Project instructions:\n${project.instructions.trim()}\n\nTask:\n${task.trim()}` : task.trim()
      setPlan(await call('agents:prepare', {
        agent, mode, projectId: mode === 'interactive' && !projectId ? null : projectId, task: body, permission,
        model: model.trim() || undefined, approvedCommands: commands.split('\n').map((c) => c.trim()).filter(Boolean), resumeSessionId: preset?.resumeSessionId
      }))
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  async function confirm() {
    if (!plan) return
    setBusy(true); setError('')
    try {
      const r = await call('agents:start', { planId: plan.planId, confirmed: true, phrase: plan.requiresPhrase ? phrase : undefined })
      onStarted(r.sessionId); onClose()
    } catch (e) { setError(errMsg(e)); setBusy(false) }
  }

  if (plan) {
    const needPhrase = plan.requiresPhrase && phrase !== FULL_ACCESS_PHRASE
    return (
      <Dialog open={open} onClose={onClose} title={`Review before ${plan.label} runs`}
        footer={<><Button variant="ghost" onClick={() => setPlan(null)}>Back</Button>
          <Button variant={plan.permission === 'full' ? 'danger' : 'primary'} disabled={busy || needPhrase} onClick={confirm}>{plan.mode === 'interactive' ? 'Open terminal' : 'Run agent'}</Button></>}>
        <div className="space-y-3 text-[13px] max-h-[62vh] overflow-y-auto pr-1" data-testid="consent">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={plan.permission === 'full' ? 'danger' : plan.permission === 'read-only' ? 'ok' : 'warn'}>{plan.permissionLabel}</Badge>
            <Badge>{plan.mode === 'headless' ? 'Task run' : 'Terminal'}</Badge>
            {plan.model && <Badge>{plan.model}</Badge>}
          </div>
          <Section title="Where">{plan.cwd}</Section>
          <Section title="This level allows"><ul className="list-disc pl-4 space-y-0.5">{plan.capabilities.map((c) => <li key={c}>{c}</li>)}</ul></Section>
          <Section title="Data leaving this machine">{plan.disclosure}</Section>
          <Section title="Exact command"><code className="block font-mono text-[11px] break-all bg-bg border border-line rounded p-2">{plan.command}</code></Section>
          {plan.task && (
            <details className="text-muted"><summary className="cursor-pointer text-[12px]">Prompt that will be sent ({plan.taskChars.toLocaleString()} characters)</summary>
              <pre className="mt-1 font-mono text-[11px] whitespace-pre-wrap max-h-40 overflow-auto bg-bg border border-line rounded p-2">{plan.task}</pre></details>
          )}
          {plan.warnings.map((w) => (
            <p key={w} className="flex gap-2 text-warn text-[12px]"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</p>
          ))}
          {plan.requiresPhrase && (
            <Field label={`Type ${FULL_ACCESS_PHRASE} to allow this`}><Input autoFocus value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={FULL_ACCESS_PHRASE} /></Field>
          )}
          {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onClose={onClose} title={resuming ? 'Continue session' : mode === 'interactive' ? 'Open agent terminal' : 'New agent task'}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!canReview || busy} onClick={review}>Review…</Button></>}>
      <div className="space-y-3 max-h-[62vh] overflow-y-auto pr-1">
        <Field label="Agent">
          <select aria-label="Agent" className={selectCls} value={agent} disabled={resuming} onChange={(e) => setAgent(e.target.value as AgentId)}>
            {detect.map((d) => <option key={d.id} value={d.id}>{d.label}{d.installed ? ` ${d.version ?? ''}` : ' — not installed'}</option>)}
          </select>
        </Field>
        {info && !info.installed && <p role="alert" className="text-danger text-[12px]">{info.error ?? 'Not found.'} Install it or set its path in Settings → Agents.</p>}
        {!resuming && (
          <div className="flex gap-1" role="tablist" aria-label="Mode">
            {(['headless', 'interactive'] as AgentMode[]).map((m) => (
              <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                className={cn('flex-1 h-8 rounded-md border text-[13px] flex items-center justify-center gap-1.5 cursor-pointer', mode === m ? 'border-accent bg-raised' : 'border-line text-muted')}>
                {m === 'headless' ? <><Send size={13} />Task run</> : <><TerminalIcon size={13} />Terminal</>}
              </button>
            ))}
          </div>
        )}
        <Field label={mode === 'interactive' ? 'Project (optional — blank opens a neutral folder, good for signing in)' : 'Project'} hint="The agent works inside this folder.">
          <select aria-label="Project" className={selectCls} value={projectId ?? ''} disabled={resuming} onChange={(e) => setProjectId(e.target.value || null)}>
            {mode === 'interactive' && <option value="">None</option>}
            {mode === 'headless' && !projectId && <option value="">Choose a project…</option>}
            {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        {mode === 'headless' && (
          <Field label={resuming ? 'Follow-up message' : 'Task'}>
            <Textarea aria-label="Task" value={task} onChange={(e) => setTask(e.target.value)} className="min-h-28" placeholder="Describe what the agent should do…" />
          </Field>
        )}
        <FieldGroup label="Permission level">
          <div className="space-y-1">
            {PERMISSION_LEVELS.map((l) => (
              <label key={l} className={cn('flex items-start gap-2 rounded-md border px-2.5 py-1.5 cursor-pointer', permission === l ? 'border-accent bg-raised' : 'border-line')}>
                <input type="radio" name="perm" checked={permission === l} onChange={() => setPermission(l)} className="mt-1" />
                <span><span className="font-medium">{PERMISSION_LABEL[l]}</span>{l === 'full' && <ShieldAlert size={12} className="inline ml-1 text-danger" />}<span className="block text-[12px] text-muted">{LEVEL_HELP[l]}</span></span>
              </label>
            ))}
          </div>
        </FieldGroup>
        {permission === 'execute' && (
          <Field label="Approved commands (one per line)" hint="e.g. npm test · git status · npm run build:* — letters, digits, spaces and . _ : - / * only.">
            <Textarea aria-label="Approved commands" value={commands} onChange={(e) => setCommands(e.target.value)} className="min-h-16 font-mono text-[12px]" />
          </Field>
        )}
        <Field label="Model (optional)"><Input aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="Use the CLI's default" /></Field>
        {mode === 'headless' && project?.instructions.trim() && (
          <label className="flex items-center gap-2 text-[12px] text-muted"><input type="checkbox" checked={useInstructions} onChange={(e) => setUseInstructions(e.target.checked)} />Include this project's instructions in the prompt</label>
        )}
        {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
      </div>
    </Dialog>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><div className="text-[11px] uppercase tracking-wider text-faint mb-0.5">{title}</div><div>{children}</div></div>
}
