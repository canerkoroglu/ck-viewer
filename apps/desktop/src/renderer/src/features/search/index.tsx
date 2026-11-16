import { ScanSearch, Sparkles } from 'lucide-react'
import { isTypingTarget } from '../../lib/dom'
import { registerSearchSuggest } from '../../components/SearchBox'
import { registerPhotoMenu } from '../../components/contextMenu'
import { Button } from '../../components/ui'
import { selectionCount, useApp } from '../../stores/app'
import type { FeatureModule, InspectorProps } from '../types'
import { parseSearch } from '@shared/search-syntax'
import { findSimilar, searchSemantic } from './actions'
import { semanticStatus, useSemanticStatus } from './status'
import { SemanticSettings } from './SemanticSettings'

export { SemanticResultsHeader } from './ResultsHeader'

/** Semantic search (search-box suggestion, results header), Find Similar (menu, inspector, S key), settings. */

function SimilarPanel({ detail, count }: InspectorProps) {
  const st = useSemanticStatus()
  if (!detail) return null
  return (
    <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2">
      <Button size="sm" onClick={() => void findSimilar(count >= 2 ? undefined : [detail.id])} title="Find Similar (S)">
        <ScanSearch size={12} />
        {count >= 2 ? `Find Similar to ${count} Photos` : 'Find Similar'}
      </Button>
      {st?.enabled && st.installed && <Sparkles size={12} className="self-center text-accent" aria-label="AI similarity available" />}
    </div>
  )
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== 's' && e.key !== 'S') return
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  if (isTypingTarget(e.target)) return
  const st = useApp.getState()
  if (st.viewerOpen || st.palette || st.shortcuts || st.nav.view !== 'browse' || st.focusId === null) return
  e.preventDefault()
  void findSimilar()
}

export const feature: FeatureModule = {
  id: 'search',
  // Right under the preview: an action on the photo itself, not a metadata section.
  inspector: [{ order: 5, Component: SimilarPanel }],
  settings: [{ order: 35, title: 'Semantic search', Component: SemanticSettings }],
  init() {
    registerSearchSuggest(async (text) => {
      const free = parseSearch(text).text.trim()
      if (free.length < 2) return []
      const st = await semanticStatus()
      if (!st) return []
      if (st.enabled && st.installed)
        return [
          {
            label: `Search semantically for “${free}”`,
            hint: st.pending > 0 ? `${Math.round((st.indexed / Math.max(1, st.total)) * 100)}% indexed` : 'AI',
            run: () => searchSemantic(text)
          }
        ]
      return [
        {
          label: `Search by meaning for “${free}”`,
          hint: st.enabled ? 'Model downloading…' : 'Turn on in Settings',
          run: () => useApp.getState().go({ view: 'settings', params: { section: 'Semantic search' } })
        }
      ]
    })
    registerPhotoMenu({
      items: () => {
        const n = selectionCount(useApp.getState())
        return [{ id: 'search:similar', label: n >= 2 ? `Find Similar to ${n > 1000 ? 'Selection' : `${n} Photos`}` : 'Find Similar', accelerator: 'S' }]
      },
      run: (id) => {
        if (id !== 'search:similar') return false
        void findSimilar()
        return true
      }
    })
    window.addEventListener('keydown', onKey)
  }
}
