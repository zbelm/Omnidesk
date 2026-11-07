import { create } from 'zustand'
import { call, errMsg } from '@/lib/api'
import type { ChannelInput, ChannelOutput } from '@shared/contract'
import type { ComparePush, ComparisonView } from '@shared/compare'
import type { ProviderId } from '@shared/types'

export type CompareListItem = ChannelOutput<'compare:list'>[number]
export type CompareDraft = { prompt: string; systemPrompt: string; targets: { provider: ProviderId; model: string }[]; projectId: string | null; assistantId: string | null }

interface CompareState {
  items: CompareListItem[]
  activeId: string | null
  active: ComparisonView | null
  draft: CompareDraft | null
  error: string
  notice: string
  loadList: () => Promise<void>
  open: (id: string | null) => Promise<void>
  start: (input: ChannelInput<'compare:start'>) => Promise<boolean>
  stop: (resultId?: string) => Promise<void>
  retry: (resultId: string) => Promise<void>
  remove: (id: string) => Promise<void>
  exportAs: (format: 'markdown' | 'json') => Promise<void>
  continueInChat: (resultId: string) => Promise<string | null>
  reuse: () => void
  apply: (p: ComparePush) => void
}

// Several panes stream at once; coalesce their deltas into one state update per animation frame.
const pending = new Map<string, string>()
let rafId = 0

export const useCompare = create<CompareState>((set, get) => {
  const flush = () => {
    rafId = 0
    if (pending.size === 0) return
    const batch = new Map(pending)
    pending.clear()
    set((s) => s.active ? { active: { ...s.active, results: s.active.results.map((r) => (batch.has(r.id) ? { ...r, content: r.content + batch.get(r.id) } : r)) } } : {})
  }
  const refresh = async () => {
    const id = get().activeId
    if (!id) return
    try {
      const v = await call('compare:get', { id })
      if (get().activeId !== v.id) return
      // The reply already contains every delta that arrived before it (main sends events and replies in order), so buffered deltas must not be added again.
      pending.clear()
      set({ active: v })
    } catch { /* deleted meanwhile */ }
  }

  return {
    items: [], activeId: null, active: null, draft: null, error: '', notice: '',

    async loadList() { set({ items: await call('compare:list') }) },
    async open(id) {
      pending.clear()
      set({ activeId: id, error: '', notice: '', ...(id ? {} : { active: null }) })
      if (id) await refresh()
    },
    async start(input) {
      set({ error: '', notice: '' })
      try {
        const { id } = await call('compare:start', input)
        set({ draft: null })
        await get().open(id)
        await get().loadList()
        return true
      } catch (e) { set({ error: errMsg(e) }); return false }
    },
    async stop(resultId) {
      const id = get().activeId
      if (id) await call('compare:stop', { id, resultId })
    },
    async retry(resultId) {
      set({ error: '' })
      try { await call('compare:retry', { resultId }); await refresh() } catch (e) { set({ error: errMsg(e) }) }
    },
    async remove(id) {
      await call('compare:delete', { id })
      if (get().activeId === id) await get().open(null)
      await get().loadList()
    },
    async exportAs(format) {
      const id = get().activeId
      if (!id) return
      try {
        const r = await call('compare:export', { id, format })
        set({ notice: r.path ? `Saved to ${r.path}` : '', error: '' })
      } catch (e) { set({ error: errMsg(e), notice: '' }) }
    },
    async continueInChat(resultId) {
      set({ error: '' })
      try { return (await call('compare:continue', { resultId })).conversationId } catch (e) { set({ error: errMsg(e) }); return null }
    },
    /** Starts a new comparison pre-filled from the open one (attachments are not carried over). */
    reuse() {
      const a = get().active
      if (!a) return
      set({
        draft: { prompt: a.prompt, systemPrompt: a.systemPrompt, projectId: a.projectId, assistantId: a.assistantId, targets: a.results.map((r) => ({ provider: r.provider, model: r.model })) },
        activeId: null, active: null, error: '', notice: ''
      })
    },
    apply(p) {
      if (p.comparisonId !== get().activeId) { if (p.type === 'status') void get().loadList(); return }
      if (p.type === 'delta') {
        pending.set(p.resultId, (pending.get(p.resultId) ?? '') + p.text)
        if (!rafId) rafId = requestAnimationFrame(flush)
        return
      }
      flush()
      // A status change: reload what was actually saved, so the screen shows the truth.
      void refresh().then(() => get().loadList())
    }
  }
})
