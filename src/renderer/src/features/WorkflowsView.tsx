import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Bot, ExternalLink, Eye, Pause, Play, Plus, RotateCw, Square, Trash2, Workflow as WorkflowIcon, Info, XCircle } from 'lucide-react'
import { useApp } from '@/store/app'
import { useChat } from '@/store/chat'
import { useAgents } from '@/store/agents'
import { blankStep, chain, useWorkflows, type RunDetail, type RunPlan, type RunStepView } from '@/store/workflows'
import { call } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Markdown } from '@/components/Markdown'
import { Badge, Button, EmptyState, IconButton, Input } from '@/components/ui'
import { Graph, StatusGlyph, type GraphNode } from './workflows/Graph'
import { StepEditor } from './workflows/StepEditor'
import { RunConsent } from './workflows/RunConsent'
import { ReviewDialog } from './workflows/ReviewDialog'
import { stepCanWrite, validateWorkflow, type RunStatus, type StepDef, type WorkflowDef } from '@shared/workflows'

const AGENT_LABEL = { 'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI', codex: 'Codex' } as const
const RUN_TONE: Record<RunStatus, 'ok' | 'warn' | 'danger' | 'neutral'> = { running: 'neutral', paused: 'warn', review: 'warn', completed: 'ok', failed: 'danger', cancelled: 'warn' }
const RUN_LABEL: Record<RunStatus, string> = { running: 'Running', paused: 'Paused', review: 'Needs your review', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }
const selectCls = 'h-8 rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'

const executorOf = (s: Pick<StepDef, 'kind' | 'provider' | 'model' | 'agent'>) => (s.kind === 'api' ? `${s.provider ?? '?'} ${s.model ?? '(choose model)'}` : AGENT_LABEL[s.agent ?? 'claude-code'])

