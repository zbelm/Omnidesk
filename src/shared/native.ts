export const NATIVE_PLATFORM_IDS = ['claude', 'chatgpt', 'gemini'] as const
export type NativePlatformId = (typeof NATIVE_PLATFORM_IDS)[number]

export const NATIVE_EVENT_CHANNEL = 'native:event'

export interface NativeState {
  platform: NativePlatformId
  loaded: boolean
  loading: boolean
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  /** Set when the main frame failed to load (network down, blocked, etc.). */
  error: string | null
  /** Set when the provider's sign-in page refused to run in an embedded browser. */
  blockedHint: 'embedded-signin-blocked' | null
}

export interface NativeBounds { x: number; y: number; width: number; height: number }
