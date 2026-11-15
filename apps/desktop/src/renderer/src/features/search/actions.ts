import { parseSearch } from '@shared/search-syntax'
import { toastError } from '../../lib/report'
import { selectedIds } from '../../lib/actions'
import { useApp } from '../../stores/app'

/** Navigation helpers for semantic search and Find Similar. */

/** Find Similar to the given photos (default: selection, else focused photo); several → centroid. */
export async function findSimilar(ids?: number[]): Promise<void> {
  const st = useApp.getState()
  try {
    const refs = ids ?? (await selectedIds(1000))
    if (!refs.length) return
    st.go({
      view: 'browse',
      source: refs.length === 1 ? { kind: 'similar', photoId: refs[0] } : { kind: 'similar', photoId: refs[0], photoIds: refs },
      label: refs.length === 1 ? 'Similar Photos' : `Similar to ${refs.length} Photos`
    })
  } catch (e) {
    toastError(e, 'search.findSimilar')
  }
}

/**
 * Semantic search for the free text of a search-box query; structured tokens (rating:>=4 year:2025 …) stay in the
 * search box and filter the ranked results.
 */
export function searchSemantic(query: string): void {
  const parsed = parseSearch(query)
  const text = parsed.text.trim()
  if (!text) return
  const st = useApp.getState()
  st.go({ view: 'browse', source: { kind: 'semantic', text: text.slice(0, 500) }, label: `“${text}”` })
  const tokens = parsed.chips.map((c) => c.token).join(' ')
  if (tokens) st.setSearch(tokens)
}
