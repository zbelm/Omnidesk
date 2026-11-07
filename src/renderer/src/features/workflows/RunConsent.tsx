import { useState } from 'react'
import { AlertTriangle, Bot, Brain, GitBranch } from 'lucide-react'
import { call, errMsg } from '@/lib/api'
import { Badge, Button, Dialog } from '@/components/ui'
import type { RunPlan } from '@/store/workflows'

/** The last stop before a workflow runs: who does what, with which permission, and what leaves this machine. */
export function RunConsent({ plan, onCancel, onStarted }: { plan: RunPlan | null; onCancel: () => void; onStarted: (runId: string) => void }) {
  const [allowGit, setAllowGit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!plan) return null
  const blocked = plan.blockers.length > 0
  const needGit = plan.needsGitInit && !allowGit

  async function start() {
    if (!plan) return
    setBusy(true); setError('')
    try { onStarted((await call('workflows:startRun', { planId: plan.planId, confirmed: true, allowGitInit: allowGit })).runId) } catch (e) { setError(errMsg(e)); setBusy(false) }
  }

  return (
    <Dialog open onClose={onCancel} title={`Review before "${plan.workflowName}" runs`}
      footer={<><Button variant="ghost" onClick={onCancel}>Cancel</Button><Button variant="primary" disabled={busy || blocked || needGit} onClick={start}>Run workflow</Button></>}>
      <div className="space-y-3 text-[13px] max-h-[62vh] overflow-y-auto pr-1" data-testid="run-consent">
        <div className="flex flex-wrap gap-1.5"><Badge>{plan.mode === 'sequential' ? 'Sequential' : `Parallel · up to ${plan.maxParallel} at once`}</Badge><Badge>{plan.steps.length} steps</Badge></div>
        <div className="text-[11px] text-faint font-mono break-all">{plan.projectDir}</div>

        <ol className="space-y-2">
          {plan.steps.map((s, i) => (
            <li key={s.id} className="rounded-md border border-line p-2.5 space-y-1" data-step={s.name}>
              <div className="flex items-center gap-2">
                <span className="text-faint w-4">{i + 1}</span>
                {s.executor.includes(' ') && !/Claude|Gemini|Codex/.test(s.executor) ? <Brain size={13} className="text-muted" /> : <Bot size={13} className="text-accent" />}
                <span className="font-medium">{s.name}</span><span className="text-muted">· {s.role}</span>
                <div className="flex-1" />
                <Badge tone={s.writes ? 'warn' : 'ok'}>{s.permissionLabel}</Badge>
              </div>
              <div className="text-[12px] text-muted pl-6">{s.executor}</div>
              <div className="text-[12px] text-muted pl-6">{s.dataSent}</div>
              {s.sharedFiles.length > 0 && <div className="text-[11px] text-faint font-mono pl-6">{s.sharedFiles.map((f) => `${f.path}${f.truncated ? ' (truncated)' : ''}`).join(' · ')}</div>}
            </li>
          ))}
        </ol>

        {plan.warnings.map((w) => <p key={w} className="flex gap-2 text-warn text-[12px]"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</p>)}
        {plan.blockers.map((b) => <p key={b} role="alert" className="flex gap-2 text-danger text-[12px]"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{b}</p>)}

        {plan.needsGitInit && (
          <label className="flex items-start gap-2 rounded-md border border-line p-2.5">
            <input type="checkbox" className="mt-1" checked={allowGit} onChange={(e) => setAllowGit(e.target.checked)} />
            <span><span className="font-medium flex items-center gap-1"><GitBranch size={13} />Create a git repository in this folder</span>
              <span className="block text-[12px] text-muted">Runs <code className="font-mono">git init</code> and one baseline commit of the files that are there now. Needed so agents can work in isolated copies and you can review what they change.</span></span>
          </label>
        )}
        {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
      </div>
    </Dialog>
  )
}
