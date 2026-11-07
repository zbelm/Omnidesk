import type { ChannelName, ChannelInput, ChannelOutput } from '@shared/contract'

/** Typed wrapper over the preload bridge. */
export function call<K extends ChannelName>(channel: K, input?: ChannelInput<K>): Promise<ChannelOutput<K>> {
  return window.omni.invoke(channel, input)
}

export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  // Electron prefixes remote errors; strip for display.
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
