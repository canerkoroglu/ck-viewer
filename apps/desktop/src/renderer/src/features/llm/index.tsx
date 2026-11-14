import type { FeatureModule } from '../types'
import { registerPhotoMenu } from '../../components/contextMenu'
import { registerSearchSuggest } from '../../components/SearchBox'
import { selectionDto, useApp } from '../../stores/app'
import { mountSheetHost } from '../fileops/host'
import { AiDescriptionPanel } from './AiDescriptionPanel'
import { ProvidersSettings } from './ProvidersSettings'
import { openRewriteSheet, openRunSheet } from './RunSheet'
import { usable, useProviders, watchProviders } from './providers'

/** LLM providers (LLM-01…07): describe photos, suggest tags, rewrite searches; settings and egress log. */

function runOnSelection(purpose: 'describe' | 'tags'): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast('Select photos first')
  openRunSheet(purpose, sel)
}

/** Natural-language queries: several words, no structured tokens yet. */
const looksNatural = (text: string) => text.trim().split(/\s+/).length >= 3 && !/\b[a-z_]+:\S/i.test(text)

export const feature: FeatureModule = {
  id: 'llm',
  inspector: [{ order: 35, Component: AiDescriptionPanel }],
  settings: [{ order: 60, title: 'AI Providers', Component: ProvidersSettings }],
  commands: { 'ai-describe': () => runOnSelection('describe'), 'ai-suggest-tags': () => runOnSelection('tags') },
  init() {
    mountSheetHost()
    watchProviders()
    registerPhotoMenu({
      items: () => {
        const { list, defaultId } = useProviders.getState()
        if (!usable(list, defaultId, true).length) return []
        return [
          {
            label: 'AI',
            submenu: [
              { id: 'llm:describe', label: 'Describe with AI…' },
              { id: 'llm:tags', label: 'Suggest Tags with AI…' }
            ]
          }
        ]
      },
      run: (id) => {
        if (id === 'llm:describe') runOnSelection('describe')
        else if (id === 'llm:tags') runOnSelection('tags')
        else return false
        return true
      }
    })
    registerSearchSuggest(async (text) => {
      const { list, defaultId } = useProviders.getState()
      const p = usable(list, defaultId, false)[0]
      if (!p || !looksNatural(text)) return []
      return [
        {
          label: `✦ Rewrite with AI: “${text.trim()}”`,
          hint: p.locality === 'cloud' ? `Cloud: ${p.name}` : `Local: ${p.name}`,
          run: () => openRewriteSheet(text.trim())
        }
      ]
    })
  }
}
