import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCw, X, House, ExternalLink, ShieldAlert, WifiOff, Info } from 'lucide-react'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Button, IconButton } from '@/components/ui'
import type { NativePlatformId, NativeState } from '@shared/native'

interface PlatformInfo { id: NativePlatformId; label: string; home: string }

const NOTE_KEY = 'nativeNoteDismissed'
const safeGet = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const safeSet = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* storage unavailable */ } }

export function NativeView() {
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([])
  const [active, setActive] = useState<NativePlatformId>(() => (safeGet('lastNative') as NativePlatformId | null) ?? 'claude')
  const [states, setStates] = useState<Partial<Record<NativePlatformId, NativeState>>>({})
  const [noteOpen, setNoteOpen] = useState(() => safeGet(NOTE_KEY) !== '1')
  const [fatal, setFatal] = useState('')
  const hostRef = useRef<HTMLDivElement>(null)
  const state = states[active]

  useEffect(() => {
    void call('native:list').then((l) => {
      setPlatforms(l.map((p) => ({ id: p.id, label: p.label, home: p.home })))
      setStates(Object.fromEntries(l.filter((p) => p.state).map((p) => [p.id, p.state])))
    })
    return window.omni.onNativeEvent((s) => setStates((prev) => ({ ...prev, [s.platform]: s })))
  }, [])

  const rect = useCallback(() => {
    const r = hostRef.current?.getBoundingClientRect()
    return r ? { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.max(0, r.width), height: Math.max(0, r.height) } : null
  }, [])

  // Show the selected provider's view over the host element, and hide everything when this workspace unmounts.
  useLayoutEffect(() => {
    const b = rect()
    if (!b) return
    safeSet('lastNative', active)
    call('native:show', { platform: active, bounds: b }).then((s) => { setStates((p) => ({ ...p, [active]: s })); setFatal('') }).catch((e) => setFatal(errMsg(e)))
  }, [active, rect])

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const sync = () => { const b = rect(); if (b) void call('native:setBounds', { platform: active, bounds: b }) }
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    window.addEventListener('resize', sync)
    return () => { ro.disconnect(); window.removeEventListener('resize', sync) }
  }, [active, rect, noteOpen, state?.error, state?.blockedHint])

  useEffect(() => () => { void call('native:hide') }, [])

  const nav = (action: 'back' | 'forward' | 'reload' | 'stop' | 'home') => void call('native:navigate', { platform: active, action })
  const label = platforms.find((p) => p.id === active)?.label ?? active

  return (
    <div className="h-full flex flex-col">
      <div className="shrink-0 flex items-center gap-1 px-2 h-10 border-b border-line">
        <div role="tablist" aria-label="Providers" className="flex gap-0.5">
          {platforms.map((p) => {
            const s = states[p.id]
            return (
              <button key={p.id} role="tab" aria-selected={p.id === active} onClick={() => setActive(p.id)}
                className={cn('no-drag h-7 px-3 rounded-md text-[13px] flex items-center gap-1.5 cursor-pointer transition-colors', p.id === active ? 'bg-raised text-fg' : 'text-muted hover:text-fg hover:bg-raised/60')}>
                {p.label}
                {s?.loading && <span className="size-1.5 rounded-full bg-accent animate-pulse" aria-label="loading" />}
                {s?.error && <span className="size-1.5 rounded-full bg-danger" aria-label="error" />}
              </button>
            )
          })}
        </div>
        <div className="w-px h-5 bg-line mx-1" />
        <IconButton label="Back" disabled={!state?.canGoBack} onClick={() => nav('back')} className="disabled:opacity-30"><ArrowLeft size={15} /></IconButton>
        <IconButton label="Forward" disabled={!state?.canGoForward} onClick={() => nav('forward')} className="disabled:opacity-30"><ArrowRight size={15} /></IconButton>
        {state?.loading
          ? <IconButton label="Stop loading" onClick={() => nav('stop')}><X size={15} /></IconButton>
          : <IconButton label="Reload" onClick={() => nav('reload')}><RotateCw size={15} /></IconButton>}
        <IconButton label={`${label} home`} onClick={() => nav('home')}><House size={15} /></IconButton>
        <div className="flex-1 min-w-0 mx-1 h-7 rounded-md bg-bg border border-line px-2.5 flex items-center text-[12px] text-faint font-mono truncate" aria-label="Current address" title={state?.url}>
          <span className="truncate">{state?.url ?? ''}</span>
        </div>
        <IconButton label="Open in your browser" onClick={() => void call('native:openInBrowser', { platform: active })}><ExternalLink size={15} /></IconButton>
      </div>

      {state?.blockedHint && (
        <div role="alert" className="shrink-0 flex items-center gap-3 px-4 py-2 text-[12px] bg-warn/10 border-b border-line">
          <ShieldAlert size={14} className="text-warn shrink-0" />
          <span className="flex-1">Google blocks sign-in inside embedded browsers, so you can't sign in to {label} here. OmniDesk doesn't work around that. Sign in using your own browser instead.</span>
          <Button onClick={() => void call('native:openInBrowser', { platform: active })}><ExternalLink size={13} />Continue in your browser</Button>
        </div>
      )}
      {state?.error && (
        <div role="alert" className="shrink-0 flex items-center gap-3 px-4 py-2 text-[12px] bg-danger/10 border-b border-line">
          <WifiOff size={14} className="text-danger shrink-0" />
          <span className="flex-1">Couldn't load {label}: {state.error}</span>
          <Button onClick={() => nav('reload')}><RotateCw size={13} />Retry</Button>
          <Button onClick={() => void call('native:openInBrowser', { platform: active })}><ExternalLink size={13} />Open in browser</Button>
        </div>
      )}
      {fatal && <div role="alert" className="shrink-0 px-4 py-2 text-[12px] text-danger border-b border-line">{fatal}</div>}
      {noteOpen && (
        <div className="shrink-0 flex items-start gap-3 px-4 py-2 text-[12px] text-muted bg-raised/50 border-b border-line">
          <Info size={14} className="mt-0.5 shrink-0" />
          <p className="flex-1">
            This is the official {label} website, running in its own isolated session. Sign in on its page — OmniDesk never sees your password, cookies or tokens, and the page cannot reach your files or API keys.
            Features like Claude Artifacts, Gemini Gems and custom GPTs live here, not in API chat.
          </p>
          <button className="text-faint hover:text-fg cursor-pointer" aria-label="Dismiss note" onClick={() => { safeSet(NOTE_KEY, '1'); setNoteOpen(false) }}><X size={14} /></button>
        </div>
      )}

      {/* The provider view is a native layer drawn over this element; its bounds are kept in sync above. */}
      <div ref={hostRef} data-testid="native-host" className="flex-1 min-h-0 grid place-items-center text-faint">
        {!state?.loaded && !state?.error && <span>Loading {label}…</span>}
      </div>
    </div>
  )
}
