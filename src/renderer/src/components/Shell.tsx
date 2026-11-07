import {
  Plus, Globe, MessageSquare, Bot, Workflow, FolderKanban, Columns2, UserRound, Sparkles, Boxes, Settings,
  PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useApp } from '@/store/app'
import { useChat } from '@/store/chat'
import { useAgents } from '@/store/agents'
import { cn } from '@/lib/cn'
import { IconButton } from './ui'
import type { WorkspaceId } from '@shared/types'

const NAV: { id: WorkspaceId; label: string; icon: ReactNode }[] = [
  { id: 'native', label: 'Native platforms', icon: <Globe size={16} /> },
  { id: 'chat', label: 'AI workspace', icon: <MessageSquare size={16} /> },
  { id: 'agents', label: 'Agents', icon: <Bot size={16} /> },
  { id: 'workflows', label: 'Workflows', icon: <Workflow size={16} /> },
  { id: 'projects', label: 'Projects', icon: <FolderKanban size={16} /> },
  { id: 'compare', label: 'Model comparison', icon: <Columns2 size={16} /> },
  { id: 'assistants', label: 'Assistants', icon: <UserRound size={16} /> },
  { id: 'skills', label: 'Skills', icon: <Sparkles size={16} /> },
  { id: 'artifacts', label: 'Artifacts', icon: <Boxes size={16} /> }
]

export function Sidebar() {
  const { workspace, go, sidebarCollapsed } = useApp()
  const running = useAgents((s) => s.sessions.filter((x) => x.status === 'running').length)
  const item = (id: WorkspaceId, label: string, icon: ReactNode) => (
    <button
      key={id} onClick={() => go(id)} title={label} aria-current={workspace === id ? 'page' : undefined}
      className={cn(
        'no-drag w-full flex items-center gap-2.5 h-8 rounded-md px-2.5 text-[13px] transition-colors cursor-pointer',
        workspace === id ? 'bg-raised text-fg' : 'text-muted hover:text-fg hover:bg-raised/60'
      )}
    >
      <span className={workspace === id ? 'text-accent' : ''}>{icon}</span>
      {!sidebarCollapsed && <span className="truncate flex-1 text-left">{label}</span>}
      {id === 'agents' && running > 0 && <span className="text-[10px] rounded-full bg-accent text-accent-fg px-1.5 font-semibold" aria-label={`${running} running`}>{running}</span>}
    </button>
  )
  return (
    <aside className={cn('shrink-0 flex flex-col border-r border-line bg-panel transition-[width] duration-200', sidebarCollapsed ? 'w-[52px]' : 'w-[232px]')}>
      <div className="drag h-10 flex items-center px-3.5 gap-2">
        <div className="size-5 rounded-md bg-accent text-accent-fg grid place-items-center text-[11px] font-bold">O</div>
        {!sidebarCollapsed && <span className="font-semibold tracking-tight">OmniDesk</span>}
      </div>
      <div className="px-2 pb-2 pt-1">
        <button onClick={() => { go('chat'); void useChat.getState().open(null) }} title="New conversation"
          className="no-drag w-full h-8 rounded-md border border-line bg-raised text-fg flex items-center gap-2 px-2.5 hover:border-faint transition-colors cursor-pointer">
          <Plus size={15} />{!sidebarCollapsed && <span>New conversation</span>}
        </button>
      </div>
      <nav className="flex-1 px-2 space-y-0.5 overflow-y-auto">{NAV.map((n) => item(n.id, n.label, n.icon))}</nav>
      <div className="px-2 pb-2 space-y-0.5 border-t border-line pt-2">{item('settings', 'Settings', <Settings size={16} />)}</div>
    </aside>
  )
}

export function TopBar({ title }: { title: string }) {
  const { sidebarCollapsed, toggleSidebar, rightOpen, toggleRight } = useApp()
  return (
    <header className="drag h-10 shrink-0 flex items-center gap-1 px-2 border-b border-line pr-[150px]">
      <IconButton label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleSidebar}>
        {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
      </IconButton>
      <h1 className="text-[13px] font-medium ml-1">{title}</h1>
      <div className="flex-1" />
      <IconButton label={rightOpen ? 'Hide context panel' : 'Show context panel'} onClick={toggleRight}>
        {rightOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
      </IconButton>
    </header>
  )
}
