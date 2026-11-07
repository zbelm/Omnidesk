export const PERMISSION_LEVELS = ['read-only', 'read-write', 'execute', 'full'] as const
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number]

export interface Project {
  id: string
  name: string
  description: string
  directory: string
  instructions: string
  archived: boolean
  createdAt: number
  updatedAt: number
}

export interface AuditEntry {
  id: number
  at: number
  actor: string
  action: string
  detail: string
}

export type ThemeSetting = 'dark' | 'light' | 'system'
export type WorkspaceId =
  | 'native' | 'chat' | 'agents' | 'workflows' | 'projects' | 'compare'
  | 'assistants' | 'skills' | 'artifacts' | 'settings'

export interface AppSettings {
  theme: ThemeSetting
  startupWorkspace: WorkspaceId
  defaultProvider: 'anthropic' | 'openai' | 'gemini'
  projectsFolder: string
  /** Optional user-chosen executable per agent id. Validated by the agents service, never set through settings:update. */
  agentPaths: Record<string, string>
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  startupWorkspace: 'projects',
  defaultProvider: 'anthropic',
  projectsFolder: '',
  agentPaths: {}
}

export type ProviderId = 'anthropic' | 'openai' | 'gemini'
