import type { ProviderId } from '@shared/types'
import type { ProviderAdapter } from './types'
import { anthropicAdapter } from './anthropic'
import { openaiAdapter } from './openai'
import { geminiAdapter } from './gemini'

import { stubAdapter } from './stub'

const real: Record<ProviderId, ProviderAdapter> = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter
}
const adapters: Record<ProviderId, ProviderAdapter> =
  process.env['OMNIDESK_E2E'] === '1'
    ? { anthropic: stubAdapter(real.anthropic), openai: stubAdapter(real.openai), gemini: stubAdapter(real.gemini) }
    : real

export function getAdapter(id: ProviderId): ProviderAdapter {
  return adapters[id]
}
export function allAdapters(): ProviderAdapter[] {
  return Object.values(adapters)
}
