import type { z } from 'zod'
import type { MethodDef } from './def'
import type { CoreStatusDTO, JobDTO, ProxyStatusDTO } from '../types'
import { libraryMethods } from './library'
import { queryMethods } from './query'
import { photoMethods } from './photo'
import { jobsMethods } from './jobs'
import { settingsMethods } from './settings'
import { tagsMethods } from './tags'
import { peopleMethods } from './people'
import { geoMethods } from './geo'
import { eventsMethods } from './events'
import { searchMethods } from './search'
import { dupesMethods } from './dupes'
import { aiMethods } from './ai'
import { importersMethods } from './importers'
import { fileopsMethods } from './fileops'
import { llmMethods } from './llm'
import { memoriesMethods } from './memories'
import { stacksMethods } from './stacks'
import { metadataMethods } from './metadata'
import { cacheMethods } from './cache'
import { showsMethods } from './shows'
import { privacyMethods } from './privacy'
import { ingestMethods } from './ingest'

/** Per-feature method groups (merged into `contract`); tests assert no method name is defined twice. */
export const contractGroups = {
  library: libraryMethods,
  query: queryMethods,
  photo: photoMethods,
  jobs: jobsMethods,
  settings: settingsMethods,
  tags: tagsMethods,
  people: peopleMethods,
  geo: geoMethods,
  events: eventsMethods,
  search: searchMethods,
  dupes: dupesMethods,
  ai: aiMethods,
  importers: importersMethods,
  fileops: fileopsMethods,
  llm: llmMethods,
  memories: memoriesMethods,
  stacks: stacksMethods,
  metadata: metadataMethods,
  cache: cacheMethods,
  shows: showsMethods,
  privacy: privacyMethods,
  ingest: ingestMethods
}

export { CONTRACT_VERSION } from './version'

export const contract = {
  ...libraryMethods,
  ...queryMethods,
  ...photoMethods,
  ...jobsMethods,
  ...settingsMethods,
  ...tagsMethods,
  ...peopleMethods,
  ...geoMethods,
  ...eventsMethods,
  ...searchMethods,
  ...dupesMethods,
  ...aiMethods,
  ...importersMethods,
  ...fileopsMethods,
  ...llmMethods,
  ...memoriesMethods,
  ...stacksMethods,
  ...metadataMethods,
  ...cacheMethods,
  ...showsMethods,
  ...privacyMethods,
  ...ingestMethods
}

export type Contract = typeof contract
export type Method = keyof Contract
export type ParamsIn<M extends Method> = z.input<Contract[M]['params']>
export type ParamsOut<M extends Method> = z.output<Contract[M]['params']>
export type ResultOf<M extends Method> = Contract[M] extends MethodDef<z.ZodType, infer R> ? R : never

export interface Ctx {
  signal: AbortSignal
}
/** Core-side handler map; each feature module exports a Partial of this. */
export type Handlers = { [M in Method]: (p: ParamsOut<M>, ctx: Ctx) => ResultOf<M> | Promise<ResultOf<M>> }
export type HandlerModule = Partial<Handlers>

/** Core → renderer events. Payload types per event. Feature owners add entries. */
export interface EventMap {
  'jobs.progress': JobDTO[]
  'query.invalidated': { reason: string }
  'photo.changed': { ids: number[] }
  'library.changed': Record<string, never>
  'core.status': CoreStatusDTO
  'people.changed': Record<string, never>
  'tags.changed': Record<string, never>
  'albums.changed': Record<string, never>
  'events.changed': Record<string, never>
  'dupes.changed': Record<string, never>
  'ai.models.changed': Record<string, never>
  'ai.models.progress': { id: string; done: number; total: number }
  'import.progress': { kind: string; done: number; total: number; message: string }
  toast: { message: string; kind?: 'info' | 'error' | 'success' }
  'settings.changed': { key: string; value: unknown }
  'contract.hello': { version: number }
  'fileops.progress': { op: 'rename' | 'organize' | 'undo' | 'export' | 'backup' | 'import'; done: number; total: number; message: string }
  'fileops.changed': Record<string, never>
  'llm.progress': { purpose: string; done: number; total: number; message: string }
  'llm.changed': Record<string, never>
  /** Locations/places changed (geocoding, manual edits): places tree and map refresh. */
  'geo.changed': Record<string, never>
  /** Offline area packs were added, progressed, finished or deleted (Settings › Maps & Places list). */
  'geo.packs.changed': Record<string, never>
  /** Playable-copy (H.264 proxy) progress for ck://media/<id> ('media') or ck://live/<id> ('live'). */
  'media.proxy.progress': { id: number; part: 'media' | 'live'; state: ProxyStatusDTO['state']; progress: number | null; error: string | null }
  /** Recently Deleted list changed (trashed, put back, forgotten, expired). */
  'trash.changed': Record<string, never>
  /** ⌥⇧-drag: resized copies prepared so far (done === total when the drag starts). */
  'drag.progress': { done: number; total: number }
  /** Stacks (RAW+JPEG pairs, bursts, manual) were created, changed or dissolved. */
  'stacks.changed': Record<string, never>
  /** Custom labels were created, renamed, deleted or (un)assigned (RATE-05). */
  'labels.changed': Record<string, never>
  /** Hidden photos lock switched on/off, unlocked or locked again. */
  'privacy.changed': import('./privacy').HiddenLockDTO
}
export type EventName = keyof EventMap

export * from './library'
export * from './query'
export * from './photo'
export * from './jobs'
export * from './settings'
export * from './common'
