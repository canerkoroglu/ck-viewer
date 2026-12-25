import type { FolderHitDTO, ResolvePathDTO } from '@shared/contract'
import type { Source } from '@shared/query'
import type { RootDTO } from '@shared/types'
import { foldKey, looksLikePath, prepareQuery, scoreFolder } from '@shared/folders'
import { t } from '@shared/i18n'
import { baseName } from '../../lib/format'
import type { ViewKey } from '../../stores/session'
import { parseYearQuery } from './logic'
import { monthLabel, type SavedRef, type SavedSearch } from './saved'

/**
 * Go to bar result model (pure: no DOM / React / RPC): destinations, the empty-query listing (recents, library
 * folders, saved searches) and ranked results for a typed query or path. Unit-tested in tests/goto-results.test.ts.
 */

export const GROUPS = ['Folder', 'Album', 'Smart Album', 'Person', 'Place', 'Event', 'Tag', 'Date', 'Path', 'Search'] as const
export type Group = (typeof GROUPS)[number]

/** Serializable destination (also stored as a recent pick). */
export interface Dest {
  key: string
  group: Group
  label: string
  sub?: string
  count?: number | null
  view: ViewKey
  source: Source
  /** Folder targets: reveal in the sidebar. */
  folder?: { rootId: number; ancestors: number[]; folderId: number }
  /** Saved / built-in searches: resolved (relative rules recomputed) when opened. */
  saved?: SavedRef
}

/** Row icon: the group's icon unless a more specific one applies. */
export type IconKey = Group | 'root' | 'trip' | 'relative' | 'save' | 'add'

/** Custom action instead of navigating: save the current search, add a folder to the library, or nothing. */
export type ItemAction = { kind: 'save' } | { kind: 'add'; path: string } | { kind: 'none' }

export interface Item extends Dest {
  score: number
  action?: ItemAction
  icon?: IconKey
  /** Empty-query listing: section header shown above the first item of each section. */
  section?: string
  /** User saved search (rename / delete). */
  entry?: SavedSearch
}

/** Searchable non-folder destination with folded text. */
export interface Candidate {
  dest: Dest
  nameF: string
  segF: string[]
  icon?: IconKey
  entry?: SavedSearch
}

export interface Loaded {
  list: Candidate[]
  roots: RootDTO[]
  /** "Saved searches" section: user searches, then built-in relative ones. */
  searches: Candidate[]
}

export const EMPTY_LOADED: Loaded = { list: [], roots: [], searches: [] }

/** "Save current search…" row: what would be saved; null when the current view cannot be saved. */
export interface SaveContext {
  sub: string
  source: Source
}

export interface ItemsInput {
  /** Trimmed query text. */
  text: string
  data: Loaded
  /** Candidates have been loaded (until then recents of user saved searches are hidden). */
  loaded: boolean
  /** Latest Core folder search, for `q`. */
  folders: { q: string; hits: FolderHitDTO[] }
  /** Latest Core path resolution, for `q`. */
  path: { q: string; r: ResolvePathDTO } | null
  recent: Dest[]
  save: SaveContext | null
}

const GROUP_ORDER: readonly Group[] = ['Path', 'Date', 'Search', 'Folder', 'Album', 'Smart Album', 'Person', 'Event', 'Place', 'Tag']
// Typed "save current search" / "bookmark" find the save row; English aliases work in every locale.
const SAVE_KEYS = [foldKey('save current search'), foldKey('bookmark')]
/** Ranking bonus for destinations picked recently. */
const RECENT_BOOST = 120
const MAX_RESULTS = 60
const ALL: Source = { kind: 'builtin', key: 'all' }

export function folderDest(h: Pick<FolderHitDTO, 'source' | 'label' | 'rootId' | 'ancestors' | 'folderId' | 'path' | 'photoCount'>): Dest {
  return {
    key: `folder:${h.folderId}`,
    group: 'Folder',
    label: h.label,
    sub: h.path,
    count: h.photoCount,
    view: 'browse',
    source: h.source,
    folder: { rootId: h.rootId, ancestors: h.ancestors, folderId: h.folderId }
  }
}

export const cand = (dest: Dest, segments: string[] = []): Candidate => ({ dest, nameF: foldKey(dest.label), segF: segments.map(foldKey) })

function saveItem(ctx: SaveContext, score: number, section?: string): Item {
  return {
    key: 'save-search',
    group: 'Search',
    label: t('goto.saveCurrent'),
    sub: ctx.sub,
    view: 'browse',
    source: ctx.source,
    score,
    section,
    icon: 'save',
    action: { kind: 'save' }
  }
}

const candItem = (c: Candidate, score: number, section?: string): Item => ({ ...c.dest, icon: c.icon, entry: c.entry, score, section })

