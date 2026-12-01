import type { CenterViewKey, FeatureModule } from './types'
import { feature as people } from './people'
import { feature as map } from './map'
import { feature as events } from './events'
import { feature as search } from './search'
import { feature as dupes } from './dupes'
import { feature as organize } from './organize'
import { feature as importers } from './importers'
import { feature as settings } from './settings'
import { feature as viewer } from './viewer'
import { feature as fileops } from './fileops'
import { feature as llm } from './llm'
import { feature as goto } from './goto'
import { feature as memories } from './memories'
import { feature as cull } from './cull'
import { feature as tour } from './tour'
import { feature as trash } from './trash'
import { feature as finder } from './finder'
import { feature as missing } from './missing'
import { feature as metadata } from './metadata'
import { feature as vision } from './vision'
import { feature as shows } from './shows'
import { feature as ingest } from './ingest'
import { feature as catalogs } from './catalogs'

/** All renderer feature modules. Order here only affects init order. */
export const features: FeatureModule[] = [
  viewer,
  organize,
  people,
  map,
  events,
  search,
  dupes,
  importers,
  fileops,
  llm,
  goto,
  memories,
  cull,
  tour,
  trash,
  finder,
  missing,
  metadata,
  vision,
  shows,
  ingest,
  catalogs,
  settings
]

let initialised = false
export function initFeatures(): void {
  if (initialised) return
  initialised = true
  for (const f of features) f.init?.()
}

export const sidebarSections = () => features.flatMap((f) => f.sidebar ?? []).sort((a, b) => a.order - b.order)
export const inspectorSections = () => features.flatMap((f) => f.inspector ?? []).sort((a, b) => a.order - b.order)
export const browseHeaders = () => features.flatMap((f) => f.browseHeaders ?? []).sort((a, b) => a.order - b.order)
export const settingsSections = () => features.flatMap((f) => f.settings ?? []).sort((a, b) => a.order - b.order)
export const viewFor = (key: CenterViewKey) => features.map((f) => f.views?.[key]).find(Boolean)
export function runCommand(cmd: string): boolean {
  for (const f of features) {
    const h = f.commands?.[cmd]
    if (h) {
      h()
      return true
    }
  }
  return false
}
