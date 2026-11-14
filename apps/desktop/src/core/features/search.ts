import type { HandlerModule } from '@shared/contract'
import { initSearch, semanticStatus, setSemanticEnabled } from '../search'

/** Semantic search, find similar — feature module (handlers + init). */
export const handlers: HandlerModule = {
  'search.status': ({ photoIds }) => semanticStatus(photoIds),
  'search.setEnabled': ({ on }) => setSemanticEnabled(on)
}

export function init(): void {
  initSearch()
}
