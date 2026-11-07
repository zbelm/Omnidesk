import { randomUUID } from 'node:crypto'
import { asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { projects, workflows, workflowSteps } from '../db/schema'
import type { PermissionLevel, ProviderId } from '@shared/types'
import type { AgentId } from '@shared/agents'
import { validateWorkflow, type StepDef, type WorkflowDef } from '@shared/workflows'
import { validateApprovedCommand } from '../agents/types'
import type { Audit } from './audit'

const parseArr = (s: string): string[] => { try { const v = JSON.parse(s) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] } }

export function rowToStep(r: typeof workflowSteps.$inferSelect): StepDef {
  return {
    id: r.id, name: r.name, role: r.role, kind: r.kind as StepDef['kind'], provider: r.provider as ProviderId | null, model: r.model, agent: r.agent as AgentId | null,
    instructions: r.instructions, permission: r.permission as StepDef['permission'], approvedCommands: parseArr(r.approvedCommands), dependsOn: parseArr(r.dependsOn), sharedFiles: parseArr(r.sharedFiles),
    assistantId: r.assistantId
  }
}

export function createWorkflowStore(db: Db, audit: Audit, assistantCap?: (assistantId: string) => PermissionLevel | null) {
  const get = (id: string): WorkflowDef => {
    const w = db.select().from(workflows).where(eq(workflows.id, id)).get()
    if (!w) throw new Error('Workflow not found')
    const steps = db.select().from(workflowSteps).where(eq(workflowSteps.workflowId, id)).orderBy(asc(workflowSteps.position)).all().map(rowToStep)
    return { id: w.id, name: w.name, description: w.description, projectId: w.projectId, mode: w.mode as WorkflowDef['mode'], maxParallel: w.maxParallel, steps }
  }
  return {
    get,
    list(projectId?: string) {
      const rows = db.select().from(workflows).orderBy(desc(workflows.updatedAt)).all()
      return rows.filter((w) => !projectId || w.projectId === projectId).map((w) => ({
        id: w.id, name: w.name, description: w.description, projectId: w.projectId, mode: w.mode as WorkflowDef['mode'], updatedAt: w.updatedAt,
        stepCount: db.select().from(workflowSteps).where(eq(workflowSteps.workflowId, w.id)).all().length
      }))
    },
    /** Creates or replaces a whole definition atomically. Invalid definitions are rejected, never half-saved. */
    save(def: Omit<WorkflowDef, 'id'> & { id?: string }): WorkflowDef {
      const errors = validateWorkflow(def, validateApprovedCommand, assistantCap)
      if (errors.length) throw new Error(errors.join(' '))
      if (!db.select().from(projects).where(eq(projects.id, def.projectId)).get()) throw new Error('Project not found')
      const id = def.id ?? randomUUID()
      const now = Date.now()
      db.transaction((tx) => {
        const existing = tx.select().from(workflows).where(eq(workflows.id, id)).get()
        if (existing) tx.update(workflows).set({ name: def.name.trim(), description: def.description, projectId: def.projectId, mode: def.mode, maxParallel: def.maxParallel, updatedAt: now }).where(eq(workflows.id, id)).run()
        else tx.insert(workflows).values({ id, name: def.name.trim(), description: def.description, projectId: def.projectId, mode: def.mode, maxParallel: def.maxParallel, createdAt: now, updatedAt: now }).run()
        tx.delete(workflowSteps).where(eq(workflowSteps.workflowId, id)).run()
        def.steps.forEach((s, i) => tx.insert(workflowSteps).values({
          id: s.id, workflowId: id, position: i, name: s.name.trim(), role: s.role, kind: s.kind, provider: s.provider, model: s.model, agent: s.agent, instructions: s.instructions,
          permission: s.permission, approvedCommands: JSON.stringify(s.approvedCommands), dependsOn: JSON.stringify(s.dependsOn), sharedFiles: JSON.stringify(s.sharedFiles), assistantId: s.assistantId ?? null
        }).run())
      })
      audit.log('user', 'workflow.save', `${def.name.trim()} (${def.steps.length} steps, ${def.mode})`)
      return get(id)
    },
    delete(id: string): void {
      const w = get(id)
      db.delete(workflows).where(eq(workflows.id, id)).run()
      audit.log('user', 'workflow.delete', w.name)
    }
  }
}
export type WorkflowStore = ReturnType<typeof createWorkflowStore>
