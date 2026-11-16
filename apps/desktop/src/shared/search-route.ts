import { parseSearch } from './search-syntax'

/**
 * Routing of an AI-rewritten (or assistant-built) search (SRCH-06): structured tokens become search-box rules; the
 * free text goes to semantic search when it is available, otherwise it stays in the search box as keyword (FTS) text.
 */

export interface RoutedSearch {
  /** Search-box text: structured tokens, plus the keywords when semantic search is not used. */
  search: string
  /** Free text for a semantic source, or null for keyword search. */
  semantic: string | null
}

export function routeSearch(filters: string, text: string, semanticAvailable: boolean): RoutedSearch {
  const parsed = parseSearch(filters)
  const tokens = parsed.chips.map((c) => c.token).join(' ')
  // Words the model left in the filter string (not valid tokens) are free text too.
  const free = [parsed.text, text]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 500)
  if (semanticAvailable && free) return { search: tokens, semantic: free }
  return { search: [tokens, free].filter(Boolean).join(' '), semantic: null }
}
