import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookImage,
  Bookmark,
  BookmarkPlus,
  Calendar,
  CalendarDays,
  CornerDownLeft,
  Folder,
  FolderPlus,
  HardDrive,
  Hash,
  CalendarClock,
  MapPin,
  Navigation,
  Plane,
  Sparkles,
  User
} from 'lucide-react'
import type { FolderHitDTO, ResolvePathDTO } from '@shared/contract'
import type { Source } from '@shared/query'
import type { RootDTO } from '@shared/types'
import { foldKey, looksLikePath, prepareQuery, scoreFolder } from '@shared/folders'
import { native, rpc } from '../../lib/rpc'
import { addDroppedFolder } from '../../lib/actions'
import { fmtCount } from '../../lib/format'
import { useApp, type View } from '../../stores/app'
import { cx } from '../../components/ui'
import { goFolderTarget } from './actions'
import { parseYearQuery } from './logic'
import { builtinSearches, refKey, type SavedRef, type SavedSearch } from './saved'
import { canSaveSearch, deleteSavedSearch, openSaved, renameSavedSearch, saveCurrentSearch } from './savedActions'

/**
 * "Go to" bar (Mod+G / Mod+Shift+O): jump straight to a folder (ranked fuzzy search in Core over every root),
 * album, smart album, person, place, event, tag, year/month, saved search, or a typed/pasted absolute path.
 * Recent picks are listed when empty and boost folder ranking. Saved searches: "Save current search…",
 * built-in relative searches (rules recomputed when opened), rename/delete via context menu, F2, Shift+F10.
 */

type Group = 'Folder' | 'Album' | 'Smart Album' | 'Person' | 'Place' | 'Event' | 'Tag' | 'Date' | 'Path' | 'Search'

/** Serializable destination (also stored as a recent pick). */
interface Dest {
  key: string
  group: Group
  label: string
  sub?: string
  count?: number | null
  view: View
  source: Source
  /** Folder targets: reveal in the sidebar. */
  folder?: { rootId: number; ancestors: number[]; folderId: number }
  /** Saved / built-in searches: resolved (relative rules recomputed) when opened. */
  saved?: SavedRef
}

interface Item extends Dest {
  score: number
  /** Custom action (add a folder to the library) instead of navigating. */
  run?: () => void
  icon?: ReactNode
  /** Empty-query listing: section header shown above the first item of each section. */
  section?: string
  /** User saved search (rename / delete). */
  entry?: SavedSearch
}

/** Searchable non-folder destination with folded text. */
interface Candidate {
  dest: Dest
  nameF: string
  segF: string[]
  icon?: ReactNode
  entry?: SavedSearch
}

const RECENT_KEY = 'ck.goto.recent'
const MAX_RECENT = 12
const GROUP_ORDER: Group[] = ['Path', 'Date', 'Search', 'Folder', 'Album', 'Smart Album', 'Person', 'Event', 'Place', 'Tag']
/** People offered in the "Photos of <person> this year" template. */
const TEMPLATE_PEOPLE = 3

function loadRecent(): Dest[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? (v as Dest[]).filter((d) => d && typeof d.key === 'string' && d.source && typeof d.label === 'string') : []
  } catch {
    return []
  }
}

function pushRecent(d: Dest): void {
  const keep: Dest = {
    key: d.key,
    group: d.group,
    label: d.label,
    sub: d.sub,
    count: d.count,
    view: d.view,
    source: d.source,
    folder: d.folder,
    saved: d.saved
  }
  localStorage.setItem(RECENT_KEY, JSON.stringify([keep, ...loadRecent().filter((r) => r.key !== d.key)].slice(0, MAX_RECENT)))
}

const ICONS: Record<Group, ReactNode> = {
  Folder: <Folder size={14} />,
  Album: <BookImage size={14} />,
  'Smart Album': <Sparkles size={14} />,
  Person: <User size={14} />,
  Place: <MapPin size={14} />,
  Event: <Calendar size={14} />,
  Tag: <Hash size={14} />,
  Date: <CalendarDays size={14} />,
  Path: <Navigation size={14} />,
  Search: <Bookmark size={14} />
}

