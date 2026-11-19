import type { FeatureModule } from '../types'
import { t } from '@shared/i18n'
import { registerPhotoMenu } from '../../components/contextMenu'
import { registerSearchSuggest } from '../../components/SearchBox'
import { selectionDto, useApp } from '../../stores/app'
import { mountSheetHost } from '../fileops/host'
import { AiDescriptionPanel } from './AiDescriptionPanel'
import { openAnalyzeSheet } from './AnalyzeSheet'
import { openAskSheet } from './AskSheet'
import { CollectionSummaryHeader } from './CollectionSummaryHeader'
import { ProvidersSettings } from './ProvidersSettings'
import { openRewriteSheet } from './RewriteSheet'
import { openRunSheet, selectionSize } from './RunSheet'
import { openSummarySheet, summarizeCurrent } from './SummarySheet'
import { usable, useProviders, watchProviders } from './providers'

/**
 * LLM providers (LLM-01…07): describe photos, suggest tags, ask about the library, summarize collections, analyze
 * selected photos, rewrite searches; settings and egress log.
 */

function runOnSelection(purpose: 'describe' | 'tags'): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast(t('llm.selectFirst'))
  openRunSheet(purpose, sel)
}

function analyzeSelection(): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast(t('llm.selectFirst'))
  openAnalyzeSheet(sel, selectionSize(sel))
}

function summarizeSelection(): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast(t('llm.selectFirst'))
  openSummarySheet({ kind: 'selection', sel }, t('llm.selectedPhotos', { count: selectionSize(sel) }))
}

/** Natural-language queries: several words, no structured tokens yet. */
const looksNatural = (text: string) => text.trim().split(/\s+/).length >= 3 && !/\b[a-z_]+:\S/i.test(text)
/** Questions rather than searches ("how many…", "which…?"). */
const looksLikeQuestion = (text: string) =>
  /\?\s*$/.test(text) || /^(how|what|which|when|where|who|why|did|do|does|have|show|list|count|tell)\b/i.test(text.trim())

export const feature: FeatureModule = {
  id: 'llm',
  inspector: [{ order: 35, Component: AiDescriptionPanel }],
  browseHeaders: [{ order: 20, Component: CollectionSummaryHeader }],
  settings: [{ order: 60, title: 'AI Providers', label: 'llm.settingsTitle', Component: ProvidersSettings }],
  commands: {
    'ai-describe': () => runOnSelection('describe'),
    'ai-suggest-tags': () => runOnSelection('tags'),
    // Palette labels come from these ids ("Ask about your library", …).
    'ask-about-your-library': () => openAskSheet(),
    'summarize-this-collection': () => {
      if (!summarizeCurrent()) useApp.getState().toast(t('llm.summarizeNeedsScope'))
    },
    'analyze-selected-photos': analyzeSelection
  },
  init() {
    mountSheetHost()
    watchProviders()
    registerPhotoMenu({
      items: () => {
        const { list, defaultId } = useProviders.getState()
        if (!usable(list, defaultId, false).length) return []
        const vision = usable(list, defaultId, true).length > 0
        return [
          {
            label: t('llm.menu.ai'),
            submenu: [
              ...(vision
                ? [
                    { id: 'llm:describe', label: t('llm.menu.describe') },
                    { id: 'llm:tags', label: t('llm.menu.tags') },
                    { id: 'llm:analyze', label: t('llm.menu.analyze') }
                  ]
                : []),
              { id: 'llm:summarize', label: t('llm.menu.summarize') }
            ]
          }
        ]
      },
      run: (id) => {
        if (id === 'llm:describe') runOnSelection('describe')
        else if (id === 'llm:tags') runOnSelection('tags')
        else if (id === 'llm:analyze') analyzeSelection()
        else if (id === 'llm:summarize') summarizeSelection()
        else return false
        return true
      }
    })
    registerSearchSuggest(async (text) => {
      const { list, defaultId } = useProviders.getState()
      const p = usable(list, defaultId, false)[0]
      if (!p || !looksNatural(text)) return []
      const hint = t(p.locality === 'cloud' ? 'llm.suggest.cloud' : 'llm.suggest.local', { name: p.name })
      const ask = { label: t('llm.suggest.ask', { text: text.trim() }), hint, run: () => openAskSheet(text.trim()) }
      const rewrite = { label: t('llm.suggest.rewrite', { text: text.trim() }), hint, run: () => openRewriteSheet(text.trim()) }
      return looksLikeQuestion(text) ? [ask, rewrite] : [rewrite, ask]
    })
  }
}
