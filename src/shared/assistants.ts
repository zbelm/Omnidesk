import type { PermissionLevel } from './types'

export const ASSISTANT_TOOLS = ['read-files', 'write-files', 'run-commands'] as const
export type AssistantTool = (typeof ASSISTANT_TOOLS)[number]
export const TOOL_LABEL: Record<AssistantTool, string> = { 'read-files': 'Read project files', 'write-files': 'Edit project files', 'run-commands': 'Run approved commands' }

export const PROJECT_ACCESS = ['none', 'instructions', 'instructions+files'] as const
export type ProjectAccess = (typeof PROJECT_ACCESS)[number]
export const ACCESS_LABEL: Record<ProjectAccess, string> = {
  none: 'None — never include project instructions or files',
  instructions: 'Project instructions only',
  'instructions+files': 'Project instructions and shared files'
}

export type Scope = 'global' | 'project'

const RANK: Record<PermissionLevel, number> = { 'read-only': 0, 'read-write': 1, execute: 2, full: 3 }
export const permissionRank = (p: PermissionLevel): number => RANK[p]

/** The highest coding-agent permission level an assistant's allowed tools add up to. Assistants can never grant "full". */
export function permissionCap(tools: readonly AssistantTool[]): PermissionLevel {
  if (tools.includes('run-commands')) return 'execute'
  if (tools.includes('write-files')) return 'read-write'
  return 'read-only'
}

/** Tools must be consistent: running commands implies editing, editing implies reading. */
export function normalizeTools(tools: readonly string[]): AssistantTool[] {
  const set = new Set(tools.filter((t): t is AssistantTool => (ASSISTANT_TOOLS as readonly string[]).includes(t)))
  if (set.has('run-commands')) set.add('write-files')
  if (set.has('write-files')) set.add('read-files')
  return ASSISTANT_TOOLS.filter((t) => set.has(t))
}

export interface AssistantTemplate { id: string; name: string; description: string; instructions: string; tools: AssistantTool[]; projectAccess: ProjectAccess }

/** Starting points, not locked roles: the user edits them after creating. */
export const ASSISTANT_TEMPLATES: AssistantTemplate[] = [
  { id: 'react-dev', name: 'Senior React Developer', description: 'Builds and refactors React + TypeScript interfaces.', tools: ['read-files', 'write-files'], projectAccess: 'instructions+files',
    instructions: 'You are a senior React and TypeScript engineer. Prefer small, composable function components and hooks, strict types, accessible markup and clear naming. Explain trade-offs briefly, avoid unnecessary dependencies, and match the conventions already used in the project.' },
  { id: 'ux-designer', name: 'UI/UX Designer', description: 'Critiques and improves interfaces, flows and copy.', tools: ['read-files'], projectAccess: 'instructions',
    instructions: 'You are a product designer. Evaluate interfaces for clarity, hierarchy, accessibility and consistency. Give concrete, prioritised recommendations with the reasoning, and propose specific layout, spacing, colour and copy changes rather than generalities.' },
  { id: 'code-reviewer', name: 'Code Reviewer', description: 'Finds bugs, risks and missing tests.', tools: ['read-files'], projectAccess: 'instructions+files',
    instructions: 'You are a meticulous code reviewer. Look for correctness bugs, security problems, edge cases, performance traps and missing tests. Rank findings by severity, point to exact locations, and suggest the smallest fix. Do not nitpick style that a formatter would handle.' },
  { id: 'seo', name: 'SEO Specialist', description: 'Audits and improves search visibility.', tools: ['read-files'], projectAccess: 'instructions',
    instructions: 'You are an SEO specialist. Audit page structure, titles, meta descriptions, headings, internal links, performance and structured data. Prioritise fixes by likely impact and explain the reasoning in plain language.' },
  { id: 'copywriter', name: 'Website Copywriter', description: 'Writes clear, on-brand website copy.', tools: ['read-files', 'write-files'], projectAccess: 'instructions',
    instructions: 'You are a website copywriter. Write concise, specific, benefit-led copy in the brand voice described in the project instructions. Avoid clichés and filler, keep headlines short, and offer two alternatives for key lines.' },
  { id: 'researcher', name: 'Business Researcher', description: 'Researches markets, competitors and options.', tools: [], projectAccess: 'instructions',
    instructions: 'You are a business researcher. Structure findings clearly, separate facts from assumptions, state what you could not verify, and finish with a short recommendation and the main risks.' },
  { id: 'qa', name: 'QA Engineer', description: 'Designs test plans and verifies behaviour.', tools: ['read-files', 'write-files', 'run-commands'], projectAccess: 'instructions+files',
    instructions: 'You are a QA engineer. Derive test cases from requirements, including edge cases and failure paths. When allowed to run commands, run the approved ones and report exactly what passed and failed, with reproduction steps for every failure.' },
  { id: 'pm', name: 'Project Manager', description: 'Plans, sequences and tracks work.', tools: [], projectAccess: 'instructions',
    instructions: 'You are a pragmatic project manager. Break goals into ordered tasks with owners, dependencies and acceptance criteria, call out risks and open questions, and keep plans short enough to act on.' }
]
