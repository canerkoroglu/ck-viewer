import type { HandlerModule } from '@shared/contract'
import { handlers as events } from './events'
import { lastImportSession, memoriesHome } from '../memories/home'

/** "For You" memories screen + saved-search helpers (relative "last import" bounds). */

export const handlers: HandlerModule = {
  async 'memories.home'({ today }, ctx) {
    const list = await events['events.list']!({ kind: 'all', offset: 0, limit: 24 }, ctx)
    return memoriesHome(today, list.items)
  },
  'memories.lastImport': () => lastImportSession()
}
