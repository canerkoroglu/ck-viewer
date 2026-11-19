import { create } from 'zustand'
import type { LlmProviderDTO } from '@shared/contract/llm'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { t } from '@shared/i18n'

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
  const refresh = () => void refreshProviders().catch(logged('llm.providers'))
  refresh()
  onEvent('llm.changed', refresh)
  onEvent('settings.changed', (p) => {
    if (p.key === 'llm.defaultProviderId') refresh()
  })
}

/** Enabled providers usable for a request (vision required for photo requests), default first. */
export function usable(list: LlmProviderDTO[], defaultId: number | null, vision: boolean): LlmProviderDTO[] {
  return list.filter((p) => p.enabled && (!vision || p.params.vision)).sort((a, b) => Number(b.id === defaultId) - Number(a.id === defaultId))
}

export const localityLabel = (p: LlmProviderDTO) =>
  t(p.locality === 'cloud' ? 'llm.locality.cloud' : p.scope === 'lan' ? 'llm.locality.lan' : 'llm.locality.loopback', { host: p.host })
