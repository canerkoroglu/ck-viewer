import type { HandlerModule } from '@shared/contract'
import * as library from './features/library'
import * as photo from './features/photo'
import * as misc from './features/core-misc'
import * as tags from './features/tags'
import * as people from './features/people'
import * as geo from './features/geo'
import * as events from './features/events'
import * as search from './features/search'
import * as dupes from './features/dupes'
import * as ai from './features/ai'
import * as importers from './features/importers'
import * as xmp from './features/xmp'
import * as fileops from './features/fileops'
import * as llm from './features/llm'
import * as memories from './features/memories'
import * as stacks from './features/stacks'
import * as labels from './features/labels'
import * as cache from './features/cache'
import * as vision from './features/vision'
import * as shows from './features/shows'
import * as ingest from './features/ingest'

export interface CoreModule {
  handlers: HandlerModule
  init?: () => void
}

/** Every Core feature module, in init order. Single source for core/index.ts and the contract-coverage test. */
export const coreModules: Record<string, CoreModule> = {
  library,
  photo,
  misc,
  tags,
  people,
  geo,
  events,
  search,
  dupes,
  ai,
  importers,
  xmp,
  fileops,
  llm,
  memories,
  stacks,
  labels,
  cache,
  vision,
  shows,
  ingest
}
