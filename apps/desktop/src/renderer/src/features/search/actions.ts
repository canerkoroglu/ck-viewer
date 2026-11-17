import { routeSearch, type RoutedSearch } from '@shared/search-route'
import { t } from '@shared/i18n'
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
      label: refs.length === 1 ? t('search.similarPhotos') : t('search.similarTo', { count: refs.length })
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
  const r = routeSearch(query, '', true)
  if (r.semantic) openRoutedSearch(r)
}

/** Runs a routed search (SRCH-06): free text as a semantic source when routed there, tokens/keywords in the search box. */
export function openRoutedSearch(r: RoutedSearch): void {
  const st = useApp.getState()
  if (r.semantic) st.go({ view: 'browse', source: { kind: 'semantic', text: r.semantic }, label: t('search.quoted', { text: r.semantic }) })
  else if (st.nav.view !== 'browse') st.go({ view: 'browse' })
  if (r.search || !r.semantic) st.setSearch(r.search)
}
