import { create } from 'zustand'
import { call } from '@/lib/api'
import { DEFAULT_SETTINGS, type AppSettings, type Project, type WorkspaceId } from '@shared/types'

interface AppState {
  workspace: WorkspaceId
  rightOpen: boolean
  sidebarCollapsed: boolean
  settings: AppSettings
  projects: Project[]
  activeProjectId: string | null
  ready: boolean
  init: () => Promise<void>
  go: (w: WorkspaceId) => void
  toggleRight: () => void
  toggleSidebar: () => void
  updateSettings: (p: Partial<AppSettings>) => Promise<void>
  refreshProjects: () => Promise<void>
  setActiveProject: (id: string | null) => void
}

export const useApp = create<AppState>((set, get) => ({
  workspace: 'projects',
  rightOpen: true,
  sidebarCollapsed: false,
  settings: DEFAULT_SETTINGS,
  projects: [],
  activeProjectId: null,
  ready: false,
  async init() {
    const settings = await call('settings:get')
    const projects = await call('projects:list', { includeArchived: true })
    applyTheme(settings.theme)
    // A narrow window has no room for the side panel next to the sidebar and a working screen, so it starts closed there.
    set({ settings, projects, workspace: settings.startupWorkspace, ready: true, rightOpen: window.innerWidth >= 1250 })
  },
  go: (workspace) => set({ workspace }),
  toggleRight: () => set((s) => ({ rightOpen: !s.rightOpen })),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  async updateSettings(p) {
    const settings = await call('settings:update', p)
    applyTheme(settings.theme)
    set({ settings })
  },
  async refreshProjects() {
    const projects = await call('projects:list', { includeArchived: true })
    const active = get().activeProjectId
    set({ projects, activeProjectId: active && projects.some((p) => p.id === active) ? active : null })
  },
  setActiveProject: (activeProjectId) => set({ activeProjectId })
}))

export function applyTheme(t: AppSettings['theme']): void {
  const resolved = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t
  document.documentElement.dataset.theme = resolved
}
