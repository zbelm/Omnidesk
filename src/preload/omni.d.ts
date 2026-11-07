import type { ChannelName, ChannelInput, ChannelOutput } from '../shared/contract'
import type { ChatStreamEvent } from '../shared/chat'
import type { NativeState } from '../shared/native'
import type { AgentPush } from '../shared/agents'
import type { WorkflowPush } from '../shared/workflows'
import type { FilesPush } from '../shared/files'
import type { ComparePush } from '../shared/compare'

declare global {
  interface Window {
    omni: {
      invoke<K extends ChannelName>(channel: K, input?: ChannelInput<K>): Promise<ChannelOutput<K>>
      onChatEvent(cb: (ev: ChatStreamEvent) => void): () => void
      onNativeEvent(cb: (s: NativeState) => void): () => void
      onAgentEvent(cb: (p: AgentPush) => void): () => void
      onWorkflowEvent(cb: (p: WorkflowPush) => void): () => void
      onFilesEvent(cb: (p: FilesPush) => void): () => void
      onCompareEvent(cb: (p: ComparePush) => void): () => void
    }
  }
}
export {}
