import { people } from './people'
import { organize } from './organize'
import { ai } from './ai'
import { core } from './core'
import { cull } from './cull'
import { dialogs } from './dialogs'
import { dupes } from './dupes'
import { media } from './media'
import { menu } from './menu'
import { stacks } from './stacks'
import { events } from './events'
import { fileops } from './fileops'
import { importers } from './importers'
import { trash } from './trash'
import { common } from './common'
import { format } from './format'
import { goto } from './goto'
import { inspector } from './inspector'
import { memories } from './memories'
import { llm } from './llm'
import { map } from './map'
import { metadata } from './metadata'
import { missing } from './missing'
import { search } from './search'
import { shell } from './shell'
import { tour } from './tour'
import { viewer } from './viewer'
import { settings } from './settings'
import { shows } from './shows'
import { privacy } from './privacy'
import { ingest } from './ingest'
import { catalogs } from './catalogs'

/**
 * English catalog: one namespace module per area. Add a namespace by creating `./<ns>.ts`
 * (`export const <ns> = { key: 'ICU pattern' } as const`) and listing it here.
 */
export const en = {
  common,
  organize,
  people,
  ai,
  core,
  cull,
  dialogs,
  dupes,
  media,
  menu,
  stacks,
  events,
  fileops,
  importers,
  trash,
  format,
  goto,
  inspector,
  llm,
  map,
  memories,
  metadata,
  missing,
  search,
  shell,
  tour,
  viewer,
  settings,
  shows,
  privacy,
  ingest,
  catalogs
} as const
