import type { HandlerModule } from '@shared/contract'
import { handlers as events } from './events'
import { lastImportSession, locatePhotos, memoriesHome } from '../memories/home'

/** Finding: "For You" memories screen, saved-search helpers (latest import), hover-sync coordinates. */

export const handlers: HandlerModule = {
  async 'memories.home'({ today }, ctx) {
    const list = await events['events.list']!({ kind: 'all', offset: 0, limit: 24 }, ctx)
    return memoriesHome(today, list.items)
  },
  'find.lastImport': () => lastImportSession(),
  'find.locate': ({ ids }) => locatePhotos(ids)
}
