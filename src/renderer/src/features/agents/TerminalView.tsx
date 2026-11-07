import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { call } from '@/lib/api'
import { onPty } from '@/store/agents'

/** A real terminal (xterm.js) attached to the agent's PTY. Replays what has already been printed, then streams live. */
export function TerminalView({ sessionId, initial, running }: { sessionId: string; initial: string | null; running: boolean }) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = host.current
    if (!el) return
    const css = getComputedStyle(document.documentElement)
    const term = new Terminal({
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace', fontSize: 13, cursorBlink: running, convertEol: false, scrollback: 5000,
      theme: { background: css.getPropertyValue('--bg').trim() || '#0b0c0f', foreground: css.getPropertyValue('--fg').trim() || '#e8e9ee', cursor: css.getPropertyValue('--accent').trim() || '#7c8cff' },
      disableStdin: !running
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    if (initial) term.write(initial)

    const send = () => { fit.fit(); if (running) void call('agents:resize', { sessionId, cols: term.cols, rows: term.rows }).catch(() => {}) }
    requestAnimationFrame(send)
    const ro = new ResizeObserver(() => requestAnimationFrame(send))
    ro.observe(el)

    const off = onPty(sessionId, (d) => term.write(d))
    const sub = running ? term.onData((d) => { void call('agents:input', { sessionId, data: d }).catch(() => {}) }) : null
    if (running) term.focus()
    return () => { off(); sub?.dispose(); ro.disconnect(); term.dispose() }
    // `initial` is only the replay snapshot taken when the session was opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, running])

  return <div ref={host} data-testid="terminal" className="flex-1 min-h-0 p-2 bg-bg" />
}
