import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, type ChannelName, type ChannelInput, type ChannelOutput } from '@shared/contract'
import { CHAT_EVENT_CHANNEL, type ChatStreamEvent } from '@shared/chat'
import { NATIVE_EVENT_CHANNEL, type NativeState } from '@shared/native'
import { AGENT_EVENT_CHANNEL, type AgentPush } from '@shared/agents'
import { WORKFLOW_EVENT_CHANNEL, type WorkflowPush } from '@shared/workflows'
import { FILES_EVENT_CHANNEL, type FilesPush } from '@shared/files'
import { COMPARE_EVENT_CHANNEL, type ComparePush } from '@shared/compare'

const allowed = new Set<string>(CHANNELS)

const api = {
  invoke<K extends ChannelName>(channel: K, input?: ChannelInput<K>): Promise<ChannelOutput<K>> {
    if (!allowed.has(channel)) return Promise.reject(new Error(`Unknown channel: ${channel}`))
    return ipcRenderer.invoke(channel, input)
  },
  /** Subscribe to streamed chat events. Returns an unsubscribe function. */
  onChatEvent(cb: (ev: ChatStreamEvent) => void): () => void {
    const listener = (_e: unknown, ev: ChatStreamEvent) => cb(ev)
    ipcRenderer.on(CHAT_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(CHAT_EVENT_CHANNEL, listener)
  },
  /** Subscribe to native-platform view state (loading, URL, errors). Returns an unsubscribe function. */
  onNativeEvent(cb: (s: NativeState) => void): () => void {
    const listener = (_e: unknown, s: NativeState) => cb(s)
    ipcRenderer.on(NATIVE_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(NATIVE_EVENT_CHANNEL, listener)
  },
  /** Subscribe to agent session events, status changes and terminal output. Returns an unsubscribe function. */
  onAgentEvent(cb: (p: AgentPush) => void): () => void {
    const listener = (_e: unknown, p: AgentPush) => cb(p)
    ipcRenderer.on(AGENT_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(AGENT_EVENT_CHANNEL, listener)
  },
  /** Subscribe to "this run changed" signals from the workflow engine. Returns an unsubscribe function. */
  onWorkflowEvent(cb: (p: WorkflowPush) => void): () => void {
    const listener = (_e: unknown, p: WorkflowPush) => cb(p)
    ipcRenderer.on(WORKFLOW_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(WORKFLOW_EVENT_CHANNEL, listener)
  },
  /** Subscribe to model-comparison streams (text deltas and status changes). Returns an unsubscribe function. */
  onCompareEvent(cb: (p: ComparePush) => void): () => void {
    const listener = (_e: unknown, p: ComparePush) => cb(p)
    ipcRenderer.on(COMPARE_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(COMPARE_EVENT_CHANNEL, listener)
  },
  /** Subscribe to "files changed on disk" signals for the watched project. Returns an unsubscribe function. */
  onFilesEvent(cb: (p: FilesPush) => void): () => void {
    const listener = (_e: unknown, p: FilesPush) => cb(p)
    ipcRenderer.on(FILES_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(FILES_EVENT_CHANNEL, listener)
  }
}

contextBridge.exposeInMainWorld('omni', api)

export type OmniApi = typeof api
