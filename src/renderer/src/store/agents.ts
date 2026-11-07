import { create } from 'zustand'
import { call, errMsg } from '@/lib/api'
import type { ChannelOutput } from '@shared/contract'
import type { AgentEvent, AgentId, AgentPush } from '@shared/agents'

export type AgentSession = ChannelOutput<'agents:list'>[number]
export type AgentDetect = ChannelOutput<'agents:detect'>[number]
export type AgentPlan = ChannelOutput<'agents:prepare'>
export type TimelineEntry = { seq: number; at: number; event: AgentEvent }

interface AgentsState {
  detect: AgentDetect[]
  sessions: AgentSession[]
  activeId: string | null
  active: AgentSession | null
  events: TimelineEntry[]
  ptyInitial: string | null
  /** Set by other screens (e.g. Settings) to ask the Agents screen to open a sign-in terminal. */
  intent: { agent: AgentId } | null
  error: string
  loadDetect: (force?: boolean) => Promise<void>
  loadSessions: () => Promise<void>
  open: (id: string | null) => Promise<void>
  cancel: (id: string) => Promise<void>
  remove: (id: string) => Promise<void>
  setIntent: (i: { agent: AgentId } | null) => void
  runningCount: () => number
  apply: (p: AgentPush) => void
}

/** Terminal output listeners (xterm instances register here so we never route raw bytes through React state). */
const ptyListeners = new Map<string, Set<(d: string) => void>>()
export function onPty(sessionId: string, cb: (d: string) => void): () => void {
  const set = ptyListeners.get(sessionId) ?? new Set()
  set.add(cb); ptyListeners.set(sessionId, set)
  return () => { set.delete(cb) }
}

export const useAgents = create<AgentsState>((set, get) => ({
  detect: [], sessions: [], activeId: null, active: null, events: [], ptyInitial: null, intent: null, error: '',

  async loadDetect(force) { set({ detect: await call('agents:detect', { force }) }) },
  async loadSessions() {
    const sessions = await call('agents:list')
    const id = get().activeId
    set({ sessions, active: id ? sessions.find((s) => s.id === id) ?? get().active : null })
  },
  async open(id) {
    if (!id) { set({ activeId: null, active: null, events: [], ptyInitial: null }); return }
    set({ activeId: id, error: '' })
    try {
      const r = await call('agents:get', { id })
      set({ active: r.session, events: r.events, ptyInitial: r.pty })
    } catch (e) { set({ error: errMsg(e) }) }
  },
  async cancel(id) { try { await call('agents:cancel', { sessionId: id }) } catch (e) { set({ error: errMsg(e) }) } },
  async remove(id) {
    try { await call('agents:delete', { id }) } catch (e) { set({ error: errMsg(e) }); return }
    if (get().activeId === id) await get().open(null)
    await get().loadSessions()
  },
  setIntent: (intent) => set({ intent }),
  runningCount: () => get().sessions.filter((s) => s.status === 'running').length,

  apply(p) {
    if (p.kind === 'pty') { ptyListeners.get(p.sessionId)?.forEach((cb) => cb(p.data)); return }
    if (p.kind === 'event') {
      if (p.sessionId === get().activeId) set((s) => ({ events: [...s.events, { seq: p.seq, at: Date.now(), event: p.event }] }))
      return
    }
    // Status change. Fetch everything first and apply it in ONE update, so a terminal that remounts on "finished"
    // already has its final transcript (otherwise it would flash blank).
    void (async () => {
      const sessions = await call('agents:list')
      const patch: Partial<AgentsState> = { sessions }
      if (p.sessionId === get().activeId) {
        const r = await call('agents:get', { id: p.sessionId })
        patch.active = r.session; patch.events = r.events; patch.ptyInitial = r.pty
      }
      set(patch)
    })()
  }
}))
