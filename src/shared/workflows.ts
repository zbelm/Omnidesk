import type { AgentId } from './agents'
import type { PermissionLevel, ProviderId } from './types'
import { permissionRank } from './assistants'

export const WORKFLOW_EVENT_CHANNEL = 'workflow:event'
/** Pushed whenever a run changes; the renderer re-fetches the run (cheap, and always consistent with the database). */
export interface WorkflowPush { runId: string }

export type StepKind = 'api' | 'agent'
export type WorkflowMode = 'sequential' | 'parallel'
export type StepStatus = 'pending' | 'running' | 'review' | 'completed' | 'failed' | 'cancelled' | 'skipped' | 'rejected'
export type RunStatus = 'running' | 'paused' | 'review' | 'completed' | 'failed' | 'cancelled'

export const MAX_STEPS = 20
export const MAX_PARALLEL = 5

export interface StepDef {
  id: string
  name: string
  role: string
  kind: StepKind
  provider: ProviderId | null
  model: string | null
  agent: AgentId | null
  instructions: string
  permission: PermissionLevel
  approvedCommands: string[]
  dependsOn: string[]
  sharedFiles: string[]
  /** Optional reusable assistant (instructions + skills). It also caps this step's permission. */
  assistantId?: string | null
}

export interface WorkflowDef {
  id: string
  name: string
  description: string
  projectId: string
  mode: WorkflowMode
  maxParallel: number
  steps: StepDef[]
}

export interface RolePreset { id: string; label: string; guidance: string; permission: PermissionLevel }

/** Starting points for a step's role. The guidance is added to the model's system prompt; the permission is only a suggestion. */
export const ROLE_PRESETS: RolePreset[] = [
  { id: 'Researcher', label: 'Researcher', permission: 'read-only', guidance: 'Investigate thoroughly and report findings with sources or file references. Do not change any files.' },
  { id: 'Planner', label: 'Planner', permission: 'read-only', guidance: 'Turn the requirements into a concrete, ordered implementation plan. Do not change any files.' },
  { id: 'Implementer', label: 'Implementer', permission: 'read-write', guidance: 'Implement the work by editing files in the project. Keep changes focused, and summarise what you changed at the end.' },
  { id: 'Reviewer', label: 'Reviewer', permission: 'read-only', guidance: 'Review the work critically: find bugs, risks and missing cases, and list concrete fixes. Do not change any files.' },
  { id: 'Tester', label: 'Tester', permission: 'execute', guidance: 'Verify the work by running the approved commands. Report exactly what passed and failed.' },
  { id: 'Writer', label: 'Writer', permission: 'read-write', guidance: 'Write clear, accurate documentation or copy in the project.' },
  { id: 'Custom', label: 'Custom', permission: 'read-only', guidance: '' }
]
export const roleGuidance = (role: string): string => ROLE_PRESETS.find((r) => r.id === role)?.guidance ?? ''

const isWritePermission = (p: PermissionLevel) => p !== 'read-only'
export const stepCanWrite = (s: Pick<StepDef, 'kind' | 'permission'>): boolean => s.kind === 'agent' && isWritePermission(s.permission)

