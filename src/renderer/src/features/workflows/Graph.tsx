import { useMemo } from 'react'
import { Bot, Brain, CheckCircle2, CircleDashed, Eye, Loader2, MinusCircle, XCircle, Ban } from 'lucide-react'
import { cn } from '@/lib/cn'
import { stepLevels } from '@shared/workflows'
import type { StepStatus } from '@shared/workflows'

export interface GraphNode {
  id: string
  name: string
  role: string
  kind: 'api' | 'agent'
  executor: string
  dependsOn: string[]
  status?: StepStatus
  writes?: boolean
  note?: string
}

const W = 210
const H = 74
const GX = 20 // gap between steps that run side by side
const GY = 40 // gap between one level and the next

const STATUS_STYLE: Record<StepStatus, { ring: string; label: string }> = {
  pending: { ring: 'border-line', label: 'Waiting' },
  running: { ring: 'border-accent', label: 'Running' },
  review: { ring: 'border-warn', label: 'Needs review' },
  completed: { ring: 'border-ok/60', label: 'Done' },
  failed: { ring: 'border-danger', label: 'Failed' },
  cancelled: { ring: 'border-warn/60', label: 'Cancelled' },
  skipped: { ring: 'border-line', label: 'Skipped' },
  rejected: { ring: 'border-danger/60', label: 'Rejected' }
}

export function StatusGlyph({ status, size = 14 }: { status: StepStatus; size?: number }) {
  switch (status) {
    case 'running': return <Loader2 size={size} className="animate-spin text-accent" aria-label="running" />
    case 'completed': return <CheckCircle2 size={size} className="text-ok" aria-label="completed" />
    case 'failed': return <XCircle size={size} className="text-danger" aria-label="failed" />
    case 'review': return <Eye size={size} className="text-warn" aria-label="needs review" />
    case 'cancelled': return <MinusCircle size={size} className="text-warn" aria-label="cancelled" />
    case 'rejected': return <Ban size={size} className="text-danger" aria-label="rejected" />
    case 'skipped': return <MinusCircle size={size} className="text-faint" aria-label="skipped" />
    default: return <CircleDashed size={size} className="text-faint" aria-label="waiting" />
  }
}

/**
 * Top-to-bottom dependency graph: one row per level (steps that can run side by side share a row), each level centred,
 * with curved edges from every dependency down to its dependants. Vertical flow fits narrow panes.
 */
export function Graph({ nodes, selectedId, onSelect, emptyHint }: { nodes: GraphNode[]; selectedId: string | null; onSelect: (id: string) => void; emptyHint?: string }) {
  const layout = useMemo(() => {
    const levels = stepLevels(nodes)
    const rowsByLevel = new Map<number, GraphNode[]>()
    for (const n of nodes) { const lv = levels.get(n.id) ?? 0; rowsByLevel.set(lv, [...(rowsByLevel.get(lv) ?? []), n]) }
    const levelCount = Math.max(0, ...[...levels.values()]) + 1
    const widest = Math.max(1, ...[...rowsByLevel.values()].map((r) => r.length))
    const width = widest * (W + GX) - GX
    const pos = new Map<string, { x: number; y: number }>()
    for (const [lv, row] of rowsByLevel) {
      const rowWidth = row.length * (W + GX) - GX
      row.forEach((n, i) => pos.set(n.id, { x: (width - rowWidth) / 2 + i * (W + GX), y: lv * (H + GY) }))
    }
    return { pos, width, height: levelCount * (H + GY) - GY }
  }, [nodes])

  if (nodes.length === 0) return <div className="grid place-items-center h-40 text-faint border border-dashed border-line rounded-lg">{emptyHint ?? 'No steps yet.'}</div>

  return (
    <div className="overflow-auto p-1" data-testid="graph">
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg className="absolute inset-0 pointer-events-none" width={layout.width} height={layout.height} aria-hidden>
          {nodes.flatMap((n) => n.dependsOn.map((d) => {
            const a = layout.pos.get(d); const b = layout.pos.get(n.id)
            if (!a || !b) return null
            const x1 = a.x + W / 2; const y1 = a.y + H; const x2 = b.x + W / 2; const y2 = b.y
            const my = (y1 + y2) / 2
            return <path key={`${d}>${n.id}`} d={`M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`} fill="none" stroke="var(--faint)" strokeWidth="1.5" />
          }))}
        </svg>
        {nodes.map((n) => {
          const p = layout.pos.get(n.id) as { x: number; y: number }
          const st = n.status ? STATUS_STYLE[n.status] : null
          return (
            <button key={n.id} data-node={n.name} data-status={n.status} onClick={() => onSelect(n.id)} aria-pressed={selectedId === n.id}
              style={{ left: p.x, top: p.y, width: W, height: H }}
              className={cn('absolute text-left rounded-lg border-2 bg-panel px-3 py-2 cursor-pointer transition-colors hover:bg-raised', st?.ring ?? 'border-line', selectedId === n.id && 'outline outline-2 outline-accent outline-offset-2')}>
              <div className="flex items-center gap-1.5">
                {n.kind === 'api' ? <Brain size={13} className="text-muted shrink-0" /> : <Bot size={13} className="text-accent shrink-0" />}
                <span className="font-medium truncate flex-1">{n.name || 'Untitled step'}</span>
                {n.status && <StatusGlyph status={n.status} />}
              </div>
              <div className="text-[11px] text-muted truncate">{n.role} · {n.executor}</div>
              <div className="text-[11px] text-faint truncate">{n.note ?? (st ? st.label : n.writes ? 'Can edit files' : 'Read-only')}</div>
            </button>
          )
        })}
      </div>
    </div>
  )
}
