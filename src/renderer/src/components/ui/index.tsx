import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110',
  secondary: 'bg-raised text-fg border border-line hover:border-faint',
  ghost: 'text-muted hover:text-fg hover:bg-raised',
  danger: 'bg-danger text-white hover:brightness-110'
}

export function Button({ variant = 'secondary', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...p}
      className={cn(
        'no-drag inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer',
        'disabled:opacity-40 disabled:cursor-not-allowed', variants[variant], className
      )}
    />
  )
}

export function IconButton({ label, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      {...p} aria-label={label} title={label}
      className={cn('no-drag inline-flex items-center justify-center size-8 rounded-md text-muted hover:text-fg hover:bg-raised transition-colors cursor-pointer', className)}
    />
  )
}

const field = 'w-full rounded-md bg-bg border border-line px-2.5 text-[13px] text-fg placeholder:text-faint focus:border-accent outline-none transition-colors'
export function Input(p: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={cn(field, 'h-8', p.className)} />
}
export function Textarea(p: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...p} className={cn(field, 'py-2 min-h-24 resize-y', p.className)} />
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-faint">{hint}</span>}
    </label>
  )
}

/** For a label over SEVERAL controls (checkbox/radio groups). A `<label>` must wrap exactly one control, so groups use fieldset + legend. */
export function FieldGroup({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-1.5 border-0 p-0 m-0 min-w-0">
      <legend className="text-[12px] font-medium text-muted p-0 mb-1.5">{label}</legend>
      {children}
      {hint && <p className="text-[11px] text-faint">{hint}</p>}
    </fieldset>
  )
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'danger'; children: ReactNode }) {
  const t = { neutral: 'text-muted bg-raised', ok: 'text-ok bg-ok/10', warn: 'text-warn bg-warn/10', danger: 'text-danger bg-danger/10' }[tone]
  return <span className={cn('inline-flex items-center gap-1 rounded px-1.5 h-5 text-[11px] font-medium', t)}>{children}</span>
}

export function Dialog({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6 no-drag" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] rounded-xl border border-line bg-panel shadow-2xl">
        <div className="px-5 pt-4 pb-2 text-[15px] font-semibold">{title}</div>
        <div className="px-5 py-3 space-y-4">{children}</div>
        {footer && <div className="px-5 py-3 flex justify-end gap-2 border-t border-line">{footer}</div>}
      </div>
    </div>
  )
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="h-full grid place-items-center p-8">
      <div className="max-w-sm text-center space-y-3">
        <div className="mx-auto size-11 grid place-items-center rounded-xl bg-raised text-muted border border-line">{icon}</div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <p className="text-muted">{body}</p>
        {action}
      </div>
    </div>
  )
}
