import { useEffect, useState } from 'react'
import { Bot, CheckCircle2, CircleDashed, Loader2, Plus, Square, Terminal as TerminalIcon, Trash2, XCircle, MinusCircle, MessageSquarePlus } from 'lucide-react'
import { useAgents, type AgentSession } from '@/store/agents'
import { cn } from '@/lib/cn'
import { Badge, Button, EmptyState, IconButton } from '@/components/ui'
import { Transcript } from './agents/Transcript'
import { TerminalView } from './agents/TerminalView'
import { NewSessionDialog, type Preset } from './agents/NewSession'
import { PERMISSION_LABEL } from '@shared/agents'

const AGENT_LABEL = { 'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI', codex: 'Codex' } as const

export function StatusIcon({ status }: { status: AgentSession['status'] }) {
  if (status === 'running') return <Loader2 size={14} className="animate-spin text-accent" aria-label="running" />
  if (status === 'completed') return <CheckCircle2 size={14} className="text-ok" aria-label="completed" />
  if (status === 'cancelled') return <MinusCircle size={14} className="text-warn" aria-label="cancelled" />
  return <XCircle size={14} className="text-danger" aria-label="failed" />
}

export function AgentsView() {
  const a = useAgents()
  const [dialog, setDialog] = useState<Preset | null>(null)
  const installed = a.detect.filter((d) => d.installed).length

  useEffect(() => { void a.loadDetect(); void a.loadSessions() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (a.intent) { setDialog({ agent: a.intent.agent, mode: 'interactive', projectId: null }); a.setIntent(null) } }, [a.intent]) // eslint-disable-line react-hooks/exhaustive-deps

  const active = a.active

  return (
    <div className="h-full flex">
      <div className="w-[270px] shrink-0 border-r border-line flex flex-col">
        <div className="p-3 space-y-2">
          <Button variant="primary" className="w-full" onClick={() => setDialog({ mode: 'headless' })}><Plus size={14} />New agent task</Button>
          <Button className="w-full" onClick={() => setDialog({ mode: 'interactive' })}><TerminalIcon size={14} />Open terminal</Button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 space-y-0.5">
          {a.sessions.length === 0 && <p className="px-2 py-3 text-faint">No sessions yet.</p>}
          {a.sessions.map((s) => (
            <button key={s.id} onClick={() => void a.open(s.id)} data-session={s.id}
              className={cn('w-full text-left rounded-md px-2.5 py-2 cursor-pointer', s.id === a.activeId ? 'bg-raised' : 'hover:bg-raised/60')}>
              <div className="flex items-center gap-2"><StatusIcon status={s.status} /><span className="font-medium truncate">{AGENT_LABEL[s.agent]}</span>
                {s.mode === 'interactive' && <TerminalIcon size={11} className="text-faint" />}</div>
              <div className="text-[12px] text-muted truncate">{s.task || 'Terminal session'}</div>
              <div className="text-[11px] text-faint truncate">{s.projectName ?? 'no project'} · {PERMISSION_LABEL[s.permission]}</div>
            </button>
          ))}
        </div>
        <div className="p-3 border-t border-line text-[11px] text-faint">
          {a.detect.length > 0 && `${installed} of ${a.detect.length} agents found.`}
        </div>
      </div>

      <div className="flex-1 min-w-0 flex flex-col">
        {!active ? (
          installed === 0 && a.detect.length > 0 ? (
            <EmptyState icon={<Bot size={20} />} title="No coding agents found" body="Install Claude Code, Gemini CLI or Codex, or point OmniDesk at an executable in Settings → Agents."
              action={<Button onClick={() => void a.loadDetect(true)}>Check again</Button>} />
          ) : (
            <EmptyState icon={<Bot size={20} />} title="Run a coding agent on a project"
              body="Agents work on real files inside a project folder, with a permission level you choose and approve before anything runs."
              action={<Button variant="primary" onClick={() => setDialog({ mode: 'headless' })}><Plus size={14} />New agent task</Button>} />
          )
        ) : <SessionPane session={active} onFollowUp={() => setDialog({ agent: active.agent, mode: 'headless', projectId: active.projectId, resumeSessionId: active.id, permission: active.permission })} />}
        {a.error && <div role="alert" className="px-4 py-2 text-[12px] text-danger border-t border-line">{a.error}</div>}
      </div>

      <NewSessionDialog open={!!dialog} preset={dialog ?? undefined} onClose={() => setDialog(null)}
        onStarted={async (id) => { await a.loadSessions(); await a.open(id) }} />
    </div>
  )
}

function SessionPane({ session, onFollowUp }: { session: AgentSession; onFollowUp: () => void }) {
  const a = useAgents()
  const label = AGENT_LABEL[session.agent]
  const det = a.detect.find((d) => d.id === session.agent)
  const interactive = session.mode === 'interactive'
  return (
    <>
      <div className="shrink-0 border-b border-line px-4 py-2.5 flex items-center gap-3">
        <StatusIcon status={session.status} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 font-medium">{label}<Badge>{PERMISSION_LABEL[session.permission]}</Badge>{session.model && <Badge>{session.model}</Badge>}</div>
          <div className="text-[11px] text-faint font-mono truncate" title={session.cwd}>{session.cwd}</div>
        </div>
        {session.status === 'running' && <Button onClick={() => void a.cancel(session.id)}><Square size={13} />Cancel</Button>}
        {session.status !== 'running' && !interactive && session.externalId && det?.supportsResume && (
          <Button onClick={onFollowUp}><MessageSquarePlus size={13} />Follow up</Button>
        )}
        {session.status !== 'running' && <IconButton label="Delete session" onClick={() => { if (confirm('Delete this session and its history?')) void a.remove(session.id) }}><Trash2 size={15} /></IconButton>}
      </div>
      {interactive
        ? <TerminalView key={`${session.id}:${session.status === 'running'}`} sessionId={session.id} initial={a.ptyInitial} running={session.status === 'running'} />
        : <Transcript session={session} events={a.events} />}
      <div className="shrink-0 border-t border-line px-4 py-1.5 text-[11px] text-faint font-mono truncate" title={session.command}><CircleDashed size={10} className="inline mr-1" />{session.command}</div>
    </>
  )
}