/** Pure structural validation shared by the editor (live hints) and the engine (authoritative). Returns human-readable problems. */
export function validateWorkflow(
  w: Pick<WorkflowDef, 'name' | 'mode' | 'maxParallel' | 'steps'>,
  validateCommand: (c: string) => boolean = () => true,
  /** Returns the assistant's maximum agent permission, or null if it does not exist. Omit to skip assistant checks. */
  assistantCap?: (assistantId: string) => PermissionLevel | null
): string[] {
  const errors: string[] = []
  if (!w.name.trim()) errors.push('Give the workflow a name.')
  if (w.steps.length === 0) errors.push('Add at least one step.')
  if (w.steps.length > MAX_STEPS) errors.push(`At most ${MAX_STEPS} steps.`)
  if (w.maxParallel < 1 || w.maxParallel > MAX_PARALLEL) errors.push(`Parallel limit must be between 1 and ${MAX_PARALLEL}.`)
  const ids = new Set(w.steps.map((s) => s.id))
  if (ids.size !== w.steps.length) errors.push('Step ids must be unique.')
  const names = new Set<string>()
  w.steps.forEach((s, i) => {
    const label = s.name.trim() || `Step ${i + 1}`
    if (!s.name.trim()) errors.push(`Step ${i + 1} needs a name.`)
    else if (names.has(s.name.trim().toLowerCase())) errors.push(`Two steps are named "${s.name.trim()}".`)
    names.add(s.name.trim().toLowerCase())
    if (!s.instructions.trim()) errors.push(`"${label}" needs instructions.`)
    if (s.kind === 'api' && (!s.provider || !s.model)) errors.push(`"${label}" needs a provider and model.`)
    if (s.kind === 'agent' && !s.agent) errors.push(`"${label}" needs a coding agent.`)
    if (s.permission === 'full') errors.push(`"${label}": workflows cannot use full access. Use a terminal session for that.`)
    if (s.kind === 'api' && s.permission !== 'read-only') errors.push(`"${label}": API steps cannot touch files.`)
    if (s.assistantId && assistantCap) {
      const cap = assistantCap(s.assistantId)
      if (cap === null) errors.push(`"${label}": the assistant it uses no longer exists.`)
      else if (s.kind === 'agent' && permissionRank(s.permission) > permissionRank(cap)) errors.push(`"${label}": its assistant only allows "${cap}", but the step is set to "${s.permission}".`)
    }
    if (s.permission === 'execute') for (const c of s.approvedCommands) if (!validateCommand(c)) errors.push(`"${label}": "${c}" is not an allowed command pattern.`)
    for (const d of s.dependsOn) {
      if (d === s.id) errors.push(`"${label}" cannot depend on itself.`)
      else if (!ids.has(d)) errors.push(`"${label}" depends on a step that no longer exists.`)
    }
    for (const f of s.sharedFiles) if (!f.trim() || /^([a-zA-Z]:|[\\/])/.test(f) || f.split(/[\\/]/).includes('..')) errors.push(`"${label}": shared file "${f}" must be a relative path inside the project.`)
  })
  if (hasCycle(w.steps)) errors.push('Steps depend on each other in a loop.')
  if (w.mode === 'sequential') {
    w.steps.forEach((s, i) => {
      const want = i === 0 ? [] : [w.steps[i - 1].id]
      if (JSON.stringify([...s.dependsOn].sort()) !== JSON.stringify(want)) errors.push(`Sequential workflows run in order: "${s.name || `Step ${i + 1}`}" should depend only on the step before it.`)
    })
  }
  return errors
}

export function hasCycle(steps: Pick<StepDef, 'id' | 'dependsOn'>[]): boolean {
  const indeg = new Map(steps.map((s) => [s.id, 0]))
  for (const s of steps) for (const d of s.dependsOn) if (indeg.has(d) && d !== s.id) indeg.set(s.id, (indeg.get(s.id) ?? 0) + 1)
  const queue = steps.filter((s) => indeg.get(s.id) === 0).map((s) => s.id)
  let seen = 0
  while (queue.length) {
    const id = queue.pop() as string
    seen++
    for (const s of steps) if (s.dependsOn.includes(id)) { indeg.set(s.id, (indeg.get(s.id) ?? 1) - 1); if (indeg.get(s.id) === 0) queue.push(s.id) }
  }
  return seen !== steps.length
}

/** Layer index per step (longest dependency chain), used to lay the graph out in columns. */
export function stepLevels(steps: Pick<StepDef, 'id' | 'dependsOn'>[]): Map<string, number> {
  const level = new Map<string, number>()
  const byId = new Map(steps.map((s) => [s.id, s]))
  const visit = (id: string, stack: Set<string>): number => {
    if (level.has(id)) return level.get(id) as number
    if (stack.has(id)) return 0
    stack.add(id)
    const s = byId.get(id)
    const lv = s ? Math.max(-1, ...s.dependsOn.filter((d) => byId.has(d)).map((d) => visit(d, stack))) + 1 : 0
    stack.delete(id)
    level.set(id, lv)
    return lv
  }
  for (const s of steps) visit(s.id, new Set())
  return level
}

export interface ReviewFileState {
  path: string
  status: 'added' | 'modified' | 'deleted'
  binary: boolean
  decision: 'pending' | 'approved' | 'rejected'
}
export interface ReviewState {
  base: string
  branch: string
  worktree: string
  result: string | null
  files: ReviewFileState[]
}
