import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { call } from '@/lib/api'
import { Button } from '@/components/ui'

let reported = 0
/** Sends a short description of a renderer error to the main-process log (never content). Capped so an error loop cannot flood it. */
export function reportError(where: string, error: unknown): void {
  if (reported++ >= 20) return
  const e = error instanceof Error ? error : new Error(String(error))
  void call('app:reportError', { where, message: e.message.slice(0, 1500), stack: e.stack?.slice(0, 3500) }).catch(() => {})
}

/** One broken screen must not blank the whole app: the rest (sidebar, other workspaces, running agents) keeps working. */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string; onReset?: () => void }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo) { reportError(`boundary:${this.props.label}`, new Error(`${error.message} @ ${info.componentStack?.split('\n').slice(0, 3).join(' ')}`)) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="h-full grid place-items-center p-8">
        <div className="max-w-md text-center space-y-3">
          <div className="mx-auto size-11 grid place-items-center rounded-xl bg-danger/10 text-danger border border-line"><AlertTriangle size={20} /></div>
          <h2 className="text-[15px] font-semibold">Something went wrong in {this.props.label}</h2>
          <p className="text-muted">The rest of OmniDesk is unaffected and your data is safe. Reload this screen to try again; the details were written to the log file.</p>
          <p className="text-[12px] text-faint font-mono break-words">{this.state.error.message.slice(0, 300)}</p>
          <div className="flex justify-center gap-2">
            <Button variant="primary" onClick={() => { this.props.onReset?.(); this.setState({ error: null }) }}>Reload this screen</Button>
            <Button onClick={() => void call('app:openLogs').catch(() => {})}>Open log folder</Button>
          </div>
        </div>
      </div>
    )
  }
}
