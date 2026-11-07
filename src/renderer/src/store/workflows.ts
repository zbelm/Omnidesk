import { create } from 'zustand'
import { call, errMsg } from '@/lib/api'
import type { ChannelOutput } from '@shared/contract'
import type { StepDef, WorkflowDef, WorkflowMode } from '@shared/workflows'

export type WorkflowSummary = ChannelOutput<'workflows:list'>[number]
export type RunSummary = ChannelOutput<'runs:list'>[number]
export type RunDetail = ChannelOutput<'runs:get'>
export type RunStepView = RunDetail['steps'][number]
export type RunPlan = ChannelOutput<'workflows:prepareRun'>

export const newId = (): string => crypto.randomUUID()

export function blankStep(over: Partial<StepDef> = {}): StepDef {
  return { id: newId(), name: '', role: 'Custom', kind: 'agent', provider: null, model: null, agent: 'claude-code', instructions: '', permission: 'read-only', approvedCommands: [], dependsOn: [], sharedFiles: [], ...over }
}

/** Keeps a sequential workflow a straight chain after any edit. */
export function chain(steps: StepDef[]): StepDef[] {
  return steps.map((s, i) => ({ ...s, dependsOn: i === 0 ? [] : [steps[i - 1].id] }))
}

export function newWorkflow(projectId: string, mode: WorkflowMode = 'sequential'): WorkflowDef {
  return { id: '', name: '', description: '', projectId, mode, maxParallel: 3, steps: [] }
}

interface WorkflowsState {
  list: WorkflowSummary[]
  runs: RunSummary[]
  /** The definition being edited (may be unsaved; id === '' until first save). */
  draft: WorkflowDef | null
  dirty: boolean
  run: RunDetail | null
  selectedStepId: string | null
  error: string
  loadList: () => Promise<void>
  loadRuns: () => Promise<void>
  openWorkflow: (id: string) => Promise<void>
  startDraft: (projectId: string) => void
  setDraft: (d: WorkflowDef) => void
  save: () => Promise<WorkflowDef | null>
  remove: (id: string) => Promise<void>
  openRun: (id: string | null) => Promise<void>
  refreshRun: (id: string) => void
  selectStep: (id: string | null) => void
  clearError: () => void
  setError: (e: unknown) => void
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null

export const useWorkflows = create<WorkflowsState>((set, get) => ({
  list: [], runs: [], draft: null, dirty: false, run: null, selectedStepId: null, error: '',

  async loadList() { set({ list: await call('workflows:list') }) },
  async loadRuns() { set({ runs: await call('runs:list') }) },
  async openWorkflow(id) {
    try { set({ draft: await call('workflows:get', { id }), dirty: false, run: null, selectedStepId: null, error: '' }) } catch (e) { set({ error: errMsg(e) }) }
  },
  startDraft(projectId) { set({ draft: newWorkflow(projectId), dirty: true, run: null, selectedStepId: null, error: '' }) },
  setDraft(draft) { set({ draft, dirty: true }) },
  async save() {
    const d = get().draft
    if (!d) return null
    try {
      const saved = await call('workflows:save', { ...d, id: d.id || undefined })
      set({ draft: saved, dirty: false, error: '' })
      await get().loadList()
      return saved
    } catch (e) { set({ error: errMsg(e) }); return null }
  },
  async remove(id) {
    try { await call('workflows:delete', { id }) } catch (e) { set({ error: errMsg(e) }); return }
    if (get().draft?.id === id) set({ draft: null, dirty: false })
    await get().loadList(); await get().loadRuns()
  },
  async openRun(id) {
    if (!id) { set({ run: null }); return }
    // Opening a run resets the step selection, so the panel starts on the step that needs attention rather than a leftover from the editor.
    const sameRun = get().run?.run.id === id
    try { set({ run: await call('runs:get', { runId: id }), draft: null, dirty: false, error: '', ...(sameRun ? {} : { selectedStepId: null }) }) } catch (e) { set({ error: errMsg(e) }) }
  },
  /** Runs emit many small updates; coalesce them into one fetch. */
  refreshRun(id) {
    void get().loadRuns()
    if (get().run?.run.id !== id) return
    if (refreshTimer) return
    refreshTimer = setTimeout(async () => {
      refreshTimer = null
      try { const r = await call('runs:get', { runId: id }); if (get().run?.run.id === id) set({ run: r }) } catch { /* run was deleted */ }
    }, 120)
  },
  selectStep: (selectedStepId) => set({ selectedStepId }),
  clearError: () => set({ error: '' }),
  setError: (e) => set({ error: errMsg(e) })
}))