function folderDest(h: Pick<FolderHitDTO, 'source' | 'label' | 'rootId' | 'ancestors' | 'folderId' | 'path' | 'photoCount'>): Dest {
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

const cand = (dest: Dest, segments: string[] = []): Candidate => ({ dest, nameF: foldKey(dest.label), segF: segments.map(foldKey) })

interface Loaded {
  list: Candidate[]
  roots: RootDTO[]
  /** "Saved searches" section: user searches, then built-in relative ones. */
  searches: Candidate[]
}

function describeSaved(s: SavedSearch, smartAlive: boolean): string {
  if (smartAlive) return 'Saved search · smart album'
  const parts = [s.text && `“${s.text}”`, s.rules && 'filters', s.source.kind !== 'builtin' && s.source.kind].filter(Boolean)
  return `Saved search${parts.length ? ` · ${parts.join(' + ')}` : ''}`
}

/** Load every non-folder destination once per open (failures of optional features just drop that group). */
async function loadCandidates(): Promise<Loaded> {
  const [albums, smart, people, places, events, tags, roots, settings, lastImport] = await Promise.allSettled([
    rpc('albums.list', {}),
    rpc('smart.list', {}),
    rpc('people.list', {}),
    rpc('geo.places', {}),
    rpc('events.list', { limit: 2000 }),
    rpc('tags.list', {}),
    rpc('library.listRoots', {}),
    rpc('settings.getAll', {}),
    rpc('find.lastImport', {})
  ])
  const list: Candidate[] = []
  const searches: Candidate[] = []
  const saved = settings.status === 'fulfilled' ? settings.value['search.saved'] : []
  const smartById = new Map((smart.status === 'fulfilled' ? smart.value : []).map((s) => [s.id, s]))
  for (const s of saved) {
    const backing = s.smartId === null ? undefined : smartById.get(s.smartId)
    const ref: SavedRef = { kind: 'user', id: s.id }
    searches.push({
      ...cand({
        key: refKey(ref),
        group: 'Search',
        label: s.name,
        sub: describeSaved(s, !!backing),
        count: backing?.count,
        view: 'browse',
        source: s.source,
        saved: ref
      }),
      entry: s
    })
  }
  const named = people.status === 'fulfilled' ? people.value.filter((p) => !p.hidden && p.name) : []
  const top = [...named].sort((a, b) => b.photoCount - a.photoCount).slice(0, TEMPLATE_PEOPLE)
  for (const b of builtinSearches({ now: new Date(), lastImport: lastImport.status === 'fulfilled' ? lastImport.value : null, people: top }))
    searches.push({
      ...cand({ key: refKey(b.ref), group: 'Search', label: b.name, sub: b.sub, view: 'browse', source: { kind: 'builtin', key: 'all' }, saved: b.ref }),
      icon: <CalendarClock size={14} />
    })
  list.push(...searches)
  if (albums.status === 'fulfilled')
    for (const a of albums.value)
      if (a.kind === 'album')
        list.push(cand({ key: `album:${a.id}`, group: 'Album', label: a.name, count: a.count, view: 'browse', source: { kind: 'album', id: a.id } }))
  // Smart albums that back a saved search are listed once, as the saved search.
  const backed = new Set(saved.flatMap((s) => (s.smartId === null ? [] : [s.smartId])))
  for (const s of smartById.values())
    if (!backed.has(s.id))
      list.push(cand({ key: `smart:${s.id}`, group: 'Smart Album', label: s.name, count: s.count, view: 'browse', source: { kind: 'smart', id: s.id } }))
  for (const p of named)
    list.push(cand({ key: `person:${p.id}`, group: 'Person', label: p.name, count: p.photoCount, view: 'browse', source: { kind: 'person', id: p.id } }))
  if (places.status === 'fulfilled')
    for (const c of places.value) {
      list.push(cand({ key: `place:${c.cc}`, group: 'Place', label: c.name, count: c.count, view: 'browse', source: { kind: 'place', cc: c.cc } }))
      for (const r of c.regions) {
        if (r.admin1)
          list.push(
            cand(
              {
                key: `place:${c.cc}:${r.admin1}`,
                group: 'Place',
                label: r.admin1,
                sub: c.name,
                count: r.count,
                view: 'browse',
                source: { kind: 'place', cc: c.cc, admin1: r.admin1 }
              },
              [c.name]
            )
          )
        for (const city of r.cities)
          list.push(
            cand(
              {
                key: `place:${c.cc}:${r.admin1 ?? ''}:${city.city}`,
                group: 'Place',
                label: city.city,
                sub: [r.admin1, c.name].filter(Boolean).join(', '),
                count: city.count,
                view: 'browse',
                source: { kind: 'place', cc: c.cc, ...(r.admin1 ? { admin1: r.admin1 } : {}), city: city.city }
              },
              [c.name, r.admin1 ?? '']
            )
          )
      }
    }
  if (events.status === 'fulfilled')
    for (const e of events.value.items)
      list.push({
        ...cand({
          key: `event:${e.id}`,
          group: 'Event',
          label: e.title,
          sub: new Date(e.start).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }),
          count: e.photoCount,
          view: 'browse',
          source: { kind: 'event', id: e.id }
        }),
        icon: e.kind === 'trip' ? <Plane size={14} /> : undefined
      })
  if (tags.status === 'fulfilled')
    for (const t of tags.value) {
      const segs = t.path.split('|')
      list.push(
        cand(
          {
            key: `tag:${t.id}`,
            group: 'Tag',
            label: t.name,
            sub: segs.length > 1 ? segs.slice(0, -1).join(' › ') : undefined,
            count: t.count,
            view: 'browse',
            source: { kind: 'tag', id: t.id }
          },
          [...segs.slice(0, -1), ...t.synonyms]
        )
      )
    }
  return { list, roots: roots.status === 'fulfilled' ? roots.value.filter((r) => r.status !== 'removed') : [], searches }
}