export function WorkflowsView() {
  const w = useWorkflows()
  const { projects, activeProjectId } = useApp()
  const chat = useChat()
  const [plan, setPlan] = useState<RunPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const usable = projects.filter((p) => !p.archived)

  useEffect(() => { void w.loadList(); void w.loadRuns(); void chat.loadProviders() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function prepare(workflowId: string) {
    setBusy(true)
    try { setPlan(await call('workflows:prepareRun', { workflowId })) } catch (e) { w.setError(e) } finally { setBusy(false) }
  }
  async function runDraft() {
    const saved = await w.save()
    if (saved) await prepare(saved.id)
  }

  return (
    <div className="h-full flex">
      <aside className="w-[270px] shrink-0 border-r border-line flex flex-col">
        <div className="p-3"><Button variant="primary" className="w-full" disabled={usable.length === 0} onClick={() => w.startDraft(activeProjectId && usable.some((p) => p.id === activeProjectId) ? activeProjectId : usable[0].id)}><Plus size={14} />New workflow</Button></div>
        <div className="flex-1 overflow-y-auto px-2 space-y-4">
          <section>
            <h3 className="px-2 pb-1 text-[11px] uppercase tracking-wider text-faint">Workflows</h3>
            {w.list.length === 0 && <p className="px-2 text-faint">None yet.</p>}
            {w.list.map((x) => (
              <div key={x.id} data-workflow={x.name} className={cn('group rounded-md px-2.5 py-1.5 cursor-pointer flex items-center gap-1', w.draft?.id === x.id ? 'bg-raised' : 'hover:bg-raised/60')} onClick={() => void w.openWorkflow(x.id)}>
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{x.name}</div><div className="text-[11px] text-faint">{x.mode} · {x.stepCount} steps · {projects.find((p) => p.id === x.projectId)?.name ?? '—'}</div></div>
                <IconButton label={`Delete ${x.name}`} className="size-6 hidden group-hover:inline-flex" onClick={(e) => { e.stopPropagation(); if (confirm(`Delete workflow "${x.name}"? Past runs are kept.`)) void w.remove(x.id) }}><Trash2 size={12} /></IconButton>
              </div>
            ))}
          </section>
          <section>
            <h3 className="px-2 pb-1 text-[11px] uppercase tracking-wider text-faint">Runs</h3>
            {w.runs.length === 0 && <p className="px-2 text-faint">No runs yet.</p>}
            {w.runs.map((r) => (
              <button key={r.id} data-run={r.workflowName} onClick={() => void w.openRun(r.id)} className={cn('w-full text-left rounded-md px-2.5 py-1.5 cursor-pointer', w.run?.run.id === r.id ? 'bg-raised' : 'hover:bg-raised/60')}>
                <div className="flex items-center gap-2"><span className="truncate font-medium flex-1">{r.workflowName}</span><Badge tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Badge></div>
                <div className="text-[11px] text-faint">{new Date(r.startedAt).toLocaleString()}</div>
              </button>
            ))}
          </section>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        {w.error && <div role="alert" className="px-4 py-2 text-[12px] text-danger bg-danger/10 border-b border-line flex gap-2"><span className="flex-1">{w.error}</span><button className="underline cursor-pointer" onClick={w.clearError}>Dismiss</button></div>}
        {w.draft ? <Editor onRun={() => void runDraft()} busy={busy} />
          : w.run ? <RunPane detail={w.run} onRunAgain={() => w.run?.run.workflowId && void prepare(w.run.run.workflowId)} />
          : usable.length === 0 ? <EmptyState icon={<WorkflowIcon size={20} />} title="Create a project first" body="Workflows run on a project folder, so you need at least one project." />
          : <EmptyState icon={<WorkflowIcon size={20} />} title="Orchestrate several AI models on one project"
              body="Chain research, planning, implementation and review across different models and coding agents. Agents that edit files work in isolated copies, and you approve every change."
              action={<Button variant="primary" onClick={() => w.startDraft(activeProjectId && usable.some((p) => p.id === activeProjectId) ? activeProjectId : usable[0].id)}><Plus size={14} />New workflow</Button>} />}
      </div>

      <RunConsent key={plan?.planId} plan={plan} onCancel={() => setPlan(null)} onStarted={async (id) => { setPlan(null); await w.loadRuns(); await w.openRun(id) }} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------- editor
function Editor({ onRun, busy }: { onRun: () => void; busy: boolean }) {
  const { draft, dirty, setDraft, save, selectedStepId, selectStep } = useWorkflows()
  const { projects } = useApp()
  const providers = useChat((s) => s.providers)
  const d = draft as WorkflowDef
  const errors = useMemo(() => validateWorkflow(d), [d])
  const selected = d.steps.find((s) => s.id === selectedStepId) ?? null
  const set = (patch: Partial<WorkflowDef>) => setDraft({ ...d, ...patch })

  const nodes: GraphNode[] = d.steps.map((s) => ({ id: s.id, name: s.name, role: s.role, kind: s.kind, executor: executorOf(s), dependsOn: s.dependsOn, writes: stepCanWrite(s) }))

  function addStep() {
    const first = d.steps.length === 0
    const s = blankStep({ name: first ? 'Research' : `Step ${d.steps.length + 1}`, role: first ? 'Researcher' : 'Custom' })
    const steps = [...d.steps, s]
    setDraft({ ...d, steps: d.mode === 'sequential' ? chain(steps) : steps })
    selectStep(s.id)
  }
  function updateStep(s: StepDef) { setDraft({ ...d, steps: d.steps.map((x) => (x.id === s.id ? s : x)) }) }
  function removeStep(id: string) {
    const steps = d.steps.filter((s) => s.id !== id).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((x) => x !== id) }))
    setDraft({ ...d, steps: d.mode === 'sequential' ? chain(steps) : steps }); selectStep(null)
  }
  function move(id: string, dir: -1 | 1) {
    const i = d.steps.findIndex((s) => s.id === id); const j = i + dir
    if (i < 0 || j < 0 || j >= d.steps.length) return
    const steps = [...d.steps]; [steps[i], steps[j]] = [steps[j], steps[i]]
    setDraft({ ...d, steps: chain(steps) })
  }
  function setMode(mode: WorkflowDef['mode']) { set({ mode, steps: mode === 'sequential' ? chain(d.steps) : d.steps }) }

  return (
    <>
      <div className="shrink-0 border-b border-line px-4 py-2.5 flex items-center gap-2 flex-wrap">
        <Input aria-label="Workflow name" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Name this workflow" className="max-w-[260px] font-medium" />
        <select aria-label="Project" className={cn(selectCls, 'max-w-[200px]')} value={d.projectId} onChange={(e) => set({ projectId: e.target.value })}>
          {projects.filter((p) => !p.archived || p.id === d.projectId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div className="flex rounded-md border border-line overflow-hidden" role="group" aria-label="Mode">
          {(['sequential', 'parallel'] as const).map((m) => <button key={m} aria-pressed={d.mode === m} onClick={() => setMode(m)} className={cn('px-3 h-8 text-[13px] cursor-pointer', d.mode === m ? 'bg-raised text-fg' : 'text-muted hover:text-fg')}>{m === 'sequential' ? 'Sequential' : 'Parallel'}</button>)}
        </div>
        {d.mode === 'parallel' && <label className="flex items-center gap-1.5 text-[12px] text-muted">At once<input aria-label="Parallel limit" type="number" min={1} max={5} value={d.maxParallel} onChange={(e) => set({ maxParallel: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })} className="w-14 h-8 rounded-md bg-bg border border-line px-2 text-fg" /></label>}
        <div className="flex-1" />
        <Button disabled={!dirty || errors.length > 0} onClick={() => void save()}>Save</Button>
        <Button variant="primary" disabled={busy || errors.length > 0 || d.steps.length === 0} onClick={onRun}><Play size={14} />Run…</Button>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 overflow-auto p-4 space-y-3">
          <div className="flex items-center gap-2"><h2 className="text-[13px] font-semibold flex-1">Steps</h2><Button onClick={addStep}><Plus size={14} />Add step</Button></div>
          <p className="text-[12px] text-muted">{d.mode === 'sequential' ? 'Steps run one after another; each receives the previous step\'s output.' : 'Steps run as soon as everything they wait for is done, several at a time. Choose what each one waits for.'}</p>
          <Graph nodes={nodes} selectedId={selectedStepId} onSelect={selectStep} emptyHint="Add your first step — for example a researcher, then an implementer, then a reviewer." />
          {errors.length > 0 && d.steps.length > 0 && <ul className="text-[12px] text-warn space-y-0.5" aria-label="Problems to fix">{errors.map((e) => <li key={e} className="flex gap-1.5"><AlertTriangle size={12} className="mt-0.5 shrink-0" />{e}</li>)}</ul>}
        </div>
        <aside className="w-[380px] shrink-0 border-l border-line overflow-y-auto p-4">
          {selected
            ? <StepEditor key={selected.id} step={selected} others={d.steps.filter((s) => s.id !== selected.id)} prevName={d.steps[d.steps.findIndex((s) => s.id === selected.id) - 1]?.name} mode={d.mode} providers={providers}
                index={d.steps.findIndex((s) => s.id === selected.id)} count={d.steps.length} projectId={d.projectId} onChange={updateStep} onRemove={() => removeStep(selected.id)} onMove={(dir) => move(selected.id, dir)} />
            : <p className="text-faint text-[12px]">Select a step to edit it.</p>}
        </aside>
      </div>
    </>
  )
}

// ---------------------------------------------------------------------------------------------- run
function RunPane({ detail, onRunAgain }: { detail: RunDetail; onRunAgain: () => void }) {
  const { run, steps, events } = detail
  const { selectedStepId, selectStep, openRun, loadRuns, setError } = useWorkflows()
  const [review, setReview] = useState<string | null>(null)
  const active = run.status === 'running' || run.status === 'paused'
  const selected = steps.find((s) => s.stepId === selectedStepId) ?? steps.find((s) => s.status === 'review') ?? steps[0] ?? null
  const act = async (fn: () => Promise<unknown>) => { try { await fn() } catch (e) { setError(e) } }

  const nodes: GraphNode[] = steps.map((s) => ({
    id: s.stepId, name: s.name, role: s.role, kind: s.kind, executor: executorOf(s), dependsOn: s.dependsOn, status: s.status,
    note: s.status === 'review' && s.review ? `${s.review.pending} file(s) to review` : s.status === 'running' && s.attempt > 1 ? `Attempt ${s.attempt}` : undefined
  }))
  const reviewNeeded = steps.filter((s) => s.status === 'review')

  return (
    <>
      <div className="shrink-0 border-b border-line px-4 py-2.5 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><h2 className="font-semibold truncate">{run.workflowName}</h2><Badge tone={RUN_TONE[run.status]}>{RUN_LABEL[run.status]}</Badge><Badge>{run.mode}</Badge></div>
          <div className="text-[11px] text-faint font-mono truncate">{run.projectDir}</div>
        </div>
        {run.status === 'running' && <Button onClick={() => void act(() => call('runs:pause', { runId: run.id }))}><Pause size={13} />Pause</Button>}
        {run.status === 'paused' && <Button variant="primary" onClick={() => void act(() => call('runs:resume', { runId: run.id }))}><Play size={13} />Resume</Button>}
        {(active || run.status === 'review') && <Button onClick={() => { if (confirm('Cancel this run? Running steps are stopped and later steps are skipped.')) void act(() => call('runs:cancel', { runId: run.id })) }}><Square size={13} />Cancel run</Button>}
        {!active && run.workflowId && <Button onClick={onRunAgain}><RotateCw size={13} />Run again</Button>}
        {!active && <IconButton label="Delete run" onClick={() => { if (confirm('Delete this run and its history? Changes already applied to your project stay.')) void act(async () => { await call('runs:delete', { runId: run.id }); await openRun(null); await loadRuns() }) }}><Trash2 size={15} /></IconButton>}
      </div>

      {reviewNeeded.length > 0 && (
        <div role="status" data-testid="review-banner" className="shrink-0 px-4 py-2 bg-warn/10 border-b border-line flex items-center gap-3 text-[12px]">
          <Eye size={14} className="text-warn shrink-0" />
          <span className="flex-1">{reviewNeeded.map((s) => `“${s.name}” changed ${s.review?.total ?? 0} file(s)`).join(' · ')}. Nothing has reached your project yet; the next steps wait for your decision.</span>
          <Button variant="primary" onClick={() => setReview(reviewNeeded[0].id)}>Review changes</Button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 flex">
          <div className="flex-1 min-w-0 overflow-auto p-4"><Graph nodes={nodes} selectedId={selected?.stepId ?? null} onSelect={selectStep} /></div>
          <aside className="w-[400px] shrink-0 border-l border-line overflow-y-auto p-4">
            {selected ? <StepPanel step={selected} onReview={() => setReview(selected.id)} onRetry={() => void act(() => call('runs:retryStep', { stepId: selected.id }))} /> : <p className="text-faint">No steps.</p>}
          </aside>
        </div>
        <Timeline events={events} />
      </div>
      {review && <ReviewDialog stepId={review} onClose={() => setReview(null)} onChanged={() => void openRun(run.id)} />}
    </>
  )
}

function StepPanel({ step, onReview, onRetry }: { step: RunStepView; onReview: () => void; onRetry: () => void }) {
  const { go } = useApp()
  const retryable = ['failed', 'cancelled', 'skipped', 'rejected'].includes(step.status)
  return (
    <div className="space-y-3" data-testid="step-panel" data-step={step.name}>
      <div className="flex items-center gap-2"><StatusGlyph status={step.status} size={16} /><h3 className="font-semibold flex-1 truncate">{step.name}</h3><Badge>{step.status}</Badge></div>
      <div className="text-[12px] text-muted">{step.role} · {executorOf(step)}{step.attempt > 1 ? ` · attempt ${step.attempt}` : ''}</div>
      {(step.costUsd != null || step.outputTokens != null) && <div className="text-[11px] text-faint">{step.costUsd != null ? `$${step.costUsd.toFixed(2)} · ` : ''}{step.inputTokens ?? 0} in / {step.outputTokens ?? 0} out</div>}
      {step.error && <p role="alert" className="flex gap-2 text-danger text-[12px] whitespace-pre-wrap"><XCircle size={14} className="shrink-0 mt-0.5" />{step.error}</p>}
      {step.status === 'review' && step.review && (
        <div className="rounded-md border border-warn/50 bg-warn/5 p-2.5 text-[12px] space-y-2">
          <p>{step.review.pending} of {step.review.total} changed file(s) are waiting for your decision.</p>
          <Button variant="primary" onClick={onReview}><Eye size={13} />Review changes</Button>
        </div>
      )}
      {step.review && step.status !== 'review' && <p className="text-[12px] text-muted">Changes: {step.review.approved} applied, {step.review.rejected} rejected.</p>}
      <div className="flex gap-2 flex-wrap">
        {retryable && <Button onClick={onRetry}><RotateCw size={13} />Retry{step.status === 'skipped' ? ' from here' : ''}</Button>}
        {step.sessionId && <Button onClick={() => { useAgents.getState().setIntent(null); void useAgents.getState().open(step.sessionId); go('agents') }}><ExternalLink size={13} />Agent transcript</Button>}
      </div>
      <details>
        <summary className="cursor-pointer text-[12px] text-muted">Instructions</summary>
        <p className="mt-1 whitespace-pre-wrap text-[12px]">{step.instructions}</p>
      </details>
      {step.prompt && (
        <details data-testid="step-prompt">
          <summary className="cursor-pointer text-[12px] text-muted">Exact prompt sent to this step ({step.prompt.length.toLocaleString()} characters)</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] font-mono max-h-72 overflow-auto bg-bg border border-line rounded p-2">{step.prompt}</pre>
        </details>
      )}
      {step.output && step.status === 'completed' && <SaveOutputButton step={step} />}
      <div>
        <div className="text-[11px] uppercase tracking-wider text-faint mb-1">Output</div>
        {step.output ? <div data-testid="step-output" className="text-[13px]"><Markdown>{step.output}</Markdown></div> : <p className="text-faint text-[12px] flex items-center gap-1"><Info size={12} />{step.status === 'running' ? 'Waiting for output…' : 'No output.'}</p>}
      </div>
    </div>
  )
}

function SaveOutputButton({ step }: { step: RunStepView }) {
  const { run } = useWorkflows()
  const [msg, setMsg] = useState('')
  const projectId = run?.run.projectId
  if (!projectId) return null
  return (
    <div className="flex items-center gap-2">
      <Button onClick={async () => { try { const r = await call('artifacts:fromText', { projectId, name: `${step.name} output`, content: step.output }); setMsg(`Saved as ${r.path}`) } catch (e) { setMsg(e instanceof Error ? e.message : String(e)) } }}>Save output as artifact</Button>
      {msg && <span role="status" className="text-[11px] text-ok break-all">{msg}</span>}
    </div>
  )
}

function Timeline({ events }: { events: RunDetail['events'] }) {
  return (
    <div className="shrink-0 h-[190px] border-t border-line flex flex-col">
      <div className="px-4 py-1.5 text-[11px] uppercase tracking-wider text-faint border-b border-line">Activity</div>
      <div className="flex-1 overflow-y-auto px-4 py-1 font-mono text-[12px]" data-testid="timeline">
        {[...events].reverse().map((e) => (
          <div key={e.id} className={cn('flex gap-2 py-0.5', e.level === 'error' ? 'text-danger' : e.level === 'warn' ? 'text-warn' : 'text-muted')}>
            <span className="text-faint shrink-0">{new Date(e.at).toLocaleTimeString()}</span>
            {e.stepName && <span className="text-accent shrink-0 inline-flex items-center gap-1"><Bot size={10} />{e.stepName}</span>}
            <span className="min-w-0 break-words">{e.message}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
