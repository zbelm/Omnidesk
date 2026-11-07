import { BrowserWindow, WebContentsView, dialog, session, shell, type Session } from 'electron'
import type { NativeBounds, NativePlatformId, NativeState } from '@shared/native'
import { NATIVE_EVENT_CHANNEL, NATIVE_PLATFORM_IDS } from '@shared/native'
import type { Audit } from '../services/audit'
import { classifyNavigation, isEmbeddedSigninBlocked, isSafeExternal, type PlatformDef } from './platforms'

interface Entry { view: WebContentsView; state: NativeState }

export interface NativeDeps {
  defs: Record<NativePlatformId, PlatformDef>
  getWindow: () => BrowserWindow | null
  audit: Audit
  /** True only in automated tests: allows http://127.0.0.1 stand-ins and replaces blocking dialogs/OS calls with recorders. */
  testMode: boolean
}

/** Permissions a provider site may request that we ask the user about once per session. Everything else is denied. */
const PROMPTABLE: Record<string, string> = {
  media: 'use your microphone or camera',
  notifications: 'show notifications',
  'clipboard-read': 'read your clipboard'
}

export function createNative(deps: NativeDeps) {
  const entries = new Map<NativePlatformId, Entry>()
  const decisions = new Map<string, boolean>() // `${platform}:${permission}` -> allowed (remembered until app quits)
  const configured = new Set<Session>()
  const rec = (globalThis as unknown as { __omni?: { externalOpens: string[]; permissionPrompts: string[] } })

  if (deps.testMode) rec.__omni = { externalOpens: [], permissionPrompts: [] }

  const box = (opts: Electron.MessageBoxOptions) => {
    const w = deps.getWindow()
    return w && !w.isDestroyed() ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)
  }

  function openExternal(url: string): void {
    if (!isSafeExternal(url)) return
    if (deps.testMode) { rec.__omni?.externalOpens.push(url); return }
    void shell.openExternal(url)
  }

  function emit(id: NativePlatformId): void {
    const w = deps.getWindow()
    const e = entries.get(id)
    if (w && !w.isDestroyed() && e) w.webContents.send(NATIVE_EVENT_CHANNEL, e.state)
  }

  function configureSession(ses: Session, def: PlatformDef): void {
    if (configured.has(ses)) return
    configured.add(ses)
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')
    ses.setPermissionRequestHandler(async (_wc, permission, cb) => {
      if (permission === 'clipboard-sanitized-write') return cb(true)
      const what = PROMPTABLE[permission]
      if (!what) return cb(false)
      const key = `${def.id}:${permission}`
      if (decisions.has(key)) return cb(decisions.get(key) as boolean)
      if (deps.testMode) { rec.__omni?.permissionPrompts.push(key); decisions.set(key, false); return cb(false) }
      const r = await box({
        type: 'question', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1,
        message: `${def.label} wants to ${what}`, detail: 'This applies until you quit OmniDesk.'
      })
      const allowed = r.response === 0
      decisions.set(key, allowed)
      deps.audit.log('user', 'native.permission', `${def.id}:${permission}=${allowed ? 'allow' : 'deny'}`)
      cb(allowed)
    })
    // Downloads use Electron's default behaviour: a native "Save as" dialog, so nothing is written without the user choosing where.
    ses.on('will-download', (_e, item) => deps.audit.log('user', 'native.download', `${def.id}: ${item.getFilename()}`))
  }

  function ensure(id: NativePlatformId): Entry {
    const existing = entries.get(id)
    if (existing) return existing
    const def = deps.defs[id]
    const ses = session.fromPartition(def.partition)
    configureSession(ses, def)

    const view = new WebContentsView({
      webPreferences: {
        partition: def.partition,
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, allowRunningInsecureContent: false,
        // Deliberately no preload: provider pages get no bridge to OmniDesk, its files or its secrets.
        spellcheck: true
      }
    })
    const wc = view.webContents
    const entry: Entry = {
      view,
      state: { platform: id, loaded: false, loading: false, url: def.home, title: def.label, canGoBack: false, canGoForward: false, error: null, blockedHint: null }
    }
    entries.set(id, entry)

    const sync = () => {
      entry.state = { ...entry.state, url: wc.getURL() || entry.state.url, title: wc.getTitle() || def.label, canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), loading: wc.isLoading() }
      emit(id)
    }
    const gate = (e: { preventDefault(): void }, url: string) => {
      const verdict = classifyNavigation(def, url, deps.testMode)
      if (verdict === 'allow') return
      e.preventDefault()
      if (verdict === 'external') openExternal(url)
    }
    wc.on('will-navigate', (e, url) => gate(e, url))
    wc.on('will-redirect', (e, url) => gate(e, url))
    // Popups: sign-in flows may open one. Keep allowed targets inside this same view; send everything else to the OS browser.
    wc.setWindowOpenHandler(({ url }) => {
      const verdict = classifyNavigation(def, url, deps.testMode)
      if (verdict === 'allow') void wc.loadURL(url)
      else if (verdict === 'external') openExternal(url)
      return { action: 'deny' }
    })
    wc.on('did-start-loading', () => { entry.state.error = null; sync() })
    wc.on('did-stop-loading', () => { entry.state.loaded = true; sync() })
    wc.on('page-title-updated', sync)
    wc.on('did-navigate', (_e, url) => {
      entry.state.blockedHint = isEmbeddedSigninBlocked(url) ? 'embedded-signin-blocked' : null
      sync()
    })
    wc.on('did-navigate-in-page', sync)
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return // -3 = aborted (e.g. a redirect), not a failure
      entry.state.error = `${desc} (${code})`
      entry.state.loading = false
      sync()
    })
    wc.on('render-process-gone', (_e, d) => { entry.state.error = `The page crashed (${d.reason}). Reload to continue.`; sync() })

    void wc.loadURL(def.home)
    return entry
  }

  function clamp(b: NativeBounds): Electron.Rectangle {
    const win = deps.getWindow()
    const [cw, ch] = win ? win.getContentSize() : [b.x + b.width, b.y + b.height]
    const x = Math.max(0, Math.min(Math.round(b.x), cw)); const y = Math.max(0, Math.min(Math.round(b.y), ch))
    return { x, y, width: Math.max(0, Math.min(Math.round(b.width), cw - x)), height: Math.max(0, Math.min(Math.round(b.height), ch - y)) }
  }

  return {
    list(): { id: NativePlatformId; label: string; home: string; partition: string; state: NativeState | null }[] {
      return NATIVE_PLATFORM_IDS.map((id) => ({ id, label: deps.defs[id].label, home: deps.defs[id].home, partition: deps.defs[id].partition, state: entries.get(id)?.state ?? null }))
    },

    /** Shows one platform at the given window-relative bounds and hides the others. Views stay alive when hidden so chats keep running. */
    show(id: NativePlatformId, bounds: NativeBounds): NativeState {
      const win = deps.getWindow()
      if (!win) throw new Error('No window')
      const first = !entries.has(id)
      const e = ensure(id)
      for (const [other, o] of entries) if (other !== id) o.view.setVisible(false)
      if (!win.contentView.children.includes(e.view)) win.contentView.addChildView(e.view)
      e.view.setBounds(clamp(bounds))
      e.view.setVisible(true)
      e.view.webContents.focus()
      if (first) deps.audit.log('user', 'native.open', id)
      return e.state
    },
    setBounds(id: NativePlatformId, bounds: NativeBounds): void {
      entries.get(id)?.view.setBounds(clamp(bounds))
    },
    hide(): void { for (const e of entries.values()) e.view.setVisible(false) },

    navigate(id: NativePlatformId, action: 'back' | 'forward' | 'reload' | 'stop' | 'home'): void {
      const e = entries.get(id); if (!e) return
      const wc = e.view.webContents
      if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
      else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
      else if (action === 'reload') { if (e.state.error) void wc.loadURL(wc.getURL() || deps.defs[id].home); else wc.reload() }
      else if (action === 'stop') wc.stop()
      else if (action === 'home') void wc.loadURL(deps.defs[id].home)
    },

    /** Hand the current page to the user's default browser (same account would need a separate login there). */
    openInBrowser(id: NativePlatformId): void {
      const e = entries.get(id)
      const url = e?.view.webContents.getURL() || deps.defs[id].home
      openExternal(isSafeExternal(url) ? url : deps.defs[id].home)
      deps.audit.log('user', 'native.external', id)
    },

    /** Signs out by wiping this provider's isolated storage only. Confirmed by a native dialog the page cannot reach. */
    async clearSession(id: NativePlatformId): Promise<boolean> {
      const def = deps.defs[id]
      if (!deps.testMode) {
        const r = await box({
          type: 'warning', buttons: ['Clear session', 'Cancel'], defaultId: 1, cancelId: 1,
          message: `Sign out of ${def.label} and clear its data?`,
          detail: `Removes cookies, cache and site data stored for ${def.label} inside OmniDesk. Other providers and your browser are not affected.`
        })
        if (r.response !== 0) return false
      }
      const ses = session.fromPartition(def.partition)
      await ses.clearStorageData()
      await ses.clearCache()
      decisions.forEach((_v, k) => { if (k.startsWith(id + ':')) decisions.delete(k) })
      deps.audit.log('user', 'native.clear', id)
      const e = entries.get(id)
      if (e) void e.view.webContents.loadURL(def.home)
      return true
    },

    destroy(): void {
      for (const e of entries.values()) { try { e.view.webContents.close() } catch { /* already gone */ } }
      entries.clear()
    }
  }
}
export type NativeManager = ReturnType<typeof createNative>