const MONTH_FMT = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const SAVE_LABEL = 'Save current search…'
const SAVE_KEYS = [foldKey('save current search'), foldKey('bookmark')]

function saveItem(score: number, section?: string): Item {
  const st = useApp.getState()
  const what = [st.queryLabel || st.nav.label, st.search.trim() && `“${st.search.trim()}”`, st.filters && 'filters'].filter(Boolean).join(' + ')
  return {
    key: 'save-search',
    group: 'Search',
    label: SAVE_LABEL,
    sub: what,
    view: 'browse',
    source: st.nav.source,
    score,
    section,
    icon: <BookmarkPlus size={14} />,
    run: () => void saveCurrentSearch()
  }
}

export function GotoBar() {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [data, setData] = useState<Loaded>({ list: [], roots: [], searches: [] })
  const [loaded, setLoaded] = useState(false)
  const [folders, setFolders] = useState<{ q: string; hits: FolderHitDTO[] }>({ q: '', hits: [] })
  const [path, setPath] = useState<{ q: string; r: ResolvePathDTO } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [recent, setRecent] = useState(loadRecent)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)

  const reload = useCallback(() => {
    void loadCandidates().then((d) => {
      setData(d)
      setLoaded(true)
    })
  }, [])

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    inputRef.current?.focus()
    reload()
    return () => prev?.focus?.()
  }, [reload])

  // Folder search and path resolution run in Core (debounced; newest request wins).
  useEffect(() => {
    const text = q.trim()
    const n = ++seq.current
    if (!text) return
    const t = setTimeout(() => {
      if (looksLikePath(text))
        void rpc('library.resolvePath', { path: text })
          .then((r) => n === seq.current && setPath({ q: text, r }))
          .catch(() => undefined)
      else {
        const boost = recent.flatMap((r) => (r.folder ? [r.folder.folderId] : []))
        void rpc('library.searchFolders', { text, limit: 30, boost })
          .then((hits) => n === seq.current && setFolders({ q: text, hits }))
          .catch(() => undefined)
      }
    }, 60)
    return () => clearTimeout(t)
  }, [q, recent])

  const items: Item[] = useMemo(() => {
    const text = q.trim()
    // Recents pointing at deleted saved searches are dropped once the list is known.
    const userIds = new Set(data.searches.flatMap((c) => (c.entry ? [c.entry.id] : [])))
    const liveRecent = loaded ? recent.filter((r) => r.saved?.kind !== 'user' || userIds.has(r.saved.id)) : recent.filter((r) => !r.saved)
    if (!text) {
      // Saved searches have their own section, so they are not repeated under Recent.
      const rec: Item[] = liveRecent.filter((d) => !d.saved).map((d, i) => ({ ...d, score: 0, section: i === 0 ? 'Recent' : undefined }))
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
          icon: <HardDrive size={14} />,
          section: firstRoot && rec.length ? 'Library folders' : undefined
        })
        firstRoot = false
      }
      const head = 'Saved searches'
      if (canSaveSearch()) rec.push(saveItem(0, head))
      data.searches.forEach((c, i) => rec.push({ ...c.dest, icon: c.icon, entry: c.entry, score: 0, section: i === 0 && !canSaveSearch() ? head : undefined }))
      return rec
    }
    if (looksLikePath(text)) {
      const r = path?.q === text ? path.r : null
      if (!r || r.status === 'invalid') return []
      if (r.status === 'inside')
        return [
          {
            ...folderDest(r.target),
            key: `path:${r.target.folderId}`,
            label: r.exact ? r.target.label : `${r.target.label} (closest catalogued folder)`,
            sub: r.exact ? r.target.path : `${r.target.path} — “${r.rest}” is not in the library`,
            score: 3000
          }
        ]
      if (r.isDir)
        return [
          {
            key: `add:${r.path}`,
            group: 'Path',
            label: `Add “${r.path.split('/').pop() || r.path}” to the library`,
            sub: r.path,
            view: 'browse',
            source: { kind: 'builtin', key: 'all' },
            score: 3000,
            icon: <FolderPlus size={14} />,
            run: () => void addDroppedFolder(r.path)
          }
        ]
      return [
        {
          key: 'missing',
          group: 'Path',
          label: r.exists ? 'Not a folder' : 'No such folder',
          sub: r.path,
          view: 'browse',
          source: { kind: 'builtin', key: 'all' },
          score: 3000,
          run: () => undefined
        }
      ]
    }
    const out: Item[] = []
    const ym = parseYearQuery(text)
    if (ym) {
      const label = ym.month ? MONTH_FMT.format(new Date(Date.UTC(ym.year, ym.month - 1, 1))) : String(ym.year)
      out.push({
        key: `year:${ym.year}-${ym.month ?? ''}`,
        group: 'Date',
        label,
        view: 'browse',
        source: { kind: 'year', year: ym.year, ...(ym.month ? { month: ym.month } : {}) },
        score: 2000
      })
    }
    if (folders.q === text) for (const h of folders.hits) out.push({ ...folderDest(h), score: h.score, icon: h.relPath ? undefined : <HardDrive size={14} /> })
    const pq = prepareQuery(text)
    const recentKeys = new Set(liveRecent.map((r) => r.key))
    for (const c of data.list) {
      const s = scoreFolder(pq, c.nameF, c.segF)
      if (s !== null) out.push({ ...c.dest, icon: c.icon, entry: c.entry, score: s + (recentKeys.has(c.dest.key) ? 120 : 0) })
    }
    if (canSaveSearch()) {
      const s = Math.max(...SAVE_KEYS.map((k) => scoreFolder(pq, k, []) ?? -Infinity))
      if (s > -Infinity) out.push(saveItem(s))
    }
    out.sort((a, b) => b.score - a.score || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group))
    return out.slice(0, 60)
  }, [q, data, loaded, folders, path, recent])

  useEffect(() => setActive((a) => (renaming ? a : 0)), [items, renaming])
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => useApp.getState().set('goto', false)
  const choose = (it: Item) => {
    close()
    if (it.run) return void setTimeout(it.run, 0)
    pushRecent(it)
    setTimeout(() => {
      if (it.saved) void openSaved(it.saved)
      else if (it.folder)
        goFolderTarget({
          source: it.source as Extract<Source, { kind: 'folder' | 'root' }>,
          label: it.label,
          rootId: it.folder.rootId,
          ancestors: it.folder.ancestors
        })
      else useApp.getState().go({ view: it.view, source: it.source, label: it.label })
    }, 0)
  }

  /** Manage a user saved search (context menu, Shift+F10 / Menu key). */
  const manage = async (it: Item) => {
    const entry = it.entry
    if (!entry) return
    const r = await native('menu.popup', {
      items: [{ id: 'open', label: 'Open' }, { type: 'separator' }, { id: 'rename', label: 'Rename…', accelerator: 'F2' }, { id: 'delete', label: 'Delete…' }]
    })
    if (r === 'open') choose(it)
    else if (r === 'rename') setRenaming(entry.id)
    else if (r === 'delete' && (await deleteSavedSearch(entry))) {
      setRecent((rs) => rs.filter((d) => d.key !== it.key))
      reload()
      inputRef.current?.focus()
    }
  }

  const commitRename = async (entry: SavedSearch, name: string) => {
    setRenaming(null)
    await renameSavedSearch(entry, name)
    reload()
    inputRef.current?.focus()
  }

  const empty = !q.trim()
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center bg-black/40 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-label="Go to" className="w-[640px] overflow-hidden rounded-xl border border-line bg-panel text-fg shadow-2xl">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <Navigation size={15} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Go to folder, album, person, place, event, tag, year, saved search — or paste a path"
            role="combobox"
            aria-expanded
            aria-controls="ck-goto-list"
            aria-activedescendant={items[active] ? `ck-goto-${active}` : undefined}
            aria-autocomplete="list"
            spellCheck={false}
            className="h-full flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            onKeyDown={(e) => {
              const it = items[active]
              if (e.key === 'Escape') return void (e.preventDefault(), close())
              if (e.key === 'ArrowDown') return void (e.preventDefault(), setActive((a) => Math.min(items.length - 1, a + 1)))
              if (e.key === 'ArrowUp') return void (e.preventDefault(), setActive((a) => Math.max(0, a - 1)))
              if (e.key === 'PageDown') return void (e.preventDefault(), setActive((a) => Math.min(items.length - 1, a + 8)))
              if (e.key === 'PageUp') return void (e.preventDefault(), setActive((a) => Math.max(0, a - 8)))
              if (e.key === 'F2' && it?.entry) return void (e.preventDefault(), setRenaming(it.entry.id))
              if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && it?.entry) return void (e.preventDefault(), void manage(it))
              if (e.key === 'Enter') {
                e.preventDefault()
                if (it) choose(it)
              }
            }}
          />
        </div>
        <div
          ref={listRef}
          id="ck-goto-list"
          role="listbox"
          aria-label={empty ? 'Recent destinations and saved searches' : 'Destinations'}
          className="max-h-[55vh] overflow-y-auto py-1"
        >
          {!items.length && <div className="px-4 py-6 text-center text-muted">{empty ? 'Type to search the library' : 'No matches'}</div>}
          {items.map((it, i) => (
            <div key={it.key} role="presentation">
              {it.section && <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">{it.section}</div>}
              <div
                id={`ck-goto-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setActive(i)}
                onClick={() => renaming !== it.entry?.id && choose(it)}
                onContextMenu={(e) => {
                  if (!it.entry) return
                  e.preventDefault()
                  setActive(i)
                  void manage(it)
                }}
                className={cx(
                  'flex min-h-10 cursor-default items-center gap-3 px-3 py-1.5 text-[13px] leading-tight',
                  i === active ? 'bg-accent text-white' : ''
                )}
              >
                <span className={cx('flex w-4 shrink-0 justify-center', i === active ? 'text-white' : 'text-muted')}>{it.icon ?? ICONS[it.group]}</span>
                <span className="min-w-0 flex-1">
                  {it.entry && renaming === it.entry.id ? (
                    <RenameInput
                      entry={it.entry}
                      onDone={(name) => (name === null ? (setRenaming(null), inputRef.current?.focus()) : void commitRename(it.entry!, name))}
                    />
                  ) : (
                    <span className="block truncate">{it.label}</span>
                  )}
                  {it.sub && <span className={cx('block truncate text-[11px]', i === active ? 'text-white/75' : 'text-faint')}>{it.sub}</span>}
                </span>
                {it.count !== undefined && it.count !== null && (
                  <span className={cx('tabular text-[11px]', i === active ? 'text-white/80' : 'text-faint')}>{fmtCount(it.count)}</span>
                )}
                <span className={cx('w-20 shrink-0 text-right text-[11px]', i === active ? 'text-white/80' : 'text-faint')}>{it.group}</span>
                {i === active && <CornerDownLeft size={12} className="shrink-0 text-white/80" />}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Inline rename of a saved search: Enter commits, Escape / blur-without-change cancels. */
function RenameInput({ entry, onDone }: { entry: SavedSearch; onDone: (name: string | null) => void }) {
  const [v, setV] = useState(entry.name)
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      autoFocus
      value={v}
      aria-label="Saved search name"
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(v.trim() && v.trim() !== entry.name ? v : null)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') return void (e.preventDefault(), finish(v))
        if (e.key === 'Escape') return void (e.preventDefault(), finish(null))
      }}
      maxLength={200}
      className="h-5 w-full rounded border border-white/40 bg-black/30 px-1 text-[13px] text-white outline-none"
    />
  )
}