/** Recents pointing at deleted saved searches are dropped once the list is known (all saved ones until then). */
export function liveRecent(recent: Dest[], data: Loaded, loaded: boolean): Dest[] {
  if (!loaded) return recent.filter((r) => !r.saved)
  const userIds = new Set(data.searches.flatMap((c) => (c.entry ? [c.entry.id] : [])))
  return recent.filter((r) => r.saved?.kind !== 'user' || userIds.has(r.saved.id))
}

/** Empty query: Recent, Library folders (roots not already recent), Saved searches. */
function emptyItems(recent: Dest[], data: Loaded, save: SaveContext | null): Item[] {
  // Saved searches have their own section, so they are not repeated under Recent.
  const rec: Item[] = recent.filter((d) => !d.saved).map((d, i) => ({ ...d, score: 0, section: i === 0 ? t('goto.section.recent') : undefined }))
  const seen = new Set(rec.map((r) => r.key))
  let firstRoot = true
  for (const r of data.roots) {
    const key = `root:${r.id}`
    if (seen.has(key)) continue
    rec.push({
      key,
      group: 'Folder',
      label: r.name,
      sub: r.path,
      count: r.photoCount,
      view: 'browse',
      source: { kind: 'root', id: r.id },
      score: 0,
      icon: 'root',
      section: firstRoot && rec.length ? t('goto.section.libraryFolders') : undefined
    })
    firstRoot = false
  }
  const savedHead = t('goto.section.saved')
  if (save) rec.push(saveItem(save, 0, savedHead))
  data.searches.forEach((c, i) => rec.push(candItem(c, 0, i === 0 && !save ? savedHead : undefined)))
  return rec
}

/** Typed / pasted absolute path: the catalogued folder, "Add … to the library", or why not. */
function pathItems(text: string, path: ItemsInput['path']): Item[] {
  const r = path?.q === text ? path.r : null
  if (!r || r.status === 'invalid') return []
  if (r.status === 'inside')
    return [
      {
        ...folderDest(r.target),
        key: `path:${r.target.folderId}`,
        label: r.exact ? r.target.label : t('goto.path.closest', { label: r.target.label }),
        sub: r.exact ? r.target.path : t('goto.path.notInLibrary', { path: r.target.path, rest: r.rest }),
        score: 3000
      }
    ]
  if (r.isDir)
    return [
      {
        key: `add:${r.path}`,
        group: 'Path',
        label: t('goto.path.add', { name: baseName(r.path) }),
        sub: r.path,
        view: 'browse',
        source: ALL,
        score: 3000,
        icon: 'add',
        action: { kind: 'add', path: r.path }
      }
    ]
  return [
    {
      key: 'missing',
      group: 'Path',
      label: r.exists ? t('goto.path.notFolder') : t('goto.path.noSuchFolder'),
      sub: r.path,
      view: 'browse',
      source: ALL,
      score: 3000,
      action: { kind: 'none' }
    }
  ]
}

/** Ranked results for a query: year/month, Core folder hits, local candidates (recents boosted), "Save current search…". */
function searchItems(text: string, input: ItemsInput, recent: Dest[]): Item[] {
  const out: Item[] = []
  const ym = parseYearQuery(text)
  if (ym)
    out.push({
      key: `year:${ym.year}-${ym.month ?? ''}`,
      group: 'Date',
      label: ym.month ? monthLabel(ym.year, ym.month) : String(ym.year),
      view: 'browse',
      source: { kind: 'year', year: ym.year, ...(ym.month ? { month: ym.month } : {}) },
      score: 2000
    })
  if (input.folders.q === text) for (const h of input.folders.hits) out.push({ ...folderDest(h), score: h.score, icon: h.relPath ? undefined : 'root' })
  const pq = prepareQuery(text)
  const recentKeys = new Set(recent.map((r) => r.key))
  for (const c of input.data.list) {
    const s = scoreFolder(pq, c.nameF, c.segF)
    if (s !== null) out.push(candItem(c, s + (recentKeys.has(c.dest.key) ? RECENT_BOOST : 0)))
  }
  if (input.save) {
    const s = Math.max(...SAVE_KEYS.map((k) => scoreFolder(pq, k, []) ?? -Infinity))
    if (s > -Infinity) out.push(saveItem(input.save, s))
  }
  out.sort((a, b) => b.score - a.score || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group))
  return out.slice(0, MAX_RESULTS)
}

/** Rows to show for the current input. */
export function buildItems(input: ItemsInput): Item[] {
  const { text } = input
  const recent = liveRecent(input.recent, input.data, input.loaded)
  if (!text) return emptyItems(recent, input.data, input.save)
  if (looksLikePath(text)) return pathItems(text, input.path)
  return searchItems(text, input, recent)
}
