import type { ProviderId } from '@shared/types'
import type { ModelInfo, ProviderAdapter } from '../providers/types'
import { describeProviderError } from '../providers/types'
import type { Audit } from './audit'

export interface LastTest { ok: boolean; at: number; message: string; modelCount?: number }

const MODEL_TTL_MS = 10 * 60 * 1000

export function createProviders(deps: {
  adapters: () => ProviderAdapter[]
  getAdapter: (id: ProviderId) => ProviderAdapter
  getKey: (id: ProviderId) => string | null
  audit: Audit
}) {
  const lastTest = new Map<ProviderId, LastTest>()
  const modelCache = new Map<ProviderId, { at: number; models: ModelInfo[] }>()

  async function models(id: ProviderId, refresh = false): Promise<ModelInfo[]> {
    const cached = modelCache.get(id)
    if (!refresh && cached && Date.now() - cached.at < MODEL_TTL_MS) return cached.models
    const key = deps.getKey(id)
    if (!key) throw new Error(`No ${deps.getAdapter(id).label} API key saved.`)
    try {
      const list = await deps.getAdapter(id).listModels(key)
      modelCache.set(id, { at: Date.now(), models: list })
      return list
    } catch (e) { throw new Error(describeProviderError(e)) }
  }

  return {
    models,
    /** Call after a key is saved or removed so stale state is never shown as "connected". */
    invalidate(id: ProviderId) { lastTest.delete(id); modelCache.delete(id) },
    status(configured: (id: ProviderId) => boolean) {
      return deps.adapters().map((a) => ({
        id: a.id, label: a.label, configured: configured(a.id), capabilities: a.capabilities, lastTest: lastTest.get(a.id) ?? null
      }))
    },
    async test(id: ProviderId): Promise<{ ok: boolean; message: string; modelCount?: number; latencyMs?: number }> {
      const key = deps.getKey(id)
      if (!key) return { ok: false, message: 'No API key saved.' }
      const started = Date.now()
      try {
        const list = await models(id, true)
        const r = { ok: true, message: `Connected — ${list.length} models available`, modelCount: list.length, latencyMs: Date.now() - started }
        lastTest.set(id, { ok: true, at: Date.now(), message: r.message, modelCount: list.length })
        deps.audit.log('user', 'provider.test', `${id}: ok`)
        return r
      } catch (e) {
        const message = (e as Error).message
        lastTest.set(id, { ok: false, at: Date.now(), message })
        deps.audit.log('user', 'provider.test', `${id}: failed`)
        return { ok: false, message }
      }
    }
  }
}
export type ProvidersService = ReturnType<typeof createProviders>
