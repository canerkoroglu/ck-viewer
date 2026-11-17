import type { FeatureModule } from '../types'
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
  if (!sel) return useApp.getState().toast('Select photos first')
  openRunSheet(purpose, sel)
}

function analyzeSelection(): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast('Select photos first')
  openAnalyzeSheet(sel, selectionSize(sel))
}

function summarizeSelection(): void {
  const sel = selectionDto()
  if (!sel) return useApp.getState().toast('Select photos first')
  const n = selectionSize(sel)
  openSummarySheet({ kind: 'selection', sel }, `${n} selected ${n === 1 ? 'photo' : 'photos'}`)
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
      if (!summarizeCurrent()) useApp.getState().toast('Open an album, smart album or event, or select photos first')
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
            label: 'AI',
            submenu: [
              ...(vision
                ? [
                    { id: 'llm:describe', label: 'Describe with AI…' },
                    { id: 'llm:tags', label: 'Suggest Tags with AI…' },
                    { id: 'llm:analyze', label: 'Analyze with AI…' }
                  ]
                : []),
              { id: 'llm:summarize', label: 'Summarize Selection with AI…' }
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
      const hint = p.locality === 'cloud' ? `Cloud: ${p.name}` : `Local: ${p.name}`
      const ask = { label: `✦ Ask about your library: “${text.trim()}”`, hint, run: () => openAskSheet(text.trim()) }
      const rewrite = { label: `✦ Rewrite with AI: “${text.trim()}”`, hint, run: () => openRewriteSheet(text.trim()) }
      return looksLikeQuestion(text) ? [ask, rewrite] : [rewrite, ask]
    })
  }
}
