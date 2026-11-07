import { Suspense, lazy, useEffect, useState } from 'react'
import { call } from '@/lib/api'
import { useApp } from '@/store/app'
import { Sidebar, TopBar } from '@/components/Shell'
import { ErrorBoundary, reportError } from '@/components/ErrorBoundary'
import { useCompare } from '@/store/compare'
import { ProjectsView } from '@/features/ProjectsView'
import { SettingsView } from '@/features/SettingsView'
import { useAgents } from '@/store/agents'
import { useWorkflows } from '@/store/workflows'
import type { WorkspaceId } from '@shared/types'

// Everything except the first screen loads on demand, so start-up parses only what is on screen (the editor, PDF viewer, terminal and Markdown stack are large).
const ChatView = lazy(() => import('@/features/ChatView').then((m) => ({ default: m.ChatView })))
const NativeView = lazy(() => import('@/features/NativeView').then((m) => ({ default: m.NativeView })))
const AgentsView = lazy(() => import('@/features/AgentsView').then((m) => ({ default: m.AgentsView })))
const WorkflowsView = lazy(() => import('@/features/WorkflowsView').then((m) => ({ default: m.WorkflowsView })))
const ArtifactsView = lazy(() => import('@/features/ArtifactsView').then((m) => ({ default: m.ArtifactsView })))
const AssistantsView = lazy(() => import('@/features/AssistantsView').then((m) => ({ default: m.AssistantsView })))
const SkillsView = lazy(() => import('@/features/SkillsView').then((m) => ({ default: m.SkillsView })))
const CompareView = lazy(() => import('@/features/CompareView').then((m) => ({ default: m.CompareView })))

const TITLES: Record<WorkspaceId, string> = {
  native: 'Native platforms', chat: 'AI workspace', agents: 'Agents', workflows: 'Workflows', projects: 'Projects', compare: 'Model comparison',
  assistants: 'Assistants', skills: 'Skills', artifacts: 'Artifacts', settings: 'Settings'
}

function Crash(): never { throw new Error('E2E deliberate crash') }

export function App() {
  const { ready, init, workspace, rightOpen, projects, activeProjectId } = useApp()
  useEffect(() => { void init() }, [init])
  // Automated tests can ask the UI to crash one screen, to prove the error boundary contains it (only when the app was started in test mode).
  const [crash, setCrash] = useState(false)
  useEffect(() => {
    let off = () => {}
    void call('app:info').then((i) => { if (!i.e2e) return; const h = () => setCrash(true); window.addEventListener('omni:e2e-crash', h); off = () => window.removeEventListener('omni:e2e-crash', h) })
    return () => off()
  }, [])
  // Agent sessions keep running when you look at other screens, so listen for their events app-wide.
  useEffect(() => window.omni.onAgentEvent((p) => useAgents.getState().apply(p)), [])
  useEffect(() => {
    const onErr = (e: ErrorEvent) => reportError('window', e.error ?? e.message)
    const onRej = (e: PromiseRejectionEvent) => reportError('promise', e.reason)
    window.addEventListener('error', onErr); window.addEventListener('unhandledrejection', onRej)
    return () => { window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onRej) }
  }, [])
  useEffect(() => window.omni.onCompareEvent((p) => useCompare.getState().apply(p)), [])
  useEffect(() => window.omni.onWorkflowEvent((p) => useWorkflows.getState().refreshRun(p.runId)), [])
  if (!ready) return <div className="h-full grid place-items-center text-faint">Loading…</div>
  const active = projects.find((p) => p.id === activeProjectId)

  return (
    <div className="h-full flex">
      <Sidebar />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar title={TITLES[workspace]} />
        <div className="flex-1 min-h-0 flex">
          <main className="flex-1 min-w-0 min-h-0">
            <ErrorBoundary key={workspace} label={TITLES[workspace]} onReset={() => setCrash(false)}>
            {crash && <Crash />}
            <Suspense fallback={<div className="h-full grid place-items-center text-faint" role="status">Loading…</div>}>
            {workspace === 'projects' && <ProjectsView />}
            {workspace === 'settings' && <SettingsView />}
            {workspace === 'chat' && <ChatView />}
            {workspace === 'native' && <NativeView />}
            {workspace === 'agents' && <AgentsView />}
            {workspace === 'workflows' && <WorkflowsView />}
            {workspace === 'artifacts' && <ArtifactsView />}
            {workspace === 'assistants' && <AssistantsView />}
            {workspace === 'skills' && <SkillsView />}
            {workspace === 'compare' && <CompareView />}
            </Suspense>
            </ErrorBoundary>
          </main>
          {rightOpen && (
            <aside className="w-[280px] shrink-0 border-l border-line bg-panel p-4 space-y-4 overflow-y-auto" aria-label="Context panel">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-faint">Context</h2>
              {active ? (
                <div className="space-y-1">
                  <div className="font-medium">{active.name}</div>
                  <div className="text-[11px] text-faint font-mono break-all">{active.directory}</div>
                  <div className="text-muted text-[12px]">{active.instructions ? `${active.instructions.length} chars of instructions` : 'No instructions yet'}</div>
                </div>
              ) : <p className="text-muted">No project selected. Choose one in Projects to see its folder and instructions here.</p>}
            </aside>
          )}
        </div>
      </div>
    </div>
  )
}
