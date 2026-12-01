import type { Messages, Translation } from '../index'
import { ai } from './ai'
import { catalogs } from './catalogs'
import { common } from './common'
import { core } from './core'
import { cull } from './cull'
import { dialogs } from './dialogs'
import { dupes } from './dupes'
import { events } from './events'
import { fileops } from './fileops'
import { format } from './format'
import { goto } from './goto'
import { importers } from './importers'
import { inspector } from './inspector'
import { llm } from './llm'
import { map } from './map'
import { media } from './media'
import { memories } from './memories'
import { menu } from './menu'
import { metadata } from './metadata'
import { missing } from './missing'
import { organize } from './organize'
import { privacy } from './privacy'
import { ingest } from './ingest'
import { people } from './people'
import { search } from './search'
import { settings } from './settings'
import { shell } from './shell'
import { shows } from './shows'
import { stacks } from './stacks'
import { tour } from './tour'
import { trash } from './trash'
import { viewer } from './viewer'

/** Turkish catalog: same namespaces as `../en`; a key missing here falls back to English. */
export const tr = {
  ai,
  catalogs,
  common,
  core,
  cull,
  dialogs,
  dupes,
  events,
  fileops,
  format,
  goto,
  importers,
  inspector,
  llm,
  map,
  media,
  memories,
  menu,
  metadata,
  missing,
  organize,
  people,
  privacy,
  ingest,
  search,
  settings,
  shell,
  shows,
  stacks,
  tour,
  trash,
  viewer
} as const satisfies { readonly [NS in keyof Messages]?: Translation<NS> }
