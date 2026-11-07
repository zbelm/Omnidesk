import type { NativePlatformId } from '@shared/native'

export interface PlatformDef {
  id: NativePlatformId
  label: string
  home: string
  /** Isolated, persistent storage. One partition per provider so logins never mix. */
  partition: string
  /** Hosts (exact or subdomain) the view may navigate to in the main frame. Anything else opens in the OS browser. */
  hosts: string[]
}

/**
 * Identity providers that the official sign-in flows redirect through.
 * They are allowed for top-level navigation only so login can complete inside the view.
 */
const IDENTITY_HOSTS = ['accounts.google.com', 'appleid.apple.com', 'login.microsoftonline.com', 'login.live.com']

export const PLATFORMS: Record<NativePlatformId, PlatformDef> = {
  claude: {
    id: 'claude', label: 'Claude', home: 'https://claude.ai/', partition: 'persist:omnidesk-claude',
    hosts: ['claude.ai', 'claude.com', 'anthropic.com', ...IDENTITY_HOSTS]
  },
  chatgpt: {
    id: 'chatgpt', label: 'ChatGPT', home: 'https://chatgpt.com/', partition: 'persist:omnidesk-chatgpt',
    hosts: ['chatgpt.com', 'openai.com', ...IDENTITY_HOSTS]
  },
  gemini: {
    id: 'gemini', label: 'Gemini', home: 'https://gemini.google.com/', partition: 'persist:omnidesk-gemini',
    hosts: ['gemini.google.com', 'myaccount.google.com', 'consent.google.com', ...IDENTITY_HOSTS]
  }
}

export function hostMatches(host: string, allowed: string): boolean {
  const h = host.toLowerCase()
  return h === allowed || h.endsWith('.' + allowed)
}

/**
 * Decides what to do with a navigation target:
 *  - 'allow'    : stay inside the view
 *  - 'external' : hand to the OS browser (http/https but not on the allowlist)
 *  - 'block'    : refuse entirely (non-web schemes such as file:, javascript:, data:, custom protocols)
 * Only https is allowed in-view (http only when `allowInsecureLocal` is set, for automated tests on 127.0.0.1).
 */
export function classifyNavigation(def: PlatformDef, rawUrl: string, allowInsecureLocal = false): 'allow' | 'external' | 'block' {
  let u: URL
  try { u = new URL(rawUrl) } catch { return 'block' }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'block'
  if (u.protocol === 'http:') {
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    if (allowInsecureLocal && local && def.hosts.some((h) => hostMatches(u.hostname, h))) return 'allow'
    return 'external'
  }
  return def.hosts.some((h) => hostMatches(u.hostname, h)) ? 'allow' : 'external'
}

/** True for Google's "this browser may not be secure" sign-in rejection pages. */
export function isEmbeddedSigninBlocked(url: string): boolean {
  try {
    const u = new URL(url)
    return u.hostname === 'accounts.google.com' && /\/signin\/(v\d+\/)?(rejected|deniedsigninrejected)/i.test(u.pathname)
  } catch { return false }
}

/** Only plain web URLs may be handed to the operating system. */
export function isSafeExternal(url: string): boolean {
  try { const p = new URL(url).protocol; return p === 'https:' || p === 'http:' } catch { return false }
}

/** Test-only override so the e2e suite can point platforms at a local stand-in server. */
export function applyTestOverrides(defs: Record<NativePlatformId, PlatformDef>, json: string | undefined): Record<NativePlatformId, PlatformDef> {
  if (!json) return defs
  const map = JSON.parse(json) as Partial<Record<NativePlatformId, string>>
  const out = { ...defs }
  for (const id of Object.keys(map) as NativePlatformId[]) {
    const home = map[id]
    if (!home) continue
    out[id] = { ...defs[id], home, hosts: [...defs[id].hosts, new URL(home).hostname] }
  }
  return out
}
