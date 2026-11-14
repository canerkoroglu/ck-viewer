import { create } from 'zustand'
import type { LlmProviderDTO } from '@shared/contract/llm'
import { onEvent, rpc } from '../../lib/rpc'

/** Renderer cache of configured LLM providers (refreshed on `llm.changed`). */

interface ProvidersState {
  list: LlmProviderDTO[]
  defaultId: number | null
  loaded: boolean
}

export const useProviders = create<ProvidersState>(() => ({ list: [], defaultId: null, loaded: false }))

export async function refreshProviders(): Promise<void> {
  const [list, s] = await Promise.all([rpc('llm.providers', {}), rpc('settings.getAll', {})])
  useProviders.setState({ list, defaultId: s['llm.defaultProviderId'], loaded: true })
}

export function watchProviders(): void {
  void refreshProviders().catch(() => undefined)
  onEvent('llm.changed', () => void refreshProviders().catch(() => undefined))
  onEvent('settings.changed', (p) => p.key === 'llm.defaultProviderId' && void refreshProviders().catch(() => undefined))
}

/** Enabled providers usable for a request (vision required for photo requests), default first. */
export function usable(list: LlmProviderDTO[], defaultId: number | null, vision: boolean): LlmProviderDTO[] {
  return list.filter((p) => p.enabled && (!vision || p.params.vision)).sort((a, b) => Number(b.id === defaultId) - Number(a.id === defaultId))
}

export const localityLabel = (p: LlmProviderDTO) =>
  p.locality === 'cloud' ? `Cloud · ${p.host}` : p.scope === 'lan' ? `Local network · ${p.host}` : `On this Mac · ${p.host}`
